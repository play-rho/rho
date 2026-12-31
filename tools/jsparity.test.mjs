// The CI's calibrated JS-parity fast subset — the live face of item 173's
// CI row: "it gates where a recorded per-(engine, architecture) floor
// exists and records otherwise, and the nightly job runs the full
// matrix." The parity promise's numbers live in the committed census
// record (lab/results/numerics-census.json, taken by lab/numerics/ on the
// nightly/local cadence); this pin re-measures a small representative
// subset of its parity rows LIVE — the same two arms the record rode,
// through the record's own harness conventions — so a silent regression
// of the JS-parity face reds the fast suite instead of waiting for the
// nightly take.
//
// THE GATE/RECORD LAW (the lawful reading of "gates where a recorded
// floor exists, records otherwise" for a TEST):
// - Records are the take's products. A test never writes a record — not
//   the census, not any lab/results file. A fresh reading the record
//   lacks is PRINTED in this pin's report line (node --test surfaces
//   it), never written anywhere.
// - The gate rides where the committed record carries a per-(engine,
//   architecture) parity reading: the census's parity floors are V8-leg
//   facts (the JS TypedArray twin rides the JS host's rounds; the
//   contract keys name engine "v8"), recorded on the architecture the
//   record's machine.platform names. On a machine whose architecture
//   the record does not name (the x64 CI runners, today), every row
//   runs in RECORD-ONLY mode: the fresh reading prints beside the
//   record's absence and nothing gates. The nightly job takes the
//   readings the floors gate on.
// - Within the gated architecture, only rows whose RECORDED parity
//   verdict is "holds" gate at the recorded bar (the floor catalog's
//   1.10x at the bulk sizes). A row the record files as a miss is the
//   release gate's judgment (its gaps are filed there through the take's
//   own classifier); this pin prints its fresh reading beside the
//   recorded one and never re-judges the bar the record already
//   answered.
//
// THE RATIO FORM (the census's own law, re-measured live): one arm is
// the row's library driver compiled at `features: []` (the parity arm —
// the scalar kernel the parity promise names, or the high-level call's
// SIMD-off twin), the other the row's hand-written JS TypedArray twin
// (fround at every f32 rounding step — the conservative exact spelling)
// riding the SAME rounds in the SAME process. The pin's ratio is
// min(scalar) / min(js) — lower is better, the bar is the recorded
// floor's value (1.10 at the bulk sizes). Every absolute wall is
// provisional under its load; only same-process same-rounds ratios are
// claims, and the drift band below is judged on the ratio alone.
//
// THE DRIFT BAND: besides the floor gate, the fresh ratio is held
// against the RECORDED reading (a band of DRIFT_BAND around it). A
// reading far off its record means the record or the machine drifted.
// Which one is named lawfully: the wall-pin guards below answer the
// machine question (a load-shaped clock skips the pin, naming itself),
// so a band breach that survives a validated quiet clock names the
// record or the tree — and the record's own header carries the evidence
// that separates the two faces this suite actually met: the committed
// census's take STARTED at a 1-minute load average over the saturation
// bar (its loadAverageAtStart names it), its bulk rows rode single-round
// mins, and under same-priority saturation the JS twin's background JIT
// tier-up starves (the darwin corner the wall pins document) while the
// wasm arm's tiered code holds — so the recorded js walls of that take
// read the untiered tier and the recorded ratios carry the take's shape,
// not the quiet-machine fact. When the record's take rode saturation the
// drift line names THAT (with the record's own numbers) and calls the
// fresh quiet-clock reading the cleaner fact; on a quiet take it names
// the record stale or the tree moved. Either way it PRINTS and never
// reds or skips on its own. The red is reserved for the floor: a fresh
// ratio over the recorded bar on a re-validated quiet clock is the
// regression the promise forbids, and that is the only thing this pin
// throws on. (The proving run that landed this pin measured the shape:
// every pick held the 1.10 bar live with room to spare while six of the
// eight fresh ratios sat outside a 1.5x band around their recorded
// readings — all six explained by the record's saturated take, the
// record's own loadAverageAtStart the evidence.)
//
// THE WALL-PIN LAW (packages/compiler/test/wall-pins.ts is the canonical
// statement; the guard shapes follow tools/kernels-perf.test.mjs, the
// rho-vs-rho gate this file sits beside): the repo's normal operating
// mode is several lanes building and testing at once, so a timing pin
// that cannot see the machine's state reds under load even when the
// pass is fine. Every timed pin here runs the guards in order:
// - Guard 1, the CALIBRATION gate (calibration-class: fires on the
//   forced leg too — RHO_WALLPINS=1 forces past churn, never past a
//   loaded calibration): the fixed kernel timed before anything
//   compiles; over the factor and the machine is uniformly slow right
//   now — skip, naming the observed ratio.
// - Guard 5, the SATURATION re-read (ambient-machine-state: the forced
//   leg bypasses it): the 1-minute load average against the bar.
// - Guard 2, the CHURN probe: five reps of the pin's own reference
//   workload (the JS arm) before the timed run; visible median-vs-min
//   spread names jittery load — skip-and-return (a skipped pin must
//   never reach an assertion — node --test counts a post-skip throw as
//   a failure).
// - The timed story: interleaved rounds, order rotated per round, one
//   calibration reading between rounds; a round whose calibration ratio
//   passes the burst bar (the record schema's CALIBRATION_BURST_FACTOR)
//   is poisoned — recorded in the report line, never counted toward the
//   gate's min (a burst only ever inflates a wall; the record's own min
//   may ride such samples, a gate's never does).
// - Guard 3, the MID-PIN re-read (calibration-class) and the closing
//   churn re-probe (spread-class): before asserting, re-read the
//   kernel and re-run the probe — either signal saying "the clock
//   changed since the gate" makes the pin skip-and-return.
// - Guard 4, the READINGS SPREAD re-check (spread-class): a fresh round
//   wildly over the recorded min names post-burst data — skip.
// - The BREACH path: a floor breach does not throw on the first
//   reading; it takes one re-measure min-of-rounds on a re-validated
//   quiet clock first (load inflates a reading, never deflates it), and
//   only a breach that survives throws — so a real regression reds
//   exactly as on a quiet machine.
//
// V8 ONLY: the fast suite runs on node — this pin covers the V8 leg
// (engine "v8" in the record's contract keys) and says so; the wasmtime
// leg and the full per-(engine, architecture) matrix are the nightly
// job's. The record's JS engine version is printed beside the running
// node's on every line — a different V8 shifts both arms of a
// same-process ratio and the drift band names the residue; it is not a
// gate condition.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { ROWS } from "../lab/numerics/table.mjs";
import {
  armSources,
  compileDriver,
  instantiateArmV8,
  parseCk,
  calibrationReading,
} from "../lab/numerics/harness.mjs";
import { CALIBRATION_BURST_FACTOR } from "../lab/numerics/schema.mjs";
import { CALIBRATION_LOAD_FACTOR, SATURATION_LOADAVG_PER_CORE } from "../packages/compiler/dist/src/calibration.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const FORCE = process.env.RHO_WALLPINS === "1";

