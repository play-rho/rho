import { performance } from "node:perf_hooks";
import os from "node:os";
import type { TestContext } from "node:test";
import { CALIBRATION_LOAD_FACTOR, SATURATION_LOADAVG_PER_CORE, calibrationReading } from "../src/calibration.js";
import type { CalibrationReading } from "../src/calibration.js";

/**
 * The calibration core — the kernel, the quiet anchor and the factor, with
 * the pure classifier and the one calibrated reading — lives in
 * `src/calibration.ts` and is re-exported here: the wall pins, the lab's
 * quiet gates (lab/walls-retake.mjs) and the CLI's `rho bench` gate all
 * read the same constants from the same module, so the anchor cannot drift
 * between the suites and the command. The dev-class absolute band (the
 * hosted-CI class guard the ratio-floor tool pins call beside their
 * ratio guards) rides the same anchor, so its edges re-export too.
 */
export {
  CALIBRATION_LOAD_FACTOR,
  CALIBRATION_REFERENCE_MS,
  DEV_CLASS_BAND_HIGH_MS,
  DEV_CLASS_BAND_LOW_MS,
  KERNEL_CHECKSUM,
  KERNEL_ITERATIONS,
  SATURATION_LOADAVG_PER_CORE,
  calibrationReading,
  classifyCalibration,
  devClassBandSkipMessage,
  readsOutsideDevClassBand,
} from "../src/calibration.js";

