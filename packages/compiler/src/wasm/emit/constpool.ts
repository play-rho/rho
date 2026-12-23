// The aggregate-constant pool's pruned data segments: the liveness walk over the kept functions' `constAddr` mentions, the dep closure, and the maximal runs at original offsets — kept out of module.ts (the split-layout ceiling).

import { IrFunc, IrInstr, IrModule } from "../../ir.js";
import { setConstPoolEmit } from "./state.js";

/** The pruned pool's emit plan: the data segments and their byte weight. */
export interface ConstPoolPlan {
  /** One segment per maximal run of live objects, at the builder's original offsets. */
  segments: { addr: number; bytes: number[] }[];
  /** The live objects' total byte weight (the report's `constPoolBytes`). */
  bytesTotal: number;
  /**
   * The live objects' ids, in id order — the string pool's own liveness walk
   * reads their bytes (a live object's slots may point at pool literals, and
   * only a live object's pointers root their literals; see strpool.ts).
   */
  liveObjects: number[];
}

/** Walk every instruction of one body, nested bodies included, in order. */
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

/**
 * Prune the module's constant pool with the tree shaking and plan its
 * segments. The kept functions' `constAddr` mentions root their objects,
 * each object's deps root its nested ones, and only the live objects ride
 * the data section — in runs at their original offsets (the builder's baked
 * pointers never move; a pruned object's span is simply not emitted, and
 * `heapStart` keeps its upper-bound reservation like the closure pool's
 * own). The mention map feeds the instruction emitter; a `constAddr` whose
 * constant pruned cannot exist — every mention lives in a kept body by
 * construction, so the missing-entry throw is the internal-error guard.
 * With no pool at all the emitter's map clears (a stale map across builds
 * would name last build's addresses).
 */
export function planConstPoolSegments(module: IrModule, keptFuncs: IrFunc[]): ConstPoolPlan {
  if (module.constPool === undefined) {
    setConstPoolEmit(undefined);
    return { segments: [], bytesTotal: 0, liveObjects: [] };
  }
  const pool = module.constPool;
  const rootIdByName = new Map<string, number>();
  pool.objects.forEach((obj, id) => {
    if (obj.name !== undefined) rootIdByName.set(obj.name, id);
  });
  const live = new Set<number>();
  const liveStack: number[] = [];
  for (const fn of keptFuncs) {
    walkBody(fn.body, (instr) => {
      if (instr.k !== "constAddr") return;
      const id = rootIdByName.get(instr.name);
      if (id !== undefined && !live.has(id)) {
        live.add(id);
        liveStack.push(id);
      }
    });
  }
  while (liveStack.length > 0) {
    for (const dep of pool.objects[liveStack.pop()!]!.deps) {
      if (!live.has(dep)) {
        live.add(dep);
        liveStack.push(dep);
      }
    }
  }
  const emitMap = new Map<string, number>();
  for (const [name, id] of rootIdByName) {
    if (live.has(id)) emitMap.set(name, pool.base + pool.objects[id]!.offset);
  }
  setConstPoolEmit(emitMap);
  // Maximal runs of live objects, one segment per run: each run's bytes
  // start zeroed, every live object copied at its own offset.
  const liveSorted = [...live].sort((a, b) => pool.objects[a]!.offset - pool.objects[b]!.offset);
  const segments: { addr: number; bytes: number[] }[] = [];
  let runStart = -1;
  let runEnd = -1;
  const flushRun = (): void => {
    if (runStart < 0) return;
    const bytes = new Array<number>(runEnd - runStart).fill(0);
    for (const id of liveSorted) {
      const obj = pool.objects[id]!;
      if (obj.offset < runEnd && obj.offset + obj.bytes.length > runStart) {
        for (let i = 0; i < obj.bytes.length; i++) {
          bytes[obj.offset - runStart + i] = obj.bytes[i]!;
        }
      }
    }
    segments.push({ addr: pool.base + runStart, bytes });
    runStart = -1;
    runEnd = -1;
  };
  for (const id of liveSorted) {
    const obj = pool.objects[id]!;
    if (runStart < 0) {
      runStart = obj.offset;
      runEnd = obj.offset + obj.bytes.length;
    } else if (obj.offset <= runEnd) {
      runEnd = Math.max(runEnd, obj.offset + obj.bytes.length);
    } else {
      flushRun();
      runStart = obj.offset;
      runEnd = obj.offset + obj.bytes.length;
    }
  }
  flushRun();
  let bytesTotal = 0;
  for (let i = 0; i < pool.objects.length; i++) {
    if (live.has(i)) bytesTotal += pool.objects[i]!.bytes.length;
  }
  const liveObjects: number[] = [];
  for (let i = 0; i < pool.objects.length; i++) {
    if (live.has(i)) liveObjects.push(i);
  }
  return { segments, bytesTotal, liveObjects };
}