/** The churn probe's spread bar and the fresh-round burst bar — the
 * kernels gate's own shapes (the wall pins' median-vs-min factor family). */
const CHURN_SPREAD_FACTOR = 1.8;

/** The drift band around the recorded reading, in ratio units: a fresh
 * parity reading outside [recorded/band, recorded*band] is far off its
 * record. The parity floor's own band is the V8 harness's observed
 * inter-round noise (a few percent) widened into the bar; cross-take
 * variance of a min-of-rounds ratio under the same protocol is wider
 * than that but well under 1.5x on one machine class — the same factor
 * the memoryBound floor and the burst guards ride. */
const DRIFT_BAND = 1.5;

/** The committed census record — the recorded floors' source of truth.
 * Read once; never written. */
const record = JSON.parse(readFileSync(join(root, "lab/results/numerics-census.json"), "utf8"));

/** The architecture the record's parity readings were taken on (the
 * record's machine.platform's architecture word), and whether THIS
 * machine's architecture is one the record carries a reading for — the
 * per-(engine, architecture) gate condition. */
const recordArch = String(record.machine?.platform ?? "").trim().split(/\s+/).pop() ?? "";
const GATE = recordArch === process.arch;

/** The recorded take's own load face: the 1-minute load average its
 * header names, against the saturation bar the wall pins' law computes
 * for the RECORD's own core count. Over the bar, the recorded walls are
 * saturation-shaped — the drift line below names that from this evidence
 * instead of implying a generic stale record. */
