#!/usr/bin/env node
/**
 * The compile-time A/B harness: the pipeline's compile time judged within a
 * stated margin over the oir-parity corpus selection, the margin a number
 * the optimization record carries, with the per-program worst named
 * (spec/internals/optimization-ir.md, "The compile-time margin" — the
 * quiet-window retake that re-states the margin).
 *
 * THE COMPARISON CLASS — stated here because the harness must never dress
 * a cross-day ratio up as an A/B. The legacy pipeline is gone (the flip
 * left one optimizer, on the structured-SSA substrate), so there is no
 * live legacy side to race; the only honest comparison is THIS tree's
 * compile walls against the RECORDED legacy-oracle face
 * (lab/results/oir-parity-2026-12-29-pre-flip-green.json — `legacy_ms` per
 * (label, simd) row, 53432ms over 1020 program×axis compiles, recorded
 * 2026-12-28 on a different day under a heavier load than any quiet
 * window). A loaded-machine reading of the same era (73.9s whole-corpus,
 * 1.384x) judges nothing — different day, different load. Every output of
 * this harness (the banner, the summary line, the record's `method` block)
 * names that class: cross-day face at comparable calibration, never a
 * same-machine A/B. The ratio is advisory until the quiet-window take
 * names the margin in the optimization record.
 *
 * WHAT IT MEASURES. Each corpus entry (the differentialCorpus() selection
 * oir-parity.mjs exports — every entry already bakes its own opt level) is
 * compiled at the default build — no extra options, so the SIMD surface is
 * the default one — once per round, wall-clocked around the compileProject
 * call alone. `--axes on,off` widens to the face's full two-axis class
 * (per-program wall = the sum over the axes each round, the same
 * accumulation the face's own compile-time line used). The corpus is
 * walked in its stable order every round (interleaved rounds), and a
 * program's wall is the MIN across rounds: parallel load only ever
 * inflates a reading, so the min is the load-robust estimator the same way
 * calibration.ts's min-of-reps is.
 *
 * THE GATE — machine-fit or machine-loaded-skip, a named skip never a
 * fake number. Before any measurement, three signals (the calibration.ts
 * + load-gate.mjs + walls-retake.mjs pattern, tuned for a measurement
 * rather than an assertion):
 *
 * - the fixed-kernel clock calibration
 *   (packages/compiler/dist/src/calibration.js — the one source of truth):
 *   a uniformly slow machine skips with the observed ratio named. This is
 *   a calibration-class guard; no flag forces past it.
 * - the COMPILE KERNEL: a fixed benchmark module compiled COMPILE_KERNEL_REPS
 *   times after warm-up reps, the min taken — the compile-time twin of the
 *   xorshift kernel, catching load shapes a clock-only kernel cannot see
 *   (GC pressure, memory-band contention) because the work it times is the
 *   work the harness measures. Its min must sit within
 *   COMPILE_KERNEL_LOAD_FACTOR of its pinned quiet anchor
 *   (COMPILE_KERNEL_REFERENCE_MS — date, machine class and node recorded
 *   beside the constant, re-measured the same way CALIBRATION_REFERENCE_MS
 *   is when the machine class moves), and its median-vs-min spread must
 *   stay under CHURN_FACTOR (wall-pins.ts's churn probe, guard 2's shape).
 * - the recipe's quiet bar (lab/notes/wall-measurement-recipe.md): the
 *   1-minute load average under 1.5 — the walls-retake bar, deliberately
 *   stricter than the load gate's saturation bar, because this harness
 *   takes numbers, it does not merely survive.
 *
 * Mid-run the gate re-reads before every round after the first and once
 * after the last (the recipe's "stay there for the whole run"; the
 * walls-retake shape): a machine that went loud stops taking numbers.
 * Rounds completed while the gate held stand; if the final re-read fails,
 * the run judges nothing (the last round ran at least partly loaded and a
 * min over its rounds is not clean) — the readings still print, labeled
 * informational, and nothing is written. Verdicts:
 *
 *   machine-fit          — the gate held at the start, at every round
 *                          boundary and at the final re-read (an early stop
 *                          before a LATER round still fits: the completed
 *                          rounds are the quiet window, and the record
 *                          names it)
 *   machine-loaded-skip  — the gate refused at the start, before any round
 *                          completed, or at the final re-read; exit 2, the
 *                          record is not written
 *
 * THE LOADED WINDOW — an explicit operator override, the tree's
 * RHO_WALLPINS=1 precedent (force past the churn probe, never past the
 * calibration). `--loaded-window` forces past ONLY the load-shaped
 * refusals — the compile kernel's ratio and churn checks and the
 * 1-minute load bar, at the start and at every re-read (boundaries
 * record their readings and never stop the run) — because the
 * interleaved min-of-rounds form is the honest-under-load estimator:
 * parallel load only ever inflates a reading, so the min rides the
 * quietest round the window offered. The clock calibration stays
 * no-flag-forces-past. A loaded take names itself: the record carries
 * `window: "loaded-window"` with every gate reading (start, boundaries,
 * final), and its ratio rides advisory.
 *
 * A compile that does not succeed is a red line and fails the run
 * (exit 1) — the margin is stated over a corpus that compiles, never over
 * a subset chosen by failures.
 *
 * OUTPUT. A banner carrying the comparison class, the gate's readings, one
 * line per round, the per-program table (per-round walls, min, the joined
 * legacy wall, the ratio, worst first), and a summary line naming the
 * whole-corpus margin and the per-program worst. `--out <path>` writes the
 * record (machine-fit runs only) in the lab/results schema: date, what,
 * adr, runner, method (the flat protocol string the sibling records carry —
 * rounds, estimator, what is timed), method_detail (the structured block:
 * comparison class, estimator, axes, rounds, gate, exclusions), machine,
 * gate, face, corpus, margin, programs.
 *
 * COMMANDS.
 *
 *   node lab/compiletime-ab.mjs --gate                  # the gate alone; exit 0 fit, 2 skip
 *   node lab/compiletime-ab.mjs --programs 20           # a stride sample pilot
 *   node lab/compiletime-ab.mjs                         # the whole corpus, 3 rounds
 *   node lab/compiletime-ab.mjs --out lab/results/compiletime-ab-<date>.json
 *                                                       # the quiet-window take
 *   node lab/compiletime-ab.mjs --loaded-window --out lab/results/compiletime-ab-<date>.json
 *                                                       # the loaded-window take (the override law above)
 *
 * The quiet-window take runs ALONE under the memory-bounded runner with
 * its budget named in advance, after a build, on a machine that passes
 * --gate:
 *
 *   python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 --timeout 900 -- \
 *     node lab/compiletime-ab.mjs --out lab/results/compiletime-ab-<date>.json
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { performance } from "node:perf_hooks";
import {
  CALIBRATION_LOAD_FACTOR,
  calibrationReading,
} from "../packages/compiler/dist/src/calibration.js";
import { compileProject } from "../packages/compiler/dist/src/index.js";
import { differentialCorpus } from "../tools/oir-parity.mjs";
import { diskResolver, stdScopes } from "../tools/import-resolver.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** The recorded legacy-oracle face the margin joins against. */
const DEFAULT_FACE = "lab/results/oir-parity-2026-12-29-pre-flip-green.json";

