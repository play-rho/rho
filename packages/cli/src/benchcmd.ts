/**
 * `rho bench`'s pure surface — everything the command decides that no wall
 * clock needs to run inside, so tests can drive it with fixtures and
 * synthetic readings:
 *
 * - THE PROTOCOL. A `.bench.rho` file is a rho program: its `main` runs
 *   std/bench's `bench()` once per kernel and prints one summarize line per
 *   kernel — `name: batches=N iters=M min=Xms median=Yms` — exactly the
 *   line std/bench's `summarize` renders. The timing happens inside the
 *   program over the host clock std/bench already declares (one monotonic
 *   pair per batch, the harness's bookkeeping between the readings, never
 *   inside them); the runner's job is everything a program cannot do
 *   honestly: the warm-up, the rounds, the aggregation, the quiet gate and
 *   the reporting. Nothing else on stdout is read; a line that carries the
 *   protocol's `: batches=` marker but does not parse is a refusal naming
 *   the file and the line — a half-spoken protocol line must never dress a
 *   broken program up as a measurement.
 *
 * - THE QUIET GATE (the wall-measurement recipe,
 *   lab/notes/wall-measurement-recipe.md). The same fixed-kernel calibration
 *   the compiler's wall pins use (@play-rho/compiler/calibration — the
 *   module wall-pins.ts re-exports, one source of truth for the kernel, the
 *   anchor and the factor) must answer healthy AND the 1-minute load
 *   average must sit under the recipe's bar, or the runner refuses to
 *   report numbers at all. `--force` overrides with a loud warning; every
 *   reported line still names the calibration and the load it rode.
 *
 * - THE BASELINE. A baseline record is any lab results record the reader
 *   knows: `rho bench --json`'s own shape (`kernels.<name>.best_ms`) or a
 *   lab kernel record (`kernels.<name>.rho_ms`). The compare holds the
 *   run's best reading against the record's number and judges it by the noise
 *   bar — the record's own `noise_bar` when it carries one, else the
 *   recipe's re-run bar (1.5x). Numbers from a loaded machine are not a
 *   baseline: a record without its `<name>.quiet.json` sidecar (the
 *   walls-retake shape) is refused unless `--allow-loaded` says otherwise,
 *   loudly.
 */

import { arch, cpus, loadavg, platform, release } from "node:os";
import type { CalibrationReading } from "@play-rho/compiler/calibration";
import { CALIBRATION_LOAD_FACTOR, classifyCalibration } from "@play-rho/compiler/calibration";

/** The recipe's quiet bar: the 1-minute load average stays under 1.5. */
export const QUIET_LOADAVG_1M = 1.5;

/** The recipe's noise bar: a re-run's min within 1.5x of the batch min. */
export const DEFAULT_NOISE_BAR = 1.5;

/** Untimed runs per bench file before the timed rounds (JIT, engine caches). */
export const BENCH_WARMUP_RUNS = 1;

/** Timed rounds per bench file; the per-kernel stats aggregate across them. */
export const BENCH_ROUNDS = 5;

/** One protocol line: std/bench's `summarize` shape, parsed. */
export interface BenchSample {
  name: string;
  batches: number;
  iters: number;
  minMs: number;
  medianMs: number;
}

/** One kernel's stats, aggregated across the run's timed rounds. */
export interface BenchKernelStats {
  name: string;
  /** The bench file the kernel came from (display path). */
  file: string;
  batches: number;
  iters: number;
  rounds: number;
  /** The fastest reading across rounds: the rounds' minimum of `min`. */
  bestMs: number;
  /** The robust center: the rounds' median of `median`. */
  medianMs: number;
  /** max/min of the rounds' `min` readings — the round-to-round spread. */
  spread: number;
}

/** What the runner refuses with, instead of a diagnostic code: a message. */
export class BenchRefusal extends Error {}

// -- the protocol -------------------------------------------------------------

/**
 * The protocol line's shape, std/bench's `summarize` exactly: the floats
 * accept the shortest-roundtrip forms a machine prints (plain and exponent,
 * signed). `NaN` and the infinities do not match — a run that produced one
 * has a malformed line, not a measurement.
 */
