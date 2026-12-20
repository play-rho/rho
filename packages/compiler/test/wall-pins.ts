import { performance } from "node:perf_hooks";
import type { TestContext } from "node:test";
import { CALIBRATION_LOAD_FACTOR, calibrationReading } from "../src/calibration.js";
import type { CalibrationReading } from "../src/calibration.js";

/**
 * The calibration core — the kernel, the quiet anchor and the factor, with
 * the pure classifier and the one calibrated reading — lives in
 * `src/calibration.ts` and is re-exported here: the wall pins, the lab's
 * quiet gates (lab/walls-retake.mjs) and the CLI's `rho bench` gate all
 * read the same constants from the same module, so the anchor cannot drift
 * between the suites and the command.
 */
export {
  CALIBRATION_LOAD_FACTOR,
  CALIBRATION_REFERENCE_MS,
  KERNEL_CHECKSUM,
  KERNEL_ITERATIONS,
  calibrationReading,
  classifyCalibration,
} from "../src/calibration.js";

/**
 * The wall-clock pin law. The repo's normal operating mode is several lanes
 * building and testing at once, and a pin that compares program times reds
 * under that load even when the pass it pins is fine. So every wall pin in
 * the default suites follows one law, enforced by two guards:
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
const CHURN_FACTOR = 1.5;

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