/**
 * The recipe's quiet bar (lab/notes/wall-measurement-recipe.md): the
 * 1-minute load average must sit under 1.5 for the whole run — the same
 * bar lab/walls-retake.mjs gates its rows with, exported there as
 * QUIET_LOADAVG_1M. Deliberately not load-gate.mjs's saturation bar: that
 * gate keeps spawn storms off a dead machine, this one keeps walls off a
 * biased clock.
 */
const QUIET_LOADAVG_1M = 1.5;

/** Median-vs-min spread that counts as churn (wall-pins.ts's CHURN_FACTOR). */
const CHURN_FACTOR = 1.5;

/** Warm-up compiles before the timed compile-kernel reps (JIT tier-up). */
const COMPILE_KERNEL_WARM_REPS = 2;

/** Timed compile-kernel reps; the min is the load-robust estimator. */
const COMPILE_KERNEL_REPS = 5;

/**
 * Quiet anchor for the compile kernel: the min-of-5 compile wall of the
 * fixed module below on the reference machine with nothing else running.
 * Pinned 2026-12-30 on the same Apple M-series 12-core class the
 * calibration anchor names (Node v26.15.0, darwin), off the quiet-window
 * gate read that opened the margin's take: min 7.0ms with the gate at
 * calibration 0.87x healthy and load 1m 1.27 under the 1.5 bar. The same
 * contract as CALIBRATION_REFERENCE_MS: the date and machine class are
 * part of the constant, and a moved machine class re-measures this one
 * line.
 */
const COMPILE_KERNEL_REFERENCE_MS = 7.0;

/**
 * The compile kernel's guard factor against its anchor: strictly over it,
 * compiles are uniformly slow right now and the run skips. 1.5x — the
 * churn factor's band, chosen because the compile kernel's job here is
 * stricter than the wall pins': a measurement must refuse a window an
 * assertion pin might ride through, and the refusal is free (the operator
 * reruns in a quiet window). Boundary: strictly greater skips; exactly at
 * it is healthy.
 */
const COMPILE_KERNEL_LOAD_FACTOR = 1.5;

/**
 * The fixed benchmark module the compile kernel times: one loop feeding an
 * array, a second loop walking it with a branch, two prints — small enough
 * for five reps to stay cheap, wide enough to cross parse, check, lower
 * and the optimizing passes so the timed work is the work the corpus's
 * compiles do. Fixed bytes: a changed kernel cannot be compared against
 * the pinned anchor honestly.
 */
const COMPILE_KERNEL_SOURCE = `fn main() -> i32 {
  let mut acc = 0;
  let mut xs: Array[i32] = Array.new(64, 0);
  let mut i = 0;
  while i < 64 {
    xs.set(i, (i * 7 + 3) % 97);
    i += 1;
  }
  let mut j = 0;
  while j < 64 {
    let v = xs.get(j);
    if v % 2 == 0 {
      acc += v;
    } else {
      acc -= v;
    }
    j += 1;
  }
  print(acc);
  print(xs.len());
  0
}`;

