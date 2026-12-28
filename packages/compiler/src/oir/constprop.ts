/**
 * The optimization IR's step-2 pass driver: constant propagation + GVN
 * over the SSA form, per function, with the all-or-nothing bail
 * (spec/internals/optimization-ir.md, decision 4, step 2).
 *
 * The invariant that shapes this driver — the one the pipeline's
 * configuration law rests on:
 *
 *   THE OIR PASS IS THE CONSTPROP STEP. When the pipeline runs with
 *   `optPipeline: "oir"`, this pass replaces the MIR constprop for every
 *   function it can model (lowerToOir → foldAndGvn → legalizeOir, the
 *   legalized body spliced back in place of the original), and a function
 *   whose conversion bails falls back to the MIR constprop pass's own
 *   per-function treatment INSIDE this pass — the legacy module walk never
 *   runs beside it. Exactly one constprop path touches any one function:
 *   the OIR rewrite for a modeled function, the MIR pass for a bailed
 *   one, never both. The legacy pipeline (the default `optPipeline:
 *   "legacy"`) runs the MIR pass alone and is byte-identical to the
 *   pipeline this record found.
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

import type { IrModule } from "../ir.js";
import { propagateConstantsInFunc, type ConstPropResult } from "../constprop.js";
import { lowerToOir, OirBail } from "./form.js";
import { foldAndGvn } from "./fold.js";
import { legalizeOir } from "./legalize.js";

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
      propagateConstantsInFunc(fn, legacy);
      result.bailedFuncs++;
    }
  }
  result.folded += legacy.folded;
  result.cse += legacy.cse;
  result.clonedEntries = legacy.clonedEntries;
  return result;
}