const recordLoad1m = Number(String(record.loadAverageAtStart ?? "").trim().split(/\s+/)[0]);
const recordSaturationBar = SATURATION_LOADAVG_PER_CORE * (record.machine?.cpus ?? os.cpus().length);
const recordTakeSaturated = Number.isFinite(recordLoad1m) && recordLoad1m >= recordSaturationBar;

// ---------------------------------------------------------------- the picks

/** The subset: eight representative parity rows the committed record
 * carries at its bulk size, spanning the promise's faces —
 * - a kernels integer elementwise row and an f32 allocating row (the
 *   fround JS twin's conservative spelling),
 * - a conversion row and a complex row (different families, different
 *   JS twin shapes),
 * - a compute row (the f32 gemm — deep under the bar, the detector of
 *   massive scalar regressions),
 * - the ndarray elementwise face, the high-level call face (the row
 *   riding closest to the bar — the tightest live detector), and a
 *   reduction (the High-level class's whole public call: shape gate,
 *   fresh NdArray, output allocation, kernels core).
 * Every pick gates on this machine's architecture (the record's own)
 * and records elsewhere; the picks' recorded verdicts are "holds" — the
 * rows the record upholds, which a live regression can lawfully red. */
const PICKS = [
  { id: "kernels/intvector.addInto-i32", why: "the kernels integer elementwise face (Accelerated class, i32)" },
  { id: "kernels/vectorf32.axpy-f32", why: "the f32 allocating face — the JS twin spells fround at every rounding step (the conservative exact spelling)" },
  { id: "kernels/convert.f16ToF32-f32", why: "the conversion face (f16 decode against the JS twin's per-cell decode)" },
  { id: "kernels/cmath.mulC128-f64", why: "the complex-number face (C128 mul against the JS twin's complex arithmetic)" },
  { id: "kernels/gemm.matmulIntoF32-f32", why: "the compute face — deep under the bar, the detector of massive scalar regressions" },
  { id: "ndarray/numeric.mul-f32", why: "the ndarray elementwise face (High-level: the whole public call)" },
  { id: "ndarray/numeric.addInto-f32", why: "the high-level call face — the recorded reading riding closest to the bar, the tightest live detector" },
  { id: "ndarray/numeric.sum-f32", why: "the reduction face (High-level)" },
];

/** The row id the operation table answers (`module.op-dtype`, the form
 * the record's contract keys and the gate both use). */
const rowIdOf = (r) => `${r.module}.${r.op}-${r.dtype}`;

/** The bulk size entry a row's parity reading rides (the parity floor is
 * judged at the bulk sizes; the small sweep rides the smallArray
 * multiple, which is not this pin's promise). */
function bulkEntryOf(recRow) {
  for (const entry of Object.values(recRow?.sizes ?? {})) {
    if (entry.bulk === true) return entry;
  }
  return undefined;
}

// ---------------------------------------------------------------- guards