/** One compile of the fixed kernel module, the corpus's standalone plumbing. */
function compileKernelOnce() {
  return compileProject(COMPILE_KERNEL_SOURCE, {
    path: join(ROOT, "lab", ".compiletime-ab-kernel.rho"),
    modulePath: "ctab/compile-kernel",
    scopes: stdScopes(),
    resolve: diskResolver(),
  });
}

/**
 * One compile-kernel reading: warm the JIT, time COMPILE_KERNEL_REPS
 * compiles, classify the min against the pinned anchor and the
 * median-vs-min spread against the churn factor. A compile that fails here
 * throws — the harness cannot measure on a tree whose fixed module does
 * not compile.
 */
function compileKernelReading() {
  for (let i = 0; i < COMPILE_KERNEL_WARM_REPS; i++) {
    const r = compileKernelOnce();
    if (r.result.ok !== true) throw new Error(`the compile kernel module failed to compile: ${JSON.stringify(r.result.diagnostics ?? []).slice(0, 400)}`);
  }
  const reads = [];
  for (let i = 0; i < COMPILE_KERNEL_REPS; i++) {
    const t0 = performance.now();
    const r = compileKernelOnce();
    const dt = performance.now() - t0;
    if (r.result.ok !== true) throw new Error(`the compile kernel module failed to compile: ${JSON.stringify(r.result.diagnostics ?? []).slice(0, 400)}`);
    reads.push(dt);
  }
  const sorted = [...reads].sort((a, b) => a - b);
  const min = sorted[0];
  const median = sorted[sorted.length >> 1];
  return {
    minMs: min,
    medianMs: median,
    reads,
    churning: median > min * CHURN_FACTOR,
    ratio: min / COMPILE_KERNEL_REFERENCE_MS,
    referenceMs: COMPILE_KERNEL_REFERENCE_MS,
  };
}

/**
 * The full gate reading: clock calibration, compile kernel, 1-minute load
 * average. Cheap on purpose (a few kernel reps and seven small compiles) —
 * every round boundary pays it.
 */
function gateReadings() {
  return {
    kernel: calibrationReading(),
    compileKernel: compileKernelReading(),
    loadavg1m: os.loadavg()[0],
  };
}

/**
 * Whether a gate reading sits outside its quiet band on a load-shaped
 * signal (the compile kernel's ratio or churn, the 1-minute load bar) —
 * the classification the loaded-window verdict and the record's
 * out_of_band fields read. The clock calibration is not load-shaped and
 * never appears here.
 */
function loadShapeOutOfBand({ compileKernel, loadavg1m }) {
  return compileKernel.ratio > COMPILE_KERNEL_LOAD_FACTOR || compileKernel.churning || loadavg1m >= QUIET_LOADAVG_1M;
}

/**
 * The pure gate decision — no wall clock inside, so tests can drive it
 * with synthetic readings. Returns false when the machine may run,
 * otherwise the named skip reason (the reason carries every reading, the
 * bar and the remedy, the load-gate.mjs shape). The clock calibration is
 * a calibration-class guard no flag forces past; the load-shaped
 * refusals (compile kernel ratio/churn, the load bar) are suppressed
 * under the --loaded-window operator override, whose law the header
 * names — the readings stay recorded and the loaded take names itself.
 */
export function gateDecision({ kernel, compileKernel, loadavg1m }, { loadedWindow = false } = {}) {
  if (kernel.verdict !== "healthy") {
    return (
      `machine uniformly slow (calibration kernel ${kernel.observedMs.toFixed(1)}ms vs its quiet reference ${kernel.referenceMs.toFixed(1)}ms — ${kernel.ratio.toFixed(1)}x, guard factor ${CALIBRATION_LOAD_FACTOR}x)` +
      ` — the compile walls would ride a misbiased clock, so the run skips rather than take a fake number (no flag forces past this guard; if this machine class is genuinely slower, re-measure CALIBRATION_REFERENCE_MS in packages/compiler/src/calibration.ts)`
    );
  }
  if (!loadedWindow && compileKernel.ratio > COMPILE_KERNEL_LOAD_FACTOR) {
    return (
      `compiles uniformly slow (compile kernel min ${compileKernel.minMs.toFixed(1)}ms vs its pinned quiet anchor ${compileKernel.referenceMs.toFixed(1)}ms — ${compileKernel.ratio.toFixed(2)}x, guard factor ${COMPILE_KERNEL_LOAD_FACTOR}x)` +
      ` — the work being measured is itself slowed, so the run skips rather than take a fake number (if this machine class is genuinely slower, re-measure COMPILE_KERNEL_REFERENCE_MS in lab/compiletime-ab.mjs)`
    );
  }
  if (!loadedWindow && compileKernel.churning) {
    return (
      `compile times churning (compile kernel median ${compileKernel.medianMs.toFixed(1)}ms vs its own min ${compileKernel.minMs.toFixed(1)}ms over ${COMPILE_KERNEL_REPS} reps)` +
      ` — visible parallel load with no calibration signature yet; the run skips rather than take loaded walls`
    );
  }
  if (!loadedWindow && loadavg1m >= QUIET_LOADAVG_1M) {
    return (
      `machine not quiet (1-minute load average ${loadavg1m.toFixed(2)} over the recipe's bar ${QUIET_LOADAVG_1M.toFixed(2)})` +
      ` — the margin is read only off a quiet window (lab/notes/wall-measurement-recipe.md); the run skips rather than take loaded walls, rerun it when the machine is quiet`
    );
  }
  return false;
}

