// FuncEmitter's unwind fragment: the try_table landing-pad
// wrapper a panic="unwind" build wraps its function bodies in. The shapes
// and their label arithmetic live in traps.ts's header (catch labels
// resolve OUTSIDE the try_table — label 0 is the immediately enclosing
// block); this fragment owns the FuncEmitter-side emission: the block
// depths, the IR bodies and pads (emitList), and the instance-entry
// boundary's record write, state restore and hook fire.

import { BLOCK_VOID, CATCH_CATCH, CATCH_CATCH_ALL_REF, OP_BLOCK, OP_BR, OP_CALL, OP_DROP, OP_END, OP_GLOBAL_SET, OP_I32_CONST, OP_I32_LOAD, OP_I32_STORE, OP_LOCAL_GET, OP_LOCAL_SET, OP_THROW_REF, OP_TRY_TABLE, OP_UNREACHABLE, REFTYPE_EXNREF } from "./ops.js";
import { ByteWriter, valTypeByte, ValType } from "../encoder.js";
import { IrFunc, IrInstr, TRACE_STACK_COUNT } from "../../ir.js";
import { flattenWasmResults, groupTypeMembers } from "../../types.js";
import { exitTagEmit, fnProcExitHost, hookFireName, stackEmit, traceEmit, trapBlockTypeEmit, trapTagEmit, unwindBlockTypesEmit, unwindEmit } from "./state.js";
import { ENTRY_SAVED_STACK, GLOBAL_STACK_BYTES } from "./layout.js";
import { emitHookFireFromScratch, emitRecordStoresFromScratch } from "./traps.js";
import { FuncEmitterCtor } from "./funcemitter.js";

// The fragment contract is a type-only interface merged into the class (see
// funcemitter.ts); the mixin below carries the implementation, the scratch
// locals the boundary landings pop the caught payloads into, and the
// `usesTryTable` mark the `rho_abi` section's feature recording reads.
interface FuncEmitterUnwind {
  readonly w: ByteWriter;
  depth: number;
  /** The absolute index of the wrapper's first scratch local (undefined outside an unwind build). */
  padScratchBase: number | undefined;
  funcIndices: Map<string, number>;
  emitList(instrs: IrInstr[]): void;
  /** Set once the body emitted inside a try_table wrapper (an unwind build only). */
  usesTryTable: boolean;
  /** The instance-entry flags (the same set the entry resets follow). */
  resetStackBytes: boolean;
  resetTraceCount: boolean;
  /** The implicit-return path's frame discharge and shadow pop. */
  popStackBytes(): void;
  popTraceEntry(): void;
  readonly fn: IrFunc;
  readonly frameSlotUnits: number;
  readonly wasmLocalCount: number;
  readonly localTypes: number[];
  emitUnwindWrapper(pad: IrInstr[] | undefined, boundary: boolean): void;
}

export function WithUnwind<TBase extends FuncEmitterCtor>(Base: TBase) {
  return class FuncEmitterWithUnwind extends Base {
    declare padScratchBase: number | undefined;
    declare usesTryTable: boolean;
    readonly emitUnwindWrapper: (this: FuncEmitterUnwind, pad: IrInstr[] | undefined, boundary: boolean) => void = emitUnwindWrapperImpl;

    constructor(...args: any[]) {
      super(...args);
      // The boundary landings pop their caught payloads into six scratch
      // i32 slots appended after every assigned wasm local. The instance
      // entries — `main` and every root-module `pub fn` export, the same
      // set the entry resets follow — are the boundaries that terminate the
      // unwinding; every other function only carries the intermediate
      // wrapper when its pad exists, and needs no scratch.
      if (unwindEmit && (this.fn.name === "main" || this.fn.exported === true)) {
        // The scratch base is an INDEX count — every assigned wasm local
        // took one index (a v128 slot weighs two frame units but one
        // index) — never the frame's byte-unit count, whose v128 weighting
        // would point the scratch past the declared locals and hand the
        // engine an invalid module.
        this.padScratchBase = this.wasmLocalCount;
        for (let i = 0; i < 6; i++) this.localTypes.push(valTypeByte("i32"));
      }
    }
  };
}