/** The calibration-class guards (the kernel gate + the saturation bar),
 * in one place; answers the skip reason, or undefined to run. The
 * kernel gate fires on the forced leg too (the task law: RHO_WALLPINS=1
 * forces past churn, never past a loaded calibration); the saturation
 * re-read is ambient-machine-state and the forced leg bypasses it. */
function calibrationClassGuards(stage) {
  const cal = calibrationReading();
  if (cal.verdict === "loaded") {
    return `calibration gate (${stage}): the fixed kernel read ${cal.observedMs.toFixed(1)}ms against the ${cal.referenceMs.toFixed(1)}ms anchor (${cal.ratio.toFixed(2)}x, over the ${CALIBRATION_LOAD_FACTOR}x factor) — the machine is uniformly slow right now; re-run on a quiet machine or re-measure the anchor`;
  }
  if (!FORCE) {
    const load1m = os.loadavg()[0];
    const bar = os.cpus().length * SATURATION_LOADAVG_PER_CORE;
    if (load1m >= bar) {
      return `saturation re-read (${stage}): the 1-minute load average ${load1m.toFixed(1)} sits at or over the bar ${bar.toFixed(0)} (SATURATION_LOADAVG_PER_CORE x cores) — same-priority saturation inflates every wall uniformly and no kernel-based detector sees it; re-run under the bar`;
    }
  }
  return undefined;
}

/** The churn probe: five reps of the given workload, median vs min. */
function churnProbe(run) {
  const reps = [];
  for (let i = 0; i < 5; i++) reps.push(run());
  reps.sort((a, b) => a - b);
  const min = reps[0];
  const median = reps[2];
  return { min, median, spread: median / Math.max(min, 0.001) };
}

// ---------------------------------------------------------------- the pin

/** One live take of a pick's two arms through the record's harness
 * conventions (lab/numerics/harness.mjs's own arm builder, compile and
 * instantiate pieces): the scalar arm compiled at features:[] and the
 * JS TypedArray twin, exactness and leak laws before any timing,
 * warm-ups, a settle for the wasm tier-up, then interleaved
 * min-of-rounds with the order rotated per round and one calibration
 * reading between rounds — a burst-poisoned round is recorded but never
 * counts toward the gate's min. The churn probe rides the SCALAR arm
 * (guard 2's enforcement and the closing re-probe): the wasm run is
 * allocation-balanced by the leak law, so its median-vs-min spread names
 * the MACHINE — the JS twin allocates its operands fresh every call, and
 * a probe on it would read the workload's own GC face, not the clock.
 * Returns { churn } when the opening probe named jittery load (the
 * caller skips with it), else the mins, the round calibrations, the
 * probe workloads and the shape the take rode. */
