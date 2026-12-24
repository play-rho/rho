// The optional-extern machinery's emitted bodies: the unbound-call guard and
// the `__rho_extern_bound` lookup body. The wire law lives in spec/abi.md's
// host-extern chapter — an optional extern contributes no wasm import; the
// module carries one funcref table slot per KEPT optional extern (table 1,
// exported as `rho_optional`, null by default), every call site guards the
// slot's nullness before dispatching (`call_indirect` on table 1), an
// unbound call traps with the located kind-12 record naming the extern, and
// `externBound(ns, name)` lowers to the lookup body here — content equality
// over the kept externs' interned namespace/field literals, then the same
// nullness read.

import { ByteWriter, ValType } from "../encoder.js";
import { encodeLocals } from "./typetable.js";
import {
  BLOCK_VOID,
  OP_BLOCK,
  OP_BR_IF,
  OP_CALL,
  OP_END,
  OP_GLOBAL_SET,
  OP_I32_CONST,
  OP_I32_EQZ,
  OP_IF,
  OP_LOCAL_GET,
  OP_LOCAL_SET,
  OP_REF_IS_NULL,
  OP_TABLE_GET,
} from "./ops.js";
import { GLOBAL_TRAP_OFFSET } from "./layout.js";
import { smSiteMark } from "./state.js";
import { valTypeByte } from "../encoder.js";
import { TRAP_KIND_EXTERN_BOUND } from "../../ir.js";

/** The emitted facts the compiler knows about one kept optional extern. */
export interface OptionalExternEntry {
  /** The slot in the module's exported optional-extern table (table 1). */
  slot: number;
  /** The namespace literal's absolute pool address (an immortal string object). */
  nsPtr: number;
  /** The field literal's absolute pool address (an immortal string object). */
  namePtr: number;
}

/**
 * Emit the unbound-call guard for one optional-extern call site: stage the
 * call site's source offset into the trap-offset global (the same staging
 * the checked helpers do — the cold path cannot know the site), read the
 * table slot, and trap with the kind-12 record naming the extern when the
 * slot is still null. Runs BEFORE the arguments emit, so the operand stack
 * stays empty at the `if` (the guard's only effect is the trap; a live
 * path falls through to the dispatch the caller emits next).
 */
export function emitOptionalExternGuard(
  w: ByteWriter,
  ext: { slot: number; msgPtr: number; msgLen: number },
  site: number,
  indexOfTrap: number,
): void {
  w.byte(OP_I32_CONST).s32(site);
  w.byte(OP_GLOBAL_SET).u32(GLOBAL_TRAP_OFFSET);
  w.byte(OP_I32_CONST).s32(ext.slot);
  w.byte(OP_TABLE_GET).u32(1);
  w.byte(OP_REF_IS_NULL);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(TRAP_KIND_EXTERN_BOUND);
  w.byte(OP_I32_CONST).s32(0); // index: the record names the extern in its message
  w.byte(OP_I32_CONST).s32(0); // length
  w.byte(OP_I32_CONST).s32(site);
  w.byte(OP_I32_CONST).s32(ext.msgPtr);
  w.byte(OP_I32_CONST).s32(ext.msgLen);
  if (site > 0) smSiteMark?.(site);
  w.byte(OP_CALL).u32(indexOfTrap);
  w.byte(OP_END);
}

/**
 * Emit `__rho_extern_bound(ns: i32, name: i32) -> i32`: 1 when the module's
 * optional-extern table holds a bound function for the (namespace, field)
 * pair the arguments name, 0 otherwise — an unknown pair included, never a
 * trap. The chain walks the KEPT optional externs in slot order: the
 * borrowed string-equality twin compares each interned namespace and field
 * literal against the arguments (immortal pool objects, so nothing is
 * owned), and a match reads the pair's slot the same way the call-site
 * guard does. The arguments are CONSUMED (the caller's call moved them
 * here), so both drop before the answer returns — a pool literal drops as
 * the no-op its immortal header mandates, a computed string releases
 * exactly once. The empty chain (a probe in a module whose optional externs
 * all died with dead code cannot exist — the reachability walk keeps the
 * probed group whole) still drops and answers 0, so the body stays total.
 */
