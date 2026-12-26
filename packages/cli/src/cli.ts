#!/usr/bin/env node
/**
 * CLI entry point for rho (`rho build`, `rho check`, `rho doc`, `rho run`,
 * `rho test`, `rho bench`, `rho fmt`, `rho init`/`rho new`, `rho package`).
 *
 * Commands that take a rho file work standalone; `rho build`, `rho run` and
 * `rho test` with no file argument, and `rho package` always, work on the
 * enclosing rho.toml project instead (see manifest.ts).
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
  type Dirent,
  type Stats,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { parseWasmSourceMap } from "@play-rho/runtime";
import { isMainThread, Worker } from "node:worker_threads";
import { basename, dirname, extname, join, relative, resolve, resolve as pathResolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
// The compiler loads in two faces. The light faces (`/constants`, the
// `/diagnostics` registry, `/capabilities` and the `/host` run face) hold
// everything a command can touch without compiling — the version, the ABI
// pair, the trap layout, the diagnostic registry, the host device groups —
// a few milliseconds in all. The pipeline (parser, checker, passes,
// emitter — the main entry, tens of milliseconds) rides the lazy
// `loadCompiler()` below and loads only where a command actually compiles:
// `rho --version`, `--help`, `--explain`, the cache arms and every
// error/usage path stay off it entirely.
import type {
  Diagnostic,
  EmitOptions,
  EmitReport,
  EncoderTranscript,
  IrModule,
  MidiTranscript,
  ProjectCompileResult,
  ProjectDependency,
  ProjectModuleInfo,
  ProjectOptions,
  ProjectScope,
  RhoEnvSnapshot,
  SerialTranscript,
  WasiRead,
  WebglTranscript,
  WebgpuTranscript,
} from "@play-rho/compiler";
import {
  ALLOC_LOG_ENTRY_SIZE,
  ALLOC_LOG_STATE_ADDR,
  CORE_BUILTINS_ENTRY,
  CORE_RAW_ENTRY,
  DYNAMIC_POOL_BASE,
  RHO_ABI_MAJOR,
  RHO_ABI_MINOR,
  TRAP_KIND_ASSERT,
  TRAP_KIND_DIV_FAULT,
  TRAP_KIND_EXTERN_BOUND,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_INT_OVERFLOW,
  TRAP_KIND_NEG_LEN,
  TRAP_KIND_NONE,
  TRAP_KIND_OOM,
  TRAP_KIND_OPTION_NONE,
  TRAP_KIND_RESULT_ERR,
  TRAP_KIND_STACK,
  TRAP_RECORD_ADDR,
  VERSION,
} from "@play-rho/compiler/constants";
import { ALLOW_LEAKS_POLICY } from "@play-rho/compiler/capabilities";
import { DIAGNOSTIC_BLOCKS, DIAGNOSTIC_CODES, errorsAnchor, registryEntry } from "@play-rho/compiler/diagnostics";
import {
  formatDiagnostic,
  generateAbiJson,
  generateDeclarations,
  generateWit,
  instantiateRho,
  linkImportModule,
  locateDiagnostic,
  moduleAtOffset,
  offsetToLineCol,
  parseMidiTranscript,
  parseSerialTranscript,
  parseWebcodecsTranscript,
  parseWebglTranscript,
  parseWebgpuTranscript,
  pruneLinkedModule,
  readMemoryLimits,
  readRhoAbi,
  readSharedMemoryImport,
  registerLinkTypes,
  replayContextMaker,
  replayDeviceMaker,
  replayDeviceMakerForMidi,
  replayDeviceMakerForWebgpu,
  replayEncoderMaker,
  rhoCanvasGroupFor,
  rhoClockGroupFor,
  rhoClockImports,
  rhoEnvGroupFor,
  rhoMidiGroupFor,
  rhoProcessGroupFor,
  rhoSerialGroupFor,
  rhoTsNames,
  rhoWebAudioGroupFor,
  rhoWebcodecsGroupFor,
  rhoWebglGroupFor,
  rhoWebgpuGroupFor,
  RhoAbiMismatch,
  RhoExit,
  RhoOOM,
  RhoRefused,
  RHO_CANVAS_NAMESPACE,
  RHO_CLOCK_NAMESPACE,
  RHO_DEBUG_NAMESPACE,
  RHO_ENV_NAMESPACE,
  RHO_MIDI_NAMESPACE,
  RHO_PROCESS_NAMESPACE,
  RHO_SERIAL_NAMESPACE,
  RHO_WEBAUDIO_NAMESPACE,
  RHO_WEBCODECS_NAMESPACE,
  RHO_WEBGL_NAMESPACE,
  RHO_WEBGPU_NAMESPACE,
} from "@play-rho/compiler/host";

// The compile pipeline: the one compiler graph that stays expensive, loaded
// on the paths that actually compile (the build/check/fmt/lint/doc/bench/
// package arms, a cache miss, a run's trap report). Until `loadCompiler()`
// resolves, these hold nothing — every use site sits behind an await of it.
let compileProject: (typeof import("@play-rho/compiler"))["compileProject"];
let checkProject: (typeof import("@play-rho/compiler"))["checkProject"];
let formatResult: (typeof import("@play-rho/compiler"))["formatResult"];
let compilerCompile: (typeof import("@play-rho/compiler"))["compile"];
let formatTraceLine: (typeof import("@play-rho/compiler"))["formatTraceLine"];
let readTraceStack: (typeof import("@play-rho/compiler"))["readTraceStack"];

let compilerPipeline: Promise<typeof import("@play-rho/compiler")> | undefined;

/**
 * The compiler's pipeline, loaded on first need and cached for the process.
 * One awaited import before the command dispatch would put its price on
 * every invocation, `rho --version` included; the per-arm shape keeps the
 * load on the arms that compile and leaves the light commands untouched.
 */
function loadCompiler(): Promise<typeof import("@play-rho/compiler")> {
  compilerPipeline ??= import("@play-rho/compiler").then((m) => {
    compileProject = m.compileProject;
    checkProject = m.checkProject;
    formatResult = m.formatResult;
    compilerCompile = m.compile;
    formatTraceLine = m.formatTraceLine;
    readTraceStack = m.readTraceStack;
    return m;
  });
  return compilerPipeline;
}
import { ComponentError, buildComponentFromDir, componentIdentity, embedComponent, resolveWasmToolsBinary } from "./component.js";
import { docExampleBlocks, isRhoDocBlock } from "@play-rho/compiler/doc-text";
import { renderBuildReport, renderComparison, renderWhyReport, renderRunReport, renderVectorizeReport, moduleUnitOf } from "./report.js";
import type { VectorizeReport } from "@play-rho/compiler";
import { rhoCacheLookup, rhoCachedProjectCompile, rhoSourcesUnderRoot, type RhoCacheResult, type TypeTagRecord } from "./cache.js";
import type { CapabilitiesUnit } from "./doc.js";
import { diffAbi, hasBreaking, renderChange, renderTally } from "./apidiff.js";
import { manifestTextOf, writeStandaloneDeclarations, type StandaloneDeclarationsOptions } from "./embed.js";
import { wasiByteImports } from "./wasi.js";
import { envBridgeWat, processBridgeWat } from "./envbridge.js";
import { unifiedDiff } from "./diff.js";
import { generateGlue, GlueConfigError, type GlueDebugCarry, type ModuleImport } from "./glue.js";
import { libRuntimeBundle, standalonePackageDts, standalonePackageJs } from "./libstandalone.js";
import { lineStartsOf, resolverWithStdCure, RhoEmbedError } from "./embed.js";
import {
  buildArtifactPath,
  DependencyScope,
  entryPath,
  findManifest,
  loadDependencyScopes,
  loadManifest,
  ManifestError,
  packageArchivePath,
  packStagingPath,
  publicationForPack,
  publicationProjectionFor,
  scaffoldFiles,
  scaffoldLibFiles,
  scaffoldName,
  BuildConfig,
  Manifest,
  WebConfig,
} from "./manifest.js";
import { syncState } from "@play-rho/resolver";
import { parseToml } from "./toml.js";
import { ProfileError, resolveActiveBuild } from "./profiles.js";
import { applyWasmOpt, WasmOptError, wasmOptLevel } from "./wasmopt.js";
import { formatHostLine, resolveHostBuild } from "./hostmode.js";
import type { HostLogLine } from "./hostmode.js";
import { createZip } from "./zip.js";
import {
  renderFmtJson,
  renderLintJson,
  renderLintSarif,
  renderTestJson,
  renderTestJunit,
  type LintFindingRow,
  type TestCoverageFile,
  type TestFailureLocation,
  type TestOutcome,
} from "./reporters.js";
import {
  BENCH_ROUNDS,
  BENCH_WARMUP_RUNS,
  DEFAULT_NOISE_BAR,
  QUIET_LOADAVG_1M,
  BenchRefusal,
  aggregateKernel,
  baselineLine,
  benchGateDecision,
  benchSetMismatch,
  buildBenchRecord,
  compareWithBaseline,
  duplicateKernelMessage,
  fmtMs,
  gateSuffix,
  malformedLineMessage,
  parseBenchLine,
  quietSidecarPath,
  readBaselineRecord,
  readMockGate,
  regressionLine,
  renderGateLine,
  roundShapeMessage,
  type BenchGate,
  type BenchKernelStats,
  type BenchSample,
} from "./benchcmd.js";
import { calibrationReading } from "@play-rho/compiler/calibration";
import { dependencyUnitsFor, rhoDiskResolver, stdRouteDeclared } from "./embed.js";
import { commandManual, commandNames, renderCommandList, renderCommandManual, HELP_EXPLAIN } from "./help.js";
import { generateExternDeclarations, resolveDeclarationFile } from "./externs-from.js";

/** The edit distance between two short tokens (command and flag names). */
function editDistance(a: string, b: string): number {
  // One row of Levenshtein's DP: the flags and commands are a handful of
  // characters, so no banding is needed.
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[b.length]!;
}

/** How far a typo may sit from the real spelling for a suggestion to fire. */
const SUGGEST_DISTANCE = 2;

/**
 * The candidate a mistyped token most plausibly meant, or undefined when none
 * sits close enough — a suggestion names the cure, never a guess. A long
 * token (a `--` flag, a command name) matches within a small edit distance,
 * case-blind. A one- or two-character token — a short flag — is too close to
 * its letter neighbors for distance to mean anything, so it suggests only
 * its own case-variant (`-Q` suggests `-q`, never `-o`).
 */
function closestMatch(token: string, candidates: string[]): string | undefined {
  const lower = token.toLowerCase();
  if (lower.length <= 2) {
    return candidates.find((candidate) => candidate.toLowerCase() === lower && candidate !== token);
  }
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const candidate of candidates) {
    const distance = editDistance(lower, candidate.toLowerCase());
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return bestDistance > 0 && bestDistance <= SUGGEST_DISTANCE ? best : undefined;
}