async function takeArms(pick, recEntry, label) {
  const tableRow = ROWS.find((r) => rowIdOf(r) === pick.id);
  assert.ok(tableRow !== undefined, `${pick.id}: the operation table does not declare the picked row`);

  // The same shape and rep count the recorded reading rode (the record's
  // own bulk entry; the bulk/leg markers ride it and come off).
  const shape = Object.fromEntries(
    Object.entries(recEntry.shape ?? {}).filter(([k]) => k !== "bulk" && k !== "leg"),
  );
  const cfg = { name: label, reps: recEntry.reps, ...shape };

  // The two arms: the library driver at features:[] (the parity arm) and
  // the JS TypedArray twin. armSources spells the scalar arm exactly as
  // the record's take did; the config fill is the harness's own fillReps
  // shape (substitute the config's keys only — the rho interpolation
  // tokens stay for the language's runtime interpolation).
  const arms = armSources(tableRow, shape);
  const cfgFill = (source) =>
    source.replace(/\$\{(\w+)\}/g, (whole, key) => (cfg[key] !== undefined ? String(cfg[key]) : whole));
  const scalarInst = await instantiateArmV8(
    compileDriver(cfgFill(arms.libSource), `${label}-scalar`, { features: [] }),
  );
  const jsArm = tableRow.jsRun(cfg);
  const scalarCall = () => scalarInst.run();
  const jsCall = () => jsArm(cfg.reps).ms;

  // The exactness law before any timing: the arms answer the same
  // integer — a divergence is a bug, not a rounding story.
  scalarInst.run();
  const line = scalarInst.lastLine();
  const ck = parseCk(line);
  const jsFirst = jsArm(cfg.reps);
  assert.equal(
    jsFirst.ck,
    ck,
    `${pick.id}: the JS twin disagrees with the rho arm — ${jsFirst.ck} vs ${line} (a divergence is a bug, not a rounding story)`,
  );

  // Warm-ups (tier-up room on the shared instance — a fresh instance per
  // run measures tier-1 alone, the counting basis the records pinned),
  // a settle for the wasm tier-up's background compile, then guard 2,
  // the churn probe on the pin's own reference workload.
  for (let w = 0; w < 3; w++) scalarInst.run();
  for (let w = 0; w < 3; w++) jsArm(cfg.reps);
  await new Promise((r) => setTimeout(r, 150));
  const probe = churnProbe(scalarCall);
  if (probe.spread > CHURN_SPREAD_FACTOR && !FORCE) {
    return {
      churn: `churn probe: the pin's own workload spread ${probe.spread.toFixed(2)}x (median ${probe.median.toFixed(2)}ms over min ${probe.min.toFixed(2)}ms, past the ${CHURN_SPREAD_FACTOR}x bar) — jittery load; re-run on a quiet window`,
    };
  }

  const names = ["scalar", "js"];
  const runFns = { scalar: scalarCall, js: jsCall };
  const mins = Object.fromEntries(names.map((n) => [n, Infinity]));
  const roundCals = [];
  let healthy = 0;
  let attempts = 0;
  while (healthy < 3 && attempts < 12) {
    attempts += 1;
    const cal = calibrationReading();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    roundCals.push(Number(cal.ratio.toFixed(2)));
    const rot = attempts % names.length;
    const order = [...names.slice(rot), ...names.slice(0, rot)];
    const times = {};
    for (const n of order) times[n] = runFns[n]();
    if (!poisoned) {
      healthy += 1;
      for (const n of names) {
        if (times[n] < mins[n]) mins[n] = times[n];
      }
    }
  }

  // The leak law over the whole timed story.
  assert.equal(scalarInst.liveObjects(), 0, `${pick.id}: leaked live objects`);

  return { mins, roundCals, healthy, attempts, probe, scalarCall, jsCall, shape };
}

