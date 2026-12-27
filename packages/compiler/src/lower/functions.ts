// The lowering pass, functions and closures/function values.

import {
  BlockExpr,
  ClosureExpr,
  Expr,
  FnDecl,
  Stmt,
} from "../ast.js";
import {
  DynReboxInfo,
  DynUpcastInfo,
  DynVtableEntry,
  FnValueInfo,
  MethodValueInfo,
  VariantCtorValueInfo,
  resultMainShape,
} from "../checker.js";
import type { Span } from "../span.js";
import { statedRequires } from "../capabilities.js";
import { IrFunc, IrInstr, IrLocal } from "../ir.js";
import { BOOL_TYPE, STRING_TYPE, unboxedArrayElem } from "./shared.js";
import {
  fnInvokeLayout,
  invokeSetValue,
  invokeSlotWidth,
  type RhoAbiValueType,
} from "../abi.js";
import {
  ClosureDef,
  DynType,
  FnSignature,
  FnType,
  RhoType,
  WasmVal,
  flattenWasmParams,
  flattenWasmResults,
  isGroupType,
  isHeap,
  typeName,
  wasmOf,
} from "../types.js";
import {
  CLOSURE_SLOT_OFFSET,
  CaptureSlot,
  CellSlot,
  DeferFrame,
  DeferReg,
  F32_TYPE,
  F64_TYPE,
  I32_TYPE,
  I64_TYPE,
  PendingClosure,
  arrayElemSuffix,
  cellDefOf,
  isUnitType,
  unboxedHelperName,
} from "./shared.js";
import type { LowererCtor } from "./core.js";

