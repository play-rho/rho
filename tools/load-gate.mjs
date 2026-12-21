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
 * - the fixed-kernel calibration (packages/compiler/src/calibration.ts,
 *   the one source of truth behind the wall pins, the lab quiet gates and
 *   `rho bench`): a uniformly slow clock skips the leg with the observed
 *   ratio named. This is a calibration-class guard — no force flag gets
 *   past it, the same split RHO_WALLPINS=1 has.
 * - the 1-minute load average against the shared saturation bar
 *   (calibration.ts's SATURATION_LOADAVG_PER_CORE, the same constant the
 *   wall pins' guard 5 reads), deliberately not the walls-retake recipe's
 *   quiet bar (< 1.5): the fast suite's normal operating mode is several
 *   lanes at once — it legitimately rides a heavy load average on a
 *   working day — and the wall pins' darwin-corner note explains why the
 *   kernel alone cannot see same-priority saturation. The bar sits just
 *   under the band where runners were observed dying (load 130-230, about
 *   11-19x cores), far above the working-day band, so a saturated machine
 *   skips its spawn storms cleanly while a merely busy one keeps every
 *   leg's protective value.
 *
 * A skip is a named line, never a silent one: the reason carries both
 * readings, the bar and the remedy, and the suite still exits 0.
 * RHO_LOADGATE=1 forces past the load bar (an operator's explicit leg on
 * a machine they know) but never past the calibration band.
 */

import os from "node:os";
import {
  CALIBRATION_LOAD_FACTOR,
  SATURATION_LOADAVG_PER_CORE,
  calibrationReading,
} from "../packages/compiler/dist/src/calibration.js";

/**
 * The pure decision, no wall clock inside, so tests can drive it with
 * synthetic numbers: `calibration` is a calibrationReading-shaped verdict
 * (verdict, observedMs, referenceMs, ratio), `guardFactor` the calibration
 * guard's factor (CALIBRATION_LOAD_FACTOR), `loadavg1m` the 1-minute load
 * average, `cores` the core count the saturation bar multiplies, `force`
 * whether RHO_LOADGATE=1 was set. Returns false when the machine may run,
 * otherwise the named skip reason. At the bar is already saturated
 * (strictly under it runs — the house boundary convention).
 */
export function loadGateDecision({ calibration, guardFactor, loadavg1m, cores, force }) {
  if (calibration.verdict === "loaded") {
    return (
      `machine uniformly slow (calibration kernel ${calibration.observedMs.toFixed(1)}ms vs its quiet reference ${calibration.referenceMs.toFixed(1)}ms — ${calibration.ratio.toFixed(1)}x, guard factor ${guardFactor}x)` +
      ` — the spawn-heavy legs skip rather than run their compile-and-spawn storms on a misbiased clock (RHO_LOADGATE=1 cannot force past this guard; if this machine class is genuinely slower, re-measure CALIBRATION_REFERENCE_MS in the compiler's calibration.ts)`
    );
  }
  const saturationBar = SATURATION_LOADAVG_PER_CORE * cores;
  if (loadavg1m < saturationBar) return false;
  if (force) return false;
  return (
    `machine saturated (1-minute load average ${loadavg1m.toFixed(1)} over the saturation bar ${saturationBar} — ${SATURATION_LOADAVG_PER_CORE}x ${cores} cores; calibration healthy at ${calibration.ratio.toFixed(2)}x)` +
    ` — the spawn-heavy legs skip rather than pile their process storms onto a saturated machine (the runner itself dies there, which no assertion survives); RHO_LOADGATE=1 forces past the load bar, never past the calibration band`
  );
}

/**
 * The skip reason when this file's spawn-heavy leg must not run, or false
 * when the machine may. Cheap on purpose — a few kernel reps and one load
 * sample — because every leg pays it at file load.
 */
export function loadGateSkip() {
  return loadGateDecision({
    calibration: calibrationReading(),
    guardFactor: CALIBRATION_LOAD_FACTOR,
    loadavg1m: os.loadavg()[0],
    cores: os.availableParallelism(),
    force: process.env.RHO_LOADGATE === "1",
  });
}