/** The joined legacy wall over every requested axis, the count the method names. */
function joinedLegacyMs(face, entries, axes) {
  return entries.reduce((s, e) => s + axes.reduce((t, a) => t + (face.walls.get(`${e.label}|${a}`) ?? 0), 0), 0);
}

/** The comparison-class string the banner, the summary and the record carry. */
function methodString(face, joinedAxis, joinedCount, joinedLegacyMs) {
  return (
    `COMPARISON CLASS — cross-day face, never an A/B: the legacy pipeline is gone (the flip left one optimizer on the structured-SSA substrate), so no live legacy side exists to race. ` +
    `This run measured THIS tree's compile walls over the oir-parity corpus selection at the default build (each entry's own baked opt level, no extra options) and joined them per label against the RECORDED legacy-oracle face ` +
    `(${face.path}: legacy_ms per (label, simd), ${face.legacyTotalMs ?? "n/a"}ms over ${face.compared ?? "n/a"} program×axis compiles, recorded ${face.date} under a heavier load than any quiet window — loadavg ${(face.loadavgStart ?? []).map((x) => x.toFixed(1)).join("/")} -> ${(face.loadavgEnd ?? []).map((x) => x.toFixed(1)).join("/")} on ${face.cpus ?? "n/a"} cpus). ` +
    `The joined subset is the face's ${joinedAxis} rows: ${joinedCount} programs, ${joinedLegacyMs}ms. ` +
    `A loaded-machine reading of the same era (73.9s whole-corpus, 1.384x) judges nothing — different day, different load. ` +
    `The ratio this run states is advisory until the quiet-window take names the margin in the optimization record; it must never be quoted as a same-machine A/B.`
  );
}

/**
 * The record's flat `method` string — the sibling records' shape (one
 * string naming the rounds, the estimator and what is timed); the
 * structured block rides `method_detail`.
 */
function methodProtocolString(rounds, entryCount, axes, face, loadedWindow = false) {
  return (
    `${rounds} interleaved rounds over the oir-parity corpus selection walked in its stable order (${entryCount} entries, axes ${axes.join("+")}, each at its own baked opt level, the default build otherwise), the timed window the whole compile call — the same window the recorded face's legacy_ms walls were timed over; ` +
    `a program's wall is the min across completed rounds of its per-round axis sum (parallel load only ever inflates a reading, so the min is the load-robust estimator), the per-program worst named beside the whole-corpus ratio; ` +
    `the ratio is a cross-day join against the RECORDED legacy-oracle face ${face.path} — comparable calibration, never a same-machine A/B (the legacy pipeline is gone; no live legacy side exists to race); ` +
    `the gate (clock calibration, compile kernel min-of-${COMPILE_KERNEL_REPS} within ${COMPILE_KERNEL_LOAD_FACTOR}x of its pinned quiet anchor and churn-probed, 1-minute load < ${QUIET_LOADAVG_1M}) re-read before every round after the first and after the last` +
    (loadedWindow
      ? `; the take rode a loaded window under the --loaded-window operator override — the load-shaped refusals (compile kernel ratio/churn, 1-minute load bar) forced past at the start and at every re-read, boundaries recorded and never stopping, the clock calibration staying no-flag-forces-past`
      : "") +
    `; compile failures red the run`
  );
}

/** Parse the face file into the join map plus the context the method names. */
function loadFace(path) {
  const raw = JSON.parse(readFileSync(path, "utf8"));
  const walls = new Map();
  for (const v of raw.verdicts ?? []) {
    if (v.legacy_ms === undefined) continue;
    walls.set(`${v.label}|${v.simd}`, v.legacy_ms);
  }
  const ab = raw.compile_ab ?? {};
  return {
    path,
    walls,
    legacyTotalMs: ab.legacyTotalMs ?? null,
    compared: ab.compared ?? null,
    date: raw.date ?? "unknown",
    cpus: raw.machine?.cpus ?? null,
    loadavgStart: raw.machine?.loadavg_start ?? [],
    loadavgEnd: raw.machine?.loadavg_end ?? [],
  };
}

/** One corpus entry compiled once, wall-clocked; a throw is a red reading. */
function timedCompile(entry, extra) {
  const t0 = performance.now();
  try {
    const compiled = entry.compile(extra);
    return { ok: compiled.ok === true, ms: performance.now() - t0, diagnostics: compiled.diagnostics ?? [] };
  } catch (err) {
    return { ok: false, ms: performance.now() - t0, diagnostics: [{ message: String(err?.message ?? err) }] };
  }
}

/** The stride sample: every Nth entry of the (filtered) corpus, stable. */
function strideSample(entries, count) {
  if (count >= entries.length) return entries;
  const step = entries.length / count;
  const picked = [];
  for (let i = 0; i < count; i++) picked.push(entries[Math.floor(i * step)]);
  return picked;
}

