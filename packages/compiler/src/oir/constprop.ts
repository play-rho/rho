/**
 * The optimization IR's step-2 pass driver: constant propagation + GVN
 * over the SSA form, per function, with the all-or-nothing bail
 * (spec/internals/optimization-ir.md, decision 4, step 2).
 *
 * The invariant that shapes this driver — the one the pipeline's
 * configuration law rests on:
 *
 *   THIS PASS IS THE PIPELINE'S CONSTPROP STEP — the only one since the
 *   flip. Every function the substrate can model rides it whole
 *   (lowerToOir → foldAndGvn → legalizeOir, the legalized body spliced
 *   back in place of the original); a function whose conversion bails
 *   falls back to the MIR constprop treatment INSIDE this pass
 *   (`mirconstprop.ts`'s per-function walk). Exactly one constprop path
 *   touches any one function: the substrate rewrite for a modeled
 *   function, the MIR treatment for a bailed one, never both.
 *
 * The bail is the normal path for a body the substrate does not yet
 * model: the original body compiles unchanged through the MIR pass's
 * tables, and widening the modeled surface is exactly the record's
 * incremental plan. The conversion surface is the whole instruction
 * set materialized as opaque leaves (form.ts's leaf law) over
 * `if`/`while`/`switch`/`blockScope` control with block arguments — NO
 * function declines for a loop. What still bails is the function-level
 * machinery the form cannot see (an extern has no body; the value-struct
 * writeback rewrites returns; guarded defers reference the body from
 * outside it) and the shapes the all-or-nothing join laws refuse. Every
 * bail names its reason — the per-reason tally is the census (a
 * shrinking bail set must not hide inside "no loop declines").
 */

import { stepSpillRowSet, type IrModule } from "../ir.js";
import { propagateConstantsInFunc } from "./mirconstprop.js";
import { lowerToOir, OirBail } from "./form.js";
import { foldAndGvn } from "./fold.js";
import { legalizeOir } from "./legalize.js";
import { INLINE_LOCALS_CEILING, declaredSlotsOfRows } from "../inline.js";

/** The constprop step's counters: the result shape the compile result
 * carries (the MIR treatment's own counts folded in — the pipeline's one
 * constprop, whichever spelling a function took). */
export interface ConstPropResult {
  /** Operations replaced by a folded constant. */
  folded: number;
  /** Redundant computations rewritten to a copy of the first. */
  cse: number;
  /**
   * Constant-table entries COPIED at control-flow splits and joins. The
   * tables are shared copy-on-write across arms, so the arm splits copy
   * none, whatever the arm count; the counter exists so a regression
   * back to per-arm cloning is a visible, pinnable number instead of a
   * silent wall change (the arm-count sharing pin reads it). The one
   * deliberate copy the law keeps, the blockScope multi-exit snapshot's
   * own-delta copy (childFrozen), lands here too — never proportional to
   * an arm count, never hidden.
   */
  clonedEntries: number;
  /**
   * The conversion split: the functions whose conversion succeeded and
   * the ones that bailed to the MIR treatment, with the per-reason bail
   * tally (reason code -> function count — the census law: a shrinking
   * bail set must not hide inside one aggregate number). The
   * differential gate's census reads it.
   */
  oirFuncs?: number;
  bailedFuncs?: number;
  bailReasons?: Record<string, number>;
}

/** The pass's tally: the rewrite counts (OIR's and the bail fallback's
 * together, the shape the MIR result carries) plus the conversion split. */
export interface OirConstpropResult {
  /** Binops folded to constants (OIR's table and the bail fallback's). */
  folded: number;
  /** Redundant computations rewritten (OIR's commoning, the fallback's CSE). */
  cse: number;
  /** Table entries the bail fallback's copy-on-write layers copied. */
  clonedEntries: number;
  /** Functions converted and rewritten on the OIR form. */
  oirFuncs: number;
  /** Functions whose conversion bailed (they took the MIR treatment). */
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
 * give the function the MIR constprop pass's own treatment. Mutates the
 * module in place; the counters are the caller's diagnostics.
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
  const legacy: ConstPropResult = { folded: 0, cse: 0, clonedEntries: 0 };
  for (const fn of module.funcs) {
    if (fn.extern !== undefined) continue; // no body to walk
    let converted = false;
    try {
      const oir = lowerToOir(fn);
      const report = foldAndGvn(oir);
      const leg = legalizeOir(fn, oir);
      // The adoption gate: the legalized table REPLACES the function's own,
      // and its declared slot count scales with the body's SSA values, so a
      // huge body can push the emitted function past the engine's locals
      // ceiling — the module compiles, instantiate refuses. The same ceiling
      // the inliner's splice gate enforces: above it the adoption declines
      // with a named reason and the MIR treatment owns the function.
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
      converted = true;
    } catch (err) {
      if (!(err instanceof OirBail)) throw err; // a real bug is never a bail
      // The all-or-nothing law: keep the original body and give the
      // function the MIR pass's own treatment — never a half-converted
      // shape, and never a second constprop walk over a converted one.
      result.bailReasons[err.reason] = (result.bailReasons[err.reason] ?? 0) + 1;
    }
    if (!converted) {
      // The instrumented build's step sites ride the untouched body (a
      // bailed function was never converted, so its snapshots name the
      // metadata's own rows) — the MIR treatment's cleanup must respect
      // them as reads, or an init store whose binding row the site spills
      // is spliced as unread and the park reads a stale zero.
      propagateConstantsInFunc(
        fn,
        legacy,
        module.debugInfo !== undefined ? stepSpillRowSet(fn, module.debugInfo.frames) : undefined,
      );
      result.bailedFuncs++;
    }
  }
  result.folded += legacy.folded;
  result.cse += legacy.cse;
  result.clonedEntries = legacy.clonedEntries;
  return result;
}