/**
 * The wall-clock pin law. The repo's normal operating mode is several lanes
 * building and testing at once, and a pin that compares program times reds
 * under that load even when the pass it pins is fine. So every wall pin in
 * the default suites follows one law, enforced by five guards:
 *
 * - Guard 1, the CALIBRATION gate. A fixed-instruction integer kernel (no
 *   rho code, no allocation, no I/O) timed in this process BEFORE anything
 *   compiles, against an in-source quiet anchor. Over the factor and the
 *   machine is uniformly slow right now: skip cleanly, with a reason naming
 *   the observed ratio. This guard exists because the churn probe is blind
 *   to uniform slowdown — a slowdown that hits every rep equally leaves
 *   median ≈ min, so no spread is visible, nothing skips, and an absolute
 *   ceiling pin then fails on a healthy pass (a diagnostic lane of
 *   same-priority CPU burners demonstrated exactly that: load ~75, every
 *   core saturated, no spread, a false red). Under a uniformly depressed
 *   clock the kernel inflates with everything else — measured 5.7x to 50x
 *   over the anchor under background-QoS throttling on the reference
 *   machine — so it sees precisely what the spread probe cannot.
 *
 *   Why a compile cannot spoof it: the kernel is plain JS in this process,
 *   running before the first compile, so a slower rho compiler cannot slow
 *   a tight integer loop it never compiles and its allocation pressure does
 *   not exist yet when the gate fires. "Loaded" from this gate can only
 *   mean the clock, never the pass — the pins stay free to fail honestly on
 *   a genuine regression.
 *
 *   False-skip risk, stated honestly: absolute calibration cannot tell a
 *   machine CLASS more than CALIBRATION_LOAD_FACTOR times slower than the
 *   anchor's machine from a loaded machine of the anchor's class. There the
 *   pins skip on a healthy machine: the suite stays green (fail 0) but the
 *   wall law does not answer. The skip message names the observed ratio and
 *   the remedy — re-measure CALIBRATION_REFERENCE_MS on that machine class
 *   and update its date/machine annotation, which lives next to the
 *   constant precisely so this stays a one-line honest recalibration.
 *
 *   False-negative residual, also stated: on desktop OSes that privilege a
 *   foreground process, same-class CPU burners can leave this process's
 *   raw arithmetic at full rate (the kernel reads ~1.0x) while the
 *   compiler's larger workload — whose tier-up and GC assistants do not get
 *   the same privilege — still inflates 5-10x. Measured on the reference
 *   machine, 2026-12-19: under 24 same-priority burners the kernel held
 *   8.03-8.32ms (1.0-1.04x) while a reference compile inflated 5.2-10.0x.
 *   No cheap kernel orthogonal to the compiler tracks that channel: an
 *   allocation/GC kernel was measured for exactly this and rejected — its
 *   quiet band is unstable under the GC's adaptive heap sizing (med/min
 *   4.8ms/9.8ms within one machine state), so it would skip healthy runs
 *   more often than it saves loaded ones. That corner is covered by the
 *   churn probe (below), whose spread fires under most such load, and by
 *   the pins' own bounds carrying 4-8x headroom over uniform inflation.
 *   The fully-loaded-machine case the law was written for — every core
 *   saturated, the whole process uniformly slower — IS seen by this gate.
 *
 * - Guard 2, the CHURN probe. A cheap multi-rep run of the pin's own
 *   reference workload, and when the median-vs-min spread is visible, skip
 *   BEFORE the full timed run — cleanly: `t.skip()` + an immediate
 *   `return`. Skipping does not stop a test body: any assert after a skip
 *   still executes and still throws, and node --test then reports the test
 *   as failed while the summary still counts it as skipped (fail 0) but
 *   exits 1. That split is exactly the poisoned-gate red the guard exists
 *   to prevent, so a skipped wall pin must return at once and never reach
 *   an assertion. The probe sees what a fixed-instruction kernel cannot:
 *   jittery load, scheduling gaps, and the foreground-privilege corner
 *   above, where the compiler's reps wobble while the kernel's do not.
 *   Five reps (up from three: a median of three folds a real stall into
 *   the decision) keep it cheap enough to open every wall pin.
 *
 * Every wall pin opens with guard 1, then guard 2, and keeps any mid-run
 * spread guard it had. A pin that reaches its assertions knows: the clock
 * is near the reference band (calibration) and no visible spread (churn).
 *
 * - Guard 3, the MID-PIN re-read. The gate's verdict is seconds stale by
 *   the time a pin asserts: a cadence pin compiles for ten or more seconds
 *   between its probe and its bounds, and a build burst that lands inside
 *   that window inflates every deciding round together (no spread, the
 *   probe long passed) — that pin red on a healthy pass is the observed
 *   failure the guard exists for. So before a pin asserts it re-reads the
 *   calibration kernel (a few tens of milliseconds) and re-runs the gate's
 *   probe workload, comparing against the probe's gate-time floor. Either
 *   signal saying "the clock changed since the gate" makes the pin
 *   skip-and-return with the observed numbers named. When the bounds BREACH
 *   anyway, the pin does not throw on the first breach: it skips on the
 *   re-read and, on a re-validated quiet clock, takes one more re-measure
 *   round (min across rounds — load inflates a reading, never deflates it)
 *   before asserting. Only a breach that survives a quiet re-measure
 *   throws, so the ceiling still bites a real regression exactly as it
 *   did on a quiet machine. The residual corner is named honestly: a burst
 *   that inflates the whole measurement, ends inside the re-validation's
 *   ~0.2s window, and inflates the re-measure round too can still red —
 *   no cheap detector sees a clock that was misbiased only while the pin
 *   measured and while nothing else timed.
 *
 *   The ceiling pins' breach path extends this re-measure: it keeps taking
 *   readings while the clock re-validates quiet and the min still
 *   breaches, up to the recorded round budget (scaling.test.ts's
 *   BREACH_REMEASURE_ROUNDS, 2 extra rounds, recorded beside the
 *   measurements it came from). One re-measure round is the minimum the
 *   min estimator needs, not the whole answer — the budget answers the
 *   burst residual the 2026-12-26 CI red measured out: the leg runs test
 *   files in parallel, the CI runner class's quiet cost for the
 *   24000-instance shape sits at ~2.0-2.3s against the 5,000ms ceiling
 *   (~2.2x headroom there, versus ~4x on the reference machine), and a
 *   same-priority contention window of 2-3x compile inflation — the
 *   calibration kernel still reading <=2.5x — spans the measurement AND
 *   the first re-measure round, ending inside the next re-validation
 *   window. The reported 5,693ms red was exactly that shape with every
 *   gate green, and the paired strict-window A/B read the two compiler
 *   trees at parity (1.04x tip, 1.12x tip, 1.01x base — no stable sign),
 *   so the red needed no compiler regression. A real regression inflates
 *   every reading unconditionally: the min holds the breach and the
 *   ceiling throws exactly as it did.
 *
 *   The re-read is a calibration-class guard: it fires on the forced leg
 *   too (RHO_WALLPINS=1 cannot force past a misbiased clock, only past
 *   churn), while the spread-class mid-pin checks (readings spread, probe
 *   drift) are bypassed like guard 2.
 *
 * - Guard 4, the READINGS SPREAD re-check: the same median-vs-min factor
 *   as the churn probe, applied to the pin's own collected round times at
 *   assertion time. A burst that arrived after the gate's probe shows here
 *   even after it ends — the inflated rounds stay inflated in the data —
 *   which closes the case where guard 3's re-read finds the clock already
 *   quiet again. Spread-class: bypassed by the forced leg.
 *
 * - Guard 5, the SATURATION re-read. There is a load shape every cheap
 *   kernel-based detector above is blind to: same-priority saturation so
 *   heavy the compiler's workload inflates UNIFORMLY — no spread for the
 *   churn probe, no drift against a gate floor taken under the same load,
 *   and the calibration kernel holding ~1.0x in the darwin foreground.
 *   Measured live at a 1-minute load average of 168 (12 cores): a
 *   24000-instance compile read 12.5s against its 5s ceiling while every
 *   other guard read quiet. The 1-minute load average is the one cheap
 *   signal that sees this shape, against a saturation bar of 10x cores —
 *   the band where runner processes were observed dying (load 130-230),
 *   deliberately far above the 5-10x a working multi-lane day rides, so
 *   the pins keep running and biting there. Like the churn probe this is
 *   an ambient-machine-state guard: the forced leg bypasses it, the
 *   calibration-class guards never.
 *
 * - The COMPILE ANCHOR, the scaling suite's gate-time addition: the gate
 *   probe's fastest rep against its own quiet reference (the anchor
 *   constant recorded in scaling.test.ts next to the measurements it came
 *   from; the pure decision and the message live here as
 *   compileInflatedOverAnchor / compileInflationSkipMessage). Guard 5's
 *   load bar sees saturation only past its deliberately high bar, and
 *   every kernel-based check above is blind to the darwin corner's
 *   uniform compile inflation — when same-priority load was already
 *   present at gate time there is no churn spread and no floor drift
 *   (the floor is inflated too), so the compile workload's own anchor is
 *   the one cheap signal left. Observed live on the reference machine: a
 *   probe compile read 8.4x its anchor at a load the bar does not skip,
 *   while the calibration kernel held ~1.0x. Calibration-class, like
 *   guard 1: no force flag bypasses it.
 *
 * `RHO_WALLPINS=1` is the explicit quiet leg. When calibration is healthy
 * it behaves exactly as before: the churn probe is bypassed and the
 * assertions always run. When calibration says loaded it does NOT force
 * them — the calibration skip fires even on the forced leg — because an
 * unconditional assertion on a provably misbiased clock is not an answer:
 * it is the same false red with the guard switched off. The forced leg's
 * contract is "the machine's clock runs near the reference band; assert
 * through ambient churn", which this gate verifies instead of assuming.
 *
 * The checksum / lowering-shape pins around every wall pin read the IR and
 * the wasm bytes, never the clock; they are load-immune and keep passing
 * unconditionally.
 */

