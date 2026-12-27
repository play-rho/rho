// The string-literal pool's pruned data segments: the liveness walk over the
// kept functions' pool mentions, kept out of module.ts beside constpool.ts
// (the same split-layout ceiling, the same pruning shape — the string-pool
// reachability).

import { IrFunc, IrInstr, IrModule, StringPoolEntry } from "../../ir.js";
import { STR_CAP, STR_DATA, STR_IDX } from "./layout.js";

/** One data segment as the plan carries it (the same shape datasection.ts builds). */
interface StringPoolSegment {
  addr: number;
  bytes: Uint8Array;
}

/** The pruned pool's emit plan: the data segments, their byte weight, and the live spans. */
interface StringPoolPlan {
  /** One segment per maximal run of live entries, at the lowering's original offsets. */
  segments: StringPoolSegment[];
  /** The live entries' total byte weight (what the section actually carries). */
  bytesTotal: number;
  /** The lowering's full pool weight (the upper bound `heapStart` still reserves). */
  totalBytes: number;
  /** Emitted entries. */
  liveEntries: number;
  /** All interned entries (the report's pruned line reads the difference). */
  totalEntries: number;
  /** Inclusive-exclusive live spans, in pool-relative offsets, in order —
   * the emit-time validator resolves every baked pool address against them. */
  spans: { start: number; end: number }[];
  /** Per segment (parallel to `segments`), the kept functions that root the
   * entries the run carries, in first-mention order — the report's
   * data-block roots (the analyzer's keep chains start at them). */
  runRoots: string[][];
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
 * Prune the module's string pool with the tree shaking and plan its segments.
 *
 * Every mention a kept function can bake roots its literal: the
 * `loadStaticString` instructions carry the object offset directly; the
 * lowering also bakes plain `i32.const` pool addresses (the trap records'
 * message pointers, the trace names) whose value resolves against the entry
 * map — either the object spelling or the data-pointer spelling (the header
 * is 24 bytes, so `addr - 24` names the object). The two spellings ride one
 * resolver, and a value that matches no entry is simply ignored: the pool
 * range holds ordinary integer constants too, and a missed resolution can
 * only over-approximate liveness, never miss one (a trap message whose
 * pointer resolved would be rooted; the walk errs on the side of keeping).
 *
 * Roots beyond the kept bodies: a live aggregate-constant object's slots
 * point at pool literals (the const builder wrote the object addresses —
 * a live object's literals are live with it); a kept optional extern's
 * namespace, field and unbound-trap literals ride the module's lookup table
 * (the helper's body bakes exactly those addresses); a debug build's
 * shadow-call-stack names (the map the prologues and call sites read — kept
 * functions only, which is what the kept-key filter holds).
 *
 * The kept entries emit in runs at their ORIGINAL offsets — the builder's
 * baked pointers never move (the aggregate-constant pool's own law) — and
 * `heapStart` keeps its whole-pool reservation: the pruned tail stays
 * zero memory below the heap, like the closure pool's own. With every entry
 * live the single run reproduces the unpruned bytes exactly.
 */
export function planStringPoolSegments(input: {
  module: IrModule;
  poolBase: number;
  keptFuncs: IrFunc[];
  keptExterns: IrFunc[];
  /** The aggregate-constant pool's live object ids (constpool.ts's plan). */
  liveConstObjects: number[];
  /** The const pool's per-object mentioning function (the constpool plan's
   * attribution), so a constant-rooted literal names the same kept function
   * its constant names. */
  constObjectMentions: ReadonlyMap<number, string>;
  /** The debug build's shadow-call-stack names, keyed by function name. */
  traceNames: Map<string, { ptr: number; len: number }> | undefined;
  /** The reachability walk's kept names (the trace map's kept keys root). */
  keptNames: Set<string>;
}): StringPoolPlan | undefined {
  const { module, poolBase, keptFuncs, keptExterns, liveConstObjects, constObjectMentions, traceNames, keptNames } = input;
  const pool = module.stringPool;
  const totalEntries = pool.entries.size;
  const totalBytes = pool.bytes.length;
  if (totalEntries === 0) return undefined;
  // The in-place marking: the ASCII flag
  // (bit 31 of the capacity word) and the side-index slot's absolute address
  // — both idempotent, both inside the entry's own span, so a run copied
  // from the marked blob carries them.
  for (const entry of pool.entries.values()) {
    let ascii = true;
    const data = entry.offset + STR_DATA;
    for (let i = 0; i < entry.len; i++) {
      if (pool.bytes[data + i]! >= 0x80) {
        ascii = false;
        break;
      }
    }
    if (ascii) {
      pool.bytes[entry.offset + STR_CAP + 3]! |= 0x80;
    }
    if (entry.idxOff !== undefined) {
      const addr = poolBase + entry.idxOff;
      const slot = entry.offset + STR_IDX;
      pool.bytes[slot] = addr & 0xff;
      pool.bytes[slot + 1] = (addr >>> 8) & 0xff;
      pool.bytes[slot + 2] = (addr >>> 16) & 0xff;
      pool.bytes[slot + 3] = (addr >>> 24) & 0xff;
    }
  }
  const byOffset = new Map<number, StringPoolEntry>();
  for (const entry of pool.entries.values()) byOffset.set(entry.offset, entry);
  const live = new Set<number>();
  const liveStack: number[] = [];
  // The first kept function each rooted entry attributes to — the data
  // blocks' roots (the keep chain starts at the mention's owner).
  const rootByOffset = new Map<number, string>();
  const root = (entry: StringPoolEntry, by: string): void => {
    if (!live.has(entry.offset)) {
      live.add(entry.offset);
      liveStack.push(entry.offset);
    }
    if (!rootByOffset.has(entry.offset)) rootByOffset.set(entry.offset, by);
  };
  // One resolver for both spellings the lowering bakes: the object pointer
  // (the offset itself) and the data pointer (the offset plus the 24-byte
  // header). A value in the pool range that names neither is an ordinary
  // integer constant — ignored, the over-approximation direction.
  const rootAt = (poolRelative: number, by: string): void => {
    const direct = byOffset.get(poolRelative);
    if (direct !== undefined) {
      root(direct, by);
      return;
    }
    const viaData = byOffset.get(poolRelative - STR_DATA);
    if (viaData !== undefined) root(viaData, by);
  };
  const rootAbsolute = (addr: number, by: string): void => {
    if (addr >= poolBase && addr < poolBase + totalBytes) rootAt(addr - poolBase, by);
  };
  const inPoolRange = (value: number): boolean => value >= poolBase && value < poolBase + totalBytes;
  // The kept bodies' own mentions.
  for (const fn of keptFuncs) {
    walkBody(fn.body, (instr) => {
      if (instr.k === "loadStaticString") {
        const entry = byOffset.get(instr.dataOffset);
        if (entry !== undefined) root(entry, fn.name);
        return;
      }
      // The lowering's baked pool pointers ride plain `const` instructions
      // (the trap records' message pointer/length, the trace pushes' names):
      // any i32 value inside the pool range resolves against the entry map.
      if (instr.k === "const" && typeof instr.value === "number" && inPoolRange(instr.value)) {
        rootAt(instr.value - poolBase, fn.name);
      }
    });
  }
  // A live aggregate-constant object's slots point at pool literals; the
  // entry attributes to the object's mentioning function (the keep chain
  // runs through the constant's own root — the mention map the const pool's
  // walk built carries the attribution).
  if (module.constPool !== undefined) {
    for (const id of liveConstObjects) {
      const bytes = module.constPool.objects[id]?.bytes;
      if (bytes === undefined) continue;
      const by = constObjectMentions.get(id);
      for (let at = 0; at + 4 <= bytes.length; at++) {
        const value = bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24);
        if (inPoolRange(value)) {
          if (by !== undefined) rootAt(value - poolBase, by);
          else {
            const direct = byOffset.get(value - poolBase);
            if (direct !== undefined) root(direct, "");
            else {
              const viaData = byOffset.get(value - poolBase - STR_DATA);
              if (viaData !== undefined) root(viaData, "");
            }
          }
        }
      }
    }
  }
  // A kept optional extern's literals: the lookup table's namespace, field
  // and unbound-trap pointers (the helper's body bakes exactly these).
  for (const fn of keptExterns) {
    const optional = fn.extern?.optional;
    if (optional === undefined) continue;
    rootAbsolute(optional.nsPtr, fn.name);
    rootAbsolute(optional.namePtr, fn.name);
    rootAbsolute(optional.msgPtr, fn.name);
  }
  // The debug build's shadow-call-stack names: the prologues and call sites
  // read the map by kept-function name (a kept body's call target is kept —
  // the reachability walk validates that), so the kept keys are the whole
  // truth.
  if (traceNames !== undefined) {
    for (const [name, entry] of traceNames) {
      if (!keptNames.has(name)) continue;
      rootAbsolute(entry.ptr, name);
    }
  }
  // The entries' spans: the object (24-byte header + data, 4-padded) plus,
  // for a non-ASCII literal, the side-index block behind it.
  const spanOf = (entry: StringPoolEntry): { start: number; end: number } => {
    let end = entry.offset + STR_DATA + ((entry.len + 3) & ~3);
    if (entry.idxOff !== undefined) {
      const count =
        pool.bytes[entry.idxOff]! |
        (pool.bytes[entry.idxOff + 1]! << 8) |
        (pool.bytes[entry.idxOff + 2]! << 16) |
        (pool.bytes[entry.idxOff + 3]! << 24);
      end = Math.max(end, entry.idxOff + 4 + 4 * count);
    }
    return { start: entry.offset, end };
  };
  const liveSorted = [...live].sort((a, b) => a - b);
  const spans: { start: number; end: number }[] = [];
  let bytesTotal = 0;
  for (const offset of liveSorted) {
    const span = spanOf(byOffset.get(offset)!);
    spans.push(span);
    bytesTotal += span.end - span.start;
  }
  // Maximal runs of live entries, one segment per run: each run's bytes
  // start zeroed, every live entry's span copied from the marked blob. The
  // run's roots are the attributed functions of the entries it carries, in
  // first-mention order (an unattributed entry — a dep constant whose
  // parent's mention the const walk could not name — contributes none).
  const segments: StringPoolSegment[] = [];
  const runRoots: string[][] = [];
  let runStart = -1;
  let runEnd = -1;
  let runMentions = new Map<string, true>();
  // The spans the in-flight run absorbed, accumulated as they merge — the
  // flush copies only these. Rescanning the whole span list per flush was
  // runs-times-spans (a tree-shaken pool of alternating live/dead entries
  // made every live entry a run of one and the flush quadratic); spans are
  // processed in start order and a gap separates the runs, so each span
  // belongs to exactly one run and the accumulated list copies the same
  // bytes in the same order.
  let runSpans: { start: number; end: number }[] = [];
  const flushRun = (): void => {
    if (runStart < 0) return;
    // The run's bytes start zeroed (a fresh Uint8Array is exactly that) and
    // every live entry's span copies in one `set` from the marked blob — the
    // per-element walk it replaced paid a read per byte.
    const bytes = new Uint8Array(runEnd - runStart);
    for (const span of runSpans) {
      if (span.start < runEnd && span.end > runStart) {
        bytes.set(pool.bytes.subarray(span.start, span.end), span.start - runStart);
      }
    }
    segments.push({ addr: poolBase + runStart, bytes });
    runRoots.push([...runMentions.keys()].filter((name) => name !== ""));
    runMentions = new Map();
    runSpans = [];
    runStart = -1;
    runEnd = -1;
  };
  for (const span of spans) {
    // The boundary first, the mention second: a flush resets the run's
    // root list, so the new run's first entry must attribute AFTER the
    // flush (attributing first would leak its root into the run before
    // the gap and leave the new run's list without it).
    if (runStart < 0) {
      runStart = span.start;
      runEnd = span.end;
    } else if (span.start <= runEnd) {
      runEnd = Math.max(runEnd, span.end);
    } else {
      flushRun();
      runStart = span.start;
      runEnd = span.end;
    }
    runSpans.push(span);
    const by = rootByOffset.get(span.start);
    if (by !== undefined) runMentions.set(by, true);
  }
  flushRun();
  return {
    segments,
    bytesTotal,
    totalBytes,
    liveEntries: live.size,
    totalEntries,
    spans,
    runRoots,
  };
}
