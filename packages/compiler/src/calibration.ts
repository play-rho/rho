/**
 * The fixed-instruction calibration kernel and its quiet anchor: the one
 * source of truth for the kernel, the anchor, the factor and the
 * saturation bar, shared by the compiler's wall pins (test/wall-pins.ts),
 * the lab's quiet gates (lab/walls-retake.mjs), the spawn-heavy tool legs'
 * load gate (tools/load-gate.mjs) and the CLI's `rho bench` gate. Wall
 *-clock code may compare a machine to this kernel; nothing else may
 * compare a timing to anything.
 *
 * The kernel is plain integer JS in the measuring process — no rho code, no
 * allocation, no I/O — so "loaded" from it can only mean the clock, never
 * the work being measured. Node-free by design (the global `performance`):
 * the compiler must stay browser-safe, and a host that can run JS can run
 * this gate.
 */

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

/**
 * The saturation bar for the 1-minute load average, in units of one core:
 * a machine whose 1-minute load average reaches SATURATION_LOADAVG_PER_CORE
 * times its core count is saturated, and at the bar is already saturated
 * (strictly under it runs — the house boundary convention). Both load
 * guards read this one constant: the wall pins' saturation re-read
 * (test/wall-pins.ts's guard 5) and the spawn-heavy tool legs' load gate
 * (tools/load-gate.mjs), so the boundary cannot drift between the suites.
 *
 * The number is set by two measured bands on the 12-core reference
 * machine, observed 2026-12-22:
 *
 * - A normal multi-lane working day rides 5-10x cores (60-120 load) and
 *   must keep running — the fast suite's protective value depends on it.
 * - Runner death sits at load 130-230 (~11-19x cores): under extreme
 *   oversubscription whole node test-runner processes died mid-run with
 *   zero assertion failures among the survivors — no assertion survives
 *   its own runner. 10x sits just under that band, far above the working
 *   day: a saturated machine skips its wall pins and spawn storms cleanly
 *   while a merely busy one keeps every leg running.
 *
 * This bar is deliberately not the walls-retake recipe's quiet gate
 * (< 1.5x): that gate measures a quiet machine worth taking measurements
 * on, while these guards only need to tell "busy but working" apart from
 * "saturated enough to bias every reading or kill the runner".
 */
export const SATURATION_LOADAVG_PER_CORE = 10;

/**
 * The dev-class absolute band, the ratio-floor pins' hosted-CI guard.
 * The ratio floors the tool pins judge (the numerics plant's parity bar,
 * the vec-refusal cure's simd/scalar floor) were measured on the
 * reference dev class — the machine class this file's anchor annotation
 * names — and the hosted runners red them deterministically with every
 * ratio-based guard healthy: one hosted x86_64 node-26 leg read the
 * planted parity at 0.90x against its 1.10x bar with all six calibration
 * windows healthy (0.99-1.23x, the poison bar never fired), and the
 * vec-refusal ratio leg read 0.820 simd/scalar against the 0.80 bar with
 * every calibration and churn guard green. Neither loaded nor bursty —
 * a different MACHINE: the runner's compute-to-memory shape compresses
 * the very benefit the floors pin, and no ratio the kernel reads can see
 * it, because the kernel reads ~parity there. The one cheap signal that
 * names the class is the calibration kernel's ABSOLUTE wall against the
 * dev class's recorded band.
 *
 * The band's derivation, from the records the pins carry: the dev-class
 * quiet kernel runs landed 8.03-8.45ms (1.004-1.056x — the anchor's own
 * annotation), ambient other-lane builds held the worst at 1.05x, and
 * the committed vec-refusal-cure record's gate readings are
 * 7.9556/8.1687ms (0.994x/1.021x) — the whole recorded dev population
 * sits inside [0.99x, 1.06x]. The high edge at 1.15x clears that
 * population with margin and still catches the hosted leg's observed
 * 1.23x tail; the low edge at 0.80x clears the recorded floor (0.994x)
 * by a fifth for a faster dev machine while catching a fast-core hosted
 * runner, whose relatively slower memory is exactly the compression
 * shape. A machine class genuinely outside the band skips by design —
 * the honest remedy is the anchor's own (re-measure
 * CALIBRATION_REFERENCE_MS and its annotation), and the band moves with
 * it: both edges ride the constant. RHO_WALLPINS=1 forces past,
 * uniformly with the other spread-class guards — and on the hosted
 * class the pin may then red: that is honest, the operator asked.
 */
export const DEV_CLASS_BAND_LOW_FACTOR = 0.8;
export const DEV_CLASS_BAND_HIGH_FACTOR = 1.15;
export const DEV_CLASS_BAND_LOW_MS = CALIBRATION_REFERENCE_MS * DEV_CLASS_BAND_LOW_FACTOR;
export const DEV_CLASS_BAND_HIGH_MS = CALIBRATION_REFERENCE_MS * DEV_CLASS_BAND_HIGH_FACTOR;

/** Calibration warm-up reps before the timed reps (JIT tier-up). */
const CALIBRATION_WARM_REPS = 2;

/** Timed calibration reps; the min is the load-robust estimator. */
const CALIBRATION_REPS = 5;

type LoadVerdict = "healthy" | "loaded";

export interface CalibrationReading {
  verdict: LoadVerdict;
  /** Fastest timed kernel rep in this process (ms). */
  observedMs: number;
  /** The in-source quiet anchor (CALIBRATION_REFERENCE_MS). */
  referenceMs: number;
  /** observedMs / referenceMs. */
  ratio: number;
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
 * The pure band decision, no wall clock inside so tests can drive it with
 * planted readings: strictly outside the dev-class band is out; exactly
 * at an edge is in (the house boundary convention, the same shape the
 * load factor applies). This is the hosted-CI class guard the ratio-floor
 * tool pins call beside their ratio-based guards — see the band
 * constants' comment above for why a class the kernel reads at parity
 * still needs an absolute gate.
 */
export function readsOutsideDevClassBand(observedMs: number): boolean {
  return observedMs < DEV_CLASS_BAND_LOW_MS || observedMs > DEV_CLASS_BAND_HIGH_MS;
}

/** The one consistent skip reason every dev-class band skip carries. */
export function devClassBandSkipMessage(observedMs: number): string {
  return (
    `the host's absolute kernel wall reads ${observedMs.toFixed(1)}ms against the dev-class band ${DEV_CLASS_BAND_LOW_MS.toFixed(1)}..${DEV_CLASS_BAND_HIGH_MS.toFixed(1)}ms — the hosted runner compresses the benefit ratios; the floor is a dev-class measurement (RHO_WALLPINS=1 forces past this guard; if this machine class is genuinely the new dev class, re-measure CALIBRATION_REFERENCE_MS in the compiler's calibration.ts, which the band rides)`
  );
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
