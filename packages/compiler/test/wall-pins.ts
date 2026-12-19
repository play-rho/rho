import { performance } from "node:perf_hooks";
import type { TestContext } from "node:test";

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

/**
 * The calibration kernel's fixed workload: 5,000,000 xorshift32 steps with
 * a mod-97 accumulate. The loop body is data-independent and loop-carried
 * (x feeds the next round), so V8 cannot vectorize, hoist or short-cut it;
 * every iteration executes the same instruction sequence on every machine.
 */
export const KERNEL_ITERATIONS = 5_000_000;

/**
 * The kernel's checksum: the accumulated value at KERNEL_ITERATIONS
 * iterations. Pure int32 arithmetic is exactly specified, so this is the
 * same number on every machine and every V8 that implements the spec. If
 * it ever drifts, the kernel's work changed (a bad edit, a JIT that breaks
 * integer semantics) and its timings are meaningless — calibrationReading
 * throws rather than comparing a different kernel against the old anchor.
 */
export const KERNEL_CHECKSUM = 240038721;

/**
 * Quiet anchor: the fastest timed kernel rep observed on the reference
 * machine with nothing else running. Measured 2026-12-19 on Apple M4 Pro
 * (8P+4E), Node 24/26, darwin — min-of-5 reps, best of repeated process
 * runs: 8.03ms (runs landed 8.03–8.45ms, holding even under other lanes'
 * ambient builds). This constant IS the reference band; its date and
 * machine class are part of the contract. When a pin moves or the machine
 * class changes, re-measure and update this one line.
 */
export const CALIBRATION_REFERENCE_MS = 8.0;

/**
 * When the observed kernel time exceeds the anchor by this factor, the
 * machine is uniformly slow right now and every wall pin skips. Chosen
 * against both sides of the error:
 *
 * - Detection: uniformly depressed clocks measured 5.7x-50x over the anchor
 *   (background-QoS throttling on a saturated reference machine), and the
 *   moderate band 3.3x-3.6x is the tail the pins' own headroom cannot
 *   absorb (the flat ceilings carry 4-8x over quiet work, so uniform
 *   slowdowns past ~4x manufacture false reds). 2.5x catches the observed
 *   band with margin.
 * - False skips: a machine class whose quiet kernel runs more than 2.5x
 *   slower than an M4 Pro would skip forever (see the header's honest
 *   statement). 2.5x sits above every quiet reading observed on the
 *   reference class (worst 1.05x under other lanes' builds) while staying
 *   under the inflation the ceilings cannot survive. Boundary: strictly
 *   greater than anchor * factor is loaded; exactly at it is healthy.
 */
export const CALIBRATION_LOAD_FACTOR = 2.5;

/** Calibration warm-up reps before the timed reps (JIT tier-up). */
const CALIBRATION_WARM_REPS = 2;

/** Timed calibration reps; the min is the load-robust estimator. */
const CALIBRATION_REPS = 5;

export interface ChurnReading {
  /** True when the median rep ran visibly slower than the fastest rep. */
  churning: boolean;
  median: number;
  min: number;
}

export type LoadVerdict = "healthy" | "loaded";

export interface CalibrationReading {
  verdict: LoadVerdict;
  /** Fastest timed kernel rep in this process (ms). */
  observedMs: number;
  /** The in-source quiet anchor (CALIBRATION_REFERENCE_MS). */
  referenceMs: number;
  /** observedMs / referenceMs. */
  ratio: number;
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
 * The fixed-instruction calibration kernel: xorshift32 plus a mod-97
 * accumulate over the state. Integer-only, allocation-free, I/O-free, and
 * untouched by anything the rho compiler produces or does — that last part
 * is the point (see the header): a compile regression cannot slow a loop
 * it never compiles, so "loaded" from this kernel can only mean the clock
 * is genuinely misbiased.
 */
function calibrationKernel(iterations: number): number {
  let x = 0x9e3779b9 | 0;
  let acc = 0;
  for (let i = 0; i < iterations; i++) {
    x = (x ^ (x << 13)) | 0;
    x = (x ^ (x >>> 17)) | 0;
    x = (x ^ (x << 5)) | 0;
    acc = (acc + ((x >>> 0) % 97)) | 0;
  }
  return acc;
}

/**
 * The pure decision: no wall clock runs inside, so tests can drive it with
 * synthetic numbers. Strictly over the factor boundary is loaded; exactly
 * at it is healthy.
 */
export function classifyCalibration(
  observedMs: number,
  referenceMs: number = CALIBRATION_REFERENCE_MS,
  loadFactor: number = CALIBRATION_LOAD_FACTOR,
): CalibrationReading {
  const ratio = observedMs / referenceMs;
  const verdict: LoadVerdict = ratio > loadFactor ? "loaded" : "healthy";
  return { verdict, observedMs, referenceMs, ratio };
}

/**
 * One calibrated measurement in this process: warm the JIT, then time
 * CALIBRATION_REPS kernel runs and classify the fastest (background load
 * only ever inflates a reading, never deflates it below the true cost).
 * Throws when the kernel's checksum drifts — a changed kernel cannot be
 * compared against the anchor honestly (see KERNEL_CHECKSUM).
 */
export function calibrationReading(): CalibrationReading {
  let sum = 0;
  for (let i = 0; i < CALIBRATION_WARM_REPS; i++) sum = (sum + calibrationKernel(KERNEL_ITERATIONS)) | 0;
  const reads: number[] = [];
  for (let i = 0; i < CALIBRATION_REPS; i++) {
    const t0 = performance.now();
    sum = (sum + calibrationKernel(KERNEL_ITERATIONS)) | 0;
    reads.push(performance.now() - t0);
  }
  const expected = (KERNEL_CHECKSUM * (CALIBRATION_WARM_REPS + CALIBRATION_REPS)) | 0;
  if (sum !== expected) {
    throw new Error(
      `the calibration kernel's checksum drifted (${sum} vs ${expected}) — its work is no longer what CALIBRATION_REFERENCE_MS anchored`,
    );
  }
  const observedMs = Math.min(...reads);
  return classifyCalibration(observedMs);
}

/** The one consistent skip reason every calibration skip carries. */
export function calibrationSkipMessage(reading: CalibrationReading): string {
  return (
    `the machine is uniformly slow right now (calibration kernel ${reading.observedMs.toFixed(1)}ms vs its quiet reference ${reading.referenceMs.toFixed(1)}ms — ${reading.ratio.toFixed(1)}x, guard factor ${CALIBRATION_LOAD_FACTOR}x); uniform slowdown has no churn spread to see, so this gate is what catches it — the wall pins need a quiet or near-reference run (RHO_WALLPINS=1 cannot force them past this guard; if this machine class is genuinely slower, re-measure CALIBRATION_REFERENCE_MS in wall-pins.ts)`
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