/**
 * The function's flattened result list — the same mirror the signature
 * builder uses (declared results, then a value-struct `mut self` method's
 * writeback members). The wrapper's outermost block carries exactly these:
 * its end is what hands the normal-completion state to the function frame.
 */
function unwindResultsOf(fn: IrFunc): number[] {
  const results = flattenWasmResults(fn.retType).map((w) => valTypeByte(w));
  if (fn.extraResult !== undefined) {
    const extra = fn.locals[fn.extraResult];
    const members = extra !== undefined ? groupTypeMembers(extra.type) : undefined;
    if (members !== undefined) {
      for (const m of members) results.push(valTypeByte(m.wasm));
    }
  }
  return results;
}

/** The outermost wrapper block's blocktype bytes for `results`. */
function blockAResultsBytes(this: FuncEmitterUnwind, results: number[]): number[] {
  if (results.length === 0) return [BLOCK_VOID];
  if (results.length === 1) return [results[0]!];
  const fn = this.fn;
  const idx = unwindBlockTypesEmit?.get(fn);
  if (idx === undefined) {
    throw new Error(`internal: no interned block type for the unwind wrapper of '${fn.name}'`);
  }
  const w = new ByteWriter();
  w.s32(idx);
  return [...w.bytes];
}

/**
 * The instance-entry boundary's state restore, after its own pad ran. The
 * stack counter returns to the SAVED pre-entry value (the entry's prologue
 * stored `g_stack` into ENTRY_SAVED_STACK before its reset, funcemitter.ts)
 * — not to 0: the frames that survive this boundary (a host shim recovered
 * a re-entrant export's trap, the caller continues) still discharge their
 * own charges on their exits, and 0 would underflow the first survivor's
 * discharge into a wrapped counter the next checked push then refuses. The
 * trace count restarts from 0 — the entry's prologue reset it, the unwind
 * skipped every return path's guarded pop, and every survivor's own pop is
 * guarded against an empty count. A non-instance boundary (the plumbing
 * exports) restores nothing: their callers' entry prologues own the state.
 */
function restoreEntryState(this: FuncEmitterUnwind): void {
  const w = this.w;
  if (stackEmit.on && this.resetStackBytes) {
    w.byte(OP_I32_CONST).s32(ENTRY_SAVED_STACK).byte(OP_I32_LOAD).u32(2).u32(0);
    w.byte(OP_GLOBAL_SET).u32(GLOBAL_STACK_BYTES);
  }
  if (traceEmit && this.resetTraceCount) {
    w.byte(OP_I32_CONST).s32(TRACE_STACK_COUNT).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  }
}

/**
 * The boundary landing's own work, guarded. The pad's replays
 * and drops — and the panic hook's fire — are USER code, and the boundary
 * is the LAST handler: a rho tag thrown there has no next enclosing
 * handler, and an unguarded throw would escape the module as a host-side
 * `WebAssembly.Exception` with no record written and no state restored —
 * the trap contract broken at exactly the frame that promises it. The
 * guard routes the two rho tags: a trap tag lands in the nested trap
 * landing, which pops the INNER payload over the scratch (the record's
 * kind stays the trapping operation's own — the abort build's natural
 * replay answers the same way: the inner trap's record wins), restores the
 * entry state, writes the record and ends at `unreachable` — no second
 * pad, no second hook fire (the hook failure law: it never recurses). An
 * exit tag (a deferred `process.exit` firing during the cleanup) lands in
 * the nested exit landing and hands the status to the same host import —
 * the last requested status wins, the record stays clean. A foreign tag
 * (a host import's own exception, none of rho's throws) keeps the plain
 * shape: it escapes the boundary to the host that raised it, as an abort
 * build's does. `tail` is the landing's own last work — the trap landing's
 * record write and hook fire, the exit landing's host handoff.
 */
