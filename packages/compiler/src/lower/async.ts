// The lowering pass's async piece: the async extern's completion-form call
// and its per-signature resolve export, the async fn's entry (the future
// allocation) and its state-machine step, the per-await delivery closures,
// and the guarded body walk that splits the step at each await.
//
// One law holds the design together: an async fn's frame is an ordinary
// heap struct under the balance checker and the leak check — the entry
// allocates it, the step runs the body between awaits, a suspension stores
// the in-scope locals into their frame fields and returns, and the delivery
// closure (the awaiting site's, or the async extern's registered one)
// stores the delivered value, advances the state word, and re-enters the
// step. Every RC operation is an ordinary field store/load, dup or drop the
// RC pass sees anywhere else.
//
// THE STATE WORD. 0 = a fresh pass (no suspension outstanding); 1..K = the
// ordinal of the await whose resumption this pass continues (the delivery
// already stored the value in the site's `__res$k` field); K+1 = the fn
// completed (its answer buffered in `__result`, or delivered through the
// parent cell). A resume pass descends the body from the top: every
// construct re-walks cheaply (its dispatch guard skips the work the
// suspension pass already did), the statements before the resume point skip
// behind `state > pathMax` guards, and the await site whose ordinal matches
// consumes the delivered value and continues. `pathMax` is the highest
// ordinal on the CURRENT path's prefix — the resume point lies after a
// statement exactly when the state exceeds that statement's prefix.
//
// THE LOOP LAW. An await-carrying loop re-enters its header each resume:
// the resume pass skips the condition (its answer already chose this
// iteration — re-evaluating it would double its side effects), the body's
// guards skip to the resume point, the iteration finishes, and the bottom
// resets the state word to 0 so the next iteration is a fresh one. Every
// back-edge path carries the reset (the natural body end and each
// `continue`).

import {
  AwaitExpr,
  BlockExpr,
  CallExpr,
  Expr,
  ForStmt,
  FnDecl,
  IfExpr,
  LetStmt,
  Stmt,
  TryExpr,
  WhileStmt,
} from "../ast.js";
import { RhoType, WasmVal, fieldAt, isHeap, wasmOf } from "../types.js";
import type { IrFunc, IrInstr, IrLocal } from "../ir.js";
import { BOOL_TYPE, I32_TYPE, LoopCtx, arrayElemSuffix, boundaryReachesUnboxedArray, guardedGroupElemMask, irOpForCompoundAssign, isStringType, narrowLawOf, unboxedArrayElem, unboxedHelperName } from "./shared.js";
import { CLOSURE_FN_SLOT_OFFSET as CLOSURE_SLOT_OFFSET } from "../wasm/emit/ops.js";
import { subtreeHasAwait, walkSubtree } from "../checker/async.js";
import type { AsyncFramePlan, AwaitSitePlan } from "../checker/async.js";
import type { LowererCtor } from "./core.js";

interface SpillEntry {
  local: IrLocal;
  field: string;
  type: RhoType;
}

