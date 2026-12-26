/**
 * The optimization-IR spike's compatibility surface (dev-only, test tree).
 *
 * The spike WAS the shape evidence for the optimizer's architecture
 * decision record (`spec/internals/optimization-ir.md`, decision 1) — the
 * structured-SSA form with block arguments, built from one MIR function
 * body at a time, carrying the queries the dataflow passes consume
 * (dominance, use-def), a minimal declared-law rewrite demo (constant
 * folding + scoped GVN over pure scalar ops), and the legalization back
 * to the structured MIR the existing emitter already spells. Migration
 * step 2 productionized exactly that substance: it lives under
 * `src/oir/` now (form.ts, fold.ts, legalize.ts, constprop.ts), obeys
 * the browser-compatibility law, and reaches the pipeline only through
 * the `oir-constprop` descriptor behind the `optPipeline` configuration
 * — the record's decision 4, gated. This module keeps the spike's names
 * over the production modules so its own suite, the ADR freshness pin
 * and the lab driver (lab/ssa-spike/run.mjs) keep addressing the one
 * implementation; it adds nothing of its own.
 */

export { lowerToOir as toSsa, dominates, immediateDominator, OirBail as Bail, replaceUses, usesOf } from "../src/oir/form.js";
export type { OirBlock as SsaBlock, OirEdge as SsaEdge, OirEnter as SsaEnter, OirFunc as SsaFunc, OirInstr as SsaInstr, OirTerm as SsaTerm, OirUse as SsaUse, OirValue as SsaValue } from "../src/oir/form.js";
export { foldAndGvn } from "../src/oir/fold.js";
export type { FoldGvnReport } from "../src/oir/fold.js";
export { legalizeOir as legalize } from "../src/oir/legalize.js";
export type { LegalizedOirBody as LegalizedBody } from "../src/oir/legalize.js";
