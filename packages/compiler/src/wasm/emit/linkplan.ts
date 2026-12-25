// The link record's producer-side plan (the link slices' cross-module
// surface): the `$name` doors of a library build's link items, keyed by
// signature content hash, and the per-function callee and segment lists the
// consumer's link prunes from. Kept out of abisection.ts (the split
// ceilings) — the section writer reads the plan and writes the record.

import { boundaryAbiValue } from "../../abi.js";
import { doorNameOf, signatureContentHash } from "../../link.js";
import { IrFunc, IrInstr, TRAP_SOURCE_NAME } from "../../ir.js";
import { scanBodyCalls } from "../scan.js";
import { LinkPlan } from "./abisection.js";

/**
 * The link door keys of a kept-function list, in the section's fixed order:
 * a function's key is its `[lib.instantiate]` door key (the instantiation's
 * canonical name), or — for an export — the boundary body's rho name (an
 * `#[export("jsName")]` rename never renames the rho-side door). Deduped by
 * key; the export surface and the link record both walk this list, so the
 * two never drift.
 */
export function linkDoorKeysOf(keptFuncs: IrFunc[]): { key: string; fn: IrFunc }[] {
  const out: { key: string; fn: IrFunc }[] = [];
  const seen = new Set<string>();
  for (const fn of keptFuncs) {
    const key = fn.doorKey ?? (fn.exported === true ? fn.exportOf ?? fn.name : undefined);
    if (key === undefined || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, fn });
  }
  return out;
}

/** Input of `buildLinkPlan` — the assembled build's facts. */
export interface LinkPlanInput {
  /** The kept functions (the user bodies the reachability walk kept). */
  keptFuncs: IrFunc[];
  /** The name -> absolute wasm function index map, fully populated. */
  funcIndices: Map<string, number>;
  /** The module's imported-function count (the internal functions sit above it). */
  importedFuncs: number;
  /**
   * The data segments, in the section's assembly order (the ids the record
   * spells): address and byte length each.
   */
  segments: { addr: number; len: number }[];
  /**
   * The funcref table's entries by original slot (closure and vtable
   * targets) — the conservative callee edge of an indirect call.
   */
  table: string[];
  /**
   * The emitted bodies, in the code section's order (runtime helpers first,
   * then the kept user functions): the direct-call edges decode off the
   * module's own bytes (the producer's side of the law — the consumer's
   * pruning never decodes an instruction), so the runtime helpers' edges —
   * which no IR walk covers — ride the record too.
   */
  bodies: Uint8Array[];
  /** The rho.core registry names the module imports (the core record's list). */
  coreRequires: string[];
}

/** Walk one body, nested shapes included, in order. */
function walkBody(instrs: IrInstr[], visit: (instr: IrInstr) => void): void {
  const stack: IrInstr[][] = [instrs];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      visit(instr);
      if (instr.k === "if") stack.push(instr.else, instr.then);
      else if (instr.k === "while") stack.push(instr.body, instr.condInstrs);
      else if (instr.k === "blockScope") stack.push(instr.body);
    }
  }
}

/**
 * Build the link plan for a library build: the doors (every kept function
 * that carries the export flag or a `[lib.instantiate]` door key), the
 * per-function callee and segment lists (direct calls; a closure, a vtable
 * or an indirect call contributes the whole table — the conservative edge
 * the pruning stays honest with), and the module-level segments the pruning
 * keeps regardless of reachability (the trap-source name, whose bytes no
 * function's code references but the trap law reads).
 */