/** A quiet core answers within a few percent round to round; 1.5x is churn. */
export const CHURN_FACTOR = 1.5;

/** Probe reps: few enough to stay cheap, enough for a stable median (odd). */
const PROBE_REPS = 5;

export interface ChurnReading {
  /** True when the median rep ran visibly slower than the fastest rep. */
  churning: boolean;
  median: number;
  min: number;
}

/** Whether the explicit quiet leg (RHO_WALLPINS=1) forces the assertions. */
export function wallPinsForced(): boolean {
  return process.env.RHO_WALLPINS === "1";
}

/** Median-vs-min spread of `reps` timed calls of `run` (after its warm-up). */
export function churnReading(run: () => void, reps: number = PROBE_REPS): ChurnReading {
  const reads: number[] = [];
  for (let i = 0; i < reps; i++) {
    const t0 = performance.now();
    run();
    reads.push(performance.now() - t0);
  }
  const sorted = [...reads].sort((a, b) => a - b);
  const min = sorted[0]!;
  const median = sorted[reps >> 1]!;
  return { churning: median > min * CHURN_FACTOR, median, min };
}

/** The one consistent skip reason every calibration skip carries. */
export function calibrationSkipMessage(reading: CalibrationReading): string {
  return (
    `the machine is uniformly slow right now (calibration kernel ${reading.observedMs.toFixed(1)}ms vs its quiet reference ${reading.referenceMs.toFixed(1)}ms — ${reading.ratio.toFixed(1)}x, guard factor ${CALIBRATION_LOAD_FACTOR}x); uniform slowdown has no churn spread to see, so this gate is what catches it — the wall pins need a quiet or near-reference run (RHO_WALLPINS=1 cannot force them past this guard; if this machine class is genuinely slower, re-measure CALIBRATION_REFERENCE_MS in the compiler's calibration.ts, which wall-pins re-exports)`
  );
}