describe("JS-parity fast subset: the recorded floors' live face", () => {
  // The load-immune pin first: the record must carry every pick with a
  // V8-leg parity reading at its bulk size. This is a shape check, never
  // a clock reading.
  it("the committed record carries every picked row's V8 parity reading", () => {
    for (const pick of PICKS) {
      const recRow = record.rows?.[pick.id];
      assert.ok(recRow !== undefined, `${pick.id}: the committed census record does not carry the row`);
      const entry = bulkEntryOf(recRow);
      assert.ok(entry !== undefined, `${pick.id}: the record carries no bulk size entry for the row`);
      assert.ok(
        Number.isFinite(entry.minMs?.scalar) && Number.isFinite(entry.minMs?.js),
        `${pick.id}: the record's bulk entry carries no scalar/js V8 reading`,
      );
      const contract = record.contract?.table?.[pick.id]?.floors?.[`parity:v8:${entry.sizeKey}`];
      assert.ok(
        contract !== undefined,
        `${pick.id}: the record's contract carries no parity:v8:${entry.sizeKey} entry`,
      );
      assert.equal(contract.engine, "v8", `${pick.id}: the contract entry's engine is ${contract.engine}, not v8`);
      assert.equal(recRow.pendingArms, undefined, `${pick.id}: the record names the row's arms as pending`);
    }
  });

  for (const pick of PICKS) {
    it(`${pick.id}: the features=[] arm holds its recorded parity floor against the JS TypedArray twin (${pick.why})`, async (t) => {
      // Guard 1 (calibration-class, fires on the forced leg too) + the
      // saturation re-read, opening: before anything compiles.
      const openGuard = calibrationClassGuards("open");
      if (openGuard !== undefined) {
        t.skip(openGuard);
        return;
      }

      const recRow = record.rows[pick.id];
      const recEntry = bulkEntryOf(recRow);
      const contract = record.contract?.table?.[pick.id]?.floors?.[`parity:v8:${recEntry.sizeKey}`];
      const recorded =
        contract?.ratio ??
        (Number.isFinite(recEntry.minMs.scalar) && Number.isFinite(recEntry.minMs.js)
          ? recEntry.minMs.scalar / recEntry.minMs.js
          : undefined);
      const bar = contract?.value;

      // The gate/record law, decided per row: gate only where the record
      // carries a per-(engine, architecture) reading whose verdict is
      // "holds"; everything else records.
      const gateHere =
        GATE && contract !== undefined && contract.verdict === "holds" && Number.isFinite(bar);
      const mode = gateHere
        ? "gated"
        : GATE
          ? `record-only (the record files this row ${contract ? `as ${contract.verdict}` : "without a contract reading"} — the release gate's judgment, gaps filed there)`
          : `record-only (the record names ${recordArch}, this machine is ${process.arch} — the nightly matrix takes this architecture's readings)`;

      const take = await takeArms(pick, recEntry, `jsparity:${pick.id}`);
      if (take.churn !== undefined) {
        t.skip(take.churn);
        return;
      }
      if (take.healthy < 3) {
        t.skip(
          `the burst guard left ${take.healthy} of 3 healthy rounds in ${take.attempts} attempts (calibration ratios ${take.roundCals.join("/")}) — the machine carries compile bursts; re-run on a quieter window`,
        );
        return;
      }

      // Guard 3 (calibration-class, fires on the forced leg too) + the
      // closing churn re-probe (spread-class, on the same allocation-
      // balanced workload the opening probe rode): the clock must still
      // be the gate's clock before anything asserts.
      const closeGuard = calibrationClassGuards("close");
      if (closeGuard !== undefined) {
        t.skip(closeGuard);
        return;
      }
      const closeProbe = churnProbe(take.scalarCall);
      if (closeProbe.spread > CHURN_SPREAD_FACTOR && !FORCE) {
        t.skip(
          `closing churn probe spread ${closeProbe.spread.toFixed(2)}x (median ${closeProbe.median.toFixed(2)}ms over min ${closeProbe.min.toFixed(2)}ms, past the ${CHURN_SPREAD_FACTOR}x bar) — the clock changed inside the run; re-run on a quiet window`,
        );
        return;
      }

      // Guard 4, the readings spread re-check: a fresh round wildly over
      // the recorded min names post-burst data (the false-red direction
      // — a burst on the JS side only deflates the ratio, and the drift
      // band names that).
      if (!FORCE) {
        const freshMs = take.scalarCall();
        if (freshMs > take.mins.scalar * CHURN_SPREAD_FACTOR) {
          t.skip(
            `readings spread: a fresh round read ${freshMs.toFixed(2)}ms against the recorded scalar min ${take.mins.scalar.toFixed(2)}ms (past the ${CHURN_SPREAD_FACTOR}x bar) — the load moved inside the run; re-run`,
          );
          return;
        }
      }

      const fresh = take.mins.scalar / take.mins.js;
      const recordNode = record.baselines?.jsEngine?.version ?? "?";
      console.log(
        `jsparity/${pick.id}: fresh ${fresh.toFixed(4)}x vs recorded ${Number(recorded).toFixed(4)}x (bar ${bar ?? "?"}x, recorded verdict ${contract?.verdict ?? "none"}, ${mode}) | walls scalar=${take.mins.scalar.toFixed(3)}ms js=${take.mins.js.toFixed(3)}ms reps=${recEntry.reps} shape=${JSON.stringify(take.shape)} | ${process.arch} node ${process.version} (record's JS engine ${recordNode}) | cal ${take.roundCals.join("/")}`,
      );

      // The drift band: a reading far off its record names the record or
      // the tree (the guards answered the machine question) — printed,
      // never a red or a skip on its own. The record's own header names
      // the shape its take rode: a take that started over the saturation
      // bar carried load-shaped walls (the JS twin's JIT tier-up starves
      // under same-priority saturation while the wasm arm holds — the
      // darwin corner), so its ratios are the take's shape, not the
      // quiet-machine fact, and the fresh reading is the cleaner one.
      if (Number.isFinite(recorded) && recorded > 0) {
        const low = recorded / DRIFT_BAND;
        const high = recorded * DRIFT_BAND;
        if (fresh > high || fresh < low) {
          const cause = recordTakeSaturated
            ? `the recorded take: it started at a 1-minute load of ${recordLoad1m.toFixed(1)} over the saturation bar ${recordSaturationBar.toFixed(0)} (SATURATION_LOADAVG_PER_CORE x its ${record.machine?.cpus} cores), so its walls are saturation-shaped (the JS twin's background JIT starves, the wasm arm's tiered code holds) and the recorded ratio is the take's shape, not the quiet-machine fact — the fresh quiet-clock reading is the cleaner one; the nightly re-take refreshes it`
            : `a stale record (re-take the census) or the tree moving the scalar arm against its JS twin since the take`;
          console.log(
            `jsparity/${pick.id}: DRIFT — fresh ${fresh.toFixed(4)}x sits outside the band [${low.toFixed(4)}x, ${high.toFixed(4)}x] around the recorded ${Number(recorded).toFixed(4)}x (band ${DRIFT_BAND}x) — on a validated quiet clock the guards exclude machine drift, so this names ${cause}; the floor ${bar === undefined || fresh <= bar ? "holds" : "does not hold"} live`,
          );
        }
      }

      // The gate: the floor is the only thing this pin throws on, and a
      // breach gets one re-measure min-of-rounds on a re-validated quiet
      // clock first (load inflates a reading, never deflates it).
      if (!gateHere) return;
      if (fresh <= bar) return;

      const re = await takeArms(pick, recEntry, `jsparity-remeasure:${pick.id}`);
      if (re.churn !== undefined) {
        t.skip(`re-measure ${re.churn}`);
        return;
      }
      const closeGuard2 = calibrationClassGuards("re-measure");
      if (closeGuard2 !== undefined) {
        t.skip(closeGuard2);
        return;
      }
      if (re.healthy < 3) {
        t.skip(
          `the re-measure rounds could not collect three healthy rounds (${re.healthy} of 3 in ${re.attempts} attempts, calibration ratios ${re.roundCals.join("/")}) — the clock is unstable; re-run`,
        );
        return;
      }
      const reFresh = re.mins.scalar / re.mins.js;
      console.log(
        `jsparity/${pick.id}: re-measured ${reFresh.toFixed(4)}x after the first-round breach (first reading ${fresh.toFixed(4)}x, bar ${bar}x)`,
      );
      assert.ok(
        reFresh <= bar,
        `${pick.id}: the features=[] arm reads ${reFresh.toFixed(4)}x against the JS TypedArray twin, over the recorded floor bar ${bar}x on a re-validated quiet clock (recorded ${Number(recorded).toFixed(4)}x, walls scalar=${re.mins.scalar.toFixed(3)}ms js=${re.mins.js.toFixed(3)}ms) — the parity promise the record upholds for this row broke live`,
      );
    });
  }
});