/** Print diagnostics each against its own file, with true per-file positions. */
function printProjectDiagnostics(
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
function printDiagnostics(source: string, diagnostics: Diagnostic[], filename: string): void {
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
function printCheckTally(diagnostics: Diagnostic[], modules: ProjectModuleInfo[], rootLabel: string): void {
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
 * that explains it (`docs/errors.md#E0205`), with `rho --explain E0205`
 * named as the offline route to the same text. Stderr, so stdout stays the
 * diagnostics' channel; `--diagnostics json` output is untouched.
 */
function printCheckCodeNotes(diagnostics: Diagnostic[]): void {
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
function projectDiagnosticsJson(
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
function diagnosticsMode(cmd: string, values: Map<string, string>): "json" | undefined {
  const format = values.get("--diagnostics");
  if (format === undefined) return undefined;
  if (format !== "json") {
    console.error(`error: unknown diagnostics format '${format}' for 'rho ${cmd}' (accepted: json)`);
    process.exit(USAGE_EXIT);
  }
  return "json";
}

/**
 * The disk resolver the CLI compiles with: an import candidate — always a
 * file path — resolved against the importing file's directory; the file's
 * source, a directory module's files (ResolvedModule) for an entry probe,
 * or null when nothing answers. The loaders' shared resolver spells the
 * whole law (see embed.ts).
 */
function diskResolver(): NonNullable<ProjectOptions["resolve"]> {
  return rhoDiskResolver();
}

function readSource(input: string): string {
  let source: string;
  try {
    source = readFileSync(input, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") {
      // The words the path-searching commands (`rho test`, `rho fmt`) use,
      // so one failure class reads the same everywhere. The path does not
      // resolve — a usage refusal.
      console.error(`error: '${input}' does not exist`);
      process.exit(USAGE_EXIT);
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
 * Whether the input names a compiled module instead of a rho source: the
 * `.wasm` extension, case-insensitively — the file `rho build -o` writes and
 * the playground's Download button hands out.
 */
function isWasmPath(input: string): boolean {
  return extname(input).toLowerCase() === ".wasm";
}

/**
 * A compiled module's bytes, read raw — never decoded as text, the way a
 * source read is. The same clean failure classes a source read reports,
 * worded for the file kind.
 */
function readModuleBytes(input: string): Uint8Array<ArrayBuffer> {
  let bytes: Buffer;
  try {
    bytes = readFileSync(input);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") {
      console.error(`error: '${input}' does not exist`);
      process.exit(USAGE_EXIT);
    } else if (code === "EISDIR") {
      console.error(`error: '${input}' is a directory, not a WebAssembly module`);
      process.exit(USAGE_EXIT);
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to read '${input}': ${msg}`);
      process.exit(1);
    }
  }
  // A plain copy onto its own ArrayBuffer: the run paths slice and hand the
  // bytes to the engine, and a Node Buffer rides a pooled backing buffer.
  return new Uint8Array(bytes);
}

/**
 * The gate a prebuilt module passes before either engine runs it. Every
 * module this compiler emits carries the `rho_abi` custom section, so its
 * absence means the bytes are not a rho module at all (another producer's,
 * or a file that merely ends in .wasm); a version this host does not
 * implement means the module came from another compiler generation. Both are
 * clean exit-1 refusals naming the file and the cure — the version mismatch
 * quotes `RhoAbiMismatch`'s own message, the same one `instantiateRho`
 * throws a host that skips this gate.
 */
function gatePrebuiltModule(input: string, wasm: Uint8Array<ArrayBuffer>): void {
  let refusal: string | undefined;
  let modulePair: { major: number; minor: number } | undefined;
  const abi = readRhoAbi(wasm, {
    refuse: (reason) => (refusal = reason),
    onPrologue: (pair) => (modulePair = pair),
  });
  if (abi === undefined) {
    if (refusal !== undefined && refusal.startsWith("module needs rho ABI")) {
      // A rho module from another ABI generation: the loader's own voice,
      // naming both pairs and the fix.
      console.error(`error: ${new RhoAbiMismatch(modulePair!, { major: RHO_ABI_MAJOR, minor: RHO_ABI_MINOR }).message}`);
      process.exit(1);
    }
    console.error(
      `error: '${displayPath(input)}' is not a rho module${refusal !== undefined ? ` (${refusal})` : " (its bytes carry no rho_abi section)"} — 'rho run' runs rho sources and modules the rho compiler built; compile one with 'rho build', or run this file with its own toolchain`,
    );
    process.exit(1);
  }
  // The dynamic shape (a `--lib` module) is a library, not a program: its
  // import section names the shared core's key, and no engine of this CLI
  // provides a core instance. The refusal names the shape and the cure —
  // the package loader the artifact set shipped, which instantiates the
  // module against the caller's core (spec/abi.md chapter 9's dynamic path).
  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(wasm);
  } catch {
    return; // let instantiate report an unreadable module
  }
  if (WebAssembly.Module.imports(mod).some((imp) => imp.module === "rho.core")) {
    // A LINKED APP (the consumer side of the link) names rho.core too — its
    // link manifest sits beside it, and 'rho run' chains the load: core
    // instance, dependencies, app. A bare dynamic library (no manifest) is
    // still what it always was, refused with the package loader named.
    if (readLinkManifest(input) !== undefined) return;
    console.error(
      `error: '${displayPath(input)}' is a dynamic rho library (its import section names rho.core, a core instance's exports) — 'rho run' runs static modules; load it against a core instance through the package loader the lib build shipped (the artifact set's <name>.js), or build the app that links it with 'rho build' (the link manifest beside the app's module chains the load)`,
    );
    process.exit(1);
  }
}

/**
 * The shape of one `<name>.link.json` (the link build's manifest): the
 * app's heap-start fact, and each linked dependency's pruned module, import
 * key, doors and memory-law facts.
 */
interface LinkManifest {
  app: { heapStart: number };
  dependencies: { name: string; wasm: string; key: string; doors: string[]; staticDataBase: number; heapStart: number }[];
}

/** The link manifest beside a built module, or undefined when none sits there. */
function readLinkManifest(wasmPath: string): LinkManifest | undefined {
  const manifestPath = join(dirname(wasmPath), `${basename(wasmPath).replace(/\.wasm$/, "")}.link.json`);
  if (!existsSync(manifestPath)) return undefined;
  try {
    return JSON.parse(readFileSync(manifestPath, "utf8")) as LinkManifest;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to read '${displayPath(manifestPath)}': ${msg}`);
    process.exit(1);
  }
}

/**
 * The linked app's load chain (the consumer side of the link, at run time):
 * one core instance first — a core provider build the compiler produces —
 * then every linked dependency against it (its imports ride the same
 * shared memory and the same runtime helpers), the shared bump heap aimed
 * above every module's static pool, then the app, whose `rho.core` and
 * `rho.link.<dep>` imports the returned object binds. The app's own WASI
 * shims are the run's own — this object carries only the chain.
 */
async function loadLinkChain(
  input: string,
  manifest: LinkManifest,
  write: (text: string, fd: number) => void,
  read: WasiRead,
  /** Set the moment any chain instance writes to fd 1 (the quiet-status law's chain leg). */
  chainPrinted?: { on: boolean },
): Promise<WebAssembly.Imports> {
  // The link chain compiles an anchor and re-links dependency cores: the
  // pipeline loads on the first link-shaped call, never at run bootstrap.
  await loadCompiler();
  // The core provider: the compiler's provider shape over a trivial anchor
  // program — every module-independent fixed helper exports, the four
  // runtime globals, the shared memory and the identity export. Built
  // fresh per run: a tiny module, the compile costs less than any cache
  // would.
  const provider = compilerCompile("pub fn anchor() -> i32 {\n  7\n}\n", {
    build: { coreProvider: true, library: true },
  });
  if (!provider.ok) {
    console.error(`error: the core provider build failed: ${provider.diagnostics.map((d) => d.message).join("; ")}`);
    process.exit(1);
  }
  if (provider.wasm === undefined) {
    console.error("error: the core provider build answered no module — this is a compiler bug");
    process.exit(1);
  }
  // The core's own helpers (rho_print and friends) call the WASI subset
  // through THIS instance's imports — the run's own sinks, so a print a
  // core helper formats lands on the run's stdout, not a no-op shim.
  const coreInstance = await instantiateRho(
    provider.wasm,
    (text, fd) => {
      if (fd === 1 && chainPrinted !== undefined) chainPrinted.on = true;
      write(text, fd);
    },
    read,
    {},
  );
  const core = coreInstance.exports;
  if (typeof core.__rho_core_version !== "function" || !(core.g_heap_ptr instanceof WebAssembly.Global)) {
    console.error("error: the core provider build does not carry the core instance's surface (identity export, globals, memory) — this is a compiler bug");
    process.exit(1);
  }
  // The shared memory grows over every module's relocated static pool
  // before anything instantiates against it — the memory law the glue's
  // loader keeps for one module, spelled for the chain over the highest
  // heap-start fact the manifest carries.
  const heapTop = Math.max(manifest.app.heapStart, ...manifest.dependencies.map((d) => d.heapStart));
  {
    const memory = core.memory ?? (core.mem as WebAssembly.Memory | undefined);
    if (memory instanceof WebAssembly.Memory) {
      const need = Math.ceil(heapTop / 65536);
      if (memory.buffer.byteLength < heapTop) {
        memory.grow(need - memory.buffer.byteLength / 65536);
      }
    }
  }
  // Every linked dependency against the core: its pruned module's imports
  // (rho.core, the WASI subset it declared) bind here — the same shared
  // memory, the same runtime helpers, so its heap pointers name the core's
  // bytes and its `$name` doors answer the app's imports. The bytes are read
  // once and reused for the type registration below.
  const depImports: WebAssembly.Imports = {};
  const depBytes: Uint8Array[] = [];
  for (const dep of manifest.dependencies) {
    // The manifest's wasm path is relative to the manifest's own directory
    // (the app's output directory), spelled that way at the write.
    const depPath = join(dirname(input), dep.wasm.includes("/") ? dep.wasm : `${basename(input).replace(/\.wasm$/, "")}.deps/${dep.wasm}`);
    let depWasm: Uint8Array;
    try {
      depWasm = new Uint8Array(readFileSync(depPath));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to read the linked module '${displayPath(depPath)}': ${msg}`);
      process.exit(1);
    }
    depBytes.push(depWasm);
    // The dependency imports the CORE instance's surface directly (its
    // rho.core key resolves against `core`) — the app's imports of THIS
    // dependency's doors ride the key the manifest names.
    const depInstance = await instantiateRho(depWasm, (text, fd) => write(text, fd), read, {
      imports: { "rho.core": core },
    });
    depImports[dep.key] = depInstance.exports;
  }
  // The shared bump heap aims above every module's static pool — the
  // highest heap-start fact the link manifest carries.
  const heapStart = Math.max(manifest.app.heapStart, ...manifest.dependencies.map((d) => d.heapStart));
  (core.g_heap_ptr as WebAssembly.Global).value = heapStart;
  // The type registry: every linked module's registry rows resolve through
  // the core instance's intern, the structural content hash deciding
  // identity — a type two separately compiled modules describe answers ONE
  // canonical id (spec/abi.md chapters 4 and 6). The walk runs before the
  // app instantiates, so a refusal names the chain instead of a run.
  try {
    registerLinkTypes(core, depBytes);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: the linked chain's type registration failed: ${msg}`);
    process.exit(1);
  }
  return { "rho.core": core, ...depImports };
}

/**
 * Whether the module imports the `rho.oom` hook — the import a module built
 * with oom = "hook" carries. A prebuilt module's shape lives in its bytes,
 * not in flags: the run binds the hook exactly when the module declares it,
 * so the file `rho build --oom-hook` wrote runs with no flag at all.
 */
function importsRhoOom(wasm: Uint8Array<ArrayBuffer>): boolean {
  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(wasm);
  } catch {
    return false; // let instantiate report an unreadable module
  }
  return WebAssembly.Module.imports(mod).some(
    (imp) => imp.kind === "function" && imp.module === "rho" && imp.name === "oom",
  );
}

/**
 * A file's path for display: relative to the working directory when that is
 * shorter, absolute otherwise — what every project command prints.
 */
function displayPath(path: string): string {
  const rel = relative(process.cwd(), path);
  return rel.length > 0 && !rel.startsWith("..") ? rel : path;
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
function compilerScopes(manifest: Manifest, realpath = false): ProjectScope[] {
  return withManifestErrors(() => loadDependencyScopes(manifest)).map((scope) =>
    toCompilerScope(scope, realpath),
  );
}

/**
 * A compile body whose embedded machinery may refuse (an undeclared std
 * import's cure): the message prints once and the command exits, the same
 * voice every other refusal carries.
 */
function resolverGuard<T>(body: () => T): T {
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
 * The resolver for a compile whose scopes are known: the plain disk
 * resolver, wrapped with the undeclared-std cure when the root scope's
 * table names no `std` route — the error names the rho.toml entry and the
 * install step instead of a bare unresolved import.
 */
function diskResolverFor(scopes: ProjectScope[] | undefined): NonNullable<ProjectOptions["resolve"]> {
  return resolverWithStdCure(scopes, diskResolver());
}

/**
 * The scopes for a single-file compile (no manifest in play): one root scope
 * over the file's directory with no dependencies. An import of a package —
 * the standard library included — needs the rho.toml that declares it; a
 * std-prefixed import refuses with that cure (the wrapped resolver).
 */
function singleFileScopes(input: string): ProjectScope[] {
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
function toCompilerScope(scope: DependencyScope, realpath: boolean): ProjectScope {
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
function enclosingManifest(cmd: string): Manifest {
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
function isProjectInput(input: string): boolean {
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
function manifestFromInput(cmd: string, input: string): Manifest {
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
function projectInput(cmd: string, input: string): Manifest | undefined {
  return input === "" ? enclosingManifest(cmd) : isProjectInput(input) ? manifestFromInput(cmd, input) : undefined;
}

/**
 * Whether two paths name the same file, tolerant of symlinked directory
 * prefixes (macOS's /tmp vs /private/tmp): compared through the filesystem
 * when both resolve, lexically otherwise.
 */
function sameFile(a: string, b: string): boolean {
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
function isTestSource(path: string): boolean {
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
 * so the extension spelling is refused (E0204). `undefined` when the stem
 * cannot spell an import path segment.
 */
function importableImport(path: string): string | undefined {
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
function topmostModuleDirOf(dir: string): string | null {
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
 * The clean exit-1 refusal a source-only command (`rho build`, `rho check`,
 * `rho doc`, `rho fmt`) gives for a compiled module named as its input — the
 * same gate `rho test` applies, and for the same reason: the module's bytes
 * must never reach the parser and come back out as a diagnostic full of
 * binary noise. The cure is named: `rho run` is the command built for
 * modules.
 */
function refuseWasmInput(cmd: string, input: string): void {
  console.error(
    `error: '${displayPath(input)}' is a compiled module, not a rho source — 'rho ${cmd}' works on rho sources (*.rho); run the module with 'rho run ${displayPath(input)}'`,
  );
  process.exit(USAGE_EXIT);
}

/** Run a manifest step, turning its `ManifestError` into one clean exit-1 line. */
function withManifestErrors<T>(body: () => T): T {
  try {
    return body();
  } catch (err) {
    if (err instanceof ManifestError) {
      console.error(`error: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}

/** Run a wasm-opt step, turning its `WasmOptError` into one clean exit-1 line. */
function withWasmOptErrors<T>(body: () => T): T {
  try {
    return body();
  } catch (err) {
    if (err instanceof WasmOptError) {
      console.error(`error: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}

/** Run a component-embed step, turning its `ComponentError` into one clean exit-1 line. */
function withComponentErrors<T>(body: () => T): T {
  try {
    return body();
  } catch (err) {
    if (err instanceof ComponentError) {
      console.error(`error: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}

/** The `[build]` defaults, for commands running outside any manifest. */
const DEFAULT_BUILD: BuildConfig = { oom: "trap", fixedMemory: false };

/**
 * Print the loop vectorizer's per-loop remarks (`rho build
 * --vectorize-report`, or the `[build] vectorize-report` key) to stdout:
 * one `vec ` line per candidate loop, the vectorized ones with their
 * window width, lane family and shape, the scalar ones with the reason. A
 * program with no candidate loops renders the one "no candidate loops"
 * line; a reporting build always compiles fresh, so a present-but-missing
 * report is not a cache shape the output can hit.
 */
function printVectorizeReport(report: VectorizeReport | undefined): void {
  console.log(renderVectorizeReport(report));
}

/** The no-value build-option flags every module-building command accepts. */
const BUILD_FLAG_FLAGS = ["--fixed-memory", "--oom-hook"];
/** The build-option flags that take one value, same commands. */
const BUILD_VALUE_FLAGS = ["--initial-pages", "--max-pages", "--stack-budget"];
/** The build-family value flags plus the optimization level: the compile commands. */
const COMPILE_VALUE_FLAGS = ["--opt", ...BUILD_VALUE_FLAGS];

/**
 * Run the offline `wasm-opt` pass over a compiled module when the build
 * asked for it: the `--wasm-opt` flag (explicit — a missing binary refuses,
 * the user asked for the pass and is owed the error) or the active build
 * configuration's `wasm-opt = true` (a missing binary skips cleanly with a
 * note — the project builds unoptimized and says so). The applied pass and
 * the skip each print one stderr line; a failed pass (nonzero exit, an
 * invalid output) is one clean exit-1 error and the caller never writes
 * what it returned — the module is only shipped when the pass succeeded or
 * never ran. The commands that produce artifacts (`rho build`, `rho
 * package`) call this; run and test are dev loops and build plain.
 */
function wasmOptPass(
  wasm: Uint8Array<ArrayBufferLike>,
  opts: { level: "1" | "2" | "3"; explicit: boolean; manifestWasmOpt: boolean | undefined },
): Uint8Array<ArrayBufferLike> {
  const outcome = withWasmOptErrors(() => applyWasmOpt(wasm, opts));
  if (outcome.line !== undefined) console.error(outcome.line);
  return outcome.wasm;
}

/**
 * The value of a `--initial-pages` / `--max-pages` flag: a decimal integer
 * in the wasm memory-limit range 1..65536, or a clean exit-1 error naming
 * the flag and the constraint. Undefined when the flag was not given.
 */
function pagesFlagValue(flag: string, values: Map<string, string>): number | undefined {
  const raw = values.get(flag);
  if (raw === undefined) return undefined;
  if (!/^[0-9]+$/.test(raw)) {
    console.error(`error: ${flag} must be an integer, found '${raw}'`);
    process.exit(USAGE_EXIT);
  }
  const pages = parseInt(raw, 10);
  if (pages < 1 || pages > 65536) {
    console.error(`error: ${flag} must be between 1 and 65536, found ${raw}`);
    process.exit(USAGE_EXIT);
  }
  return pages;
}

/**
 * The value of a `--stack-budget` flag: a decimal integer from 0 to 2^31-1,
 * in bytes, where 0 disables the stack-budget check, or a clean exit-1 error
 * naming the flag and the constraint. Undefined when the flag was not given.
 */
function stackBudgetFlagValue(flag: string, values: Map<string, string>): number | undefined {
  const raw = values.get(flag);
  if (raw === undefined) return undefined;
  if (!/^[0-9]+$/.test(raw)) {
    console.error(`error: ${flag} must be an integer, found '${raw}'`);
    process.exit(USAGE_EXIT);
  }
  const budget = parseInt(raw, 10);
  if (budget > 0x7fffffff) {
    console.error(`error: ${flag} must be at most 2147483647, found ${raw}`);
    process.exit(USAGE_EXIT);
  }
  return budget;
}

/**
 * The value of a `--timeout` flag: a non-negative number of seconds, where
 * 0 disables the limit, or a clean exit-1 error naming the flag and the
 * constraint. Undefined when the flag was not given (the caller applies its
 * own default — `rho test` bounds each file at 60 seconds).
 */
function timeoutFlagValue(values: Map<string, string>): number | undefined {
  const raw = values.get("--timeout");
  if (raw === undefined) return undefined;
  const seconds = Number(raw);
  if (raw === "" || !Number.isFinite(seconds) || seconds < 0) {
    console.error(`error: --timeout must be a non-negative number of seconds, found '${raw}'`);
    process.exit(USAGE_EXIT);
  }
  return seconds;
}

/** What the command's own flags name of the build options, before merging. */
interface BuildFlagOverrides {
  /** Collect the loop vectorizer's per-loop remarks (--vectorize-report). */
  vectorizeReport?: boolean;
  /** `--oom-hook`: build with `oom: "hook"` regardless of the manifest. */
  oomHook?: boolean;
  initialPages?: number;
  maxPages?: number;
  fixedMemory?: boolean;
  /** `--stack-budget N` in bytes (0 disables the check), overriding the manifest key. */
  stackBudget?: number;
  /** `--set NAME=value` (repeatable), overriding the manifest's `[build.define]` per key. */
  define?: Record<string, string>;
  /** `--build-id <none|content|hash|string>`, mapped onto the compiler's EmitOptions.buildId. */
  buildId?: string;
  /** `--opt <none|size|speed>`, mapped onto the compiler's ProjectOptions.opt. */
  opt?: "none" | "size" | "speed";
  /** `--sourcemap[=embedded]` (bare spells external), overriding the manifest key. */
  sourcemap?: "external" | "embedded";
}

/**
 * The `--set NAME=value` spellings a parsed argument set carries, as the
 * override table the compiler's `EmitOptions.define` takes. Each entry
 * splits at the FIRST `=` (a value may carry more); an entry without an `=`
 * or with an empty name is a clean usage error naming the flag's shape.
 */
function setFlagValues(multiValues: Map<string, string[]>): Record<string, string> | undefined {
  const entries = multiValues.get("--set");
  if (entries === undefined) return undefined;
  const define: Record<string, string> = {};
  for (const entry of entries) {
    const eq = entry.indexOf("=");
    const name = eq === -1 ? entry : entry.slice(0, eq);
    const value = eq === -1 ? undefined : entry.slice(eq + 1);
    if (eq === -1 || name === "" || value === undefined) {
      console.error(
        `error: --set expects NAME=value — an override name, an '=', and the value ('${entry}' does not spell one)`,
      );
      process.exit(USAGE_EXIT);
    }
    if (define[name] !== undefined) {
      console.error(`error: --set names '${name}' twice — one value per constant`);
      process.exit(USAGE_EXIT);
    }
    define[name] = value;
  }
  return define;
}

/**
 * The `--build-id` spelling, mapped onto the compiler's `EmitOptions.buildId`:
 * `none` (the default when the flag is absent) is no identity at all,
 * `content` and `hash` pass through as the compiler's two computed modes
 * (`hash` is `module-hash` there — the digest over the module's pre-section
 * bytes), and any other spelling is a literal recorded verbatim.
 */
function buildIdFlagValue(values: Map<string, string>): string | undefined {
  const raw = values.get("--build-id");
  if (raw === undefined) return undefined;
  if (raw === "none") return undefined;
  if (raw === "hash") return "module-hash";
  if (raw === "content" || raw === "module-hash") return raw;
  if (raw === "") {
    console.error(`error: --build-id expects none, content, hash, or a literal identity string`);
    process.exit(USAGE_EXIT);
  }
  return raw;
}

/**
 * The `--opt` spelling, mapped onto the compiler's `ProjectOptions.opt`:
 * `none` skips every optimizing IR pass (the level a compiler bug is
 * debugged against), `size` runs the shrink passes with the unrolls off and
 * the inline budgets at half, `speed` (the default when the flag is absent)
 * is the full release pipeline. Orthogonal to `--profile`/`--debug`, which
 * shape what the passes emit, not which of them run.
 */
function optLevelFlagValue(values: Map<string, string>): "none" | "size" | "speed" | undefined {
  const raw = values.get("--opt");
  if (raw === undefined) return undefined;
  if (raw === "none" || raw === "size" || raw === "speed") return raw;
  console.error(`error: --opt expects none, size, or speed, found '${raw === "" ? "no value" : raw}'`);
  process.exit(USAGE_EXIT);
}

/** Read the command's build-option flags out of a parsed argument set. */
function buildFlagOverrides(
  flags: Set<string>,
  values: Map<string, string>,
  multiValues?: Map<string, string[]>,
): BuildFlagOverrides {
  const overrides: BuildFlagOverrides = {};
  const initialPages = pagesFlagValue("--initial-pages", values);
  if (initialPages !== undefined) overrides.initialPages = initialPages;
  const maxPages = pagesFlagValue("--max-pages", values);
  if (maxPages !== undefined) overrides.maxPages = maxPages;
  if (flags.has("--fixed-memory")) overrides.fixedMemory = true;
  if (flags.has("--oom-hook")) overrides.oomHook = true;
  if (flags.has("--vectorize-report")) overrides.vectorizeReport = true;
  const stackBudget = stackBudgetFlagValue("--stack-budget", values);
  if (stackBudget !== undefined) overrides.stackBudget = stackBudget;
  const define = multiValues !== undefined ? setFlagValues(multiValues) : undefined;
  if (define !== undefined) overrides.define = define;
  const buildId = buildIdFlagValue(values);
  if (buildId !== undefined) overrides.buildId = buildId;
  const opt = optLevelFlagValue(values);
  if (opt !== undefined) overrides.opt = opt;
  // `--sourcemap` is a value flag whose bare spelling was rewritten to
  // `=external` before the parser saw it, so a present value is always one
  // of the two spellings; anything else is a clean usage error.
  const sourcemap = values.get("--sourcemap");
  if (sourcemap !== undefined) {
    if (sourcemap !== "external" && sourcemap !== "embedded") {
      console.error(`error: --sourcemap expects 'external' or 'embedded' (bare means external), found '${sourcemap}'`);
      process.exit(USAGE_EXIT);
    }
    overrides.sourcemap = sourcemap;
  }
  return overrides;
}

/**
 * The `[features]` selection one build compiles with: the manifest's
 * default-on names plus the `--features` spellings (features are additive —
 * a name joins the set, the table's default state is what a build without
 * the flag compiles with; turning a default-on feature off is the
 * manifest's edit). `undefined` when the project declares no features and
 * none were spelled: the compile option stays unset and the cfg vocabulary
 * is the wasm tiers alone. A spelled name the table does not declare is a
 * usage refusal naming the table — a typo never silently compiles a
 * different program.
 */
function enabledUnitFeatures(manifest: Manifest, featureOverride?: string[]): {
  declared: string[];
  enabled: string[];
} | undefined {
  const declared = manifest.features.map((feature) => feature.name);
  const spelled = featureOverride ?? [];
  for (const name of spelled) {
    if (!declared.includes(name)) {
      const table = declared.length > 0
        ? `the manifest's [features] table declares: ${declared.join(", ")}`
        : "the manifest's [features] table names no feature — declare it first (name = true|false)";
      console.error(`error: --features names '${name}', but ${table}`);
      process.exit(USAGE_EXIT);
    }
  }
  if (manifest.features.length === 0 && spelled.length === 0) return undefined;
  const defaults = manifest.features.filter((feature) => feature.on).map((feature) => feature.name);
  const enabled = [...new Set([...defaults, ...spelled])];
  return { declared, enabled };
}

/**
 * The `--features a,b` spellings as the name list: commas split, the
 * pieces trimmed, an empty piece is a usage error, a repeated name is a
 * usage error (one spelling per feature — the additive law reads cleaner
 * than a silent dedupe). Undefined when the flag is absent.
 */
function featuresFlagValue(values: Map<string, string>): string[] | undefined {
  const raw = values.get("--features");
  if (raw === undefined) return undefined;
  const names = raw.split(",").map((piece) => piece.trim());
  for (const name of names) {
    if (name === "") {
      console.error(`error: --features expects a comma-separated name list, found an empty name in '${raw}'`);
      process.exit(USAGE_EXIT);
    }
  }
  const dup = names.find((name, i) => names.indexOf(name) !== i);
  if (dup !== undefined) {
    console.error(`error: --features names '${dup}' twice — one spelling per feature`);
    process.exit(USAGE_EXIT);
  }
  return names;
}

/**
 * The `--inline-max-bytes <N>` spelling as the byte threshold: a
 * non-negative integer (0 — the default — never inlines). Anything else is
 * a usage refusal naming the shape.
 */
function inlineMaxBytesFlagValue(values: Map<string, string>): number | undefined {
  const raw = values.get("--inline-max-bytes");
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    console.error(`error: --inline-max-bytes expects a non-negative integer (bytes), found '${raw}'`);
    process.exit(USAGE_EXIT);
  }
  return parsed;
}

/**
 * The host's mode decides debug: one precedence in every host.
 * The CLI's commands carry their own default mode — run and test default
 * to the dev profile when the manifest defines one, build, bench and
 * package to release — spelled here, one entry per command.
 */
const COMMAND_MODES: Record<string, "dev" | "release"> = {
  run: "dev",
  test: "dev",
  build: "release",
  package: "release",
  bench: "release",
};

/** Print the shared host lines the CLI's way: stderr, and an error level exits 1. */
function printModeLines(lines: HostLogLine[]): void {
  for (const line of lines) {
    // Quiet drops the progress chatter — the INFO selection line; a
    // warning and an error are diagnostics, they always print.
    if (line.level === "info") logInfo(formatHostLine(line));
    else console.error(formatHostLine(line));
    if (line.level === "error") process.exit(1);
  }
}

/**
 * The build-configuration base a command compiles with, through the
 * one precedence chain: an explicit `--profile <name>` (or the `--debug`
 * one-off flag) beats everything; otherwise the profile the command's mode
 * maps to (`[profiles.dev]` for run/test, `[profiles.release]` for
 * build/package) layers over `[build]` when the manifest defines it; `[build]`
 * alone otherwise; the compiler's defaults for a command outside any
 * manifest. Every automatic decision logs its mode, its signal and its
 * profile (one INFO line, stderr) — and logs nothing when nothing resolved,
 * so a manifest-less run and a manifest without the mode's profile table
 * print exactly what they always printed. The warning law rides the
 * resolution: a release build with debug (or alloc-log, or coverage) on
 * warns; `RHO_STRICT=1` makes the warning an error.
 *
 * `cmd` names the command (`rho run`) and its default mode; `fileMode` adds
 * the note that the manifest above a named FILE shaped this compile — the
 * honoring the line names. Profile errors (an unknown name, a layer
 * conflict, `--profile` without a manifest) are clean usage-refusal
 * errors (exit 2), exactly the shape the flag validators keep.
 */
function activeBuildBase(
  manifest: Manifest | undefined,
  values: Map<string, string>,
  flags: Set<string>,
  cmd: { name: string; fileMode?: string },
): BuildConfig {
  const mode = COMMAND_MODES[cmd.name] ?? "dev";
  const profileName = values.get("--profile");
  if (profileName !== undefined) {
    // Explicit selection: the profiles module validates the name and the
    // cross-layer conflicts, exiting cleanly on either.
    let base: BuildConfig;
    try {
      base = resolveActiveBuild(manifest, profileName).base;
    } catch (err) {
      if (err instanceof ProfileError) {
        console.error(`error: ${err.message}`);
        process.exit(USAGE_EXIT);
      }
      throw err;
    }
    const decision = resolveHostBuild({
      host: `rho ${cmd.name}`,
      manifest,
      mode,
      signal: `--profile ${profileName}`,
      profile: profileName,
      ...(flags.has("--debug") ? { debug: true } : {}),
    });
    printModeLines(decision.lines);
    return decision.base;
  }
  const decision = resolveHostBuild({
    host: `rho ${cmd.name}`,
    manifest,
    mode,
    signal: "command default",
    ...(flags.has("--debug") ? { debug: true } : {}),
    ...(cmd.fileMode !== undefined && manifest !== undefined
      ? { decisionNote: `manifest ${displayPath(manifest.filePath)} above ${displayPath(cmd.fileMode)}` }
      : {}),
  });
  printModeLines(decision.lines);
  return decision.base;
}

/**
 * Merge the active build configuration — the `[build]` section, or the
 * selected profile layered over it (`--profile`) — with the command's flags,
 * each flag overriding its manifest or profile key, into the compiler's
 * `EmitOptions`. `--fixed-memory` pins the memory maximum at the initial
 * size, so it overrides any maximum too; a flag-named maximum below the
 * effective initial size is a clean error. The manifest's own cross-key laws
 * are checked when it loads, and a profile that conflicts with `[build]`
 * across layers is rejected at profile activation — a flag stays an
 * override. The stack budget spells 0 as "disabled" (TOML and flags cannot
 * write the compiler's `false`), which maps to `stackBudget: false`; an unset
 * key keeps the compiler's default. The feature gates (`features`, `debug`)
 * carry through from the active configuration; no flag overrides them.
 * The allocation log rides `[build] alloc-log` and is implied by the debug
 * build (`debug = true` — a debugging build carries the leak report's side
 * table, the same law that ties the overflow checks to the same flag).
 */
function resolveBuildOptions(
  manifestBuild: BuildConfig | undefined,
  overrides: BuildFlagOverrides,
  hostTarget?: string,
): EmitOptions {
  const base = manifestBuild ?? DEFAULT_BUILD;
  const initialPages = overrides.initialPages ?? base.initialPages;
  const fixedMemory = overrides.fixedMemory === true || base.fixedMemory;
  let maxPages = overrides.maxPages ?? base.maxPages;
  if (fixedMemory) {
    maxPages = undefined;
  } else if (maxPages !== undefined && initialPages !== undefined && maxPages < initialPages) {
    console.error(`error: --max-pages (${maxPages}) must be at least --initial-pages (${initialPages})`);
    process.exit(USAGE_EXIT);
  }
  const rawStackBudget = overrides.stackBudget ?? base.stackBudget;
  const allocLog = base.debug === true || base.debug === "full" || base.allocLog === true;
  // The override table: the manifest's `[build.define]`, with the command's
  // `--set` spellings over it per key (flags win last, the same chain every
  // other build key rides).
  const define =
    overrides.define !== undefined || base.define !== undefined
      ? { ...(base.define ?? {}), ...(overrides.define ?? {}) }
      : undefined;
  return {
    oom: overrides.oomHook === true ? "hook" : base.oom,
    ...(overrides.vectorizeReport === true || base.vectorizeReport === true ? { vectorizeReport: true } : {}),
    ...(initialPages !== undefined ? { initialPages } : {}),
    ...(fixedMemory ? { fixedMemory: true } : {}),
    ...(maxPages !== undefined ? { maxPages } : {}),
    ...(base.sharedRegionBytes !== undefined ? { sharedRegionBytes: base.sharedRegionBytes } : {}),
    ...(rawStackBudget !== undefined ? { stackBudget: rawStackBudget === 0 ? false : rawStackBudget } : {}),
    ...(base.moduleName !== undefined ? { moduleName: base.moduleName } : {}),
    ...(base.features !== undefined ? { features: base.features } : {}),
    ...(base.debug !== undefined ? { debug: base.debug } : {}),
    ...(base.overflow !== undefined ? { overflow: base.overflow } : {}),
    ...(base.panic !== undefined ? { panic: base.panic } : {}),
    ...(base.coverage === true ? { coverage: true } : {}),
    ...(allocLog ? { allocLog: true } : {}),
    ...(base.cycleCollector === true ? { cycleCollector: true } : {}),
    ...(base.heapReset === true ? { heapReset: true } : {}),
    ...(base.canonical === "flat" ? { canonical: "flat" as const } : {}),
    ...(base.staticClosures === true ? { staticClosures: true } : {}),
    ...(base.allowLeaks === true ? { allowLeaks: true } : {}),
    ...(define !== undefined ? { define } : {}),
    // The comptime budgets: the manifest's `[build.comptime]` ceilings, handed
    // to the compiler the checker drain reads.
    ...(base.comptime !== undefined ? { comptime: base.comptime } : {}),
    ...(overrides.buildId !== undefined ? { buildId: overrides.buildId } : {}),
    // The source map: the flag overrides the manifest key (the help's law —
    // "[build] sourcemap spells the same"), and the sources mode rides the
    // active configuration alone (`embed` by default, `paths` the
    // publishable spelling `rho pack`'s privacy gate holds maps to).
    ...(overrides.sourcemap !== undefined || base.sourcemap !== undefined
      ? { sourcemap: overrides.sourcemap ?? base.sourcemap }
      : {}),
    ...(base.sourcemapSources !== undefined ? { sourcemapSources: base.sourcemapSources } : {}),
    // The [host].target: the cfg(target(…)) arms' selection input, and the
    // name the module's rho_abi section records (the target-<name> policy).
    ...(hostTarget !== undefined ? { target: hostTarget } : {}),
  };
}

/**
 * The declarations path for a built module: the module's output path with
 * its extension replaced by `.d.ts` (`out.wasm` becomes `out.d.ts`); a path
 * with no extension gains one.
 */
function declarationsPath(output: string): string {
  const ext = extname(output);
  return ext !== "" ? output.slice(0, output.length - ext.length) + ".d.ts" : output + ".d.ts";
}

/**
 * The glue path for a built module: the module's output path with its
 * extension replaced by `.js` (`out.wasm` becomes `out.js`); a path with no
 * extension gains one.
 */
function gluePath(output: string): string {
  const ext = extname(output);
  return ext !== "" ? output.slice(0, output.length - ext.length) + ".js" : output + ".js";
}

/**
 * The module name the generated TypeScript surface derives its names from
 * (`rhoTsNames`): the manifest's `module-name` when set, else the output
 * artifact's basename without its extension — `build/app.wasm` names `app`,
 * the default `target/<name>/<name>.wasm` names the manifest's package name.
 * Every generated file the CLI writes is named, so its exported types
 * (`AppRhoModule`, `AppRhoError`, ...) cannot collide with another module's
 * in one importing source.
 */
function tsModuleName(explicit: string | undefined, output: string): string {
  if (explicit !== undefined) return explicit;
  const base = basename(output);
  const ext = extname(base);
  return ext !== "" ? base.slice(0, base.length - ext.length) : base;
}

/**
 * The `--web` tail of `rho build`: write an ES-module JS glue beside the
 * module (see `gluePath`) plus the glue's TypeScript declarations (see
 * `declarationsPath`). The glue instantiates the module with exactly the
 * imports it declares — an empty import object for a library module, WASI
 * shims for a program — and exposes one validated method per export, so a
 * wrong call raises TypeError instead of trapping. A module without a
 * readable `rho_abi` section writes nothing and says so. The generated
 * TypeScript names derive from the module's name — the manifest's
 * `module-name`, else the output artifact's basename (`tsModuleName`) — so
 * two modules' glues import into one source without identifier collisions.
 * `web` (the manifest's `[web]` section) carries the per-export view-mode
 * and char configuration, which the glue generator validates against the
 * module's own signatures — a key naming something the module does not carry
 * is a hard error, never a silent fall-back to copy.
 */
/**
 * The source map's compact glue table: the map JSON's mappings decoded into
 * the `[moduleOffset, sourceIndex, line, column]` rows the generated glue
 * embeds (the runtime's own parser — the same decode DevTools's consumer
 * runs). The sources ride as the map's `sources` array; the frames keep the
 * map's byte order (ascending offsets), which the translator's binary
 * search relies on.
 */
function mapToGlueTable(mapJson: string): { sources: string[]; frames: Array<[number, number, number, number]> } {
  const parsed = parseWasmSourceMap(mapJson);
  return {
    sources: parsed.sources,
    frames: parsed.frames.map((row) => {
      const [offset, source, line, column] = Array.isArray(row) ? row : [row.offset, row.source, row.line, row.column];
      return [offset, source, line, column] as [number, number, number, number];
    }),
  };
}

function writeWebGlue(
  wasm: Uint8Array,
  output: string,
  moduleName?: string,
  web?: WebConfig,
  debug?: GlueDebugCarry,
  sourceMap?: { sources: string[]; frames: Array<[number, number, number, number]> },
  inlineBytes?: Uint8Array,
): void {
  let declaredImports: ModuleImport[];
  try {
    // A copy, so the bytes back a plain ArrayBuffer (the DOM BufferSource
    // type rejects a SharedArrayBuffer view, which the compile result only
    // names in its widest form).
    declaredImports = WebAssembly.Module.imports(new WebAssembly.Module(wasm.slice())) as ModuleImport[];
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to inspect the module's imports: ${msg}`);
    process.exit(1);
  }
  let generated: ReturnType<typeof generateGlue>;
  try {
    generated = generateGlue(wasm, declaredImports, {
      moduleName: tsModuleName(moduleName, output),
      // The glue reads its sibling module when load() is called without the
      // bytes — the wasm the build writes beside the glue (see gluePath) —
      // unless the module fit the --inline-max-bytes threshold and the
      // bytes are embedded instead: one self-contained file, no fetch.
      ...(inlineBytes !== undefined ? { inlineBytes } : { wasmName: basename(output) }),
      ...(web?.views !== undefined ? { views: web.views } : {}),
      ...(web?.chars !== undefined ? { chars: web.chars } : {}),
      ...(web?.results !== undefined ? { results: web.results } : {}),
      ...(debug !== undefined ? { debug } : {}),
      ...(sourceMap !== undefined ? { sourceMap } : {}),
    });
  } catch (err) {
    if (err instanceof GlueConfigError) {
      console.error(`error: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
  if (generated === undefined) {
    console.log(
      `note: ${displayPath(gluePath(output))} not written — the module carries no rho_abi section (or one this compiler cannot read)`,
    );
    return;
  }
  const jsPath = gluePath(output);
  const dtsPath = declarationsPath(output);
  try {
    writeFileSync(jsPath, generated.js, "utf8");
    writeFileSync(dtsPath, generated.dts, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to write the glue: ${msg}`);
    process.exit(1);
  }
  const plural = generated.exports === 1 ? "" : "s";
  console.log(`wrote ${displayPath(jsPath)} (glue, ${generated.exports} export${plural})`);
  console.log(`wrote ${displayPath(dtsPath)} (glue declarations)`);
  if (inlineBytes !== undefined) {
    console.log(
      `note: the glue embeds the module (${inlineBytes.length} bytes, at or below the --inline-max-bytes threshold) — load() needs no sibling fetch`,
    );
  }
  if (generated.skipped.length > 0) {
    console.log(`note: skipped ${generated.skipped.join(", ")}`);
  }
}

/**
 * The byte loader the lib build's `<name>.js` glue carries as its default
 * export's tail: read `<name>.wasm` from beside the glue file — Node's fs
 * through `process.getBuiltinModule` (never a top-level `node:` import, so
 * a browser bundler has nothing to stub and a Node run of the same bundle
 * still reaches the real modules), or `fetch` everywhere else. The URL is
 * `new URL("./<name>.wasm", import.meta.url)`, which stays correct through
 * an `npm install` (the .wasm ships in the same directory as the .js) and
 * a plain filesystem checkout alike.
 */
function libLoaderJs(wasmName: string): string {
  return [
    ``,
    `// The package's loader: reads ${wasmName} from beside this file (Node fs or`,
    `// fetch) and instantiates it once per load() call. Bundled apps consume the`,
    `// pair through @play-rho/vite-plugin instead, which serves the .wasm itself.`,
    `async function __rhoLoadPackageBytes(url) {`,
    `  if (typeof process !== "undefined" && process.versions?.node) {`,
    `    const { readFile } = process.getBuiltinModule("node:fs/promises");`,
    `    const { fileURLToPath } = process.getBuiltinModule("node:url");`,
    `    return readFile(fileURLToPath(url));`,
    `  }`,
    `  const response = await fetch(url);`,
    `  return response.arrayBuffer();`,
    `}`,
  ].join("\n");
}

/**
 * The `--lib` tail of `rho build`: write the publishable artifact set into
 * `outDir` — `<name>.wasm`, `<name>.js` (the same module-prefixed ES-module
 * glue `--web` generates, plus the package tail the shape spells),
 * `<name>.d.ts`, the `abi.json` and the `package.json`. Every generated
 * TypeScript name carries the module's name as its prefix (`rhoTsNames`), so
 * two libraries' artifact sets import into one app without identifier
 * collisions — the law the multi-module story is built on. The package
 * document carries no toolchain marker: the shape is what the entry IS (a
 * consumer imports it and the shipped loader answers), and the wasm's own
 * `rho_abi` section is the ABI record.
 *
 * The default shape is `standalone`: the module is the ordinary static
 * `library: true` build (no `rho.core` import), the glue embeds the frozen
 * runtime bundle (no undeclared import, nothing to install beside the
 * tarball), the module initializes once at import, every exported
 * function/member is a direct named export, and the module object is the
 * default export. `--shared` keeps the dynamic-core shape: the module
 * imports the shared `rho.core` surface, and its loader makes
 * `options.core` optional — an explicit core stays the override, a load
 * without one creates the default core through the runtime package's
 * `createCore` (the dependency the package declares). `--both` adds the
 * explicit-core loader beside it at `./core` — one wasm, one abi.json,
 * each loader holding one law.
 */
function writeLibPackage(
  wasm: Uint8Array,
  outDir: string,
  name: string,
  moduleName: string | undefined,
  web: WebConfig | undefined,
  meta: { version: string; description?: string; license?: string },
  /** The package shape: "standalone" — the default, self-contained — or the dynamic-core loader flavors ("explicit", "shared", or both). */
  shape: "standalone" | readonly ("explicit" | "shared")[],
  report?: { coreVersion: { major: number; minor: number }; heapStart: number },
  /**
   * The build's source map JSON (`--sourcemap`), for the external spelling:
   * written as `<name>.wasm.map` beside `<name>.wasm` — the exact name the
   * module's `sourceMappingURL` section spells — and added to the package's
   * `files`, so a published facade's map rides the tarball and DevTools
   * resolves the section against a real sibling. Absent (embedded or no
   * map): no side file, and `files` names none.
   */
  sourceMap?: string,
): void {
  const moduleTsName = moduleName ?? name;
  let declaredImports: ModuleImport[];
  try {
    declaredImports = WebAssembly.Module.imports(new WebAssembly.Module(wasm.slice())) as ModuleImport[];
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to inspect the module's imports: ${msg}`);
    process.exit(1);
  }
  const standalone = shape === "standalone";
  const flavors: readonly ("explicit" | "shared")[] = standalone ? [] : shape;
  const sharedWanted = flavors.includes("shared");
  const explicitWanted = flavors.includes("explicit");
  // Both flavors requested: the auto-core loader is the package's main
  // entry (the zero-configuration reading is the default one) and the
  // explicit-core loader rides the `./core` subpath — one wasm, one
  // abi.json, two loaders each holding one law.
  const primary: "explicit" | "shared" = sharedWanted ? "shared" : "explicit";
  // The artifact list walks the primary flavor first, whatever order the
  // caller spelled, so the package's files read main-entry-first.
  const ordered = [primary, ...flavors.filter((flavor) => flavor !== primary)];
  const names = rhoTsNames(moduleTsName);
  const wasmName = `${name}.wasm`;
  const jsName = `${name}.js`;
  const dtsName = `${name}.d.ts`;
  const abiJsonName = `${name}.abi.json`;
  // The dynamic flavors' file names ride the primary/secondary split.
  const jsNameOf = (flavor: "explicit" | "shared"): string =>
    flavor === primary ? jsName : `${name}.core.js`;
  const dtsNameOf = (flavor: "explicit" | "shared"): string =>
    flavor === primary ? dtsName : `${name}.core.d.ts`;
  const dynamicOf = (flavor: "explicit" | "shared") => ({
    coreMajor: report!.coreVersion.major,
    coreMinor: report!.coreVersion.minor,
    heapStart: report!.heapStart,
    poolBase: DYNAMIC_POOL_BASE,
    ...(flavor === "shared" ? { shared: true } : {}),
  });
  if (!standalone && report === undefined) {
    console.error(
      "error: the dynamic library flavors need the build report's core version and heap start",
    );
    process.exit(1);
  }
  const generated = new Map<"explicit" | "shared", NonNullable<ReturnType<typeof generateGlue>>>();
  let standaloneGlue: NonNullable<ReturnType<typeof generateGlue>> | undefined;
  if (standalone) {
    let one: ReturnType<typeof generateGlue>;
    try {
      one = generateGlue(wasm, declaredImports, {
        moduleName: moduleTsName,
        ...(web?.views !== undefined ? { views: web.views } : {}),
        ...(web?.chars !== undefined ? { chars: web.chars } : {}),
        ...(web?.results !== undefined ? { results: web.results } : {}),
        wasmName,
        // The standalone glue carries its machinery: the frozen runtime
        // bundle replaces the import — no undeclared import, nothing to
        // install beside the tarball.
        vendoredRuntime: libRuntimeBundle(),
      });
    } catch (err) {
      if (err instanceof GlueConfigError) {
        console.error(`error: ${err.message}`);
        process.exit(1);
      }
      throw err;
    }
    if (one === undefined) {
      console.error(
        "error: the compiled module carries no rho_abi section (or one this compiler cannot read) — nothing to package",
      );
      process.exit(1);
    }
    standaloneGlue = one;
  } else {
    for (const flavor of flavors) {
      let one: ReturnType<typeof generateGlue>;
      try {
        one = generateGlue(wasm, declaredImports, {
          moduleName: moduleTsName,
          ...(web?.views !== undefined ? { views: web.views } : {}),
          ...(web?.chars !== undefined ? { chars: web.chars } : {}),
          ...(web?.results !== undefined ? { results: web.results } : {}),
          wasmName,
          dynamic: dynamicOf(flavor),
        });
      } catch (err) {
        if (err instanceof GlueConfigError) {
          console.error(`error: ${err.message}`);
          process.exit(1);
        }
        throw err;
      }
      if (one === undefined) {
        console.error(
          "error: the compiled module carries no rho_abi section (or one this compiler cannot read) — nothing to package",
        );
        process.exit(1);
      }
      generated.set(flavor, one);
    }
  }
  // The package tails. The standalone shape initializes once at import and
  // re-exports the module surface directly; the dynamic flavors keep the
  // loader function a host aims at its own core instance (the explicit
  // flavor) or lets a load without options.core create the default core
  // through the runtime package (the shared flavor). In all of them, the
  // named `load<Name>(source?, options?)` and `compile<Name>` stay exactly
  // as the glue body spells them.
  const loadFromUrl = `load${names.prefix}FromUrl`;
  const jsOf = (flavor: "explicit" | "shared"): string => {
    const one = generated.get(flavor)!;
    return [
      one.js,
      libLoaderJs(wasmName),
      ``,
      `export default async function ${loadFromUrl}(options) {`,
      `  return ${names.load}(await __rhoLoadPackageBytes(new URL(${JSON.stringify(`./${wasmName}`)}, import.meta.url)), options);`,
      `}`,
      ``,
    ].join("\n");
  };
  const dtsOf = (flavor: "explicit" | "shared"): string => {
    const one = generated.get(flavor)!;
    return [
      one.dts,
      ``,
      `/**`,
      ` * Loads the module from ${wasmName}, read from beside this package's`,
      ` * ${jsNameOf(flavor)} (Node fs or fetch). Same surface as ${names.load}: one`,
      ` * validated method per export on the returned module.`,
      ` */`,
      `export default function ${loadFromUrl}(options?: ${names.loadOptions}): Promise<${names.module}>;`,
      ``,
    ].join("\n");
  };
  // The ABI's fourth artifact: the per-module instance of
  // spec/abi.md's chapters 1, 3 and 5 — identity, the boundary (every
  // export's signature and the exported types' shape records), and — the
  // dynamic flavors only — the memory law (where this module's static data
  // sits in the shared linear memory, where the shared heap begins) and the
  // core version pair riding the section. A consumer reads it without
  // parsing the wasm.
  const abiJson = generateAbiJson(wasm, {
    // A module is named or the artifact refuses: the manifest's
    // `module-name`, else the output artifact's basename (moduleTsName).
    moduleName: moduleTsName,
    ...(!standalone
      ? { dynamic: { staticDataBase: DYNAMIC_POOL_BASE, heapStart: report!.heapStart } }
      : {}),
  });
  if (abiJson === undefined) {
    console.error("error: the compiled module carries no rho_abi section — no abi.json to write");
    process.exit(1);
  }
  // The package manifest the shapes spell. The standalone shape is the
  // complete, publishable document: every field is final — the name,
  // version, description and license ride the rho.toml `[package]` table
  // (the description generated when the author spelled none), and no
  // toolchain marker rides the field list — the shape is what the entry is,
  // and the wasm's rho_abi section is the ABI record. Nothing here awaits a
  // hand edit, and no runtime dependency rides the field list: the glue
  // carries its machinery. The dynamic flavors keep the skeleton to fill in
  // before publishing: the shared flavor's loader imports its machinery
  // from the runtime package (the auto-core leg creates the default core
  // through it), so the package declares the dependency — a fresh
  // consumer's install resolves it, no repo, no hand wiring. The
  // explicit-only skeleton stays dependency-free exactly as before.
  // The exports map carries every entry the package serves; the
  // "./package.json" row is the npm convention for exposing the manifest
  // itself to tooling that resolves it through the package's own name.
  const exportsMap: Record<string, { types: string; default: string } | string> = standalone
    ? {
        ".": { types: `./${dtsName}`, default: `./${jsName}` },
        "./package.json": "./package.json",
      }
    : {
        ".": { types: `./${dtsNameOf(primary)}`, default: `./${jsNameOf(primary)}` },
      };
  if (!standalone && explicitWanted && sharedWanted) {
    exportsMap["./core"] = { types: `./${dtsNameOf("explicit")}`, default: `./${jsNameOf("explicit")}` };
  }
  const files: string[] = standalone
    ? [wasmName, ...(sourceMap !== undefined ? [`${wasmName}.map`] : []), jsName, dtsName, abiJsonName]
    : [
        wasmName,
        ...(sourceMap !== undefined ? [`${wasmName}.map`] : []),
        ...ordered.flatMap((flavor) => [jsNameOf(flavor), dtsNameOf(flavor)]),
        abiJsonName,
      ];
  const packageJson = JSON.stringify(
    standalone
      ? {
          name,
          version: meta.version,
          description: meta.description ?? `rho library ${name}`,
          type: "module",
          exports: exportsMap,
          types: `./${dtsName}`,
          files,
          // The floor is the generated package's own, not the toolchain's:
          // the glue reads its sibling wasm through process.getBuiltinModule,
          // which the v20 line first ships in v20.16.0 — a consumer runs the
          // package there even though building it needs Node >= 24.
          engines: { node: ">=20.16.0" },
          sideEffects: false,
          license: meta.license ?? "UNLICENSED",
        }
      : {
          name,
          version: "0.0.0",
          description: `rho library ${name} — fill in the real name, version and description before publishing.`,
          type: "module",
          exports: exportsMap,
          types: `./${dtsNameOf(primary)}`,
          files,
          sideEffects: false,
          license: "MIT",
          ...(sharedWanted ? { dependencies: { "@play-rho/runtime": `^${runtimePackageVersion()}` } } : {}),
        },
    null,
    2,
  ) + "\n";
  const wasmPath = join(outDir, wasmName);
  const abiJsonPath = join(outDir, abiJsonName);
  const manifestPath = join(outDir, "package.json");
  // The standalone tail: the glue plus the direct named surface (the module
  // object rides the default export). A module export sharing a top-level
  // entry's name (`loadGeomlib`, `compileGeomlib`) cannot re-export under
  // it — the method stays on the module object, and the direct surface
  // skips it by name.
  const standaloneTail = standalone
    ? (() => {
        const reserved = new Set<string>([names.load, names.compile]);
        const members = standaloneGlue!.moduleMembers.filter((member) => !reserved.has(member));
        return {
          js: standaloneGlue!.js + standalonePackageJs({ names, wasmName, members }),
          dts: standaloneGlue!.dts + standalonePackageDts({ names, wasmName, members }),
        };
      })()
    : undefined;
  try {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(wasmPath, wasm);
    if (sourceMap !== undefined) {
      // The map rides as `<name>.wasm.map` — the exact name the module's
      // `sourceMappingURL` section spells — so a shipped facade's section
      // resolves against a real sibling in the tarball.
      writeFileSync(join(outDir, `${wasmName}.map`), sourceMap, "utf8");
      console.log(`wrote ${displayPath(join(outDir, `${wasmName}.map`))} (${Buffer.byteLength(sourceMap, "utf8")} bytes)`);
    }
    if (standalone) {
      writeFileSync(join(outDir, jsName), standaloneTail!.js, "utf8");
      writeFileSync(join(outDir, dtsName), standaloneTail!.dts, "utf8");
    } else {
      for (const flavor of ordered) {
        writeFileSync(join(outDir, jsNameOf(flavor)), jsOf(flavor), "utf8");
        writeFileSync(join(outDir, dtsNameOf(flavor)), dtsOf(flavor), "utf8");
      }
    }
    writeFileSync(abiJsonPath, abiJson, "utf8");
    writeFileSync(manifestPath, packageJson, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to write the library package into '${displayPath(outDir)}': ${msg}`);
    process.exit(1);
  }
  console.log(`wrote ${displayPath(wasmPath)} (${wasm.length} bytes)`);
  if (standalone) {
    const plural = standaloneGlue!.exports === 1 ? "" : "s";
    console.log(`wrote ${displayPath(join(outDir, jsName))} (standalone glue, ${standaloneGlue!.exports} export${plural})`);
    console.log(`wrote ${displayPath(join(outDir, dtsName))} (glue declarations)`);
    console.log(`wrote ${displayPath(abiJsonPath)} (ABI identity and boundary signatures)`);
    console.log(`wrote ${displayPath(manifestPath)} (the publishable package document)`);
    if (standaloneGlue!.skipped.length > 0) {
      console.log(`note: skipped ${standaloneGlue!.skipped.join(", ")}`);
    }
  } else {
    for (const flavor of ordered) {
      const one = generated.get(flavor)!;
      const plural = one.exports === 1 ? "" : "s";
      // The established line keeps its shape (`glue + package loader, N
      // export(s)` — the pin other tools read); the flavor rides behind it.
      const kind =
        flavor === "shared"
          ? explicitWanted
            ? "the auto-core flavor (options.core optional)"
            : "the auto-core flavor (a load without options.core creates the default core)"
          : "the explicit-core flavor (options.core required)";
      console.log(`wrote ${displayPath(join(outDir, jsNameOf(flavor)))} (glue + package loader, ${one.exports} export${plural}, ${kind})`);
      console.log(`wrote ${displayPath(join(outDir, dtsNameOf(flavor)))} (glue declarations)`);
    }
    console.log(`wrote ${displayPath(abiJsonPath)} (ABI identity, memory layout and boundary signatures)`);
    console.log(`wrote ${displayPath(manifestPath)} (package skeleton — fill in name and version before publishing)`);
    const skipped = [...new Set(flavors.flatMap((flavor) => generated.get(flavor)!.skipped))];
    if (skipped.length > 0) {
      console.log(`note: skipped ${skipped.join(", ")}`);
    }
  }
}

/**
 * The npm version of this build's `@play-rho/runtime` — the dependency
 * range a shared library package's skeleton declares. Read once from the
 * runtime package's own manifest through the same resolution the embed's
 * ABI-pair reader uses; a missing version is a refused build, never a
 * guessed range.
 */
let cachedRuntimePackageVersion: string | undefined;
function runtimePackageVersion(): string {
  if (cachedRuntimePackageVersion === undefined) {
    const pkgJson = createRequire(import.meta.url).resolve("@play-rho/runtime/package.json");
    const parsed = JSON.parse(readFileSync(pkgJson, "utf8")) as { version?: unknown };
    if (typeof parsed.version !== "string" || parsed.version === "") {
      console.error(`error: ${displayPath(pkgJson)} carries no version — reinstall @play-rho/runtime`);
      process.exit(1);
    }
    cachedRuntimePackageVersion = parsed.version;
  }
  return cachedRuntimePackageVersion;
}

/**
 * The `--dts` tail of `rho build`: generate the module's TypeScript
 * declarations from its `rho_abi` section and write them next to it (see
 * `declarationsPath`). A module without a readable section, or without a
 * single function to declare on either side of the boundary — no `pub fn`
 * exports AND no extern imports the section records — writes nothing and
 * says so — a note, not an error: the module itself built fine. A module
 * that only IMPORTS (externs, no pub fns) still gets its file: the
 * declarations' imports interface types the host functions it expects,
 * which is the export-side story read backwards. The interface's name —
 * like every generated type name — carries the module's name as its prefix:
 * the manifest's `module-name`, else the output artifact's basename
 * (`tsModuleName`).
 */
function writeBuildDeclarations(wasm: Uint8Array, output: string, moduleName?: string): void {
  const dtsPath = declarationsPath(output);
  const generated = generateDeclarations(wasm, {
    moduleName: tsModuleName(moduleName, output),
  });
  if (generated === undefined) {
    console.log(
      `note: ${displayPath(dtsPath)} not written — the module carries no rho_abi section (or one this compiler cannot read)`,
    );
    return;
  }
  if (generated.exports === 0 && generated.imports === 0) {
    console.log(
      `note: ${displayPath(dtsPath)} not written — the module exports no functions to declare`,
    );
    return;
  }
  try {
    writeFileSync(dtsPath, generated.text, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to write '${displayPath(dtsPath)}': ${msg}`);
    process.exit(1);
  }
  const plural = generated.exports === 1 ? "" : "s";
  // An imports-only module declares no functions — what it writes is the
  // module-prefixed imports interface, so the summary names that instead of
  // a count of 0.
  const summary =
    generated.exports > 0
      ? `${generated.exports} declaration${plural}`
      : "the module's imports interface";
  console.log(`wrote ${displayPath(dtsPath)} (${summary})`);
  if (generated.skipped.length > 0) {
    console.log(`note: skipped ${generated.skipped.join(", ")}`);
  }
}

/**
 * A clean exit-1 refusal for `--wasmtime` with an `oom = "hook"` module:
 * wasmtime is a plain WASI engine and cannot provide the `rho.oom` import,
 * so the module needs the in-process engine.
 */
function refuseWasmtimeOomHook(): never {
  console.error(
    'error: module built with oom = "hook" needs the in-process engine; wasmtime cannot provide the hook',
  );
  process.exit(USAGE_EXIT);
}

/**
 * A clean exit-1 refusal for `--wasmtime` with a module that reads a
 * built-in host group: the module's import section names `rho_clock`
 * functions (the pair std/clock wraps, or a sibling extern a program
 * declared in the same namespace), `rho_canvas` functions (the surface
 * std/canvas wraps), `rho_webaudio` functions (the graph std/webaudio
 * wraps), `rho_serial` functions (the replay ports std/serial wraps),
 * `rho_webcodecs` functions (the frames and encoders web/webcodecs
 * wraps), `rho_webgl` functions (the replay contexts web/webgl wraps), or
 * the `rho_debug.step` hook (the instrumented
 * `debug = "full"` build's debugger leg), and wasmtime is a plain WASI
 * engine that links no host functions. The refused pairs are named, and so
 * is the way out — the in-process engine carries the built-in groups by
 * default.
 */
function refuseWasmtimeHostGroup(label: string, wasm: Uint8Array<ArrayBuffer>): void {
  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(wasm);
  } catch {
    return; // let the engine report an unreadable module
  }
  const wanted = WebAssembly.Module.imports(mod)
    .filter(
      (imp) =>
        imp.kind === "function" &&
        (imp.module === RHO_CLOCK_NAMESPACE ||
          imp.module === RHO_CANVAS_NAMESPACE ||
          imp.module === RHO_WEBAUDIO_NAMESPACE ||
          imp.module === RHO_SERIAL_NAMESPACE ||
          imp.module === RHO_WEBCODECS_NAMESPACE ||
          imp.module === RHO_WEBGL_NAMESPACE ||
          imp.module === RHO_WEBGPU_NAMESPACE ||
          imp.module === RHO_MIDI_NAMESPACE ||
          imp.module === RHO_DEBUG_NAMESPACE),
    )
    .map((imp) => `${imp.module}.${imp.name}`);
  // The process surface rides the preloaded bridge (exit forwards to the
  // engine's own proc_exit, the cancellation poll answers 0) — except the
  // interrupt registration, which no engine-host serves: a signal ends the
  // wasmtime process itself, so there is nothing to register against. The
  // refusal names the field and the alternative, before any spawn.
  const interruptWanted = WebAssembly.Module.imports(mod).some(
    (imp) => imp.kind === "function" && imp.module === RHO_PROCESS_NAMESPACE && imp.name.endsWith("armInterrupt"),
  );
  if (interruptWanted) {
    console.error(
      `error: module '${label}' registers an interrupt handler (${RHO_PROCESS_NAMESPACE}.armInterrupt) — wasmtime runs plain WASI commands and cannot dispatch one: a signal ends the engine's own process (drop the onInterrupt call — poll process.cancelled() and end with process.exit(code) — or drop --wasmtime to run with the built-in engine, where the registration refuses by name the same way)`,
    );
    process.exit(1);
  }
  if (wanted.length === 0) return;
  const clockWanted = wanted.some((name) => name.startsWith(`${RHO_CLOCK_NAMESPACE}.`));
  const audioWanted = wanted.some((name) => name.startsWith(`${RHO_WEBAUDIO_NAMESPACE}.`));
  const stepWanted = wanted.some((name) => name.startsWith(`${RHO_DEBUG_NAMESPACE}.`));
  const serialWanted = wanted.some((name) => name.startsWith(`${RHO_SERIAL_NAMESPACE}.`));
  const webcodecsWanted = wanted.some((name) => name.startsWith(`${RHO_WEBCODECS_NAMESPACE}.`));
  const webglWanted = wanted.some((name) => name.startsWith(`${RHO_WEBGL_NAMESPACE}.`));
  const webgpuWanted = wanted.some((name) => name.startsWith(`${RHO_WEBGPU_NAMESPACE}.`));
  const midiWanted = wanted.some((name) => name.startsWith(`${RHO_MIDI_NAMESPACE}.`));
  const group = clockWanted
    ? "clock"
    : audioWanted
      ? "audio graph"
      : stepWanted
        ? "step hook"
        : serialWanted
          ? "serial ports"
          : webcodecsWanted
            ? "webcodecs frames and encoders"
            : webglWanted
              ? "replay contexts"
              : webgpuWanted
                ? "WebGPU devices"
                : midiWanted
                  ? "MIDI devices"
                  : "canvas";
  console.error(
    `error: module '${label}' imports the host ${group} (${wanted.join(", ")}) — wasmtime runs plain WASI commands and cannot link host functions; drop --wasmtime to run with the built-in ${group === "step hook" ? "engine (the hook binds as a no-op unless a debugger drives it)" : group}`,
  );
  process.exit(1);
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
function unitsToModules(units: Array<{ path: string; base: number; source: string }>): ProjectModuleInfo[] {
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

/**
 * The project-shaped answer a cache hit rebuilds for the run paths: the
 * stored wasm, the hit's unit list as modules, and a composite source
 * assembled lazily — the trap reports are its only readers, and a clean
 * run never names the text, so the hit serves without reading the closure
 * the stat fast path just validated.
 */
function cachedRunProject(
  outcome: Extract<RhoCacheResult, { ok: true }>,
  typeTags: TypeTagRecord[] | undefined,
): ProjectCompileResult {
  const project = {
    result: {
      ok: true,
      wasm: outcome.wasm,
      diagnostics: [],
      ...(typeTags !== undefined ? { ir: tagsToIr(typeTags) } : {}),
    },
    composite: "",
    modules: unitsToModules(outcome.units),
  } as ProjectCompileResult;
  let composite: string | undefined;
  Object.defineProperty(project, "composite", {
    enumerable: true,
    get() {
      if (composite === undefined) composite = outcome.units.map((unit) => unit.source).join("\n");
      return composite;
    },
  });
  return project;
}

/**
 * The leak report's naming rows off a compile's IR: every struct, enum and
 * closure tag with the name the report prints, and the structs' drop-hook
 * flag (the `[Drop]` mark). This is the whole surface the run's leak report
 * reads off `result.ir` — a cached run's hit has no compile to read, so the
 * cache record carries exactly these rows beside the bytes.
 */
function leakTypeTags(ir: IrModule | undefined): TypeTagRecord[] {
  if (ir === undefined) return [];
  return [
    ...ir.structs.map((s) => ({
      kind: "struct" as const,
      tag: s.typeId,
      name: s.name,
      ...(s.dropFunc !== undefined ? { drop: true } : {}),
    })),
    ...ir.enums.map((e) => ({ kind: "enum" as const, tag: e.typeId, name: e.name })),
    ...(ir.closures ?? []).map((c) => ({ kind: "closure" as const, tag: c.typeId, name: "closure" })),
  ];
}

/**
 * The IR stub a cache hit answers the leak report's reads with, rebuilt from
 * the record's naming rows. Only the two readers' tables are carried (see
 * `leakTypeTags`); the rest of the IR is compile-time-only and no reader
 * past the run's compile touches it.
 */
function tagsToIr(tags: TypeTagRecord[]): IrModule {
  return {
    structs: tags
      .filter((row) => row.kind === "struct")
      .map((row) => ({ kind: "struct", name: row.name, typeId: row.tag, ...(row.drop === true ? { dropFunc: "" } : {}) })),
    enums: tags
      .filter((row) => row.kind === "enum")
      .map((row) => ({ kind: "enum", name: row.name, typeId: row.tag })),
    closures: tags
      .filter((row) => row.kind === "closure")
      .map((row) => ({ kind: "closure", typeId: row.tag, captures: [], size: 0 })),
    funcs: [],
  } as unknown as IrModule;
}

/**
 * One binary dependency the build links through the doors: a `[dependencies]`
 * entry whose package ships `*.wasm` and its `abi.json` (the lib build's
 * artifact set) with no rho sources beside them — source stays the default,
 * so a package that carries sources still compiles from them.
 */
interface BinaryDep {
  name: string;
  /** The absolute path of the dependency's wasm (the build copies the pruned module beside the app's output). */
  wasmPath: string;
  /** The dependency's module bytes. */
  wasm: Uint8Array;
  /** The dep's abi.json facts (the memory law): static pool base and the heap start the loader aims the shared bump pointer above. */
  staticDataBase: number;
  heapStart: number;
}

/** The byte address one 64 KiB page up from (the dynamic window's page granularity). */
function nextDynamicPage(addr: number): number {
  return Math.max(DYNAMIC_POOL_BASE, Math.ceil(addr / 65536) * 65536);
}

/**
 * The binary dependencies of one manifest: for each `[dependencies]` entry,
 * a package root that carries `<name>.wasm` and no `.rho` source under it is
 * a binary dependency — read its wasm and its `abi.json` (the memory law a
 * consumer's link needs; a package without the json is refused naming the
 * rebuild). A root with sources compiles from them as always.
 */
function resolveBinaryDeps(manifest: Manifest): BinaryDep[] {
  const deps: BinaryDep[] = [];
  for (const dep of manifest.dependencies) {
    if (dep.kind !== "path" || dep.root === "") continue;
    const wasmPath = join(dep.root, `${dep.name}.wasm`);
    if (!existsSync(wasmPath)) continue;
    if (hasRhoSourceUnder(dep.root)) continue;
    const abiJsonPath = join(dep.root, `${dep.name}.abi.json`);
    if (!existsSync(abiJsonPath)) {
      console.error(
        `error: the binary dependency '${dep.name}' (${displayPath(dep.root)}) ships no ${dep.name}.abi.json beside its ${dep.name}.wasm — the consumer's link reads the memory layout from it; rebuild the package with 'rho build --lib'`,
      );
      process.exit(1);
    }
    let wasm: Uint8Array;
    try {
      wasm = new Uint8Array(readFileSync(wasmPath));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to read '${displayPath(wasmPath)}': ${msg}`);
      process.exit(1);
    }
    let facts: { memory?: { staticDataBase?: number; heapStart?: number } };
    try {
      facts = JSON.parse(readFileSync(abiJsonPath, "utf8"));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to read '${displayPath(abiJsonPath)}': ${msg}`);
      process.exit(1);
    }
    const staticDataBase = facts.memory?.staticDataBase;
    const heapStart = facts.memory?.heapStart;
    if (typeof staticDataBase !== "number" || typeof heapStart !== "number") {
      console.error(
        `error: the binary dependency '${dep.name}' (${displayPath(abiJsonPath)}) carries no memory block — a dynamic library's abi.json always does; rebuild the package with 'rho build --lib'`,
      );
      process.exit(1);
    }
    deps.push({ name: dep.name, wasmPath, wasm, staticDataBase, heapStart });
  }
  // The per-module window law: every linked module relocates its static
  // pool into the dynamic region, each to its OWN 64 KiB-aligned window,
  // and two pools that overlap corrupt each other's literals. A shipped
  // artifact's window is fixed — its baked pool addresses ride its bytes —
  // so two binary dependencies whose shipped windows collide refuse here,
  // naming both; a module the consuming build compiles (`[link] separate`,
  // the application itself) takes the next free page above the windows
  // already claimed (the build driver's window walk).
  const sorted = [...deps].sort((a, b) => a.staticDataBase - b.staticDataBase);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const at = sorted[i]!;
    if (at.staticDataBase < prev.heapStart) {
      console.error(
        `error: the binary dependencies '${prev.name}' and '${at.name}' ship overlapping static-data windows (${prev.name} [${prev.staticDataBase}, ${prev.heapStart}), ${at.name} [${at.staticDataBase}, ${at.heapStart})) — two linked modules whose pools overlap corrupt each other's literals in the shared memory; link the packages from sources ([link] separate builds each at its own window) or link one package at a time`,
      );
      process.exit(1);
    }
  }
  return deps;
}

/** Whether any `.rho` file sits under a dependency root (recursively). */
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
 * The `[link] separate` builder: a named SOURCE dependency builds as its
 * own dynamic module (the lib shape, its own manifest's [lib.instantiate]
 * applying) and links through the doors — the application build's separate
 * shape. The dependency's module and abi.json land in a staging directory
 * beside the app's output, and the returned BinaryDep joins the link the
 * binary path already drives. `poolBase` is the window the build driver's
 * walk assigned this module — its static pool relocates there, disjoint
 * from every other linked module's (the several-entry build's per-module
 * window law), and the staged abi.json records the same fact.
 */
function buildSeparateDependency(manifest: Manifest, stagingDir: string, name: string, poolBase: number): BinaryDep {
  const entry = manifest.dependencies.find((d) => d.name === name);
  if (entry === undefined || entry.kind !== "path" || entry.root === "") {
    console.error(
      `error: [link] separate names '${name}', which no path dependency of this project declares — the separate shape builds a dependency's sources as their own module; declare it under [dependencies] first`,
    );
    process.exit(1);
  }
  const manifestPath = join(entry.root, "rho.toml");
  if (!existsSync(manifestPath)) {
    console.error(
      `error: [link] separate names '${name}', whose dependency at ${displayPath(entry.root)} carries no rho.toml — the separate shape builds the dependency's own manifest`,
    );
    process.exit(1);
  }
  const depManifest = withManifestErrors(() => loadManifest(manifestPath));
  const report: { heapStart?: number; coreVersion?: { major: number; minor: number } } = {};
  const libOpts: EmitOptions = {
    library: true,
    dynamicCore: true,
    poolBase,
    ...(depManifest.libInstantiate.length > 0 ? { libInstantiate: depManifest.libInstantiate } : {}),
    names: false,
    onReport: (r) => {
      report.heapStart = r.heapStart;
      report.coreVersion = r.coreVersion;
    },
  };
  const built = compileManifestEntry(depManifest, libOpts);
  const wasm = built.result.wasm!;
  if (report.heapStart === undefined) {
    console.error(`error: the separate build of '${name}' answered no heap start — its module cannot be linked`);
    process.exit(1);
  }
  const abiJson = generateAbiJson(wasm, {
    moduleName: depManifest.name,
    dynamic: { staticDataBase: poolBase, heapStart: report.heapStart },
  });
  try {
    mkdirSync(stagingDir, { recursive: true });
    writeFileSync(join(stagingDir, `${name}.wasm`), wasm);
    if (abiJson !== undefined) writeFileSync(join(stagingDir, `${name}.abi.json`), abiJson, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to write the separate build of '${name}' into '${displayPath(stagingDir)}': ${msg}`);
    process.exit(1);
  }
  console.log(
    `separate: built '${name}' as its own module (${wasm.length} bytes, static data at ${poolBase}) — it links through its doors`,
  );
  return { name, wasmPath: join(stagingDir, `${name}.wasm`), wasm, staticDataBase: poolBase, heapStart: report.heapStart };
}

/**
 * The consumer's link driver: after the app's module compiled with
 * `linkDeps`, prune every binary dependency to the doors the program
 * reached — bodies `unreachable`, unreferenced data segments dropped,
 * module and section rewritten together — and write the pruned modules and
 * the link manifest beside the app's output. `rho run` reads the manifest
 * to chain the load (core instance, then the dependencies, then the app).
 */
function writeLinkedArtifacts(
  output: string,
  wasm: Uint8Array,
  deps: BinaryDep[],
  appHeapStart: number,
): void {
  // The doors the program reached, off the app's own import section: every
  // (module = rho.link.<dep>, field = $door) pair is a reached door.
  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(wasm.slice());
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: the built module does not parse (${msg})`);
    process.exit(1);
  }
  const imports = WebAssembly.Module.imports(mod);
  const outDir = dirname(output);
  const stem = basename(output).replace(/\.wasm$/, "");
  const depsDir = join(outDir, `${stem}.deps`);
  const manifestRows: unknown[] = [];
  try {
    mkdirSync(depsDir, { recursive: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to create '${displayPath(depsDir)}': ${msg}`);
    process.exit(1);
  }
  for (const dep of deps) {
    const key = linkImportModule(dep.name);
    const doors = imports.filter((imp) => imp.module === key).map((imp) => imp.name);
    const depAbi = readRhoAbi(dep.wasm);
    if (depAbi === undefined || depAbi.link === undefined) {
      console.error(
        `error: the binary dependency '${dep.name}' carries no link record — a linked package always does; rebuild it with 'rho build --lib'`,
      );
      process.exit(1);
    }
    // The link verification: every door the program imports must exist in
    // the dependency's record, and its signature content hash must match the
    // hash the dep's own section keys it by — the two are the same section,
    // so this holds for an intact package; a mismatch names the rebuild.
    for (const door of doors) {
      const row = depAbi.link.doors.find((d) => d.name === door);
      if (row === undefined) {
        console.error(
          `error: the program imports door '${door}' of '${dep.name}', which the dependency's link record does not carry — the shipped module does not offer the surface the program was checked against; rebuild against the dependency's current artifact`,
        );
        process.exit(1);
      }
    }
    const pruned = pruneLinkedModule(dep.wasm, doors);
    const depOut = join(depsDir, `${dep.name}.wasm`);
    try {
      writeFileSync(depOut, pruned.wasm);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to write '${displayPath(depOut)}': ${msg}`);
      process.exit(1);
    }
    manifestRows.push({
      name: dep.name,
      wasm: displayPath(depOut) === depOut ? basename(depOut) : `${stem}.deps/${dep.name}.wasm`,
      key,
      doors,
      staticDataBase: dep.staticDataBase,
      heapStart: dep.heapStart,
      prunedFunctions: pruned.prunedFuncs,
      droppedSegments: pruned.droppedSegments,
    });
    console.log(
      `linked ${dep.name}: ${doors.length} door${doors.length === 1 ? "" : "s"} reached, ${pruned.prunedFuncs} function${pruned.prunedFuncs === 1 ? "" : "s"} pruned to unreachable, ${pruned.droppedSegments} data segment${pruned.droppedSegments === 1 ? "" : "s"} dropped`,
    );
  }
  const linkManifest = {
    rho: 1,
    app: { heapStart: appHeapStart },
    dependencies: manifestRows,
  };
  const manifestPath = join(outDir, `${stem}.link.json`);
  try {
    writeFileSync(manifestPath, JSON.stringify(linkManifest, null, 2) + "\n", "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`error: failed to write '${displayPath(manifestPath)}': ${msg}`);
    process.exit(1);
  }
  console.log(`wrote ${displayPath(manifestPath)} (the link manifest — 'rho run' chains the load from it)`);
}

function compileManifestEntry(
  manifest: Manifest,
  build: EmitOptions,
  json?: "json",
  opt?: "none" | "size" | "speed",
  featureOverride?: string[],
): ProjectCompileResult {
  const entryDisplay = displayPath(withManifestErrors(() => entryPath(manifest)));
  const source = readSource(entryDisplay);
  const manifestScopes = compilerScopes(manifest);
  // The `[features]` selection: the manifest's default-on names plus the
  // command's `--features` additions. `undefined` when the project declares
  // no features and none were spelled — the compile option stays unset, the
  // cfg vocabulary stays the tiers alone, exactly the no-manifest law.
  const unitFeatures = enabledUnitFeatures(manifest, featureOverride);
  // The compile resolver: the plain disk resolver wrapped with the
  // undeclared-std cure — an import of a route the table does not declare
  // names the rho.toml entry and the install step, the same voice the
  // single-file commands print. The throw surfaces as the one-line error
  // the other manifest mistakes print.
  const resolve = diskResolverFor(manifestScopes);
  // The binary dependencies (the link doors' consumers): the synthesized
  // surface modules the checker type-checks the program's calls against —
  // plus the `[link] separate` builds' staged modules (their wasm landed
  // beside the app's output at the build arm's own staging step; a staged
  // module stands in for the dependency's sources here).
  const linkDeps = resolveBinaryDeps(manifest).map((dep) => ({ name: dep.name, wasm: dep.wasm }));
  for (const name of manifest.linkSeparate) {
    const staged = join(manifest.dir, "target", manifest.name, "separate", `${name}.wasm`);
    if (!existsSync(staged)) continue;
    linkDeps.push({ name, wasm: new Uint8Array(readFileSync(staged)) });
  }
  // The display path varies with the working directory (diagnostics print it
  // relative to the caller); the module's own identity path stays the
  // manifest-relative entry, so the emitted bytes — the trap record's source
  // name included — are identical from any directory.
  let project: ProjectCompileResult;
  try {
    project = compileProject(source, {
      path: entryDisplay,
      modulePath: manifest.entry,
      // The `"paths"` map spelling's base: the package root, so a shipped
      // map's sources are package-relative (`src/main.rho`), never the
      // caller's machine shape.
      ...(build.sourcemapSources === "paths" ? { sourcemapSourcesRoot: manifest.dir.split(sep).join("/") } : {}),
      resolve,
      // The `[host]` table rides the compile options beside the `[build]`
      // ones: the host-surface setting (`wasi = "none" | "streams" | "fs" |
      // "full"`) gates the WASI needs at their sites, naming the setting.
      build:
        manifest.host.wasi !== undefined
          ? { ...build, host: manifest.host }
          : build,
      ...(opt !== undefined ? { opt } : {}),
      // The `[dependencies]` graph, walked and validated: a bad dependency
      // (missing directory, bad nested manifest) is a manifest error here.
      scopes: manifestScopes,
      // The std/dependency unit names, for the forgotten-import diagnostic.
      dependencyUnits: dependencyUnitsFor(manifestScopes),
      // The binary dependencies' surface modules (an empty list shapes
      // nothing): the calls through them lower to the `$name` door imports.
      ...(linkDeps.length > 0 ? { linkDeps } : {}),
      ...(unitFeatures !== undefined ? { unitFeatures } : {}),
    });
  } catch (err) {
    if (err instanceof RhoEmbedError) {
      console.error(`error: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
  const result = project.result;
  if (result.diagnostics.length > 0) {
    printProjectDiagnostics(result.diagnostics, project.modules, entryDisplay);
  }
  if (!result.ok || !result.wasm) {
    if (json === "json") {
      console.log(projectDiagnosticsJson(result.diagnostics, project.modules, entryDisplay));
    }
    process.exit(1);
  }
  return project;
}

/** One command's arguments, parsed strictly. */
interface ParsedArgs {
  /** The single input file, when the command takes exactly one. */
  input: string;
  /** Every positional argument in order; `rho test` takes a list of paths. */
  inputs: string[];
  /**
   * The arguments after the input file, when the command passes them to the
   * program (`rho run`'s operands become the program's argv, the input file
   * itself leading). Empty for every other command.
   */
  programArgs: string[];
  /** The flags given that take no value. */
  flags: Set<string>;
  /** The values of flags that take one (`-o`). */
  values: Map<string, string>;
  /**
   * Every value of each repeatable value flag, in order (`--extern ns=file`,
   * given once per namespace). Flags not in the command's repeatable list
   * never appear here.
   */
  multiValues: Map<string, string[]>;
}

/**
 * Parse one command's arguments strictly: exactly one input file (or, with
 * `multipleInputs`, a list of paths that may be empty; or, with
 * `allowNoInput`, no input at all — the manifest-aware commands fall back to
 * the enclosing project then), and every `-`-prefixed token one of the
 * command's flags. Anything else is a hard error naming what the command
 * accepts — never silently ignored, which is how
 * `rho build x.rho --out y.wasm` once wrote out.wasm. `valueFlags` are the
 * flags that must be followed by a value; a flag in `multiValueFlags` may be
 * repeated, each occurrence contributing one value to `multiValues` in order.
 * With `programArgs` set, every positional past the input file is the
 * program's own argument — `rho run` hands them to the module's argv.
 *
 * Three conventional spellings are accepted: `--` ends the flags, so a path
 * starting with `-` can be given; `--flag=value` attaches a value flag's
 * value; and a value flag may be given once — a second spelling is an error
 * naming both values, never a silent last-one-wins.
 */
/**
 * The usage-refusal exit code: a command line that cannot be served — an
 * unknown flag or command, a bad flag value, a flag pair that refuses each
 * other, an input or project that does not resolve — exits 2, distinct from
 * a compile failure's 1 (and from a run's own verdict), so a CI can tell
 * "the invocation is wrong" from "the program failed". Bench's quiet gate
 * keeps its own 2: a gate refusal is the measurement's verdict, not the
 * invocation's.
 */
const USAGE_EXIT = 2;

/**
 * The output flags' shared state: parseArgs records what the invocation
 * asked for (`--quiet`/`-q`, `--verbose` — global flags every command
 * accepts) and the per-command logs read it through these two helpers.
 * `logInfo` is the progress chatter quiet drops; `logStep` is the
 * verbose-only per-step line, always on stderr so a command's stdout
 * payload (a program's output, a reporter's document) stays exactly as it
 * was. Neither helper touches the diagnostics and the refusals: they print
 * whatever the flags say.
 */
const LOG = { quiet: false, verbose: false };

function logInfo(line: string): void {
  if (!LOG.quiet) console.error(line);
}

function logStep(line: string): void {
  if (LOG.verbose) console.error(`verbose: ${line}`);
}

/**
 * Write a machine document to stdout synchronously: a reporter's document
 * is the command's payload, and `process.exit` does not wait for the pipe
 * to drain — a document larger than the pipe buffer would land truncated
 * under whatever CI read it. `writeSync` blocks until the bytes are the
 * kernel's, so the exit that follows cannot cut one.
 */
function writeStdout(text: string): void {
  writeSync(1, text);
}

function parseArgs(
  cmd: string,
  args: string[],
  allowed: string[],
  hint: string,
  valueFlags: string[] = [],
  multipleInputs = false,
  allowNoInput = false,
  multiValueFlags: string[] = [],
  programArgs = false,
): ParsedArgs {
  // The global output flags ride every command's parser: `-q` normalizes to
  // its long spelling, and the accepted-flags hint names all three at print
  // time (the hint cannot lag the parser, and the parser cannot lag the
  // pages — the help cross-check enforces both directions).
  const allowedAll = allowed.includes("--quiet") ? allowed : [...allowed, "--quiet", "-q", "--verbose"];
  const hintSpelled = hint.includes("--quiet")
    ? hint
    : `${hint}, -q/--quiet, --verbose (global output flags)`;
  const positional: string[] = [];
  const flags = new Set<string>();
  const values = new Map<string, string>();
  const multiValues = new Map<string, string[]>();
  let endOfFlags = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!endOfFlags && arg === "--") {
      // The conventional end-of-flags marker: everything after it is a path,
      // even one that starts with '-'.
      endOfFlags = true;
      continue;
    }
    if (!endOfFlags && arg.startsWith("-")) {
      // The attached spelling `--flag=value` names the same flag the
      // separated spelling does; the split is at the FIRST '=' (an --extern
      // value itself carries 'namespace=path').
      let flag = arg;
      let attached: string | undefined;
      const eq = arg.indexOf("=");
      if (eq > 2) {
        flag = arg.slice(0, eq);
        attached = arg.slice(eq + 1);
      }
      if (flag === "-q") flag = "--quiet";
      if (!allowedAll.includes(flag)) {
        // An obvious typo names the real spelling: the cure is the flag.
        const near = closestMatch(flag, allowed);
        console.error(`error: unknown flag '${arg}' for 'rho ${cmd}'${near !== undefined ? ` — did you mean '${near}'?` : ""}`);
        console.error(hintSpelled);
        console.error(`run 'rho help ${cmd}' for this command's manual`);
        process.exit(USAGE_EXIT);
      }
      if (valueFlags.includes(flag)) {
        let value: string | undefined = attached;
        if (value === undefined) {
          value = args[++i];
          if (value === undefined) {
            console.error(`error: flag '${flag}' needs a value (${hintSpelled})`);
            process.exit(USAGE_EXIT);
          }
        }
        if (multiValueFlags.includes(flag)) {
          const list = multiValues.get(flag);
          if (list === undefined) multiValues.set(flag, [value]);
          else list.push(value);
        } else {
          // A flag that takes one value takes it once: a repeated spelling
          // is a mistake to name, never a silent last-one-wins.
          const previous = values.get(flag);
          if (previous !== undefined) {
            console.error(`error: flag '${flag}' is given twice ('${previous}', then '${value}') — one value only`);
            process.exit(USAGE_EXIT);
          }
          values.set(flag, value);
        }
      } else {
        if (attached !== undefined) {
          console.error(`error: flag '${flag}' takes no value (${hintSpelled})`);
          process.exit(USAGE_EXIT);
        }
        flags.add(flag);
      }
    } else {
      positional.push(arg);
    }
  }
  if (positional.length === 0 && !multipleInputs && !allowNoInput) {
    // Dormant (every command either names a project fallback or takes a
    // path list), but kept in the house voice should a command ever reach it.
    console.error("error: missing input file");
    console.error(hintSpelled);
    console.error(`run 'rho help ${cmd}' for this command's manual`);
    process.exit(USAGE_EXIT);
  }
  if (positional.length > 1 && !multipleInputs && !programArgs) {
    // The pointed fix: a path list where one input was wanted — say what the
    // command accepts.
    const note = "it takes one input file";
    console.error(`error: unexpected argument '${positional[1]}' for 'rho ${cmd}' — ${note}`);
    console.error(hintSpelled);
    console.error(`run 'rho help ${cmd}' for this command's manual`);
    process.exit(USAGE_EXIT);
  }
  LOG.quiet = flags.has("--quiet");
  LOG.verbose = flags.has("--verbose");
  return {
    input: positional[0] ?? "",
    inputs: positional,
    programArgs: programArgs && positional.length > 1 ? positional.slice(1) : [],
    flags,
    values,
    multiValues,
  };
}

/** How many stdin bytes each `fd_read` refill asks the kernel for. */
const STDIN_CHUNK = 64 * 1024;

/**
 * A pull-based reader over this process's standard input: each call blocks
 * until the kernel has at least one byte or reports end-of-input, so the
 * module's `fd_read` (and with it `readLine()`) draws input lazily — a
 * producer that keeps the pipe open is never waited out in full, and from a
 * terminal the visitor presses Ctrl-D when done (see --help). Chunks are
 * views over one reused buffer: the consuming shim copies bytes into the
 * module's memory and asks for more only once the previous chunk is fully
 * consumed, so the reuse never clobbers unread data. Reading one chunk past
 * end-of-input returns null; a stdin that cannot be read at all behaves
 * as empty.
 */
function stdinSource(): () => Uint8Array | null {
  const scratch = new Uint8Array(STDIN_CHUNK);
  let exhausted = false;
  return () => {
    if (exhausted) return null;
    try {
      // A null position reads (and advances) from the descriptor's current
      // offset — sequential for redirects, natural for pipes and ttys.
      const n = readSync(0, scratch, 0, STDIN_CHUNK, null);
      if (n === 0) {
        exhausted = true;
        return null;
      }
      return scratch.subarray(0, n);
    } catch {
      exhausted = true;
      return null;
    }
  };
}

/** What calling a compiled module's `main()` in-process did. `instance`
 * rides every variant that reached instantiation — the leak report walks the
 * module's memory and live counter after `main` is done with them (an
 * `imports` failure never instantiated, so it carries none). */
/**
 * The time-to-first-result sink the bench's start-up columns read: the wall
 * time the engine spent instantiating the module and the wall time the
 * first `main()` call spent (first result). Both optional — a caller that
 * passes no sink pays no timing stamps.
 */
interface RunTimings {
  instantiateMs?: number;
  firstCallMs?: number;
}

type MainRun =
  | {
      ok: true;
      ret: unknown;
      printed: boolean;
      instance: WebAssembly.Instance;
      /**
       * Set when the program ended ITSELF through std/process.exit: the
       * status the module handed the host, truncated to the low byte. The
       * run's own `ret` is meaningless then (main never returned), the
       * exit-time leak check does not apply (the program abandoned its
       * frames on purpose), and this status is the process's exit status.
       */
      exitStatus?: number;
    }
  | {
      ok: false;
      kind: "refused";
      /** The refusal's own message (it names the surface and the alternative). */
      reason: string;
      instance: WebAssembly.Instance;
    }
  | { ok: false; kind: "no-main"; reason: string; instance: WebAssembly.Instance }
  | {
      ok: false;
      kind: "oom";
      reason: string;
      /** The refused byte count and the allocation site the rho.oom hook passed (a pre-hook module's throw carries neither). */
      bytes?: number;
      site?: number;
      instance: WebAssembly.Instance;
    }
  | { ok: false; kind: "imports"; reason: string }
  | {
      ok: false;
      kind: "workers";
      reason: string;
      instance?: WebAssembly.Instance;
      /**
       * The failing workers' verdicts, one entry per failed worker in pool
       * order: its id, its engine's raw text, and — when the worker read
       * one AT TRAP TIME — the trap record the lowering filled before the
       * wasm trap unwound. The caller renders a record-carrying failure
       * the way main's traps render, located against the compile's sources,
       * and never pairs it with the raw text: the fallback answers only a
       * verdict that read nothing (a trap no checked path filled — the
       * engine's own stack overflow, say), so a report never mixes the
       * fallback text with a worker record. The pool's run compiles the
       * entries' trap-record reset out, so within the run the record's only
       * writers are the fills themselves and a record-carrying verdict is
       * the shape, not the exception.
       */
      failures?: WorkerFailure[];
    }
  | {
      ok: false;
      kind: "trap";
      reason: string;
      /** The record the module left, when the trap was a checked failure. */
      trap?: TrapRecord;
      /** The instance, for post-mortem reads past the record (the shadow call stack, the leak report). */
      instance?: WebAssembly.Instance;
    }
  | {
      ok: false;
      kind: "result-err";
      reason: string;
      /** The kind-7 record, for the caller's site resolution. */
      trap: TrapRecord;
      instance?: WebAssembly.Instance;
    };

/**
 * The trap record a module fills just before a checked runtime failure traps
 * (kind, index, length, the source offset of the failing access, and — for a
 * failed assertion — the message's address and byte length; see the layout at
 * TRAP_RECORD_ADDR in @play-rho/compiler). Read from the module's exported
 * memory after the wasm trap unwound; the memory survives the trap. An
 * assertion message's bytes point into the module's static string pool, which
 * is immortal, so `msg` decodes right here and stays valid.
 */
interface TrapRecord {
  kind: number;
  index: number;
  length: number;
  offset: number;
  /** The pool message a checked failure carries, decoded after the trap (an assertion's own message on kind 5, unwrap's fixed "unwrap on None" on kind 8). */
  msg?: string;
}

/**
 * One failed worker's verdict in the pool's answer: its pool id, the raw
 * text its engine answered (the trap's message, an uncaught error's text,
 * or the exit-status line a hard kill leaves), and — when the worker read
 * one at trap time — the trap record its instance filled just before the
 * wasm trap unwound. A verdict carries EITHER the record (the caller
 * renders the record's own text, located like main's traps) OR the raw
 * text (the fallback, for a trap no checked path filled) — never both as
 * the answer, so a report never mixes the fallback with a worker record.
 */
interface WorkerFailure {
  id: number;
  message: string;
  trap?: TrapRecord;
}

/** Read the module's trap record, or undefined when there is no memory export. */
function readTrapRecord(instance: WebAssembly.Instance): TrapRecord | undefined {
  const memory = instance.exports["memory"];
  if (!(memory instanceof WebAssembly.Memory)) return undefined;
  // The record must fit: a memory too small to hold it (a hand-built module
  // can export zero pages, where the DataView reads would throw) reports no
  // record, the same answer a missing memory export gives.
  if (memory.buffer.byteLength < TRAP_RECORD_ADDR + 24) return undefined;
  const view = new DataView(memory.buffer);
  const kind = view.getUint32(TRAP_RECORD_ADDR, true);
  const msgPtr = view.getUint32(TRAP_RECORD_ADDR + 16, true);
  const msgLen = view.getUint32(TRAP_RECORD_ADDR + 20, true);
  let msg: string | undefined;
  if (
    (kind === TRAP_KIND_ASSERT || kind === TRAP_KIND_OPTION_NONE || kind === TRAP_KIND_EXTERN_BOUND) &&
    msgLen > 0 &&
    msgPtr + msgLen <= memory.buffer.byteLength
  ) {
    const bytes = new Uint8Array(memory.buffer, msgPtr, msgLen);
    try {
      msg = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    } catch {
      msg = undefined;
    }
  }
  return {
    kind,
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
    offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
    ...(msg !== undefined ? { msg } : {}),
  };
}

/**
 * The record's own text, shared by the one-line `rho run` failure and the
 * per-test failure report: the failure the kind names, with its operands —
 * the offending index and length, the allocation size, the divisor, the
 * stack budget and charged bytes, or the assertion message.
 */
function trapWhat(trap: TrapRecord): string {
  switch (trap.kind) {
    case TRAP_KIND_INDEX_OOB:
      return `index ${trap.index} out of bounds (length ${trap.length})`;
    case TRAP_KIND_OOM:
      return `out of memory (${trap.index} bytes)`;
    case TRAP_KIND_DIV_FAULT:
      // The divisor's low 32 bits as the program computed them: 0 for a
      // zero divisor, -1 for the MIN/-1 overflow pair.
      return `integer division fault (divisor ${trap.index})`;
    case TRAP_KIND_INT_OVERFLOW:
      // A debug build's check on a source-level + - * fired before the
      // wrapped value could carry on: the operands' low 32 bits ride
      // index/length, and the site offset resolves to file:line:col below.
      return "integer overflow";
        case TRAP_KIND_STACK:
      return `stack budget exceeded (used ${trap.length} of ${trap.index} bytes)`;
    case TRAP_KIND_ASSERT:
      return `assertion failed: ${trap.msg ?? "<unreadable message>"}`;
    case TRAP_KIND_OPTION_NONE:
      // The fixed pool message names the operation; there is no payload to
      // interpolate (the trap abandons an arbitrary Option).
      return `unwrap on None`;
    case TRAP_KIND_NEG_LEN:
      // A negative constructor count (`Array.new(count, fill)` /
      // `Bytes.new(count, fill)`): a length is data, not a hint, so the
      // record carries the count as computed instead of clamping.
      return `negative length (count ${trap.index})`;
    case TRAP_KIND_RESULT_ERR:
      // A Result main's Err: the module printed the diagnostic line itself,
      // so a host that reaches the generic path still names the family.
      return "main returned Err";
    case TRAP_KIND_EXTERN_BOUND:
      // An optional extern's unbound-call guard: the record's message words
      // carry the declaration's own pool literal ("unbound optional extern
      // 'ns.name'") — the run names the extern, never a bare kind.
      return trap.msg ?? "unbound optional extern";
    default:
      return `runtime failure (kind ${trap.kind})`;
  }
}

/**
 * The message a checked runtime failure reports: the record's own text, plus
 * the file:line:col the compiler stamped into the record, resolved against the
 * project's composite source the same way compile diagnostics are. A record
 * with no resolvable offset — an allocation that rode a shared runtime
 * helper (raw buffer growth, string building) reads that way, the same 0-law
 * the alloc-log's site column keeps — reports no position at all.
 */
function trapMessage(
  trap: TrapRecord,
  project: ProjectCompileResult | undefined,
  label: string,
  what: string = trapWhat(trap),
): string {
  if (
    project === undefined ||
    trap.offset <= 0 ||
    trap.offset >= project.composite.length ||
    project.composite[trap.offset] === undefined
  ) {
    return what;
  }
  const { module, local } = locateDiagnostic(
    { severity: "error", message: "", start: trap.offset, end: trap.offset },
    project.modules,
  );
  const fileLabel = module.base === 0 ? label : displayPath(module.path);
  const loc = offsetToLineCol(module.source, local.start);
  return `${what} at ${fileLabel}:${loc.line}:${loc.col}`;
}

/**
 * The rho source location a trap's offset resolves to — the same resolution
 * `trapMessage` spells into its `at file:line:col` tail, structured for the
 * reporters. Undefined when the offset answers nothing (a trapped run whose
 * address the compile result cannot resolve keeps its message bare).
 */
function trapLocation(
  trap: TrapRecord,
  project: ProjectCompileResult | undefined,
  label: string,
): TestFailureLocation | undefined {
  if (
    project === undefined ||
    trap.offset <= 0 ||
    trap.offset >= project.composite.length ||
    project.composite[trap.offset] === undefined
  ) {
    return undefined;
  }
  const { module, local } = locateDiagnostic(
    { severity: "error", message: "", start: trap.offset, end: trap.offset },
    project.modules,
  );
  const at = offsetToLineCol(module.source, local.start);
  return { file: module.base === 0 ? label : displayPath(module.path), line: at.line, column: at.col };
}

/**
 * The ` (pages X/Y)` suffix an out-of-memory report carries: X, the pages the
 * run's memory reached when the failure surfaced; Y, the module's declared
 * maximum — or wasm32's 65,536-page ceiling when the build declared none,
 * which is the law the manifest docs state: an unset `max-pages` runs until
 * the program exhausts the whole 4 GiB wasm32 space.
 */
function oomPagesSuffix(
  instance: WebAssembly.Instance | undefined,
  limits: { initial: number; maximum?: number } | undefined,
): string {
  const memory = instance?.exports["memory"];
  const current =
    memory instanceof WebAssembly.Memory ? memory.buffer.byteLength / 65536 : (limits?.initial ?? 1);
  const max = limits?.maximum ?? 65536;
  return ` (pages ${current}/${max})`;
}

/** The runtime type tags the host names without the compile result's tables. */
const BUILTIN_TAG_NAMES: ReadonlyMap<number, string> = new Map([
  [0, "string"],
  [1, "Array"],
  [2, "Array"],
  [3, "Bytes"],
  [4, "Map"],
  [5, "Map"],
  [6, "Map"],
  [7, "Map"],
  [8, "Set"],
  [9, "Set"],
  [10, "Array[byte]"],
]);

/**
 * The type name a type tag resolves to: the compiled program's own structs,
 * enums and closure layouts first (the `rho run` compile result carries the
 * IR), then the runtime's builtin collection tags, then the bare tag number.
 * A prebuilt module has no compile result, so its struct tags show as
 * `type tag N` — the type names ride the compile, not the module.
 */
function typeNameFor(
  tag: number,
  project: ProjectCompileResult | undefined,
): string {
  if (project !== undefined) {
    const ir = project.result.ir;
    if (ir !== undefined) {
      const s = ir.structs.find((d) => d.typeId === tag);
      if (s !== undefined) return s.name;
      const e = ir.enums.find((d) => d.typeId === tag);
      if (e !== undefined) return e.name;
      if ((ir.closures ?? []).some((c) => c.typeId === tag)) return "closure";
    }
  }
  return BUILTIN_TAG_NAMES.get(tag) ?? `type tag ${tag}`;
}

/**
 * Whether the type a leaked tag resolves to carries a drop hook (`impl Drop`
 * — the struct's def names the hook the disposal walk would have called).
 * The leak report marks those rows `[Drop]`: a leaked object of such a type
 * is a hook that never ran, and the one shape that strands them is a
 * reference cycle (a count that never reaches zero). Enums and closures
 * never carry hooks; builtin collections answer false.
 */
function leakedTypeHasDrop(
  tag: number,
  project: ProjectCompileResult | undefined,
): boolean {
  const ir = project?.result.ir;
  if (ir === undefined) return false;
  return ir.structs.some((d) => d.typeId === tag && d.dropFunc !== undefined);
}

/**
 * The module's live-object count, read straight off the export every
 * compiled module carries — the counter the exit check reads.
 */
function liveObjectCount(instance: WebAssembly.Instance): number {
  const liveExport = instance.exports["__rho_live_objects"];
  return typeof liveExport === "function" ? (liveExport as () => number)() : 0;
}

/**
 * A memory-statistics getter off the instance, or undefined when the module
 * carries none (a module from before the statistics' exports existed): the
 * reader stays total either way and `--mem-report` says so.
 */
function statsGetter(
  instance: WebAssembly.Instance,
  name: string,
): (() => bigint) | (() => number) | undefined {
  const ex = instance.exports[name];
  return typeof ex === "function" ? (ex as () => bigint) : undefined;
}

/**
 * The memory report `--mem-report` prints after the run: the allocator's
 * counters — allocations, deallocations, live objects, live bytes, the
 * high-water mark, the memory's page count — read through the module's own
 * specification exports, the same numbers std/memory's readers answer the
 * program (one counter, one story; the exit check's live count and
 * `allocations - deallocations` agree by construction). Under the totals,
 * one line per size class holding live objects (`24 B: 3`), so a leak's
 * shape shows without the allocation log. The counters answer as BigInt
 * across the boundary; the report prints them as plain decimals.
 */
function renderMemReport(instance: WebAssembly.Instance): string | undefined {
  const allocs = statsGetter(instance, "__rho_stats_allocs");
  const pages = statsGetter(instance, "__rho_stats_pages");
  if (allocs === undefined || pages === undefined) {
    return undefined;
  }
  const frees = statsGetter(instance, "__rho_stats_frees");
  const liveBytes = statsGetter(instance, "__rho_stats_live_bytes");
  const highWater = statsGetter(instance, "__rho_stats_high_water");
  const live = liveObjectCount(instance);
  const pageLines: string[] = [];
  const hist = statsGetter(instance, "__rho_stats_hist");
  if (hist !== undefined) {
    for (let cls = 0; cls < 32; cls++) {
      const n = Number((hist as (i: number) => number)(cls));
      if (n > 0) {
        const size = classSizeOf(cls);
        pageLines.push(`  class ${size >= 1024 ? `${size / 1024} KiB` : `${size} B`}: ${n}`);
      }
    }
  }
  const lines = [
    `mem report: ${Number(allocs())} allocations, ${frees !== undefined ? Number(frees()) : "?"} deallocations, ${live} live object${live === 1 ? "" : "s"}, ${liveBytes !== undefined ? Number(liveBytes()) : "?"} live bytes (high-water ${highWater !== undefined ? Number(highWater()) : "?"}), ${Number(pages())} page${Number(pages()) === 1 ? "" : "s"}`,
    ...pageLines,
  ];
  return lines.join("\n");
}

/** The byte size of one free-list class (the ladder `__rho_class_size` serves). */
function classSizeOf(cls: number): number {
  if (cls < 6) return 16 + cls * 8;
  if (cls < 11) return 64 + (cls - 6) * 16;
  if (cls < 14) return 160 + (cls - 11) * 32;
  return 1 << (cls - 6);
}

/**
 * The leak report the exit check and `--leak-report` print after `main`
 * returns: one line per leaked type — `2 × Node (allocated at main.rho:6,
 * main.rho:7)` — bucketed from the alloc-log side table the module kept
 * (built with `debug = true` or `[build] alloc-log = true`; the run and
 * test commands turn the log on for their own builds so the failing
 * report names sites). A row whose type carries a drop hook is marked
 * `[Drop]` — those objects are hooks that never ran. A program that ends
 * clean answers undefined; a module without the log gets the count and the
 * build flags that add it. Under either shape the last line is the fix
 * note: `weak` is the documented way to break the cycle that strands the
 * objects, and `[build] allow-leaks = true` the way to allow a leak on
 * purpose. Sites resolve against the composite source exactly like a trap
 * record's; allocations inside shared runtime helpers record no site and
 * report as `(allocated in runtime helpers)`.
 */
function renderLeakReport(
  instance: WebAssembly.Instance,
  project: ProjectCompileResult | undefined,
  label: string,
): string | undefined {
  const live = liveObjectCount(instance);
  if (live === 0) return undefined;
  const memory = instance.exports["memory"];
  if (!(memory instanceof WebAssembly.Memory) || memory.buffer.byteLength < ALLOC_LOG_STATE_ADDR + 16) {
    return [
      `leak report: ${live} live object${live === 1 ? "" : "s"} at exit — the module carries no allocation log; build with 'debug = true' or '[build] alloc-log = true' to name them`,
      LEAK_FIX_NOTE,
    ].join("\n");
  }
  const view = new DataView(memory.buffer);
  const base = view.getUint32(ALLOC_LOG_STATE_ADDR, true);
  const cap = view.getUint32(ALLOC_LOG_STATE_ADDR + 4, true);
  if (base === 0 || cap === 0) {
    return [
      `leak report: ${live} live object${live === 1 ? "" : "s"} at exit — the module carries no allocation log; build with 'debug = true' or '[build] alloc-log = true' to name them`,
      LEAK_FIX_NOTE,
    ].join("\n");
  }
  // Bucket the live entries by (type tag, site offset). Tombstones (ptr -1)
  // and empty slots (0) are table debris, not leaks.
  const buckets = new Map<string, { tag: number; site: number; count: number }>();
  for (let slot = 0; slot < cap; slot++) {
    const entry = base + slot * ALLOC_LOG_ENTRY_SIZE;
    if (entry + ALLOC_LOG_ENTRY_SIZE > memory.buffer.byteLength) break;
    const ptr = view.getUint32(entry, true);
    if (ptr === 0 || ptr === 0xffffffff) continue;
    const tag = view.getUint32(entry + 4, true);
    const site = view.getUint32(entry + 8, true);
    const key = `${tag}@${site}`;
    const bucket = buckets.get(key);
    if (bucket !== undefined) {
      bucket.count++;
    } else {
      buckets.set(key, { tag, site, count: 1 });
    }
  }
  // Collapse to one line per type: the counts per site, the sites sorted by
  // frequency then offset.
  const byTag = new Map<number, { sites: { site: number; count: number }[]; total: number }>();
  for (const { tag, site, count } of buckets.values()) {
    const entry = byTag.get(tag) ?? { sites: [], total: 0 };
    entry.sites.push({ site, count });
    entry.total += count;
    byTag.set(tag, entry);
  }
  const lines = [...byTag.entries()].sort((a, b) =>
    b[1].total !== a[1].total ? b[1].total - a[1].total : typeNameFor(a[0], project).localeCompare(typeNameFor(b[0], project)),
  );
  const out = [`leak report: ${live} live object${live === 1 ? "" : "s"} at exit`];
  for (const [tag, entry] of lines) {
    const sites = entry.sites.sort((a, b) => (b.count !== a.count ? b.count - a.count : a.site - b.site));
    const parts = sites.map(({ site }) => {
      if (site === 0) return "runtime helpers";
      if (project === undefined) return `source offset ${site}`;
      if (site >= project.composite.length || project.composite[site] === undefined) return `source offset ${site}`;
      const { module, local } = locateDiagnostic(
        { severity: "error", message: "", start: site, end: site },
        project.modules,
      );
      const fileLabel = module.base === 0 ? label : displayPath(module.path);
      const loc = offsetToLineCol(module.source, local.start);
      return `${fileLabel}:${loc.line}`;
    });
    // A `[Drop]` row names a type with a drop hook — the hook never ran for
    // these objects (a count that never reached zero: the cycle shape).
    const dropMark = leakedTypeHasDrop(tag, project) ? " [Drop]" : "";
    out.push(
      `  ${entry.total} × ${typeNameFor(tag, project)}${dropMark} (allocated at ${parts.join(", ")})`,
    );
  }
  out.push(LEAK_FIX_NOTE);
  return out.join("\n");
}

/**
 * The fix note the leak report closes with: `weak` is the documented way to
 * break a reference cycle (the shape that strands objects past main's
 * return), and the manifest key the builds that leak on purpose opt out
 * with.
 */
const LEAK_FIX_NOTE =
  "leak fix: break the cycle with a weak reference — store 'Weak.new(x)', read it back with '.upgrade()' — or drop every owner before main returns; '[build] allow-leaks = true' turns this check off";

/**
 * The leak report's FIRST site — the largest bucket's most frequent
 * allocation site — resolved to `file:line:col` against the compile, the
 * position a failing test's verdict line names so the editor's problem
 * matcher can drop a diagnostic right on the allocating line. Undefined
 * when the module carries no log (nothing to resolve) or the first bucket's
 * site sits inside a shared runtime helper (no source position exists).
 */
function leakFirstSite(
  instance: WebAssembly.Instance,
  project: ProjectCompileResult | undefined,
  label: string,
): string | undefined {
  const live = liveObjectCount(instance);
  if (live === 0) return undefined;
  const memory = instance.exports["memory"];
  if (!(memory instanceof WebAssembly.Memory) || memory.buffer.byteLength < ALLOC_LOG_STATE_ADDR + 16) {
    return undefined;
  }
  const view = new DataView(memory.buffer);
  const base = view.getUint32(ALLOC_LOG_STATE_ADDR, true);
  const cap = view.getUint32(ALLOC_LOG_STATE_ADDR + 4, true);
  if (base === 0 || cap === 0) return undefined;
  // The same (tag, site) buckets the report renders, then the report's own
  // row order (bigger total first, ties in name order) and site order
  // (frequency, then offset) pick the head.
  const buckets = new Map<string, { tag: number; site: number; count: number }>();
  for (let slot = 0; slot < cap; slot++) {
    const entry = base + slot * ALLOC_LOG_ENTRY_SIZE;
    if (entry + ALLOC_LOG_ENTRY_SIZE > memory.buffer.byteLength) break;
    const ptr = view.getUint32(entry, true);
    if (ptr === 0 || ptr === 0xffffffff) continue;
    const tag = view.getUint32(entry + 4, true);
    const site = view.getUint32(entry + 8, true);
    const key = `${tag}@${site}`;
    const bucket = buckets.get(key);
    if (bucket !== undefined) {
      bucket.count++;
    } else {
      buckets.set(key, { tag, site, count: 1 });
    }
  }
  const byTag = new Map<number, { sites: { site: number; count: number }[]; total: number }>();
  for (const { tag, site, count } of buckets.values()) {
    const entry = byTag.get(tag) ?? { sites: [], total: 0 };
    entry.sites.push({ site, count });
    entry.total += count;
    byTag.set(tag, entry);
  }
  const rows = [...byTag.entries()].sort((a, b) =>
    b[1].total !== a[1].total ? b[1].total - a[1].total : typeNameFor(a[0], project).localeCompare(typeNameFor(b[0], project)),
  );
  const head = rows[0];
  if (head === undefined) return undefined;
  const site = head[1].sites.sort((a, b) => (b.count !== a.count ? b.count - a.count : a.site - b.site))[0]!.site;
  if (site === 0 || project === undefined) return undefined;
  if (site >= project.composite.length || project.composite[site] === undefined) return undefined;
  const { module, local } = locateDiagnostic(
    { severity: "error", message: "", start: site, end: site },
    project.modules,
  );
  const fileLabel = module.base === 0 ? label : displayPath(module.path);
  const loc = offsetToLineCol(module.source, local.start);
  return `${fileLabel}:${loc.line}:${loc.col}`;
}

/**
 * The debug build's shadow-call-stack line, composed the way `trapMessage`
 * locates the trap itself: one `at <fn> (<file>:<line>:<col>)` per frame,
 * innermost first, joined by ` ← `, capped with `... N more`. Undefined when
 * the run left no frames — a release module pushes none and a finished run
 * pops them all. A prebuilt module (no project) resolves no source position,
 * the same answer its trap records give.
 */
function traceLine(
  instance: WebAssembly.Instance | undefined,
  project: ProjectCompileResult | undefined,
  label: string,
): string | undefined {
  if (instance === undefined) return undefined;
  return formatTraceLine(readTraceStack(instance), (frame) => {
    if (project === undefined || frame.offset <= 0 || frame.offset >= project.composite.length) {
      return undefined;
    }
    const { module, local } = locateDiagnostic(
      { severity: "error", message: "", start: frame.offset, end: frame.offset },
      project.modules,
    );
    const fileLabel = module.base === 0 ? label : displayPath(module.path);
    const loc = offsetToLineCol(module.source, local.start);
    return `${fileLabel}:${loc.line}:${loc.col}`;
  });
}

/**
 * Call an instantiated module's `main()` and report what that did. A run that
 * cannot happen — there is no `main` to call — or cannot finish — the
 * allocator hit the memory limit, a checked runtime failure (an
 * out-of-bounds access) filled the trap record and trapped, or a host
 * function the module called raised (an `--extern` shim's own throw, an
 * answer whose shape the wasm boundary refuses) or refused — comes back as
 * `ok: false`, and the callers render the failure their command's way.
 * `printed` is read
 * through a getter AFTER `main()` returns (it records whether the module
 * wrote anything to fd 1 along the way, in which case its return value stays
 * quiet). `afterMain`, when given, runs over the instance after a finished
 * (ok) main call — the run report's counter read, which wants the exported
 * memory while the instance is alive — and its throw propagates.
 */
function callModuleMain(
  instance: WebAssembly.Instance,
  printed: () => boolean,
  afterMain?: (instance: WebAssembly.Instance) => void,
  timings?: RunTimings,
): MainRun {
  const main = instance.exports["main"];
  if (typeof main !== "function") {
    return { ok: false, kind: "no-main", reason: "does not define a 'main' function", instance };
  }
  let ret: unknown;
  const callStart = timings !== undefined ? performance.now() : 0;
  try {
    ret = (main as () => unknown)();
  } catch (err) {
    // The program ended itself through std/process.exit: a completed run
    // whose status is the relayed code. No trap record was written (the
    // host's throw is not a wasm trap), so this is not the trap path — the
    // caller exits with the code and skips the exit-time leak check (the
    // program abandoned its frames on purpose; whether its locals' defers
    // and drops run is the panic-mode law).
    if (err instanceof RhoExit) {
      return { ok: true, ret: undefined, printed: printed(), instance, exitStatus: err.code & 255 };
    }
    // A host-side refusal at the call: the process group's interrupt
    // registration, and (the fall-through arm below) any host function the
    // module called raising or answering off-shape. The message names the
    // surface and the alternative, no trap record was written, and the
    // instance stays.
    if (err instanceof RhoRefused) {
      return { ok: false, kind: "refused", reason: err.message, instance };
    }
    if (err instanceof RhoOOM) {
      // The program allocated beyond the memory limit; a clean runtime
      // error instead of a bare trap. The module's hook call passed the
      // refused byte count and the allocation site — the same two facts the
      // trap-mode record carries — and the reason names the size so every
      // reporter reads one shape.
      return {
        ok: false,
        kind: "oom",
        reason: err.bytes !== undefined ? `out of memory (${err.bytes} bytes)` : "out of memory",
        ...(err.bytes !== undefined ? { bytes: err.bytes } : {}),
        ...(err.site !== undefined ? { site: err.site } : {}),
        instance,
      };
    }
    if (err instanceof WebAssembly.RuntimeError) {
      // The record is write-on-trap and main's entry cleared it, so a
      // nonzero kind always describes the trap that just ended this call.
      const trap = readTrapRecord(instance);
      if (trap !== undefined && trap.kind !== TRAP_KIND_NONE) {
        // A Result main's Err: the module printed the diagnostic line itself
        // before trapping, so the host stays quiet (`rho run` relays stderr
        // live); the reason only names what failed, for test reports.
        if (trap.kind === TRAP_KIND_RESULT_ERR) {
          return { ok: false, kind: "result-err", reason: resultErrWhat(instance, trap), trap, instance };
        }
        return { ok: false, kind: "trap", reason: trapWhat(trap), trap, instance };
      }
    }
    // Any other error the call raised comes from a HOST function the module
    // called — a `--extern` shim that threw, or an answer whose shape the
    // wasm boundary refuses (an i64 door answered with a Number). It is a
    // failure of the run the caller renders, never a crash of the CLI: the
    // reason carries the error's own text, the shape every other failure
    // kind reports under, and the process exits 1 instead of printing a
    // raw engine stack.
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, kind: "refused", reason: `a host function failed: ${message}`, instance };
  }
  if (timings !== undefined) timings.firstCallMs = performance.now() - callStart;
  if (afterMain !== undefined) afterMain(instance);
  return { ok: true, ret, printed: printed(), instance };
}

/**
 * The failure a kind-7 record describes, for the hosts that quote it (the
 * test reports): the Err payload when the record carries the string's
 * address. The source site is resolved by the caller against the project's
 * composite source, the same way trapMessage resolves one.
 */
function resultErrWhat(instance: WebAssembly.Instance, trap: TrapRecord): string {
  let payload: string | undefined;
  const memory = instance.exports["memory"];
  if (
    trap.index > 0 &&
    memory instanceof WebAssembly.Memory &&
    trap.index + 24 <= memory.buffer.byteLength
  ) {
    const view = new DataView(memory.buffer);
    // A rho string keeps its bytes INLINE: len at +12, data at +24 (the
    // header carries the side-index slot at +20).
    const len = view.getUint32(trap.index + 12, true);
    if (trap.index + 24 + len <= memory.buffer.byteLength) {
      try {
        payload = new TextDecoder("utf-8", { fatal: false }).decode(
          new Uint8Array(memory.buffer, trap.index + 24, len),
        );
      } catch {
        payload = undefined;
      }
    }
  }
  return payload !== undefined ? `main returned Err('${payload}')` : "main returned Err";
}

/**
 * Whether the module's import section names a `rho_debug` function — the
 * instrumented build's step hook (or a program's own extern in the
 * reserved namespace). The built-in no-op binding keys off this.
 */
function importsStepHook(wasm: Uint8Array<ArrayBuffer>): boolean {
  try {
    return WebAssembly.Module.imports(new WebAssembly.Module(wasm)).some(
      (imp) => imp.kind === "function" && imp.module === RHO_DEBUG_NAMESPACE,
    );
  } catch {
    return false; // let the engine report an unreadable module
  }
}

/**
 * The `rho_env` function fields the module declares, in import order —
 * std/env's group or a program's own externs declared in the namespace.
 * Empty when the module names no `rho_env` import (or its bytes do not
 * parse, letting the engine report the unreadable module).
 */
function declaredEnvFields(wasm: Uint8Array<ArrayBufferLike>): string[] {
  try {
    return WebAssembly.Module.imports(new WebAssembly.Module(wasm as Uint8Array<ArrayBuffer>))
      .filter((imp) => imp.kind === "function" && imp.module === RHO_ENV_NAMESPACE)
      .map((imp) => imp.name);
  } catch {
    return [];
  }
}

/** The `rho_process` fields a module declares — the process bridge's export list. */
function declaredProcessFields(wasm: Uint8Array<ArrayBufferLike>): string[] {
  try {
    return WebAssembly.Module.imports(new WebAssembly.Module(wasm as Uint8Array<ArrayBuffer>))
      .filter((imp) => imp.kind === "function" && imp.module === RHO_PROCESS_NAMESPACE)
      .map((imp) => imp.name);
  } catch {
    return [];
  }
}

/**
 * This process's environment as the snapshot's pair list: the entries whose
 * value is a string (the type admits undefined for values Node never
 * actually carries in `process.env`'s own reading).
 */
function processEnvVars(): [string, string][] {
  return Object.entries(process.env).filter((pair): pair is [string, string] => pair[1] !== undefined);
}

/**
 * Instantiate a compiled module with the compiler's text host and call its
 * `main()` in-process — the engine `rho test` runs on: whatever the module
 * writes is decoded UTF-8 handed to `write` (fd 1 counts as program stdout),
 * which is what showing a failed test's own output under its result line
 * wants. Its `readLine()` input comes from `read`. `oomHook` binds the
 * `rho.oom` import for a module built with `oom: "hook"`. `serial`
 * carries the recorded serial transcripts `rho test --serial-transcripts`
 * loaded — the replay devices the rho_serial group answers opens with
 * (an absent set is the empty recorded farm: every open refuses with the
 * no-such-device condition). `webcodecs` carries the recorded encoder
 * transcripts `rho test --webcodecs-transcripts` loaded — the replay
 * devices the rho_webcodecs group answers creates with (frames and pools
 * need no recordings; an absent set is the empty recorded farm: every
 * create refuses with the no-such-encoder condition). `webgl` carries the
 * recorded WebGL transcripts `rho test --webgl-transcripts` loaded — the
 * replay contexts the rho_webgl group answers creates with (an absent set
 * is the empty recorded farm: every create refuses with the
 * no-such-context condition). `webgpu` carries the recorded WebGPU
 * transcripts `rho test --webgpu-transcripts` loaded — the replay devices
 * the rho_webgpu group answers creates with (an absent set is the empty
 * recorded farm: every create refuses with the no-such-adapter condition).
 * `midi` carries the recorded MIDI transcripts `rho test
 * --midi-transcripts` loaded — the replay devices the rho_midi group
 * answers opens with (an absent set is the empty recorded farm: every
 * open refuses with the no-such-device condition).
 */
/** The lossy UTF-8 decode the text-mode host paths keep (one U+FFFD per
 * maximal malformed subpart — the same law the compiler's own text shim). */
const textDecoder = new TextDecoder("utf-8", { fatal: false });

function textDecode(bytes: Uint8Array): string {
  return textDecoder.decode(bytes);
}

async function runMainText(
  wasm: Uint8Array<ArrayBuffer>,
  write: (text: string, fd: number) => void,
  read: WasiRead,
  oomHook: boolean,
  serial?: SerialTranscript[],
  webcodecs?: EncoderTranscript[],
  webgl?: WebglTranscript[],
  webgpu?: WebgpuTranscript[],
  midi?: MidiTranscript[],
  root?: string,
  env?: RhoEnvSnapshot,
  timings?: RunTimings,
): Promise<MainRun> {
  let printed = false;
  let instance: WebAssembly.Instance;
  // The file-system tier a test file may import: with a root, the byte
  // shim's wasi_snapshot_preview1 replaces the text shim's wholesale (the
  // same fd_write/fd_read/proc_exit trio — the bytes decode here — plus
  // the path functions over the root). No root, no fs functions: a test
  // file that opens a path cannot instantiate, the named-refusal law.
  const fsHost =
    root === undefined
      ? undefined
      : wasiByteImports(
          (bytes, fd) => {
            if (fd !== 2) printed = true;
            write(textDecode(bytes), fd);
          },
          read,
          { ...(oomHook ? { oomHook: true } : {}), ...(root === undefined ? {} : { root }) },
        );
  // The built-in host groups bind under a test run exactly as they do
  // under `rho run`: the rho_clock pair std/clock wraps is the host's own
  // performance and epoch clocks, the rho_canvas group is the software
  // canvas std/canvas wraps, the rho_webaudio group is the offline audio
  // engine std/webaudio wraps, the rho_serial group is the replay
  // engine std/serial wraps over `serial`'s recorded devices, the
  // rho_webcodecs group is the frames-and-encoders engine web/webcodecs
  // wraps over `webcodecs`'s recorded encoders, the rho_webgl group is the
  // replay engine web/webgl wraps over `webgl`'s recorded contexts,
  // the rho_webgpu group is the replay engine web/webgpu wraps over
  // `webgpu`'s recorded devices, and the rho_env group is the suite's own
  // program environment (`env`'s snapshot — the suite's path as its argv[0],
  // this process's environment) — each bound under every spelling the wasm
  // declares (a std extern arrives qualified — `clock.monotonicMs`,
  // `canvas.canvasCreateHost`, `webaudio.audioContextCreateHost`,
  // `serial.serialOpenHost`, `webcodecs.webcodecsFrameCreateHost`,
  // `webgl.webglCreateHost`, `webgpu.webgpuCreateHost`, `env.envArgCount` —
  // and the plain spelling is a program's own declaration), so a clock-,
  // canvas-, audio-, serial-, webcodecs-, webgl-, webgpu- or env-reading
  // suite runs with no flag. Anything past the covered names still refuses
  // with the missing-import line.
  const clock = rhoClockGroupFor(wasm);
  const canvas = rhoCanvasGroupFor(wasm);
  // The step hook binds as a no-op here too: a suite compiled with
  // `debug = "full"` runs like any other, the debugger absent.
  const stepImports = importsStepHook(wasm) ? { rho_debug: { step: () => {} } } : undefined;
  const audio = rhoWebAudioGroupFor(wasm);
  const serialGroup = rhoSerialGroupFor(wasm, replayDeviceMaker(serial ?? []));
  const webcodecsGroup = rhoWebcodecsGroupFor(wasm, replayEncoderMaker(webcodecs ?? []));
  const webglGroup = rhoWebglGroupFor(wasm, replayContextMaker(webgl ?? []));
  const webgpuGroup = rhoWebgpuGroupFor(wasm, replayDeviceMakerForWebgpu(webgpu ?? []));
  const midiGroup = rhoMidiGroupFor(wasm, replayDeviceMakerForMidi(midi ?? []));
  const envGroup = env !== undefined ? rhoEnvGroupFor(wasm, env) : undefined;
  // The built-in process surface (std/process's group) binds under the
  // same law: exit ends the run (the caller reads the relayed status off
  // the RhoExit throw), the cancellation poll answers "never cancelled" —
  // a run's own signals end the process — and the interrupt registration
  // refuses by name.
  const procGroup = rhoProcessGroupFor(wasm);
  const host = {
    ...(oomHook ? { oomHook: true as const } : {}),
    ...(clock !== undefined ||
    canvas !== undefined ||
    audio !== undefined ||
    serialGroup !== undefined ||
    webcodecsGroup !== undefined ||
    webglGroup !== undefined ||
    webgpuGroup !== undefined ||
    midiGroup !== undefined ||
    envGroup !== undefined ||
    procGroup !== undefined ||
    stepImports !== undefined
      ? {
          imports: {
            ...(clock ?? {}),
            ...(canvas?.imports ?? {}),
            ...(audio?.imports ?? {}),
            ...(serialGroup?.imports ?? {}),
            ...(webcodecsGroup?.imports ?? {}),
            ...(webglGroup?.imports ?? {}),
            ...(webgpuGroup?.imports ?? {}),
            ...(midiGroup?.imports ?? {}),
            ...(envGroup ?? {}),
            ...(procGroup ?? {}),
            ...(stepImports ?? {}),
          },
        }
      : {}),
  };
  const effectiveHost =
    fsHost === undefined
      ? host
      : ({
          ...host,
          imports: {
            ...((host.imports ?? {}) as Record<string, unknown>),
            ...(fsHost.imports.wasi_snapshot_preview1 !== undefined
              ? { wasi_snapshot_preview1: fsHost.imports.wasi_snapshot_preview1 }
              : {}),
            ...(fsHost.imports.rho !== undefined
              ? { rho: { ...(((host.imports ?? {}) as Record<string, Record<string, unknown>>).rho ?? {}), ...fsHost.imports.rho } }
              : {}),
          },
        } as typeof host);
  try {
    const instantiateStart = timings !== undefined ? performance.now() : 0;
    instance = await instantiateRho(
      wasm,
      (text, fd) => {
        if (fd !== 2) printed = true;
        write(text, fd);
      },
      read,
      effectiveHost,
    );
    if (timings !== undefined) timings.instantiateMs = performance.now() - instantiateStart;
    // The canvas, audio, serial, webcodecs, webgl and webgpu groups'
    // attach hands their functions the instance's memory views (the clock
    // needs no instance; the canvas reads and writes module memory during
    // each pixel call, the audio engine writes each capture's f32 frames
    // there, the serial ports read and write it during each exchange call,
    // the webcodecs encoders during each frame upload, the webgl contexts
    // during each upload and read, the webgpu devices during each write,
    // copy, dispatch and read).
    canvas?.attach(instance);
    audio?.attach(instance);
    serialGroup?.attach(instance);
    webcodecsGroup?.attach(instance);
    webglGroup?.attach(instance);
    webgpuGroup?.attach(instance);
    midiGroup?.attach(instance);
    // The fs host's own attach: its byte shim reads the instance's memory
    // through views it binds here — without it every fd_write answers
    // EBADF and the run's own prints trap.
    fsHost?.attach(instance);
  } catch (err) {
    const needs = missingExternImports(err, wasm);
    if (needs !== undefined) return { ok: false, kind: "imports", reason: needs };
    throw err;
  }
  return callModuleMain(instance, () => printed, undefined, timings);
}

/**
 * Instantiate a compiled module with the CLI's byte host and call its
 * `main()` in-process — the engine `rho run` runs on: whatever the module
 * writes reaches `write` as the raw fd_write bytes, undecoded, so a program
 * can emit bytes that are not text; its `readLine()` input comes from
 * `read`, pulled lazily. `oomHook` binds the `rho.oom` import for a module
 * built with `oom: "hook"`, so an allocation failure surfaces as `RhoOOM`.
 * `externs` carries the extern shim functions, one group per wasm import
 * namespace, merged beside the host's own namespaces — the built-in
 * `rho_clock` clock and the built-in `rho_env` program environment under
 * every plain run (merged by the caller), the
 * built-in `rho_canvas` canvas, `rho_webaudio` audio graph, `rho_serial`
 * replay ports, `rho_webcodecs` frames-and-encoders, `rho_webgl` replay
 * contexts, `rho_webgpu` WebGPU devices and `rho_midi` MIDI devices bound
 * HERE for exactly the modules that declare them (their surfaces and
 * engines are per-run state the binding attaches to the instance;
 * `serial` carries the recorded transcripts `--serial-transcripts` loaded,
 * the empty recorded farm without it; `webcodecs` carries the recorded
 * encoder transcripts `--webcodecs-transcripts` loaded — frames and pools
 * need no recordings; `webgl`, `webgpu` and `midi` carry the recorded
 * transcripts `--webgl-transcripts`, `--webgpu-transcripts` and
 * `--midi-transcripts` loaded — the empty recorded farm without any),
 * plus one group per
 * `--extern` spec (see `externShims`); a caller-provided namespace
 * replaces the built-in group wholesale, the same law the clock keeps.
 * `externed` says whether the user named any
 * `--extern` module, so the shortfall message can blame the right absence.
 */
async function runMainBytes(
  wasm: Uint8Array<ArrayBuffer>,
  write: (bytes: Uint8Array, fd: number) => void,
  read: WasiRead,
  oomHook: boolean,
  externs?: WebAssembly.Imports,
  externed = false,
  afterMain?: (instance: WebAssembly.Instance) => void,
  serial?: SerialTranscript[],
  webcodecs?: EncoderTranscript[],
  webgl?: WebglTranscript[],
  webgpu?: WebgpuTranscript[],
  midi?: MidiTranscript[],
  workers = 0,
  root?: string,
  /** The chain's own printed flag: a linked app's prints flow through the CORE instance's fd_write (rho_print is the core's helper), so the quiet-status law reads this too. */
  chainPrinted?: () => boolean,
): Promise<MainRun> {
  // The built-in canvas, audio, serial, webcodecs, webgl and webgpu
  // groups bind for exactly the modules that declare them; a caller's own
  // rho_canvas, rho_webaudio, rho_serial, rho_webcodecs, rho_webgl or
  // rho_webgpu table (--extern, or an import object an embedder path
  // assembled) replaces it wholesale, the namespace-level replace law the
  // clock keeps.
  const canvasBinding = rhoCanvasGroupFor(wasm);
  const userProvidesCanvas = externs?.[RHO_CANVAS_NAMESPACE] !== undefined;
  const canvasAttach =
    canvasBinding !== undefined && !userProvidesCanvas ? canvasBinding.attach : undefined;
  // The instrumented build's step hook binds as a no-op for a plain run —
  // `rho run` executes an instrumented module at full speed unless a
  // debugger drives it — under the same replace law (a caller's own
  // rho_debug table wins).
  const userProvidesStep = externs?.[RHO_DEBUG_NAMESPACE] !== undefined;
  const stepGroup =
    !userProvidesStep && importsStepHook(wasm)
      ? { [RHO_DEBUG_NAMESPACE]: { step: () => {} } }
      : undefined;
  const audioBinding = rhoWebAudioGroupFor(wasm);
  const userProvidesAudio = externs?.[RHO_WEBAUDIO_NAMESPACE] !== undefined;
  const audioAttach =
    audioBinding !== undefined && !userProvidesAudio ? audioBinding.attach : undefined;
  const serialBinding = rhoSerialGroupFor(wasm, replayDeviceMaker(serial ?? []));
  const userProvidesSerial = externs?.[RHO_SERIAL_NAMESPACE] !== undefined;
  const serialAttach =
    serialBinding !== undefined && !userProvidesSerial ? serialBinding.attach : undefined;
  const webcodecsBinding = rhoWebcodecsGroupFor(wasm, replayEncoderMaker(webcodecs ?? []));
  const userProvidesWebcodecs = externs?.[RHO_WEBCODECS_NAMESPACE] !== undefined;
  const webcodecsAttach =
    webcodecsBinding !== undefined && !userProvidesWebcodecs ? webcodecsBinding.attach : undefined;
  const webglBinding = rhoWebglGroupFor(wasm, replayContextMaker(webgl ?? []));
  const userProvidesWebgl = externs?.[RHO_WEBGL_NAMESPACE] !== undefined;
  const webglAttach =
    webglBinding !== undefined && !userProvidesWebgl ? webglBinding.attach : undefined;
  const webgpuBinding = rhoWebgpuGroupFor(wasm, replayDeviceMakerForWebgpu(webgpu ?? []));
  const userProvidesWebgpu = externs?.[RHO_WEBGPU_NAMESPACE] !== undefined;
  const webgpuAttach =
    webgpuBinding !== undefined && !userProvidesWebgpu ? webgpuBinding.attach : undefined;
  const midiBinding = rhoMidiGroupFor(wasm, replayDeviceMakerForMidi(midi ?? []));
  const userProvidesMidi = externs?.[RHO_MIDI_NAMESPACE] !== undefined;
  const midiAttach = midiBinding !== undefined && !userProvidesMidi ? midiBinding.attach : undefined;
  const builtInHost =
    canvasAttach === undefined &&
    audioAttach === undefined &&
    serialAttach === undefined &&
    webcodecsAttach === undefined &&
    webglAttach === undefined &&
    webgpuAttach === undefined &&
    midiAttach === undefined
      ? undefined
      : {
          imports: {
            ...(canvasAttach !== undefined ? canvasBinding!.imports : {}),
            ...(audioAttach !== undefined ? audioBinding!.imports : {}),
            ...(serialAttach !== undefined ? serialBinding!.imports : {}),
            ...(webcodecsAttach !== undefined ? webcodecsBinding!.imports : {}),
            ...(webglAttach !== undefined ? webglBinding!.imports : {}),
            ...(webgpuAttach !== undefined ? webgpuBinding!.imports : {}),
            ...(midiAttach !== undefined ? midiBinding!.imports : {}),
          },
        };
  const effectiveExterns =
    builtInHost === undefined ? externs : { ...builtInHost.imports, ...externs };
  // The extern groups bind BEFORE instantiating, so a missing extern is
  // reported by the CLI's own message instead of the engine's loader text:
  // one line naming exactly the `namespace.name` pairs the module wanted and
  // the run did not have.
  const externGroups = effectiveExterns === undefined ? undefined : externGroupsFor(wasm, effectiveExterns);
  if (externGroups !== undefined && externGroups.missing.length > 0) {
    return {
      ok: false,
      kind: "imports",
      reason: externShortfallMessage(externGroups.missing, externed),
    };
  }
  let printed = false;
  const host = wasiByteImports(
    (bytes, fd) => {
      if (fd !== 2) printed = true;
      write(bytes, fd);
    },
    read,
    oomHook ? { oomHook: true, ...(root === undefined ? {} : { root }) } : root === undefined ? undefined : { root },
  );
  let instance: WebAssembly.Instance;
  // The threads tier's shared memory: the module imports it (`rho.memory`,
  // shared limits — the emitting side of this contract is
  // `[build].features = ["threads"]`), so THIS host creates the one
  // `WebAssembly.Memory({ initial, maximum, shared: true })` every
  // instance shares. The `rho` namespace merge keeps the oom hook when a
  // module asks for both; a plain module imports nothing here and never
  // notices.
  const sharedLimits = readSharedMemoryImport(wasm);
  const sharedMemory =
    sharedLimits !== undefined
      ? new WebAssembly.Memory({ initial: sharedLimits.initial, maximum: sharedLimits.maximum, shared: true })
      : undefined;
  const hostImports: WebAssembly.Imports =
    sharedMemory === undefined
      ? host.imports
      : { ...host.imports, rho: { ...host.imports.rho, memory: sharedMemory } };
  let compiled: WebAssembly.Module;
  try {
    const bound = await WebAssembly.instantiate(wasm, {
      ...stepGroup,
      // The caller's raw externs bind first: a linked app's rho.core
      // carries the shared memory and the runtime globals — non-function
      // imports the groups' walk (functions only) never binds.
      ...effectiveExterns,
      // The per-function groups then merge PER NAMESPACE over them: the
      // groups carry the dotted-field spellings the raw namespace tables
      // cannot name (an extern declared in an imported file imports as
      // `file.name`, and the raw table's plain `name` would leave it
      // unbound), while the raw namespace's non-function bindings — the
      // chain's memory and runtime globals — survive the merge.
      ...Object.fromEntries(
        Object.entries(externGroups?.groups ?? {}).map(([ns, group]) => [
          ns,
          { ...(effectiveExterns ?? {})[ns], ...group },
        ]),
      ),
      ...hostImports,
    });
    instance = bound.instance;
    compiled = bound.module;
  } catch (err) {
    const needs = missingExternImports(err, wasm);
    if (needs !== undefined) return { ok: false, kind: "imports", reason: needs };
    throw err;
  }
  host.attach(instance);
  // The canvas, audio, serial, webcodecs and webgl groups' functions read
  // and write module memory during each pixel/capture/exchange/upload call,
  // so they need the instance's memory views — handed over here, after
  // instantiate succeeded and before any module code runs.
  canvasAttach?.(instance);
  audioAttach?.(instance);
  serialAttach?.(instance);
  webcodecsAttach?.(instance);
  webglAttach?.(instance);
  webgpuAttach?.(instance);
  midiAttach?.(instance);
  // The threads tier's worker pool (the host glue — never rho source):
  // N worker threads, each instantiating the SAME module against the SAME
  // shared memory and running the designated `workerMain(workerId: i32)`
  // entry with its id, while the main thread's own main() runs the
  // program's coordinating half. Spawned BEFORE main so a protocol that
  // starts polling immediately meets a pool already instantiating. A
  // successful main JOINS the pool (every worker's verdict lands before
  // the process exits); a failed or thrown main TERMINATED it — a main
  // that never reached its end leaves parked workers nobody will notify,
  // and waiting for them would hang the run past its own failure.
  if (workers > 0) {
    if (sharedMemory === undefined) {
      return {
        ok: false,
        kind: "workers",
        reason:
          "was built without the threads feature — 'rho run --workers N' needs a module whose [build].features list includes \"threads\" (a shared memory to run the pool against)",
      };
    }
    const exportNames = WebAssembly.Module.exports(compiled).map((e) => e.name);
    if (!exportNames.includes(WORKER_ENTRY)) {
      return {
        ok: false,
        kind: "workers",
        reason: `exports no '${WORKER_ENTRY}(workerId: i32)' entry for the pool to run — add a #[cfg(threads)] pub fn ${WORKER_ENTRY}(workerId: i32) -> i32 to the program's root file`,
        instance,
      };
    }
  }
  if (workers === 0) {
    return callModuleMain(instance, () => printed || (chainPrinted?.() === true), afterMain);
  }
  const pool: Worker[] = [];
  const workerUrl = new URL("./run-worker.js", import.meta.url);
  for (let id = 0; id < workers; id++) {
    pool.push(
      new Worker(workerUrl, {
        workerData: { wasm: Buffer.from(wasm), memory: sharedMemory, entry: WORKER_ENTRY, id },
      }),
    );
  }
  let mainRun: MainRun;
  try {
    mainRun = callModuleMain(instance, () => printed, afterMain);
  } catch (err) {
    for (const w of pool) void w.terminate();
    throw err;
  }
  if (!mainRun.ok) {
    for (const w of pool) void w.terminate();
    return mainRun;
  }
  const verdicts = await Promise.all(
    pool.map(
      (w) =>
        new Promise<{ ok: boolean; message?: string; trap?: { kind: number; index: number; length: number; offset: number } }>(
          (resolve) => {
            w.on("message", (m) => resolve(m));
            w.on("error", (e) => resolve({ ok: false, message: String(e) }));
            w.on("exit", (code) =>
              resolve(code === 0 ? { ok: true } : { ok: false, message: `worker exited with status ${code}` }),
            );
          },
        ),
    ),
  );
  const failed = verdicts.filter((v) => !v.ok);
  if (failed.length > 0) {
    // Each failing worker's own record, read at trap time (the verdict's
    // `trap` field): the caller renders it the way main's traps render,
    // located against the compile's sources. A verdict without a record
    // keeps the engine's raw text — the honest answer for a trap no
    // checked path filled. The pool's run compiles the entries' trap-record
    // reset out (the `trapRecordReset: false` shape above), so within the
    // run the record's only writers are the fills themselves and a trapped
    // worker's read completes — the scheduler cannot starve the read into
    // a torn answer the way a sibling instance's entry-start clear could
    // when the reset rode every entry.
    const failures: WorkerFailure[] = failed.map((v) => ({
      id: verdicts.indexOf(v),
      message: v.message ?? "worker failed",
      ...(v.trap !== undefined && v.trap.kind !== 0 ? { trap: v.trap as TrapRecord } : {}),
    }));
    return {
      ok: false,
      kind: "workers",
      reason: failed.map((v) => v.message ?? "worker failed").join("; "),
      instance,
      failures,
    };
  }
  return mainRun;
}

/**
 * The message for an instantiation failure that is a missing import — the
 * shape an `extern`-declaring module produces under a host that supplies no
 * functions for it (`rho test`'s text engine; `rho run` pre-checks its own
 * instantiation in `externShortfall` and only reaches this as a fall-back) —
 * or undefined when `err` is something else. The names come from the
 * module's own import section, minus the namespaces the CLI's host supplies
 * (`wasi_snapshot_preview1`; `rho` when the hook is bound; `rho_debug` when
 * an instrumented module's step hook is), so the message names exactly what
 * an embedder's import object must carry.
 */
function missingExternImports(err: unknown, wasm: Uint8Array<ArrayBuffer>): string | undefined {
  const text = err instanceof Error ? err.message : String(err);
  if (!/Import #\d+/.test(text)) return undefined;
  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(wasm);
  } catch {
    return undefined;
  }
  const provided = new Set(["wasi_snapshot_preview1", "rho", RHO_DEBUG_NAMESPACE]);
  const needs = WebAssembly.Module.imports(mod)
    .filter((imp) => imp.kind === "function" && !provided.has(imp.module))
    .map((imp) => `${imp.module}.${imp.name}`);
  if (needs.length === 0) return undefined;
  return `needs host imports (${needs.join(", ")}) — 'rho run' provides none; instantiate the module with an import object that supplies them`;
}

/** The namespaces `rho run` itself provides; `--extern` cannot name them. */
const HOST_PROVIDED_NAMESPACES = new Set(["wasi_snapshot_preview1", "rho", RHO_DEBUG_NAMESPACE]);

/**
 * The designated worker entry `rho run --workers N` runs on every pool
 * member: the exported `pub fn workerMain(workerId: i32) -> i32` in the
 * program's root file (the threads tier's naming law — one convention the
 * glue and the std/atomic docs both spell, so a program needs no flag to
 * name its own entry).
 */
const WORKER_ENTRY = "workerMain";

/** One parsed `--extern` value: a wasm import namespace and a module path. */
interface ExternSpec {
  /** The wasm import namespace the shim's functions are provided under. */
  namespace: string;
  /** The ES-module path exactly as given (resolved against the cwd). */
  path: string;
}

/**
 * Parse one `--extern` value: `[<namespace>=]<path-to-module.mjs>`. The
 * namespace before the first `=`; without one it is `env`, the conventional
 * namespace rho's extern declarations use. An empty namespace, an empty
 * path, a reserved host namespace (`wasi_snapshot_preview1` — the WASI
 * shims; `rho` — the oom hook; `rho_debug` — the instrumented build's step
 * hook; the built-in `rho_clock` clock, `rho_canvas` canvas and `rho_env`
 * program environment are NOT reserved: naming any replaces the default
 * group), or the same namespace
 * named twice across the command's specs is a clean exit-1 error: the
 * mapping law stays one shim module per namespace.
 */
function parseExternSpecs(values: string[]): ExternSpec[] {
  const specs: ExternSpec[] = [];
  const seen = new Map<string, string>();
  for (const value of values) {
    const eq = value.indexOf("=");
    const namespace = eq < 0 ? "env" : value.slice(0, eq);
    const path = eq < 0 ? value : value.slice(eq + 1);
    if (namespace.length === 0 || path.length === 0) {
      console.error(`error: --extern: expected [<namespace>=]<module.mjs>, found '${value}'`);
      process.exit(USAGE_EXIT);
    }
    if (HOST_PROVIDED_NAMESPACES.has(namespace)) {
      console.error(
        `error: --extern: '${namespace}' is provided by rho run itself (${namespace === "rho" ? "the oom-hook namespace" : "the WASI shims"}); externs cannot override it`,
      );
      process.exit(USAGE_EXIT);
    }
    const previous = seen.get(namespace);
    if (previous !== undefined) {
      console.error(`error: --extern: namespace '${namespace}' is provided twice ('${previous}' and '${path}')`);
      process.exit(USAGE_EXIT);
    }
    seen.set(namespace, path);
    specs.push({ namespace, path });
  }
  return specs;
}

/**
 * Load the `--extern` shim modules and shape them as raw per-namespace
 * function tables. Each spec's ES module is imported by its path resolved
 * against the working directory; when its default export is an object (the
 * shape a `.mjs` hosting a whole table in one binding uses), that object is
 * the namespace's table, otherwise the module's named exports ARE the table.
 * Only callable entries enter the table. Binding to the module's declared
 * imports — including the `file.name` field spelling an extern declared in
 * an imported file carries — is `externGroupsFor`'s law below.
 */
async function externShims(specs: ExternSpec[]): Promise<WebAssembly.Imports> {
  const groups: WebAssembly.Imports = {};
  for (const spec of specs) {
    const url = pathToFileURL(resolve(spec.path)).href;
    let mod: Record<string, unknown>;
    try {
      mod = await import(url);
    } catch (err) {
      // A module that is not there at all is the common case and gets the
      // pointed message — where the resolver looked, and the path law —
      // instead of the loader's raw text (which names this CLI's own path as
      // the importer and reads like a bug here). Any other failure (a syntax
      // error in the shim, a bad transitive import) keeps the loader's own
      // message: it says exactly what broke.
      if ((err as NodeJS.ErrnoException | null)?.code === "ERR_MODULE_NOT_FOUND") {
        console.error(
          `error: --extern: failed to load '${spec.path}': no module file there (looked for '${resolve(spec.path)}') — the path resolves against the working directory`,
        );
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`error: --extern: failed to load '${spec.path}': ${msg}`);
      }
      process.exit(USAGE_EXIT);
    }
    const table: Record<string, unknown> =
      mod.default !== null && typeof mod.default === "object"
        ? (mod.default as Record<string, unknown>)
        : mod;
    const group: Record<string, (...args: unknown[]) => unknown> = {};
    for (const [name, value] of Object.entries(table)) {
      if (typeof value === "function") group[name] = value as (...args: unknown[]) => unknown;
    }
    groups[spec.namespace] = group;
  }
  return groups;
}

/**
 * Bind the loaded `--extern` tables to the module's declared imports. THE
 * MAPPING LAW, pinned: an extern is provided by the shim export named after
 * it; an extern declared in an IMPORTED file reaches the shim under its own
 * name too — the `file.` qualification is rho-internal (it keeps two files'
 * same-named externs from colliding in the wasm import section) and is
 * stripped for the lookup, so `env.lib.scale` binds the shim's `scale`. An
 * export spelled with the exact wasm field (`export { scale as "lib.scale"
 * }`) wins over the plain name, giving a shim a way to tell two files'
 * externs apart.
 *
 * Returns the import object's extern groups, keyed by the wasm import
 * section's own `module`/`name` pairs, plus every `namespace.name` pair no
 * table provided — the caller reports those as one clean `error:` line, so
 * an incomplete shim is never an engine LinkError.
 */
function externGroupsFor(
  wasm: Uint8Array<ArrayBuffer>,
  externs: WebAssembly.Imports,
): { groups: WebAssembly.Imports; missing: string[] } {
  const bound: WebAssembly.Imports = {};
  const missing: string[] = [];
  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(wasm);
  } catch {
    return { groups: bound, missing }; // let instantiate report an unreadable module
  }
  for (const imp of WebAssembly.Module.imports(mod)) {
    if (imp.kind !== "function" || HOST_PROVIDED_NAMESPACES.has(imp.module)) continue;
    const group = externs[imp.module] as Record<string, unknown> | undefined;
    if (group === undefined) {
      missing.push(`${imp.module}.${imp.name}`);
      continue;
    }
    const fn =
      typeof group[imp.name] === "function"
        ? group[imp.name]
        : imp.name.includes(".")
          ? group[imp.name.slice(imp.name.lastIndexOf(".") + 1)]
          : undefined;
    if (typeof fn !== "function") {
      missing.push(`${imp.module}.${imp.name}`);
      continue;
    }
    let ns = bound[imp.module] as Record<string, unknown> | undefined;
    if (ns === undefined) ns = bound[imp.module] = {};
    ns[imp.name] = fn;
  }
  return { groups: bound, missing };
}

/**
 * Why the module cannot instantiate yet, as one message: every
 * `namespace.name` function import the module declares that neither the
 * host's own namespaces (`wasi_snapshot_preview1`, `rho`, and the
 * `rho_debug` step hook an instrumented module binds), the built-in
 * `rho_clock` clock, the built-in `rho_canvas` canvas, the built-in
 * `rho_webaudio` audio graph, the built-in `rho_env` program environment,
 * nor a loaded `--extern` group provides.
 * Undefined when everything wanted is at hand.
 * Without `--extern`, the message names the built-in groups as the only
 * extern surface `rho run` carries on its own; everything past them wants
 * a shim or an import object.
 */
function externShortfallMessage(missing: string[], externed: boolean): string {
  if (!externed) {
    return `needs host imports (${missing.join(", ")}) — 'rho run' provides only its WASI shims, the built-in rho_clock clock, the built-in rho_canvas canvas, the built-in rho_webaudio audio graph, the built-in rho_serial replay ports, the built-in rho_webcodecs webcodecs frames and encoders, the built-in rho_webgl replay contexts, the built-in rho_webgpu WebGPU devices, the built-in rho_midi replay devices, the built-in rho_env program environment, the built-in rho_process surface (exit, the cancellation poll) and the instrumented build's no-op rho_debug step hook; supply these with --extern <namespace>=<module.mjs> or an import object that carries them`;
  }
  return `needs host imports (${missing.join(", ")}) — the --extern modules do not provide them; each namespace module must export a function per wanted name`;
}

/**
 * Load the recorded serial transcripts `--serial-transcripts <dir>` names:
 * every `.json` file directly in the directory, parsed through the
 * compiler's `parseSerialTranscript` (the format the rho_serial group's
 * header spells). Any unreadable file or parse failure is a clean exit-1
 * error naming the file and the reason; an empty directory loads nothing
 * (the group answers every open with the no-such-device condition), and a
 * path that is not a directory is the same clean error.
 */
function loadMidiTranscripts(dir: string): MidiTranscript[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    console.error(`error: --midi-transcripts cannot read '${displayPath(dir)}': ${err instanceof Error ? err.message : String(err)}`);
    process.exit(USAGE_EXIT);
  }
  const transcripts: MidiTranscript[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const file = join(dir, entry.name);
    const parsed = parseMidiTranscript(readFileSync(file, "utf8"));
    if (!parsed.ok) {
      console.error(`error: ${displayPath(file)}: ${parsed.error}`);
      process.exit(USAGE_EXIT);
    }
    transcripts.push(parsed.transcript);
  }
  return transcripts;
}

function loadSerialTranscripts(dir: string): SerialTranscript[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    console.error(`error: --serial-transcripts cannot read '${displayPath(dir)}': ${err instanceof Error ? err.message : String(err)}`);
    process.exit(USAGE_EXIT);
  }
  const transcripts: SerialTranscript[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const file = join(dir, entry.name);
    const parsed = parseSerialTranscript(readFileSync(file, "utf8"));
    if (!parsed.ok) {
      console.error(`error: ${displayPath(file)}: ${parsed.error}`);
      process.exit(USAGE_EXIT);
    }
    transcripts.push(parsed.transcript);
  }
  return transcripts;
}

/**
 * Load the recorded webcodecs encoder transcripts `--webcodecs-transcripts
 * <dir>` names: every `.json` file directly in the directory, parsed
 * through the compiler's `parseWebcodecsTranscript` (the format the
 * rho_webcodecs group's header spells). Any unreadable file or parse
 * failure is a clean exit-1 error naming the file and the reason; an empty
 * directory loads nothing (the group answers every create with the
 * no-such-encoder condition — frames and pools are unaffected), and a
 * path that is not a directory is the same clean error.
 */
function loadWebcodecsTranscripts(dir: string): EncoderTranscript[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    console.error(`error: --webcodecs-transcripts cannot read '${displayPath(dir)}': ${err instanceof Error ? err.message : String(err)}`);
    process.exit(USAGE_EXIT);
  }
  const transcripts: EncoderTranscript[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const file = join(dir, entry.name);
    const parsed = parseWebcodecsTranscript(readFileSync(file, "utf8"));
    if (!parsed.ok) {
      console.error(`error: ${displayPath(file)}: ${parsed.error}`);
      process.exit(USAGE_EXIT);
    }
    transcripts.push(parsed.transcript);
  }
  return transcripts;
}

/**
 * Load the recorded WebGL transcripts `--webgl-transcripts <dir>` names:
 * every `.json` file directly in the directory, parsed through the
 * compiler's `parseWebglTranscript` (the format the rho_webgl group's
 * header spells). Any unreadable file or parse failure is a clean exit-1
 * error naming the file and the reason; an empty directory loads nothing
 * (the group answers every create with the no-such-context condition), and
 * a path that is not a directory is the same clean error.
 */
function loadWebglTranscripts(dir: string): WebglTranscript[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    console.error(`error: --webgl-transcripts cannot read '${displayPath(dir)}': ${err instanceof Error ? err.message : String(err)}`);
    process.exit(USAGE_EXIT);
  }
  const transcripts: WebglTranscript[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const file = join(dir, entry.name);
    const parsed = parseWebglTranscript(readFileSync(file, "utf8"));
    if (!parsed.ok) {
      console.error(`error: ${displayPath(file)}: ${parsed.error}`);
      process.exit(USAGE_EXIT);
    }
    transcripts.push(parsed.transcript);
  }
  return transcripts;
}

/**
 * Load the recorded WebGPU transcripts `--webgpu-transcripts <dir>` names:
 * every `.json` file in the directory through the compiler's
 * `parseWebgpuTranscript` (the format the rho_webgpu group's header
 * spells). A broken fixture is a clean exit-1 error naming the file, and
 * an unreadable directory the same — both before anything compiles.
 */
function loadWebgpuTranscripts(dir: string): WebgpuTranscript[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    console.error(`error: --webgpu-transcripts cannot read '${displayPath(dir)}': ${err instanceof Error ? err.message : String(err)}`);
    process.exit(USAGE_EXIT);
  }
  const transcripts: WebgpuTranscript[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const file = join(dir, entry.name);
    const parsed = parseWebgpuTranscript(readFileSync(file, "utf8"));
    if (!parsed.ok) {
      console.error(`error: ${displayPath(file)}: ${parsed.error}`);
      process.exit(USAGE_EXIT);
    }
    transcripts.push(parsed.transcript);
  }
  return transcripts;
}

/**
 * Write every byte of `bytes` to the open descriptor `fd`: a partial write —
 * possible on a pipe once its buffer fills — is continued until done, and a
 * write that makes no progress is an error rather than a spin.
 */
function writeAll(fd: number, bytes: Uint8Array): void {
  let offset = 0;
  while (offset < bytes.length) {
    const written = writeSync(fd, bytes, offset, bytes.length - offset);
    if (written <= 0) {
      throw new Error(`write to file descriptor ${fd} made no progress`);
    }
    offset += written;
  }
}

/** What handing a compiled module to an external wasmtime did. */
interface WasmtimeRun {
  /** The process status, or 1 when wasmtime could not run the module at all. */
  status: number;
  /** What the module wrote to stdout; captured only on request. */
  stdout: string;
  /** Why wasmtime could not be spawned, when it could not. */
  spawnError: string | null;
  /** Whether the run was killed for outliving `timeoutMs`, when that was given. */
  timedOut?: boolean;
}

/**
 * The program environment's spawn options: `argv` is the program's own
 * argv (its name first — wasmtime's `--argv0` pins it, so the snapshot
 * answers the name the user spelled, never the temp module path), and
 * `inheritEnv` passes this process's environment through (`-S inherit-env`).
 * `envFields` (non-empty) writes the `rho_env` bridge module beside the
 * run's module and preloads it under the `rho_env` namespace: the bridge's
 * own imports are the four WASI functions that carry argv and environ, its
 * exports follow the fields the run module declares, and a module that
 * reads the environment runs on the plain engine exactly as it does
 * in-process. See envbridge.ts.
 */
interface WasmtimeEnvOptions {
  argv?: string[];
  inheritEnv?: boolean;
  envFields?: string[];
  /** The `rho_process` fields the module declares — the process bridge's exports follow them. */
  procFields?: string[];
}

/**
 * Hand a compiled module to an external `wasmtime run` — the other engine
 * `rho run` and `rho test` share. The module exports a `_start` WASI-command
 * wrapper that calls main and relays its result through proc_exit, so
 * `wasmtime run` makes the process exit status main()'s return, the way the
 * in-process path relays it too. No linker flags: the modules the CLI builds
 * import only standard WASI — out of memory reports through the trap record
 * and a trap, and nothing in the `rho` namespace exists to link — so a plain
 * `wasmtime run` is the contract this path verifies on every run. With
 * `capture`, what the module writes to stdout is collected instead of passed
 * through. A runtime failure under this engine shows wasmtime's own crash
 * report (function names from the name section, no rho source position —
 * the trap record lives in memory wasmtime does not expose afterwards); the
 * located `error:` lines are the in-process engine's. `timeoutMs` bounds the
 * run: a module still going when it lapses is killed with the engine's own
 * process and `timedOut` says so — the external engine cannot be interrupted
 * the way the in-process one is, so its kill has to ride the spawn.
 */
function runWithWasmtime(
  wasm: Uint8Array<ArrayBuffer>,
  capture: boolean,
  timeoutMs?: number,
  root?: string,
  env?: WasmtimeEnvOptions,
): WasmtimeRun {
  const dir = mkdtempSync(join(tmpdir(), "rho-run-"));
  const wasmPath = join(dir, "module.wasm");
  try {
    writeFileSync(wasmPath, wasm);
    const spawnArgs = ["run"];
    if (root !== undefined) {
      // The fs tier's root: wasmtime preopens the same directory the
      // in-process engine resolves the paths against, so a std/fs program
      // answers byte-identical under both engines.
      spawnArgs.push("--dir", root);
    }
    if (env?.envFields !== undefined && env.envFields.length > 0) {
      const bridgePath = join(dir, "env-bridge.wat");
      writeFileSync(bridgePath, envBridgeWat(env.envFields));
      spawnArgs.push("--preload", `rho_env=${bridgePath}`);
    }
    if (env?.procFields !== undefined && env.procFields.length > 0) {
      // The process bridge: exit forwards to the engine's own proc_exit and
      // the cancellation poll answers 0. armInterrupt is exported by
      // nothing — the CLI refuses the run naming it before the spawn.
      const procPath = join(dir, "process-bridge.wat");
      writeFileSync(procPath, processBridgeWat(env.procFields));
      spawnArgs.push("--preload", `rho_process=${procPath}`);
    }
    if (env?.inheritEnv === true) {
      spawnArgs.push("-S", "inherit-env=y");
    }
    if (env?.argv !== undefined && env.argv.length > 0) {
      // argv[0] is the program's own name: wasmtime would answer the temp
      // module path it was handed, and the convention every host keeps is
      // the name the user spelled.
      spawnArgs.push("--argv0", env.argv[0]!);
    }
    spawnArgs.push(wasmPath);
    if (env?.argv !== undefined && env.argv.length > 1) {
      spawnArgs.push(...env.argv.slice(1));
    }
    const proc = spawnSync("wasmtime", spawnArgs, {
      stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
      encoding: "utf8",
      ...(timeoutMs !== undefined && timeoutMs > 0 ? { timeout: timeoutMs } : {}),
    });
    if (proc.error) {
      // The pointed fix for the common shape (spawn wasmtime ENOENT): the
      // engine is an external binary, and its absence has a standard cure.
      return {
        status: 1,
        stdout: "",
        spawnError: `${proc.error.message} — is a wasmtime binary installed and on PATH?`,
      };
    }
    // A timed-out run reports no status (the child died to the timeout's
    // signal), so the kill is named here rather than dressed up as exit 1.
    const timedOut = timeoutMs !== undefined && timeoutMs > 0 && proc.signal === "SIGTERM";
    return { status: proc.status ?? 1, stdout: proc.stdout ?? "", spawnError: null, ...(timedOut ? { timedOut } : {}) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * A test file's display title: a leading run of `// title:` lines at the very
 * top of the file, the last one winning. The first top-of-file line that is
 * not a `// title:` (a blank line, code, any other comment) ends the run;
 * nothing later in the file counts. The title is display metadata only — it
 * names the test in the result lines and matches `--filter` — and it never
 * decides the verdict: a test passes or fails by its run's exit status
 * alone, and no expectation is ever read out of a comment.
 */
function parseTestTitle(text: string): string | undefined {
  let rest = text;
  let title: string | undefined;
  for (;;) {
    const match = /^\/\/ title: (.*)\n?/.exec(rest);
    if (!match) break;
    title = match[1]!.trim();
    rest = rest.slice(match[0].length);
  }
  return title;
}

/** Directories a `rho test` / `rho fmt` search never enters. */
const SKIPPED_SEARCH_DIRS = new Set(["node_modules", "build", "dist", "target"]);

/**
 * Every file under `root` whose name ends with `suffix`, recursively — the
 * one search `rho test` (for `*.test.rho`) and `rho fmt` (for `*.rho`) share.
 * The search skips `node_modules`, the build output directories `build`,
 * `dist` and `target`, and hidden entries (a leading dot), and it never
 * follows symlinks, so a cycle cannot loop the walk. The result is sorted, so
 * a run reports its files in the same order every time.
 */
/**
 * The directory roots a library-walking command (fmt, lint) covers when the
 * caller names the toolchain's std tree: the std source root itself PLUS
 * every @rho-libs package in the sibling `packages/rho-libs/` workspace —
 * the whole library surface the packages law ships. Any other directory
 * stands for itself: the expansion recognizes a std tree by its name, its
 * units (directly under the directory, or under the `src/` root a
 * carrying rho.toml declares), and that sibling workspace — never by a
 * hardcoded path.
 */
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

function expandLibraryRoots(base: string): string[] {
  if (basename(base) !== "std") return [base];
  // The std tree spells the whole library: its own units plus every
  // @rho-libs package's. A tree's units sit either directly under the
  // directory (the vendored-copy layout) or under its source root `src/`
  // (a package carrying its own rho.toml) — whichever answers.
  const unitsRoot = (dir: string): string | null => {
    const src = join(dir, "src");
    const hasUnits = (root: string): boolean => {
      try {
        return readdirSync(root).some((name) => name.endsWith(".rho"));
      } catch {
        return false;
      }
    };
    if (hasUnits(src)) return src;
    return hasUnits(dir) ? dir : null;
  };
  const own = unitsRoot(base);
  if (own === null) return [base];
  const roots: string[] = [own];
  for (const candidate of [join(base, "..", "packages", "rho-libs")]) {
    let entries;
    try {
      entries = readdirSync(candidate, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const pkgRoot = unitsRoot(join(candidate, entry.name));
      if (pkgRoot !== null) roots.push(pkgRoot);
    }
  }
  return roots;
}

function discoverRhoFiles(root: string, suffix: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      // A directory that cannot be read simply holds nothing to run.
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_SEARCH_DIRS.has(entry.name)) walk(full);
      } else if (entry.isFile() && entry.name.endsWith(suffix)) {
        found.push(full);
      }
    }
  };
  walk(root);
  return found.sort();
}

/** Every `*.test.rho` under `root`, recursively — see `discoverRhoFiles`. */
function discoverTests(root: string): string[] {
  return discoverRhoFiles(root, ".test.rho");
}

/** Every `*.bench.rho` under `root`, recursively — the convention `rho bench` searches by. */
function discoverBenchFiles(root: string): string[] {
  return discoverRhoFiles(root, ".bench.rho");
}

// The test runner's result shapes live beside the machine reporters that
// serialize them (reporters.ts): the human reporter and `--reporter
// junit|json` read one set of outcomes, collected once.
export type { TestCoverageFile, TestOutcome, TestFailureLocation } from "./reporters.js";

/** The optional observers a host hangs on one test file's run. */
export interface TestRunHooks {
  /** The test's display name, as soon as the file's title has been read. */
  onStart?: (name: string) => void;
  /** Every chunk the test's own run writes to stdout, as it is written. */
  onStdout?: (text: string) => void;
}

/**
 * Read one run's coverage counters out of the instance's exported memory and
 * map every statement slot onto its source file and line: the slot's span is
 * a composite-source offset, so the module it lands in answers through
 * `moduleAtOffset` — the exact resolution the compile diagnostics use — the
 * line through `offsetToLineCol` over that module's own source, and the file
 * label through the diagnostic law (the root module reports under the test
 * file's own relative path, an imported module under its display path).
 * Lines carrying statement sites merge their slots' counts additively (two
 * sites on one line are one DA record); `total`/`covered` stay per STATEMENT,
 * the honest pair the summary prints. `[]` when the run left no readable
 * memory or the counter region does not fit it — a host that cannot read the
 * table reports no coverage, never a wrong number.
 */
function readTestCoverage(
  project: ProjectCompileResult,
  cov: NonNullable<EmitReport["coverage"]>,
  instance: WebAssembly.Instance | undefined,
  rootLabel: string,
): TestCoverageFile[] {
  if (instance === undefined) return [];
  const memory = instance.exports["memory"];
  if (!(memory instanceof WebAssembly.Memory)) return [];
  const span = cov.base + 4 * cov.stmts.length;
  if (span > memory.buffer.byteLength) return [];
  const view = new DataView(memory.buffer);
  const files = new Map<string, { total: number; covered: number; lines: Map<number, number> }>();
  for (let i = 0; i < cov.stmts.length; i++) {
    const site = cov.stmts[i]!;
    const mod = moduleAtOffset(project.modules, site.start);
    const local = site.start - mod.base;
    if (local < 0 || local >= mod.source.length) continue;
    const line = offsetToLineCol(mod.source, local).line;
    const label = mod.base === 0 ? rootLabel : displayPath(mod.path);
    let entry = files.get(label);
    if (entry === undefined) {
      entry = { total: 0, covered: 0, lines: new Map() };
      files.set(label, entry);
    }
    entry.total += 1;
    const count = view.getInt32(cov.base + 4 * i, true);
    if (count > 0) entry.covered += 1;
    entry.lines.set(line, (entry.lines.get(line) ?? 0) + count);
  }
  return [...files.entries()]
    .map(([file, entry]) => ({
      file,
      total: entry.total,
      covered: entry.covered,
      lines: [...entry.lines.entries()]
        .sort(([a], [b]) => a - b)
        .map(([line, count]) => ({ line, count })),
    }))
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/**
 * Compile and run one test file and judge it by its run's exit status: a
 * test passes when the file compiles, runs without trapping, `main()`
 * returns 0, and the run leaves no heap objects alive — the exit check
 * (leaks fail by default) reads the module's live counter after a clean
 * return and fails the file with the leak report under the verdict, unless
 * the build opted out (`[build] allow-leaks = true`; the external wasmtime
 * engine cannot read the counter at all, so its runs skip the check).
 * Anything else — a compile error, a trap, a nonzero return — is a failed
 * test. A test states its expectations in code, as checks (a
 * std/test `Suite`, whose `exitCode(s)` is `main`'s return, is the
 * conventional shape), never in comment headers: comments are prose, and
 * nothing here parses an expectation out of them. The leading `// title:`
 * comment only names the test. `build` carries the resolved build options
 * (flags, and the manifest's `[build]` when the run is rooted at a project),
 * `scopes` the project's dependency graph when there is one — a
 * project-rooted run resolves `name/…` imports against the manifest's
 * dependencies. The same engines `rho run` uses do the running; a compile
 * error, a trap or a nonzero exit is a failed test, never a crashed
 * `rho test`. `timeoutSec` (the `--timeout` value, 0 disabling) bounds the
 * external engine only — the in-process run is bounded by its host (the
 * worker thread the parallel runner gives each file, whose terminate is the
 * only interrupt a wasm loop cannot outwait); the wasmtime spawn kills
 * itself at the same deadline, so a `--wasmtime` test cannot hang past its
 * limit either. `hooks` stream the run's progress to that host. A build with
 * `coverage: true` (the `--coverage` flag) compiles the instrumented build
 * and, when the run leaves an instance to read, attaches the per-source-file
 * statement counts to the outcome — a failed test reports the coverage its
 * partial run reached, exactly what its counters hold.
 */
/**
 * The std/test skip lines in a suite's own stdout: the report spells every
 * skip as one `label: skipped (reason)` line — the pinned message law the
 * std tests hold character-for-character — and that shape is the contract
 * this scan reads. The suite's stdout is the one channel a wasm suite
 * carries its report out on, and any line of that shape IS a std/test skip
 * line, so a green run can name the pins it skipped under its verdict
 * instead of leaving the skips silent. Undefined when the run named none.
 */
function suiteSkips(stdout: string | undefined): string[] | undefined {
  if (stdout === undefined || stdout === "") return undefined;
  const lines = stdout.split("\n").filter((line) => line.includes(": skipped ("));
  return lines.length > 0 ? lines : undefined;
}

export async function runOneTest(
  file: string,
  wasmtime: boolean,
  build: EmitOptions,
  options?: {
    scopes?: ProjectScope[];
    /** The group's `[features]` selection, when its project declares one. */
    unitFeatures?: ProjectOptions["unitFeatures"];
    /**
     * The resolver the compile uses, when the caller pre-wraps it — the
     * group manifest's undeclared-dependency refusal (a std import names
     * the rho.toml entry and the install step that answer it). Absent: the
     * plain disk resolver.
     */
    resolve?: ProjectOptions["resolve"];
    timeoutSec?: number;
    hooks?: TestRunHooks;
    /** The recorded serial transcripts `--serial-transcripts` loaded. */
    serialTranscripts?: SerialTranscript[];
    /** The recorded webcodecs encoder transcripts `--webcodecs-transcripts` loaded. */
    webcodecsTranscripts?: EncoderTranscript[];
    /** The recorded WebGL transcripts `--webgl-transcripts` loaded. */
    webglTranscripts?: WebglTranscript[];
    /** The recorded WebGPU transcripts `--webgpu-transcripts` loaded. */
    webgpuTranscripts?: WebgpuTranscript[];
    /** The recorded MIDI transcripts `--midi-transcripts` loaded. */
    midiTranscripts?: MidiTranscript[];
  },
): Promise<TestOutcome> {
  // A test lane compiles: the pipeline loads on the first file, never at
  // the worker's bootstrap.
  await loadCompiler();
  const { scopes, timeoutSec, hooks, serialTranscripts, webcodecsTranscripts, webglTranscripts, webgpuTranscripts, midiTranscripts, resolve, unitFeatures } = options ?? {};
  const path = relative(process.cwd(), file);
  let source: string;
  try {
    source = readFileSync(file, "utf8");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { name: path, passed: false, reason: `failed to read: ${msg}` };
  }
  const name = parseTestTitle(source) ?? path;
  hooks?.onStart?.(name);
  const absFile = pathResolve(file).split(sep).join("/");
  const testScopes = scopes ?? singleFileScopes(absFile);
  if (process.env.RHO_DEBUG_LOAD !== undefined) console.error("[scopes]", JSON.stringify(testScopes));

  // The exit check (leaks fail by default) is on unless the build opted
  // out, and an on-check compiles the allocation log so its failing report
  // names the allocation site per object — the run owns its shape, the same
  // law `rho run` and `--leak-report` keep.
  const leakCheckActive = build.allowLeaks !== true;
  const runBuild = leakCheckActive ? { ...build, allocLog: true } : build;

  // The coverage build (`--coverage`): the counters are this run's own
  // instrumentation — the run owns its shape, the same law `rho run
  // --report` keeps — so the flag layers `coverage: true` over the resolved
  // options here, with the report sink the compile fills (the counter
  // region's base and the statement map). A build without the flag compiles
  // byte-identical to the plain shape.
  const covSink: { report?: EmitReport } = {};
  const covOn = build.coverage === true;
  const project = resolverGuard(() =>
    compileProject(source, {
      path: absFile,
      resolve: resolve ?? diskResolverFor(testScopes),
      ...(covOn
        ? {
            build: {
              ...runBuild,
              coverage: true,
              onReport: (r: EmitReport) => {
                covSink.report = r;
              },
            },
          }
        : { build: runBuild }),
      // The project's dependency graph when the run is project-rooted; a
      // single-file test compiles with no dependencies at all.
      scopes: testScopes,
      // The std/dependency unit names, for the forgotten-import diagnostic.
      dependencyUnits: dependencyUnitsFor(testScopes),
      ...(unitFeatures !== undefined ? { unitFeatures } : {}),
    }),
  );
  const result = project.result;
  if (!result.ok || !result.wasm) {
    // A file that does not compile is a failed test carrying the first
    // diagnostic, addressed the way `rho check` would address it — and the
    // rho source location the reporters attach to the failure.
    const first = result.diagnostics[0];
    if (first === undefined) {
      return { name, passed: false, reason: "failed to compile" };
    }
    const { module, local } = locateDiagnostic(first, project.modules);
    const label = module.base === 0 ? path : displayPath(module.path);
    const at = offsetToLineCol(module.source, local.start);
    return {
      name,
      passed: false,
      reason: "failed to compile",
      location: { file: label, line: at.line, column: at.col },
      diagnostic: formatDiagnostic(module.source, local, label),
    };
  }

  if (wasmtime) {
    // The in-process path notices a missing main() when it instantiates and
    // looks for the export; wasmtime cannot see that (a library module runs,
    // vacuously, to exit status 0), so the export list is checked here to
    // give both engines the same verdict.
    let hasMain: boolean;
    try {
      const mod = new WebAssembly.Module(result.wasm.slice());
      hasMain = WebAssembly.Module.exports(mod).some((exp) => exp.name === "main");
    } catch (err) {
      return {
        name,
        passed: false,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
    if (!hasMain) {
      return { name, passed: false, reason: "does not define a 'main' function" };
    }
    // The fs tier's root and the program environment ride the external
    // engine too: wasmtime preopens a temporary directory — the same root
    // law the in-process leg keeps, removed when the run ends — and the
    // suite's path is argv[0] with this process's environment behind it.
    const wasmtimeRoot = mkdtempSync(join(tmpdir(), "rho-test-"));
    const run = runWithWasmtime(
      result.wasm.slice(),
      true,
      timeoutSec !== undefined && timeoutSec > 0 ? timeoutSec * 1000 : undefined,
      wasmtimeRoot,
      {
        argv: [path],
        inheritEnv: true,
        envFields: declaredEnvFields(result.wasm),
      },
    );
    rmSync(wasmtimeRoot, { recursive: true, force: true });
    if (run.spawnError !== null) {
      return { name, passed: false, reason: `failed to run wasmtime: ${run.spawnError}` };
    }
    if (run.timedOut === true) {
      return {
        name,
        passed: false,
        reason: `timed out after ${String(timeoutSec)}s (the wasmtime run was killed)`,
        stdout: run.stdout,
      };
    }
    // The verdict is the exit status, under wasmtime as in-process: a run
    // that exits nonzero — a suite with a failed check, or any other
    // nonzero main() — is a failed test.
    if (run.status !== 0) {
      return { name, passed: false, reason: `wasmtime exited with ${run.status}`, stdout: run.stdout };
    }
    const skips = suiteSkips(run.stdout);
    return { name, passed: true, ...(skips !== undefined ? { skips } : {}) };
  }

  // A test does not read this process's stdin: every readLine() inside it
  // sees end-of-input, whatever the `rho test` invocation itself was fed.
  // The file tests run in a temporary directory — the fs tier's root —
  // removed when the run ends, whatever its verdict.
  const fileRoot = mkdtempSync(join(tmpdir(), "rho-test-"));
  let stdout = "";
  let run: MainRun;
  try {
    run = await runMainText(
      result.wasm.slice(),
      (text, fd) => {
        if (fd !== 2) {
          stdout += text;
          hooks?.onStdout?.(text);
        }
      },
      () => null,
      build.oom === "hook",
      serialTranscripts,
      webcodecsTranscripts,
      webglTranscripts,
      webgpuTranscripts,
      midiTranscripts,
      fileRoot,
      // The suite's own program environment: its path as argv[0] — the
      // program's own name, the convention every host keeps (the file, never
      // the display title a `// title:` line carries) — and this process's
      // environment behind it. A suite that reads neither imports
      // no rho_env group at all, so the snapshot costs nothing.
      { args: [path], vars: processEnvVars() },
    );
  } catch (err) {
    rmSync(fileRoot, { recursive: true, force: true });
    // A trapped run is a failed test carrying the trap's message.
    return { name, passed: false, reason: err instanceof Error ? err.message : String(err) };
  }
  rmSync(fileRoot, { recursive: true, force: true });
  // The coverage read, over the instance right after the run — the counters
  // live in the exported memory and survive a trap the way the leak report's
  // table does, so a failed test reports the coverage its partial run
  // reached. A run that left no instance (or a memory too small for the
  // table) reports none.
  const cov =
    covOn && covSink.report?.coverage !== undefined
      ? readTestCoverage(
          project,
          covSink.report.coverage,
          "instance" in run ? run.instance : undefined,
          path,
        )
      : undefined;
  const withCov = (outcome: TestOutcome): TestOutcome =>
    cov !== undefined && cov.length > 0 ? { ...outcome, coverage: cov } : outcome;
  // The exit check (leaks fail by default) judges a run that RETURNED: the
  // report rendered once over the returned instance and attached to the
  // verdict — a clean return that left objects alive is itself a failure.
  // A run that trapped or returned nonzero failed for its own reason; its
  // in-flight allocations are not leaks, so no report rides those verdicts.
  if (!run.ok) {
    // A checked runtime failure reports the record's message with the same
    // file:line:col resolution the compile diagnostics use — and the
    // reporters carry the same resolution as the failure's location.
    if (run.kind === "trap" && run.trap !== undefined) {
      const at = trapLocation(run.trap, project, path);
      return withCov({
        name,
        passed: false,
        reason: trapMessage(run.trap, project, path),
        ...(at !== undefined ? { location: at } : {}),
        stdout,
      });
    }
    if (run.kind === "result-err") {
      const at = trapLocation(run.trap, project, path);
      return withCov({
        name,
        passed: false,
        reason: trapMessage(run.trap, project, path, run.reason),
        ...(at !== undefined ? { location: at } : {}),
        stdout,
      });
    }
    return withCov({ name, passed: false, reason: run.reason, stdout });
  }
  const leakText = leakCheckActive ? renderLeakReport(run.instance, project, path) : undefined;
  // A green run names the pins it skipped (the skip law): the suite's own
  // stdout carried the report's `label: skipped (reason)` lines, and the
  // scan lifts them onto the verdict.
  const skips = suiteSkips(stdout);
  // A suite that ended itself through std/process.exit skips the leak
  // check (the program abandoned its frames on purpose) and is judged by
  // the status it handed the host: nonzero is a failed test, 0 passed.
  if (run.exitStatus !== undefined) {
    return withCov(
      run.exitStatus !== 0
        ? { name, passed: false, reason: `the suite exited with ${run.exitStatus} (std/process.exit)`, stdout }
        : { name, passed: true, ...(skips !== undefined ? { skips } : {}) },
    );
  }
  if (run.ret !== 0) {
    // Nonzero is the one verdict a test program itself can produce: a
    // failing check makes main() return the suite's nonzero exit code.
    return withCov({ name, passed: false, reason: `main() returned ${String(run.ret)}`, stdout });
  }
  if (leakText !== undefined) {
    // The exit check's own verdict: main returned 0 but the run left heap
    // objects alive. The reason names the count and — when the allocation
    // log resolved one — the report's first allocation site as
    // `at file:line:col`, the shape the editor's problem matcher turns into
    // a diagnostic on the allocating line; the full report rides the
    // outcome and prints under the failing verdict.
    const live = liveObjectCount(run.instance);
    const site = leakFirstSite(run.instance, project, path);
    return withCov({
      name,
      passed: false,
      reason: `${live} live object${live === 1 ? "" : "s"} at exit${site !== undefined ? ` at ${site}` : ""}`,
      stdout,
      leakReport: leakText,
    });
  }
  return withCov({ name, passed: true, ...(skips !== undefined ? { skips } : {}) });
}

/**
 * The worker entry `rho test` runs one file in: a sibling of this module,
 * loaded from the build output this file itself sits in. Its code (see
 * test-worker.ts) imports the test engine from here and answers one `run`
 * message per file with the file's outcome — the same `runOneTest` verdict
 * a serial run computed, on the worker's own thread.
 */
const TEST_WORKER_URL = new URL("./test-worker.js", import.meta.url);

/** A covered-percentage word: whole percents plain, otherwise one decimal. */
function coveragePercent(covered: number, total: number): string {
  if (total === 0) return "100%";
  const p = Math.round((covered / total) * 1000) / 10;
  return `${Number.isInteger(p) ? String(p) : p.toFixed(1)}%`;
}

/** The covered lines compressed into ascending ranges (`2-4, 7`). */
function coveredLineRanges(lines: { line: number; count: number }[]): string {
  const hits = lines.filter((l) => l.count > 0).map((l) => l.line);
  const parts: string[] = [];
  let start = 0;
  let prev = 0;
  for (const line of hits) {
    if (start !== 0 && line === prev + 1) {
      prev = line;
      continue;
    }
    if (start !== 0) parts.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = line;
    prev = line;
  }
  if (start !== 0) parts.push(start === prev ? `${start}` : `${start}-${prev}`);
  return parts.join(", ");
}

/**
 * Merge every outcome's per-source coverage into one map keyed by source
 * label: counts add (a statement two test files reach counts both runs'
 * executions), `covered` recomputes off the merged counts, and the per-file
 * totals agree because the same source lowers to the same statement sites
 * under every root. Insertion order follows the outcomes' discovery order,
 * so the LCOV records and the total come out in the run's own order.
 */
function mergeCoverage(outcomes: TestOutcome[]): Map<string, TestCoverageFile> {
  const merged = new Map<string, { total: number; counts: Map<number, number> }>();
  for (const outcome of outcomes) {
    for (const file of outcome.coverage ?? []) {
      let entry = merged.get(file.file);
      if (entry === undefined) {
        entry = { total: file.total, counts: new Map() };
        merged.set(file.file, entry);
      }
      for (const { line, count } of file.lines) {
        entry.counts.set(line, (entry.counts.get(line) ?? 0) + count);
      }
    }
  }
  return new Map(
    [...merged.entries()].map(([file, entry]) => {
      const lines = [...entry.counts.entries()]
        .sort(([a], [b]) => a - b)
        .map(([line, count]) => ({ line, count }));
      return [
        file,
        {
          file,
          total: entry.total,
          covered: lines.filter((l) => l.count > 0).length,
          lines,
        },
      ];
    }),
  );
}

/** One LCOV record per source file: SF, the DA records ascending, LF, LH. */
function renderLcov(merged: Map<string, TestCoverageFile>): string {
  const out: string[] = [];
  for (const file of merged.values()) {
    out.push(`SF:${file.file}`);
    for (const { line, count } of file.lines) {
      out.push(`DA:${line},${count}`);
    }
    out.push(`LF:${file.lines.length}`);
    out.push(`LH:${file.lines.filter((l) => l.count > 0).length}`);
    out.push("end_of_record");
  }
  return out.join("\n") + (out.length > 0 ? "\n" : "");
}

/** One test file queued for the parallel runner, with its run's inputs. */
interface TestTask {
  file: string;
  wasmtime: boolean;
  build: EmitOptions;
  /** The project's dependency graph, when the file's group has a manifest. */
  scopes?: ProjectScope[];
  /** The group's `[features]` selection, when its project declares one. */
  unitFeatures?: ProjectOptions["unitFeatures"];
  /** The file's `--timeout` budget in seconds; 0 disables the limit. */
  timeoutSec: number;
  /** The recorded serial transcripts `--serial-transcripts` loaded, shared by every task. */
  serialTranscripts?: SerialTranscript[];
  /** The recorded webcodecs encoder transcripts `--webcodecs-transcripts` loaded, shared by every task. */
  webcodecsTranscripts?: EncoderTranscript[];
  /** The recorded WebGL transcripts `--webgl-transcripts` loaded, shared by every task. */
  webglTranscripts?: WebglTranscript[];
  /** The recorded WebGPU transcripts `--webgpu-transcripts` loaded, shared by every task. */
  webgpuTranscripts?: WebgpuTranscript[];
  /** The recorded MIDI transcripts `--midi-transcripts` loaded, shared by every task. */
  midiTranscripts?: MidiTranscript[];
}

/** The per-file `--timeout` default, in seconds: one minute, then it fails. */
const DEFAULT_TEST_TIMEOUT_SEC = 60;

/**
 * Run one test file on a worker thread and wait for its verdict: the worker
 * is created here, sent the task, and resolved by the first of the outcome
 * message, an unexpected worker crash, or the file's `--timeout` deadline —
 * at which the worker is terminated, the one interrupt a wasm loop cannot
 * outwait (the thread is gone; the event loop here never stopped ticking).
 * Whatever the test printed before the kill arrives as streamed `stdout`
 * messages, so a timed-out file fails with its partial output under the
 * line, like any other failure. `dead` reports whether the worker is no
 * longer usable (terminated for the timeout, or crashed), so the calling
 * lane can replace it before the next file.
 */
async function runTestInWorker(worker: Worker, task: TestTask): Promise<{ outcome: TestOutcome; dead: boolean }> {
  return new Promise((resolve) => {
    // The partial stdout, streamed over while the run is still going — the
    // text a timed-out file printed before its kill.
    let streamed = "";
    let name: string | undefined;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const settle = (outcome: TestOutcome, dead: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ outcome, dead });
    };
    timer =
      task.timeoutSec > 0
        ? setTimeout(() => {
            // The deadline law: the worker dies at the timeout, the file
            // fails naming it, and the streamed output shows what got done.
            void worker.terminate();
            settle(
              {
                name: name ?? relative(process.cwd(), task.file),
                passed: false,
                reason: `timed out after ${String(task.timeoutSec)}s`,
                stdout: streamed,
              },
              true,
            );
          }, task.timeoutSec * 1000)
        : undefined;
    // One run's listeners only: a reused worker arrives here with the
    // previous file's handlers still attached.
    worker.removeAllListeners("message");
    worker.removeAllListeners("error");
    worker.removeAllListeners("exit");
    worker.on("message", (msg: { kind: string; name?: string; text?: string; outcome?: TestOutcome }) => {
      if (msg.kind === "name" && typeof msg.name === "string") {
        name = msg.name;
      } else if (msg.kind === "stdout" && typeof msg.text === "string") {
        streamed += msg.text;
      } else if (msg.kind === "outcome" && msg.outcome !== undefined) {
        settle(msg.outcome, false);
      }
    });
    worker.on("error", (err: Error) => {
      settle(
        {
          name: name ?? relative(process.cwd(), task.file),
          passed: false,
          reason: `test worker failed: ${err.message}`,
        },
        true,
      );
    });
    worker.on("exit", () => {
      // An exit without a verdict: the timeout's terminate above is the
      // expected sender (it settles first); anything else lost its verdict
      // and is a failed test naming that, never a hung runner.
      settle(
        {
          name: name ?? relative(process.cwd(), task.file),
          passed: false,
          reason: "test worker exited without a verdict",
        },
        true,
      );
    });
    worker.postMessage({
      kind: "run",
      task: {
        file: task.file,
        wasmtime: task.wasmtime,
        build: task.build,
        scopes: task.scopes,
        unitFeatures: task.unitFeatures,
        timeoutSec: task.timeoutSec,
        serialTranscripts: task.serialTranscripts,
        webcodecsTranscripts: task.webcodecsTranscripts,
        webglTranscripts: task.webglTranscripts,
        webgpuTranscripts: task.webgpuTranscripts,
        midiTranscripts: task.midiTranscripts,
      },
    });
  });
}

/**
 * One lane of the parallel runner: a worker thread kept alive across the
 * lane's files — the engine import is paid once per lane, not per file —
 * replaced whenever a file kills it (the `--timeout` terminate, a crash),
 * so the next file in the lane starts on a fresh worker.
 */
class TestLane {
  private worker: Worker | null = null;

  async run(task: TestTask): Promise<TestOutcome> {
    const worker = this.worker ?? new Worker(TEST_WORKER_URL);
    this.worker = worker;
    const started = Date.now();
    const { outcome, dead } = await runTestInWorker(worker, task);
    // The runner stamps what only it knows: the file the outcome answers
    // (its path from the working directory — the reporters' classname and
    // `file` field) and the run's wall-clock duration (queue wait included,
    // the lane runs one file at a time).
    outcome.durationMs = Date.now() - started;
    outcome.file = relative(process.cwd(), task.file);
    if (dead) {
      this.worker = null;
    }
    return outcome;
  }
}

/**
 * Run the queued test files on a pool of worker lanes and print every
 * verdict the moment all earlier files' verdicts have printed: the output is
 * the serial run's, line for line and in the discovery order (sorted paths),
 * only faster — the pool is as wide as the machine's cores, capped by the
 * number of files. The caller reads the tallies back out of `passed` and
 * `failed`.
 */
async function runTestPool(tasks: TestTask[], onOutcome: (outcome: TestOutcome) => void): Promise<void> {
  const outcomes = new Array<TestOutcome | undefined>(tasks.length);
  let nextToPrint = 0;
  const flush = (): void => {
    while (nextToPrint < tasks.length && outcomes[nextToPrint] !== undefined) {
      const outcome = outcomes[nextToPrint]!;
      outcomes[nextToPrint] = undefined;
      nextToPrint += 1;
      onOutcome(outcome);
    }
  };
  let nextTask = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(availableParallelism(), tasks.length)) }, async () => {
    const lane = new TestLane();
    for (;;) {
      const index = nextTask;
      nextTask += 1;
      if (index >= tasks.length) return;
      outcomes[index] = await lane.run(tasks[index]!);
      flush();
    }
  });
  await Promise.all(lanes);
  flush();
}

async function runCommand(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(renderCommandList());
    process.exit(0);
  }

  if (cmd === "help") {
    // `rho help` is the command list; `rho help <command>` one command's
    // manual — `help` itself included, so `rho help help` answers too.
    const topic = args[1] === "--help" || args[1] === "-h" ? "help" : args[1];
    if (topic === undefined) {
      console.log(renderCommandList());
      process.exit(0);
    }
    // One topic only — and a later --help/-h is still a help request, never
    // a stray argument. Anything else is refused, never silently ignored.
    const extra = args.slice(2).find((a) => a !== "--help" && a !== "-h");
    if (extra !== undefined) {
      console.error(
        `error: unexpected argument '${extra}' for 'rho help' — it takes one command name; 'rho help' with none prints the command list`,
      );
      process.exit(USAGE_EXIT);
    }
    const manual = commandManual(topic);
    if (manual === undefined) {
      const near = closestMatch(topic, commandNames());
      console.error(
        `error: unknown command '${topic}' — ${
          near !== undefined ? `did you mean '${near}'?` : `'rho help' knows: ${commandNames().join(", ")}`
        }`,
      );
      process.exit(USAGE_EXIT);
    }
    console.log(renderCommandManual(manual));
    process.exit(0);
  }

  if (cmd === "--version" || cmd === "-V" || cmd === "-v" || cmd === "version") {
    console.log(`rho ${VERSION}`);
    process.exit(0);
  }

  if (cmd === "--explain") {
    const code = args[1];
    if (code === undefined || code === "--help" || code === "-h") {
      if (code !== undefined) {
        console.log(HELP_EXPLAIN);
        process.exit(0);
      }
      console.error("error: 'rho --explain' needs a diagnostic code — try 'rho --explain E0205'");
      process.exit(USAGE_EXIT);
    }
    if (args.length > 2) {
      console.error(`error: unexpected argument '${args[2]}' for 'rho --explain' — it takes one code`);
      process.exit(USAGE_EXIT);
    }
    const normalized = code.toUpperCase();
    const entry = registryEntry(normalized);
    if (entry === undefined) {
      const near = closestMatch(
        normalized,
        DIAGNOSTIC_CODES.map((row) => row.code),
      );
      const allocated = DIAGNOSTIC_CODES.map((row) => row.code).join(", ");
      const reserved = DIAGNOSTIC_BLOCKS.filter((b) => b.reserved === true)
        .map((b) => `${b.prefix}xx`)
        .join(", ");
      console.error(
        `error: unknown diagnostic code '${code}'${
          near !== undefined ? ` — did you mean '${near}'?` : ""
        }`,
      );
      console.error(`allocated codes: ${allocated}${reserved !== "" ? `; reserved blocks: ${reserved}` : ""}`);
      process.exit(USAGE_EXIT);
    }
    console.log(`${entry.code} — ${entry.name}`);
    console.log(`${entry.phase} · family: ${entry.family}`);
    console.log("");
    console.log(entry.summary);
    console.log("");
    console.log("Cause:");
    console.log(`  ${entry.cause}`);
    console.log("");
    console.log("Fix:");
    console.log(`  ${entry.fix}`);
    console.log("");
    console.log("Example message:");
    console.log(`  ${entry.example}`);
    console.log("");
    if (entry.exampleNotes !== undefined && entry.exampleNotes.length > 0) {
      console.log("Example notes:");
      for (const note of entry.exampleNotes) {
        console.log(`  note: ${note}`);
      }
      console.log("");
    }
    if (entry.repro !== undefined) {
      console.log("Reproducer:");
      for (const line of entry.repro.source.split("\n")) {
        console.log(`  ${line}`);
      }
      console.log("");
    }
    console.log(`More: ${errorsAnchor(entry.code)}`);
    process.exit(0);
  }

  // `rho <command> --help` is that command's manual — intercepted before the
  // strict flag parser, which would otherwise refuse '--help' as unknown.
  // The flag is position-independent like every other flag, but a `--` ends
  // the flags: past it a `--help` token is a path, not a request.
  const manual = commandManual(cmd);
  if (manual !== undefined) {
    for (let i = 1; i < args.length; i++) {
      const a = args[i];
      if (a === "--") break;
      if (a === "--help" || a === "-h") {
        console.log(renderCommandManual(manual));
        process.exit(0);
      }
    }
  }

  if (cmd === "check") {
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

  if (cmd === "doc") {
    // The doc generator module (and the pipeline it pulls) loads only on
    // the doc arm itself.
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
    } = await import("./doc.js");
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
        units.push({ name: basename(listDir), source: moduleTreeSource(listDir) });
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
          });
        }
      } else {
        if (input !== "" && !isProjectInput(input) && isWasmPath(input)) refuseWasmInput(cmd, input);
        const docPath = input;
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
        const module = generateApiDoc("", {
          name: basename(input),
          path: input,
          files,
        });
        module.submodules = submodulesOf(input);
        if (module.diagnostics.length > 0) {
          for (const file of files) {
            const perFile = generateApiDoc(file.source, { name: basename(input) });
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
        // The tree page's gate is the same clean parse the module page and
        // the capability list apply: every unit the walk read must parse,
        // and a refusal names the file at its own position — never a half
        // page whose bullet falls back to the module's name for the summary
        // a real parse would have given.
        for (const mod of mods) {
          for (const file of mod.files) {
            const parsed = generateApiDoc(file.source, { name: mod.name });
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
      const module = generateApiDoc(source, { path: docPath, name });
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

  if (cmd === "build") {
    // This arm compiles (compileProject): the pipeline loads here, once, before any
    // of the arm's work. The artifact naming reads doc.js's stem helper; the
    // module rides the same load.
    await loadCompiler();
    const { stemOf } = await import("./doc.js");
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
    if (componentBuild) {
      // The component face's post-compile steps, in order: the import check
      // (this item's world is self-contained — the WASI import face is the
      // backlog's own item), the world generation (the omissions print as
      // notes, the build still lands), the offline embed, then the pair
      // write — the component at the output path, the world beside it.
      // The module's REAL import list (the wasm import section — the ABI
      // section's own record does not carry the wasi plumbing), the law the
      // embed enforces one step later anyway: this refusal names the import
      // and the item law instead of the tool's report.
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
            ` the WASI import face is the backlog's own item — drop the import from the module, or build it as a plain module`,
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

  if (cmd === "run") {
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
    // bad flag or a bad build never leaves a shim half-loaded.
    const envSnapshot: RhoEnvSnapshot = {
      args: [label, ...programArgs],
      vars: processEnvVars(),
    };
    const envGroup = rhoEnvGroupFor(wasm, envSnapshot);
    // The built-in process surface rides the same merge (std/process's
    // group — exit ends the run with the relayed status, the cancellation
    // poll answers "never cancelled" on a run, the interrupt registration
    // refuses by name); --extern replaces the namespace wholesale like
    // every built-in group's.
    const procGroup = rhoProcessGroupFor(wasm);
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

  if (cmd === "watch") {
    const { input, flags } = parseArgs(
      "watch",
      args.slice(1),
      ["--run"],
      "accepted flags: --run",
      [],
      false,
      true,
    );
    const runIt = flags.has("--run");
    // A compiled module has no source to watch — its bytes never change with
    // a save: refused with the cure, the way the source-only commands refuse
    // it.
    if (input !== "" && !isProjectInput(input) && isWasmPath(input)) {
      console.error(
        `error: '${displayPath(input)}' is a compiled module — 'rho watch' recompiles rho sources, and a module's bytes never change with a save; run it with 'rho run'`,
      );
      process.exit(USAGE_EXIT);
    }
    // The startup resolution: the same source-or-project law `rho run`
    // keeps, and the one place watch refuses — a target with no manifest
    // behind it (or a single file that cannot be read) exits 1 before
    // anything is watched. Everything after this point is a line, not an
    // exit: a failed compile is watch's daily bread.
    const manifest = projectInput(cmd, input);
    const real = (p: string): string => {
      try {
        return realpathSync(p);
      } catch {
        return resolve(p);
      }
    };
    let watchInput: string;
    const kind: "project" | "file" = manifest === undefined ? "file" : "project";
    if (manifest !== undefined) {
      // The directory the manifest is found from: the named directory, the
      // named rho.toml's directory, or the working directory. The filesystem-
      // real spelling is what fs.watch events come back in.
      const base =
        input === ""
          ? process.cwd()
          : basename(input) === "rho.toml"
            ? dirname(resolve(process.cwd(), input))
            : resolve(process.cwd(), input);
      watchInput = real(base);
    } else {
      readSource(input); // proves the file readable, with the clean errors
      watchInput = real(resolve(process.cwd(), input));
    }
    // The watch module (and the pipeline it pulls) loads only on the watch
    // arm itself.
    const { runWatch } = await import("./watch.js");
    process.exit(
      await runWatch({ input: watchInput, kind, cwd: process.cwd(), run: runIt }, fileURLToPath(import.meta.url)),
    );
  }

  if (cmd === "test") {
    const { inputs, flags, values, multiValues } = parseArgs(
      "test",
      args.slice(1),
      ["--wasmtime", "--list", "--filter", "--timeout", "--coverage", "--lcov", "--reporter", "-q", "--quiet", "--serial-transcripts", "--webcodecs-transcripts", "--webgl-transcripts", "--webgpu-transcripts", "--midi-transcripts", "--profile", "--debug", "--set", "--features", ...BUILD_FLAG_FLAGS, ...BUILD_VALUE_FLAGS],
      "accepted flags: --wasmtime, --list, --filter <S>, --timeout <seconds>, --coverage, --lcov <file>, --reporter <human|junit|json>, -q/--quiet, --serial-transcripts <dir>, --webcodecs-transcripts <dir>, --webgl-transcripts <dir>, --webgpu-transcripts <dir>, --midi-transcripts <dir>, --profile <name>, --debug, --set NAME=value, --features <a,b>, --initial-pages <N>, --max-pages <N>, --stack-budget <N>, --fixed-memory, --oom-hook",
      ["--filter", "--timeout", "--lcov", "--reporter", "--serial-transcripts", "--webcodecs-transcripts", "--webgl-transcripts", "--webgpu-transcripts", "--midi-transcripts", "--profile", "--set", "--features", ...BUILD_VALUE_FLAGS],
      true,
      false,
      ["--filter", "--set"],
    );
    const listOnly = flags.has("--list");
    const quiet = flags.has("-q") || flags.has("--quiet");
    const useWasmtime = flags.has("--wasmtime");
    // The machine reporters: `--reporter junit|json` writes the run's
    // results as ONE document on stdout — the same outcomes the human
    // verdict lines print, serialized, nothing else on the channel — and
    // the exit status still says whether the suite passed. An unknown
    // reporter name is a usage refusal naming the valid values.
    const reporter = values.get("--reporter") ?? "human";
    if (reporter !== "human" && reporter !== "junit" && reporter !== "json") {
      console.error(`error: unknown reporter '${reporter}' for 'rho test' (accepted: human, junit, json)`);
      process.exit(USAGE_EXIT);
    }
    const filters = multiValues.get("--filter") ?? [];
    if (filters.some((f) => f.length === 0)) {
      console.error("error: --filter needs a non-empty substring");
      process.exit(USAGE_EXIT);
    }
    const timeoutSec = timeoutFlagValue(values) ?? DEFAULT_TEST_TIMEOUT_SEC;
    // Coverage (`--coverage`): every file compiles as the coverage build and
    // its run's statement counts report under the verdict line. The counters
    // are read out of the in-process instance's memory, so the external
    // engine cannot serve them — the same law `rho run --report` keeps.
    const wantCoverage = flags.has("--coverage");
    if (wantCoverage && useWasmtime) {
      console.error(
        "error: --coverage reads the in-process engine's counter table after each run — --wasmtime runs the files externally and cannot provide it",
      );
      process.exit(USAGE_EXIT);
    }
    const lcovPath = values.get("--lcov");
    if (lcovPath !== undefined) {
      // The trace needs the counters, so it rides the coverage build: a bare
      // --lcov without --coverage would write a file nobody instrumented for.
      if (!wantCoverage) {
        console.error("error: --lcov writes the coverage counters' LCOV tracefile — pass --coverage beside it");
        process.exit(USAGE_EXIT);
      }
      if (lcovPath.length === 0) {
        console.error("error: --lcov needs a file path");
        process.exit(USAGE_EXIT);
      }
      // One document owns stdout: a `-` tracefile and a machine reporter
      // cannot both write the channel.
      if (lcovPath === "-" && reporter !== "human") {
        console.error(
          "error: --lcov - writes the LCOV tracefile on stdout — a --reporter document owns the same channel; name an --lcov <file> instead",
        );
        process.exit(USAGE_EXIT);
      }
    }
    // The recorded serial ports the rho_serial group replays — the same law
    // `rho run --serial-transcripts` keeps, loaded once for the whole run
    // and shared by every task (a bad fixture is a clean error before any
    // file compiles). Without the flag the group replays the empty recorded
    // farm: every open answers the no-such-device condition.
    if (useWasmtime && values.get("--serial-transcripts") !== undefined) {
      console.error(
        "error: --serial-transcripts applies to the in-process engine only — --wasmtime runs the files as plain WASI commands and cannot link host functions",
      );
      process.exit(USAGE_EXIT);
    }
    const serialFlag = values.get("--serial-transcripts");
    const serialTranscripts = serialFlag !== undefined ? loadSerialTranscripts(serialFlag) : undefined;
    // The recorded webcodecs encoders — the same law `rho run
    // --webcodecs-transcripts` keeps, loaded once for the whole run and
    // shared by every task (a bad fixture is a clean error before any
    // file compiles). Without the flag the group replays the empty
    // recorded farm; frames and pools are unaffected.
    if (useWasmtime && values.get("--webcodecs-transcripts") !== undefined) {
      console.error(
        "error: --webcodecs-transcripts applies to the in-process engine only — --wasmtime runs the files as plain WASI commands and cannot link host functions",
      );
      process.exit(USAGE_EXIT);
    }
    const webcodecsFlag = values.get("--webcodecs-transcripts");
    const webcodecsTranscripts = webcodecsFlag !== undefined ? loadWebcodecsTranscripts(webcodecsFlag) : undefined;
    // The recorded WebGL contexts the rho_webgl group replays — the same
    // law `rho run --webgl-transcripts` keeps, loaded once for the whole
    // run and shared by every task (a bad fixture is a clean error before
    // any file compiles). Without the flag the group replays the empty
    // recorded farm: every create answers the no-such-context condition.
    if (useWasmtime && values.get("--webgl-transcripts") !== undefined) {
      console.error(
        "error: --webgl-transcripts applies to the in-process engine only — --wasmtime runs the files as plain WASI commands and cannot link host functions",
      );
      process.exit(USAGE_EXIT);
    }
    const webglFlag = values.get("--webgl-transcripts");
    const webglTranscripts = webglFlag !== undefined ? loadWebglTranscripts(webglFlag) : undefined;
    // The recorded WebGPU devices the rho_webgpu group replays — the same
    // law, one namespace over: a directory of JSON transcripts, loaded up
    // front and shared by every task; without the flag the group replays
    // the empty recorded farm, and a webgpu module still runs.
    if (useWasmtime && values.get("--webgpu-transcripts") !== undefined) {
      console.error(
        "error: --webgpu-transcripts applies to the in-process engine only — --wasmtime runs the files as plain WASI commands and cannot link host functions",
      );
      process.exit(USAGE_EXIT);
    }
    const webgpuFlag = values.get("--webgpu-transcripts");
    const webgpuTranscripts = webgpuFlag !== undefined ? loadWebgpuTranscripts(webgpuFlag) : undefined;
    // The recorded MIDI devices the rho_midi group replays — the same
    // law, one namespace over: a directory of JSON transcripts, loaded up
    // front and shared by every task; without the flag the group replays
    // the empty recorded farm, and a midi module still runs.
    if (useWasmtime && values.get("--midi-transcripts") !== undefined) {
      console.error(
        "error: --midi-transcripts applies to the in-process engine only — --wasmtime runs the files as plain WASI commands and cannot link host functions",
      );
      process.exit(USAGE_EXIT);
    }
    const midiFlag = values.get("--midi-transcripts");
    const midiTranscripts = midiFlag !== undefined ? loadMidiTranscripts(midiFlag) : undefined;
    const overrides = buildFlagOverrides(flags, values, multiValues);
    const featureOverride = featuresFlagValue(values);

    // 'rho test' stays a source command: a compiled module named as a path is
    // refused here, by its extension alone and before any file is read — the
    // module's bytes must never reach the parser and come back out as a
    // diagnostic full of binary noise. The gate is the same one 'rho run'
    // speaks, and the cure is the command built for modules.
    for (const input of inputs) {
      if (isWasmPath(input)) {
        console.error(
          `error: '${displayPath(input)}' is a compiled module — compiled modules are not test sources: 'rho test' compiles *.test.rho files every run; run a module with 'rho run'`,
        );
        process.exit(USAGE_EXIT);
      }
    }

    // What to search: with no paths, the enclosing project (the manifest is
    // found by walking up from the working directory) when there is one, the
    // working directory otherwise; each path given is one file to run as it
    // stands, or a directory searched with the same rules. Each root forms a
    // group governed by the project its directory sits in — the manifest's
    // `[build]` options (the dev-mode profile layered over them — test is a
    // dev-defaulting command — or the selected profile's,
    // `--profile`) and the `[dependencies]` graph shape those tests'
    // compiles — so a project can be tested by naming its directory from
    // anywhere. A file named directly honors the manifest found walking up
    // from IT (the same file-mode law `rho run` keeps), or runs standalone
    // when there is none.
    let defaultRoot = process.cwd();
    if (inputs.length === 0) {
      const found = findManifest(process.cwd());
      if (found !== null) {
        defaultRoot = withManifestErrors(() => loadManifest(found)).dir;
      }
    }
    const groups: { buildOpts: EmitOptions; manifest: Manifest | undefined; files: Set<string>; unitFeatures?: { declared: string[]; enabled: string[] } }[] = [];
    for (const root of inputs.length > 0 ? inputs : [defaultRoot]) {
      let stats;
      try {
        stats = statSync(root);
      } catch {
        console.error(`error: '${root}' does not exist`);
        process.exit(USAGE_EXIT);
      }
      // Roots are taken through realpath, so a path spelled through a symlink
      // (/tmp for /private/tmp on macOS, say) displays and dedupes as the
      // path relative to the working directory, which the kernel already
      // reports spelled out.
      let base: string;
      try {
        base = realpathSync(root);
      } catch {
        base = resolve(root);
      }
      // The group's project: the manifest found at or above a directory
      // root — the default root's enclosing project, or the project a named
      // directory sits in — or, for a file root, the manifest found above
      // the file. The group's build configuration resolves (and refuses)
      // before the search, the same precedence the single-project shape
      // kept: a bad --profile or a hook module under --wasmtime is the
      // error whether or not the search finds any files.
      let manifest: Manifest | undefined;
      let fileModeNote: string | undefined;
      if (stats.isDirectory()) {
        const found = findManifest(base);
        if (found !== null) manifest = withManifestErrors(() => loadManifest(found));
      } else {
        const found = findManifest(dirname(base));
        if (found !== null) {
          manifest = withManifestErrors(() => loadManifest(found));
          fileModeNote = base;
        }
      }
      if (manifest === undefined && featureOverride !== undefined) {
        console.error("error: --features needs a rho.toml above the test path — a [features] table declares the names, and no manifest sits above this one");
        process.exit(USAGE_EXIT);
      }
      const resolvedTestBuild = resolveBuildOptions(
        activeBuildBase(manifest, values, flags, fileModeNote !== undefined ? { name: "test", fileMode: fileModeNote } : { name: "test" }),
        overrides,
        manifest?.host.target,
      );
      // The `[features]` selection rides the group the way the `[host]`
      // table does: the files under one root compile under one project's
      // feature set.
      const groupUnitFeatures = manifest !== undefined ? enabledUnitFeatures(manifest, featureOverride) : undefined;
      // The `[host]` table rides the group's compile options: the wasi
      // setting gates each test file's WASI needs at their sites, the same
      // shape a build or run of the project gets.
      const buildOpts =
        manifest?.host.wasi !== undefined ? { ...resolvedTestBuild, host: manifest.host } : resolvedTestBuild;
      if (useWasmtime && buildOpts.oom === "hook") refuseWasmtimeOomHook();
      const files = new Set<string>();
      if (stats.isDirectory()) {
        for (const file of discoverTests(base)) files.add(resolve(file));
      } else {
        files.add(resolve(base));
      }
      groups.push({ buildOpts, manifest, files, ...(groupUnitFeatures !== undefined ? { unitFeatures: groupUnitFeatures } : {}) });
    }
    const ordered: string[] = [];
    const claimed = new Set<string>();
    for (const group of groups) {
      for (const file of [...group.files].sort()) {
        if (!claimed.has(file)) {
          claimed.add(file);
          ordered.push(file);
        }
      }
    }
    if (ordered.length === 0) {
      console.error(
        inputs.length > 0
          ? `error: no '*.test.rho' test files found under ${inputs.join(", ")}`
          : defaultRoot !== process.cwd()
            ? `error: no '*.test.rho' test files found under the project at ${displayPath(defaultRoot)}`
            : "error: no '*.test.rho' test files found under the current directory",
      );
      process.exit(USAGE_EXIT);
    }

    // Name-based selection: `--filter S` keeps the tests whose path relative
    // to the working directory, or whose display title (the leading
    // `// title:` comment), contains S case-insensitively; repeated filters
    // are OR-ed. Matching nothing is an error naming every filter and how
    // much was searched — a typo'd filter must never dress an empty run up
    // as a green one.
    let selected = ordered;
    if (filters.length > 0) {
      const needles = filters.map((f) => f.toLowerCase());
      selected = ordered.filter((file) => {
        const rel = relative(process.cwd(), file);
        let title = "";
        try {
          title = parseTestTitle(readFileSync(file, "utf8")) ?? "";
        } catch {
          // Unreadable here; runOneTest reports the read failure properly.
        }
        return needles.some(
          (needle) => rel.toLowerCase().includes(needle) || title.toLowerCase().includes(needle),
        );
      });
      if (selected.length === 0) {
        const listed = filters.map((f) => `--filter '${f}'`).join(", ");
        const searched = `${ordered.length} test file${ordered.length === 1 ? "" : "s"} searched`;
        console.error(`error: no test name or path matches ${listed} (${searched})`);
        process.exit(USAGE_EXIT);
      }
    }
    const filteredOut = ordered.length - selected.length;

    if (listOnly) {
      for (const file of selected) {
        console.log(relative(process.cwd(), file));
      }
      process.exit(0);
    }

    // The run queue, in the discovery order the serial loop kept: per group
    // (a file two groups claim runs under both, as before), each group's
    // selected files in their sorted order, carrying that group's resolved
    // build options and dependency graph.
    const tasks: TestTask[] = [];
    for (const group of groups) {
      // This group's selected files; a group none of whose tests survived
      // the filter contributes nothing. Its build options are already
      // resolved; the dependency graph rides the group's project.
      const files = selected.filter((file) => group.files.has(file));
      if (files.length === 0) continue;
      const scopes = group.manifest !== undefined ? compilerScopes(group.manifest, true) : undefined;
      for (const file of files) {
        tasks.push({
          file,
          wasmtime: useWasmtime,
          // --coverage turns every file's compile into the coverage build —
          // the flag layers over the group's manifest shape the way a build
          // flag would.
          build: wantCoverage ? { ...group.buildOpts, coverage: true } : group.buildOpts,
          ...(scopes !== undefined ? { scopes } : {}),
          // The resolver carries the undeclared-std cure: with no manifest
          // above a test file (or a manifest declaring no std route), an
          // std import names the declaration and install steps.
          ...(scopes === undefined || !stdRouteDeclared(scopes) ? { resolve: diskResolverFor(scopes) } : {}),
          ...(group.unitFeatures !== undefined ? { unitFeatures: group.unitFeatures } : {}),
          timeoutSec,
          ...(serialTranscripts !== undefined ? { serialTranscripts } : {}),
          ...(webcodecsTranscripts !== undefined ? { webcodecsTranscripts } : {}),
          ...(webglTranscripts !== undefined ? { webglTranscripts } : {}),
          ...(webgpuTranscripts !== undefined ? { webgpuTranscripts } : {}),
          ...(midiTranscripts !== undefined ? { midiTranscripts } : {}),
        });
      }
    }

    let passed = 0;
    let failed = 0;
    // Every outcome, in the order its verdict printed — the coverage merge,
    // the LCOV trace and the machine reporters read the same run order the
    // output shows.
    const outcomes: TestOutcome[] = [];
    // The machine channel starts with the run: the reporters' `durationMs`
    // is the whole queue's wall clock.
    const testRunStart = Date.now();
    // The pool: files run on worker lanes — one thread per lane, as many
    // lanes as the machine has cores — while the verdicts still print in the
    // queue's order, the serial run's output, streamed. A file that runs
    // past its `--timeout` dies with its worker and fails naming it (the
    // deadline is the lane's timer; the test's own thread is gone). Under a
    // machine reporter the verdict lines and the failure detail stay off the
    // channels — the document carries them; the exit status carries the
    // verdict.
    await runTestPool(tasks, (outcome) => {
      outcomes.push(outcome);
      logStep(`${outcome.passed ? "passed" : "failed"} ${outcome.file ?? outcome.name} in ${outcome.durationMs ?? 0} ms`);
      if (outcome.passed) {
        passed += 1;
        // Quiet keeps the verdict to the summary: a passing test says nothing.
        if (reporter === "human" && !quiet) {
          console.log(`✔ ${outcome.name}`);
          // A green run's named skips print indented under the verdict
          // they did not run under — the same honesty a failure's report
          // keeps under the failing line. A skip is a named line, never a
          // silent one.
          for (const line of outcome.skips ?? []) {
            console.log(`  ${line}`);
          }
        }
      } else {
        failed += 1;
        if (reporter === "human") console.log(`✘ ${outcome.name} — ${outcome.reason}`);
      }
      // The file's coverage summary prints after its result line — a passing
      // file's under the verdict, a failing file's under the failure (its
      // counters are the partial run's, the same honesty the leak report
      // keeps for a trapped run). Quiet drops a passing file's line with its
      // verdict; failing files always speak. A machine reporter leaves the
      // channel to the document; the JSON one carries the coverage rows.
      if (reporter === "human" && outcome.coverage !== undefined && (outcome.passed ? !quiet : true)) {
        for (const file of outcome.coverage) {
          console.log(
            `  coverage ${file.file}: ${file.covered}/${file.total} statements (${coveragePercent(file.covered, file.total)}) — lines ${coveredLineRanges(file.lines)}`,
          );
        }
      }
      if (!outcome.passed && reporter === "human") {
        // A failed run's own stdout — the suite's failure report, the lines
        // that say which check broke and what arrived instead — prints
        // indented under the result line, and a compile failure carries its
        // first diagnostic the way `rho check` prints it; both on stderr, so
        // the result lines stay one per test. A leak report — the exit
        // check's evidence, the type and the allocation site per object —
        // prints the same way, under the verdict it failed.
        if (outcome.stdout !== undefined && outcome.stdout !== "") {
          const lines = outcome.stdout.split("\n");
          if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
          for (const line of lines) {
            console.error(`  ${line}`);
          }
        }
        if (outcome.leakReport !== undefined) {
          for (const line of outcome.leakReport.split("\n")) {
            console.error(`  ${line}`);
          }
        }
        if (outcome.diagnostic !== undefined) {
          console.error(outcome.diagnostic);
        }
      }
    });
    const testRunMs = Date.now() - testRunStart;
    if (reporter === "junit") {
      writeStdout(renderTestJunit(outcomes, { passed, failed, filteredOut, durationMs: testRunMs }));
    } else if (reporter === "json") {
      writeStdout(renderTestJson(outcomes, { passed, failed, filteredOut, durationMs: testRunMs }));
    } else {
      let summary = `${passed} passed, ${failed} failed`;
      if (filters.length > 0) summary += `, ${filteredOut} filtered out`;
      console.log(summary);
      // The coverage total, after the suite's summary: the sources merged
      // across every file's run (counts additive, exactly what geninfo-style
      // merging does), then the LCOV tracefile when --lcov named one.
      if (wantCoverage) {
        const merged = mergeCoverage(outcomes);
        const total = [...merged.values()].reduce((sum, f) => sum + f.total, 0);
        const covered = [...merged.values()].reduce((sum, f) => sum + f.covered, 0);
        console.log(
          `coverage total: ${covered}/${total} statements (${coveragePercent(covered, total)}) across ${merged.size} source file${merged.size === 1 ? "" : "s"}`,
        );
      }
    }
    if (wantCoverage && lcovPath !== undefined) {
      const merged = mergeCoverage(outcomes);
      const text = renderLcov(merged);
      try {
        if (lcovPath === "-") {
          process.stdout.write(text);
        } else {
          writeFileSync(lcovPath, text);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`error: failed to write '${displayPath(lcovPath)}': ${msg}`);
        process.exit(1);
      }
    }
    process.exit(failed > 0 ? 1 : 0);
  }

  if (cmd === "bench") {
    // This arm compiles (compileProject): the pipeline loads here, once, before any
    // of the arm's work.
    await loadCompiler();
    const { inputs, flags, values } = parseArgs(
      "bench",
      args.slice(1),
      [
        "--list",
        "--baseline",
        "--json",
        "--force",
        "--allow-loaded",
        "--profile",
        "--debug",
        "--features",
        ...BUILD_FLAG_FLAGS,
        ...BUILD_VALUE_FLAGS,
      ],
      "accepted flags: --list, --baseline <record.json>, --json <file>, --force, --allow-loaded, --profile <name>, --debug, --features <a,b>, --initial-pages <N>, --max-pages <N>, --stack-budget <N>, --fixed-memory, --oom-hook",
      ["--baseline", "--json", "--profile", "--features", ...BUILD_VALUE_FLAGS],
      true,
      false,
    );
    const listOnly = flags.has("--list");
    const forced = flags.has("--force");
    const allowLoaded = flags.has("--allow-loaded");
    const baselinePath = values.get("--baseline");
    const jsonPath = values.get("--json");
    if (allowLoaded && baselinePath === undefined) {
      console.error("error: --allow-loaded only means something beside --baseline <record.json>");
      process.exit(USAGE_EXIT);
    }
    const overrides = buildFlagOverrides(flags, values);
    const featureOverride = featuresFlagValue(values);

    // 'rho bench' stays a source command, the gate `rho test` keeps: a
    // compiled module named as a path is refused as a usage refusal, by
    // its extension alone.
    for (const input of inputs) {
      if (isWasmPath(input)) {
        console.error(
          `error: '${displayPath(input)}' is a compiled module — compiled modules are not bench sources: 'rho bench' compiles *.bench.rho files every run; run a module with 'rho run'`,
        );
        process.exit(USAGE_EXIT);
      }
    }

    // What to search: the same walk `rho test` keeps — with no paths the
    // enclosing project when there is one, the working directory otherwise;
    // each path given is one file to measure as it stands, or a directory
    // searched with the same rules. Each root forms a group governed by the
    // project its directory sits in: the manifest's `[build]` options (the
    // release-mode profile layered over them — bench is a
    // release-defaulting command — or the selected profile's,
    // `--profile`) and the `[dependencies]` graph shape the compiles.
    let defaultRoot = process.cwd();
    if (inputs.length === 0) {
      const found = findManifest(process.cwd());
      if (found !== null) {
        defaultRoot = withManifestErrors(() => loadManifest(found)).dir;
      }
    }
    const groups: { buildOpts: EmitOptions; manifest: Manifest | undefined; files: Set<string>; unitFeatures?: { declared: string[]; enabled: string[] } }[] = [];
    for (const root of inputs.length > 0 ? inputs : [defaultRoot]) {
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
      let manifest: Manifest | undefined;
      let fileModeNote: string | undefined;
      if (stats.isDirectory()) {
        const found = findManifest(base);
        if (found !== null) manifest = withManifestErrors(() => loadManifest(found));
      } else {
        const found = findManifest(dirname(base));
        if (found !== null) {
          manifest = withManifestErrors(() => loadManifest(found));
          fileModeNote = base;
        }
      }
      if (manifest === undefined && featureOverride !== undefined) {
        console.error("error: --features needs a rho.toml above the bench path — a [features] table declares the names, and no manifest sits above this one");
        process.exit(USAGE_EXIT);
      }
      const benchUnitFeatures = manifest !== undefined ? enabledUnitFeatures(manifest, featureOverride) : undefined;
      const resolvedBenchBuild = resolveBuildOptions(
        activeBuildBase(
          manifest,
          values,
          flags,
          fileModeNote !== undefined ? { name: "bench", fileMode: fileModeNote } : { name: "bench" },
        ),
        overrides,
        manifest?.host.target,
      );
      // The `[host]` table rides the group's compile options, the same
      // shape a build or run of the project gets.
      const buildOpts =
        manifest?.host.wasi !== undefined ? { ...resolvedBenchBuild, host: manifest.host } : resolvedBenchBuild;
      const files = new Set<string>();
      if (stats.isDirectory()) {
        for (const file of discoverBenchFiles(base)) files.add(resolve(file));
      } else {
        files.add(resolve(base));
      }
      groups.push({ buildOpts, manifest, files, ...(benchUnitFeatures !== undefined ? { unitFeatures: benchUnitFeatures } : {}) });
    }
    const ordered: string[] = [];
    const claimed = new Set<string>();
    for (const group of groups) {
      for (const file of [...group.files].sort()) {
        if (!claimed.has(file)) {
          claimed.add(file);
          ordered.push(file);
        }
      }
    }
    if (ordered.length === 0) {
      console.error(
        inputs.length > 0
          ? `error: no '*.bench.rho' bench files found under ${inputs.join(", ")}`
          : defaultRoot !== process.cwd()
            ? `error: no '*.bench.rho' bench files found under the project at ${displayPath(defaultRoot)}`
            : "error: no '*.bench.rho' bench files found under the current directory",
      );
      process.exit(USAGE_EXIT);
    }

    if (listOnly) {
      for (const file of ordered) {
        console.log(relative(process.cwd(), file));
      }
      process.exit(0);
    }

    // THE QUIET GATE, before anything compiles (the wall-pins law: the
    // calibration runs before the first compile, so a regression's
    // allocation pressure cannot reach the kernel's timing). The runner
    // refuses to report numbers on a loaded or slowed machine: the
    // calibration kernel inside its guard band AND the 1-minute load
    // average under the recipe's bar. --force overrides with a loud
    // warning; every number the run goes on to report names the gate below
    // it. Exit 2 is the gate's own refusal — distinct from the command's
    // other refusals, exactly the lab's convention.
    let gate: BenchGate;
    try {
      const mock = readMockGate(process.env, forced);
      gate = mock ?? { calibration: calibrationReading(), loadavg1m: loadavg()[0]!, forced, mocked: false };
    } catch (err) {
      if (err instanceof BenchRefusal) {
        console.error(`error: ${err.message}`);
        process.exit(1);
      }
      throw err;
    }
    console.log(renderGateLine(gate));
    const gateDecision = benchGateDecision(gate);
    if (!gateDecision.proceed && !forced) {
      console.error(gateDecision.message!);
      process.exit(2);
    }

    // The run queue, in discovery order, one file at a time — measurement
    // is serial by construction: parallel files would contend and lie.
    const tasks: { file: string; buildOpts: EmitOptions; scopes: ProjectScope[]; resolver?: NonNullable<ProjectOptions["resolve"]>; unitFeatures?: ProjectOptions["unitFeatures"] }[] = [];
    for (const group of groups) {
      const files = ordered.filter((file) => group.files.has(file));
      for (const file of files) {
        const benchScopes = group.manifest !== undefined ? compilerScopes(group.manifest, true) : singleFileScopes(file);
        tasks.push({
          file,
          buildOpts: group.buildOpts,
          scopes: benchScopes,
          ...(stdRouteDeclared(benchScopes) ? {} : { resolver: diskResolverFor(benchScopes) }),
          ...(group.unitFeatures !== undefined ? { unitFeatures: group.unitFeatures } : {}),
        });
      }
    }

    console.log(
      `rho bench — ${ordered.length} bench file${ordered.length === 1 ? "" : "s"} (${BENCH_WARMUP_RUNS} warm-up + ${BENCH_ROUNDS} timed rounds per file, one file at a time)`,
    );

    function fail(message: string): never {
      console.error(message);
      process.exit(1);
    }
    function failWithStdout(message: string, out: string): never {
      const lines = out.split("\n");
      if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
      for (const line of lines) {
        console.error(`  ${line}`);
      }
      fail(message);
    }

    const kernelOwners = new Map<string, string>();
    const collected: BenchKernelStats[] = [];
    const collectedFiles: string[] = [];
    const startupRows: Array<{ file: string; engine: string; instantiate_ms: number; first_call_ms: number }> = [];
    let stoppedBefore: string | undefined;

    for (const task of tasks) {
      // The gate's mid-run half: a machine that warms up under the run
      // stops taking numbers instead of taking loaded ones (the lab's own
      // law). --force accepts loaded numbers and skips the re-checks.
      if (!forced && !gate.mocked) {
        const loadNow = loadavg()[0]!;
        if (loadNow >= QUIET_LOADAVG_1M) {
          console.error(
            `stopping before ${displayPath(task.file)}: load rose to ${loadNow.toFixed(2)} mid-run (bar < ${QUIET_LOADAVG_1M.toFixed(2)}) — the files not yet measured are not measured, and no record is written; the numbers already reported keep their gate lines`,
          );
          stoppedBefore = displayPath(task.file);
          break;
        }
      }
      const label = displayPath(task.file);
      let source: string;
      try {
        source = readFileSync(task.file, "utf8");
      } catch (err) {
        fail(`error: failed to read '${label}': ${err instanceof Error ? err.message : String(err)}`);
      }
      const project = resolverGuard(() =>
        compileProject(source, {
          path: task.file,
          resolve: task.resolver ?? diskResolver(),
          build: task.buildOpts,
          scopes: task.scopes,
          dependencyUnits: dependencyUnitsFor(task.scopes),
          ...(task.unitFeatures !== undefined ? { unitFeatures: task.unitFeatures } : {}),
        }),
      );
      const result = project.result;
      if (!result.ok || !result.wasm) {
        printProjectDiagnostics(result.diagnostics, project.modules, label);
        fail(`error: '${label}' does not compile — nothing measured beyond this point, and no record is written`);
      }
      const wasm = result.wasm;
      const oomHook = task.buildOpts.oom === "hook";

      // One run of the bench file: instantiate fresh (a clean heap per
      // round), call main once, capture its stdout, require its return to
      // be 0 and its heap to come back clean — a leaking kernel slows as
      // it runs, so its numbers are refused, not reported.
      const runOnce = async (runLabel: string): Promise<{ out: string; timings: RunTimings }> => {
        let out = "";
        const timings: RunTimings = {};
        let run: MainRun;
        try {
          run = await runMainText(
            wasm.slice(),
            (text, fd) => {
              if (fd !== 2) out += text;
            },
            () => null,
            oomHook,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            timings,
          );
        } catch (err) {
          failWithStdout(`error: '${label}' (${runLabel}) trapped: ${err instanceof Error ? err.message : String(err)}`, out);
        }
        if (!run.ok) {
          if (run.kind === "no-main") {
            fail(`error: '${label}' does not define a 'main' function — a bench file is a program, and its main speaks the protocol`);
          }
          if ((run.kind === "trap" || run.kind === "result-err") && run.trap !== undefined) {
            failWithStdout(
              `error: '${label}' (${runLabel}) failed: ${trapMessage(run.trap, project, label, run.kind === "result-err" ? run.reason : undefined)}`,
              out,
            );
          }
          failWithStdout(`error: '${label}' (${runLabel}) failed: ${run.reason}`, out);
        }
        if (run.exitStatus !== undefined) {
          failWithStdout(
            `error: '${label}' (${runLabel}) exited with ${run.exitStatus} (std/process.exit) — a bench file's main returns 0; an exit refuses the measurement`,
            out,
          );
        }
        if (run.ret !== 0) {
          failWithStdout(
            `error: '${label}' (${runLabel}) returned ${String(run.ret)} — a bench file's main returns 0; a nonzero return refuses the measurement`,
            out,
          );
        }
        const liveFn = run.instance.exports["__rho_live_objects"];
        const live = typeof liveFn === "function" ? Number(liveFn()) : 0;
        if (live !== 0) {
          fail(
            `error: '${label}' (${runLabel}) left ${live} heap object(s) live after main() returned — a bench run must end on a clean heap (a leaking kernel slows as it runs, so its numbers would be a drift, not a measurement)`,
          );
        }
        return { out, timings };
      };

      const parseRun = (out: string, runLabel: string): BenchSample[] => {
        const lines = out.split("\n");
        if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
        const samples: BenchSample[] = [];
        const seen = new Set<string>();
        for (let i = 0; i < lines.length; i++) {
          const parsed = parseBenchLine(lines[i]!);
          if (parsed === "malformed") {
            fail(malformedLineMessage(`${label} (${runLabel})`, i + 1, lines[i]!));
          }
          if (parsed === "other") continue;
          if (seen.has(parsed.name)) {
            fail(duplicateKernelMessage(`${label} (${runLabel})`, parsed.name));
          }
          seen.add(parsed.name);
          samples.push(parsed);
        }
        return samples;
      };

      // The warm-up speaks the protocol first: it fixes the kernel set, the
      // order and the counts every timed round must repeat. Its readings
      // are discarded — the first run pays the engine's warm-up, which says
      // nothing about rho.
      const warmRun = await runOnce("warm-up");
      const warmOut = warmRun.out;
      const warmSamples = parseRun(warmOut, "warm-up");
      // The start-up columns ride the warm-up run: its instantiation is the
      // file's one instantiation-from-nothing and its main() call the
      // process's first — the time-to-first-result the record keeps, named
      // per engine (the built-in engine; --wasmtime is not a bench
      // engine). Each timed round re-instantiates fresh and reports its own
      // timings into its own sink; only the warm-up's are kept.
      startupRows.push({
        file: label,
        engine: "builtin",
        instantiate_ms: warmRun.timings.instantiateMs ?? Number.NaN,
        first_call_ms: warmRun.timings.firstCallMs ?? Number.NaN,
      });
      if (warmSamples.length === 0) {
        fail(
          `error: '${label}' speaks no bench lines — a bench file's main runs std/bench's bench() per kernel and prints one summarize line per kernel ('name: batches=N iters=M min=Xms median=Yms')`,
        );
      }
      for (const sample of warmSamples) {
        const owner = kernelOwners.get(sample.name);
        if (owner !== undefined && owner !== label) {
          fail(
            `error: kernel '${sample.name}' is stated by both '${owner}' and '${label}' — a kernel name identifies one measurement across the whole bench set`,
          );
        }
        kernelOwners.set(sample.name, label);
      }

      const perKernel = new Map<string, BenchSample[]>();
      for (const sample of warmSamples) perKernel.set(sample.name, []);

      for (let round = 1; round <= BENCH_ROUNDS; round++) {
        const roundRun = await runOnce(`round ${round}`);
        const samples = parseRun(roundRun.out, `round ${round}`);
        if (samples.length !== warmSamples.length) {
          fail(
            roundShapeMessage(label, round, `${samples.length} result line${samples.length === 1 ? "" : "s"} vs the warm-up's ${warmSamples.length}`),
          );
        }
        for (let i = 0; i < samples.length; i++) {
          const warm = warmSamples[i]!;
          const sample = samples[i]!;
          if (sample.name !== warm.name) {
            fail(roundShapeMessage(label, round, `line ${i + 1} names '${sample.name}', the warm-up named '${warm.name}'`));
          }
          if (sample.batches !== warm.batches || sample.iters !== warm.iters) {
            fail(
              roundShapeMessage(
                label,
                round,
                `'${sample.name}' ran ${sample.batches} batches x ${sample.iters} iters, the warm-up ran ${warm.batches} x ${warm.iters}`,
              ),
            );
          }
          perKernel.get(sample.name)!.push(sample);
        }
      }

      console.log(`bench ${label}`);
      if (Number.isFinite(startupRows[startupRows.length - 1]?.instantiate_ms)) {
        const startup = startupRows[startupRows.length - 1]!;
        console.log(
          `  start-up: instantiate ${fmtMs(startup.instantiate_ms)} first call ${fmtMs(startup.first_call_ms)} — time to first result (${startup.engine} engine, the warm-up run)`,
        );
      }
      for (const warm of warmSamples) {
        const stat = aggregateKernel(warm.name, label, perKernel.get(warm.name)!);
        collected.push(stat);
        const spreadText = Number.isFinite(stat.spread) ? `${stat.spread.toFixed(2)}x` : "n/a";
        console.log(
          `  ${stat.name}: best ${fmtMs(stat.bestMs)} median ${fmtMs(stat.medianMs)} spread ${spreadText} — ${stat.rounds} rounds x ${stat.batches} batches x ${stat.iters} iters ${gateSuffix(gate)}`,
        );
        if (stat.spread > DEFAULT_NOISE_BAR) {
          console.log(
            `  note: '${stat.name}'s spread ${stat.spread.toFixed(2)}x over the rounds' best readings is past the recipe's ${DEFAULT_NOISE_BAR.toFixed(2)}x churn bar — the best reading is the one least polluted; quote it with the spread named`,
          );
        }
      }
      collectedFiles.push(label);
    }

    const kernelNoun = collected.length === 1 ? "kernel" : "kernels";
    if (stoppedBefore !== undefined) {
      console.log(
        `${collected.length} ${kernelNoun} measured from ${collectedFiles.length} of ${ordered.length} file${ordered.length === 1 ? "" : "s"} before the run stopped at ${stoppedBefore}`,
      );
      process.exit(2);
    }
    console.log(
      `${collected.length} ${kernelNoun} measured from ${collectedFiles.length} of ${ordered.length} file${ordered.length === 1 ? "" : "s"} — ${BENCH_WARMUP_RUNS} warm-up + ${BENCH_ROUNDS} timed rounds per file`,
    );

    // The record (--json) first: the measurements happened, whatever the
    // compare goes on to conclude. '-' means stdout, so the record stays
    // the output's one machine-readable payload.
    if (jsonPath !== undefined) {
      const record = buildBenchRecord({
        startup: startupRows,
        gate,
        files: collectedFiles,
        kernels: collected,
        rhoVersion: VERSION,
        takenAt: new Date().toISOString(),
      });
      const text = JSON.stringify(record, null, 2) + "\n";
      if (jsonPath === "-") {
        process.stdout.write(text);
      } else {
        try {
          writeFileSync(jsonPath, text);
        } catch (err) {
          fail(`error: failed to write '${displayPath(jsonPath)}': ${err instanceof Error ? err.message : String(err)}`);
        }
        console.log(
          `wrote ${displayPath(jsonPath)} (${collected.length} ${kernelNoun}, quiet ${record["quiet"] === true ? "yes" : "NO"})`,
        );
      }
    }

    // THE PER-COMMIT REGRESSION GATE: today's numbers against a record's.
    // The noise bar is the record's own where it carries one, else the
    // recipe's re-run bar; a kernel past it is a regression and exits 1.
    if (baselinePath !== undefined) {
      const baselineLabel = displayPath(baselinePath);
      const recordText = readSource(baselinePath);
      const sidecar = quietSidecarPath(baselinePath);
      if (!existsSync(sidecar)) {
        if (!allowLoaded) {
          console.error(
            `error: '${baselineLabel}' carries no quiet provenance (no '${basename(sidecar)}' beside it) — numbers from a loaded machine are not a baseline; take the baseline on a quiet machine (the walls-retake recipe), or pass --allow-loaded to proceed anyway`,
          );
          process.exit(1);
        }
        console.error(
          `warning: baseline '${baselineLabel}' carries no quiet provenance — numbers from a loaded machine are not a baseline; proceeding on --allow-loaded`,
        );
      } else {
        console.log(`baseline provenance: ${displayPath(sidecar)} (a quiet run's sidecar)`);
      }
      let baseline: ReturnType<typeof readBaselineRecord>;
      try {
        baseline = readBaselineRecord(recordText, baselineLabel);
      } catch (err) {
        if (err instanceof BenchRefusal) {
          console.error(`error: ${err.message}`);
          process.exit(1);
        }
        throw err;
      }
      console.log(`baseline ${baselineLabel} — noise bar ${baseline.noiseBar.toFixed(2)}x (${baseline.barSource})`);
      const mismatch = benchSetMismatch(
        collected.map((s) => s.name),
        baseline.names,
      );
      if (mismatch.missingInBaseline.length > 0 || mismatch.notInBaseline.length > 0) {
        const todayList = collected.map((s) => s.name).join(", ") || "(none)";
        const recordList = baseline.names.join(", ") || "(none)";
        const parts: string[] = [];
        if (mismatch.missingInBaseline.length > 0) {
          parts.push(`the record has no numbers for ${mismatch.missingInBaseline.join(", ")}`);
        }
        if (mismatch.notInBaseline.length > 0) {
          parts.push(`the record carries numbers today's bench set does not measure: ${mismatch.notInBaseline.join(", ")}`);
        }
        console.error(
          `error: the baseline's kernels do not match today's bench set — ${parts.join("; ")} (today's bench set: ${todayList}; the record carries: ${recordList})`,
        );
        process.exit(1);
      }
      const verdicts = compareWithBaseline(collected, baseline.kernels, baseline.noiseBar);
      const suffix = gateSuffix(gate);
      let regressions = 0;
      for (const verdict of verdicts) {
        if (verdict.verdict === "regression") {
          regressions += 1;
          console.log(regressionLine(verdict, baseline.noiseBar, suffix));
        } else {
          console.log(baselineLine(verdict, baseline.noiseBar, suffix));
        }
      }
      const bar = baseline.noiseBar.toFixed(2);
      if (regressions > 0) {
        console.log(`${regressions} ${kernelNoun} regressed beyond the ${bar}x noise bar`);
        process.exit(1);
      }
      console.log(`no ${kernelNoun} regressed beyond the ${bar}x noise bar`);
    }
    process.exit(0);
  }

  if (cmd === "fmt") {
    // This arm compiles (formatResult): the pipeline loads here, once, before any
    // of the arm's work.
    await loadCompiler();
    const { inputs, flags, values } = parseArgs(
      "fmt",
      args.slice(1),
      ["--check", "--diff", "--format"],
      "accepted flags: --check, --diff, --format <human|json>",
      ["--format"],
      true,
    );
    const checkOnly = flags.has("--check");
    const diffOnly = flags.has("--diff");
    // The machine reporter: `--format json` writes the pass's per-file rows
    // as ONE JSON document on stdout — the changed files, the already-clean
    // ones, the unplaced-comment law's untouched files and the failures —
    // and the exit status keeps its law. The diff is stdout's payload too,
    // so `--diff` refuses the reporter; an unknown format name is a usage
    // refusal naming the valid values.
    const fmtFormat = values.get("--format") ?? "human";
    if (fmtFormat !== "human" && fmtFormat !== "json") {
      console.error(`error: unknown format '${fmtFormat}' for 'rho fmt' (accepted: human, json)`);
      process.exit(USAGE_EXIT);
    }
    if (fmtFormat === "json" && diffOnly) {
      console.error(
        "error: --format json and --diff both write stdout — one channel, one document; drop --diff or drop --format",
      );
      process.exit(USAGE_EXIT);
    }
    const fmtMachine = fmtFormat === "json";
    const fmtMode: "write" | "check" = checkOnly || diffOnly ? "check" : "write";
    const fmtWriteDoc = (doc: {
      changed: string[];
      unchanged: string[];
      unplacedComments: string[];
      failed: { file: string; message: string }[];
    }): void => {
      writeStdout(renderFmtJson({ mode: fmtMode, ...doc }));
    };
    // `--diff` alone is the patchable preview: the diff is stdout's payload,
    // stderr stays silent. `--check --diff` is the CI shape: the check keeps
    // its own channels and the diff rides stderr as the diagnostic it is.
    // Either way nothing is written and a would-change file exits nonzero.
    const diffStream = checkOnly ? process.stderr : process.stdout;

    // The files to format: each path given is one file as it stands, or a
    // directory searched for *.rho with the same rules `rho test` searches
    // with; with no paths the working directory is searched.
    let hadDirectory = false;
    const files = new Set<string>();
    for (const root of inputs.length > 0 ? inputs : [process.cwd()]) {
      let stats;
      try {
        stats = statSync(root);
      } catch {
        console.error(`error: '${root}' does not exist`);
        process.exit(USAGE_EXIT);
      }
      // Roots are taken through realpath, the way `rho test` takes them, so a
      // path spelled through a symlink displays and dedupes as the path
      // relative to the working directory.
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
          for (const file of discoverRhoFiles(lib, ".rho")) files.add(resolve(file));
        }
      } else {
        // A compiled module is not a formatting candidate: refused with the
        // pointed cure, never fed to the parser as text.
        if (isWasmPath(root)) refuseWasmInput(cmd, root);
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

    // One explicitly named file keeps the single-file behavior: quiet, its
    // messages as they have always been. Anything else — several files, a
    // directory, or the default search — is a batch: one line per touched
    // file and a closing summary.
    if (inputs.length === 1 && !hadDirectory) {
      const input = inputs[0]!;
      const source = readSource(input);
      const result = formatResult(source);
      if (result.diagnostics.length > 0) {
        printDiagnostics(source, result.diagnostics, input);
        process.exit(1);
      }
      if (result.unplacedComments > 0) {
        // A comment is never dropped: a file the formatter cannot handle completely is left alone.
        if (!fmtMachine) {
          console.error(
            `${input}: left unchanged, ${result.unplacedComments} comment(s) sit where the formatter would have to move them`,
          );
        } else {
          fmtWriteDoc({ changed: [], unchanged: [], unplacedComments: [input], failed: [] });
        }
        // Such a file is not a verified-formatted file, so --check and --diff
        // fail on it exactly alike — and in place the run fails too, or a
        // chained `rho fmt && rho test` would never learn the formatting did
        // not happen. The summary line names the count and the file.
        if (checkOnly || diffOnly) process.exit(1);
        if (!fmtMachine) console.log(`could not format 1 file: ${input}`);
        process.exit(1);
      }
      if (checkOnly || diffOnly) {
        if (result.changed) {
          // The diff: stdout when --diff runs alone (a patchable preview),
          // stderr beside --check so the check verdict keeps its channels.
          diffStream.write(unifiedDiff(source, result.text, input));
          if (checkOnly && !fmtMachine) console.error(`${input}: not formatted`);
          if (fmtMachine) fmtWriteDoc({ changed: [input], unchanged: [], unplacedComments: [], failed: [] });
          process.exit(1);
        }
        if (fmtMachine) fmtWriteDoc({ changed: [], unchanged: [input], unplacedComments: [], failed: [] });
        process.exit(0);
      }
      if (result.changed) {
        writeFileSync(input, result.text, "utf8");
        if (fmtMachine) fmtWriteDoc({ changed: [input], unchanged: [], unplacedComments: [], failed: [] });
        else console.log(`formatted ${input}`);
      } else if (fmtMachine) {
        fmtWriteDoc({ changed: [], unchanged: [input], unplacedComments: [], failed: [] });
      }
      process.exit(0);
    }

    // The batch: one bad file is one failed file, never a dead run — every
    // other file is still formatted or checked, and the summary counts it.
    // The machine reporter's rows ride the same walk, in the same order.
    let formatted = 0; // rewritten in place
    let already = 0; // already formatted, nothing written
    let unformatted = 0; // --check: formatting it would change it
    let checked = 0; // --check: verified formatted
    let warnings = 0; // left alone: a comment the formatter cannot place
    let firstUnplaced: string | undefined; // the first such file, named by the summary
    let failed = 0; // unreadable or unparseable
    const fmtChanged: string[] = [];
    const fmtUnchanged: string[] = [];
    const fmtUnplaced: string[] = [];
    const fmtFailed: { file: string; message: string }[] = [];
    for (const file of ordered) {
      const label = relative(process.cwd(), file);
      let source: string;
      try {
        source = readFileSync(file, "utf8");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`error: failed to read '${label}': ${msg}`);
        fmtFailed.push({ file: label, message: msg });
        logStep(`fmt ${label}: unreadable`);
        failed += 1;
        continue;
      }
      const result = formatResult(source);
      if (result.diagnostics.length > 0) {
        if (!fmtMachine) printDiagnostics(source, result.diagnostics, label);
        fmtFailed.push({ file: label, message: result.diagnostics[0]?.message ?? "failed to parse" });
        logStep(`fmt ${label}: failed to parse`);
        failed += 1;
        continue;
      }
      if (result.unplacedComments > 0) {
        warnings += 1;
        if (firstUnplaced === undefined) firstUnplaced = label;
        fmtUnplaced.push(label);
        logStep(`fmt ${label}: left, ${result.unplacedComments} unplaced comment(s)`);
        if (!fmtMachine && !LOG.quiet) {
          if (checkOnly || diffOnly) {
            console.log(`unplaced comments: ${label}`);
          } else {
            // A comment is never dropped: the file stays exactly as it is.
            console.error(
              `${label}: left unchanged, ${result.unplacedComments} comment(s) sit where the formatter would have to move them`,
            );
          }
        }
        continue;
      }
      if (checkOnly || diffOnly) {
        // The batch preview: one diff per file that would change, nothing
        // written — the summary lines and the exit status are --check's, and
        // the diff rides the stream --check leaves alone (stderr in the
        // combined `--check --diff` mode, stdout when --diff runs alone).
        if (result.changed) {
          if (diffOnly) diffStream.write(unifiedDiff(source, result.text, label));
          if (checkOnly && !fmtMachine && !LOG.quiet) console.log(`unformatted: ${label}`);
          fmtChanged.push(label);
          unformatted += 1;
          logStep(`fmt ${label}: would change`);
        } else {
          fmtUnchanged.push(label);
          checked += 1;
          logStep(`fmt ${label}: canonical`);
        }
        continue;
      }
      if (result.changed) {
        try {
          writeFileSync(file, result.text, "utf8");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`error: failed to write '${label}': ${msg}`);
          fmtFailed.push({ file: label, message: msg });
          failed += 1;
          continue;
        }
        if (!fmtMachine && !LOG.quiet) console.log(`formatted ${label}`);
        fmtChanged.push(label);
        formatted += 1;
        logStep(`fmt ${label}: formatted`);
      } else {
        fmtUnchanged.push(label);
        already += 1;
        logStep(`fmt ${label}: canonical`);
      }
    }

    if (fmtMachine) {
      // The machine channel: one JSON document, nothing else on stdout.
      fmtWriteDoc({ changed: fmtChanged, unchanged: fmtUnchanged, unplacedComments: fmtUnplaced, failed: fmtFailed });
    } else {
      const parts: string[] = [];
      if (checkOnly || diffOnly) {
        if (checked > 0) parts.push(`${checked} formatted`);
        if (unformatted > 0) parts.push(`${unformatted} unformatted`);
      } else {
        if (formatted > 0) parts.push(`${formatted} formatted`);
        if (already > 0) parts.push(`${already} already formatted`);
      }
      if (warnings > 0) {
        // The check modes keep the warning count; in place the count comes with
        // the first file's name — the run's failure must say where the
        // formatting did not happen.
        parts.push(
          checkOnly || diffOnly
            ? `${warnings} warning${warnings === 1 ? "" : "s"}`
            : `could not format ${warnings} file${warnings === 1 ? "" : "s"}: ${firstUnplaced}`,
        );
      }
      if (failed > 0) parts.push(`${failed} failed`);
      console.log(parts.join(", "));
    }
    // An unplaced-comment file fails every mode: in place its bytes needed
    // reformatting and the run left them alone, so a chained command must
    // see 1 — the same signal --check and --diff have always given.
    process.exit(failed > 0 || unformatted > 0 || warnings > 0 ? 1 : 0);
  }

  if (cmd === "lint") {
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

  if (cmd === "init" || cmd === "new") {
    const { input: dirArg, flags } = parseArgs(
      cmd,
      args.slice(1),
      ["--force", "--lib"],
      "accepted flags: --force, --lib",
      [],
      false,
      true,
    );
    const force = flags.has("--force");
    // --lib scaffolds the library author's project: no main, the pub fns are
    // the exports, and the npm harness's commands are the workflow (see
    // scaffoldLibFiles). Everything else — the target's laws, --force's
    // never-rewrite — is the program scaffold's.
    const libMode = flags.has("--lib");
    const target = resolve(process.cwd(), dirArg === "" ? "." : dirArg);

    let targetIsDir = false;
    try {
      targetIsDir = statSync(target).isDirectory();
    } catch {
      // Does not exist yet; the scaffold creates it.
    }
    if (existsSync(target) && !targetIsDir) {
      console.error(`error: '${displayPath(target)}' exists and is not a directory`);
      process.exit(USAGE_EXIT);
    }
    if (targetIsDir) {
      const contents = readdirSync(target);
      if (contents.length > 0 && !force) {
        console.error(
          `error: refusing to scaffold into non-empty '${displayPath(target)}' — pass --force to add only the missing scaffold files`,
        );
        process.exit(USAGE_EXIT);
      }
    }

    const name = withManifestErrors(() => scaffoldName(target));
    let created = 0;
    let kept = 0;
    for (const [relPath, content] of Object.entries(libMode ? scaffoldLibFiles(name) : scaffoldFiles(name))) {
      const full = join(target, relPath);
      const display = displayPath(full);
      if (existsSync(full)) {
        // --force never rewrites: an existing file is the visitor's work.
        console.log(`kept ${display}`);
        kept += 1;
        continue;
      }
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content, "utf8");
      console.log(`created ${display}`);
      created += 1;
    }
    if (created === 0) {
      console.log("nothing to scaffold: every scaffold file already exists");
    } else if (libMode) {
      console.log(
        `scaffolded '${name}' — run 'rho test' inside ${displayPath(target)}, and 'rho build --lib --out dist' for the npm package`,
      );
    } else {
      console.log(
        `scaffolded '${name}' — run 'rho run' inside ${displayPath(target)} to build and run it`,
      );
    }
    process.exit(0);
  }

  if (cmd === "package") {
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

  if (cmd === "pack") {
    // `rho pack` — stage the npm publication from rho.toml. The staging
    // package.json is the one-way publication projection, generated fresh
    // every run — or, for a MIXED package (the root's authored package.json
    // spells a JS surface), the merged document: the authored JS surface
    // preserved, the rho-owned identity and dependency entries from the
    // projection. A package.json spelling no JS surface (a materialized
    // install manifest, a stale copy) is never read as authority, so
    // packing cannot drift toward a stale cache.
    const { input, values } = parseArgs(
      "pack",
      args.slice(1),
      ["--out"],
      "accepted flags: --out <dir>",
      ["--out"],
      false,
      true,
    );
    if (input !== "" && !isProjectInput(input)) {
      console.error(
        `error: '${input}' is not a project directory or a rho.toml — 'rho pack' stages a rho project (the enclosing one when no argument is given)`,
      );
      process.exit(USAGE_EXIT);
    }
    const manifest = input === "" ? enclosingManifest(cmd) : manifestFromInput(cmd, input);
    const publication = withManifestErrors(() => publicationForPack(manifest));
    const staging = resolve(values.get("--out") ?? packStagingPath(manifest));
    // The ephemeral `.rho.d.ts` sidecars the bundler plugins write beside
    // the sources during a dev build never stage: the sidecar is a
    // gitignored bundler-dev convenience, promised by no resolution mode
    // and shipped by no package — the tarball's types are the facade's own
    // `.d.ts`.
    const skipEntry = (name: string): boolean =>
      name === "node_modules" ||
      name === "target" ||
      name.startsWith(".") ||
      name.endsWith(".rho.d.ts");
    const copyTree = (from: string, to: string, relative: string): void => {
      try {
        cpSync(from, to, {
          recursive: true,
          filter: (source) => {
            if (source === from) return true;
            return !skipEntry(basename(source));
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`error: failed to copy '${relative}' into '${displayPath(staging)}': ${msg}`);
        process.exit(1);
      }
    };
    try {
      mkdirSync(staging, { recursive: true });
      writeFileSync(join(staging, "package.json"), publication.json, "utf8");
      writeFileSync(join(staging, "rho.toml"), new Uint8Array(readFileSync(manifest.filePath)));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to write the publication staging into '${displayPath(staging)}': ${msg}`);
      process.exit(1);
    }
    console.log(
      publication.merged
        ? `wrote ${displayPath(join(staging, "package.json"))} (the authored JS surface merged with the projection of rho.toml)`
        : `wrote ${displayPath(join(staging, "package.json"))} (the npm publication projection of rho.toml)`,
    );
    console.log(`wrote ${displayPath(join(staging, "rho.toml"))}`);
    // The source tree, under its configured root.
    const sourceDir = join(manifest.dir, manifest.source);
    if (manifest.source === ".") {
      // The sources sit at the package root: stage the staged document's
      // own file list (the projection's carried-rho-source entries, the
      // authored surface's entries) minus the entries the dedicated steps
      // below write — the manifest, the README/LICENSE pair, the vendored
      // path targets.
      const dedicated = new Set<string>([
        "rho.toml",
        "README.md",
        "LICENSE",
        ...manifest.dependencies.filter((d) => d.kind === "path").map((d) => d.path!),
        ...publication.authoredFiles,
      ]);
      for (const name of publication.files) {
        if (dedicated.has(name)) continue;
        const full = join(manifest.dir, name);
        if (!existsSync(full)) continue;
        if (statSync(full).isDirectory()) copyTree(full, join(staging, name), name);
        else writeFileSync(join(staging, name), new Uint8Array(readFileSync(full)));
      }
    } else if (existsSync(sourceDir)) {
      copyTree(sourceDir, join(staging, manifest.source), manifest.source);
    } else {
      console.error(
        `error: source root '${manifest.source}' does not exist under ${displayPath(manifest.dir)} — '[package] source' names the directory the sources live in`,
      );
      process.exit(1);
    }
    // The vendored path targets, at their declared paths, each carrying its
    // own rho.toml so a consumer's install routes its imports transitively.
    for (const dep of manifest.dependencies) {
      if (dep.kind !== "path") continue;
      copyTree(dep.root, join(staging, dep.path), dep.path);
    }
    // README and LICENSE, when the package carries them.
    for (const name of ["README.md", "LICENSE"]) {
      const full = join(manifest.dir, name);
      if (existsSync(full)) {
        writeFileSync(join(staging, name), new Uint8Array(readFileSync(full)));
        console.log(`wrote ${displayPath(join(staging, name))}`);
      }
    }
    // The mixed package's authored surface entries: the generated facade
    // (`dist/`, the `rho build --lib` artifact set the author built before
    // packing) and the authored TS host, at the paths the merged document's
    // authored `files` list names. A missing entry stages nothing — npm's
    // own tolerance; the exports map is the author's contract with their
    // consumers, and packing before building ships exactly what is on disk.
    const stagedNames = new Set<string>([
      "rho.toml",
      "package.json",
      "README.md",
      "LICENSE",
      manifest.source,
      ...manifest.dependencies.filter((d) => d.kind === "path").map((d) => d.path!),
    ]);
    for (const name of publication.authoredFiles) {
      if (stagedNames.has(name)) continue;
      const full = join(manifest.dir, name);
      if (!existsSync(full)) continue;
      if (statSync(full).isDirectory()) copyTree(full, join(staging, name), name);
      else writeFileSync(join(staging, name), new Uint8Array(readFileSync(full)));
    }
    // The map privacy gate. A published map carries no source text by
    // default: a staged `.wasm.map` embedding `sourcesContent` refuses the
    // pack unless the manifest spells the key — `paths`, the publishable
    // spelling (package-relative sources, absolute paths refused too, so a
    // stale embedded map refuses naming the file and its cure), or an
    // explicit `"embed"`, the acknowledgment that the source text rides the
    // published artifact. The manifest's absent spelling IS the default
    // embed, so the value alone carries the law: `undefined` refused,
    // `"embed"` acknowledged, `"paths"` held to the full publishable
    // contract.
    const mapFiles: string[] = [];
    const walkMaps = (dir: string): void => {
      let entries: string[];
      try {
        entries = readdirSync(dir);
      } catch {
        return;
      }
      for (const name of entries.sort()) {
        if (skipEntry(name)) continue;
        const full = join(dir, name);
        let stat: Stats;
        try {
          stat = statSync(full);
        } catch {
          continue;
        }
        if (stat.isDirectory()) walkMaps(full);
        else if (name.endsWith(".wasm.map")) mapFiles.push(full);
      }
    };
    walkMaps(staging);
    const sourcesMode = manifest.build.sourcemapSources;
    for (const mapFile of mapFiles) {
      let doc: { sources?: unknown; sourcesContent?: unknown };
      try {
        doc = JSON.parse(readFileSync(mapFile, "utf8")) as { sources?: unknown; sourcesContent?: unknown };
      } catch {
        console.error(
          `error: cannot publish: ${displayPath(mapFile)} is not a readable source map — the pack reads every staged .wasm.map to hold it to the sources law; rebuild the map and pack again`,
        );
        process.exit(1);
      }
      if (doc.sourcesContent !== undefined) {
        if (sourcesMode === undefined) {
          console.error(
            `error: cannot publish: ${displayPath(mapFile)} embeds the sources ('sourcesContent') — a published map carries no source text by default; rebuild the map with [build] sourcemap-sources = "paths", or spell sourcemap-sources = "embed" to acknowledge the source rides, and pack again`,
          );
          process.exit(1);
        }
        if (sourcesMode === "paths") {
          console.error(
            `error: cannot publish: ${displayPath(mapFile)} embeds the sources ('sourcesContent') — [build] sourcemap-sources = "paths" publishes package-relative source paths only; rebuild the map with the key set and pack again`,
          );
          process.exit(1);
        }
      }
      if (sourcesMode === "paths") {
        const sources = Array.isArray(doc.sources) ? doc.sources : [];
        for (const entry of sources) {
          if (typeof entry !== "string") continue;
          if (entry.startsWith("/") || entry.startsWith("file:") || /^[A-Za-z]:[\\/]/.test(entry)) {
            console.error(
              `error: cannot publish: ${displayPath(mapFile)} names an absolute source path ('${entry}') — [build] sourcemap-sources = "paths" publishes package-relative paths only; rebuild the map with the key set and pack again`,
            );
            process.exit(1);
          }
        }
      }
    }
    const count = readdirSync(staging).length;
    console.log(
      `staged ${displayPath(staging)} (${count} top-level entries) — 'npm pack' inside it builds the tarball`,
    );
    if (!publication.merged && existsSync(join(manifest.dir, "package.json"))) {
      console.log(
        `note: the package.json beside rho.toml was not read — packing regenerates the projection from rho.toml`,
      );
    }
    process.exit(0);
  }

  if (cmd === "sync") {
    // `rho sync` — materialize the publication projection as package.json
    // beside rho.toml, the generated cache a local package manager or
    // workspace tool insists on. It is written from rho.toml alone and rho
    // never reads it back as authority; --check reports drift.
    const { input, flags } = parseArgs(
      "sync",
      args.slice(1),
      ["--check", "--force"],
      "accepted flags: --check, --force",
      [],
      false,
      true,
    );
    if (input !== "" && !isProjectInput(input)) {
      console.error(
        `error: '${input}' is not a project directory or a rho.toml — 'rho sync' materializes a rho project's publication projection (the enclosing project when no argument is given)`,
      );
      process.exit(USAGE_EXIT);
    }
    const manifest = input === "" ? enclosingManifest(cmd) : manifestFromInput(cmd, input);
    const projection = withManifestErrors(() => publicationProjectionFor(manifest));
    const target = join(manifest.dir, "package.json");
    let onDisk: string | null = null;
    try {
      onDisk = readFileSync(target, "utf8");
    } catch {
      onDisk = null;
    }
    const state = syncState(projection.json, onDisk);
    if (flags.has("--check")) {
      if (state === "synced") {
        console.log(`${displayPath(target)} is in sync with rho.toml's publication projection`);
        process.exit(0);
      }
      if (state === "missing") {
        console.error(
          `error: no package.json beside ${displayPath(manifest.filePath)} — run 'rho sync' to materialize the publication projection`,
        );
        process.exit(1);
      }
      console.error(
        `error: ${displayPath(target)} has drifted from rho.toml's publication projection — rerun 'rho sync' to rewrite it from rho.toml (the projection is generated, never authored)`,
      );
      process.exit(1);
    }
    if (state === "synced") {
      console.log(`${displayPath(target)} is already in sync with rho.toml`);
      process.exit(0);
    }
    if (state === "drift" && !flags.has("--force")) {
      console.error(
        `error: ${displayPath(target)} exists and does not match rho.toml's projection — a package.json rho did not generate is an authored JS surface, and 'rho sync' never overwrites one: delete or move it first, or pass --force to treat it as a stale materialized copy and rewrite it from rho.toml`,
      );
      process.exit(1);
    }
    try {
      writeFileSync(target, projection.json, "utf8");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to write '${displayPath(target)}': ${msg}`);
      process.exit(1);
    }
    console.log(`wrote ${displayPath(target)} (the npm publication projection of rho.toml)`);
    console.log(
      `it is a generated cache — edit rho.toml and rerun 'rho sync'; rho never reads it as authority`,
    );
    process.exit(0);
  }

  if (cmd === "api") {
    // `rho api diff <from.wasm> <to.wasm>` — the API stability tool
    // spec/versions.md's "tooling tomorrow" names: two builds' public
    // surfaces, every change classified against the versioning policy's
    // classes. Exit 0 only additive/patch; exit 1 breaking (or a module
    // without a readable section); 2 a usage refusal, the global shape —
    // the command takes exactly the subcommand and two positional modules,
    // so a flag-shaped argument is refused in the standard spelling.
    for (const arg of args.slice(1)) {
      if (arg.startsWith("-") && arg !== "-" && arg !== "--") {
        console.error(`error: unknown flag '${arg}' for 'rho api'`);
        console.error("accepted flags: none — 'rho api diff' takes two positional modules");
        console.error("run 'rho help api' for this command's manual");
        process.exit(USAGE_EXIT);
      }
    }
    if (args[1] !== "diff") {
      console.error("error: 'rho api' spells one subcommand — rho api diff <from.wasm> <to.wasm>");
      process.exit(USAGE_EXIT);
    }
    const from = args[2];
    const to = args[3];
    if (from === undefined || to === undefined) {
      console.error("error: 'rho api diff' needs two modules — rho api diff <from.wasm> <to.wasm>");
      process.exit(USAGE_EXIT);
    }
    if (args[4] !== undefined) {
      console.error(`error: unexpected argument '${args[4]}' — rho api diff <from.wasm> <to.wasm> takes two modules`);
      process.exit(USAGE_EXIT);
    }
    const readSide = (input: string) => {
      // The shared module read: a module that does not resolve is the
      // usage refusal's 2, an unreadable one the compile lane's 1 — the
      // same split `rho abi` keeps for the identical shape.
      const bytes = readModuleBytes(input);
      const wasmPath = resolve(process.cwd(), input);
      let refusal: string | undefined;
      const abi = readRhoAbi(bytes, { refuse: (reason) => (refusal = reason) });
      if (abi === undefined) {
        console.error(
          `error: '${displayPath(wasmPath)}' carries no readable rho_abi section${refusal !== undefined ? ` (${refusal})` : ""} — both sides must be modules the rho compiler built`,
        );
        process.exit(1);
      }
      return abi;
    };
    const fromAbi = readSide(from);
    const toAbi = readSide(to);
    const changes = diffAbi(fromAbi, toAbi);
    for (const change of changes) console.log(renderChange(change));
    console.log(renderTally(changes));
    process.exit(hasBreaking(changes) ? 1 : 0);
  }

  if (cmd === "abi") {
    // `rho abi <file.wasm>` — the module's self-description, spelled out for
    // a consumer that holds only the bytes: the declarations (.d.ts), the
    // abi.json (identity, memory law, boundary), and the capability list on
    // stdout. Any rho module — a program, a library, a pruned link — reads
    // through the one reader; a module without the section refuses naming
    // it.
    const { values } = parseArgs(
      "abi",
      args.slice(1),
      ["--out"],
      "accepted flags: --out <dir>",
      ["--out"],
      false,
      true,
    );
    const input = args[1];
    if (input === undefined) {
      console.error("error: 'rho abi' needs a module file — rho abi <file.wasm>");
      process.exit(USAGE_EXIT);
    }
    const wasmPath = resolve(process.cwd(), input);
    // The bytes go through the shared module read: a module file that does
    // not resolve is the usage refusal's 2 — the same words every source
    // command speaks — and an unreadable one the compile lane's 1, the
    // split `rho api diff` keeps for the identical shape.
    const wasm = readModuleBytes(input);
    let refuse: string | undefined;
    const abi = readRhoAbi(wasm, { refuse: (reason) => { refuse = reason; } });
    if (abi === undefined) {
      console.error(`error: '${displayPath(wasmPath)}' carries no readable rho_abi section${refuse !== undefined ? ` — ${refuse}` : " (it is not a rho module)"}`);
      process.exit(1);
    }
    const outDir = values.has("--out") ? resolve(process.cwd(), values.get("--out")!) : dirname(wasmPath);
    const stem = basename(wasmPath).replace(/\.wasm$/, "");
    const dts = generateDeclarations(wasm, { moduleName: stem });
    if (dts === undefined) {
      console.error(`error: '${displayPath(wasmPath)}' carries no readable rho_abi section — no declarations to write`);
      process.exit(1);
    }
    const dtsPath = join(outDir, `${stem}.d.ts`);
    const abiJson = generateAbiJson(wasm, { moduleName: stem });
    const abiJsonPath = join(outDir, `${stem}.abi.json`);
    try {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(dtsPath, dts.text, "utf8");
      if (abiJson !== undefined) writeFileSync(abiJsonPath, abiJson, "utf8");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`error: failed to write the ABI artifacts into '${displayPath(outDir)}': ${msg}`);
      process.exit(1);
    }
    console.log(`module ${displayPath(wasmPath)} — rho ABI ${abi.abiVersion.major}.${abi.abiVersion.minor}, core ${abi.coreVersion.major}.${abi.coreVersion.minor}`);
    console.log(`wrote ${displayPath(dtsPath)} (declarations)`);
    if (abiJson !== undefined) console.log(`wrote ${displayPath(abiJsonPath)} (ABI identity, memory layout and boundary signatures)`);
    console.log(`capabilities: ${abi.capabilities.length > 0 ? abi.capabilities.join(" ") : "none — a pure module"}`);
    if (abi.link !== undefined) {
      console.log(`link doors: ${abi.link.doors.length > 0 ? abi.link.doors.map((d) => d.name).join(" ") : "none"}`);
    }
    process.exit(0);
  }

  if (cmd === "dts") {
    // The declarations pass the bundler plugins run at build start, spelled
    // for CI: every `.rho` under the project root compiles (through the
    // shared `.rho-cache/`) and its declarations land beside it, so a fresh
    // checkout type-checks before any build runs.
    const { values } = parseArgs(
      "dts",
      args.slice(1),
      ["--project"],
      "accepted flags: --project <dir|rho.toml>",
      ["--project"],
      false,
      true,
    );
    const projectValue = values.get("--project");
    let manifest: ReturnType<typeof loadManifest> | undefined;
    let root: string;
    if (projectValue !== undefined) {
      const target = resolve(process.cwd(), projectValue);
      let targetStat;
      try {
        targetStat = statSync(target);
      } catch {
        console.error(`error: --project '${projectValue}' names nothing on disk`);
        process.exit(USAGE_EXIT);
      }
      const manifestPath = targetStat.isDirectory()
        ? findManifest(target)
        : basename(target) === "rho.toml"
          ? target
          : null;
      if (manifestPath === null) {
        console.error(
          `error: --project '${projectValue}' names no rho.toml — a directory with a rho.toml at or above it, or the rho.toml itself`,
        );
        process.exit(USAGE_EXIT);
      }
      manifest = withManifestErrors(() => loadManifest(manifestPath));
      root = manifest.dir;
    } else {
      const found = findManifest(process.cwd());
      manifest = found !== null ? withManifestErrors(() => loadManifest(found)) : undefined;
      root = manifest !== undefined ? manifest.dir : process.cwd();
    }
    const files = rhoSourcesUnderRoot(root);
    let written = 0;
    let skipped = 0;
    const opts: StandaloneDeclarationsOptions = {
      host: "cli",
      mode: "release",
      config: manifest !== undefined ? manifest.filePath : null,
      generator: "@play-rho/cli",
    };
    // The pass runs parallel over the worker pool when the tree is big
    // enough to amortize the worker startup (the bundler plugins run this at
    // build start, so a fresh checkout's first build pays it). Every worker
    // compiles through the SAME `.rho-cache/` — entries land by rename, so
    // concurrent compiles share it safely — and the parent prints the
    // per-file lines in file order, whatever the workers' scheduling, so the
    // parallel pass's output is byte-identical to the serial pass's.
    // `RHO_DTS_SERIAL=1` pins the serial pass (CI, debugging).
    const parallel =
      process.env.RHO_DTS_SERIAL !== "1" && files.length >= 8;
    if (parallel) {
      const workers = Math.max(2, Math.min(availableParallelism(), Math.ceil(files.length / 8)));
      const workerUrl = new URL("./dts-worker.js", import.meta.url);
      const shares: string[][] = Array.from({ length: workers }, () => []);
      files.forEach((file, i) => shares[i % workers]!.push(file));
      const outcomes = await Promise.all(
        shares.map(
          (share) =>
            new Promise<{ file: string; written: boolean; fresh: boolean }[]>((resolveWorker, rejectWorker) => {
              const worker = new Worker(workerUrl, {
                workerData: { files: share, opts },
                stdout: true,
                stderr: true,
              });
              worker.once("message", (message: { ok: boolean; outcomes: { file: string; written: boolean; fresh: boolean }[] }) => {
                if (message.ok) resolveWorker(message.outcomes);
                else rejectWorker(new Error("the declaration worker failed"));
              });
              worker.once("error", rejectWorker);
            }),
        ),
      );
      const byFile = new Map<string, { written: boolean; fresh: boolean }>();
      for (const share of outcomes) {
        for (const outcome of share) byFile.set(outcome.file, outcome);
      }
      for (const file of files) {
        const outcome = byFile.get(file);
        if (outcome !== undefined && outcome.written) {
          written++;
          if (outcome.fresh) console.log(`wrote ${displayPath(`${file}.d.ts`)}`);
        } else {
          skipped++;
        }
      }
    } else {
      for (const file of files) {
        const before = existsSync(`${file}.d.ts`);
        await writeStandaloneDeclarations(file, opts);
        if (existsSync(`${file}.d.ts`) || before) {
          written++;
          if (!before) console.log(`wrote ${displayPath(`${file}.d.ts`)}`);
        } else {
          skipped++;
        }
      }
    }
    const pluralW = written === 1 ? "" : "s";
    console.log(`${written} declaration${pluralW} under ${displayPath(root)}`);
    if (skipped > 0) {
      const pluralS = skipped === 1 ? "" : "s";
      console.log(
        `note: ${skipped} file${pluralS} compile only inside their project's imports — no declarations beside them`,
      );
    }
    process.exit(0);
  }

  if (cmd === "externs") {
    // The TypeScript → rho declaration generator: `rho externs
    // from <pkg> [-- members …]` reads the package's .d.ts and emits
    // `extern "ns" class …` declarations for the members the project uses.
    // The output is an ordinary .rho file the project edits and commits;
    // members the boundary mapping cannot carry are skipped and named.
    const { values, inputs } = parseArgs(
      "externs",
      args.slice(1),
      ["--ns", "--out"],
      "accepted flags: --ns <name>, --out <file>",
      ["--ns", "--out"],
      true,
      true,
    );
    if (inputs[0] !== "from" || inputs[1] === undefined || inputs[1] === "") {
      console.error("error: the form is 'rho externs from <pkg> [-- members …]'");
      console.error("accepted flags: --ns <name>, --out <file>, -q/--quiet, --verbose (global output flags)");
      console.error("run 'rho help externs' for this command's manual");
      process.exit(USAGE_EXIT);
    }
    const spec = inputs[1]!;
    const memberNames = inputs.slice(2);
    const resolved = resolveDeclarationFile(spec, process.cwd());
    if (!resolved.ok) {
      // The from-argument names no .d.ts on disk — an input that does not
      // resolve, the usage refusal's class (a missing .d.ts path here, a
      // directory or package name that names no declarations there).
      console.error(`error: ${resolved.error}`);
      process.exit(USAGE_EXIT);
    }
    const ns = values.get("--ns") ?? resolved.source.pkgName;
    const generation = generateExternDeclarations(resolved.source.file, {
      ns,
      members: memberNames.length > 0 ? memberNames : undefined,
      pkgName: resolved.source.pkgName,
    });
    if (!generation.ok) {
      console.error(`error: ${generation.error}`);
      // The marked refusals — a selection that names nothing, a --ns value
      // that is not a rho identifier — are the invocation's fault, the
      // usage refusal's class; every other generation failure — an
      // unreadable file, nothing generated — is operational.
      process.exit(generation.refusal === true ? USAGE_EXIT : 1);
    }
    // The destination: --out wins; inside a project the file joins
    // src/externs/ (an importable module beside the sources), outside one
    // it lands beside the cwd.
    let outPath = values.get("--out");
    if (outPath === undefined) {
      const found = findManifest(process.cwd());
      const base = `${resolved.source.pkgName}.rho`;
      outPath = found !== null ? join(loadManifest(found).dir, "src", "externs", base) : join(process.cwd(), base);
    }
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, generation.result.text);
    console.log(`wrote ${displayPath(outPath)} (${generation.result.generated.length} members, namespace "${ns}")`);
    for (const skip of generation.result.skipped) {
      console.log(`skipped ${skip.name} — ${skip.reason}`);
    }
    process.exit(0);
  }

  const near = closestMatch(cmd, commandNames());
  console.error(`error: unknown command '${cmd}'${near !== undefined ? ` — did you mean '${near}'?` : ""}`);
  console.error("run 'rho help <command>' for a command's manual, or 'rho --help' for the command list");
  console.error("");
  console.error(renderCommandList());
  process.exit(USAGE_EXIT);
}

// The command runs only when this file IS the entry script. The test
// runner's workers import this module for its engine (test-worker.ts) and
// must not re-enter argv parsing; so does any host that imports the built
// CLI as a module, which is why the entry check goes through the realpath —
// a bin shim's symlinked path must still match.
if (isMainThread && process.argv[1] !== undefined) {
  let entry: string | undefined;
  try {
    entry = pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    entry = undefined;
  }
  if (entry === import.meta.url) {
    await runCommand();
  }
}