export function buildLinkPlan(input: LinkPlanInput): LinkPlan {
  const { keptFuncs, funcIndices, importedFuncs, segments, table } = input;

  // -- the doors -----------------------------------------------------------

  const doorList = linkDoorKeysOf(keptFuncs);
  const doors = doorList.map(({ key, fn }) => {
    const idx = funcIndices.get(fn.name);
    if (idx === undefined) {
      throw new Error(`internal: link door '${key}' names function '${fn.name}', which was not indexed`);
    }
    // The door's signature content hash rides the boundary SHAPES the body
    // carries (the same rule the export table's rows live by — a
    // canonical-flat thunk's door hashes the heap form, the policy row
    // naming the wire).
    const boundary = fn.exportOf !== undefined ? keptFuncs.find((f) => f.name === fn.exportOf) ?? fn : fn;
    const params = boundary.params.map((p) => boundaryAbiValue(p.type)!);
    const result = boundary.wasmRet === "none" ? undefined : boundaryAbiValue(boundary.retType)!;
    return {
      name: doorNameOf(key),
      funcIndex: idx,
      signatureHash: signatureContentHash(params, result),
    };
  });

  // -- the per-function edges ----------------------------------------------

  const internalIndex = (name: string): number | undefined => {
    const idx = funcIndices.get(name);
    if (idx === undefined || idx < importedFuncs) return undefined;
    return idx - importedFuncs;
  };
  // The whole-table conservative edge: every internal function a table slot
  // names — the targets an indirect call can reach. The seen set walks
  // beside the list: the list keeps its push order (the record's bytes ride
  // it), the set answers the dedup the old `includes` scan answered — that
  // scan made the table walk O(slots^2) and each indirect call
  // O(table x callees) on a library build.
  const tableInternals: number[] = [];
  const tableInternalSeen = new Set<number>();
  for (const name of table) {
    const idx = internalIndex(name);
    if (idx !== undefined && !tableInternalSeen.has(idx)) {
      tableInternalSeen.add(idx);
      tableInternals.push(idx);
    }
  }

  // One row per internal function, in the code section's order. The direct
  // call edges decode off the module's own emitted bodies (the producer's
  // side of the no-decode law — the consumer's pruning never decodes an
  // instruction), which covers the runtime helpers' bodies no IR walk
  // spells; the kept user functions' rows then union the IR walk's edges —
  // the closure and vtable table slots (an indirect call can reach any
  // table entry) and the segment references the emitter recorded. Each
  // accumulating list carries its seen set (the dedup is O(1) per edge;
  // the arrays' push order — and so the record's bytes — are unchanged).
  const funcs: { callees: number[]; segments: number[] }[] = input.bodies.map((body) => {
    const callees: number[] = [];
    const calleeSeen = new Set<number>();
    for (const target of scanBodyCalls(body)) {
      if (target >= importedFuncs && !calleeSeen.has(target)) {
        calleeSeen.add(target);
        callees.push(target);
      }
    }
    return { callees, segments: [] };
  });
  const userEdges = new Map<number, { callees: number[]; calleeSeen: Set<number>; segments: number[]; segmentSeen: Set<number> }>();
  for (const fn of keptFuncs) {
    const at = internalIndex(fn.name);
    if (at === undefined || at >= funcs.length) continue;
    const acc = userEdges.get(at);
    const callees = acc?.callees ?? [];
    const calleeSeen = acc?.calleeSeen ?? new Set<number>();
    const segRefs = acc?.segments ?? [];
    const segmentSeen = acc?.segmentSeen ?? new Set<number>();
    const addCallee = (name: string): void => {
      const idx = internalIndex(name);
      if (idx !== undefined && !calleeSeen.has(idx)) {
        calleeSeen.add(idx);
        callees.push(idx);
      }
    };
    walkBody(fn.body, (instr) => {
      if (instr.k === "call") {
        addCallee(instr.func);
      } else if (instr.k === "allocClosure" || instr.k === "allocDyn") {
        // A closure allocation roots its body (the reach walk's edge) and a
        // dyn vtable spans consecutive slots; the conservative callee list
        // carries every slot the instruction names.
        const from = instr.k === "allocClosure" ? instr.fnSlot : instr.vtableSlot;
        const to = instr.k === "allocClosure" ? instr.fnSlot : instr.vtableSlot + instr.vtableCount - 1;
        for (let slot = from; slot <= to; slot++) {
          const name = table[slot];
          if (name !== undefined) addCallee(name);
        }
      } else if (instr.k === "callIndirect") {
        // An indirect call can reach any table entry: the whole-table edge.
        for (const idx of tableInternals) {
          if (!calleeSeen.has(idx)) {
            calleeSeen.add(idx);
            callees.push(idx);
          }
        }
      }
    });
    // The segment references: the emitter recorded the addresses this
    // function's code bakes (the string-literal pool, the constant pool's
    // runs, the static-closures pool) — see FuncEmitter.segRefs.
    for (const seg of fn.segRefs ?? []) {
      if (!segmentSeen.has(seg)) {
        segmentSeen.add(seg);
        segRefs.push(seg);
      }
    }
    userEdges.set(at, { callees, calleeSeen, segments: segRefs, segmentSeen });
  }
  for (const [at, edges] of userEdges) {
    const row = funcs[at]!;
    const rowSeen = new Set(row.callees);
    for (const c of edges.callees) {
      if (!rowSeen.has(c)) {
        rowSeen.add(c);
        row.callees.push(c);
      }
    }
    row.segments = edges.segments;
  }
  for (const row of funcs) {
    row.callees.sort((a, b) => a - b);
    row.segments.sort((a, b) => a - b);
  }

  // The module-level segments: the trap-source name's bytes (no function's
  // code references them, but the trap law reads them — the record names
  // them kept) and every segment an address below the pool's own window
  // holds. Kept segment ids: every segment a RUNTIME region occupies that no
  // per-function walk covers — the trap name segment only, today.
  const keptSegments: number[] = [];
  for (let i = 0; i < segments.length; i++) {
    if (segments[i]!.addr === TRAP_SOURCE_NAME) keptSegments.push(i);
  }

  return { importFuncCount: importedFuncs, doors, funcs, keptSegments, coreRequires: input.coreRequires };
}