/**
 * Guard 1, the calibration gate. Skips cleanly on a uniformly slow machine
 * and RETURNS TRUE when the caller must `return` at once; false when the
 * churn probe (guard 2) should run. Deliberately NOT bypassed by
 * RHO_WALLPINS=1 — see the header for why the quiet leg still respects it.
 * Call this FIRST in a wall pin, before any compile, so a regression's
 * allocation pressure cannot reach the kernel's timing.
 */
export function skipOnLoadedMachine(t: TestContext, reading?: CalibrationReading): boolean {
  const r = reading ?? calibrationReading();
  if (r.verdict !== "loaded") return false;
  t.skip(calibrationSkipMessage(r));
  return true;
}

/**
 * Guard 2. Skip cleanly on churn unless the quiet leg forced the pin.
 * Returns true when the caller must `return` at once (skip was requested);
 * false when the wall assertions should run. ALWAYS pair with an immediate
 * return: `if (skipWallPin(t, reading)) return;`
 */
export function skipWallPin(t: TestContext, reading: ChurnReading): boolean {
  if (wallPinsForced() || !reading.churning) return false;
  t.skip(
    `the machine is under visible parallel load (probe median ${reading.median.toFixed(1)}ms vs its own min ${reading.min.toFixed(1)}ms) — the wall pins need a quiet run (RHO_WALLPINS=1 forces them)`,
  );
  return true;
}

/** The one consistent skip reason every mid-pin calibration re-read carries. */
export function calibrationRecheckSkipMessage(reading: CalibrationReading): string {
  return (
    `the machine went uniformly slow mid-pin (calibration kernel re-read ${reading.observedMs.toFixed(1)}ms vs its quiet reference ${reading.referenceMs.toFixed(1)}ms — ${reading.ratio.toFixed(1)}x, guard factor ${CALIBRATION_LOAD_FACTOR}x) — load arrived between the pin's gate and its assertion; the wall pins need a quiet run (RHO_WALLPINS=1 cannot force them past this guard)`
  );
}

