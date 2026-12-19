import { performance } from "node:perf_hooks";
import type { TestContext } from "node:test";

/**
 * The wall-clock pin law. The repo's normal operating mode is several lanes
 * building and testing at once, and a pin that compares program times reds
 * under that load even when the pass it pins is fine. So every wall pin in
 * the default suites follows one law:
 *
 * - Probe the machine for churn FIRST with a cheap 3-rep run of a reference
 *   workload, and when the spread is visible, skip BEFORE the full timed
 *   run — cleanly: `t.skip()` + an immediate `return`. Skipping does not
 *   stop a test body: any assert after a skip still executes and still
 *   throws, and node --test then reports the test as failed while the
 *   summary still counts it as skipped (fail 0) but exits 1. That split is
 *   exactly the poisoned-gate red the guard exists to prevent, so a skipped
 *   wall pin must return at once and never reach an assertion.
 * - `RHO_WALLPINS=1` is the explicit quiet leg: the probe is bypassed and
 *   the assertions always run. Run it when the machine is known quiet and
 *   the wall laws must actually answer.
 *
 * The checksum / lowering-shape pins around every wall pin read the IR and
 * the wasm bytes, never the clock; they are load-immune and keep passing
 * unconditionally.
 */

/** A quiet core answers within a few percent round to round; 1.5x is churn. */
const CHURN_FACTOR = 1.5;

/** Probe reps: few enough to stay cheap, enough for a median (odd count). */
const PROBE_REPS = 3;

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

/**
 * Skip cleanly on churn unless the quiet leg forced the pin. Returns true
 * when the caller must `return` at once (skip was requested); false when
 * the wall assertions should run. ALWAYS pair with an immediate return:
 * `if (skipWallPin(t, reading)) return;`
 */
export function skipWallPin(t: TestContext, reading: ChurnReading): boolean {
  if (wallPinsForced() || !reading.churning) return false;
  t.skip(
    `the machine is under visible parallel load (probe median ${reading.median.toFixed(1)}ms vs its own min ${reading.min.toFixed(1)}ms) — the wall pins need a quiet run (RHO_WALLPINS=1 forces them)`,
  );
  return true;
}
