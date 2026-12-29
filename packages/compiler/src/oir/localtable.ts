/**
 * The local-table densifier for the OIR passes that append fresh slots.
 *
 * The pipeline's invariant on `IrFunc.locals` is position == index: the
 * array lists one row per slot 0..n-1 in slot order (the lowerer's
 * `makeLocal` mints `index: this.locals.length`, and `legalizeOir`
 * appends the block-argument rows in increasing slot order), and several
 * emit-side heuristics read `fn.locals[slot]` positionally. An OIR pass
 * that invents fresh slots AFTER the construction must keep the
 * invariant, so it hands its rows here: this module appends them — and
 * the construction's own block-argument rows, which live above the
 * original table — in increasing slot order, with each row carrying the
 * descriptor the consumer expects:
 *
 * - a block-argument slot takes exactly the row `legalizeOir` spells
 *   (the carried slot's descriptor, `isParam: false`, `isTemp: false`,
 *   the `oir$arg` name), so the legalizer's own push becomes a no-op
 *   (the `localOf.has(v.slot)` guard skips it);
 * - a pass's own slot takes the descriptor the pass chose (the hoisted
 *   header-word rows are plain non-heap i32, the strength register is
 *   its multi-write non-temp i32).
 */

import type { IrFunc, IrLocal } from "../ir.js";
import type { OirFunc } from "./form.js";

/** One pass-created row: the slot it names and the row to append for it. */
export interface ExtraLocalRow {
  slot: number;
  row: IrLocal;
}

/**
 * Append every missing row (the construction's block-argument slots and
 * the pass's extras) to `fn.locals` in increasing slot order, restoring
 * position == index over the whole table. Idempotent: a slot already in
 * the table is left alone.
 */
export function densifyLocalTable(
  fn: Pick<IrFunc, "locals">,
  oir: OirFunc,
  extras: Iterable<ExtraLocalRow>,
): void {
  const rows = new Map<number, IrLocal>();
  for (const l of fn.locals) rows.set(l.index, l);
  const need = new Map<number, IrLocal>();
  for (const v of oir.values) {
    if (v.kind !== "param" || rows.has(v.slot) || need.has(v.slot)) continue;
    const from = rows.get(v.carriedSlot!);
    if (from === undefined) continue; // legalize's own bail names it
    need.set(v.slot, { ...from, index: v.slot, name: `oir$arg${v.id}`, isParam: false, isTemp: false });
  }
  for (const e of extras) {
    if (!rows.has(e.slot) && !need.has(e.slot)) need.set(e.slot, e.row);
  }
  for (const slot of [...need.keys()].sort((a, b) => a - b)) {
    fn.locals.push(need.get(slot)!);
  }
}
