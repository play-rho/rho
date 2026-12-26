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
 * incremental plan. The conversion surface today is straight-line +
 * `if` + `blockScope`: a `while`-bearing function is declined before the
 * conversion is attempted (the surface law in the driver below) because
 * the downstream loop passes own the loop spelling until they migrate
 * onto this form — the ADR's steps 3-6 — and the step-2 A/B measured a
 * converted loop as a net loss (up to 30x on the fir kernel).
 */

import type { IrModule } from "../ir.js";
import { propagateConstantsInFunc, type ConstPropResult } from "../constprop.js";
import { bodyBearsWhile, lowerToOir, OirBail } from "./form.js";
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
}

/**
 * Run the step-2 pass over the whole module: per function, convert to the
 * SSA form, fold and common under the declared laws, legalize back, and
 * splice the legalized body in place of the original — or, on a bail,
 * give the function the MIR constprop pass's own treatment. Mutates the
 * module in place; the counters are the caller's diagnostics.
 */
export function oirConstprop(module: IrModule): OirConstpropResult {
  const result: OirConstpropResult = { folded: 0, cse: 0, clonedEntries: 0, oirFuncs: 0, bailedFuncs: 0 };
  const legacy: ConstPropResult = { folded: 0, cse: 0, clonedEntries: 0 };
  for (const fn of module.funcs) {
    if (fn.extern !== undefined) continue; // no body to walk
    // The surface law, as measured by the step-2 A/B (lab/results/
    // oirgvn-round1.json and -round2.json): the pass declines a
    // `while`-bearing function. The loop is the one construct whose
    // spelling the downstream passes OWN — the bounds elision, the
    // pre-sizing rewrite, the LCG unroll, the counting-loop unroll, the
    // hoist, the strength reduction and the vectorizer all match the
    // lowerer's loop shape — and a legalized loop re-spells it (the
    // block-argument carriers, the operands named directly on the
    // compare, the copies where the lowerer's declares stood) into a
    // shape those matchers refuse. A converted loop lost every
    // downstream loop optimization on the round-1 A/B, up to 30x on the
    // fir kernel: the conversion's GVN win is intrabody, the losses are
    // the loop passes' whole payoff. Until the loop passes themselves
    // read this form (the ADR's steps 3-6), the loop spelling belongs to
    // them — the function takes the MIR pass's own treatment, byte for
    // byte. Straight-line, `if` and `blockScope` bodies carry no such
    // consumer; their GVN and fold rewrites are pure wins on the parity
    // gate. (The construction itself still models the loop — the form's
    // shape evidence and the steps it serves stand on that modeling;
    // this decline is the pass's, not the form's.)
    if (bodyBearsWhile(fn.body)) {
      propagateConstantsInFunc(fn, legacy);
      result.bailedFuncs++;
      continue;
    }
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
