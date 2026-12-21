/**
 * The load gate for the spawn-heavy tool legs — the .mjs twin of the
 * compiler's wall-pin guard (packages/compiler/test/wall-pins.ts) with a
 * different job: the wall pins keep assertions off a misbiased clock, this
 * gate keeps the spawn-heavy legs off a saturated machine, because the
 * failure there is not a false red but a dead run. Under extreme
 * oversubscription whole node test-runner processes die mid-run
 * ("Interrupted while running", "Promise resolution is still pending but
 * the event loop has already resolved") with zero assertion failures among
 * the surviving children — no assertion survives its own runner. Observed
 * 2026-12-22 with ten-plus concurrent suites on the 12-core reference
 * machine: load 130-230, swap pressure, runner processes dead while their
 * siblings passed every check.
 *
 * The gate is the pre-flight each of those legs pays ONCE at file load,
 * two signals, the same constants every other guard reads:
 *
 * - the fixed-kernel calibration (packages/compiler's calibration.ts, the
 *   one source of truth behind the wall pins, the lab quiet gates and
 *   `rho bench`): a uniformly slow clock skips the leg with the observed
 *   ratio named. This is a calibration-class guard — no force flag gets
 *   past it, the same split RHO_WALLPINS=1 has.
 * - the 1-minute load average against a SATURATION bar, deliberately not
 *   the walls-retake recipe's quiet bar (< 1.5): the fast suite's normal
 *   operating mode is several lanes at once — it legitimately rides a
 *   5-10x-cores load average on a working day — and the wall pins'
 *   darwin-corner note explains why the kernel alone cannot see
 *   same-priority saturation. The bar sits where runners start dying,
 *   inside the observed 11-19x-cores band, far above the working-day
 *   band, so a saturated machine skips its spawn storms cleanly while a
 *   merely busy one keeps every leg's protective value.
 *
 * A skip is a named line, never a silent one: the reason carries both
 * readings, the bar and the remedy, and the suite still exits 0.
 * RHO_LOADGATE=1 forces past the load bar (an operator's explicit leg on
 * a machine they know) but never past the calibration band.
 */

import os from "node:os";
import { CALIBRATION_LOAD_FACTOR, calibrationReading } from "../packages/compiler/dist/src/calibration.js";

/**
 * The saturation bar, per core, for the 1-minute load average. The
 * runner-death evidence sits at load 130-230 on the 12-core reference
 * machine (~11-19x); a normal multi-lane day rides 5-10x and must keep
 * running. The house boundary convention applies: exactly at the bar is
 * already saturated — stay under it to run.
 */
export const SATURATION_LOADAVG_PER_CORE = 10;

/**
 * The skip reason when this file's spawn-heavy leg must not run, or false
 * when the machine may. Cheap on purpose — a few kernel reps and one load
 * sample — because every leg pays it at file load.
 */
export function loadGateSkip() {
  const calibration = calibrationReading();
  const loadavg1m = os.loadavg()[0];
  if (calibration.verdict === "loaded") {
    return (
      `machine uniformly slow (calibration kernel ${calibration.observedMs.toFixed(1)}ms vs its quiet reference ${calibration.referenceMs.toFixed(1)}ms — ${calibration.ratio.toFixed(1)}x, guard factor ${CALIBRATION_LOAD_FACTOR}x)` +
      ` — the spawn-heavy legs skip rather than run their compile-and-spawn storms on a misbiased clock (RHO_LOADGATE=1 cannot force past this guard; if this machine class is genuinely slower, re-measure CALIBRATION_REFERENCE_MS in the compiler's calibration.ts)`
    );
  }
  const saturationBar = SATURATION_LOADAVG_PER_CORE * os.availableParallelism();
  if (loadavg1m < saturationBar) return false;
  if (process.env.RHO_LOADGATE === "1") return false;
  return (
    `machine saturated (1-minute load average ${loadavg1m.toFixed(1)} over the saturation bar ${saturationBar} — ${SATURATION_LOADAVG_PER_CORE}x ${os.availableParallelism()} cores; calibration healthy at ${calibration.ratio.toFixed(2)}x)` +
    ` — the spawn-heavy legs skip rather than pile their process storms onto a saturated machine (the runner itself dies there, which no assertion survives); RHO_LOADGATE=1 forces past the load bar, never past the calibration band`
  );
}
