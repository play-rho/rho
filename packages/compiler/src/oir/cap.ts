/**
 * The substrate's per-function size budget: ONE constant and ONE capped
 * counter for every gate that declines the structured-SSA conversion for
 * an oversized body — the facts layer's substrate gate (facts.ts's
 * buildSubstrate, which oir-bounds reads through formDeclineOf) and the
 * three per-pass pre-gates (hoist, strength, unroll) that decline before
 * building their own form.
 *
 * **What the cap is.** A deterministic bound, not a measured knee: above
 * it the conversion declines all-or-nothing (the function keeps its
 * original body, the census names `substrate-cap`), so no body however
 * large can push the layer's walks past the bounded shape every one of
 * them spells. It is the layer's soundness valve, and it stays one.
 *
 * **What the value measures.** The construction ran near-linear through
 * 262144 instructions with no knee (lab/results/facts-cap-curve.json —
 * the scalar family 2.2x per 2x, the match family 2.4-2.6x per 2x, both
 * measured cap-off through 262144), and every per-function pass walk on
 * the form reads <= linear on the same ladders (the perfscan record's
 * phase attribution: oir-bounds 1.14x per 2x, constprop 1.41x, emit
 * 1.09x across the match ladder's under-cap face). The previous value
 * (131072) sat mid-range of that measured-linear span, and because five
 * gates carried it as one duplicated constant the whole optimization
 * layer declined as a CLIFF there: a 220425-instruction body read
 * oir-bounds 5.9 ms where the 110232-instruction body beside it read
 * 307.0 ms, while the ungated faces (constprop, vectorize, emit) scaled
 * linearly through both — the discontinuity lab/notes/
 * perf-opportunities-2026-12-31.md's opportunity 2 named. The raise to
 * the measured span's edge makes the decline PROPORTIONAL where the cost
 * is measured-linear: the over-cap body pays walls proportional to the
 * under-cap body's (the A/B record lab/results/capsmooth-ab-2026-12-31.json
 * holds both faces' ladders), and the cap keeps its valve role at the
 * edge of what the construction is measured to absorb.
 *
 * **What stays hard-gated elsewhere.** The quadratic shapes keep their
 * own gates at their own values — legalize.ts's REPAIR_INSTR_CAP (the
 * move-repair walk's per-join state unions are O(arms^2) on a deep match
 * chain, the 12-31 soak cure's own measured law) stays at 131072 on the
 * MATERIALIZED body it walks. One bounded-walk law, two constants, each
 * citing its own record.
 */

import type { IrInstr } from "../ir.js";

/** The substrate's per-function instruction budget (see the module header). */
export const SUBSTRATE_INSTR_CAP = 262144;

/**
 * The body's instruction count, capped early: the walk stops the moment
 * the count passes the budget (a huge body's count reads as "over the
 * cap" without walking the whole of it — the decline's own cost stays
 * bounded too). Explicit frame stack: a deep match chain nests one `if`
 * per arm and makes a recursive walk overflow.
 */
export function countBodyInstrs(body: IrInstr[]): number {
  let n = 0;
  const stack: IrInstr[][] = [body];
  while (stack.length > 0 && n <= SUBSTRATE_INSTR_CAP) {
    const list = stack.pop()!;
    for (const instr of list) {
      n++;
      if (n > SUBSTRATE_INSTR_CAP) return n;
      switch (instr.k) {
        case "if":
          stack.push(instr.then, instr.else);
          break;
        case "while":
          stack.push(instr.condInstrs, instr.body);
          break;
        case "switch":
          for (const c of instr.cases) stack.push(c.body);
          stack.push(instr.fallback);
          break;
        case "blockScope":
          stack.push(instr.body);
          break;
        default:
          break;
      }
    }
  }
  return n;
}
