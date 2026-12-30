/**
 * The optimization IR's step-2 pass driver: constant propagation + GVN
 * over the SSA form, per function, with the all-or-nothing bail
 * (spec/internals/optimization-ir.md, decision 4, step 2).
 *
 * The invariant that shapes this driver:
 *
 *   THIS PASS IS THE PIPELINE'S CONSTPROP STEP — the only one. Every
 *   function the substrate can model rides it whole (lowerToOir →
 *   foldAndGvn → legalizeOir, the legalized body spliced back in place
 *   of the original); a function whose conversion bails KEEPS ITS
 *   ORIGINAL BODY and the pass skips it, the bail reason counted in the
 *   result's census fields. There is no second constprop — the fallback
 *   retirement removed the MIR treatment; the substrate is the only
 *   optimizer.
 *
 * A bail is a named decline, never a second pipeline: the original body
 * compiles unchanged, and widening the modeled surface is the record's
 * incremental plan. The conversion surface is the whole instruction set
 * materialized as opaque leaves (form.ts's leaf law) over
 * `if`/`while`/`switch`/`blockScope` control with block arguments — NO
 * function declines for a loop. What still declines is the
 * function-level machinery the form cannot see (an extern has no body;
 * the value-struct writeback rewrites returns; guarded defers reference
 * the body from outside it), the shapes the all-or-nothing join laws
 * refuse, and the lawful gates (the substrate size cap, the locals
 * ceiling — a named decline-to-unoptimized, never a fallback pass).
 * Every bail names its reason — the per-reason tally is the census (a
 * shrinking bail set must not hide inside "no loop declines").
 */

import type { IrModule } from "../ir.js";
import { lowerToOir, OirBail } from "./form.js";
import { foldAndGvn } from "./fold.js";
import { legalizeOir } from "./legalize.js";
import { INLINE_LOCALS_CEILING, declaredSlotsOfRows } from "../inline.js";

/** The pass's tally: the rewrite counts plus the conversion split. */
export interface OirConstpropResult {
  /** Binops folded to constants. */
  folded: number;
  /** Redundant computations rewritten to a copy of the first. */
  cse: number;
  /**
   * Constant-table entries COPIED at control-flow splits and joins. The
   * substrate's tables are shared copy-on-write across arms, so the arm
   * splits copy none, whatever the arm count; the counter stays so a
   * regression back to per-arm cloning is a visible, pinnable number
   * instead of a silent wall change (the arm-count sharing pin reads
   * it). The one deliberate copy the law keeps, the blockScope
   * multi-exit snapshot's own-delta copy (childFrozen), lands here too —
   * never proportional to an arm count, never hidden.
   */
  clonedEntries: number;
  /** Functions converted and rewritten on the OIR form. */
  oirFuncs: number;
  /** Functions whose conversion declined (the original body kept whole). */
  bailedFuncs: number;
  /** The per-reason bail tally (reason code -> function count). The
   * census law: a bail set that only shrinks must not hide inside one
   * aggregate number — every reason names itself. */
  bailReasons: Record<string, number>;
}

/**
 * Run the step-2 pass over the whole module: per function, convert to the
 * SSA form, fold and common under the declared laws, legalize back, and
 * splice the legalized body in place of the original — or, on a bail,
 * keep the original body and count the reason. Mutates the module in
 * place; the counters are the caller's diagnostics.
 */
export function oirConstprop(module: IrModule): OirConstpropResult {
  const result: OirConstpropResult = {
    folded: 0,
    cse: 0,
    clonedEntries: 0,
    oirFuncs: 0,
    bailedFuncs: 0,
    bailReasons: {},
  };
  for (const fn of module.funcs) {
    if (fn.extern !== undefined) continue; // no body to walk
    try {
      const oir = lowerToOir(fn);
      const report = foldAndGvn(oir);
      const leg = legalizeOir(fn, oir);
      // The adoption gate: the legalized table REPLACES the function's own,
      // and its declared slot count scales with the body's SSA values, so a
      // huge body can push the emitted function past the engine's locals
      // ceiling — the module compiles, instantiate refuses. The same ceiling
      // the inliner's splice gate enforces: above it the adoption declines
      // with a named reason and the function keeps its original body — a
      // decline-to-unoptimized, never a fallback pass.
      if (declaredSlotsOfRows(leg.locals) > INLINE_LOCALS_CEILING) {
        throw new OirBail(
          "substrate-locals-ceiling",
          `the legalized table would declare ${declaredSlotsOfRows(leg.locals)} slots`,
        );
      }
      fn.body = leg.body;
      fn.locals = leg.locals;
      result.folded += report.folded;
      result.cse += report.commoned;
      result.oirFuncs++;
    } catch (err) {
      if (!(err instanceof OirBail)) throw err; // a real bug is never a bail
      // The all-or-nothing law: keep the original body whole and count
      // the reason — never a half-converted shape, never a second
      // constprop walk over any function.
      result.bailReasons[err.reason] = (result.bailReasons[err.reason] ?? 0) + 1;
      result.bailedFuncs++;
    }
  }
  return result;
}