/**
 * Guard 3, the mid-pin calibration re-read: the same fixed kernel as guard
 * 1, timed again immediately before the pin asserts (its gate reading is
 * seconds stale by then). Fires on the forced leg too — the quiet leg's
 * contract is a clock near the reference band, verified here instead of
 * assumed. Returns true when the caller must `return` at once.
 */
export function skipOnReloadedMachine(t: TestContext, reading?: CalibrationReading): boolean {
  const r = reading ?? calibrationReading();
  if (r.verdict !== "loaded") return false;
  t.skip(calibrationRecheckSkipMessage(r));
  return true;
}

/**
 * Guard 4, the readings spread re-check: median-vs-min over the pin's own
 * collected round times. A burst that arrived after the gate's probe shows
 * here even when it has already ended (the inflated rounds stay inflated
 * in the data). Spread-class like guard 2, so the forced leg bypasses it;
 * each array needs at least two readings. Returns true when the caller
 * must `return` at once.
 */
export function skipOnMidPinChurn(t: TestContext, ...readings: number[][]): boolean {
  if (wallPinsForced()) return false;
  for (const reads of readings) {
    if (reads.length < 2) continue;
    const sorted = [...reads].sort((a, b) => a - b);
    const min = sorted[0]!;
    const median = sorted[reads.length >> 1]!;
    if (median > min * CHURN_FACTOR) {
      t.skip(
        `the pin's own readings spread mid-measurement (median ${median.toFixed(1)}ms vs its own min ${min.toFixed(1)}ms) — load arrived after the gate's probe passed; the wall pins need a quiet run (RHO_WALLPINS=1 forces them)`,
      );
      return true;
    }
  }
  return false;
}

/**
 * The gate-floor drift decision, pure so tests can drive it with
 * synthetic numbers: the gate probe's fastest rep is the floor, and the
 * re-run's fastest rep against it. Load inflates a reading, never
 * deflates it, so a re-run materially slower than its gate-time floor
 * means the machine slowed after the gate passed the probe. Strictly over
 * floor * CHURN_FACTOR is drift; exactly at it is quiet (the same
 * median-vs-min factor and boundary the churn probe applies).
 */
export function probeDriftedPastFloor(floorMs: number, observedMs: number): boolean {
  return observedMs > floorMs * CHURN_FACTOR;
}

/** The one consistent skip reason every probe-floor drift skip carries. */
export function probeDriftSkipMessage(floorMs: number, observedMs: number): string {
  return (
    `the gate's probe workload re-run reads ${observedMs.toFixed(1)}ms against its gate-time floor ${floorMs.toFixed(1)}ms — the machine slowed after the gate passed it; the wall pins need a quiet run (RHO_WALLPINS=1 forces them)`
  );
}

/**
 * The compile-anchor decision, pure so tests can drive it with synthetic
 * numbers: `anchorMs` is the gate probe workload's measured quiet time on
 * the reference machine class (the scaling suite records the constant next
 * to the measurements it came from), `inflationFactor` the guard factor,
 * `probeMinMs` the gate probe's fastest rep this run. Strictly over
 * anchor * factor means the compiler's own workload is inflated — the
 * darwin-corner shape no kernel-based guard can see (the kernel may hold
 * its quiet band under same-priority load while every compile inflates
 * uniformly, so there is no spread and no floor drift when the load was
 * present at gate time too), and the one cheap signal that sees it is the
 * compile itself. Calibration-class: no force flag bypasses it.
 */
export function compileInflatedOverAnchor(anchorMs: number, inflationFactor: number, probeMinMs: number): boolean {
  return probeMinMs > anchorMs * inflationFactor;
}