const BENCH_LINE_RE =
  /^(.+): batches=([0-9]+) iters=([0-9]+) min=(-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)ms median=(-?[0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)ms$/;

/** The token that marks a line as trying to speak the protocol. */
const PROTOCOL_MARKER = ": batches=";

/**
 * One stdout line, classified: a parsed sample, an ordinary line the runner
 * ignores, or a malformed protocol attempt (it carries the marker but does
 * not parse).
 */
export function parseBenchLine(line: string): BenchSample | "other" | "malformed" {
  if (!line.includes(PROTOCOL_MARKER)) return "other";
  const match = BENCH_LINE_RE.exec(line);
  if (match === null) return "malformed";
  const minMs = Number(match[4]!);
  const medianMs = Number(match[5]!);
  // std/bench's own law: every span is >= 0.0. A negative span is a broken
  // clock or a broken program, never a measurement.
  if (!Number.isFinite(minMs) || !Number.isFinite(medianMs) || minMs < 0 || medianMs < 0) {
    return "malformed";
  }
  return {
    name: match[1]!,
    batches: Number(match[2]!),
    iters: Number(match[3]!),
    minMs,
    medianMs,
  };
}

/** The exact refusal a malformed protocol line produces, file and line named. */
export function malformedLineMessage(file: string, lineNo: number, line: string): string {
  return (
    `error: ${file}:${lineNo}: malformed bench result line '${line}' — the protocol is ` +
    `std/bench's summarize shape 'name: batches=N iters=M min=Xms median=Yms' (one line per kernel, ` +
    `printed by the bench file's main)`
  );
}

/** The refusal for a kernel name one run's output states twice. */
export function duplicateKernelMessage(file: string, name: string): string {
  return `error: ${file}: kernel '${name}' is stated twice — a kernel name identifies one measurement`;
}

/**
 * The per-round law: every timed run speaks the same protocol the warm-up
 * spoke — the same kernel names in the same order, the same batch and
 * iteration counts. A run that changes its shape is a nondeterministic
 * program, not a measurement.
 */
export function roundShapeMessage(file: string, round: number, detail: string): string {
  return `error: ${file}: timed round ${round} does not repeat the warm-up's protocol shape (${detail})`;
}

// -- the aggregation ----------------------------------------------------------

/** The median of a non-empty array: the lower middle for an even length. */
export function medianOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[(sorted.length - 1) >> 1]!;
}

/** One kernel's rounds, aggregated: best, median, spread. */
export function aggregateKernel(
  name: string,
  file: string,
  samples: BenchSample[],
): BenchKernelStats {
  if (samples.length === 0) {
    throw new BenchRefusal(`kernel '${name}' has no timed rounds to aggregate`);
  }
  const mins = samples.map((s) => s.minMs);
  const medians = samples.map((s) => s.medianMs);
  const best = Math.min(...mins);
  const worst = Math.max(...mins);
  return {
    name,
    file,
    batches: samples[0]!.batches,
    iters: samples[0]!.iters,
    rounds: samples.length,
    bestMs: best,
    medianMs: medianOf(medians),
    spread: best > 0 ? worst / best : Infinity,
  };
}

// -- the gate -----------------------------------------------------------------

/** One quiet-gate reading: the calibration plus the load, and how it was got. */
export interface BenchGate {
  calibration: CalibrationReading;
  loadavg1m: number;
  /** `--force` was given: the gate's refusal is overridden, loudly. */
  forced: boolean;
  /** The reading came from RHO_BENCH_GATE_MOCK, not from the machine. */
  mocked: boolean;
}

/**
 * The pure gate decision, the lab's (lab/walls-retake.mjs) shape: proceed
 * only when the calibration kernel is inside the guard's band AND the
 * 1-minute load average sits under the recipe's bar.
 */
export function benchGateDecision(gate: BenchGate): { proceed: boolean; message?: string } {
  const loadOk = gate.loadavg1m < QUIET_LOADAVG_1M;
  if (gate.calibration.verdict === "healthy" && loadOk) return { proceed: true };
  return {
    proceed: false,
    message:
      `error: machine not quiet (calibration ${gate.calibration.ratio.toFixed(2)}x, load ${gate.loadavg1m.toFixed(2)})` +
      ` — the guard's band is ${CALIBRATION_LOAD_FACTOR.toFixed(2)}x (@play-rho/compiler/calibration, re-exported by wall-pins.ts)` +
      ` and the recipe's quiet bar is load < ${QUIET_LOADAVG_1M.toFixed(2)} (notes/wall-measurement-recipe.md);` +
      ` no numbers were reported (take the measurement on a quiet machine, or override with --force and say so when quoting)`,
  };
}