export function emitExternBoundBody(
  externs: readonly OptionalExternEntry[],
  indexOf: (name: string) => number,
): Uint8Array {
  const w = new ByteWriter();
  // local 2 = the answer (params 0 = ns, 1 = name).
  w.raw(encodeLocals([ValType.I32]));
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_LOCAL_SET).u32(2);
  for (const ext of externs) {
    // One block per candidate: skip to the next when the answer is already
    // set, when the namespace does not compare, or when the field does not.
    w.byte(OP_BLOCK).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(2);
    w.byte(OP_BR_IF).u32(0);
    w.byte(OP_LOCAL_GET).u32(0);
    w.byte(OP_I32_CONST).s32(ext.nsPtr);
    w.byte(OP_CALL).u32(indexOf("rho_str_eq_borrow"));
    w.byte(OP_I32_EQZ);
    w.byte(OP_BR_IF).u32(0);
    w.byte(OP_LOCAL_GET).u32(1);
    w.byte(OP_I32_CONST).s32(ext.namePtr);
    w.byte(OP_CALL).u32(indexOf("rho_str_eq_borrow"));
    w.byte(OP_I32_EQZ);
    w.byte(OP_BR_IF).u32(0);
    // Matched: the slot's boundness IS the answer.
    w.byte(OP_I32_CONST).s32(ext.slot);
    w.byte(OP_TABLE_GET).u32(1);
    w.byte(OP_REF_IS_NULL);
    w.byte(OP_I32_EQZ);
    w.byte(OP_LOCAL_SET).u32(2);
    w.byte(OP_END);
  }
  // The arguments were moved in: release both (an immortal drops as a no-op).
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_CALL).u32(indexOf("rho_drop"));
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_CALL).u32(indexOf("rho_drop"));
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * The helper's registry name: the inclusion set seeds it when a kept body
 * calls it (an ordinary IR `call` name, so `collectCalled` sees it), and the
 * body joins the emitted fixed bodies through the emitter's per-module
 * family — the same slot the group-array helpers take.
 */
export const OPTIONAL_EXTERN_HELPER = "__rho_extern_bound";

// ---------------------------------------------------------------------------
// The emitter's assembly steps over the KEPT optional externs (kept out of
// emit/module.ts by the split's 2,000-line ceiling — the same law every
// other emit successor serves).
// ---------------------------------------------------------------------------

import { REFTYPE_FUNCREF } from "./ops.js";
import { IrFunc, IrModule } from "../../ir.js";
import { flattenWasmParams, flattenWasmResults, type WasmVal } from "../../types.js";
import { collectCalled } from "./reach.js";

/**
 * Whether any reachable function calls `__rho_extern_bound`: an
 * `externBound` probe keeps the module's OPTIONAL externs whole (the
 * lookup walks every kept entry, so an optional extern no direct call
 * reaches must still carry its slot — the group travels together, the same
 * whole-group law a host binding "none of its group" reads).
 */
export function moduleProbesExternBound(module: IrModule, reachable: Set<string>): boolean {
  const called = new Set<string>();
  for (const fn of module.funcs) {
    if (fn.extern !== undefined || !reachable.has(fn.name)) continue;
    collectCalled(fn.body, called);
  }
  return called.has(OPTIONAL_EXTERN_HELPER);
}

/**
 * Assign the kept optional externs' table slots (declaration order) and
 * intern each one's call_indirect signature — the flat (params) -> (result)
 * shape the import would have carried — before the type section
 * serializes, exactly like an import's own type would be interned.
 */
export function assignOptionalExternSlots(
  externs: readonly IrFunc[],
  internType: (params: number[], results: number[]) => number,
  paramBytesOf: (fn: IrFunc) => { params: number[]; results: number[] },
): void {
  let slot = 0;
  for (const fn of externs) {
    const ext = fn.extern!;
    ext.optional!.slot = slot++;
    const { params, results } = paramBytesOf(fn);
    internType(params, results);
  }
}