function emitGuardedLandingWork(
  this: FuncEmitterUnwind,
  scratch: number,
  pad: IrInstr[] | undefined,
  hasExit: boolean,
  tail: () => void,
): void {
  const w = this.w;
  w.byte(OP_BLOCK).byte(BLOCK_VOID); // M — the work's happy path
  this.depth++;
  if (hasExit) {
    w.byte(OP_BLOCK).byte(ValType.I32); // B2 — the nested exit landing
    this.depth++;
  }
  w.byte(OP_BLOCK).s32(trapBlockTypeEmit); // N — the nested trap landing (6 x i32)
  this.depth++;
  w.byte(OP_TRY_TABLE).byte(BLOCK_VOID);
  this.depth++;
  w.u32(hasExit ? 2 : 1);
  if (hasExit) w.byte(CATCH_CATCH).u32(exitTagEmit).u32(1); // exit -> B2
  w.byte(CATCH_CATCH).u32(trapTagEmit).u32(0); // trap -> N
  if (pad !== undefined) this.emitList(pad);
  restoreEntryState.call(this);
  tail();
  w.byte(OP_BR).u32(hasExit ? 3 : 2); // the work finished — out of M, past both landings
  this.depth--;
  w.byte(OP_END); // end try_table
  w.byte(OP_UNREACHABLE); // the fall-through is dead — the tail never returns
  this.depth--;
  w.byte(OP_END); // end N — the nested trap landing carries the six payload words
  for (let i = 5; i >= 0; i--) w.byte(OP_LOCAL_SET).u32(scratch + i);
  restoreEntryState.call(this);
  emitRecordStoresFromScratch(w, scratch);
  w.byte(OP_UNREACHABLE);
  if (hasExit) {
    this.depth--;
    w.byte(OP_END); // end B2 — the nested exit landing carries the status word
    w.byte(OP_LOCAL_SET).u32(scratch);
    restoreEntryState.call(this);
    w.byte(OP_LOCAL_GET).u32(scratch);
    w.byte(OP_CALL).u32(fnProcExitHost);
    w.byte(OP_UNREACHABLE);
  }
  this.depth--;
  w.byte(OP_END); // end M — the happy path lands here
}