/** The one consistent skip reason every compile-anchor skip carries. */
export function compileInflationSkipMessage(anchorMs: number, inflationFactor: number, probeMinMs: number): string {
  return (
    `the compile workload itself is inflated (the gate probe compiled at ${probeMinMs.toFixed(1)}ms against its ${anchorMs.toFixed(1)}ms quiet anchor — ${(probeMinMs / anchorMs).toFixed(1)}x, guard factor ${inflationFactor}x) — the calibration kernel can hold its quiet band under same-priority load while every compile inflates uniformly (the darwin corner), so the compile is the signal; the wall pins skip rather than measure through an inflated workload (no force flag bypasses this guard; if this machine class compiles genuinely slower quiet, re-measure the probe anchor where it is recorded)`
  );
}

/**
 * Guard 5, the saturation re-read: the 1-minute load average against the
 * saturation bar (src/calibration.ts's SATURATION_LOADAVG_PER_CORE, the
 * same constant the spawn-heavy tool legs' load gate reads), at gate time
 * and again before asserting. This is the one cheap signal that sees the
 * load shape every kernel-based guard is blind to — same-priority
 * saturation inflating the compiler's workload uniformly (no churn
 * spread, no drift against a floor taken under the same load) while the
 * calibration kernel holds its quiet band. Measured live at a 1-minute
 * load average of 168 (12 cores): a 24000-instance compile read 12.5s
 * against its 5s ceiling while every other guard read quiet. At the bar
 * is already saturated (the house boundary: strictly under it runs).
 * Spread-class in force semantics: RHO_WALLPINS=1 bypasses it, the
 * calibration-class guards never. Returns true when the caller must
 * `return` at once.
 */
export function skipOnSaturatedMachine(t: TestContext, loadavg1m?: number): boolean {
  if (wallPinsForced()) return false;
  const load = loadavg1m ?? os.loadavg()[0]!;
  const bar = SATURATION_LOADAVG_PER_CORE * os.availableParallelism();
  if (load < bar) return false;
  t.skip(
    `the machine is saturated (1-minute load average ${load.toFixed(1)} over the saturation bar ${bar} — ${SATURATION_LOADAVG_PER_CORE}x ${os.availableParallelism()} cores) — same-priority saturation can leave the calibration kernel near its quiet band while the compiler's workload inflates past every bound; the wall pins need a quiet run (RHO_WALLPINS=1 forces them)`,
  );
  return true;
}

/**
 * The post-measurement re-validation every timed pin runs immediately
 * before it asserts: the gate's verdicts are seconds stale by then (a
 * cadence pin compiles for ten seconds and more between its probe and its
 * bounds), and a burst landing inside the measurement window inflates
 * every deciding round together — no spread for the gate to see, the gate
 * long passed. Four checks, in order: the 1-minute load average against
 * the saturation bar (guard 5 — the uniform same-priority inflation no
 * kernel sees), the calibration kernel re-read (guard 3, calibration-
 * class: it fires on the forced leg too), the pin's own round times
 * spread-checked (guard 4), and the gate's probe workload re-run against
 * its gate-time floor (spread-class, bypassed by the forced leg).
 * `probe` is the gate's probe workload and `probeMinMs` its fastest
 * gate-time rep; `readings` are the pin's own round-time arrays. Returns
 * true when the clock reads loaded and the pin must skip-and-return
 * (t.skip() does not stop a test body, so ALWAYS pair with an immediate
 * return); false when the clock re-validated quiet and the assertions may
 * run.
 */
export function revalidateWallPin(
  t: TestContext,
  probe: () => void,
  probeMinMs: number,
  ...readings: number[][]
): boolean {
  if (skipOnSaturatedMachine(t)) return true;
  if (skipOnReloadedMachine(t)) return true;
  if (skipOnMidPinChurn(t, ...readings)) return true;
  if (!wallPinsForced()) {
    const rerun = churnReading(probe);
    if (probeDriftedPastFloor(probeMinMs, rerun.min)) {
      t.skip(probeDriftSkipMessage(probeMinMs, rerun.min));
      return true;
    }
  }
  return false;
}