/**
 * Write table 1's entry (the optional externs' dispatch table): a funcref
 * table of `count` nullable slots, minimum only, NO element segment — a
 * declared table starts null, and NULL IS the unbound law (the loader
 * writes the bound host functions after instantiation; every in-module
 * read guards the null first).
 */
export function writeOptionalExternTable(w: { byte: (b: number) => unknown; u32: (v: number) => unknown }, count: number): void {
  w.byte(REFTYPE_FUNCREF);
  w.byte(0x00); // limits: minimum only
  w.u32(count);
}

/**
 * The `__rho_extern_bound` family entry, when the module reaches the probe:
 * one per-module body over the KEPT optional externs' interned literals and
 * slots. Embedded in both shapes (the body names this module's own table
 * slots — an import could not answer them), and registered with the single
 * i32 result the ordinary discarded-result drop path takes.
 */
export function optionalExternHelperDef(
  wanted: boolean,
): { name: string; params: number[]; results: number[] }[] {
  return wanted ? [{ name: OPTIONAL_EXTERN_HELPER, params: [ValType.I32, ValType.I32], results: [ValType.I32] }] : [];
}

/**
 * The exit landing's import index: the kept exit intrinsic's slot (its
 * extern carries the merge's exitHandoff mark), -1 when no kept extern
 * carries it. The mark rides the stub from the merge — intrinsic
 * identity, never an import field a source spelling derives.
 */
export function exitHandoffIndex(
  keptExterns: readonly IrFunc[],
  funcIndices: Map<string, number>,
): number {
  const stub = keptExterns.find((fn) => fn.extern?.exitHandoff === true);
  return stub !== undefined ? (funcIndices.get(stub.name) ?? -1) : -1;
}

/**
 * The extern boundary's import-section assembly, kept whole here because
 * the OPTIONAL cells are what make it interesting: a REQUIRED extern is one
 * flat import (the stub's scalar signature, the field name as declared),
 * its absolute index between the fixed imports and the runtime helpers so
 * call sites resolve through the same `funcIndices` table. An OPTIONAL
 * extern contributes NO import — the host may omit it, that is the point —
 * so its slot in the module's exported `rho_optional` table takes the
 * import section's place: `assignOptionalExternSlots` numbers the kept
 * optional externs and interns each one's call_indirect signature (the
 * dispatch re-reads the same type index), before the type section
 * serializes.
 *
 * Returns the kept OPTIONAL externs (slots assigned) — the caller seeds the
 * guard's `__rho_trap` inclusion edge when any of them is actually called.
 */
export function assembleExternImports(
  keptExterns: readonly IrFunc[],
  imports: { push(entry: { module: string; name: string; typeIndex: number }): unknown },
  funcIndices: Map<string, number>,
  intern: { intern(params: number[], results: number[]): number },
  internType: (params: number[], results: number[]) => number,
  importCount: () => number,
): IrFunc[] {
  // The import row's widths: the parameter list flattens group-typed
  // parameters member-wise (flattenWasmParams — the same law every call
  // site's argument expansion speaks) and the result flattens a group
  // result to its member list (a multi-value import). For every non-group
  // shape the two flatten functions answer exactly the placeholder widths
  // the pre-flat law spelled — scalars are their own width, unit drops,
  // heap pointers stay one i32 — so every existing module's import rows
  // are byte-identical; the inline-group extern (the canonical-flat wire)
  // is the shape that differs, speaking the member words the row records.
  const paramBytesOf = (fn: IrFunc): { params: number[]; results: number[] } => {
    const params: number[] = [];
    for (const p of fn.params) {
      // An fn-typed parameter crosses as TWO i32 words — the boundary
      // thunk's funcref-table slot, then the closure object pointer the
      // registration table keeps alive (spec/abi.md chapter 5's fn kind).
      // An optional extern never carries one (the checker refuses the
      // shape), so the optional dispatch's own interning never meets it.
      if (p.type.kind === "fn") {
        params.push(ValType.I32, ValType.I32);
        continue;
      }
      params.push(...flattenWasmParams([p.type]).map((w) => valTypeByte(w as WasmVal)));
    }
    return { params, results: flattenWasmResults(fn.retType).map((w) => valTypeByte(w as WasmVal)) };
  };
  for (const fn of keptExterns) {
    const ext = fn.extern!;
    if (ext.optional !== undefined) continue;
    const { params, results } = paramBytesOf(fn);
    imports.push({
      module: ext.module,
      // The wasm field: the plain declared name when the qualification pass
      // prefixed the rho name (preview1 binds by the fixed vocabulary),
      // otherwise the name as declared.
      name: ext.wasmName ?? ext.name,
      typeIndex: intern.intern(params, results),
    });
    funcIndices.set(fn.name, importCount() - 1);
  }
  const optional = keptExterns.filter((fn) => fn.extern!.optional !== undefined);
  assignOptionalExternSlots(optional, internType, paramBytesOf);
  return optional;
}