export function WithAsyncLower<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {
  /** The per-site delivery-closure slots, cached per (fn, ordinal). */
  delivSlotCache = new Map<string, { slot: number; name: string }>();

  // The active step's walker state (saved/restored per synthesized body).
  asyncPlan: AsyncFramePlan | undefined;
  asyncFrame: IrLocal | undefined;
  asyncSpills = new Map<string, SpillEntry>();
  asyncSiteCounter = 0;
  asyncPathMax = 0;
  /** Await node -> its one-based site ordinal in the current step's plan. */
  asyncOrdinals = new Map<AwaitExpr, number>();
  asyncSkipSave = new Set<string>();

  /**
   * The bindings whose values EXIST as of the walk's current position (the
   * parameters, plus each `let`/`for` binding after its initializing emit).
   * The suspension's save-all reads this, not the scope map: the scope's
   * membership is fixed at lowering time (the delivery arm of an earlier
   * await declares its binding before a later site's start arm emits), while
   * a slot the walk has not initialized yet holds nothing at run time —
   * storing it would both read an unbound local and clobber the field.
   */
  asyncBound = new Set<string>();
  plainCalleeNameOf(expr: CallExpr): string | undefined {
    const c = expr.callee as { kind: string; name?: string; segments?: string[] };
    if (c.kind === "IdentExpr") return c.name;
    if (c.kind === "PathExpr" && c.segments !== undefined) return c.segments.join(".");
    return undefined;
  }

  /** A frame field's byte offset by name (the plan's def spells them). */
  asyncFieldOffset(plan: AsyncFramePlan, field: string): number {
    const f = fieldAt(plan.valueStruct.def, field);
    if (f === undefined) throw new Error(`internal: async frame field '${field}' missing`);
    return f.offset;
  }

  // ------------------------------------------------------------------
  // Slice 1: the async extern's completion-form call
  // ------------------------------------------------------------------

  /**
   * `fetch(url, completion)` — the async extern outside any await: evaluate
   * the declared arguments, claim a ticket over the completion closure, and
   * call the wasm import (its trailing i32 ticket parameter the stub
   * carries). The call answers unit: the resolve delivers the Result to the
   * completion on a later host turn.
   */
  lowerAsyncExternCallSite(expr: CallExpr, dst: IrLocal | undefined): void {
    const name = this.plainCalleeNameOf(expr);
    const sig = name !== undefined ? this.check.functions.get(name) : undefined;
    if (sig === undefined || sig.extern?.async !== true) return;
    const argCount = Math.min(expr.args.length, sig.params.length);
    const args: number[] = [];
    for (let i = 0; i < argCount; i++) {
      const paramType = sig.params[i]!.type;
      const argTemp = this.newTemp(paramType, `asyncArg${i}`);
      this.evalExpr(expr.args[i]!, argTemp);
      // The boundary twin at an extern crossing (the free path's law): an
      // unboxed-element array argument boxes into the ABI row's form.
      const elem = paramType.kind === "array" ? paramType.elem : undefined;
      if (elem !== undefined && unboxedArrayElem(elem) !== undefined) {
        args.push(this.boxUnboxedArrayLocal(argTemp, elem, `asyncArg${i}`).index);
        continue;
      }
      args.push(argTemp.index);
    }
    // The completion argument sits exactly at `sig.params.length` and is
    // evaluated once, below, into the completion slot — the checker holds
    // the arity to declared-params-plus-one, so no other tail positions
    // exist to discard.
    const delivered = this.check.ctx.getOrCreateResult(sig.returnType, this.check.ctx.getOrCreateJsError());
    const completion = this.newTemp(this.check.ctx.internFn([delivered], this.check.ctx.unit), "asyncCompletion");
    const completionExpr = expr.args[sig.params.length];
    if (completionExpr !== undefined) {
      this.evalExpr(completionExpr, completion);
    }
    const ticket = this.newTemp(I32_TYPE, "asyncTicket");
    this.emit({ k: "call", dst: ticket.index, func: "__rho_async_push", args: [completion.index], span: expr.span });
    args.push(ticket.index);
    const target = dst ?? this.newTemp(sig.returnType, "asyncDiscard");
    void target;
    this.emit({ k: "call", func: sig.name, args, borrowArgs: true, span: expr.span });
  }

  /** Route the ordinary call path's async-extern shape here. */
  lowerCallMaybeAsync(expr: CallExpr, dst: IrLocal | undefined): boolean {
    const name = this.plainCalleeNameOf(expr);
    const sig = name !== undefined ? this.check.functions.get(name) : undefined;
    if (sig === undefined) return false;
    if (sig.extern?.async === true) {
      this.lowerAsyncExternCallSite(expr, dst);
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------
  // The resolve export (one per async extern)
  // ------------------------------------------------------------------

  /**
   * `rho_async_resolve$<ordinal>(ticket, ok, ...T's words, errName, errMsg)
   * -> unit`: the take claims the registered delivery closure (0 answers a
   * stale resolve and the export no-ops), the boundary words build the
   * extern's own `Result[T, JsError]`, and the fn-value dispatch hands the
   * Result to the closure. The export entry zeroes the frame budget: the
   * resolve runs on the host's turn, a fresh entry.
   */
  buildResolveExport(sig: import("../types.js").FnSignature): IrFunc {
    const ordinal = sig.extern!.ordinal;
    const name = `rho_async_resolve$${ordinal}`;
    const okType = sig.returnType;
    const jsErr = this.check.ctx.getOrCreateJsError();
    const delivered = this.check.ctx.getOrCreateResult(okType, jsErr);
    const saved = this.saveAsyncState(name);
    this.beginSynthesizedBody(name, this.check.ctx.unit);

    // The boundary order the spec spells: the ticket, the Ok flag, the Ok
    // word, then the rejection's two string facts. The locals mint in the
    // same order — an IrLocal's index IS its parameter position, and every
    // instruction's local reference reads through it.
    const ticket = this.makeLocal(I32_TYPE, "__ticket", true, false);
    const okFlag = this.makeLocal(I32_TYPE, "__ok", true, false);
    const okLocal = this.makeLocal(okType, "__okValue", true, false);
    const errName = this.makeLocal(jsErr.def.fields[0]!.type, "__errName", true, false);
    const errMsg = this.makeLocal(jsErr.def.fields[1]!.type, "__errMsg", true, false);
    const params: IrLocal[] = [ticket, okFlag, okLocal, errName, errMsg];

    const deliv = this.newTemp(this.check.ctx.internFn([delivered], this.check.ctx.unit), "deliv");
    this.emit({ k: "call", dst: deliv.index, func: "__rho_async_take", args: [ticket.index] });
    const zero = this.newTemp(I32_TYPE, "zero");
    this.emit({ k: "const", dst: zero.index, wasm: "i32", value: 0 });
    // The null check reads a borrowed copy: an owning read of a heap local
    // dups (a reference the compare would never release — the object's count
    // would stay high forever). A borrowed read is a raw word copy.
    const delivWord = this.newTemp(I32_TYPE, "delivWord");
    this.emit({ k: "loadLocal", dst: delivWord.index, src: deliv.index, wasm: "i32", borrow: true });
    const hasDeliv = this.newTemp(BOOL_TYPE, "hasDeliv");
    this.emit({ k: "binop", dst: hasDeliv.index, op: "ne", wasm: "i32", lhs: delivWord.index, rhs: zero.index });
    const result = this.newTemp(delivered, "result");
    // The carrier homes in the function frame: the bare declare is the same
    // law the match prologue lives by — the arms only WRITE it, and a slot
    // first heap-written inside a branch homes there and dies at the branch
    // end, one store before the dispatch reads it.
    this.emit({ k: "declareLocal", local: result.index });

    const thenList: IrInstr[] = [];
    this.intoList(thenList, () => {
      const isOk = this.newTemp(BOOL_TYPE, "isOk");
      this.emit({ k: "binop", dst: isOk.index, op: "ne", wasm: "i32", lhs: okFlag.index, rhs: zero.index });
      const okBody: IrInstr[] = [];
      this.intoList(okBody, () => {
        this.emitAllocEnum({ def: delivered.def, variantIndex: 0, payloadTypes: [okType] }, result, [okLocal]);
      });
      const errBody: IrInstr[] = [];
      this.intoList(errBody, () => {
        const jsErrType: RhoType = { kind: "struct", def: jsErr.def };
        const jsErrT = this.newTemp(jsErrType, "jsErr");
        const fields = jsErr.def.fields.map((f, i) => ({
          offset: f.offset,
          src: i === 0 ? errName.index : errMsg.index,
          wasm: wasmOf(f.type) as WasmVal,
        }));
        this.emit({
          k: "allocStruct",
          dst: jsErrT.index,
          typeId: jsErr.def.typeId,
          size: jsErr.def.size,
          fields,
        });
        this.emitAllocEnum({ def: delivered.def, variantIndex: 1, payloadTypes: [jsErrType] }, result, [jsErrT]);
      });
      this.emit({ k: "if", cond: isOk.index, then: okBody, else: errBody });
      // The fn-value dispatch: the delivery closure's funcref slot at +12,
      // the Result moving into the callee's parameter. The dispatch is the
      // borrowed-env convention (the same law every hoisted closure body
      // lives by — the body's `$env` never releases it), because ONE resolve
      // serves both completion kinds: the callback form's user closure and
      // the await form's state-machine delivery closure. The dispatcher owns
      // the release either way — the take handed this frame the registry's
      // reference, and the frame-end drop below frees the closure (walking
      // its captures) exactly once.
      const slot = this.newTemp(I32_TYPE, "delivSlot");
      this.emit({
        k: "loadField",
        dst: slot.index,
        local: deliv.index,
        offset: CLOSURE_SLOT_OFFSET,
        wasm: "i32",
        heap: false,
      });
      // The dispatch reads a borrowed copy of the claim (the emitter's
      // call_indirect moves the env word unconditionally — a borrowed copy's
      // move is harmless); the owned claim local keeps its reference and the
      // exit drop frees the closure exactly once.
      const delivBorrowed = this.newTemp(this.check.ctx.internFn([delivered], this.check.ctx.unit), "delivB");
      this.emit({ k: "loadLocal", dst: delivBorrowed.index, src: deliv.index, wasm: "i32", borrow: true });
      // The closure takes the Result BY VALUE through its own copy temp: the
      // resolver's row is re-read after this dispatch (the delivery stores
      // spell the group row's member words into the awaiting frame's
      // resumption rows), so the row must keep ownership. A heap row's copy
      // temp is the move the direct spelling spelled plus one dup/drop pair
      // at the exit — a word for word balanced shape either way.
      const delivArg = this.newTemp(delivered, "delivArg");
      this.emit({ k: "loadLocal", dst: delivArg.index, src: result.index, wasm: wasmOf(delivered) as WasmVal });
      this.emit({
        k: "callIndirect",
        callee: delivBorrowed.index,
        slot: slot.index,
        args: [delivArg.index],
        paramWasm: [wasmOf(delivered) as WasmVal],
        retWasm: "none",
        borrowRecv: true,
      });
    });
    this.emit({ k: "if", cond: hasDeliv.index, then: thenList, else: [] });
    // The dispatcher's release rides the frame-end pass: the take handed
    // this frame the registry's reference (a 0 on the stale path — rho_drop
    // is null-safe), the borrowed dispatch kept the slot owned on both arms,
    // and the function's exit drop frees the closure and walks its captures
    // exactly once.
    this.emit({ k: "return" });

    // The `exported` flag roots the resolve at the dead-code walk (nothing
    // else references it) and stamps the instance-entry prologue — the
    // resolve IS a re-entrancy boundary: the host's turn, a fresh entry, the
    // budget reset the stamp performs. The export row's boundary signature
    // comes from the same walk (the params' boundary values: the ticket and
    // flag words, the declared Ok type's edge, the rejection's two string
    // facts), and the `$` name never joins the JS declaration walks.
    return this.restoreAsyncState(saved, {
      name,
      params,
      retType: this.check.ctx.unit,
      wasmRet: "none",
      exported: true,
      exportName: name,
    });
  }

  // ------------------------------------------------------------------
  // Slices 2-3: the entry, the step, the delivery closures
  // ------------------------------------------------------------------

  /**
   * The async fn's ENTRY: the function's own name and signature stay (call
   * sites compile to an ordinary call), the body allocates the frame, moves
   * the arguments into their fields, runs the step once, and answers the
   * frame — the future value.
   */
  lowerAsyncFunction(decl: FnDecl, sig: import("../types.js").FnSignature): IrFunc {
    const plan = this.check.asyncFrames.get(sig.name)!;
    const frameType: RhoType = { kind: "struct", def: plan.valueStruct.def };
    const stepName = `asyncStep$${sig.name}`;
    const saved = this.saveAsyncState(sig.name);
    // The entry keeps the fn's own name and signature: call sites compile to
    // an ordinary call of it.
    this.beginSynthesizedBody(sig.name, frameType);
    this.currentSig = sig;

    const params: IrLocal[] = [];
    const boundaryUnboxes: { name: string; local: IrLocal; type: RhoType }[] = [];
    for (const param of sig.params) {
      const local = this.makeLocal(param.type, param.name, true, false);
      params.push(local);
      // The boundary twin's param mirror (see lower/functions.ts): an
      // exported entry's parameter whose shape reaches an unboxed-element
      // array arrives as the ABI row's boxed form and decomposes into the
      // module's own storage before anything spills into the frame — the
      // machine body reads the s-family's buffer exactly as its internal
      // sites spell it.
      if (sig.isExport === true && boundaryReachesUnboxedArray(param.type)) {
        boundaryUnboxes.push({ name: param.name, local, type: param.type });
      }
    }
    // The decompositions emit after every wasm parameter has claimed its
    // index; the spill source is the module-side twin.
    const spillSrcs: IrLocal[] = [...params];
    for (const b of boundaryUnboxes) {
      const i = sig.params.findIndex((p) => p.name === b.name);
      spillSrcs[i] = this.unboxBoundaryParamLocal(b.local, b.type, b.name);
    }
    const frame = this.newTemp(frameType, "future");
    this.emit({
      k: "allocStruct",
      dst: frame.index,
      typeId: plan.valueStruct.def.typeId,
      size: plan.valueStruct.def.size,
      fields: [],
      site: decl.span.start,
    });
    // The arguments move into their spill fields (the first `spills` entries
    // are the parameters, in order); the fresh allocation zeroed the state,
    // parent and result fields already.
    plan.spills.forEach((spill, i) => {
      const param = spillSrcs[i];
      if (param === undefined) return;
      this.emit({
        k: "storeField",
        local: frame.index,
        offset: this.asyncFieldOffset(plan, spill.field),
        wasm: wasmOf(param.type) as WasmVal,
        src: param.index,
      });
    });
    // One reference stays the future's answer; the step's parameter takes
    // the other (the call consumes it).
    const dup = this.newTemp(frameType, "futureStep");
    this.emit({ k: "dup", dst: dup.index, src: frame.index });
    this.emit({ k: "call", func: stepName, args: [dup.index], span: decl.span });
    this.emit({ k: "return", src: frame.index });

    // A root-module export (the default mode's `pub async fn`s, or the
    // `#[export]`-annotated ones in explicit mode): the ENTRY is the wasm
    // export — the host calls it, answers the frame, and registers the
    // completion watcher over it (the watch export this module synthesizes
    // beside it; the glue's Promise face wraps the pair).
    const exported = sig.isExport === true;
    const entry = this.restoreAsyncState(saved, {
      name: sig.name,
      params,
      retType: frameType,
      wasmRet: wasmOf(frameType) as WasmVal,
      ...(exported ? { exported: true } : {}),
      ...(exported && sig.exportName !== undefined ? { exportName: sig.exportName } : {}),
      // The Promise face's mark: the declared answer type the section's
      // async-exports record keys and the host's Promise type reads (the
      // wasm answer stays the frame pointer).
      ...(exported ? { asyncEntry: sig.returnType } : {}),
    });

    // The step and the per-site delivery closures hoist beside the user
    // functions.
    this.hoistedFuncs.push(this.buildAsyncStep(decl, sig, plan, stepName));
    plan.awaits.forEach((site, i) => {
      this.buildDeliveryClosure(sig.name, i + 1, site, plan);
    });
    return entry;
  }

  /**
   * The exported async fn's completion watcher: `rho_async_watch$<ordinal>`
   * takes the frame the entry answered and the ticket the glue generated,
   * and installs the done closure — a machine still running takes it into
   * the frame's `__parent` cell (the same cell the completion dispatches,
   * exactly the awaited face's shape); an already-done machine (every await
   * resolved inside the entry's own pass) answered into `__result` before
   * the glue ever watched, and the dispatch fires here, on the watch's
   * turn — the glue's call IS the host's turn, so the re-entrancy law
   * holds either way. The done body calls the module's `rho_async_done`
   * import with the ordinal (one import serves every exported async fn),
   * the ticket, the ok flag and the answer's boundary word — the Promise
   * settles.
   */
  buildAsyncWatchExport(sig: import("../types.js").FnSignature, ordinal: number): IrFunc {
    const plan = this.check.asyncFrames.get(sig.name)!;
    const frameType: RhoType = { kind: "struct", def: plan.valueStruct.def };
    const watchName = `rho_async_watch$${ordinal}`;
    const doneName = `asyncExportDone$${ordinal}`;

    // The done closure's funcref-table slot and body hoist first: the
    // watcher's allocClosure names the slot.
    const ticketType = this.check.ctx.i32;
    const captureTypes = [frameType, ticketType];
    const closureLayout = this.check.ctx.closureLayout(captureTypes);
    const slot = this.table.length;
    this.table.push(doneName);
    this.hoistedFuncs.push(this.buildDoneClosureBody(doneName, ordinal, plan, closureLayout, slot));

    // The watcher: (frame, ticket) -> unit.
    const saved = this.saveAsyncState(watchName);
    this.beginSynthesizedBody(watchName, this.check.ctx.unit);
    const frame = this.makeLocal(frameType, "$frame", true, false);
    const ticket = this.makeLocal(ticketType, "$ticket", true, false);
    const frameCap = this.newTemp(frameType, "watchFrame");
    this.emit({ k: "dup", dst: frameCap.index, src: frame.index });
    const ticketCap = this.newTemp(ticketType, "watchTicket");
    // A scalar capture is a raw word copy (dup is the owning reference's
    // increment — a scalar has no reference to count).
    this.emit({ k: "loadLocal", dst: ticketCap.index, src: ticket.index, wasm: "i32", borrow: true });
    const closure = this.newTemp(this.check.ctx.internFn([plan.resultType], this.check.ctx.unit), "watchClosure");
    this.emit({
      k: "allocClosure",
      dst: closure.index,
      typeId: closureLayout.typeId,
      size: closureLayout.size,
      fnSlot: slot,
      captures: [
        { offset: closureLayout.captures[0]!.offset, src: frameCap.index, wasm: "i32" },
        { offset: closureLayout.captures[1]!.offset, src: ticketCap.index, wasm: "i32" },
      ],
    });
    // The state read splits the arms: DONE_OF(plan) means the machine
    // finished inside the entry's own pass.
    const state = this.newTemp(I32_TYPE, "watchState");
    this.emit({ k: "loadField", dst: state.index, local: frame.index, offset: this.asyncFieldOffset(plan, "__state"), wasm: "i32", heap: false });
    const doneC = this.awConst(DONE_OF(plan));
    const isDone = this.newTemp(BOOL_TYPE, "watchDone");
    this.emit({ k: "binop", dst: isDone.index, op: "eq", wasm: "i32", lhs: state.index, rhs: doneC.index });

    // The done arm: the buffered answer rides the dispatch now. The same
    // borrowed-env convention the machine's completion keeps — the body's
    // `$env` never releases — and the dispatcher owns the closure's release
    // (the arm's explicit drop walks the captures, releasing the frame's
    // last surviving reference on this path).
    const doneArm: IrInstr[] = [];
    this.intoList(doneArm, () => {
      const value = this.newTemp(plan.resultType, "watchResult");
      this.emit({
        k: "loadField",
        dst: value.index,
        local: frame.index,
        offset: this.asyncFieldOffset(plan, "__result"),
        wasm: wasmOf(plan.resultType) as WasmVal,
        heap: isHeap(plan.resultType),
      });
      const slotW = this.newTemp(I32_TYPE, "watchSlot");
      this.emit({ k: "loadField", dst: slotW.index, local: closure.index, offset: CLOSURE_SLOT_OFFSET, wasm: "i32", heap: false });
      const closureB = this.newTemp(closure.type, "watchB");
      this.emit({ k: "loadLocal", dst: closureB.index, src: closure.index, wasm: "i32", borrow: true });
      this.emitCallIndirect(
        closureB,
        value.wasm !== "none" ? [value.index] : [],
        value.wasm !== "none" ? [plan.resultType] : [],
        this.check.ctx.unit,
        undefined,
        0,
        undefined,
        true,
      );
      if (isHeap(plan.resultType)) this.emit({ k: "drop", local: value.index });
      this.emit({ k: "drop", local: closure.index });
    });
    // The pending arm: the parent cell takes the closure's ownership (the
    // store moves it) — the machine's completion dispatches and drops it,
    // and the capture's frame dup is the reference that keeps the frame
    // alive past the glue's own.
    const pendingArm: IrInstr[] = [];
    this.intoList(pendingArm, () => {
      this.emit({ k: "storeField", local: frame.index, offset: this.asyncFieldOffset(plan, "__parent"), wasm: "i32", src: closure.index });
    });
    this.emit({ k: "if", cond: isDone.index, then: doneArm, else: pendingArm });
    this.emit({ k: "return" });
    return this.restoreAsyncState(saved, {
      name: watchName,
      params: [frame, ticket],
      retType: this.check.ctx.unit,
      wasmRet: "none",
      exported: true,
      exportName: watchName,
      // The boundary walk's plumbing mark (the raw i32s never join the
      // declared exports' rows; the async-exports record keys the name).
      asyncWatch: ordinal,
    });
  }

  /**
   * The done closure's body: the machine's completion for an exported async
   * fn. The env capture carries the frame (whose lifetime the `__parent`
   * cell holds to the dispatch — the body drops its dup after the read)
   * and the ticket (the glue's Promise key); the answer rides the value
   * parameter, straight to the `rho_async_done` import.
   */
  buildDoneClosureBody(
    doneName: string,
    ordinal: number,
    plan: AsyncFramePlan,
    closureLayout: { typeId: number; size: number; captures: { offset: number }[] },
    slot: number,
  ): IrFunc {
    void slot;
    const saved = this.saveAsyncState(doneName);
    this.beginSynthesizedBody(doneName, this.check.ctx.unit);
    const frameType: RhoType = { kind: "struct", def: plan.valueStruct.def };
    const ticketType = this.check.ctx.i32;
    const env = this.makeLocal(this.check.ctx.internFn([plan.resultType], this.check.ctx.unit), "$env", true, false);
    env.borrowedRecv = true;
    const value = this.makeLocal(plan.resultType, "__delivered", true, false);
    const params: IrLocal[] = [env, value];

    const frame = this.newTemp(frameType, "doneFrame");
    this.emit({
      k: "loadField",
      dst: frame.index,
      local: env.index,
      offset: closureLayout.captures[0]!.offset,
      wasm: "i32",
      heap: true,
    });
    const ticket = this.newTemp(ticketType, "doneTicket");
    this.emit({
      k: "loadField",
      dst: ticket.index,
      local: env.index,
      offset: closureLayout.captures[1]!.offset,
      wasm: "i32",
      heap: false,
    });
    // The frame read is a borrow: the registry's closure holds the frame's
    // reference, so the body's dup drops after the (empty) use.
    this.emit({ k: "drop", local: frame.index });
    const ordinalC = this.emitConstI32(ordinal, "ordinal");
    const okC = this.emitConstI32(1, "ok");
    const words: number[] = [];
    if (wasmOf(plan.resultType) !== "none") {
      // The boundary's boxed twin: an answer that reaches an unboxed-element
      // array at some edge crosses the done import as the ABI rows spell it —
      // one boxed element per word-pointer slot, the carriers rebuilt around
      // the converted edges — so the answer converts here, at the one
      // hand-off the module makes to the host's Promise walk. The machine's
      // own completions stay unboxed (rho-to-rho, both sides ride the
      // s-family); only this crossing sees the boxed form (see
      // lower/returns.ts). Today's Promise face admits the word-sized answers
      // alone (the checker's E0316), so the branch guards the law for the
      // day the face widens.
      const answer = boundaryReachesUnboxedArray(plan.resultType)
        ? this.liftBoundaryAnswerLocal(value, plan.resultType, "done")
        : value;
      words.push(answer.index);
    }
    this.emit({ k: "call", func: `rho_async_done$${ordinal}`, args: [ordinalC.index, ticket.index, okC.index, ...words] });
    this.emit({ k: "return" });
    return this.restoreAsyncState(saved, {
      name: doneName,
      params,
      retType: this.check.ctx.unit,
      wasmRet: "none",
    });
  }

  /**
   * The state-machine step: `(frame) -> unit`. The parameters restore from
   * their fields unconditionally (the entry stored them; every pass needs
   * them), then the guarded walk runs — every path exits through the async
   * completion.
   */
  buildAsyncStep(decl: FnDecl, sig: import("../types.js").FnSignature, plan: AsyncFramePlan, name: string): IrFunc {
    const frameType: RhoType = { kind: "struct", def: plan.valueStruct.def };
    const saved = this.saveAsyncState(name);
    this.beginSynthesizedBody(name, this.check.ctx.unit);

    const frame = this.makeLocal(frameType, "$frame", true, false);
    const params: IrLocal[] = [frame];
    this.asyncPlan = plan;
    this.asyncFrame = frame;
    this.asyncSpills = new Map();
    this.asyncOrdinals = new Map();
    plan.awaits.forEach((site, i) => this.asyncOrdinals.set(site.expr, i + 1));
    this.asyncSiteCounter = plan.awaits.length;
    this.asyncPathMax = 0;
    this.asyncSkipSave = new Set();
    // The parameters are bound from the start (the entry stored them; the
    // prologue restored them); every other binding joins when its walk point
    // initializes it.
    this.asyncBound = new Set<string>();
    for (let i = 0; i < sig.params.length; i++) {
      this.asyncBound.add(plan.spills[i]!.name);
    }

    for (const spill of plan.spills) {
      const local = this.makeLocal(spill.type, spill.name, false, false);
      this.asyncSpills.set(spill.name, { local, field: spill.field, type: spill.type });
    }
    // The parameters join the step's scope from the start (the prologue
    // restored them; a read of one is a read of its slot). Without the bind,
    // an await's argument evaluation read a name no scope held — the
    // lowered call took an uninitialized temp, silently for a scalar and as
    // an RC-balance error for a heap spill.
    for (let i = 0; i < sig.params.length; i++) {
      const entry = this.asyncSpills.get(plan.spills[i]!.name)!;
      this.declareInScope(plan.spills[i]!.name, entry.local as never);
    }
    // Every spill slots its home at the STEP's root frame before anything
    // restores: a value homed inside an if-arm's frame dies at the arm's pop
    // (the frame-end pass drops the frame's own slots), and the restored
    // value must live exactly as long as the step. The bare declare marks
    // the slot uninitialized-but-homed — no drop, no value.
    for (const spill of plan.spills) {
      const entry = this.asyncSpills.get(spill.name)!;
      this.emit({ k: "declareLocal", local: entry.local.index });
    }
    // EVERY spill restores here, not just the parameters: a resume pass's
    // guarded walk skips the statements before its resume point, so their
    // slots would hold garbage exactly when a later suspension's save needs
    // them. Restoring the whole set up front makes the save-all uniform
    // (every in-scope slot holds a real value), and the suspension's own
    // save stays the only writer of pre-resume fields. A heap field the
    // program has not bound yet reads 0 — the guard skips it (the slot stays
    // uninitialized; the binding's own lowering initializes it) — and a
    // bound field loads through the ordinary heap read (the dup the RC pass
    // inserts; the field keeps its reference, the suspension's storeField
    // drops it before the next overwrite).
    for (const spill of plan.spills) {
      const entry = this.asyncSpills.get(spill.name)!;
      const offset = this.asyncFieldOffset(plan, spill.field);
      if (isHeap(spill.type)) {
        const word = this.newTemp(I32_TYPE, "spillWord");
        this.emit({ k: "loadField", dst: word.index, local: frame.index, offset, wasm: "i32", heap: false });
        const zero = this.newTemp(I32_TYPE, "spillZero");
        this.emit({ k: "const", dst: zero.index, wasm: "i32", value: 0 });
        const nonNull = this.newTemp(BOOL_TYPE, "spillBound");
        this.emit({ k: "binop", dst: nonNull.index, op: "ne", wasm: "i32", lhs: word.index, rhs: zero.index });
        const arm: IrInstr[] = [];
        this.intoList(arm, () => {
          // The bare heap read only: the loadField's own RC treatment marks
          // the slot owned (the dup it inserts pairs with the field's
          // reference, released by the suspension's next storeField). A
          // trailing declareLocal would mean "the slot becomes uninitialized"
          // — a defensive drop of the value just restored.
          this.emit({
            k: "loadField",
            dst: entry.local.index,
            local: frame.index,
            offset,
            wasm: wasmOf(spill.type) as WasmVal,
            heap: true,
          });
        });
        this.emit({ k: "if", cond: nonNull.index, then: arm, else: [] });
      } else {
        this.emit({
          k: "loadField",
          dst: entry.local.index,
          local: frame.index,
          offset,
          wasm: wasmOf(spill.type) as WasmVal,
          heap: false,
        });
      }
    }

    // The body's walk. The fn-level block keeps the step's own scope (the
    // parameters' scope); nested blocks push their own.
    for (const stmt of decl.body.stmts) this.walkAsyncStmt(stmt);
    if (decl.body.tail !== undefined) {
      // The tail expression is the fn's answer: the completion exit takes it.
      this.walkAsyncTail(decl.body.tail);
    }

    const last = this.emitList[this.emitList.length - 1];
    if (last?.k !== "return" && last?.k !== "unreachable") {
      this.emit({ k: "unreachable" });
    }
    const out = this.restoreAsyncState(saved, {
      name,
      params,
      retType: this.check.ctx.unit,
      wasmRet: "none",
    });
    this.asyncPlan = undefined;
    this.asyncFrame = undefined;
    return out;
  }

  /**
   * The per-site delivery closure: `(env, delivered) -> unit` — store the
   * value into the site's field, advance the state word to this site's
   * ordinal, re-enter the step. The env carries the awaiting frame (plus,
   * for a future delivery, the child whose pending state the capture keeps
   * alive to its completion).
   */
  buildDeliveryClosure(
    fnName: string,
    ordinal: number,
    site: AwaitSitePlan,
    plan: AsyncFramePlan,
  ): { slot: number; name: string } {
    const frameType: RhoType = { kind: "struct", def: plan.valueStruct.def };
    const childType = site.childFrameType;
    const captureTypes = childType !== undefined ? [frameType, childType] : [frameType];
    const key = `${fnName}#${ordinal}`;
    const existing = this.delivSlotCache.get(key);
    if (existing !== undefined) return existing;
    const layout = this.check.ctx.closureLayout(captureTypes);
    const captureOffset = layout.captures[0]!.offset;
    const name = `asyncDeliv$${fnName}$${ordinal}`;
    const slot = this.table.length;
    this.table.push(name);
    const delivered = site.delivered;
    const saved = this.saveAsyncState(name);
    this.beginSynthesizedBody(name, this.check.ctx.unit);
    // The borrowed-env convention (the resolve and the completion exit both
    // dispatch borrowed, and the dispatcher owns the release): the body's
    // $env is a read — it loads the captures and re-enters the step, never
    // releasing the closure object itself.
    const env = this.makeLocal(this.check.ctx.internFn([delivered], this.check.ctx.unit), "$env", true, false);
    env.borrowedRecv = true;
    const value = this.makeLocal(delivered, "__delivered", true, false);
    const frame = this.newTemp(frameType, "frame");
    this.emit({
      k: "loadField",
      dst: frame.index,
      local: env.index,
      offset: captureOffset,
      wasm: "i32",
      heap: true,
    });
    this.emit({
      k: "storeField",
      local: frame.index,
      offset: this.asyncFieldOffset(plan, `__res$${ordinal}`),
      wasm: wasmOf(delivered) as WasmVal,
      src: value.index,
    });
    const stateT = this.newTemp(I32_TYPE, "state");
    this.emit({ k: "const", dst: stateT.index, wasm: "i32", value: ordinal });
    this.emit({
      k: "storeField",
      local: frame.index,
      offset: this.asyncFieldOffset(plan, "__state"),
      wasm: "i32",
      src: stateT.index,
    });
    this.emit({ k: "call", func: `asyncStep$${fnName}`, args: [frame.index] });
    this.emit({ k: "return" });
    this.hoistedFuncs.push(
      this.restoreAsyncState(saved, {
        name,
        params: [env, value],
        retType: this.check.ctx.unit,
        wasmRet: "none",
      }),
    );
    const entry = { slot, name };
    this.delivSlotCache.set(key, entry);
    return entry;
  }

  // ------------------------------------------------------------------
  // The walker state helpers
  // ------------------------------------------------------------------

  saveAsyncState(name: string): {
    locals: IrLocal[];
    emitList: IrInstr[];
    scopes: Map<string, unknown>[];
    tempCount: number;
    loopStack: LoopCtx[];
    sig: import("../types.js").FnSignature | undefined;
    fnName: string;
    env: IrLocal | undefined;
    resultMain: { okType: RhoType; errType: RhoType; fnType: RhoType } | undefined;
    devirtFacts: Map<number, string>;
    labelFlags: Map<string, unknown>;
    closureProvenance: Map<number, string>;
    curStepFrame: unknown;
  } {
    return {
      locals: this.locals,
      emitList: this.emitList,
      scopes: this.scopes,
      tempCount: this.tempCount,
      loopStack: this.loopStack,
      sig: this.currentSig,
      fnName: this.currentFnName,
      env: this.currentEnvLocal,
      resultMain: this.resultMain,
      devirtFacts: this.devirtFacts,
      labelFlags: this.labelFlags,
      closureProvenance: this.closureProvenance,
      curStepFrame: this.curStepFrame,
    };
  }

  restoreAsyncState(
    saved: {
      locals: IrLocal[];
      emitList: IrInstr[];
      scopes: Map<string, unknown>[];
      tempCount: number;
      loopStack: LoopCtx[];
      sig: import("../types.js").FnSignature | undefined;
      fnName: string;
      env: IrLocal | undefined;
      resultMain: { okType: RhoType; errType: RhoType; fnType: RhoType } | undefined;
      devirtFacts: Map<number, string>;
      labelFlags: Map<string, unknown>;
      closureProvenance: Map<number, string>;
      curStepFrame: unknown;
    },
    partial: {
      name: string;
      params: IrLocal[];
      retType: RhoType;
      wasmRet: WasmVal | "none";
      exported?: boolean;
      exportName?: string;
      extern?: IrFunc["extern"];
      asyncEntry?: RhoType;
      asyncWatch?: number;
    },
  ): IrFunc {
    const out: IrFunc = {
      name: partial.name,
      params: partial.params,
      locals: this.locals,
      retType: partial.retType,
      wasmRet: partial.wasmRet,
      body: this.emitList,
      ...(partial.exported ? { exported: true } : {}),
      ...(partial.exportName ? { exportName: partial.exportName } : {}),
      ...(partial.extern !== undefined ? { extern: partial.extern } : {}),
      ...(partial.asyncEntry !== undefined ? { asyncEntry: partial.asyncEntry } : {}),
      ...(partial.asyncWatch !== undefined ? { asyncWatch: partial.asyncWatch } : {}),
    };
    this.locals = saved.locals;
    this.emitList = saved.emitList;
    this.scopes = saved.scopes as typeof this.scopes;
    this.tempCount = saved.tempCount;
    this.loopStack = saved.loopStack;
    this.currentSig = saved.sig;
    this.currentFnName = saved.fnName;
    this.currentEnvLocal = saved.env;
    this.resultMain = saved.resultMain;
    this.devirtFacts.clear();
    for (const [k, v] of saved.devirtFacts) this.devirtFacts.set(k, v);
    this.labelFlags.clear();
    for (const [k, v] of saved.labelFlags) this.labelFlags.set(k, v as never);
    this.closureProvenance.clear();
    for (const [k, v] of saved.closureProvenance) this.closureProvenance.set(k, v);
    this.curStepFrame = saved.curStepFrame as never;
    return out;
  }

  /** The synthesized body's fresh per-function state: the same reset lowerClosureBody lives by. */
  beginSynthesizedBody(name: string, retType: RhoType): void {
    this.locals = [];
    this.emitList = [];
    this.scopes = [new Map()];
    this.tempCount = 0;
    this.loopStack = [];
    this.curStepFrame = undefined;
    this.currentFnName = name;
    this.currentSig = {
      name,
      nameSpan: { start: 0, end: 0 },
      params: [],
      returnType: retType,
      declSpan: { start: 0, end: 0 },
    };
    // A synthesized body is never the program's main: the Result-main
    // epilogue must not leak in from whatever function was lowered last.
    this.resultMain = undefined;
    this.devirtFacts.clear();
    this.labelFlags.clear();
    this.closureProvenance.clear();
  }

  // ------------------------------------------------------------------
  // The guarded body walk (methods on the mixin, one step's worth of state)
  // ------------------------------------------------------------------

  awOffset(field: string): number {
    return this.asyncFieldOffset(this.asyncPlan!, field);
  }

  awLoadState(): IrLocal {
    const t = this.newTemp(I32_TYPE, "state");
    this.emit({
      k: "loadField",
      dst: t.index,
      local: this.asyncFrame!.index,
      offset: this.awOffset("__state"),
      wasm: "i32",
      heap: false,
    });
    return t;
  }

  awConst(value: number): IrLocal {
    const t = this.newTemp(I32_TYPE, "k");
    this.emit({ k: "const", dst: t.index, wasm: "i32", value });
    return t;
  }

  awStoreState(value: number): void {
    const t = this.awConst(value);
    this.emit({
      k: "storeField",
      local: this.asyncFrame!.index,
      offset: this.awOffset("__state"),
      wasm: "i32",
      src: t.index,
    });
  }

  awSpill(name: string): SpillEntry | undefined {
    const entry = this.asyncSpills.get(name);
    if (entry === undefined) return undefined;
    const scopeEntry = this.lookupEntry(name);
    if (scopeEntry !== entry.local) return undefined;
    return entry;
  }

  /** The savable spill of `name`: spilled, in scope, and already bound. */
  awSavable(name: string): SpillEntry | undefined {
    if (!this.asyncBound.has(name)) return undefined;
    return this.awSpill(name);
  }

  /** The `if (state > pathMax) skip else body` guard every non-await statement lowers behind. */
  awGuarded(body: () => void): void {
    if (this.asyncPlan === undefined) {
      body();
      return;
    }
    const state = this.awLoadState();
    const bound = this.awConst(this.asyncPathMax);
    const past = this.newTemp(BOOL_TYPE, "past");
    this.emit({ k: "binop", dst: past.index, op: "gt", wasm: "i32", lhs: state.index, rhs: bound.index });
    const bodyInstrs: IrInstr[] = [];
    this.intoList(bodyInstrs, body);
    this.emit({ k: "if", cond: past.index, then: [], else: bodyInstrs });
  }

  /**
   * The suspension's save: every in-scope spilled binding stores into its
   * frame field (the store consumes each slot — the return follows, and the
   * slot is dead from here to the step's end). Moved slots (a capture or an
   * await took the value) skip: storing them again would consume twice.
   */
  awSaveAll(): void {
    for (const scope of this.scopes) {
      for (const [name] of scope) {
        if (this.asyncSkipSave.has(name)) continue;
        const spill = this.awSavable(name);
        if (spill === undefined) continue;
        this.emit({
          k: "storeField",
          local: this.asyncFrame!.index,
          offset: this.awOffset(spill.field),
          wasm: wasmOf(spill.type) as WasmVal,
          src: spill.local.index,
        });
      }
    }
  }

  walkAsyncStmt(stmt: Stmt): void {
    switch (stmt.kind) {
      case "LetStmt": {
        const letStmt = stmt as LetStmt;
        if (letStmt.init.kind === "IfExpr" && subtreeHasAwait(letStmt.init, this.check.legalAwaits)) {
          this.walkLetInitIf(letStmt);
          return;
        }
        if (letStmt.init.kind === "BlockExpr" && subtreeHasAwait(letStmt.init, this.check.legalAwaits)) {
          this.walkLetInitBlock(letStmt);
          return;
        }
        if (subtreeHasAwait(stmt, this.check.legalAwaits)) {
          this.walkLetWithAwait(letStmt);
          return;
        }
        this.awGuarded(() => this.lowerPlainLet(letStmt));
        return;
      }
      case "AssignStmt": {
        const assign = stmt as import("../ast.js").AssignStmt;
        if (assign.value.kind === "IfExpr" && subtreeHasAwait(assign.value, this.check.legalAwaits)) {
          this.walkAssignIf(assign);
          return;
        }
        if (assign.value.kind === "AwaitExpr" || (assign.value.kind === "TryExpr" && (assign.value as TryExpr).expr.kind === "AwaitExpr")) {
          this.walkAssignWithAwait(assign);
          return;
        }
        this.awGuarded(() => this.lowerStmt(stmt));
        return;
      }
      case "ExprStmt": {
        const expr = (stmt as import("../ast.js").ExprStmt).expr;
        if (expr.kind === "IfExpr" && subtreeHasAwait(stmt, this.check.legalAwaits)) {
          this.walkIfStatement(expr as IfExpr);
          return;
        }
        if (expr.kind === "BlockExpr" && subtreeHasAwait(expr, this.check.legalAwaits)) {
          this.walkAsyncBlockStatement(expr as BlockExpr);
          return;
        }
        if (subtreeHasAwait(stmt, this.check.legalAwaits)) {
          this.walkAwaitStatement(expr);
          return;
        }
        this.awGuarded(() => this.lowerStmt(stmt));
        return;
      }
      case "ReturnStmt":
        // The position law keeps awaits out of return values; the plain
        // return completes the state machine through the async exit.
        this.awGuarded(() => this.walkAsyncReturn(stmt as import("../ast.js").ReturnStmt));
        return;
      case "WhileStmt":
        if (subtreeHasAwait(stmt, this.check.legalAwaits)) {
          this.walkWhile(stmt as WhileStmt);
          return;
        }
        this.awGuarded(() => this.lowerStmt(stmt));
        return;
      case "ForStmt":
        if (subtreeHasAwait(stmt, this.check.legalAwaits)) {
          this.walkFor(stmt as ForStmt);
          return;
        }
        this.awGuarded(() => this.lowerStmt(stmt));
        return;
      case "BreakStmt":
        this.awGuarded(() => this.lowerStmt(stmt));
        return;
      case "ContinueStmt":
        // The state reset (and an async `for`'s cursor step) rides the loop
        // context's async hook, which lowerContinue invokes for every
        // back-edge — including a continue nested inside plain control flow
        // the plain statement lowering walks.
        this.lowerStmt(stmt);
        return;
      default:
        this.awGuarded(() => this.lowerStmt(stmt));
        return;
    }
  }

  /**
   * A `let` without an await in its initializer: the slot already holds the
   * prologue's restored value, so the guarded body only re-runs the
   * initializer on a pass that reaches this statement — the fresh pass and
   * every resume pass whose resume point is at or after it. A pass that
   * skips (state above this statement's prefix) keeps the restored field
   * value in the slot, exactly what its later reads and the next
   * suspension's save want.
   */
  lowerPlainLet(stmt: LetStmt): void {
    const declared = this.asyncSpills.get(stmt.name);
    const inScope = this.lookupEntry(stmt.name) !== undefined;
    if (declared === undefined || inScope) {
      // Not spilled (recovery) or already bound (a shadow in another scope
      // lowering plain): the ordinary path.
      this.lowerStmt(stmt as Stmt);
      return;
    }
    this.declareInScope(stmt.name, declared.local as never);
    this.awGuarded(() => {
      if (stmt.deferred === true) {
        this.emit({ k: "declareLocal", local: declared.local.index });
      } else {
        const temp = this.newTemp(declared.type, `init.${stmt.name}`);
        this.evalExpr(stmt.init, temp);
        this.emit({ k: "declareLocal", local: declared.local.index, init: temp.index });
      }
      // The value exists from here on: the next suspension saves the slot.
      this.asyncBound.add(stmt.name);
    });
    // The moved-slot census: a binding a CAPTURE or an ARGUMENT move consumed
    // never saves (its slot is dead from its declaration on — those moves
    // have no site the await walker visits). A binding a later `await`
    // consumes is NOT seeded here: the await's own site marks the skip at the
    // move's program position, so a future held across an EARLIER suspension
    // saves at that suspension and the resumed pass restores it.
    if (
      this.asyncPlan!.movedSpillNodes.has(stmt) &&
      !this.asyncPlan!.awaitMovedSpillNodes.has(stmt)
    ) {
      this.asyncSkipSave.add(stmt.name);
    } else {
      this.asyncSkipSave.delete(stmt.name);
    }
  }

  /**
   * `let x = { ... await ...; tail };` — a value block appended to the
   * enclosing statement: the block's statements walk as an ordinary nested
   * block (with the state guard skipping the whole construct on a resume
   * point past its awaits), and each branch of the block's tail delivers its
   * value.
   */
  walkAsyncBlockValue(block: BlockExpr, deliver: (tail: Expr | undefined) => void): void {
    const before = this.asyncPathMax;
    const ordinals = this.subtreeAwaitOrdinals(block);
    const high = ordinals.length > 0 ? Math.max(before, ...ordinals) : before;
    const state = this.awLoadState();
    const past = this.newTemp(BOOL_TYPE, "pastBlock");
    this.emit({
      k: "binop",
      dst: past.index,
      op: "gt",
      wasm: "i32",
      lhs: state.index,
      rhs: this.awConst(high).index,
    });
    const body: IrInstr[] = [];
    this.intoList(body, () => {
      this.pushScope();
      const savedMax = this.asyncPathMax;
      this.asyncPathMax = before;
      for (const inner of block.stmts) this.walkAsyncStmt(inner);
      if (block.tail !== undefined) this.walkValueTail(block.tail, deliver);
      else deliver(undefined);
      this.asyncPathMax = Math.max(savedMax, high);
      this.popScope();
    });
    this.emit({ k: "if", cond: past.index, then: [], else: body });
    this.asyncPathMax = Math.max(before, high);
  }

  /** `let x = { ... await ... };` — the value block initializer. */
  walkLetInitBlock(stmt: LetStmt): void {
    const declared = this.asyncSpills.get(stmt.name);
    const block = stmt.init as BlockExpr;
    if (declared === undefined) {
      this.walkAsyncBlockValue(block, (tail) => {
        if (tail !== undefined) this.evalExpr(tail, undefined);
      });
      return;
    }
    this.walkAsyncBlockValue(block, (tail) => {
      if (tail === undefined) {
        this.emit({ k: "declareLocal", local: declared.local.index });
        return;
      }
      const temp = this.newTemp(declared.type, `init.${stmt.name}`);
      this.evalExpr(tail, temp);
      this.emit({ k: "declareLocal", local: declared.local.index, init: temp.index });
    });
    this.declareInScope(stmt.name, declared.local as never);
    this.asyncBound.add(stmt.name);
    if (
      this.asyncPlan!.movedSpillNodes.has(stmt) &&
      !this.asyncPlan!.awaitMovedSpillNodes.has(stmt)
    ) {
      this.asyncSkipSave.add(stmt.name);
    } else {
      this.asyncSkipSave.delete(stmt.name);
    }
  }

  /** A standalone block statement carrying awaits: its statements scope and walk as one nested block. */
  walkAsyncBlockStatement(block: BlockExpr): void {
    const before = this.asyncPathMax;
    const ordinals = this.subtreeAwaitOrdinals(block);
    const high = ordinals.length > 0 ? Math.max(before, ...ordinals) : before;
    const state = this.awLoadState();
    const past = this.newTemp(BOOL_TYPE, "pastBlockStmt");
    this.emit({
      k: "binop",
      dst: past.index,
      op: "gt",
      wasm: "i32",
      lhs: state.index,
      rhs: this.awConst(high).index,
    });
    const body: IrInstr[] = [];
    this.intoList(body, () => {
      this.pushScope();
      const savedMax = this.asyncPathMax;
      this.asyncPathMax = before;
      for (const inner of block.stmts) this.walkAsyncStmt(inner);
      if (block.tail !== undefined) this.walkNestedBlockExpr(block.tail);
      this.asyncPathMax = Math.max(savedMax, high);
      this.popScope();
    });
    this.emit({ k: "if", cond: past.index, then: [], else: body });
    this.asyncPathMax = Math.max(before, high);
  }

  /** `let x = await e;` / `let x = await e?;` — the await fills the initializer. */
  walkLetWithAwait(stmt: LetStmt): void {
    const declared = this.asyncSpills.get(stmt.name)!;
    const init = stmt.init;
    const underTry = init.kind === "TryExpr";
    const awaitExpr = init.kind === "AwaitExpr" ? (init as AwaitExpr) : ((init as TryExpr).expr as AwaitExpr);
    this.lowerAwaitSite(awaitExpr, (value) => {
      // The scope bind rides the delivery: on the fresh pass the binding has
      // no value yet (the suspension returns before it exists), so the
      // suspension's save-all must not see the slot — the bound-set is what
      // the save-all reads.
      this.declareInScope(stmt.name, declared.local as never);
      if (underTry) {
        this.lowerAsyncTry(init as TryExpr, value, (unwrapped) => {
          this.emit({ k: "declareLocal", local: declared.local.index, init: unwrapped.index });
        });
      } else {
        this.emit({ k: "declareLocal", local: declared.local.index, init: value.index });
      }
      this.asyncBound.add(stmt.name);
    });
    // The same census split the plain let keeps: a CAPTURE- or ARGUMENT-moved
    // binding skips from its declaration; an AWAIT-moved binding skips from
    // the await's own site (the delivery here binds a live value that later
    // suspensions must save until the await consumes it).
    if (
      this.asyncPlan!.movedSpillNodes.has(stmt) &&
      !this.asyncPlan!.awaitMovedSpillNodes.has(stmt)
    ) {
      this.asyncSkipSave.add(stmt.name);
    }
  }

  /** `x = await e;` — the delivered value moves into the binding. */
  walkAssignWithAwait(assign: import("../ast.js").AssignStmt): void {
    const target = assign.target as { kind: string; name?: string };
    const declared = target.kind === "VarTarget" && target.name !== undefined ? this.awSpill(target.name) : undefined;
    const value = assign.value;
    const underTry = value.kind === "TryExpr";
    const awaitExpr = value.kind === "AwaitExpr" ? (value as AwaitExpr) : ((value as TryExpr).expr as AwaitExpr);
    this.lowerAwaitSite(awaitExpr, (delivered) => {
      if (underTry) {
        this.lowerAsyncTry(value as TryExpr, delivered, (unwrapped) => {
          this.writeAwaitTarget(declared, unwrapped, assign);
        });
      } else {
        this.writeAwaitTarget(declared, delivered, assign);
      }
    });
  }

  /** `let x = if c { await f(); a } else { b };` — the value-bearing if initializer. */
  walkLetInitIf(stmt: LetStmt): void {
    const declared = this.asyncSpills.get(stmt.name);
    const initIf = stmt.init as IfExpr;
    if (declared === undefined) {
      this.walkAsyncIfValue(initIf, (branchTail) => {
        if (branchTail !== undefined) this.evalExpr(branchTail, undefined);
      });
      return;
    }
    this.walkAsyncIfValue(initIf, (branchTail) => {
      if (branchTail === undefined) {
        this.emit({ k: "declareLocal", local: declared.local.index });
        return;
      }
      const temp = this.newTemp(declared.type, `init.${stmt.name}`);
      this.evalExpr(branchTail, temp);
      this.emit({ k: "declareLocal", local: declared.local.index, init: temp.index });
    });
    this.declareInScope(stmt.name, declared.local as never);
    this.asyncBound.add(stmt.name);
    if (
      this.asyncPlan!.movedSpillNodes.has(stmt) &&
      !this.asyncPlan!.awaitMovedSpillNodes.has(stmt)
    ) {
      this.asyncSkipSave.add(stmt.name);
    } else {
      this.asyncSkipSave.delete(stmt.name);
    }
  }

  /** `x = if c { await f(); a } else { b };` — the value-bearing assignment right side. */
  walkAssignIf(assign: import("../ast.js").AssignStmt): void {
    const target = assign.target as { kind: string; name?: string };
    const declared = target.kind === "VarTarget" && target.name !== undefined ? this.awSpill(target.name) : undefined;
    const ifExpr = assign.value as IfExpr;
    if (declared === undefined) {
      // A non-binding target has no async write shape yet; evaluate the
      // branches for effect so the compile stays valid (the checker already
      // refuses the unsupported target shapes on the await path).
      this.walkAsyncIfValue(ifExpr, (branchTail) => {
        if (branchTail !== undefined) this.evalExpr(branchTail, undefined);
      });
      return;
    }
    this.walkAsyncIfValue(ifExpr, (branchTail) => {
      if (branchTail === undefined) return;
      const temp = this.evalToTemp(branchTail, "rhs");
      if (temp === undefined) return;
      if (assign.op === "=") {
        this.emit({ k: "storeLocal", dst: declared.local.index, src: temp.index, wasm: wasmOf(declared.type) as WasmVal });
      } else {
        this.writeCompoundTarget(declared, temp, assign);
      }
    });
  }

  writeAwaitTarget(declared: SpillEntry | undefined, value: IrLocal, assign: import("../ast.js").AssignStmt): void {
    if (declared === undefined) return;
    const local = declared.local;
    if (assign.op === "=") {
      // The move: the delivered value's slot becomes the binding's.
      this.emit({ k: "declareLocal", local: local.index });
      this.emit({
        k: "storeLocal",
        dst: local.index,
        src: value.index,
        wasm: wasmOf(declared.type) as WasmVal,
      });
      return;
    }
    this.writeCompoundTarget(declared, value, assign);
  }

  /**
   * Apply a compound assignment's operator over the binding's current value
   * and the produced right side — shared by the await and value-if walks. The
   * walk must apply the operator instead of storing the right side raw
   * (x += await w answered w instead of x + w).
   */
  writeCompoundTarget(declared: SpillEntry, value: IrLocal, assign: import("../ast.js").AssignStmt): void {
    const local = declared.local;
    if (declared.type.kind === "struct" || declared.type.kind === "enum") {
      const method = this.check.compoundAssignCalls.get(assign);
      if (method === undefined) {
        this.discardTemp(value);
        return;
      }
      const result = this.newTemp(declared.type, "assignOp");
      this.emit({ k: "call", dst: result.index, func: method, args: [local.index, value.index] });
      this.emit({ k: "storeLocal", dst: local.index, src: result.index, wasm: wasmOf(declared.type) as WasmVal });
      return;
    }
    if (isStringType(declared.type) && assign.op === "+=") {
      const joined = this.newTemp(declared.type, "appended");
      this.emit({ k: "call", dst: joined.index, func: "rho_str_concat", args: [local.index, value.index] });
      this.emit({ k: "storeLocal", dst: local.index, src: joined.index, wasm: wasmOf(declared.type) as WasmVal });
      return;
    }
    const irOp = irOpForCompoundAssign(assign.op, declared.type);
    if (irOp === undefined) {
      this.discardTemp(value);
      return;
    }
    const cur = this.readLocal(local, ".cur");
    if (cur === undefined) {
      this.discardTemp(value);
      return;
    }
    let rhsOperand = value;
    if (assign.op === "<<=" || assign.op === ">>=") {
      rhsOperand = this.convertShiftCount(value, declared.type);
    }
    const result = this.newTemp(declared.type, "assignOp");
    this.emit({
      k: "binop",
      dst: result.index,
      op: irOp,
      wasm: wasmOf(declared.type) as WasmVal,
      lhs: cur.index,
      rhs: rhsOperand.index,
      ...(narrowLawOf(declared.type) !== undefined ? { mask: narrowLawOf(declared.type)! } : {}),
      ...((assign.op === "/=" || assign.op === "%=") ? { span: assign.span } : {}),
      ...(assign.op === "+=" || assign.op === "-=" || assign.op === "*=" ? this.debugArithSpan(declared.type, assign.span) : {}),
    });
    this.emit({ k: "storeLocal", dst: local.index, src: result.index, wasm: wasmOf(declared.type) as WasmVal });
  }

  /** `await e;` / `await e?;` as a statement — the answer (or its Ok value) discards. */
  walkAwaitStatement(expr: Expr): void {
    const underTry = expr.kind === "TryExpr";
    const awaitExpr = expr.kind === "AwaitExpr" ? (expr as AwaitExpr) : ((expr as TryExpr).expr as AwaitExpr);
    this.lowerAwaitSite(awaitExpr, (value) => {
      if (underTry) {
        this.lowerAsyncTry(expr as TryExpr, value, (unwrapped) => {
          this.discardTemp(unwrapped);
        });
      } else {
        this.discardTemp(value);
      }
    });
  }

  /** The body's tail expression: the fn's answer, taken by the completion exit. */
  walkAsyncTail(tail: Expr): void {
    const retType = this.asyncPlan!.resultType;
    if (tail.kind === "IfExpr" && subtreeHasAwait(tail, this.check.legalAwaits)) {
      this.walkAsyncIfValue(tail as IfExpr, (branchTail) => {
        if (wasmOf(retType) === "none") {
          if (branchTail !== undefined) this.evalExpr(branchTail, undefined);
          this.awComplete(undefined);
          return;
        }
        if (branchTail === undefined) {
          this.awComplete(undefined);
          return;
        }
        const value = this.newTemp(retType, "tailValue");
        this.evalExpr(branchTail, value);
        this.awComplete(value);
      });
      return;
    }
    if (tail.kind === "BlockExpr" && subtreeHasAwait(tail, this.check.legalAwaits)) {
      this.walkAsyncBlockValue(tail as BlockExpr, (branchTail) => {
        if (wasmOf(retType) === "none") {
          if (branchTail !== undefined) this.evalExpr(branchTail, undefined);
          this.awComplete(undefined);
          return;
        }
        if (branchTail === undefined) {
          this.awComplete(undefined);
          return;
        }
        const value = this.newTemp(retType, "tailValue");
        this.evalExpr(branchTail, value);
        this.awComplete(value);
      });
      return;
    }
    if (wasmOf(retType) === "none") {
      this.evalExpr(tail, undefined);
      this.awComplete(undefined);
      return;
    }
    const value = this.newTemp(retType, "tailValue");
    this.evalExpr(tail, value);
    this.awComplete(value);
  }

  /** The async fn's `return expr` (or bare return): the completion exit with the value. */
  walkAsyncReturn(stmt: import("../ast.js").ReturnStmt): void {
    const retType = this.asyncPlan!.resultType;
    if (stmt.value === undefined || wasmOf(retType) === "none") {
      if (stmt.value !== undefined) this.evalExpr(stmt.value, undefined);
      this.awComplete(undefined);
      return;
    }
    const value = this.newTemp(retType, "retValue");
    this.evalExpr(stmt.value, value);
    this.awComplete(value);
  }

  discardTemp(value: IrLocal): void {
    if (value.wasm === "none" || !value.heap) return;
    this.emit({ k: "drop", local: value.index });
  }

  /**
   * One await site: the three-way dispatch (state == k resume / state < k
   * start / state > k skip), the START machinery per operand kind, and the
   * delivered value's consumer.
   */
  lowerAwaitSite(awaitExpr: AwaitExpr, consume: (value: IrLocal) => void): void {
    // One ordinal per await NODE: an await-carrying `if` walks its branches
    // once for the dispatch arm and once for the fresh arm, and both walks
    // must name the same frame field (the plan has one `__res$k` per node).
    let ordinal = this.asyncOrdinals.get(awaitExpr);
    if (ordinal === undefined) {
      ordinal = ++this.asyncSiteCounter;
      this.asyncOrdinals.set(awaitExpr, ordinal);
    }
    const beforeMax = this.asyncPathMax;
    this.asyncPathMax = ordinal;
    const info = this.check.awaitInfos.get(awaitExpr);
    if (info === undefined) {
      // Checking failed here; the recovery walk still evaluates the operand.
      this.evalExpr(awaitExpr.expr, undefined);
      this.asyncPathMax = beforeMax;
      return;
    }
    // The `?` sugar (`await f()?` — the parser nests the Try inside the
    // await's operand): the delivered Result unwraps per the try law before
    // the binding consumes it, the Err arm completing the fn. The START
    // machinery works on the unwrapped operand (the call, or the binding
    // read the await moves).
    const rawOperand = awaitExpr.expr;
    const underTry = rawOperand.kind === "TryExpr";
    const operand = underTry ? (rawOperand as TryExpr).expr : rawOperand;
    const unwrappedConsume = underTry
      ? (value: IrLocal): void => {
          this.lowerAsyncTry(rawOperand as TryExpr, value, consume);
        }
      : consume;
    const resOffset = this.awOffset(`__res$${ordinal}`);
    const state = this.awLoadState();
    const kT = this.awConst(ordinal);
    const isResume = this.newTemp(BOOL_TYPE, "isResume");
    this.emit({ k: "binop", dst: isResume.index, op: "eq", wasm: "i32", lhs: state.index, rhs: kT.index });

    const resume: IrInstr[] = [];
    this.intoList(resume, () => {
      const value = this.newTemp(info.delivered, "delivered");
      this.emit({
        k: "loadField",
        dst: value.index,
        local: this.asyncFrame!.index,
        offset: resOffset,
        wasm: wasmOf(info.delivered) as WasmVal,
        heap: isHeap(info.delivered),
      });
      // Move the delivery out of its field. A heap field clears behind the
      // read (the cleared word reads 0, the frame's end-of-life drop of the
      // field is a no-op); a group field (the inline Result a `?` unwraps)
      // holds scalars — no reference, nothing to clear.
      if (isHeap(info.delivered)) {
        const zero = this.awConst(0);
        this.emit({ k: "storeField", local: this.asyncFrame!.index, offset: resOffset, wasm: "i32", src: zero.index });
      }
      unwrappedConsume(value);
    });

    const notResume: IrInstr[] = [];
    this.intoList(notResume, () => {
      const smaller = this.newTemp(BOOL_TYPE, "isStart");
      this.emit({ k: "binop", dst: smaller.index, op: "lt", wasm: "i32", lhs: state.index, rhs: kT.index });
      const start: IrInstr[] = [];
      this.intoList(start, () => {
        this.startAwait(operand, info, ordinal, unwrappedConsume);
      });
      this.emit({ k: "if", cond: smaller.index, then: start, else: [] });
    });
    this.emit({ k: "if", cond: isResume.index, then: resume, else: notResume });
    this.asyncPathMax = Math.max(beforeMax, ordinal);
  }

  /** The START arm: begin the awaited operation, then suspend or continue. */
  startAwait(
    operand: Expr,
    info: { kind: "future" | "extern"; delivered: RhoType },
    ordinal: number,
    consume: (value: IrLocal) => void,
  ): void {
    if (info.kind === "extern") {
      const call = operand as CallExpr;
      const name = this.plainCalleeNameOf(call);
      const sig = name !== undefined ? this.check.functions.get(name) : undefined;
      const args: number[] = [];
      if (sig !== undefined) {
        for (let i = 0; i < Math.min(call.args.length, sig.params.length); i++) {
          const argTemp = this.newTemp(sig.params[i]!.type, `awaitArg${i}`);
          this.evalExpr(call.args[i]!, argTemp);
          args.push(argTemp.index);
        }
      }
      const deliv = this.allocSiteDelivery(ordinal, info, undefined, undefined);
      const ticket = this.newTemp(I32_TYPE, "ticket");
      this.emit({ k: "call", dst: ticket.index, func: "__rho_async_push", args: [deliv.index] });
      if (sig !== undefined) {
        args.push(ticket.index);
        this.emit({ k: "call", func: sig.name, args, borrowArgs: true });
      }
      this.awSaveAll();
      this.awStoreState(ordinal);
      this.emit({ k: "return" });
      return;
    }
    // A future: an async fn call (the fresh frame) or a moved binding.
    if (operand.kind === "CallExpr") {
      const call = operand as CallExpr;
      const name = this.plainCalleeNameOf(call);
      const sig = name !== undefined ? this.check.functions.get(name) : undefined;
      const childPlan = name !== undefined ? this.check.asyncFrames.get(name) : undefined;
      if (sig === undefined || childPlan === undefined) {
        this.evalExpr(operand, undefined);
        return;
      }
      const args: number[] = [];
      for (let i = 0; i < Math.min(call.args.length, sig.params.length); i++) {
        const argTemp = this.newTemp(sig.params[i]!.type, `awaitArg${i}`);
        this.evalExpr(call.args[i]!, argTemp);
        args.push(argTemp.index);
      }
      const frameType: RhoType = { kind: "struct", def: childPlan.valueStruct.def };
      const fut = this.newTemp(frameType, "child");
      this.emit({ k: "call", dst: fut.index, func: sig.name, args });
      this.continueFutureAwait(fut, childPlan, ordinal, consume);
      return;
    }
    // A moved binding read: the store moves the slot's ownership. The
    // operand's type names the child frame (`Future$<fn>` → its plan).
    const name = (operand as import("../ast.js").IdentExpr).name;
    const binding = this.lookupEntry(name) as IrLocal | undefined;
    const bindingType = binding !== undefined ? binding.type : undefined;
    const childPlan = bindingType !== undefined ? this.planOfFrameType(bindingType) : undefined;
    if (binding === undefined || childPlan === undefined) return;
    const frameType: RhoType = { kind: "struct", def: childPlan.valueStruct.def };
    const fut = this.newTemp(frameType, "child");
    this.emit({ k: "storeLocal", dst: fut.index, src: binding.index, wasm: "i32" });
    // The move just consumed the slot: every suspension AFTER this point in
    // the walk skips it (a moved slot's store would consume twice). The
    // suspensions BEFORE this point saved the slot — the resumed pass's
    // prologue restored it, so this read moved a real value.
    this.asyncSkipSave.add(name);
    this.continueFutureAwait(fut, childPlan, ordinal, consume);
  }

  /** The child plan a `Future$<fn>`-typed value carries. */
  planOfFrameType(t: RhoType): AsyncFramePlan | undefined {
    if (t.kind !== "struct") return undefined;
    const name = t.def.name;
    if (!name.startsWith("Future$")) return undefined;
    for (const plan of this.check.asyncFrames.values()) {
      if (plan.valueStruct.def.typeId === t.def.typeId) return plan;
    }
    void name;
    return undefined;
  }

  /** A started future: synchronous completion continues, a pending one registers and suspends. */
  continueFutureAwait(
    fut: IrLocal,
    childPlan: AsyncFramePlan,
    ordinal: number,
    consume: (value: IrLocal) => void,
  ): void {
    const childStateOff = this.asyncFieldOffset(childPlan, "__state");
    const childResultOff = this.asyncFieldOffset(childPlan, "__result");
    const childParentOff = this.asyncFieldOffset(childPlan, "__parent");
    const done = this.awConst(DONE_OF(childPlan));
    const state = this.newTemp(I32_TYPE, "childState");
    this.emit({ k: "loadField", dst: state.index, local: fut.index, offset: childStateOff, wasm: "i32", heap: false });
    const isDone = this.newTemp(BOOL_TYPE, "isDone");
    this.emit({ k: "binop", dst: isDone.index, op: "eq", wasm: "i32", lhs: state.index, rhs: done.index });

    const sync: IrInstr[] = [];
    this.intoList(sync, () => {
      const value = this.newTemp(childPlan.resultType, "childResult");
      this.emit({
        k: "loadField",
        dst: value.index,
        local: fut.index,
        offset: childResultOff,
        wasm: wasmOf(childPlan.resultType) as WasmVal,
        heap: isHeap(childPlan.resultType),
      });
      // The same heap/group split the resume arm keeps: a heap result field
      // clears behind the read, a group result field is scalars.
      if (isHeap(childPlan.resultType)) {
        const zero = this.awConst(0);
        this.emit({ k: "storeField", local: fut.index, offset: childResultOff, wasm: "i32", src: zero.index });
      }
      // The await consumed the future: this frame's reference is its last.
      this.emit({ k: "drop", local: fut.index });
      consume(value);
    });
    const pending: IrInstr[] = [];
    this.intoList(pending, () => {
      const frameType: RhoType = { kind: "struct", def: this.asyncPlan!.valueStruct.def };
      const childType: RhoType = { kind: "struct", def: childPlan.valueStruct.def };
      // The child's capture dups this arm's own frame local — the reference
      // that keeps the pending child alive to its completion.
      this.pendingFutLocal = fut;
      const deliv = this.allocSiteDelivery(ordinal, { kind: "future", delivered: childPlan.resultType }, frameType, childType);
      this.pendingFutLocal = undefined;
      // The parent cell takes the delivery closure's ownership (the store
      // moves it); the closure's captures hold this frame and the child.
      this.emit({ k: "storeField", local: fut.index, offset: childParentOff, wasm: "i32", src: deliv.index });
      this.awSaveAll();
      this.awStoreState(ordinal);
      this.emit({ k: "return" });
    });
    this.emit({ k: "if", cond: isDone.index, then: sync, else: pending });
  }

  /**
   * The site's delivery closure object: the funcref slot (the hoisted body
   * the resolver dispatches) and the captures — the awaiting frame alone for
   * an extern delivery; the frame and the child for a future delivery (the
   * child's capture is the reference that keeps the pending frame alive to
   * its completion, released when the completion exit drops the parent
   * cell's loaded closure).
   */
  allocSiteDelivery(
    ordinal: number,
    info: { kind: "future" | "extern"; delivered: RhoType },
    frameTypeOverride: RhoType | undefined,
    childType: RhoType | undefined,
  ): IrLocal {
    const frameType = frameTypeOverride ?? { kind: "struct", def: this.asyncPlan!.valueStruct.def };
    const captureTypes = childType !== undefined ? [frameType, childType] : [frameType];
    const layout = this.check.ctx.closureLayout(captureTypes);
    const built = this.buildDeliverySlotFor(this.currentAsyncFnName(), ordinal, info, childType);
    const fnType = this.check.ctx.internFn([info.delivered], this.check.ctx.unit);
    const deliv = this.newTemp(fnType, "deliv");
    const frameCap = this.newTemp(frameType, "delivFrame");
    this.emit({ k: "dup", dst: frameCap.index, src: this.asyncFrame!.index });
    const captures: { offset: number; src: number; wasm: WasmVal }[] = [
      { offset: layout.captures[0]!.offset, src: frameCap.index, wasm: "i32" },
    ];
    if (childType !== undefined) {
      const childCap = this.newTemp(childType, "delivChild");
      // The child's reference dups off the fut local the pending arm holds.
      this.emit({ k: "dup", dst: childCap.index, src: this.pendingFutLocal!.index });
      captures.push({ offset: layout.captures[1]!.offset, src: childCap.index, wasm: "i32" });
    }
    this.emit({
      k: "allocClosure",
      dst: deliv.index,
      typeId: layout.typeId,
      size: layout.size,
      fnSlot: built.slot,
      captures,
    });
    return deliv;
  }

  pendingFutLocal: IrLocal | undefined;

  currentAsyncFnName(): string {
    return this.currentFnName.replace(/^asyncStep\$/, "");
  }

  buildDeliverySlotFor(
    fnName: string,
    ordinal: number,
    info: { kind: "future" | "extern"; delivered: RhoType },
    childType: RhoType | undefined,
  ): { slot: number; name: string } {
    const plan = this.check.asyncFrames.get(fnName);
    if (plan === undefined) throw new Error(`internal: no async plan for '${fnName}'`);
    const planSite: { expr: AwaitExpr; kind: "future" | "extern"; delivered: RhoType; childFrameType?: RhoType } = {
      expr: undefined as unknown as AwaitExpr,
      kind: info.kind,
      delivered: info.delivered,
    };
    if (childType !== undefined) planSite.childFrameType = childType;
    return this.buildDeliveryClosure(fnName, ordinal, planSite, plan);
  }

  /**
   * The completion exit: the fn's answer delivers through the parent cell
   * when one awaits, buffers into `__result` otherwise, and the step
   * returns either way. The parent's delivery closure carries the frame's
   * last surviving reference on the delivered path (its captures release
   * when the exit drops the cell's loaded closure), so the exit itself
   * performs no release there.
   */
  awComplete(value: IrLocal | undefined): void {
    const plan = this.asyncPlan!;
    this.awStoreState(plan.awaits.length + 1);
    const parentOff = this.awOffset("__parent");
    const parent = this.newTemp(this.check.ctx.internFn([plan.resultType], this.check.ctx.unit), "parent");
    this.emit({
      k: "loadField",
      dst: parent.index,
      local: this.asyncFrame!.index,
      offset: parentOff,
      wasm: "i32",
      heap: true,
    });
    const zero = this.awConst(0);
    // The null check reads a borrowed copy (the same law the resolve's
    // claim check keeps: an owning read would dup the closure's reference
    // into a compare nothing releases).
    const parentWord = this.newTemp(I32_TYPE, "parentWord");
    this.emit({ k: "loadLocal", dst: parentWord.index, src: parent.index, wasm: "i32", borrow: true });
    const hasParent = this.newTemp(BOOL_TYPE, "hasParent");
    this.emit({ k: "binop", dst: hasParent.index, op: "ne", wasm: "i32", lhs: parentWord.index, rhs: zero.index });
    const deliver: IrInstr[] = [];
    this.intoList(deliver, () => {
      const clear = this.awConst(0);
      // The cell clears first: the storeField's heap-field law drops the
      // field's own reference, the loaded word's dup stays in `parent`.
      this.emit({ k: "storeField", local: this.asyncFrame!.index, offset: parentOff, wasm: "i32", src: clear.index });
      const args = value !== undefined && value.wasm !== "none" ? [value.index] : [];
      // The borrowed-env dispatch: the delivery body's `$env` never
      // releases, the dispatch reads a borrowed copy (the emitter's
      // call_indirect moves the env word unconditionally — a borrowed
      // copy's move is harmless), and the owned loaded word's drop below is
      // what frees the closure — walking its captures, the child reference
      // that kept the pending frame alive among them.
      const parentBorrowed = this.newTemp(parent.type, "parentB");
      this.emit({ k: "loadLocal", dst: parentBorrowed.index, src: parent.index, wasm: "i32", borrow: true });
      this.emitCallIndirect(
        parentBorrowed,
        args,
        value !== undefined && value.wasm !== "none" ? [value.type] : [],
        this.check.ctx.unit,
        undefined,
        0,
        undefined,
        true,
      );
      this.emit({ k: "drop", local: parent.index });
    });
    const buffer: IrInstr[] = [];
    this.intoList(buffer, () => {
      if (value !== undefined && value.wasm !== "none") {
        this.emit({
          k: "storeField",
          local: this.asyncFrame!.index,
          offset: this.awOffset("__result"),
          wasm: wasmOf(value.type) as WasmVal,
          src: value.index,
        });
      }
      // The buffer arm releases the loaded cell word explicitly (a null —
      // the cell was empty): BOTH arms end consumed, so no join-time
      // defensive drop can run, and each path releases exactly its own
      // reference.
      this.emit({ k: "drop", local: parent.index });
    });
    this.emit({ k: "if", cond: hasParent.index, then: deliver, else: buffer });
    this.emit({ k: "return" });
  }

  /**
   * `await e?` — the delivered Result unwraps on Ok; the Err arm completes
   * the fn with its own Err (the early exit the sync `?` spells, in the
   * async completion's shape). A None-ride `?` (an Option-answering future)
   * completes with the fn's None.
   */
  lowerAsyncTry(expr: TryExpr, delivered: IrLocal, withOk: (value: IrLocal) => void): void {
    const info = this.check.tryInfos.get(expr);
    if (info === undefined) {
      this.discardTemp(delivered);
      return;
    }
    const plan = this.asyncPlan!;
    const tag = this.newTemp(I32_TYPE, "tryTag");
    this.emit({ k: "enumTag", dst: tag.index, local: delivered.index });
    const zero = this.awConst(0);
    const isOk = this.newTemp(BOOL_TYPE, "isOk");
    this.emit({ k: "binop", dst: isOk.index, op: "eq", wasm: "i32", lhs: tag.index, rhs: zero.index });
    const resultDef = (info.resultType as unknown as { def: import("../types.js").EnumDef }).def;
    const okSlot = resultDef.variants[0]!.slots[0]!;
    const errSlot = resultDef.variants[1]!.slots[0]!;
    const isOptionRide = resultDef.genericBase === "Option";

    const okType = info.okType;
    const okBody: IrInstr[] = [];
    this.intoList(okBody, () => {
      const okValue = this.newTemp(okType, "okValue");
      this.emit({
        k: "loadPayload",
        dst: okValue.index,
        local: delivered.index,
        slot: 0,
        offset: okSlot.offset,
        wasm: wasmOf(okType) as WasmVal,
        heap: isHeap(okType),
      });
      // A boxed delivered releases behind the extraction; a group delivered
      // (the inline Result a `?` unwraps) is scalars — it dies with its
      // locals, and a rho_drop on its tag word would be garbage.
      if (isHeap(delivered.type)) {
        this.emit({ k: "drop", local: delivered.index });
      }
      withOk(okValue);
    });
    const errBody: IrInstr[] = [];
    this.intoList(errBody, () => {
      const fnRetDef = (info.fnRetType as unknown as { def: import("../types.js").EnumDef }).def;
      if (isOptionRide) {
        // None propagates: the completion delivers the fn's own None.
        const retEnum = this.newTemp(info.fnRetType as RhoType, "fnNone");
        this.emitAllocEnum({ def: fnRetDef, variantIndex: 1, payloadTypes: [] }, retEnum, []);
        if (isHeap(delivered.type)) {
          this.emit({ k: "drop", local: delivered.index });
        }
        this.awComplete(retEnum);
        return;
      }
      const errType = info.errType;
      const errValue = this.newTemp(errType, "errValue");
      this.emit({
        k: "loadPayload",
        dst: errValue.index,
        local: delivered.index,
        slot: 0,
        offset: errSlot.offset,
        wasm: wasmOf(errType) as WasmVal,
        heap: isHeap(errType),
      });
      if (isHeap(delivered.type)) {
        this.emit({ k: "drop", local: delivered.index });
      }
      // The fn's own Err variant carries the payload to the completion.
      const errTemp = this.newTemp(info.fnRetType as RhoType, "fnErr");
      this.emitAllocEnum({ def: fnRetDef, variantIndex: 1, payloadTypes: [errType] }, errTemp, [errValue]);
      this.awComplete(errTemp);
      void plan;
    });
    this.emit({ k: "if", cond: isOk.index, then: okBody, else: errBody });
  }

  // ------------------------------------------------------------------
  // The constructs
  // ------------------------------------------------------------------

  /**
   * An `if` whose branches carry awaits: the dispatch memo field replays
   * the suspension pass's branch choice on the resume pass (the condition
   * does not re-run — its side effects ran once), and each branch walks
   * behind its own guards.
   */
  walkIfStatement(expr: IfExpr): void {
    const memo = this.asyncPlan!.condFields.find((c) => c.node === expr);
    const before = this.asyncPathMax;
    if (memo === undefined) {
      this.awGuarded(() => this.evalExpr(expr, undefined));
      return;
    }
    const memoOff = this.awOffset(memo.field);
    const ordinals = this.subtreeAwaitOrdinals(expr);
    const endOrd = ordinals.length > 0 ? Math.max(before, ...ordinals) : before;
    const state = this.awLoadState();
    const low = this.awConst(before);
    const high = this.awConst(endOrd);
    const above = this.newTemp(BOOL_TYPE, "above");
    this.emit({ k: "binop", dst: above.index, op: "gt", wasm: "i32", lhs: state.index, rhs: low.index });
    const below = this.newTemp(BOOL_TYPE, "below");
    this.emit({ k: "binop", dst: below.index, op: "le", wasm: "i32", lhs: state.index, rhs: high.index });
    const inside = this.newTemp(BOOL_TYPE, "inside");
    this.emit({ k: "binop", dst: inside.index, op: "and", wasm: "i32", lhs: above.index, rhs: below.index });
    // A resume point past this `if` (a later await) skips the whole construct:
    // the fresh arm would otherwise re-evaluate the condition and re-run.
    const pastIf = this.newTemp(BOOL_TYPE, "pastIf");
    this.emit({ k: "binop", dst: pastIf.index, op: "gt", wasm: "i32", lhs: state.index, rhs: high.index });

    const dispatch: IrInstr[] = [];
    this.intoList(dispatch, () => {
      const memoV = this.newTemp(I32_TYPE, "memo");
      this.emit({ k: "loadField", dst: memoV.index, local: this.asyncFrame!.index, offset: memoOff, wasm: "i32", heap: false });
      const zero = this.awConst(0);
      const chosen = this.newTemp(BOOL_TYPE, "then");
      this.emit({ k: "binop", dst: chosen.index, op: "ne", wasm: "i32", lhs: memoV.index, rhs: zero.index });
      const thenBody: IrInstr[] = [];
      this.intoList(thenBody, () => {
        this.asyncPathMax = before;
        this.walkNestedBlock(expr.thenBranch);
      });
      const elseBody: IrInstr[] = [];
      this.intoList(elseBody, () => {
        this.asyncPathMax = before;
        if (expr.elseBranch !== undefined) {
          if (expr.elseBranch.kind === "BlockExpr") this.walkNestedBlock(expr.elseBranch);
          else this.walkNestedBlockExpr(expr.elseBranch);
        }
      });
      this.emit({ k: "if", cond: chosen.index, then: thenBody, else: elseBody });
    });
    const fresh: IrInstr[] = [];
    this.intoList(fresh, () => {
      const condT = this.newTemp(BOOL_TYPE, "cond");
      this.evalExpr(expr.cond, condT);
      this.emit({ k: "storeField", local: this.asyncFrame!.index, offset: memoOff, wasm: "i32", src: condT.index });
      const thenBody: IrInstr[] = [];
      this.intoList(thenBody, () => {
        this.asyncPathMax = before;
        this.walkNestedBlock(expr.thenBranch);
      });
      const elseBody: IrInstr[] = [];
      this.intoList(elseBody, () => {
        this.asyncPathMax = before;
        if (expr.elseBranch !== undefined) {
          if (expr.elseBranch.kind === "BlockExpr") this.walkNestedBlock(expr.elseBranch);
          else this.walkNestedBlockExpr(expr.elseBranch);
        }
      });
      this.emit({ k: "if", cond: condT.index, then: thenBody, else: elseBody });
    });
    this.emit({
      k: "if",
      cond: pastIf.index,
      then: [],
      else: [{ k: "if", cond: inside.index, then: dispatch, else: fresh }],
    });
    this.asyncPathMax = Math.max(before, endOrd);
  }

  walkNestedBlock(block: BlockExpr): void {
    this.pushScope();
    for (const stmt of block.stmts) this.walkAsyncStmt(stmt);
    if (block.tail !== undefined) this.walkNestedBlockExpr(block.tail);
    this.popScope();
  }

  /** A nested block's tail (or an if-expression statement body) as an expression. */
  walkNestedBlockExpr(expr: Expr): void {
    if (expr.kind === "AwaitExpr" || (expr.kind === "TryExpr" && (expr as TryExpr).expr.kind === "AwaitExpr")) {
      this.walkAwaitStatement(expr);
      return;
    }
    if (expr.kind === "IfExpr" && subtreeHasAwait(expr, this.check.legalAwaits)) {
      if ((expr as IfExpr).thenBranch.tail === undefined) {
        this.walkIfStatement(expr as IfExpr);
      } else {
        // A value-shaped nested if in a statement/loop-tail position: walk
        // the value dispatch and discard the branch result.
        this.walkAsyncIfValue(expr as IfExpr, (branchTail) => {
          if (branchTail !== undefined) this.evalExpr(branchTail, undefined);
        });
      }
      return;
    }
    this.evalExpr(expr, undefined);
  }

  /**
   * A value-position `if` whose branches carry awaits: the same memo dispatch
   * as the statement walk, but each branch delivers its tail value through
   * `deliver` instead of discarding it. Used for the fn tail, a `let`
   * initializer, an assignment right side and a nested value-if tail.
   */
  walkAsyncIfValue(expr: IfExpr, deliver: (branchTail: Expr | undefined) => void): void {
    const memo = this.asyncPlan!.condFields.find((c) => c.node === expr);
    const before = this.asyncPathMax;
    if (memo === undefined) {
      this.awGuarded(() => {
        if (expr.thenBranch.tail !== undefined) deliver(expr.thenBranch.tail);
      });
      return;
    }
    const memoOff = this.awOffset(memo.field);
    const ordinals = this.subtreeAwaitOrdinals(expr);
    const endOrd = ordinals.length > 0 ? Math.max(before, ...ordinals) : before;
    const state = this.awLoadState();
    const low = this.awConst(before);
    const high = this.awConst(endOrd);
    const above = this.newTemp(BOOL_TYPE, "above");
    this.emit({ k: "binop", dst: above.index, op: "gt", wasm: "i32", lhs: state.index, rhs: low.index });
    const below = this.newTemp(BOOL_TYPE, "below");
    this.emit({ k: "binop", dst: below.index, op: "le", wasm: "i32", lhs: state.index, rhs: high.index });
    const inside = this.newTemp(BOOL_TYPE, "inside");
    this.emit({ k: "binop", dst: inside.index, op: "and", wasm: "i32", lhs: above.index, rhs: below.index });
    const pastIf = this.newTemp(BOOL_TYPE, "pastIf");
    this.emit({ k: "binop", dst: pastIf.index, op: "gt", wasm: "i32", lhs: state.index, rhs: high.index });

    const emitBranches = (freshCond: boolean): void => {
      let condTemp: IrLocal | undefined;
      if (freshCond) {
        condTemp = this.newTemp(BOOL_TYPE, "cond");
        this.evalExpr(expr.cond, condTemp);
        this.emit({ k: "storeField", local: this.asyncFrame!.index, offset: memoOff, wasm: "i32", src: condTemp.index });
      }
      const thenBody: IrInstr[] = [];
      this.intoList(thenBody, () => {
        this.asyncPathMax = before;
        this.walkValueBranch(expr.thenBranch, deliver);
      });
      const elseBody: IrInstr[] = [];
      this.intoList(elseBody, () => {
        this.asyncPathMax = before;
        this.walkValueElse(expr.elseBranch, deliver);
      });
      if (condTemp !== undefined) {
        this.emit({ k: "if", cond: condTemp.index, then: thenBody, else: elseBody });
      } else {
        const memoV = this.newTemp(I32_TYPE, "memo");
        this.emit({ k: "loadField", dst: memoV.index, local: this.asyncFrame!.index, offset: memoOff, wasm: "i32", heap: false });
        const zero = this.awConst(0);
        const chosen = this.newTemp(BOOL_TYPE, "then");
        this.emit({ k: "binop", dst: chosen.index, op: "ne", wasm: "i32", lhs: memoV.index, rhs: zero.index });
        this.emit({ k: "if", cond: chosen.index, then: thenBody, else: elseBody });
      }
    };

    const dispatch: IrInstr[] = [];
    this.intoList(dispatch, () => emitBranches(false));
    const fresh: IrInstr[] = [];
    this.intoList(fresh, () => emitBranches(true));
    this.emit({
      k: "if",
      cond: pastIf.index,
      then: [],
      else: [{ k: "if", cond: inside.index, then: dispatch, else: fresh }],
    });
    this.asyncPathMax = Math.max(before, endOrd);
  }

  /** One branch block of a value-position `if`: statements walk normally, the tail delivers. */
  walkValueBranch(block: BlockExpr, deliver: (branchTail: Expr | undefined) => void): void {
    this.pushScope();
    for (const stmt of block.stmts) this.walkAsyncStmt(stmt);
    if (block.tail !== undefined) this.walkValueTail(block.tail, deliver);
    else deliver(undefined);
    this.popScope();
  }

  /** A value-position else branch: a block walks as a value branch, an else-if nests. */
  walkValueElse(branch: BlockExpr | IfExpr | undefined, deliver: (branchTail: Expr | undefined) => void): void {
    if (branch === undefined) {
      deliver(undefined);
      return;
    }
    if (branch.kind === "BlockExpr") {
      this.walkValueBranch(branch as BlockExpr, deliver);
      return;
    }
    this.walkValueTail(branch, deliver);
  }

  /** A value-position tail expression: an await-carrying `if` nests, other expressions deliver. */
  walkValueTail(expr: Expr, deliver: (branchTail: Expr | undefined) => void): void {
    if (expr.kind === "IfExpr" && subtreeHasAwait(expr, this.check.legalAwaits)) {
      this.walkAsyncIfValue(expr as IfExpr, deliver);
      return;
    }
    deliver(expr);
  }

  /** Every legal await site in a subtree, walk order. */
  collectSubtreeAwaits(root: Expr | Stmt): AwaitExpr[] {
    const out: AwaitExpr[] = [];
    walkSubtree(root, (awaitExpr) => {
      if (this.check.legalAwaits.has(awaitExpr)) out.push(awaitExpr);
    });
    return out;
  }

  /** The legal await sites an expression subtree carries. */
  countSubtreeAwaits(root: Expr | Stmt): number {
    return this.collectSubtreeAwaits(root).length;
  }

  /** The plan ordinals of a subtree's await sites. */
  subtreeAwaitOrdinals(root: Expr | Stmt): number[] {
    const out: number[] = [];
    for (const site of this.collectSubtreeAwaits(root)) {
      const ordinal = this.asyncOrdinals.get(site);
      if (ordinal !== undefined) out.push(ordinal);
    }
    return out;
  }

  /**
   * An await-carrying `while`: the resume entry skips the condition (its
   * answer already chose this iteration), the body walks behind its guards,
   * and the bottom resets the state so the next iteration is fresh.
   */
  walkWhile(stmt: WhileStmt): void {
    const plan = this.asyncPlan!;
    this.killFactsAssignedIn(stmt.body);
    const ordinals = this.subtreeAwaitOrdinals(stmt.body);
    const low = ordinals.length > 0 ? Math.min(...ordinals) : this.asyncSiteCounter + 1;
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);
    const high = ordinals.length > 0 ? Math.max(...ordinals) : low - 1;
    const condT = this.newTemp(BOOL_TYPE, "cond");
    const ctx: LoopCtx = {
      kind: "while",
      node: stmt,
      asyncBackEdge: () => {
        // A continue is a back-edge: the next iteration is fresh.
        this.awStoreState(0);
      },
    };
    const bodyInstrs: IrInstr[] = [];
    this.intoList(bodyInstrs, () => {
      const state = this.awLoadState();
      // A resume point past this loop's ordinals (a later await) skips the
      // whole loop: it already finished before the suspension, and the
      // fresh header would otherwise re-run it forever.
      const pastLoop = this.newTemp(BOOL_TYPE, "pastLoop");
      this.emit({ k: "binop", dst: pastLoop.index, op: "gt", wasm: "i32", lhs: state.index, rhs: this.awConst(high).index });
      this.emit({ k: "if", cond: pastLoop.index, then: [{ k: "brk" }], else: [] });
      const above = this.newTemp(BOOL_TYPE, "r1");
      this.emit({ k: "binop", dst: above.index, op: "ge", wasm: "i32", lhs: state.index, rhs: this.awConst(low).index });
      const below = this.newTemp(BOOL_TYPE, "r2");
      this.emit({ k: "binop", dst: below.index, op: "le", wasm: "i32", lhs: state.index, rhs: this.awConst(high).index });
      const resume = this.newTemp(BOOL_TYPE, "resume");
      this.emit({ k: "binop", dst: resume.index, op: "and", wasm: "i32", lhs: above.index, rhs: below.index });
      const freshArm: IrInstr[] = [];
      this.intoList(freshArm, () => {
        this.evalExpr(stmt.cond, condT);
        const go = this.newTemp(BOOL_TYPE, "go");
        this.emit({ k: "binop", dst: go.index, op: "eq", wasm: "i32", lhs: condT.index, rhs: this.awConst(1).index });
        const exitBrk: IrInstr[] = [{ k: "brk" }];
        this.emit({ k: "if", cond: go.index, then: [], else: exitBrk });
      });
      this.emit({ k: "if", cond: resume.index, then: [], else: freshArm });

      this.pushScope();
      this.loopStack.push(ctx);
      const savedMax = this.asyncPathMax;
      // The iteration's path prefix carries every await before the loop:
      // statements before the body's first await run on a fresh pass and on
      // a pass resuming an earlier wait, and skip only this loop's awaits.
      this.asyncPathMax = low - 1;
      for (const inner of stmt.body.stmts) this.walkAsyncStmt(inner);
      if (stmt.body.tail !== undefined) this.walkNestedBlockExpr(stmt.body.tail);
      this.asyncPathMax = Math.max(savedMax, high);
      this.loopStack.pop();
      this.popScope();
      this.emitLoopJumpExits(stmt, ctx, jumpSites);
      // The bottom reset: every back-edge path that reaches here is fresh.
      this.awStoreState(0);
    });
    this.unregisterLabelFlags(stmt);
    // The re-entry is unconditional: the condition's real test lives in the
    // body's fresh header (whose false arm breaks), and every pass — the
    // first, a fresh iteration, a resume re-entering the header — comes
    // back around the always-true back-edge. A suspension leaves the whole
    // step; the delivery's re-entry starts from the top and the state
    // dispatch lands inside the loop again.
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      this.emit({ k: "const", dst: condT.index, wasm: "i32", value: 1 });
    });
    this.emit({ k: "while", condInstrs, cond: condT.index, body: bodyInstrs });
    void plan;
  }

  /**
   * An await-carrying `for`: the header's sequence/length/cursor live in
   * the frame fields (a suspension preserves them), the resume entry skips
   * the whole header, and the body entry binds the loop variable — a fresh
   * element read on a fresh pass, the field's saved value on a resume pass.
   */
  walkFor(stmt: ForStmt): void {
    const plan = this.asyncPlan!;
    const loop = plan.loopFields.find((f) => f.node === stmt)!;
    const spill = this.asyncSpills.get(stmt.name)!;
    const iterable = stmt.iterable;
    const isRange = iterable.kind === "range";
    const range = isRange ? (iterable as { kind: "range"; start: Expr; end: Expr; inclusive: boolean }) : undefined;
    const seqType = loop.aux0Type;
    const elemType = spill.type;
    const cursorOff = this.awOffset(loop.cursor);
    const aux0Off = this.awOffset(loop.aux0);
    const aux1Off = this.awOffset(loop.aux1);

    this.killFactsAssignedIn(stmt.body);
    const ordinals = this.subtreeAwaitOrdinals(stmt.body);
    const low = ordinals.length > 0 ? Math.min(...ordinals) : this.asyncSiteCounter + 1;
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);
    const high = ordinals.length > 0 ? Math.max(...ordinals) : low - 1;
    const condT = this.newTemp(BOOL_TYPE, "cond");
    // The header's one-shot flag: the iterable's evaluation (a range's end
    // and start, a sequence object and its length) runs once per step
    // invocation — on a fresh pass's first reach of this loop. It is a
    // LOCAL, not the state word: the bottom resets the state to 0 every
    // iteration, and the second iteration must re-run only the condition,
    // never the iterable's side effects.
    const firstHeader = this.newTemp(BOOL_TYPE, "firstHeader");
    this.emit({ k: "const", dst: firstHeader.index, wasm: "i32", value: 1 });
    const ctx: LoopCtx = {
      kind: "while",
      node: stmt,
      asyncBackEdge: () => {
        // A continue is a back-edge: reset the state, clear the header's
        // one-shot flag (a continue on the first iteration must not re-run
        // the range setup and reset the cursor), and advance the cursor.
        this.awStoreState(0);
        const clear = this.awConst(0);
        this.emit({ k: "storeLocal", dst: firstHeader.index, src: clear.index, wasm: "i32" });
        this.emitForStepField(loop);
      },
    };
    const bodyInstrs: IrInstr[] = [];
    this.intoList(bodyInstrs, () => {
      const state = this.awLoadState();
      // A resume point past this loop's ordinals (a later await, in this
      // loop's successor) skips the loop: without the skip the fresh header
      // re-ran the first loop before the second loop's resumption.
      const pastLoop = this.newTemp(BOOL_TYPE, "pastLoop");
      this.emit({ k: "binop", dst: pastLoop.index, op: "gt", wasm: "i32", lhs: state.index, rhs: this.awConst(high).index });
      this.emit({ k: "if", cond: pastLoop.index, then: [{ k: "brk" }], else: [] });
      const above = this.newTemp(BOOL_TYPE, "r1");
      this.emit({ k: "binop", dst: above.index, op: "ge", wasm: "i32", lhs: state.index, rhs: this.awConst(low).index });
      const below = this.newTemp(BOOL_TYPE, "r2");
      this.emit({ k: "binop", dst: below.index, op: "le", wasm: "i32", lhs: state.index, rhs: this.awConst(high).index });
      const resume = this.newTemp(BOOL_TYPE, "resume");
      this.emit({ k: "binop", dst: resume.index, op: "and", wasm: "i32", lhs: above.index, rhs: below.index });
      const notResume: IrInstr[] = [];
      this.intoList(notResume, () => {
        // The one-shot setup: only on a pass that entered the loop fresh
        // (state below this loop's ordinals — a resume pass's state sits in
        // [low, high]) and only on the invocation's first reach (the flag
        // clears at the bottom, so the second and later iterations of the
        // same invocation skip straight to the condition).
        const setupOk = this.newTemp(BOOL_TYPE, "headerOk");
        this.emit({ k: "binop", dst: setupOk.index, op: "and", wasm: "i32", lhs: firstHeader.index, rhs: this.awConst(1).index });
        const header: IrInstr[] = [];
        this.intoList(header, () => {
          if (range !== undefined) {
            const endT = this.newTemp(elemType, "forEnd");
            this.evalExpr(range.end, endT);
            this.emit({
              k: "storeField",
              local: this.asyncFrame!.index,
              offset: aux0Off,
              wasm: wasmOf(elemType) as WasmVal,
              src: endT.index,
            });
            const startT = this.newTemp(elemType, "forStart");
            this.evalExpr(range.start, startT);
            this.emit({
              k: "storeField",
              local: this.asyncFrame!.index,
              offset: cursorOff,
              wasm: wasmOf(elemType) as WasmVal,
              src: startT.index,
            });
          } else {
            const seqT = this.newTemp(seqType, "forSeq");
            this.evalExpr((iterable as { kind: "expr"; expr: Expr }).expr, seqT);
            this.emit({ k: "storeField", local: this.asyncFrame!.index, offset: aux0Off, wasm: "i32", src: seqT.index });
            // The length read borrows its own owning copy: the heap load dups
            // the frame field's reference and the owned len drops that copy,
            // leaving the frame's reference intact.
            const lenArg = this.newTemp(seqType, "forLenArg");
            this.emit({
              k: "loadField",
              dst: lenArg.index,
              local: this.asyncFrame!.index,
              offset: aux0Off,
              wasm: "i32",
              heap: true,
            });
            const len = this.newTemp(I32_TYPE, "forLen");
            this.emit({
              k: "call",
              dst: len.index,
              func: seqType.kind === "bytes" ? "rho_bytes_len" : "rho_array_len",
              args: [lenArg.index],
            });
            this.emit({ k: "storeField", local: this.asyncFrame!.index, offset: aux1Off, wasm: "i32", src: len.index });
            const zero = this.awConst(0);
            this.emit({ k: "storeField", local: this.asyncFrame!.index, offset: cursorOff, wasm: "i32", src: zero.index });
          }
        });
        this.emit({ k: "if", cond: setupOk.index, then: header, else: [] });
        // The entry condition: cursor vs the bound — every iteration.
        this.emitForCondition(stmt, loop, range !== undefined, condT);
        const go = this.newTemp(BOOL_TYPE, "go");
        this.emit({ k: "binop", dst: go.index, op: "eq", wasm: "i32", lhs: condT.index, rhs: this.awConst(1).index });
        const exitBrk: IrInstr[] = [{ k: "brk" }];
        this.emit({ k: "if", cond: go.index, then: [], else: exitBrk });
      });
      this.emit({ k: "if", cond: resume.index, then: [], else: notResume });

      // The loop variable: a fresh element read (or the cursor itself) on a
      // fresh pass; the field's saved value on a resume pass.
      const bindResume: IrInstr[] = [];
      this.intoList(bindResume, () => {
        const restored = this.newTemp(elemType, "forVar");
        this.emit({
          k: "loadField",
          dst: restored.index,
          local: this.asyncFrame!.index,
          offset: this.awOffset(spill.field),
          wasm: wasmOf(elemType) as WasmVal,
          heap: isHeap(elemType),
        });
        this.emit({ k: "declareLocal", local: spill.local.index, init: restored.index });
      });
      const bindFresh: IrInstr[] = [];
      this.intoList(bindFresh, () => {
        if (range !== undefined) {
          const cursorV = this.newTemp(elemType, "forVar");
          this.emit({
            k: "loadField",
            dst: cursorV.index,
            local: this.asyncFrame!.index,
            offset: cursorOff,
            wasm: wasmOf(elemType) as WasmVal,
            heap: false,
          });
          this.emit({ k: "declareLocal", local: spill.local.index, init: cursorV.index });
        } else {
          this.emitElementRead(loop, seqType, elemType, spill.local);
        }
      });
      this.emit({ k: "if", cond: resume.index, then: bindResume, else: bindFresh });
      // The loop variable's value exists from the bind on: the next
      // suspension saves its slot.
      this.asyncBound.add(stmt.name);

      this.pushScope();
      this.declareInScope(stmt.name, spill.local as never);
      this.loopStack.push(ctx);
      const savedMax = this.asyncPathMax;
      this.asyncPathMax = low - 1;
      for (const inner of stmt.body.stmts) this.walkAsyncStmt(inner);
      if (stmt.body.tail !== undefined) this.walkNestedBlockExpr(stmt.body.tail);
      this.asyncPathMax = Math.max(savedMax, high);
      this.loopStack.pop();
      this.popScope();
      this.emitLoopJumpExits(stmt, ctx, jumpSites);
      // The bottom reset, then the cursor step — the back-edge order. The
      // header's one-shot flag clears with the state word: the next
      // back-edge runs only the condition.
      this.awStoreState(0);
      {
        const clear = this.awConst(0);
        this.emit({ k: "storeLocal", dst: firstHeader.index, src: clear.index, wasm: "i32" });
      }
      this.emitForStepField(loop);
    });
    this.unregisterLabelFlags(stmt);
    // The always-true back edge, for the same reason walkWhile's is: the
    // range/sequence condition's real test lives in the fresh header, whose
    // false arm breaks, and every pass re-enters through the top.
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      this.emit({ k: "const", dst: condT.index, wasm: "i32", value: 1 });
    });
    this.emit({ k: "while", condInstrs, cond: condT.index, body: bodyInstrs });
  }

  emitForCondition(stmt: ForStmt, loop: { cursor: string; aux0: string; aux1: string }, isRange: boolean, condT: IrLocal): void {
    if (isRange) {
      const range = stmt.iterable as { kind: "range"; inclusive: boolean };
      const varType = this.asyncSpills.get(stmt.name)!.type;
      const cursor = this.newTemp(varType, "cur");
      this.emit({
        k: "loadField",
        dst: cursor.index,
        local: this.asyncFrame!.index,
        offset: this.awOffset(loop.cursor),
        wasm: wasmOf(varType) as WasmVal,
        heap: false,
      });
      const end = this.newTemp(varType, "end");
      this.emit({
        k: "loadField",
        dst: end.index,
        local: this.asyncFrame!.index,
        offset: this.awOffset(loop.aux0),
        wasm: wasmOf(varType) as WasmVal,
        heap: false,
      });
      this.emit({
        k: "binop",
        dst: condT.index,
        op: range.inclusive ? "le" : "lt",
        wasm: cursor.wasm === "none" ? "i32" : cursor.wasm,
        lhs: cursor.index,
        rhs: end.index,
      });
      return;
    }
    const cursor = this.newTemp(I32_TYPE, "cur");
    this.emit({
      k: "loadField",
      dst: cursor.index,
      local: this.asyncFrame!.index,
      offset: this.awOffset(loop.cursor),
      wasm: "i32",
      heap: false,
    });
    const len = this.newTemp(I32_TYPE, "len");
    this.emit({
      k: "loadField",
      dst: len.index,
      local: this.asyncFrame!.index,
      offset: this.awOffset(loop.aux1),
      wasm: "i32",
      heap: false,
    });
    this.emit({ k: "binop", dst: condT.index, op: "lt", wasm: "i32", lhs: cursor.index, rhs: len.index });
  }

  /** `let v = seq[cursor]` (or the byte read), written into the loop variable's slot. */
  emitElementRead(loop: { cursor: string; aux0: string }, seqType: RhoType, elemType: RhoType, dst: IrLocal): void {
    // Every element read borrows its own owning copy of the frame field (the
    // heap load dups, the read drops that copy); the frame keeps the
    // sequence's reference. The unboxed box get takes a borrowed receiver,
    // so its copy is released after the call.
    const recv = this.newTemp(seqType, "seqRecv");
    this.emit({
      k: "loadField",
      dst: recv.index,
      local: this.asyncFrame!.index,
      offset: this.awOffset(loop.aux0),
      wasm: "i32",
      heap: true,
    });
    const cursorT = this.newTemp(I32_TYPE, "cur");
    this.emit({
      k: "loadField",
      dst: cursorT.index,
      local: this.asyncFrame!.index,
      offset: this.awOffset(loop.cursor),
      wasm: "i32",
      heap: false,
    });
    if (seqType.kind === "bytes") {
      const elem = this.newTemp(elemType, "elem");
      this.emit({ k: "call", dst: elem.index, func: "rho_bytes_get", args: [recv.index, cursorT.index] });
      this.emit({ k: "declareLocal", local: dst.index, init: elem.index });
      return;
    }
    const suffix = arrayElemSuffix(elemType);
    const heapFlag = this.newTemp(BOOL_TYPE, "heapFlag");
    // The g-family get's trailing word is the guarded element's variant mask
    // (the same law builtins-collections' array_get spells): the heap flag's
    // 0 for a guarded element skipped the body's dup and the loop variable's
    // release took a reference nobody had added.
    this.emit({ k: "const", dst: heapFlag.index, wasm: "i32", value: guardedGroupElemMask(elemType) ?? (isHeap(elemType) ? 1 : 0) });
    // An unboxed element boxes per iteration (the `s` get): the loop
    // variable owns a fresh struct each round. The frame's receiver word
    // rides borrowed (the body never drops it — the frame's own reference
    // survives the loop and releases with the frame).
    const ubAsync = unboxedArrayElem(elemType);
    if (ubAsync !== undefined) {
      const tagA = this.emitConstI32(ubAsync.structTypeId, "elemTag");
      if (dst.wasm === "none") {
        this.emit({
          k: "call",
          func: unboxedHelperName("get", ubAsync.layout, false),
          args: [recv.index, cursorT.index, tagA.index],
          borrowRecv: true,
        });
        this.emit({ k: "declareLocal", local: dst.index });
        this.emit({ k: "drop", local: recv.index });
      } else {
        const elem = this.newTemp(elemType, "elem");
        this.emit({
          k: "call",
          dst: elem.index,
          func: unboxedHelperName("get", ubAsync.layout, false),
          args: [recv.index, cursorT.index, tagA.index],
          borrowRecv: true,
        });
        this.emit({ k: "declareLocal", local: dst.index, init: elem.index });
        this.emit({ k: "drop", local: recv.index });
      }
      return;
    }
    if (dst.wasm === "none") {
      this.emit({
        k: "call",
        func: `rho_array_get${suffix}`,
        args: [recv.index, cursorT.index, heapFlag.index],
      });
      this.emit({ k: "declareLocal", local: dst.index });
    } else {
      const elem = this.newTemp(elemType, "elem");
      this.emit({
        k: "call",
        dst: elem.index,
        func: `rho_array_get${suffix}`,
        args: [recv.index, cursorT.index, heapFlag.index],
      });
      this.emit({ k: "declareLocal", local: dst.index, init: elem.index });
    }
  }

  emitForStepField(loop: { cursor: string }): void {
    const one = this.awConst(1);
    const cur = this.newTemp(I32_TYPE, "cur");
    this.emit({
      k: "loadField",
      dst: cur.index,
      local: this.asyncFrame!.index,
      offset: this.awOffset(loop.cursor),
      wasm: "i32",
      heap: false,
    });
    const next = this.newTemp(I32_TYPE, "next");
    this.emit({ k: "binop", dst: next.index, op: "add", wasm: "i32", lhs: cur.index, rhs: one.index });
    this.emit({ k: "storeField", local: this.asyncFrame!.index, offset: this.awOffset(loop.cursor), wasm: "i32", src: next.index });
  }
};
}

const DONE_OF = (plan: AsyncFramePlan): number => plan.awaits.length + 1;