/**
 * The gate line the run prints first — the honest-measurement law's header:
 * every number the run goes on to report names the reading below it.
 */
export function renderGateLine(gate: BenchGate): string {
  let line =
    `gate: calibration ${gate.calibration.observedMs.toFixed(1)}ms vs reference ${gate.calibration.referenceMs.toFixed(1)}ms` +
    ` (${gate.calibration.ratio.toFixed(2)}x, ${gate.calibration.verdict}), load 1m ${gate.loadavg1m.toFixed(2)}` +
    ` (bar < ${QUIET_LOADAVG_1M.toFixed(2)})`;
  if (gate.mocked) {
    line += " — mocked gate (RHO_BENCH_GATE_MOCK): not a measurement";
  }
  if (gate.forced && gate.calibration.verdict !== "healthy") {
    line += " — FORCED by --force: numbers from a loaded machine are not a baseline";
  }
  return line;
}

/** The per-kernel suffix that names the gate the number rode in on. */
export function gateSuffix(gate: BenchGate): string {
  return `[calibration ${gate.calibration.ratio.toFixed(2)}x, load ${gate.loadavg1m.toFixed(2)}]`;
}

/**
 * The test seam for the gate, spelled as an environment variable so a
 * black-box test can pin both gate legs deterministically on any machine:
 * `RHO_BENCH_GATE_MOCK=<calibrationMs>/<load1m>` (e.g. `40/0.8` reads as a
 * 5x-loaded calibration and a quiet load; `8.0/0.5` reads healthy). A
 * mocked gate is never a measurement: the gate line says so, the record
 * carries `gate.mocked` and `quiet: false`, and a mocked run's numbers are
 * load-bearing only inside the gate's own tests.
 */
export function readMockGate(env: Record<string, string | undefined>, forced: boolean): BenchGate | undefined {
  const raw = env["RHO_BENCH_GATE_MOCK"];
  if (raw === undefined || raw === "") return undefined;
  const slash = raw.indexOf("/");
  if (slash < 0) {
    throw new BenchRefusal(
      `RHO_BENCH_GATE_MOCK must spell '<calibrationMs>/<load1m>' (e.g. '40/0.8'), found '${raw}'`,
    );
  }
  const calMs = Number(raw.slice(0, slash));
  const load = Number(raw.slice(slash + 1));
  if (!Number.isFinite(calMs) || calMs <= 0 || !Number.isFinite(load) || load < 0) {
    throw new BenchRefusal(
      `RHO_BENCH_GATE_MOCK must spell '<calibrationMs>/<load1m>' with a positive calibration and a non-negative load, found '${raw}'`,
    );
  }
  return { calibration: classifyCalibration(calMs), loadavg1m: load, forced, mocked: true };
}

// -- the baseline ---------------------------------------------------------------

/**
 * Where a record's quiet provenance sits: the walls-retake sidecar beside
 * it — `<record>.quiet.json` (the `.json` suffix replaced), the file a
 * quiet re-take writes next to a refreshed record. Its presence is the
 * only provenance the compare trusts.
 */
export function quietSidecarPath(recordPath: string): string {
  return recordPath.toLowerCase().endsWith(".json")
    ? recordPath.slice(0, recordPath.length - 5) + ".quiet.json"
    : recordPath + ".quiet.json";
}

/** What one kernel's baseline compare concluded. */
export interface BaselineVerdict {
  name: string;
  todayMs: number;
  baselineMs: number;
  ratio: number;
  verdict: "regression" | "improvement" | "within";
}

/**
 * The bench-set match law: the run's kernel names and the record's must be
 * the same set, else the compare is refused naming both sides.
 */
export function benchSetMismatch(
  todayNames: string[],
  baselineNames: string[],
): { missingInBaseline: string[]; notInBaseline: string[] } {
  const baseline = new Set(baselineNames);
  const today = new Set(todayNames);
  return {
    missingInBaseline: todayNames.filter((n) => !baseline.has(n)),
    notInBaseline: baselineNames.filter((n) => !today.has(n)),
  };
}

