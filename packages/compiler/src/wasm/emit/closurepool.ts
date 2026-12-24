// The static-closures build's immortal closure pool (`EmitOptions.staticClosures`): the reservation and assignment walks over the lowered IR, kept out of module.ts (the split-layout ceiling).

import { IrFunc, IrInstr, IrModule } from "../../ir.js";
import { IMMORTAL_RC, i32LeBytes } from "../../lower/shared.js";

/** A non-capturing `allocClosure`: the site the pool folds. */
function isPoolSite(instr: IrInstr): instr is Extract<IrInstr, { k: "allocClosure" }> {
  return instr.k === "allocClosure" && instr.captures.length === 0;
}

/** Walk every instruction of one body, closure bodies included, in order. */
function walkBody(instrs: IrInstr[], visit: (instr: IrInstr) => void): void {
  const stack: IrInstr[][] = [instrs];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      visit(instr);
      if (instr.k === "if") stack.push(instr.else, instr.then);
      else if (instr.k === "switch") stack.push(...instr.cases.map((c) => c.body), instr.fallback);
      else if (instr.k === "while") stack.push(instr.body, instr.condInstrs);
      else if (instr.k === "blockScope") stack.push(instr.body);
    }
  }
}

/** One pool block's 8-aligned stride. */
function blockSize(instr: { size: number }): number {
  return (instr.size + 7) & -8;
}

/**
 * The pool reservation's UPPER BOUND in bytes: the distinct
 * (capture-layout tag, funcref-table slot) pairs over EVERY lowered function,
 * sized at each pair's 8-aligned block stride. The kept subset (the sites
 * whose functions survive tree-shaking) can only be smaller — the unused tail
 * stays below the heap start like the counter region's does. Zero when the
 * module has no non-capturing closure site at all.
 */
export function reserveClosurePool(module: IrModule): number {
  const pairSizes = new Map<string, number>();
  for (const fn of module.funcs) {
    walkBody(fn.body, (instr) => {
      if (isPoolSite(instr)) {
        const key = `${instr.typeId}:${instr.fnSlot}`;
        const size = blockSize(instr);
        const seen = pairSizes.get(key);
        if (seen === undefined || seen < size) pairSizes.set(key, size);
      }
    });
  }
  let bytes = 0;
  for (const size of pairSizes.values()) bytes += size;
  return bytes;
}

export interface ClosurePoolAssignment {
  /** Each kept non-capturing site's instruction -> its block's address. */
  addrs: Map<IrInstr, number>;
  /** The serialized blocks, one segment's payload (empty never returns). */
  bytes: number[];
}

/**
 * Assign the pool blocks: one per distinct (capture-layout tag, REMAPPED
 * slot) pair among the kept sites, laid out in deterministic kept-function
 * order at `base` — the address `reserveClosurePool`'s byte count was
 * reserved for, 8-aligned. The strides repeat the reservation's per-pair
 * sizes exactly, so the kept subset always fits the reserved bytes. Each
 * block carries the immortal strong word (the string-literal pool's law:
 * `rho_dup`/`rho_drop`/the weak twins range-check the address out, the
 * allocator never handed it out, `__rho_live_objects` never counts it), a
 * zero weak word, the capture-layout tag (the disposal walk's dispatch key,
 * unreachable — nothing frees a static block) and the remapped
 * funcref-table slot at +12 — the same slot word at the same offset every
 * closure shape carries, `callIndirect`'s one load path.
 */
export function assignClosurePool(
  keptFuncs: IrFunc[],
  slotRemap: Map<number, number> | undefined,
  base: number,
): ClosurePoolAssignment {
  const addrs = new Map<IrInstr, number>();
  const blocks: { typeId: number; slot: number; offset: number; size: number }[] = [];
  const blockByPair = new Map<string, number>();
  let poolOffset = 0;
  for (const fn of keptFuncs) {
    walkBody(fn.body, (instr) => {
      if (!isPoolSite(instr)) return;
      const slot = slotRemap?.get(instr.fnSlot) ?? instr.fnSlot;
      const size = blockSize(instr);
      const key = `${instr.typeId}:${slot}`;
      let idx = blockByPair.get(key);
      if (idx === undefined) {
        idx = blocks.length;
        blockByPair.set(key, idx);
        blocks.push({ typeId: instr.typeId, slot, offset: poolOffset, size });
        poolOffset += size;
      }
      addrs.set(instr, base + blocks[idx]!.offset);
    });
  }
  const bytes: number[] = [];
  for (const block of blocks) {
    bytes.push(
      ...i32LeBytes(IMMORTAL_RC),
      0, 0, 0, 0, // weak_rc
      ...i32LeBytes(block.typeId),
      ...i32LeBytes(block.slot),
    );
  }
  return { addrs, bytes };
}
