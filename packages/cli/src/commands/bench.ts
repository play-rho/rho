/** The `rho bench` arm: the quiet gate, the serial walk over the
 * `*.bench.rho` files (warm-up fixing the kernel set, then the timed
 * rounds), the `--json` record and the `--baseline` regression compare.
 * The measurement laws live in benchcmd.ts; this arm is the walk and the
 * gates around it.
 */

import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { basename, dirname, relative, resolve } from "node:path";
import type { EmitOptions, ProjectOptions, ProjectScope } from "@play-rho/compiler";
import { calibrationReading } from "@play-rho/compiler/calibration";
import { VERSION } from "@play-rho/compiler/constants";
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
} from "../benchcmd.js";
import type { BenchGate, BenchKernelStats, BenchSample } from "../benchcmd.js";
import { findManifest, loadManifest } from "../manifest.js";
import type { Manifest } from "../manifest.js";
import { dependencyUnitsFor, stdRouteDeclared } from "../embed.js";
import {
  BUILD_FLAG_FLAGS,
  BUILD_VALUE_FLAGS,
  activeBuildBase,
  buildFlagOverrides,
  enabledUnitFeatures,
  featuresFlagValue,
  resolveBuildOptions,
} from "./buildopts.js";
import { blockedNote, discoverBenchFiles, type UnreadableDir } from "./discover.js";
import { compilerScopes, diskResolver, diskResolverFor, printProjectDiagnostics, readSource, resolverGuard, singleFileScopes } from "./project.js";
import { USAGE_EXIT, compileProject, displayPath, loadCompiler, parseArgs, withManifestErrors } from "./shared.js";
import { isWasmPath } from "./wasm.js";
import { runMainText, trapMessage } from "../cli.js";
import type { MainRun, RunTimings } from "../cli.js";
import type { CommandContext } from "./context.js";

export async function runBench({ args, cmd }: CommandContext): Promise<void> {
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
  // The directories the searches could not read: the nothing-found refusal
  // below names every one of them — a skip is a named line, never a silent
  // one.
  const blocked: UnreadableDir[] = [];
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
      const walk = discoverBenchFiles(base);
      for (const file of walk.files) files.add(resolve(file));
      blocked.push(...walk.blocked);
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
      (inputs.length > 0
        ? `error: no '*.bench.rho' bench files found under ${inputs.join(", ")}`
        : defaultRoot !== process.cwd()
          ? `error: no '*.bench.rho' bench files found under the project at ${displayPath(defaultRoot)}`
          : "error: no '*.bench.rho' bench files found under the current directory") + blockedNote(blocked),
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

  // THE PER-COMMIT REGRESSION GATE: the current run's numbers against a record's.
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