/**
 * One baseline record, read: the kernel numbers it carries, its noise bar
 * and where the bar came from. The reader knows two shapes — `rho bench`'s
 * own (`kernels.<name>.best_ms`) and the lab kernel records
 * (`kernels.<name>.rho_ms`) — and refuses anything else by name.
 */
export function readBaselineRecord(
  text: string,
  file: string,
): { kernels: Map<string, number>; names: string[]; noiseBar: number; barSource: string } {
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch (err) {
    throw new BenchRefusal(`'${file}' is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof record !== "object" || record === null || Array.isArray(record)) {
    throw new BenchRefusal(
      `'${file}' is not a results record (an object) — the baseline reader reads a 'rho bench --json' record (kernels.<name>.best_ms) or a lab kernel record (kernels.<name>.rho_ms)`,
    );
  }
  const kernelsNode = (record as Record<string, unknown>)["kernels"];
  if (typeof kernelsNode !== "object" || kernelsNode === null || Array.isArray(kernelsNode)) {
    throw new BenchRefusal(
      `'${file}' carries no kernels table — the baseline reader reads a 'rho bench --json' record (kernels.<name>.best_ms) or a lab kernel record (kernels.<name>.rho_ms)`,
    );
  }
  const kernels = new Map<string, number>();
  const names: string[] = [];
  for (const [name, entry] of Object.entries(kernelsNode as Record<string, unknown>)) {
    let value: number | undefined;
    if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
      const record0 = entry as Record<string, unknown>;
      if (typeof record0["best_ms"] === "number") value = record0["best_ms"];
      else if (typeof record0["rho_ms"] === "number") value = record0["rho_ms"];
    }
    if (value === undefined || !Number.isFinite(value) || value <= 0) {
      throw new BenchRefusal(
        `'${file}': kernel '${name}' carries no comparable wall number — the baseline reader reads a 'rho bench --json' record's kernels.<name>.best_ms or a lab kernel record's kernels.<name>.rho_ms`,
      );
    }
    kernels.set(name, value);
    names.push(name);
  }
  const rawBar = (record as Record<string, unknown>)["noise_bar"];
  if (typeof rawBar === "number" && Number.isFinite(rawBar) && rawBar > 1) {
    return { kernels, names, noiseBar: rawBar, barSource: `the record's noise_bar` };
  }
  return {
    kernels,
    names,
    noiseBar: DEFAULT_NOISE_BAR,
    barSource: `the recipe's default ${DEFAULT_NOISE_BAR.toFixed(2)}x (the record carries no noise_bar)`,
  };
}

/**
 * The compare: the run's best against the record's number per kernel, judged
 * by the noise bar. A regression is past the bar; an improvement is past
 * its reciprocal (reported, never failed on); everything else is within.
 */
export function compareWithBaseline(
  stats: BenchKernelStats[],
  baseline: Map<string, number>,
  noiseBar: number,
): BaselineVerdict[] {
  return stats.map((s) => {
    const base = baseline.get(s.name)!;
    const ratio = s.bestMs / base;
    const verdict: BaselineVerdict["verdict"] =
      ratio > noiseBar ? "regression" : ratio < 1 / noiseBar ? "improvement" : "within";
    return { name: s.name, todayMs: s.bestMs, baselineMs: base, ratio, verdict };
  });
}

/** The regression verdict's line, kernel and delta named. */
export function regressionLine(v: BaselineVerdict, noiseBar: number, suffix: string): string {
  return (
    `  REGRESSION ${v.name}: best ${fmtMs(v.todayMs)} vs baseline ${fmtMs(v.baselineMs)}` +
    ` (${v.ratio.toFixed(2)}x > bar ${noiseBar.toFixed(2)}x) ${suffix}`
  );
}

/** The improvement and within-bar lines (an improvement prints; never fails). */
export function baselineLine(v: BaselineVerdict, noiseBar: number, suffix: string): string {
  if (v.verdict === "improvement") {
    return (
      `  improved ${v.name}: best ${fmtMs(v.todayMs)} vs baseline ${fmtMs(v.baselineMs)}` +
      ` (${v.ratio.toFixed(2)}x — the bar gates regressions only) ${suffix}`
    );
  }
  return (
    `  ${v.name}: best ${fmtMs(v.todayMs)} vs baseline ${fmtMs(v.baselineMs)}` +
    ` (${v.ratio.toFixed(2)}x <= bar ${noiseBar.toFixed(2)}x) ${suffix}`
  );
}

/** Milliseconds, one decimal-ish: three decimals under 1ms, two otherwise. */
export function fmtMs(ms: number): string {
  return `${ms < 1 ? ms.toFixed(3) : ms.toFixed(2)}ms`;
}

// -- the record -----------------------------------------------------------------

/** The machine block every record carries, in the lab records' shape. */
export function machineBlock(): {
  node: string;
  v8: string | undefined;
  cpu: string | undefined;
  os: string;
  load_1m: number;
  load_15m: number;
} {
  const cpuList = cpus();
  return {
    node: process.version,
    v8: process.versions.v8,
    cpu: cpuList.length > 0 ? cpuList[0]!.model : undefined,
    os: `${platform()} ${arch()} ${release()}`,
    load_1m: loadavg()[0]!,
    load_15m: loadavg()[2]!,
  };
}

/**
 * The record `rho bench --json` writes — the shape `--baseline` reads back
 * and the shape the walls ledger's classifier reads (the timing keys carry
 * ms). A record committed under `lab/results/` needs its walls-ledger row
 * like any other member of the family.
 */
export function buildBenchRecord(args: {
  gate: BenchGate;
  files: string[];
  kernels: BenchKernelStats[];
  rhoVersion: string;
  takenAt: string;
  /** One start-up row per bench file: the time-to-first-result columns. */
  startup?: Array<{ file: string; engine: string; instantiate_ms: number; first_call_ms: number }>;
}): Record<string, unknown> {
  const machine = machineBlock();
  const kernels: Record<string, unknown> = {};
  for (const k of args.kernels) {
    kernels[k.name] = {
      file: k.file,
      batches: k.batches,
      iters: k.iters,
      rounds: k.rounds,
      best_ms: k.bestMs,
      median_ms: k.medianMs,
      spread: Number.isFinite(k.spread) ? k.spread : null,
    };
  }
  const startup: Record<string, unknown> = {};
  if (args.startup !== undefined) {
    for (const row of args.startup) {
      startup[row.file] = {
        engine: row.engine,
        instantiate_ms: Number.isFinite(row.instantiate_ms) ? row.instantiate_ms : null,
        first_call_ms: Number.isFinite(row.first_call_ms) ? row.first_call_ms : null,
      };
    }
  }
  return {
    date: args.takenAt,
    harness: "rho bench",
    rho: args.rhoVersion,
    machine,
    method:
      `one warm-up run then ${BENCH_ROUNDS} timed rounds per .bench.rho file; the program speaks std/bench's ` +
      `summarize line per kernel (name: batches=N iters=M min=Xms median=Yms) and the runner holds, per kernel, ` +
      `best_ms (the rounds' minimum of the line's min), median_ms (the rounds' median of the line's median) and ` +
      `spread (max/min of the rounds' mins); per file the startup table holds the time-to-first-result columns ` +
      `(instantiate_ms: the warm-up run's instantiation from nothing; first_call_ms: that run's first main() call, ` +
      `the first result) with the engine named; every reported number names the run's calibration and load ` +
      `(notes/wall-measurement-recipe.md)`,
    gate: {
      calibration: {
        observedMs: args.gate.calibration.observedMs,
        referenceMs: args.gate.calibration.referenceMs,
        ratio: args.gate.calibration.ratio,
        verdict: args.gate.calibration.verdict,
        loadFactor: CALIBRATION_LOAD_FACTOR,
      },
      load_1m: args.gate.loadavg1m,
      quiet_bar: QUIET_LOADAVG_1M,
      forced: args.gate.forced,
      mocked: args.gate.mocked,
    },
    noise_bar: DEFAULT_NOISE_BAR,
    // Quiet means the gate's own readings were quiet-window readings: the
    // calibration healthy, the load under the bar, nothing mocked. --force
    // only overrides when the gate refused, so it never makes a quiet
    // record; a mocked gate is never one.
    quiet:
      !args.gate.mocked &&
      args.gate.calibration.verdict === "healthy" &&
      args.gate.loadavg1m < QUIET_LOADAVG_1M,
    files: args.files,
    startup,
    kernels,
  };
}