function emitUnwindWrapperImpl(this: FuncEmitterUnwind, pad: IrInstr[] | undefined, boundary: boolean): void {
  const w = this.w;
  const scratch = this.padScratchBase!;
  // The function's results shape the outermost block and the normal path:
  // a unit function falls through the try_table, discharges its frame and
  // branches out (the block's void end hands the empty stack on); a
  // value-returning function's body always ends in a `return`, so the
  // try_table's fall-through is dead — an explicit `unreachable` keeps the
  // validation state consistent (the landings, at the block ends, carry the
  // function's results out through the typed blocks).
  const results = unwindResultsOf(this.fn);
  const aBytes = blockAResultsBytes.call(this, results);
  const normalBr = results.length === 0;
  if (boundary) {
    // The instance-entry boundary: the only landings that terminate the
    // unwinding. The trap landing writes the record from the caught payload
    // (kind last, the record contract) and executes `unreachable` — the
    // host sees the ordinary trap; the exit landing hands the status to the same
    // host import the source-level call would have; the foreign-tag
    // landing (never fired by rho's own throws) drops and terminates.
    const hasExit = exitTagEmit >= 0 && fnProcExitHost >= 0;
    w.byte(OP_BLOCK).raw(aBytes); // A — the function's own result stack
    this.depth++;
    if (hasExit) {
      w.byte(OP_BLOCK).byte(ValType.I32); // B — the exit landing
      this.depth++;
    }
    w.byte(OP_BLOCK).s32(trapBlockTypeEmit); // C — the trap landing (6 x i32)
    this.depth++;
    w.byte(OP_BLOCK).byte(REFTYPE_EXNREF); // D — the foreign-tag landing
    this.depth++;
    w.byte(OP_TRY_TABLE).byte(BLOCK_VOID); // the handler region
    this.depth++;
    w.u32(hasExit ? 3 : 2); // the typed clauses + the catch_all_ref
    if (hasExit) w.byte(CATCH_CATCH).u32(exitTagEmit).u32(2); // exit -> B
    w.byte(CATCH_CATCH).u32(trapTagEmit).u32(1); // trap -> C
    w.byte(CATCH_CATCH_ALL_REF).u32(0); // everything else -> D
    this.emitList(this.fn.body);
    w.byte(OP_END); // end try_table
    this.depth--;
    // The normal path: the frame discharge (the same bytes the fall-off
    // end emits in an abort build), then out of the wrapper — a unit
    // function branches (the block end carries its empty stack); a
    // value-returning one's fall-through is dead, and `unreachable` keeps
    // the branch-typed block honest.
    if (stackEmit.on) this.popStackBytes();
    if (traceEmit) this.popTraceEntry();
    if (normalBr) w.byte(OP_BR).u32(hasExit ? 3 : 2);
    else w.byte(OP_UNREACHABLE);
    this.depth--;
    w.byte(OP_END); // end D — the landing carries the exnref
    w.byte(OP_DROP);
    w.byte(OP_UNREACHABLE);
    this.depth--;
    w.byte(OP_END); // end C — the landing carries the six record words
    for (let i = 5; i >= 0; i--) w.byte(OP_LOCAL_SET).u32(scratch + i);
    // The landing's own work runs guarded (see emitGuardedLandingWork): the
    // pad's replays and drops, and the hook's fire, are user code, and this
    // boundary is the last handler.
    emitGuardedLandingWork.call(this, scratch, pad, hasExit, () => {
      emitRecordStoresFromScratch(w, scratch);
      emitHookFireFromScratch(w, (name) => this.funcIndices.get(name)!, hookFireName, scratch);
    });
    w.byte(OP_UNREACHABLE);
    if (hasExit) {
      this.depth--;
      w.byte(OP_END); // end B — the landing carries the status word
      w.byte(OP_LOCAL_SET).u32(scratch);
      emitGuardedLandingWork.call(this, scratch, pad, hasExit, () => {
        w.byte(OP_LOCAL_GET).u32(scratch);
        w.byte(OP_CALL).u32(fnProcExitHost);
        // proc_exit never returns on a process host; on an embedder the host
        // shim throws RhoExit across this landing before the next byte runs.
      });
      w.byte(OP_UNREACHABLE);
    }
    this.depth--;
    w.byte(OP_END); // end A — the normal path lands after here
    return;
  }
  // The intermediate pad: catch everything this function's body throws, run
  // the cleanup, rethrow the SAME exception to the next enclosing handler.
  w.byte(OP_BLOCK).raw(aBytes); // A — the function's own result stack
  this.depth++;
  w.byte(OP_BLOCK).byte(REFTYPE_EXNREF); // D
  this.depth++;
  w.byte(OP_TRY_TABLE).byte(BLOCK_VOID);
  this.depth++;
  w.u32(1);
  w.byte(CATCH_CATCH_ALL_REF).u32(0);
  this.emitList(this.fn.body);
  w.byte(OP_END); // end try_table
  this.depth--;
  // The normal path: the frame discharge, then out of the wrapper (a unit
  // function branches; a value-returning one's fall-through is dead).
  if (stackEmit.on) this.popStackBytes();
  if (traceEmit) this.popTraceEntry();
  if (normalBr) w.byte(OP_BR).u32(1);
  else w.byte(OP_UNREACHABLE);
  this.depth--;
  w.byte(OP_END); // end D — the landing carries the exnref
  this.emitList(pad!);
  // `throw_ref` consumes the exnref itself: the pad ran balanced above it,
  // and the rethrow hands the SAME exception to the next enclosing handler.
  w.byte(OP_THROW_REF);
  this.depth--;
  w.byte(OP_END); // end A
}