export function WithFunctions<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {

  // ------------------------------------------------------------------
  // Functions
  // ------------------------------------------------------------------

  lowerFunction(decl: FnDecl, sig: FnSignature): IrFunc {
    this.locals = [];
    this.emitList = [];
    this.scopes = [new Map()];
    this.tempCount = 0;
    this.loopStack = [];
    this.currentSig = sig;
    this.currentFnName = sig.name;
    this.currentEnvLocal = undefined;
    this.devirtFacts.clear();
    this.labelFlags.clear();
    this.closureProvenance.clear();
    // The instrumented build's shadow frame is per function: minted lazily
    // at this function's first step site, never carried across functions.
    this.curStepFrame = undefined;

    // A `main` returning `Result[T, E]` lowers to the SCALAR entry point the
    // runtime expects: the wasm signature is `T`'s, and every return path goes
    // through the Result-main epilogue (see `emitResultMainReturn`).
    const mainResult = sig.name === "main" ? resultMainShape(sig.returnType) : undefined;
    this.resultMain =
      mainResult !== undefined
        ? { okType: mainResult[0], errType: mainResult[1], fnType: sig.returnType }
        : undefined;

    const params: IrLocal[] = [];
    const boundaryUnboxes: { name: string; local: IrLocal; elem: RhoType }[] = [];
    for (const param of sig.params) {
      const local = this.makeLocal(param.type, param.name, true, false);
      // A mut method's receiver is the borrowed parameter: the RC pass keeps
      // the slot alive at exit (no frame-end drop), the verifier treats the
      // borrowed state as balanced, and tail-recursion bails (the transform
      // would overwrite the caller's slot). A VALUE-STRUCT receiver rides
      // the group ABI instead — the members are the method's own copies and
      // the final values ride the extra results back out — so it is an
      // ordinary parameter with no borrowed marking at all.
      if (
        (sig.mutSelf === true || sig.boundarySelf === true) &&
        param === sig.params[0] &&
        param.name === "self" &&
        !isGroupType(param.type)
      ) {
        local.borrowedRecv = true;
      }
      params.push(local);
      // A boundary crossing whose shape is an unboxed-element array: the
      // incoming value rides the ABI row's `array-ref` form (word-pointer
      // slots, one heap struct per slot), while the module's own storage of
      // that same `Array[S]` is the unboxed buffer the lever minted. The
      // binding decomposes below, after every wasm parameter has claimed its
      // index; the raw parameter stays a plain local (owned — the module
      // releases the crossing's object itself) and the NAME binds to the
      // module-side twin.
      const elem = param.type.kind === "array" ? param.type.elem : undefined;
      if (sig.isExport === true && elem !== undefined && unboxedArrayElem(elem) !== undefined) {
        boundaryUnboxes.push({ name: param.name, local, elem });
        continue;
      }
      this.declareInScope(param.name, local);
    }

    // The boundary twin's param mirror (the lower/returns.ts boxing's
    // inverse): one decomposition per unboxed-element array parameter, and
    // the body sees the module's own storage exactly as its internal sites
    // spell it.
    for (const b of boundaryUnboxes) {
      const unboxed = this.unboxBoundaryArrayParam(b.local, b.elem, b.name);
      this.declareInScope(b.name, unboxed);
    }

    this.lowerFnBody(decl.body);

    // Guarantee Wasm stack validity at function end for non-unit return types
    // when all paths return via nested `if`/`match` branches.
    const irRet = this.resultMain !== undefined ? this.resultMain.okType : sig.returnType;
    const wasmRet = wasmOf(irRet);
    const last = this.emitList[this.emitList.length - 1];
    if (wasmRet !== "none" && last?.k !== "return" && last?.k !== "unreachable") {
      this.emit({ k: "unreachable" });
    }
    // A value-struct `mut self` method's writeback channel rides EVERY
    // return path — including the implicit fall-off-the-end of a unit body:
    // close it with an explicit `return` so the emitter's extra-result push
    // always runs (a bare fallthrough would leave the flattened signature's
    // two extra members unpushed and the module invalid).
    if (sig.mutSelf === true && isGroupType(sig.params[0]!.type)) {
      const tail = this.emitList[this.emitList.length - 1];
      if (tail?.k !== "return" && tail?.k !== "unreachable") {
        this.emit({ k: "return" });
      }
    }

    // The unwind build's pad content: the guarded replays, in
    // reverse registration order — the pad's defers run before any frame's
    // drops (the captured operands are still owned there), each behind its
    // pad-flag guard so only the not-yet-run registrations execute. The
    // replay lowers into a scratch list (intoList), exactly the way a
    // natural exit's replay lowers, over the same captured substitutions.
    let padDefers: IrInstr[] | undefined;
    if (this.unwindMode && this.padRegs.length > 0) {
      padDefers = [];
      const regs = [...this.padRegs].reverse();
      for (const { flag, reg } of regs) {
        const branch: IrInstr[] = [{ k: "const", dst: flag, wasm: "i32", value: 0 }];
        this.intoList(branch, () => this.emitDeferAction(reg));
        padDefers.push({ k: "if", cond: flag, then: branch, else: [] });
      }
      this.padRegs = [];
    }
    const fn: IrFunc = {
      name: sig.name,
      params,
      locals: this.locals,
      retType: irRet,
      wasmRet,
      body: this.emitList,
      declSpan: decl.nameSpan,
      ...(sig.doc !== undefined ? { doc: sig.doc } : {}),
      ...(padDefers !== undefined ? { padDefers } : {}),
    };
    // A value-struct `mut self` method's writeback channel: the self
    // parameter's final member values ride every return path as the extra
    // results (the emitter pushes them after the declared result; the
    // signature spells them after it; each call site's `dst2` collects).
    // The tail-recursion fold and the inliner refuse functions and sites
    // that carry the channel.
    if (sig.mutSelf === true && isGroupType(sig.params[0]!.type)) {
      fn.extraResult = params[0]!.index;
    }
    // The declaration's stated `#[requires(...)]` contract rides the IR so
    // the emitter records it in the `rho_abi` section's feature list over
    // the kept functions (a stated tier must hold at instantiate even when
    // the body's bytes stay baseline).
    const stated = statedRequires(decl.attributes);
    if (stated.length > 0) fn.requires = stated;
    // The variadic mark rides the IR: the `rho_abi` section marks the
    // variadic exports (ABI v10), so the declarations and the glue spell the
    // JS rest parameter. A variadic export never refines — the boundary
    // always carries the owning array form.
    if (sig.variadic !== undefined) fn.variadicRest = true;
    this.resultMain = undefined;
    // A root-module export (the default mode's `pub fn`s, or the
    // `#[export]`-annotated ones in explicit mode): the emitter exports it
    // and roots the dead-code walk at it. The checker validated the shape.
    if (sig.isExport === true) {
      fn.exported = true;
      // The handle face's receiver: parameter 0 crosses as the boundary's
      // HANDLE kind — the live pointer the host class holds, forwarded and
      // tag-spelled, never built or copied (the export surface reads the
      // mark when it spells the section row).
      if (sig.boundarySelf === true) fn.handleSelf = true;
      // The worker mark rides the IR so the `rho_abi` section records it in
      // the worker-exports record (abi 1.6) and the glue spells the
      // Promise row.
      if (sig.workerExport === true) fn.workerExport = true;
      // A `#[export("jsName")]` rename rides the IR: the export section and
      // the `rho_abi` section record the JS-facing name, while the rho-side
      // function name (the IR key, every call site) never changes.
      if (sig.exportName !== undefined) fn.exportName = sig.exportName;
      // The export's folded trailing defaults ride the IR so the emitter
      // records them in the rho_abi section (the generated glue fills an
      // omitted JS argument with the spelled constant).
      const defaults = sig.params.map((p) => p.defaultValue);
      if (defaults.some((d) => d !== undefined)) fn.paramDefaults = defaults;
    }
    // A `[lib.instantiate]` door (the library build's cross-module surface)
    // rides the IR: the door-keyed function roots the dead-code walk and
    // owns a `$name` door in the section's link record, never a host export.
    if (sig.doorKey !== undefined) fn.doorKey = sig.doorKey;
    // The Show printer the Result-main Err epilogue renders through keeps its
    // calls: the epilogue sits on main's trap path, where the printer's
    // splice cannot be proven balanced (see IrFunc.noInline).
    if (sig.name === this.check.mainErrShow) fn.noInline = true;
    return fn;
  }

  /**
   * The boundary twin's param mirror — the lower/returns.ts boxing's
   * inverse. `src` is an exported fn's raw wasm parameter whose IR type is
   * an `Array[T]` the lever stores unboxed: the value that arrived rides
   * the ABI row's `array-ref` form (word-pointer slots, one heap `T` per
   * slot — the shape the generated glue builds), while every internal site
   * of the body reads the s-family's strided buffer. One decomposition per
   * parameter, before the body: `len` off the boxed header, the module's
   * own buffer allocated at the minted tag, then a `rho_array_get` (the
   * plain word-slot read — the incoming form's own law) per element handed
   * to the s-family `push`, which decomposes the boxed struct into the
   * next strided slot (the handle words dup — the element holds copies),
   * maintains len, and drops the decomposed twin. The boxed source stays
   * an owned local the RC pass
   * releases at its last read: the crossing's array and its element structs
   * were built host-side, and "the module owns the object from the call on
   * and releases it itself" applies to the twin exactly as to any other
   * parameter shape. Returns the module-side local the caller binds the
   * parameter's name to.
   */
  unboxBoundaryArrayParam(src: IrLocal, elem: RhoType, label: string): IrLocal {
    const ub = unboxedArrayElem(elem)!;
    const arrType: RhoType = { kind: "array", elem };
    const lenArg = this.newTemp(arrType, `${label}Src`);
    this.emit({ k: "loadLocal", dst: lenArg.index, src: src.index, wasm: "i32" });
    const len = this.newTemp(I32_TYPE, `${label}Len`);
    this.emit({ k: "call", dst: len.index, func: "rho_array_len", args: [lenArg.index] });
    // The module-side buffer, sized for exactly len appends (len itself
    // stays 0 until the pushes below maintain it — the new_cap object law).
    const tag = this.emitConstI32(ub.tag, `${label}Tag`);
    const dst = this.newTemp(arrType, `${label}Unboxed`);
    this.emit({
      k: "call",
      dst: dst.index,
      func: `rho_array_new_cap${arrayElemSuffix(elem)}`,
      args: [tag.index, len.index],
    });
    const counter = this.newTemp(I32_TYPE, `${label}I`);
    const zero = this.emitConstI32(0, `${label}Zero`);
    this.emit({ k: "storeLocal", dst: counter.index, src: zero.index, wasm: "i32" });
    const condTemp = this.newTemp(BOOL_TYPE, `${label}Cond`);
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const left = this.newTemp(I32_TYPE, `${label}Left`);
      this.emit({ k: "loadLocal", dst: left.index, src: counter.index, wasm: "i32" });
      this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: left.index, rhs: len.index });
    });
    const bodyInstrs: IrInstr[] = [];
    this.intoList(bodyInstrs, () => {
      // item = src[i]: the incoming array is the boxed form — word-pointer
      // slots — so the plain word-slot get reads it (owned result: the +1
      // the slot's own dup law gives), the receiver borrowed (the loop
      // reads it every iteration; the RC pass releases `src` at its last
      // read, after the loop).
      const idx = this.newTemp(I32_TYPE, `${label}Idx`);
      this.emit({ k: "loadLocal", dst: idx.index, src: counter.index, wasm: "i32" });
      const heapFlag = this.emitConstI32(1, `${label}Heap`);
      const item = this.newTemp(elem, `${label}Item`);
      this.emit({
        k: "call",
        dst: item.index,
        func: "rho_array_get",
        args: [src.index, idx.index, heapFlag.index],
        borrowRecv: true,
      });
      // dst.push(item): the s-family push decomposes the boxed struct into
      // the strided slot (the handle words dup — the element holds copies),
      // maintains len, and consumes the receiver reference exactly like the
      // word-slot push the boxed twin's loop uses.
      const pushRecv = this.newTemp(arrType, `${label}PushRecv`);
      this.emit({ k: "loadLocal", dst: pushRecv.index, src: dst.index, wasm: "i32" });
      const pushItem = this.newTemp(elem, `${label}PushItem`);
      this.emit({ k: "loadLocal", dst: pushItem.index, src: item.index, wasm: "i32" });
      this.emit({
        k: "call",
        func: unboxedHelperName("push", ub.layout, false),
        args: [pushRecv.index, pushItem.index],
      });
      const step = this.newTemp(I32_TYPE, `${label}Step`);
      const one = this.emitConstI32(1, `${label}One`);
      this.emit({ k: "binop", dst: step.index, op: "add", wasm: "i32", lhs: counter.index, rhs: one.index });
      this.emit({ k: "storeLocal", dst: counter.index, src: step.index, wasm: "i32" });
    });
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
    return dst;
  }

  // ------------------------------------------------------------------
  // Closures and function values
  //
  // Representation (see also ClosureDef in types.ts and the drop dispatch in
  // wasm/emit.ts):
  //
  //   closure object: +0/+4 strong/weak RC, +8 type tag (capture-layout id),
  //   +12 funcref-table slot of the hoisted body, captures packed from +16
  //   like struct fields (i64/f64 8-aligned).
  //
  // - Each closure EXPRESSION site claims one table slot and one hoisted
  //   module-level function `closure$N(env, params...) -> ret`; the body reads
  //   captures from `$env` at their layout offsets.
  // - A bare reference to a top-level function (`let f = twice;`) produces the
  //   same closure-object shape with zero captures and a shared per-(function,
  //   signature) thunk `fnref$...(env, params) { return twice(params) }`,
  //   since top-level functions take no env parameter themselves.
  // - Calling a function-typed value loads the table slot from +12 and
  //   dispatches with `call_indirect` (type = [env, params...] -> ret) under
  //   the BORROWED-ENV convention: every hoisted body's `$env` parameter is
  //   borrowed (`borrowedRecv`, never released by the callee) and the call
  //   passes the callee object as a read (`borrowRecv`), so the site performs
  //   zero RC operations — the object's lifetime is governed purely by the fn
  //   value's own references, like every other heap value. Trait-object
  //   dispatch keeps the consumed-box law (the dyn thunk's payload forwarding
  //   is tied to the box's release).
  //
  // Capture sourcing at a site, mirroring the checker's discipline:
  // - From a plain local, struct/enum captures MOVE (storeLocal consumes the
  //   variable; the checker has invalidated it), everything else is copied or
  //   RC-dup'd (loadLocal).
  // - From an enclosing closure's capture slot, captures always take a fresh
  //   reference (loadField with heap:true; the RC pass turns that into a
  //   dupReg) so the outer env keeps its own reference.
  // ------------------------------------------------------------------

  /** Claim the funcref-table slot (and pending hoist) for a closure site. */
  claimClosureSlot(
    expr: ClosureExpr,
    fnType: FnType,
    layout: ClosureDef,
    captures: { name: string; type: RhoType }[],
  ): { slot: number; name: string } {
    const name = `closure$${this.closureCounter++}`;
    const slot = this.table.length;
    this.table.push(name);
    this.pendingClosures.push({ name, expr, fnType, layout, captures });
    return { slot, name };
  }

  /** Funcref slot of the shared thunk wrapping a top-level function. */
  fnRefSlot(info: FnValueInfo): { slot: number; name: string } {
    const existing = this.fnRefSlots.get(info.fnName);
    if (existing !== undefined) return existing;
    const slot = this.table.length;
    const thunkName = `fnref$${info.fnName}$${slot}`;
    this.table.push(thunkName);
    this.hoistedFuncs.push(this.buildFnRefThunk(thunkName, info));
    const entry = { slot, name: thunkName };
    this.fnRefSlots.set(info.fnName, entry);
    return entry;
  }

  /**
   * Funcref slot of the CONSUMED-ENV twin of a top-level function's thunk —
   * the convention the RUNTIME's callbacks assume (the composite-key probes
   * dup the eq closure and every key copy per call and rely on the callee's
   * frame-end releases). These objects are handed straight to the runtime
   * map helpers and can never reach a rho-side call site, so their consumed
   * law never meets the borrowed-env convention the rho-side dispatches use.
   */
  fnRefSlotConsumed(info: FnValueInfo): { slot: number; name: string } {
    const existing = this.fnRefSlotsConsumed.get(info.fnName);
    if (existing !== undefined) return existing;
    const slot = this.table.length;
    const thunkName = `cfnref$${info.fnName}$${slot}`;
    this.table.push(thunkName);
    this.hoistedFuncs.push(this.buildConsumedFnRefThunk(thunkName, info));
    const entry = { slot, name: thunkName };
    this.fnRefSlotsConsumed.set(info.fnName, entry);
    return entry;
  }

  /**
   * Funcref slot of the shared hoisted body behind every method value of one
   * impl method: `(env, p1..pn) { return Type__op(load env+16, p1..pn); }`.
   */
  methodValueSlot(info: MethodValueInfo): { slot: number; name: string } {
    const existing = this.methodValueSlots.get(info.fnName);
    if (existing !== undefined) return existing;
    const slot = this.table.length;
    const thunkName = `mval$${info.fnName}$${slot}`;
    this.table.push(thunkName);
    this.hoistedFuncs.push(this.buildMethodValueThunk(thunkName, info));
    const entry = { slot, name: thunkName };
    this.methodValueSlots.set(info.fnName, entry);
    return entry;
  }

  /**
   * Funcref slot of the shared hoisted body behind every fn value of one
   * variant constructor: `ctor$...(env, p) { return Enum.V(p); }` — the
   * body allocates the variant around the payload argument and returns it.
   */
  variantCtorSlot(info: VariantCtorValueInfo): { slot: number; name: string } {
    const key = `${info.def.typeId}#${info.variantIndex}#${typeName(info.payloadTypes[0]!)}`;
    const existing = this.variantCtorSlots.get(key);
    if (existing !== undefined) return existing;
    const slot = this.table.length;
    const thunkName = `ctor$${info.def.name}$$${info.def.variants[info.variantIndex]!.name}$${slot}`;
    this.table.push(thunkName);
    this.hoistedFuncs.push(this.buildVariantCtorThunk(thunkName, info));
    const entry = { slot, name: thunkName };
    this.variantCtorSlots.set(key, entry);
    return entry;
  }

  /**
   * `ctor$...(env, p) { allocEnum; return it; }`: the hoisted body behind a
   * variant constructor used as a fn value. The payload parameter is owned by
   * the thunk (a plain function parameter's ownership) and `allocEnum`
   * consumes it; the built enum is returned. Like the other thunks, this can
   * be built while another function is being lowered, so the per-function
   * lowering state is saved and restored around the build.
   */  buildVariantCtorThunk(name: string, info: VariantCtorValueInfo): IrFunc {
    const saved = {
      locals: this.locals,
      emitList: this.emitList,
      scopes: this.scopes,
      tempCount: this.tempCount,
      loopStack: this.loopStack,
      sig: this.currentSig,
      env: this.currentEnvLocal,
    };
    const retType: RhoType = { kind: "enum", def: info.def };
    this.locals = [];
    this.emitList = [];
    this.scopes = [new Map()];
    this.tempCount = 0;
    this.loopStack = [];
    this.currentSig = {
      name,
      nameSpan: { start: 0, end: 0 },
      params: [],
      returnType: retType,
      declSpan: { start: 0, end: 0 },
    };
    this.currentEnvLocal = undefined;

    const envLocal = this.makeLocal(info.fnType, "$env", true, false);
    // Borrowed-env convention: the thunk never reads or releases the env.
    envLocal.borrowedRecv = true;
    const payload = this.makeLocal(info.payloadTypes[0]!, "$arg", true, false);
    const params: IrLocal[] = [envLocal, payload];
    const ret = this.newTemp(retType, "ctorVal");
    this.emitAllocEnum(
      { def: info.def, variantIndex: info.variantIndex, payloadTypes: info.payloadTypes },
      ret,
      [payload],
    );
    this.emit({ k: "return", src: ret.index });
    const thunk: IrFunc = {
      name,
      params,
      locals: this.locals,
      retType,
      wasmRet: wasmOf(retType),
      body: this.emitList,
    };
    this.locals = saved.locals;
    this.emitList = saved.emitList;
    this.scopes = saved.scopes;
    this.tempCount = saved.tempCount;
    this.loopStack = saved.loopStack;
    this.currentSig = saved.sig;
    this.currentEnvLocal = saved.env;
    return thunk;
  }

  /**
   * `fnref$...(env, p1..pn) { return target(p1..pn); }`: adapts a top-level
   * function (no env parameter) to the closure calling convention, under the
   * BORROWED-ENV law (the env parameter is never released; the rho-side
   * dispatches pass the callee object as a read). Thunks can be built while
   * another function is being lowered (a fn value inside an expression), so
   * the per-function lowering state is saved and restored around the build.
   */
  buildFnRefThunk(name: string, info: FnValueInfo): IrFunc {
    const saved = {
      locals: this.locals,
      emitList: this.emitList,
      scopes: this.scopes,
      tempCount: this.tempCount,
      loopStack: this.loopStack,
      sig: this.currentSig,
      env: this.currentEnvLocal,
    };
    const sig = this.check.functions.get(info.fnName);
    const retType = sig?.returnType ?? this.check.ctx.unit;
    this.locals = [];
    this.emitList = [];
    this.scopes = [new Map()];
    this.tempCount = 0;
    this.loopStack = [];
    this.currentSig = {
      name,
      nameSpan: { start: 0, end: 0 },
      params: [],
      returnType: retType,
      declSpan: { start: 0, end: 0 },
    };
    this.currentEnvLocal = undefined;

    const envLocal = this.makeLocal(info.fnType, "$env", true, false);
    // Borrowed-env convention: the thunk never reads or releases the env.
    envLocal.borrowedRecv = true;
    const params: IrLocal[] = [envLocal];
    for (const p of sig?.params ?? []) {
      const local = this.makeLocal(p.type, p.name, true, false);
      params.push(local);
      this.declareInScope(p.name, local);
    }
    const args = params.slice(1).map((l) => l.index);
    if (wasmOf(retType) !== "none") {
      const retTemp = this.newTemp(retType, "thunkRet");
      this.emit({ k: "call", dst: retTemp.index, func: info.fnName, args });
      this.emit({ k: "return", src: retTemp.index });
    } else {
      this.emit({ k: "call", func: info.fnName, args });
      this.emit({ k: "return" });
    }
    const thunk: IrFunc = {
      name,
      params,
      locals: this.locals,
      retType,
      wasmRet: wasmOf(retType),
      body: this.emitList,
    };
    this.locals = saved.locals;
    this.emitList = saved.emitList;
    this.scopes = saved.scopes;
    this.tempCount = saved.tempCount;
    this.loopStack = saved.loopStack;
    this.currentSig = saved.sig;
    this.currentEnvLocal = saved.env;
    return thunk;
  }

  /**
   * `cfnref$...(env, p1..pn) { return target(p1..pn); }`: the CONSUMED-ENV
   * twin of `buildFnRefThunk` — the calling convention the RUNTIME's
   * callbacks assume. The runtime's composite-key probes dup the eq closure
   * and every key copy per call and rely on the callee's frame-end releases,
   * so this thunk's env parameter is an owned reference the RC pass drops at
   * frame end, exactly the pre-borrowed-env shape. The objects naming these
   * thunks are handed straight to the runtime map helpers and can never
   * reach a rho-side call site, so the two conventions never mix.
   */
  buildConsumedFnRefThunk(name: string, info: FnValueInfo): IrFunc {
    const saved = {
      locals: this.locals,
      emitList: this.emitList,
      scopes: this.scopes,
      tempCount: this.tempCount,
      loopStack: this.loopStack,
      sig: this.currentSig,
      env: this.currentEnvLocal,
    };
    const sig = this.check.functions.get(info.fnName);
    const retType = sig?.returnType ?? this.check.ctx.unit;
    this.locals = [];
    this.emitList = [];
    this.scopes = [new Map()];
    this.tempCount = 0;
    this.loopStack = [];
    this.currentSig = {
      name,
      nameSpan: { start: 0, end: 0 },
      params: [],
      returnType: retType,
      declSpan: { start: 0, end: 0 },
    };
    this.currentEnvLocal = undefined;

    const envLocal = this.makeLocal(info.fnType, "$env", true, false);
    const params: IrLocal[] = [envLocal];
    for (const p of sig?.params ?? []) {
      const local = this.makeLocal(p.type, p.name, true, false);
      params.push(local);
      this.declareInScope(p.name, local);
    }
    const args = params.slice(1).map((l) => l.index);
    if (wasmOf(retType) !== "none") {
      const retTemp = this.newTemp(retType, "thunkRet");
      this.emit({ k: "call", dst: retTemp.index, func: info.fnName, args });
      this.emit({ k: "return", src: retTemp.index });
    } else {
      this.emit({ k: "call", func: info.fnName, args });
      this.emit({ k: "return" });
    }
    const thunk: IrFunc = {
      name,
      params,
      locals: this.locals,
      retType,
      wasmRet: wasmOf(retType),
      body: this.emitList,
    };
    this.locals = saved.locals;
    this.emitList = saved.emitList;
    this.scopes = saved.scopes;
    this.tempCount = saved.tempCount;
    this.loopStack = saved.loopStack;
    this.currentSig = saved.sig;
    this.currentEnvLocal = saved.env;
    return thunk;
  }

  /** Allocate the zero-capture closure object wrapping a top-level function. */
  emitFnRefAlloc(info: FnValueInfo, dst: IrLocal | undefined, site?: number): void {
    const target = dst ?? this.newTemp(info.fnType, "fnref");
    const { slot, name } = this.fnRefSlot(info);
    const layout = this.check.ctx.closureLayout([]);
    this.emit({
      k: "allocClosure",
      dst: target.index,
      typeId: layout.typeId,
      size: layout.size,
      fnSlot: slot,
      captures: [],
      ...(site !== undefined ? { site } : {}),
    });
    this.closureProvenance.set(target.index, name);
  }

  /**
   * The consumed-env twin of `emitFnRefAlloc`: the eq closure one composite
   * table operation hands to the runtime (see `fnRefSlotConsumed`).
   */
  emitFnRefAllocConsumed(info: FnValueInfo, dst: IrLocal | undefined): void {
    const target = dst ?? this.newTemp(info.fnType, "fnref");
    const { slot, name } = this.fnRefSlotConsumed(info);
    const layout = this.check.ctx.closureLayout([]);
    this.emit({
      k: "allocClosure",
      dst: target.index,
      typeId: layout.typeId,
      size: layout.size,
      fnSlot: slot,
      captures: [],
    });
    this.closureProvenance.set(target.index, name);
  }

  /**
   * `mval$...(env, p1..pn) { return Type__op(recv, p1..pn); }`: the hoisted
   * body behind every method value of one impl method. The receiver is the
   * method value's only capture, read from the env at its capture offset with
   * a fresh reference (a dup for heap receivers, a plain load for values), so
   * the env's own reference survives every call and the receiver lives as long
   * as the method value does. Like fn-reference thunks, these can be built
   * while another function is being lowered, so the per-function state is
   * saved and restored around the build.
   */
  buildMethodValueThunk(name: string, info: MethodValueInfo): IrFunc {
    const saved = {
      locals: this.locals,
      emitList: this.emitList,
      scopes: this.scopes,
      tempCount: this.tempCount,
      loopStack: this.loopStack,
      sig: this.currentSig,
      env: this.currentEnvLocal,
    };
    const methodSig = this.check.functions.get(info.fnName);
    const retType = methodSig?.returnType ?? info.fnType.ret;
    this.locals = [];
    this.emitList = [];
    this.scopes = [new Map()];
    this.tempCount = 0;
    this.loopStack = [];
    this.currentSig = {
      name,
      nameSpan: { start: 0, end: 0 },
      params: [],
      returnType: retType,
      declSpan: { start: 0, end: 0 },
    };
    this.currentEnvLocal = undefined;

    const envLocal = this.makeLocal(info.fnType, "$env", true, false);
    // Borrowed-env convention: the body reads the receiver out of the env
    // with a fresh reference but never releases the env itself.
    envLocal.borrowedRecv = true;
    const params: IrLocal[] = [envLocal];
    for (const p of info.fnType.params) {
      const local = this.makeLocal(p, "$arg", true, false);
      params.push(local);
    }
    const mutForm = info.mut === true;
    const layout = this.check.ctx.closureLayout(
      mutForm ? [{ kind: "struct", def: this.check.ctx.cellDef(info.recvType)! }] : [info.recvType],
    );
    const captureOffset = layout.captures[0]?.offset ?? CLOSURE_SLOT_OFFSET + 4;
    const recv = this.newTemp(info.recvType, "mvalRecv");
    if (mutForm) {
      // The two-hop borrowed read: the env slot holds the receiver's CELL
      // (the `let mut` binding's shared box — its reference belongs to the
      // closure object), and the cell holds the value. Both loads are
      // non-owning views and the dispatch rides the borrowed-receiver ABI
      // (`borrowRecv` — the method's own `mut self` marking), so a call
      // through the value performs zero RC operations and every mutation
      // lands in the shared cell the binding still names.
      const cellDef = this.check.ctx.cellDef(info.recvType)!;
      const cell = this.newTemp({ kind: "struct", def: cellDef }, "mvalCell");
      this.emit({
        k: "loadField",
        dst: cell.index,
        local: envLocal.index,
        offset: captureOffset,
        wasm: "i32",
        heap: true,
        borrowed: true,
      });
      this.emit({
        k: "loadField",
        dst: recv.index,
        local: cell.index,
        offset: cellDef.fields[0]!.offset,
        wasm: wasmOf(info.recvType) as WasmVal,
        heap: isHeap(info.recvType),
        borrowed: true,
      });
      const args = [recv.index, ...params.slice(1).map((l) => l.index)];
      if (wasmOf(retType) !== "none") {
        const retTemp = this.newTemp(retType, "mvalRet");
        this.emit({ k: "call", dst: retTemp.index, func: info.fnName, args, borrowRecv: true });
        this.emit({ k: "return", src: retTemp.index });
      } else {
        this.emit({ k: "call", func: info.fnName, args, borrowRecv: true });
        this.emit({ k: "return" });
      }
    } else {
      this.emit({
        k: "loadField",
        dst: recv.index,
        local: envLocal.index,
        offset: captureOffset,
        wasm: wasmOf(info.recvType) as WasmVal,
        heap: isHeap(info.recvType),
      });
      const args = [recv.index, ...params.slice(1).map((l) => l.index)];
      if (wasmOf(retType) !== "none") {
        const retTemp = this.newTemp(retType, "mvalRet");
        this.emit({ k: "call", dst: retTemp.index, func: info.fnName, args });
        this.emit({ k: "return", src: retTemp.index });
      } else {
        this.emit({ k: "call", func: info.fnName, args });
        this.emit({ k: "return" });
      }
    }
    const thunk: IrFunc = {
      name,
      params,
      locals: this.locals,
      retType,
      wasmRet: wasmOf(retType),
      body: this.emitList,
    };
    this.locals = saved.locals;
    this.emitList = saved.emitList;
    this.scopes = saved.scopes;
    this.tempCount = saved.tempCount;
    this.loopStack = saved.loopStack;
    this.currentSig = saved.sig;
    this.currentEnvLocal = saved.env;
    return thunk;
  }

  /**
   * Emit a trait-object allocation for an upcast site: claim (or reuse) the
   * (trait, concrete type) vtable, then allocate the box — the closure object
   * shape with the vtable base in the fn-slot position and the payload value
   * stored as a strong reference. `payload` must already hold an owned
   * reference; the allocation consumes it.
   */
  emitAllocDyn(info: DynUpcastInfo, dst: IrLocal, payload: IrLocal, site?: number): void {
    const layout = this.check.ctx.dynLayout(info.srcType);
    const vtable = this.claimDynVtable(info.dynType.traitName, info.srcType, info.entries, info.dynType);
    this.emit({
      k: "allocDyn",
      dst: dst.index,
      typeId: layout.typeId,
      size: layout.size,
      vtableSlot: vtable.slot,
      vtableCount: vtable.count,
      payloadOffset: layout.captures[0]?.offset ?? CLOSURE_SLOT_OFFSET + 4,
      payload: payload.index,
      payloadWasm: wasmOf(info.srcType) as WasmVal,
      ...(site !== undefined ? { site } : {}),
    });
  }

  /**
   * Claim the funcref-table slots of one (trait, concrete type) vtable: one
   * consecutive slot per trait method in declaration order, each naming a
   * hoisted thunk that forwards the box's payload to the concrete impl
   * method. Every box of the pair stores the same base slot; a call adds the
   * method's declaration index.
   */
  claimDynVtable(
    traitName: string,
    srcType: RhoType,
    entries: DynVtableEntry[],
    dynType: DynType,
  ): { slot: number; count: number } {
    const key = `${traitName}.${typeName(srcType)}`;
    const existing = this.dynVtables.get(key);
    if (existing !== undefined) return existing;
    const slot = this.table.length;
    // The memo records BEFORE the thunks build: a boxed-result entry's thunk
    // claims this same (trait, type) vtable for its own answer's box — a
    // reentrant claim that must read the in-progress memo, not rebuild.
    const vtable = { slot, count: entries.length };
    this.dynVtables.set(key, vtable);
    const typeMangled = typeName(srcType);
    entries.forEach((entry, i) => {
      const thunkName = `dyn$${traitName}$${typeMangled}$${entry.methodName}$${slot + i}`;
      this.table.push(thunkName);
      this.hoistedFuncs.push(this.buildDynThunk(thunkName, dynType, srcType, entry));
    });
    return vtable;
  }

  /**
   * `dyn$...(box, p1..pn) { return Type__method(load box+16, p1..pn); }`: the
   * hoisted body behind one vtable entry. The box parameter is owned; the
   * payload is read with a fresh reference (the RC pass turns the heap
   * loadField into a retain) and forwarded to the concrete method, which
   * consumes it. The RC pass then releases the box itself at frame end —
   * the method has finished by then, so forwarding the payload's ownership
   * out of the box matches the monomorphized receiver law exactly. Like the
   * other thunk builders, this can run while another function is being
   * lowered, so the per-function state is saved and restored around it.
   */
  buildDynThunk(name: string, dynType: DynType, payloadType: RhoType, entry: DynVtableEntry): IrFunc {
    const saved = {
      locals: this.locals,
      emitList: this.emitList,
      scopes: this.scopes,
      tempCount: this.tempCount,
      loopStack: this.loopStack,
      sig: this.currentSig,
      env: this.currentEnvLocal,
    };
    this.locals = [];
    this.emitList = [];
    this.scopes = [new Map()];
    this.tempCount = 0;
    this.loopStack = [];
    this.currentSig = {
      name,
      nameSpan: { start: 0, end: 0 },
      params: [],
      returnType: entry.boxesSelf === true ? this.check.ctx.internDyn(dynType.traitName) : entry.returnType,
      declSpan: { start: 0, end: 0 },
    };
    this.currentEnvLocal = undefined;

    const box = this.makeLocal(dynType, "$box", true, false);
    // A mut requirement's borrowed dispatch: the box is only read — its
    // reference belongs to the caller, which keeps the box (and the mutated
    // payload through it) after the call.
    if (entry.mutRecv === true) box.borrowedRecv = true;
    const params: IrLocal[] = [box];
    for (const pType of entry.paramTypes) {
      params.push(this.makeLocal(pType, "$arg", true, false));
    }
    const layout = this.check.ctx.dynLayout(payloadType);
    const payloadOffset = layout.captures[0]?.offset ?? CLOSURE_SLOT_OFFSET + 4;
    const recv = this.newTemp(payloadType, "dynRecv");
    if (entry.mutRecv === true) {
      // The borrowed view: one non-owning load, zero RC operations — the
      // payload's reference belongs to the box, the impl method (the
      // receiver is its own `mut self` borrowed parameter) mutates the
      // shared object in place.
      this.emit({
        k: "loadField",
        dst: recv.index,
        local: box.index,
        offset: payloadOffset,
        wasm: wasmOf(payloadType) as WasmVal,
        heap: isHeap(payloadType),
        borrowed: true,
      });
      const args = [recv.index, ...params.slice(1).map((l) => l.index)];
      if (wasmOf(entry.returnType) !== "none") {
        const retTemp = this.newTemp(entry.returnType, "dynRet");
        this.emit({ k: "call", dst: retTemp.index, func: entry.mangled, args, borrowRecv: true });
        this.emitBoxedSelfResult(entry, dynType, payloadType, retTemp);
      } else {
        this.emit({ k: "call", func: entry.mangled, args, borrowRecv: true });
        this.emit({ k: "return" });
      }
    } else {
      this.emit({
        k: "loadField",
        dst: recv.index,
        local: box.index,
        offset: payloadOffset,
        wasm: wasmOf(payloadType) as WasmVal,
        heap: isHeap(payloadType),
      });
      const args = [recv.index, ...params.slice(1).map((l) => l.index)];
      if (wasmOf(entry.returnType) !== "none") {
        const retTemp = this.newTemp(entry.returnType, "dynRet");
        this.emit({ k: "call", dst: retTemp.index, func: entry.mangled, args });
        this.emitBoxedSelfResult(entry, dynType, payloadType, retTemp);
      } else {
        this.emit({ k: "call", func: entry.mangled, args });
        this.emit({ k: "return" });
      }
    }
    const thunkRet = entry.boxesSelf === true ? this.check.ctx.internDyn(dynType.traitName) : entry.returnType;
    const thunk: IrFunc = {
      name,
      params,
      locals: this.locals,
      retType: thunkRet,
      wasmRet: wasmOf(thunkRet),
      body: this.emitList,
    };
    this.locals = saved.locals;
    this.emitList = saved.emitList;
    this.scopes = saved.scopes;
    this.tempCount = saved.tempCount;
    this.loopStack = saved.loopStack;
    this.currentSig = saved.sig;
    this.currentEnvLocal = saved.env;
    return thunk;
  }

  /**
   * The tail of a boxed-result vtable entry (`fn make(self) -> Self`): the
   * concrete answer is an owned value — the box consumes it, the fresh
   * `dyn Trait` object returns to the caller. The vtable the box stores is
   * the very one this thunk belongs to (the claim memoized before the
   * thunks built, so the nested claim here reads it), which is the point:
   * further dispatch on the answer dispatches the same way this call did.
   */
  emitBoxedSelfResult(entry: DynVtableEntry, dynType: DynType, payloadType: RhoType, answer: IrLocal): void {
    if (entry.boxesSelf !== true) {
      this.emit({ k: "return", src: answer.index });
      return;
    }
    const boxed = this.newTemp(dynType, "dynSelfBox");
    this.emitAllocDyn({ dynType, srcType: payloadType, entries: [] }, boxed, answer);
    this.emit({ k: "return", src: boxed.index });
  }

  /**
   * A dyn-to-dyn upcast (`d as dyn Super` over a supertrait chain): the
   * incoming box is read, its +12 slot compared against every (Sub, T)
   * vtable slot the source trait's impls claim — the slot IS the identity,
   * claimed once per (trait, type) pair in this module's funcref table —
   * and on a match the payload (+16, a fresh reference the RC pass retains)
   * re-boxes under the (Super, T) vtable. The chain's last fallback is
   * `unreachable`: every `dyn Sub` box was allocated from one of these
   * pairs, all known in this module, so no box can miss every arm. The
   * incoming box itself dies at frame end (its payload reference retained
   * by the load), and the fresh box owns the payload from there — the RC
   * story of a match's typed binding, at a cast.
   */
  emitDynRebox(info: DynReboxInfo, dst: IrLocal, src: IrLocal): void {
    const dynSrc = this.check.ctx.internDyn(info.srcTrait);
    const dynDst = this.check.ctx.internDyn(info.dstTrait);
    const arms = info.targets.map((target) => ({
      fromSlot: this.claimDynVtable(info.srcTrait, target.type, target.fromEntries, dynSrc).slot,
      toSlot: this.claimDynVtable(info.dstTrait, target.type, target.toEntries, dynDst).slot,
      target,
    }));
    const slotWord = this.newTemp(I32_TYPE, "dynSlot");
    this.emit({ k: "loadField", dst: slotWord.index, local: src.index, offset: 12, wasm: "i32", heap: false });
    // The destination homes before the chain (the match dispatch's own law):
    // every arm's allocDyn writes a slot declared outside the branches, so
    // the RC pass's frame-end drops inside a branch never claim it.
    this.emit({ k: "declareLocal", local: dst.index });
    const payloadOffset = this.check.ctx.dynLayout(arms[0]?.target.type ?? this.check.ctx.i32).captures[0]?.offset ?? CLOSURE_SLOT_OFFSET + 4;
    const emitArm = (i: number, dest: IrLocal): void => {
      const eqTemp = this.newTemp(BOOL_TYPE, "dynSlotEq");
      if (i >= arms.length) {
        // Unreachable in a type-correct program (the arm set is closed) —
        // the trap the wasm engine names `unreachable`.
        this.emit({ k: "unreachable" });
        return;
      }
      const arm = arms[i]!;
      const slotConst = this.emitVtableSlotConst(arm.fromSlot, "dynSlotVal");
      this.emit({
        k: "binop",
        dst: eqTemp.index,
        op: "eq",
        wasm: "i32",
        lhs: slotWord.index,
        rhs: slotConst.index,
      });
      const thenList: IrInstr[] = [];
      this.intoList(thenList, () => {
        const payload = this.newTemp(arm.target.type, "reboxPayload");
        this.emit({
          k: "loadField",
          dst: payload.index,
          local: src.index,
          offset: payloadOffset,
          wasm: wasmOf(arm.target.type) as WasmVal,
          heap: isHeap(arm.target.type),
        });
        this.emitAllocDyn(
          { dynType: dynDst, srcType: arm.target.type, entries: arm.target.toEntries },
          dest,
          payload,
        );
      });
      const elseList: IrInstr[] = [];
      this.intoList(elseList, () => emitArm(i + 1, dest));
      this.emit({ k: "if", cond: eqTemp.index, then: thenList, else: elseList });
    };
    emitArm(0, dst);
  }

  /** Lower one hoisted closure body: `(env, params...) -> ret`. */
  lowerClosureBody(pending: PendingClosure): IrFunc {
    this.locals = [];
    this.emitList = [];
    this.scopes = [new Map()];
    this.tempCount = 0;
    this.loopStack = [];
    this.curStepFrame = undefined;
    this.currentFnName = pending.name;
    this.currentSig = {
      name: pending.name,
      nameSpan: { start: 0, end: 0 },
      params: [],
      returnType: pending.fnType.ret,
      declSpan: pending.expr.span,
    };
    // A hoisted closure body is never the program's main: the Result-main
    // epilogue must not leak into it from whatever function was lowered last.
    this.resultMain = undefined;
    this.devirtFacts.clear();
    this.labelFlags.clear();
    this.closureProvenance.clear();

    // The env parameter rides the BORROWED-ENV convention: the body reads it
    // (captures load from it) but never releases it — the call sites pass the
    // callee object as a read (`borrowRecv` on the callIndirect / direct
    // call), so the object's one release stays exactly where it was, at the
    // owner's scope end. A non-capturing body therefore costs zero RC
    // operations per call.
    const envLocal = this.makeLocal(pending.fnType, "$env", true, false);
    envLocal.borrowedRecv = true;
    this.currentEnvLocal = envLocal;
    const params: IrLocal[] = [envLocal];

    pending.expr.params.forEach((param, i) => {
      const type = pending.fnType.params[i] ?? { kind: "error" as const };
      const local = this.makeLocal(type, param.name, true, false);
      params.push(local);
      this.declareInScope(param.name, local);
    });
    pending.captures.forEach((capture, i) => {
      const slot = pending.layout.captures[i]!;
      const cellDef = capture.boxed ? cellDefOf(capture.type) : undefined;
      this.declareInScope(capture.name, {
        capture: true,
        offset: slot.offset,
        type: capture.type,
        ...(capture.boxed && cellDef !== undefined
          ? { boxed: true, valueType: capture.valueType, cellDef }
          : {}),
      });
    });

    this.lowerFnBody(pending.expr.body);

    const wasmRet = wasmOf(pending.fnType.ret);
    const last = this.emitList[this.emitList.length - 1];
    if (wasmRet !== "none" && last?.k !== "return" && last?.k !== "unreachable") {
      this.emit({ k: "unreachable" });
    }

    this.currentEnvLocal = undefined;
    return {
      name: pending.name,
      params,
      locals: this.locals,
      retType: pending.fnType.ret,
      wasmRet,
      body: this.emitList,
    };
  }

  /** Read a capture slot out of the current closure's env into `dst`. */
  emitCaptureRead(dst: IrLocal, slot: CaptureSlot): void {
    const env = this.currentEnvLocal;
    if (env === undefined) return;
    const wasm = wasmOf(slot.type);
    if (wasm === "none") return;
    // heap:true makes the RC pass turn this into load + dupReg, so the read
    // yields an owned reference without touching the env's own.
    this.emit({
      k: "loadField",
      dst: dst.index,
      local: env.index,
      offset: slot.offset,
      wasm: wasm as WasmVal,
      heap: isHeap(slot.type),
    });
  }

  /** Read the boxed value out of a cell held by a local (fresh ref for heap values). */
  emitCellRead(dst: IrLocal, slot: CellSlot): void {
    const wasm = wasmOf(slot.valueType);
    if (wasm === "none") return;
    this.emit({
      k: "loadField",
      dst: dst.index,
      local: slot.local,
      offset: slot.cellDef.fields[0]!.offset,
      wasm: wasm as WasmVal,
      heap: isHeap(slot.valueType),
    });
  }

  /**
   * Read the boxed value behind a boxed capture slot into `dst`: first take a
   * fresh reference to the cell from the env, then read the value out of it.
   * The cell temp is released at frame end; the cell itself stays owned by the
   * env and every other capturing closure.
   */
  emitBoxedCaptureRead(dst: IrLocal, slot: CaptureSlot): void {
    const valueType = slot.valueType!;
    const wasm = wasmOf(valueType);
    if (wasm === "none") return;
    const cell = this.newTemp(slot.type, "capCell");
    this.emitCaptureRead(cell, slot);
    this.emit({
      k: "loadField",
      dst: dst.index,
      local: cell.index,
      offset: slot.cellDef!.fields[0]!.offset,
      wasm: wasm as WasmVal,
      heap: isHeap(valueType),
    });
  }

  /**
   * The boundary thunk's funcref slot for one fn type: the shared
   * `(env, argsPtr) -> i32` trampoline every closures-out crossing of the
   * signature dispatches through. Keyed by the invoke spelling (the
   * parameters' and result's invoke values and their recorded offsets —
   * two structurally identical signatures share one trampoline whatever
   * their spelled generic names were).
   */
  boundaryThunkSlot(fnType: FnType): { slot: number; name: string } {
    const key = this.boundaryThunkKey(fnType);
    const existing = this.boundaryThunkSlots.get(key);
    if (existing !== undefined) return existing;
    const slot = this.table.length;
    const thunkName = `bndry$${slot}`;
    this.table.push(thunkName);
    this.boundaryThunkNames.push(thunkName);
    this.hoistedFuncs.push(this.buildBoundaryThunk(thunkName, fnType));
    const entry = { slot, name: thunkName };
    this.boundaryThunkSlots.set(key, entry);
    return entry;
  }

  /** The dedup key of one fn type's invoke spelling: the invoke values' canonical text. */
  boundaryThunkKey(fnType: FnType): string {
    const parts = fnType.params.map((p) => {
      const value = invokeSetValue(p);
      return value === undefined ? `!${typeName(p)}` : JSON.stringify(value);
    });
    const ret = fnType.ret.kind === "prim" && fnType.ret.name === "unit" ? "" : JSON.stringify(invokeSetValue(fnType.ret));
    return `${parts.join(";")}=>${ret}`;
  }

  /**
   * `bndry$N(env, args) { p0 = load args+off0; ...; r = call_indirect
   * env+12(env, p0, ...); store args+retOff <- r; return 0; }`: the uniform
   * trampoline behind the fn-value kind. `rho_invoke(slot, env)` lands here
   * with `args` naming the module's invoke area; the body reads every
   * parameter at its recorded offset (raw words — the RC-untracked widths
   * the caller's invoke spelling defines), dispatches through the
   * environment object's own table slot (+12, the borrowed-env convention
   * every fn-value call uses), writes the answer at the recorded result
   * offset (a heap answer transfers its one reference to the slot for the
   * host to read and free), and answers 0 — the constant the uniform
   * signature returns so `rho_invoke` has a shape no fn signature changes.
   *
   * The parameter reads happen before the dispatch and the answer store
   * after it, so one shared area serves nested entries: an inner invoke
   * rewrites the area only while the outer body runs (its parameters are
   * already in locals), and the outer answer lands after the inner one was
   * read — single-threaded, the two can never interleave.
   */
  buildBoundaryThunk(name: string, fnType: FnType): IrFunc {
    const saved = {
      locals: this.locals,
      emitList: this.emitList,
      scopes: this.scopes,
      tempCount: this.tempCount,
      loopStack: this.loopStack,
      sig: this.currentSig,
      env: this.currentEnvLocal,
    };
    this.locals = [];
    this.emitList = [];
    this.scopes = [new Map()];
    this.tempCount = 0;
    this.loopStack = [];
    this.currentSig = {
      name,
      nameSpan: { start: 0, end: 0 },
      params: [],
      returnType: fnType.ret,
      declSpan: { start: 0, end: 0 },
    };
    this.currentEnvLocal = undefined;

    const envLocal = this.makeLocal(fnType, "$env", true, false);
    // Borrowed-env convention: the registration table holds the reference,
    // the trampoline reads through it and never releases it.
    envLocal.borrowedRecv = true;
    // The area pointer rides a STRING-typed borrowed param: the verifier's
    // storeField base must be an initialized (borrowed) heap slot, and a
    // borrowed param's frame end releases nothing — the area is the
    // boundary region's immortal block, never an owned object.
    const argsLocal = this.makeLocal(STRING_TYPE, "$args", true, false);
    argsLocal.borrowedRecv = true;

    const values: RhoAbiValueType[] = [];
    const rawTemps: number[] = [];
    for (const param of fnType.params) {
      const value = invokeSetValue(param);
      if (value === undefined) {
        // The checker refuses this shape (E0247); the lowering still builds
        // a body the walk keeps whole — read the parameter as its plain
        // wasm width so every later stage sees a consistent function.
        values.push({ kind: "scalar", name: "i32" });
      } else {
        values.push(value);
      }
    }
    const retUnit = fnType.ret.kind === "prim" && fnType.ret.name === "unit";
    const resultValue = retUnit ? undefined : (invokeSetValue(fnType.ret) ?? { kind: "scalar" as const, name: "i32" });
    const layout = fnInvokeLayout(values, resultValue);
    for (let i = 0; i < values.length; i++) {
      const value = values[i]!;
      const { width } = invokeSlotWidth(value);
      const wasm: WasmVal = width === 8 && value.kind === "scalar" && (value.name === "i64" || value.name === "u64")
        ? "i64"
        : width === 8 && value.kind === "scalar" && value.name === "f64"
          ? "f64"
          : width === 4 && value.kind === "scalar" && value.name === "f32"
            ? "f32"
            : "i32";
      // The raw temp carries the slot's OWN width: the raw read lands in a
      // matching local, and the dispatch's argument types line up with the
      // fn signature's (an i64/f64 slot load into an i32 local is the
      // validation error the engine names).
      const raw = this.newTemp(
        wasm === "i64" ? I64_TYPE : wasm === "f64" ? F64_TYPE : wasm === "f32" ? F32_TYPE : I32_TYPE,
        "invArg",
      );
      // A RAW read: every invoke slot is an untracked word — a scalar's own
      // width or the pointer a rich kind crosses by. The callee's frame owns
      // whatever the pointer names from the dispatch on (its ordinary
      // parameter law releases it; the trampoline never touches RC).
      this.emit({ k: "loadField", dst: raw.index, local: argsLocal.index, offset: layout.slots[i]!.offset, wasm, heap: false });
      rawTemps.push(raw.index);
    }
    const retRaw = retUnit ? undefined : this.newTemp(fnType.ret, "invRet");
    this.emitCallIndirect(
      envLocal,
      rawTemps,
      fnType.params,
      fnType.ret,
      retRaw,
      0,
      undefined,
      true,
    );
    if (retRaw !== undefined && layout.resultOffset !== undefined && resultValue !== undefined) {
      const { width } = invokeSlotWidth(resultValue);
      const wasm: WasmVal =
        resultValue.kind === "scalar" && (resultValue.name === "i64" || resultValue.name === "u64")
          ? "i64"
          : resultValue.kind === "scalar" && resultValue.name === "f64"
            ? "f64"
            : resultValue.kind === "scalar" && resultValue.name === "f32"
              ? "f32"
              : "i32";
      // The answer's one reference transfers to the slot (a heap answer:
      // the host reads it through the section's record and frees it with
      // `rho_abi_free`; a scalar answer is a plain word).
      this.emit({ k: "storeField", local: argsLocal.index, offset: layout.resultOffset, wasm, src: retRaw.index });
    }
    const zero = this.newTemp(I32_TYPE, "invZero");
    this.emit({ k: "const", dst: zero.index, wasm: "i32", value: 0 });
    this.emit({ k: "return", src: zero.index });

    const thunk: IrFunc = {
      name,
      params: [envLocal, argsLocal],
      locals: this.locals,
      retType: I32_TYPE,
      wasmRet: "i32",
      body: this.emitList,
    };
    this.locals = saved.locals;
    this.emitList = saved.emitList;
    this.scopes = saved.scopes;
    this.tempCount = saved.tempCount;
    this.loopStack = saved.loopStack;
    this.currentSig = saved.sig;
    this.currentEnvLocal = saved.env;
    return thunk;
  }

  /** The fn-value allocation behind a variant constructor (`E.V` as a value). */
  emitVariantCtorAlloc(info: VariantCtorValueInfo, dst: IrLocal | undefined, site?: number): void {
    const target = dst ?? this.newTemp(info.fnType, "ctorval");
    const { slot, name } = this.variantCtorSlot(info);
    const layout = this.check.ctx.closureLayout([]);
    this.emit({
      k: "allocClosure",
      dst: target.index,
      typeId: layout.typeId,
      size: layout.size,
      fnSlot: slot,
      captures: [],
      ...(site !== undefined ? { site } : {}),
    });
    this.closureProvenance.set(target.index, name);
  }

  /**
   * `call_indirect` through table 0: the env object is passed as the callee's
   * first parameter, the arguments follow, and the funcref-table slot read
   * from env+12 sits on top of the stack as the dynamic table-index operand.
   * `slotBias` positions a vtable entry: a trait object stores the first slot
   * of its (concrete type, trait) table at +12, and a call adds the method's
   * declaration index. `borrowEnv` selects the BORROWED-ENV convention of a
   * fn-value call (the callee object is passed as a read — zero RC
   * operations at the site, the hoisted body never releases `$env`);
   * trait-object dispatch passes true for a MUT requirement — the call
   * reads the box and the vtable thunk is built borrowedRecv — whether
   * the receiver was a borrowable place (evalBorrowedReceiver's dup/drop
   * pair) or a fallback temp (lower/calls.ts marks the mut dispatch
   * borrowed); a plain requirement keeps the consumed-box law and leaves
   * it false.
   */
  emitCallIndirect(
    callee: IrLocal,
    args: number[],
    paramTypes: RhoType[],
    retType: RhoType,
    dst: IrLocal | undefined,
    slotBias = 0,
    /** The call expression's source span, when the caller is a user-written call — the debug build's shadow entry stamps it. Compiler-introduced dispatch (a `show` call, a fill closure) carries none. */
    span?: Span,
    borrowEnv = false,
  ): void {
    // The table slot lives at env+12; an i32 read needs no RC involvement.
    let slot = this.newTemp(I32_TYPE, "fnslot");
    this.emit({
      k: "loadField",
      dst: slot.index,
      local: callee.index,
      offset: CLOSURE_SLOT_OFFSET,
      wasm: "i32",
      heap: false,
    });
    if (slotBias !== 0) {
      const biased = this.newTemp(I32_TYPE, "fnslot");
      const bias = this.newTemp(I32_TYPE, "fnslotBias");
      this.emit({ k: "const", dst: bias.index, wasm: "i32", value: slotBias });
      this.emit({
        k: "binop",
        dst: biased.index,
        op: "add",
        wasm: "i32",
        lhs: slot.index,
        rhs: bias.index,
      });
      slot = biased;
    }
    // The parameter ABI: value-struct parameters FLATTEN into their member
    // list (flattenWasmParams, field-declaration order) — the same order
    // the callee's own wasm signature uses, so the call_indirect type
    // matches. Group ARGS were already evaluated one temp per rho value;
    // the emitter expands each into its members' operands in this order.
    // The RESULT half is the same mirror: a value-struct result records its
    // flattened member widths on `retWasmList` (the signature the hoisted
    // body was built with), and the emitter collects the answers into the
    // destination group's consecutive locals in that order.
    const paramWasm = flattenWasmParams(paramTypes);
    const retWasm = wasmOf(retType);
    const retWasmList =
      isGroupType(retType) && retWasm !== "none" ? flattenWasmResults(retType) : undefined;
    const instr: IrInstr = {
      k: "callIndirect",
      callee: callee.index,
      slot: slot.index,
      args,
      paramWasm,
      retWasm,
      ...(borrowEnv ? { borrowRecv: true as const } : {}),
      ...(retWasmList !== undefined ? { retWasmList } : {}),
      ...(span !== undefined ? { span: { start: span.start } } : {}),
    };
    if (dst !== undefined && dst.wasm !== "none" && retWasm !== "none") {
      (instr as Extract<IrInstr, { k: "callIndirect" }>).dst = dst.index;
    }
    this.emit(instr);
  }

  /**
   * Resolve a callee name to a devirtualizable callee: a plain (non-cell,
   * non-capture) local of this frame that carries a live devirt fact. Scope
   * resolution applies, so a same-named shadow never picks up an outer fact;
   * boxed variables are read through a cell that another closure may have
   * rewritten and never carry facts in the first place.
   */
  devirtTarget(name: string): { local: IrLocal; hoisted: string } | undefined {
    const entry = this.lookupEntry(name);
    if (entry === undefined || "capture" in entry || "cell" in entry) return undefined;
    const hoisted = this.devirtFacts.get(entry.index);
    if (hoisted === undefined) return undefined;
    return { local: entry, hoisted };
  }

  /**
   * Function body: the tail expression (if any) is returned. The body is a
   * function of its own, so its defer frames start empty here (a hoisted
   * closure body carries its own); the frame `lowerStmtList` pushes for the
   * body block is the function's root frame — every `return` and every `?`
   * replays its registrations before leaving.
   */
  lowerFnBody(block: BlockExpr): void {
    this.deferFrames = [];
    this.pushScope();
    const ret = this.currentSig!.returnType;
    const lowerTail = (t: Expr, after: () => void): void => {
      if (this.resultMain !== undefined) {
        this.emitResultMainReturn(t, t.span, after);
        return;
      }
      if (isUnitType(ret)) {
        this.evalExpr(t, undefined);
        after();
      } else {
        // A boundary crossing whose answer is an unboxed-element array: the
        // tail expression boxes into the twin the ABI row spells (see
        // `evalBoundaryBoxedArray` in lower/returns.ts) — the fn IS the
        // boundary, and the implicit tail return crosses like a spelled one.
        const temp =
          this.currentSig?.isExport === true &&
          ret.kind === "array" &&
          unboxedArrayElem(ret.elem) !== undefined
            ? this.evalBoundaryBoxedArray(t, ret.elem, "fnTail")
            : this.evalToTemp(t, "fnTail", true);
        after();
        if (temp !== undefined) {
          this.emit({ k: "return", src: temp.index });
        } else {
          this.emit({ k: "return" });
        }
      }
    };
    this.lowerStmtList(block.stmts, block.tail, lowerTail);
    this.popScope();
  }

  /**
   * Statement-position block — every loop body lowers through here. The
   * innermost loop context records the block's defer frame: a
   * `break`/`continue` inside the loop replays the registrations of every
   * frame from the innermost up to and including this one.
   */
  lowerStmtBlock(block: BlockExpr): void {
    this.pushScope();
    const ctx = this.loopStack[this.loopStack.length - 1];
    const frame: DeferFrame = {
      regs: [],
      parentCount: this.deferFrames[this.deferFrames.length - 1]?.regs.length ?? 0,
    };
    this.deferFrames.push(frame);
    if (ctx !== undefined) ctx.bodyFrame = frame;
    this.lowerStmtListIn(block.stmts, block.tail, (t, after) => {
      this.evalExpr(t, undefined);
      after();
    }, frame);
    this.deferFrames.pop();
    this.popScope();
  }

  /**
   * Lower a statement list, owning the block's defer frame: the frame is
   * pushed here and popped at return, so every exit inside the list resolves
   * against it.
   */
  lowerStmtList(
    stmts: Stmt[],
    tail: Expr | undefined,
    lowerTail: (t: Expr, after: () => void) => void,
  ): void {
    const frame: DeferFrame = {
      regs: [],
      parentCount: this.deferFrames[this.deferFrames.length - 1]?.regs.length ?? 0,
    };
    this.deferFrames.push(frame);
    this.lowerStmtListIn(stmts, tail, lowerTail, frame);
    this.deferFrames.pop();
  }

  /**
   * Lower a statement list with the labeled-jump guards. The region's owner is
   * the innermost loop on the lowering stack (undefined at function level).
   * After a statement that may execute a labeled jump escaping past this
   * region, the remaining statements and the region's tail run inside an `if`
   * that checks the escape flags: a flagged jump only branches out of the
   * innermost loop, so every level between the site and the target must skip
   * its leftover iteration code on the way up.
   *
   * The block's defer frame rides in as `frame` (pushed by the caller or by
   * `lowerStmtList`). The block's natural end replays the frame's
   * registrations last-registered first, through the `after` callback every
   * tail lowerer invokes after the tail's value exists and before any
   * terminal transfer — a no-tail block runs it here.
   */
  lowerStmtListIn(
    stmts: Stmt[],
    tail: Expr | undefined,
    lowerTail: (t: Expr, after: () => void) => void,
    frame: DeferFrame,
  ): void {
    const after = (): void => this.emitDeferFrameNatural(frame);
    const ownerLoop = this.loopStack[this.loopStack.length - 1]?.node;
    let i = 0;
    for (; i < stmts.length; i++) {
      const stmt = stmts[i]!;
      if (this.debugFull) this.emitStepSite(stmt);
      if (this.covOn) this.emitCovSite(stmt);
      if (this.smOn) this.emitSmSite(stmt);
      this.lowerStmt(stmt);
      const escapes = this.escapeFlagsOf(stmt, ownerLoop);
      if (escapes.length === 0) continue;
      // The guard skips the block's leftovers when a labeled jump is in
      // flight — its exit site already replayed the defers. The block's
      // natural-end replay needs the guard too: even with no statements and
      // no tail left, a frame with registrations replays at the end, and
      // only on the fall-through path.
      const hasRest =
        i + 1 < stmts.length ||
        tail !== undefined ||
        stmts.some((s) => s.kind === "DeferStmt");
      if (hasRest) {
        this.emitEscapeGuard(escapes, () => {
          for (i++; i < stmts.length; i++) {
            // The escape-guard path lowers these statements exactly once, so
            // the coverage build stamps them HERE: a labeled jump past them
            // must not cost the statements it skips their counters, and a
            // fall-through run must count them like any other statement. The
            // step hook keeps its own shape (no sites on this path); the
            // source map stamps them the same way — the guarded copies are
            // real code a fall-through run executes.
            if (this.covOn) this.emitCovSite(stmts[i]!);
            if (this.smOn) this.emitSmSite(stmts[i]!);
            this.lowerStmt(stmts[i]!);
          }
          if (tail !== undefined) lowerTail(tail, after);
          else after();
        });
      }
      return;
    }
    if (tail !== undefined) lowerTail(tail, after);
    else after();
  }

  /**
   * A block's natural end: the frame's registrations replay last-registered
   * first. Only THIS frame replays — the block hands control back to its
   * parent, whose own natural end replays the parent's registrations there.
   */
  emitDeferFrameNatural(frame: DeferFrame): void {
    for (let r = frame.regs.length - 1; r >= 0; r--) {
      this.emitDeferAction(frame.regs[r]!);
    }
  }

  /**
   * Every exit of the function (`return`, a `?` that leaves it): the
   * registrations of every open frame replay, innermost frame first, each
   * frame last-registered first — the reverse of the registration order
   * across the whole walk. Position-true per frame: the top frame replays
   * everything registered so far; a frame below replays the cut its
   * enclosing child recorded when that child's block began.
   */
  emitDefersAll(): void {
    this.emitDefersUpTo(0);
  }

  /**
   * The exits between here and a chosen frame (`break`/`continue` target the
   * loop body's frame): frames from the top down to and including `stopIndex`
   * replay, the same order `emitDefersAll` walks.
   */
  emitDefersUpTo(stopIndex: number): void {
    for (let i = this.deferFrames.length - 1; i >= stopIndex; i--) {
      const frame = this.deferFrames[i]!;
      const count =
        i === this.deferFrames.length - 1
          ? frame.regs.length
          : this.deferFrames[i + 1]!.parentCount;
      for (let r = count - 1; r >= 0; r--) {
        this.emitDeferAction(frame.regs[r]!);
      }
    }
  }

  /**
   * Replay one deferred action at an exit: the statement lowers again with
   * its operand substitutions in force, so every operand the `defer`
   * captured reads back exactly the value it answered at the defer. Nothing
   * re-resolves and nothing re-evaluates — the action is the statement's
   * effect over the captured operands, nothing else.
   */
  emitDeferAction(reg: DeferReg): void {
    // The unwind build's pad flag disarms BEFORE the action runs: every
    // natural replay site clears it, so the trap landing pad's guarded
    // replay skips exactly the registrations whose natural exit already
    // ran. (The pad's own branch clears it too — a trap DURING the action
    // propagates out of the pad and no second replay exists anywhere.)
    if (reg.padFlag !== undefined) {
      this.emit({ k: "const", dst: reg.padFlag, wasm: "i32", value: 0 });
    }
    const saved = this.deferReplay;
    this.deferReplay = reg.subst;
    this.lowerStmt(reg.stmt);
    this.deferReplay = saved;
  }
};
}