/**
 * Register the `__rho_extern_bound` body after the group-array family: the
 * signature interned, the index assigned, the single i32 answer noted (the
 * discarded-result drop path reads it), and the per-module body emitter
 * appended — over the kept optional externs' interned literals and slots.
 * `fidx` converts the runtime rank base to the absolute function index.
 */
export function registerOptionalExternHelper(
  defs: readonly { name: string; params: number[]; results: number[] }[],
  externs: readonly IrFunc[],
  base: number,
  intern: { intern(params: number[], results: number[]): number },
  funcTypeIndices: number[],
  funcIndices: Map<string, number>,
  runtimeWithResult: Set<string>,
  runtimeBodyEmitters: (() => Uint8Array)[],
  fidx: (rank: number) => number,
): void {
  defs.forEach((helper, n) => {
    funcTypeIndices.push(intern.intern(helper.params, helper.results));
    funcIndices.set(helper.name, fidx(base + n));
    runtimeWithResult.add(helper.name);
    runtimeBodyEmitters.push(() =>
      emitExternBoundBody(
        externs.map((fn) => ({
          slot: fn.extern!.optional!.slot,
          nsPtr: fn.extern!.optional!.nsPtr,
          namePtr: fn.extern!.optional!.namePtr,
        })),
        (name) => funcIndices.get(name)!,
      ),
    );
  });
}

/**
 * The table and element sections' payloads: table 0 is the closures'/dyn
 * vtables' own funcref table (its active element segment fills it from slot
 * 0 — the MVP segment, flag 0x00), the OPTIONAL externs' dispatch table
 * joins as table 1 when the module carries any. Table 0 is declared even
 * when empty once table 1 exists — the index space needs it. Table 1
 * carries no element segment: `writeOptionalExternTable` spells why (NULL
 * is the unbound law the loader fills against). Answers undefined payloads
 * when the module has neither table — the section is omitted.
 */
export function buildTablePayloads(
  table: readonly string[],
  optionalExternCount: number,
  funcIndices: Map<string, number>,
): { tablePayload: ByteWriter | undefined; elemPayload: ByteWriter | undefined } {
  if (table.length === 0 && optionalExternCount === 0) return { tablePayload: undefined, elemPayload: undefined };
  const tablePayload = new ByteWriter();
  tablePayload.u32(optionalExternCount > 0 ? 2 : 1); // table count
  tablePayload.byte(REFTYPE_FUNCREF);
  tablePayload.byte(0x00); // limits: minimum only
  tablePayload.u32(table.length);
  if (optionalExternCount > 0) {
    writeOptionalExternTable(tablePayload, optionalExternCount);
  }
  let elemPayload: ByteWriter | undefined;
  if (table.length > 0) {
    elemPayload = new ByteWriter();
    elemPayload.u32(1); // one segment
    elemPayload.byte(0x00); // active, table 0, funcref items
    elemPayload.byte(OP_I32_CONST).s32(0).byte(OP_END);
    elemPayload.u32(table.length);
    for (const name of table) {
      const idx = funcIndices.get(name);
      if (idx === undefined) {
        throw new Error(`internal: unresolved funcref table entry '${name}'`);
      }
      elemPayload.u32(idx);
    }
  }
  return { tablePayload, elemPayload };
}