/** Fixed-width table helpers. */
function padEnd(s, w) {
  return s.length >= w ? s : s + " ".repeat(w - s.length);
}
function padStart(s, w) {
  return s.length >= w ? s : " ".repeat(w - s.length) + s;
}

async function main() {
  const argv = process.argv.slice(2);
  let rounds = 3;
  let programCount;
  let filter;
  let outPath;
  let facePath = join(ROOT, DEFAULT_FACE);
  let gateOnly = false;
  let loadedWindow = false;
  let axes = ["on"];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--gate") gateOnly = true;
    else if (arg === "--loaded-window") loadedWindow = true;
    else if (arg === "--rounds") rounds = Number(argv[++i]);
    else if (arg === "--programs") programCount = Number(argv[++i]);
    else if (arg === "--filter") filter = argv[++i];
    else if (arg === "--out") outPath = argv[++i];
    else if (arg === "--face") facePath = argv[++i];
    else if (arg === "--axes") axes = argv[++i].split(",").map((s) => s.trim());
    else {
      console.error(`compiletime-ab: unknown argument ${arg}`);
      process.exit(2);
    }
  }
  if (axes.some((a) => a !== "on" && a !== "off")) {
    console.error("compiletime-ab: --axes takes comma-separated `on`/`off`");
    process.exit(2);
  }
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 20) {
    console.error("compiletime-ab: --rounds takes an integer 1..20");
    process.exit(2);
  }
  if (programCount !== undefined && (!Number.isInteger(programCount) || programCount < 1)) {
    console.error("compiletime-ab: --programs takes a positive integer");
    process.exit(2);
  }
  /** The off axis passes the same build shape oir-parity's axis runner passes. */
  const axisExtra = (axis) => (axis === "off" ? { build: { features: [] } } : undefined);

  // The gate. A refusal is a named skip: nothing measured, nothing written,
  // exit 2 — the walls-retake refusal law. A compile kernel that cannot
  // compile its fixed module is a red line, not a measurement.
  let gate;
  try {
    gate = gateReadings();
  } catch (err) {
    console.error(`compiletime-ab: the compile kernel failed — ${String(err?.message ?? err).slice(0, 300)}`);
    return 1;
  }
  let skip = gateDecision(gate, { loadedWindow });
  console.log(
    `gate: calibration kernel ${gate.kernel.observedMs.toFixed(1)}ms (${gate.kernel.ratio.toFixed(2)}x, ${gate.kernel.verdict}), ` +
      `compile kernel min ${gate.compileKernel.minMs.toFixed(1)}ms of ${gate.compileKernel.reads.map((r) => r.toFixed(0)).join("/")} vs anchor ${gate.compileKernel.referenceMs.toFixed(1)}ms (${gate.compileKernel.ratio.toFixed(2)}x${gate.compileKernel.churning ? ", CHURNING" : ""}), ` +
      `load 1m ${gate.loadavg1m.toFixed(2)} (bar ${QUIET_LOADAVG_1M.toFixed(2)})${loadedWindow ? " — the --loaded-window override rides" : ""}`,
  );
  if (skip !== false) {
    console.log(`verdict: machine-loaded-skip — ${skip}`);
    return 2;
  }
  /** The gate's start readings, carried verbatim into the record. */
  const startGate = gate;
  if (gateOnly) {
    console.log(loadedWindow
      ? "verdict: machine-fit — the --loaded-window gate read alone took no measurement and wrote nothing (the load-shaped refusals are overridden; the readings above ride)"
      : "verdict: machine-fit — the gate alone took no measurement and wrote nothing");
    return 0;
  }

  // The corpus selection and the face join.
  const face = loadFace(facePath);
  const all = differentialCorpus();
  const selected = strideSample(filter ? all.filter((p) => p.label.includes(filter)) : all, programCount ?? all.length);
  const unmatched = selected.filter((e) => !face.walls.has(`${e.label}|${axes[0]}`)).map((e) => e.label);
  const matched = selected.filter((e) => face.walls.has(`${e.label}|${axes[0]}`));

  console.log(`corpus: ${selected.length} of ${all.length} entries${filter ? ` (filter "${filter}")` : ""}${programCount ? ` (stride sample ${programCount})` : ""}, ${matched.length} joined to the recorded face${unmatched.length > 0 ? `, ${unmatched.length} without a recorded wall ride unjoined` : ""}, axes ${axes.join("+")}, ${rounds} rounds requested`);
  const joinedLegacyTotal = joinedLegacyMs(face, matched, axes);
  console.log(methodString(face, axes.join("+"), matched.length, joinedLegacyTotal));

  // The interleaved rounds. Before every round after the first the gate
  // re-reads; a machine that went loud stops taking numbers (the recipe's
  // "stay there for the whole run"), and the completed quiet rounds stand.
  /** per label -> per axis -> [roundMs, ...] */
  const readings = new Map();
  for (const entry of selected) readings.set(entry.label, Object.fromEntries(axes.map((a) => [a, []])));
  const compileErrors = [];
  const boundaryGates = [];
  let stoppedBeforeRound;
  let started = performance.now();
  for (let round = 1; round <= rounds; round++) {
    if (round > 1) {
      gate = gateReadings();
      skip = gateDecision(gate, { loadedWindow });
      boundaryGates.push({ beforeRound: round, kernelRatio: gate.kernel.ratio, compileKernelMinMs: gate.compileKernel.minMs, compileKernelRatio: gate.compileKernel.ratio, compileKernelChurning: gate.compileKernel.churning, loadavg1m: gate.loadavg1m, outOfBand: loadShapeOutOfBand(gate), skipped: skip === false ? undefined : skip });
      if (skip !== false && !loadedWindow) {
        stoppedBeforeRound = round;
        console.log(`stopping before round ${round}: ${skip}`);
        break;
      }
    }
    const tRound = performance.now();
    let roundMs = 0;
    for (const entry of selected) {
      for (const axis of axes) {
        const reading = timedCompile(entry, axisExtra(axis));
        readings.get(entry.label)[axis].push(reading.ms);
        roundMs += reading.ms;
        if (!reading.ok) compileErrors.push({ label: entry.label, axis, round, diagnostics: reading.diagnostics });
      }
    }
    console.log(`round ${round}/${rounds}: ${roundMs.toFixed(0)}ms over ${selected.length} entries x ${axes.length} axes, load 1m ${os.loadavg()[0].toFixed(2)} — ${(performance.now() - tRound).toFixed(0)}ms wall`);
  }

  // The final re-read: in the quiet form the last round ran at least
  // partly loaded if this fails, so the run judges nothing even though
  // rounds completed; under the loaded-window override the reading is
  // recorded and the loaded take names itself.
  gate = gateReadings();
  skip = gateDecision(gate, { loadedWindow });
  const finalGate = { kernelRatio: gate.kernel.ratio, compileKernelMinMs: gate.compileKernel.minMs, compileKernelRatio: gate.compileKernel.ratio, compileKernelChurning: gate.compileKernel.churning, loadavg1m: gate.loadavg1m, outOfBand: loadShapeOutOfBand(gate), skipped: skip === false ? undefined : skip };
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  const roundsCompleted = stoppedBeforeRound === undefined ? rounds : stoppedBeforeRound - 1;

  // The per-program table: min across rounds per axis, the per-program wall
  // the sum over the axes, worst first among the joined rows.
  const rows = [];
  for (const entry of selected) {
    const perAxis = {};
    for (const axis of axes) {
      const rs = readings.get(entry.label)[axis].slice(0, roundsCompleted);
      perAxis[axis] = rs;
    }
    const wall = axes.reduce((s, a) => s + Math.min(...perAxis[a]), 0);
    const legacy = axes.reduce((s, a) => s + (face.walls.get(`${entry.label}|${a}`) ?? 0), 0);
    rows.push({
      label: entry.label,
      perAxis,
      wallMs: wall,
      legacyMs: legacy,
      joined: face.walls.has(`${entry.label}|${axes[0]}`),
      ratio: face.walls.has(`${entry.label}|${axes[0]}`) && legacy > 0 ? wall / legacy : undefined,
    });
  }
  rows.sort((a, b) => (b.ratio ?? -1) - (a.ratio ?? -1));

  const labelWidth = Math.min(52, Math.max(...rows.map((r) => r.label.length)));
  const header =
    padEnd("label", labelWidth) + "  " +
    padStart("min", 8) + "  " +
    padStart("med", 8) + "  " +
    padEnd("rounds (ms)", Math.max(12, 4 * roundsCompleted - 1)) + "  " +
    padStart("legacy", 8) + "  " +
    padStart("ratio", 7);
  const line = (r) =>
    padEnd(r.label.length > labelWidth ? r.label.slice(0, labelWidth - 1) + "…" : r.label, labelWidth) + "  " +
    padStart(r.wallMs.toFixed(0), 8) + "  " +
    padStart((axes.reduce((s, a) => s + [...r.perAxis[a]].sort((x, y) => x - y)[Math.floor(roundsCompleted / 2)], 0)).toFixed(0), 8) + "  " +
    padEnd(axes.map((a) => r.perAxis[a].map((v) => v.toFixed(0)).join("/")).join("|"), Math.max(12, 4 * roundsCompleted - 1)) + "  " +
    padStart(r.joined ? r.legacyMs.toFixed(0) : "-", 8) + "  " +
    padStart(r.ratio === undefined ? "-" : `${r.ratio.toFixed(3)}x`, 7);

  if (compileErrors.length > 0) {
    console.log(`\nRED — ${compileErrors.length} compile failure(s); the margin is stated over a corpus that compiles, never over a subset chosen by failures:`);
    for (const e of compileErrors.slice(0, 20)) {
      console.log(`  COMPILE ${e.label} [${e.axis}/round ${e.round}] ${JSON.stringify(e.diagnostics).slice(0, 300)}`);
    }
    return 1;
  }

  if (skip !== false && !loadedWindow) {
    // Load arrived before the final re-read: the last round is suspect, a
    // min over these rounds is not clean, so the run judges nothing. The
    // readings print labeled informational; nothing is written.
    console.log(`\nverdict: machine-loaded-skip — load arrived during the run (final re-read: ${skip})`);
    if (roundsCompleted === 0) {
      console.log(`no round completed while the gate held — there are no readings to show; run took ${seconds}s; nothing was written`);
      return 2;
    }
    console.log(`informational only — these readings judge nothing:`);
    console.log(header);
    for (const r of rows) console.log(line(r));
    console.log(`run took ${seconds}s; nothing was written`);
    return 2;
  }

  const joined = rows.filter((r) => r.ratio !== undefined);
  const unjoined = rows.filter((r) => r.ratio === undefined);
  if (joined.length === 0) {
    console.log(`\nRED — no selected entry joined to the recorded face (${face.path}); the filter names nothing the face recorded, so no margin can be stated`);
    return 1;
  }
  const thisTreeTotalMs = joined.reduce((s, r) => s + r.wallMs, 0);
  const legacyJoinedTotalMs = joined.reduce((s, r) => s + r.legacyMs, 0);
  const wholeCorpusRatio = legacyJoinedTotalMs > 0 ? thisTreeTotalMs / legacyJoinedTotalMs : undefined;
  const worst = joined[0];

  console.log(
    `\nverdict: machine-fit — ${roundsCompleted} of ${rounds} rounds completed${stoppedBeforeRound !== undefined ? ` (stopped before round ${stoppedBeforeRound}: load rose mid-run; the completed rounds are the quiet window)` : ""}` +
      (loadedWindow
        ? ` under the --loaded-window override (window ${finalGate.outOfBand || boundaryGates.some((g) => g.outOfBand) || loadShapeOutOfBand(startGate) ? "loaded" : "quiet"} at the final re-read; load-shaped refusals forced past; the gate block carries every reading; the ratio rides advisory) — final reading (calibration ${finalGate.kernelRatio.toFixed(2)}x, compile kernel ${finalGate.compileKernelMinMs.toFixed(1)}ms / ${finalGate.compileKernelRatio.toFixed(2)}x, load ${finalGate.loadavg1m.toFixed(2)})`
        : `, final re-read healthy (calibration ${finalGate.kernelRatio.toFixed(2)}x, compile kernel ${finalGate.compileKernelMinMs.toFixed(1)}ms / ${finalGate.compileKernelRatio.toFixed(2)}x, load ${finalGate.loadavg1m.toFixed(2)})`),
  );
  console.log(`compile-time margin (the comparison class above applies — cross-day face at comparable calibration, not an A/B${loadedWindow ? "; loaded window — the ratio rides advisory" : ""}):`);
  console.log(
    `  this tree ${thisTreeTotalMs.toFixed(0)}ms vs the recorded face's joined rows ${legacyJoinedTotalMs.toFixed(0)}ms over ${joined.length} programs (axes ${axes.join("+")})` +
      ` — whole-corpus ${wholeCorpusRatio.toFixed(3)}x; per-program worst ${worst.label} ${worst.ratio.toFixed(3)}x (${worst.wallMs.toFixed(0)}ms vs ${worst.legacyMs.toFixed(0)}ms)` +
      `${unjoined.length > 0 ? `; ${unjoined.length} entries carry no recorded wall and ride unjoined` : ""}`,
  );
  console.log(`\n${header}`);
  for (const r of rows) console.log(line(r));
  console.log(`\nrun took ${seconds}s`);

  if (outPath !== undefined) {
    const record = {
      date: new Date().toISOString().slice(0, 10),
      what: "the compile-time margin's retake: this tree's compile walls over the oir-parity corpus selection at the default build, min across interleaved rounds, joined per label against the RECORDED legacy-oracle face — the quiet-window re-statement the optimization record's margin law names (spec/internals/optimization-ir.md, \"The compile-time margin\")",
      adr: "spec/internals/optimization-ir.md (the flip decision; the margin law and its re-statement)",
      runner: `node lab/compiletime-ab.mjs${loadedWindow ? " --loaded-window" : ""}${programCount !== undefined ? ` --programs ${programCount}` : ""}${filter !== undefined ? ` --filter ${filter}` : ""}${axes.length > 1 ? ` --axes ${axes.join(",")}` : ""} --rounds ${rounds} --out ${outPath}`,
      verdict: "machine-fit",
      ...(loadedWindow
        ? {
            window: "loaded-window",
            window_note:
              "the take rode a loaded window under the --loaded-window operator override: the load-shaped refusals (compile kernel ratio/churn, 1-minute load bar) were forced past at the start and at every re-read, boundaries recorded and never stopping, the clock calibration staying no-flag-forces-past; the interleaved min-of-rounds form — parallel load only ever inflates a reading — is the load-robust estimator, every gate reading (start, boundaries, final) rides the gate block below, and the ratio is advisory",
          }
        : {}),
      method: methodProtocolString(rounds, selected.length, axes, face, loadedWindow),
      method_detail: {
        comparison_class: methodString(face, axes.join("+"), matched.length, joinedLegacyTotal),
        estimator: `each program's wall is the min across the completed rounds of its per-round axis sum (parallel load only inflates a reading, so the min is the load-robust estimator); per-program worst named beside the whole-corpus ratio`,
        axes,
        rounds: { requested: rounds, completed: roundsCompleted, ...(stoppedBeforeRound !== undefined ? { stopped_before_round: stoppedBeforeRound, note: "load rose mid-run; the completed rounds are the quiet window" } : {}) },
        gate: {
          quiet_bar: `1-minute load average < ${QUIET_LOADAVG_1M} (lab/notes/wall-measurement-recipe.md), re-read before every round after the first and after the last round`,
          clock_calibration: "packages/compiler/src/calibration.ts's fixed kernel, healthy verdict required — calibration-class, no flag forces past it",
          compile_kernel: `a fixed benchmark module compiled ${COMPILE_KERNEL_WARM_REPS} warm-up + ${COMPILE_KERNEL_REPS} timed times, min within ${COMPILE_KERNEL_LOAD_FACTOR}x of the pinned quiet anchor ${COMPILE_KERNEL_REFERENCE_MS}ms (pinned 2026-12-30, Apple M-series 12-core, Node v26.15.0) and median-vs-min spread under ${CHURN_FACTOR}x (wall-pins.ts's churn shape)`,
          refusal_law: "a gate refusal at the start, before any round completed, or at the final re-read is a machine-loaded-skip: a named line, exit 2, nothing written — never a fake number; the --loaded-window operator override forces past the load-shaped refusals only (the compile kernel's ratio/churn checks and the load bar — never the clock calibration) and the record names the loaded window",
          ...(loadedWindow
            ? { operator_override: "--loaded-window: forces past ONLY the load-shaped refusals (the compile kernel's ratio/churn checks and the 1-minute load bar, at the start and at every re-read; boundaries record and never stop); the clock calibration stays no-flag-forces-past; min-of-rounds stays the estimator and the ratio rides advisory (the wall pins' RHO_WALLPINS=1 precedent)" }
            : {}),
        },
        exclusions: "compile failures red the run (exit 1) — the margin is stated over a corpus that compiles, never over a subset chosen by failures",
      },
      machine: {
        platform: `${os.platform()} ${os.arch()} ${os.release()}`,
        model: os.cpus()[0]?.model ?? "unknown",
        node: process.version,
        cpus: os.cpus().length,
        loadavg_start: startGate.loadavg1m,
        loadavg_end: finalGate.loadavg1m,
        load_note: stoppedBeforeRound === undefined
          ? loadedWindow
            ? "the window was not quiet and the take rode it under the --loaded-window override — the gate block below carries every reading (start, boundaries, final) and the min across rounds is the load-robust estimator"
            : "the gate held the recipe's quiet bar at the start, at every round boundary and at the final re-read — the readings ride the gate block below"
          : "the gate refused one round boundary (the gate block names it) and the completed rounds before it are the quiet window; it held the recipe's quiet bar at the start, at every boundary it read, and at the final re-read",
      },
      gate: {
        start: { kernel_ratio: startGate.kernel.ratio, compile_kernel: { min_ms: Math.round(startGate.compileKernel.minMs * 10) / 10, ratio: Math.round(startGate.compileKernel.ratio * 100) / 100, churning: startGate.compileKernel.churning }, loadavg1m: startGate.loadavg1m, out_of_band: loadShapeOutOfBand(startGate) },
        boundaries: boundaryGates,
        final: finalGate,
      },
      face: {
        path: face.path,
        recorded_date: face.date,
        recorded_total_ms: face.legacyTotalMs,
        recorded_compared: face.compared,
        recorded_machine: { cpus: face.cpus, loadavg_start: face.loadavgStart, loadavg_end: face.loadavgEnd },
        joined_axes: axes,
        joined_programs: joined.length,
        joined_legacy_total_ms: Math.round(legacyJoinedTotalMs),
        unjoined_labels: unmatched,
      },
      corpus: { entries: all.length, selected: selected.length, filter: filter ?? "none", stride_sample: programCount ?? "none (whole corpus)" },
      margin: {
        this_tree_total_ms: Math.round(thisTreeTotalMs),
        legacy_joined_total_ms: Math.round(legacyJoinedTotalMs),
        whole_corpus_ratio: Math.round(wholeCorpusRatio * 1000) / 1000,
        worst: { label: worst.label, this_tree_ms: Math.round(worst.wallMs), legacy_ms: Math.round(worst.legacyMs), ratio: Math.round(worst.ratio * 1000) / 1000 },
        note: "advisory until named in the optimization record; the comparison class above states what the ratio is and is not",
      },
      programs: rows.map((r) => ({
        label: r.label,
        ...(r.ratio !== undefined
          ? { legacy_ms: Math.round(r.legacyMs), min_ms: Math.round(r.wallMs), ratio: Math.round(r.ratio * 1000) / 1000 }
          : { legacy_ms: undefined, min_ms: Math.round(r.wallMs), ratio: undefined }),
        rounds_ms: r.perAxis,
      })),
    };
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(record, null, 1) + "\n");
    console.log(`record written to ${outPath}`);
  }
  return 0;
}

const ENTRY = fileURLToPath(import.meta.url);
if (process.argv[1] && process.argv[1] === ENTRY) {
  process.exit(await main());
}
