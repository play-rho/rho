// The lowering pass, returns, the Result-main epilogue and the print/text helpers.

import { Expr, ReturnStmt } from "../ast.js";
import { offsetToLineCol } from "../span.js";
import type { Span } from "../span.js";
import { IrEnumPayload, IrInstr, IrLocal, IrWasmType, TRAP_KIND_RESULT_ERR } from "../ir.js";
import {
  ARRAY_HEAP_TYPE_TAG,
  EnumType,
  RhoType,
  StructType,
  VariantLayout,
  WasmVal,
  wasmOf,
} from "../types.js";
import {
  BOOL_TYPE,
  I32_TYPE,
  STRING_TYPE,
  boundaryReachesUnboxedArray,
  isStringType,
  isUnitType,
  textFormatter,
  unboxedArrayElem,
  unboxedHelperName,
} from "./shared.js";
import type { LowererCtor } from "./core.js";

export function WithReturns<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {

  lowerReturn(stmt: ReturnStmt): void {
    // An async fn's `return` is the state machine's completion exit, even
    // when it sits inside plain control flow (a nested `if`/`while`/`match`
    // without an await of its own lowers through this ordinary path): the
    // step must deliver the value through the frame and mark itself DONE,
    // not return from the synthesized step body with a stale state.
    if (this.asyncPlan !== undefined) {
      this.walkAsyncReturn(stmt);
      return;
    }
    const ret = this.currentSig?.returnType ?? { kind: "prim" as const, name: "unit" as const, wasm: "none" as const, heap: false };
    if (stmt.value === undefined) {
      this.emitDefersAll();
      this.emit({ k: "return" });
      return;
    }
    if (this.resultMain !== undefined) {
      // The Result-main epilogue: the Ok side is an exit (the defers run
      // before the scalar returns), the Err side ends in the failure trap —
      // a trap runs no defers, exactly as it runs no Drop.
      this.emitResultMainReturn(stmt.value, stmt.span, () => this.emitDefersAll());
      return;
    }
    if (isUnitType(ret)) {
      this.evalExpr(stmt.value, undefined);
      this.emitDefersAll();
      this.emit({ k: "return" });
      return;
    }
    // A boundary crossing whose answer reaches an unboxed-element array at
    // some edge (the top-level `Array[S]`, or one inside an Option/Result
    // payload, a struct field or a tuple element): the return converts every
    // such edge into the boxed form the ABI row spells (see
    // `evalBoundaryAnswer`). The fn IS the boundary — every return of an
    // exported fn crosses — so the conversion rides the return statement.
    if (this.currentSig?.isExport === true && boundaryReachesUnboxedArray(ret)) {
      const twin = this.evalBoundaryAnswer(stmt.value, ret, "ret");
      this.emitDefersAll();
      if (twin !== undefined) {
        this.emit({ k: "return", src: twin.index });
      } else {
        this.emit({ k: "return" });
      }
      return;
    }
    const temp = this.evalToTemp(stmt.value, "ret", true);
    // The return value exists first; then the function's defers run, last
    // registered first; then the frame actually returns.
    this.emitDefersAll();
    if (temp !== undefined) {
      this.emit({ k: "return", src: temp.index });
    } else {
      this.emit({ k: "return" });
    }
  }

  /**
   * The boundary's boxed twin: evaluate `value` — an `Array[T]` expression
   * whose element rides the unboxed s-family storage — and build the BOXED
   * array the boundary's `array-ref` row spells: word-pointer slots, one
   * heap `T` per slot, the layout the host's deep-copy walk reads element by
   * element. The module's own storage stays unboxed (the s-family's win);
   * the crossing hands the host exactly the shape the section row names,
   * element by element — the copy the boundary law performs anyway, moved
   * module-side. The source array local dies at its last read (rc-insert
   * releases it); the twin transfers to the caller like any return value.
   * Returns undefined when the operand is ill-typed (the compile already
   * failed; the caller keeps the wasm valid).
   */
  evalBoundaryBoxedArray(value: Expr, elem: RhoType, label: string): IrLocal | undefined {
    const arr = this.evalToTemp(value, `${label}Arr`);
    if (arr === undefined) return undefined;
    return this.boxUnboxedArrayLocal(arr, elem, label);
  }

  /**
   * The boxing itself over an already-held array local: `len` elements, one
   * boxed `T` per slot pushed into the twin. The source local dies at its
   * last read (rc-insert releases it); the twin transfers like a return.
   */
  boxUnboxedArrayLocal(src: IrLocal, elem: RhoType, label: string): IrLocal {
    const ub = unboxedArrayElem(elem)!;
    const arrType: RhoType = { kind: "array", elem };
    const lenArg = this.newTemp(arrType, `${label}LenArg`);
    this.emit({ k: "loadLocal", dst: lenArg.index, src: src.index, wasm: "i32" });
    const len = this.newTemp(I32_TYPE, `${label}Len`);
    this.emit({ k: "call", dst: len.index, func: "rho_array_len", args: [lenArg.index] });
    const tag = this.emitConstI32(ARRAY_HEAP_TYPE_TAG, `${label}Tag`);
    const twin = this.newTemp(arrType, `${label}Boxed`);
    this.emit({ k: "call", dst: twin.index, func: "rho_array_new_cap", args: [tag.index, len.index] });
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
      // item = arr.sGet(i): the boxing element read — a fresh heap `T` per
      // slot (the same call the elemBoxed field-write round-trip stages),
      // the receiver borrowed like every element walk's.
      const recv = this.newTemp(arrType, `${label}Recv`);
      this.emit({ k: "loadLocal", dst: recv.index, src: src.index, wasm: "i32" });
      const idx = this.newTemp(I32_TYPE, `${label}Idx`);
      this.emit({ k: "loadLocal", dst: idx.index, src: counter.index, wasm: "i32" });
      const itemTag = this.emitConstI32(ub.structTypeId, `${label}ItemTag`);
      const item = this.newTemp(elem, `${label}Item`);
      this.emit({
        k: "call",
        dst: item.index,
        func: unboxedHelperName("get", ub.layout, false),
        args: [recv.index, idx.index, itemTag.index],
        borrowRecv: true,
      });
      // twin.push(item): the word-slot push moves the fresh element in, the
      // same transfer law the array literal's pushes keep.
      const pushRecv = this.newTemp(arrType, `${label}PushRecv`);
      this.emit({ k: "loadLocal", dst: pushRecv.index, src: twin.index, wasm: "i32" });
      const pushItem = this.newTemp(elem, `${label}PushItem`);
      this.emit({ k: "loadLocal", dst: pushItem.index, src: item.index, wasm: "i32" });
      this.emit({ k: "call", func: "rho_array_push", args: [pushRecv.index, pushItem.index] });
      const step = this.newTemp(I32_TYPE, `${label}Step`);
      const one = this.emitConstI32(1, `${label}One`);
      this.emit({ k: "binop", dst: step.index, op: "add", wasm: "i32", lhs: counter.index, rhs: one.index });
      this.emit({ k: "storeLocal", dst: counter.index, src: step.index, wasm: "i32" });
    });
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
    return twin;
  }

  /**
   * The boundary's answer conversion: evaluate `value` — a `type` expression
   * whose shape reaches an unboxed-element array at some edge — into the
   * BOXED form the ABI row spells at every such edge: the top-level
   * `Array[S]` twin, the same twin behind an Option/Result payload, a struct
   * field or a tuple element (each carrier rebuilt fresh around the
   * converted edges). The module's own storage stays unboxed (the
   * s-family's win); the crossing hands the host exactly the shapes the
   * section rows name, edge by edge. The source dies at its last read
   * (rc-insert releases it); the rebuilt answer transfers like any return
   * value. Returns undefined when the operand is ill-typed (the compile
   * already failed; the caller keeps the wasm valid).
   */
  evalBoundaryAnswer(value: Expr, type: RhoType, label: string): IrLocal | undefined {
    const src = this.evalToTemp(value, `${label}Src`);
    if (src === undefined) return undefined;
    return this.liftBoundaryAnswerLocal(src, type, label);
  }

  /**
   * The OUT conversion over an already-held local: the recursive half of
   * `evalBoundaryAnswer`. The source local is read, never consumed — it dies
   * at its last read (rc-insert releases it), the rebuilt carriers own fresh
   * copies of every heap edge (the reads dup), and the answer transfers like
   * a return. A shape that reaches no unboxed array answers the local as-is.
   */
  liftBoundaryAnswerLocal(src: IrLocal, type: RhoType, label: string): IrLocal {
    if (type.kind === "array") {
      const ub = unboxedArrayElem(type.elem);
      if (ub !== undefined) return this.boxUnboxedArrayLocal(src, type.elem, label);
      if (!boundaryReachesUnboxedArray(type.elem)) return src;
      // Array[Wrapper] over a heap struct whose fields reach: the boxed
      // pointer-array's slots are already word-pointers — the ELEMENTS
      // convert (each rebuilds its fields' arrays), the twin carries them.
      return this.rebuildBoxedArrayLocal(src, type, label, (item, elem) =>
        this.liftBoundaryAnswerLocal(item, elem, label),
      );
    }
    if (type.kind === "enum" && type.def.inline !== true) {
      if (!boundaryReachesUnboxedArray(type)) return src;
      return this.rebuildBoxedEnumLocal(src, type, label, (payload, slotType) =>
        this.liftBoundaryAnswerLocal(payload, slotType, label),
      );
    }
    if (type.kind === "struct" && type.def.value !== true) {
      if (!boundaryReachesUnboxedArray(type)) return src;
      return this.rebuildBoxedStructLocal(src, type, label, (field, fieldType) =>
        this.liftBoundaryAnswerLocal(field, fieldType, label),
      );
    }
    return src;
  }

  /**
   * The IN conversion over an already-held local the HOST built: the mirror
   * of `liftBoundaryAnswerLocal` at an exported fn's parameter positions.
   * The host's tree spells the rows — word-pointer array slots — while the
   * module's own reads expect the s-family storage, so every unboxed-array
   * edge unboxes into the module's twin (and every carrier rebuilds around
   * the converted edges). The source local is CONSUMED when the shape
   * reaches (the release is explicit — a parameter local never retires
   * early) and the owned replacement is returned; a shape that reaches
   * nothing answers the local as-is, ownership untouched.
   */
  unboxBoundaryParamLocal(src: IrLocal, type: RhoType, label: string): IrLocal {
    if (type.kind === "array") {
      const ub = unboxedArrayElem(type.elem);
      if (ub !== undefined) {
        const twin = this.buildUnboxedTwinFromBoxed(src, type.elem, label);
        this.emit({ k: "drop", local: src.index });
        return twin;
      }
      if (!boundaryReachesUnboxedArray(type.elem)) return src;
      // Array[Wrapper] inbound: the slots are word-pointers on both sides —
      // the elements unbox (each rebuilds its fields' arrays), the twin
      // carries them.
      const twin = this.rebuildBoxedArrayLocal(src, type, label, (item, elem) =>
        this.unboxBoundaryParamLocal(item, elem, label),
      );
      this.emit({ k: "drop", local: src.index });
      return twin;
    }
    if (type.kind === "enum" && type.def.inline !== true) {
      if (!boundaryReachesUnboxedArray(type)) return src;
      const twin = this.rebuildBoxedEnumLocal(src, type, label, (payload, slotType) =>
        this.unboxBoundaryParamLocal(payload, slotType, label),
      );
      this.emit({ k: "drop", local: src.index });
      return twin;
    }
    if (type.kind === "struct" && type.def.value !== true) {
      if (!boundaryReachesUnboxedArray(type)) return src;
      const twin = this.rebuildBoxedStructLocal(src, type, label, (field, fieldType) =>
        this.unboxBoundaryParamLocal(field, fieldType, label),
      );
      this.emit({ k: "drop", local: src.index });
      return twin;
    }
    return src;
  }

  /**
   * The s-family twin built from a BOXED array local the host handed over:
   * `len` elements, one boxing `rho_array_get` per slot (the boxed law's own
   * read, each element pointer dup'd out) and one decomposing
   * `rho_array_pushs` per element (the boxed struct's fields copy into the
   * element group, handles dup'd, the shell consumed) — the mirror image of
   * `boxUnboxedArrayLocal`. The source array itself releases at the
   * caller's explicit drop.
   */
  buildUnboxedTwinFromBoxed(src: IrLocal, elem: RhoType, label: string): IrLocal {
    const ub = unboxedArrayElem(elem)!;
    const arrType: RhoType = { kind: "array", elem };
    const lenArg = this.newTemp(arrType, `${label}LenArg`);
    this.emit({ k: "loadLocal", dst: lenArg.index, src: src.index, wasm: "i32" });
    const len = this.newTemp(I32_TYPE, `${label}Len`);
    this.emit({ k: "call", dst: len.index, func: "rho_array_len", args: [lenArg.index] });
    const tag = this.emitConstI32(ub.tag, `${label}Tag`);
    const twin = this.newTemp(arrType, `${label}Unboxed`);
    // The STRIDED constructor: the s-family's new_cap shares the group
    // family's bodies at the element stride (the construction helpers'
    // shared-body law), so the twin's buffer is `len * stride` bytes — the
    // plain word-slot new_cap would hand the decomposing pushes a word-width
    // buffer to grow.
    this.emit({ k: "call", dst: twin.index, func: `rho_array_new_cap${ub.layout.suffix}`, args: [tag.index, len.index] });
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
      // item = src.get(i): the boxed law's own element read — the slot's
      // pointer dup'd into a fresh owning reference (the receiver borrowed
      // like every element walk's).
      const recv = this.newTemp(arrType, `${label}Recv`);
      this.emit({ k: "loadLocal", dst: recv.index, src: src.index, wasm: "i32" });
      const idx = this.newTemp(I32_TYPE, `${label}Idx`);
      this.emit({ k: "loadLocal", dst: idx.index, src: counter.index, wasm: "i32" });
      const heapFlag = this.emitConstI32(1, `${label}Heap`);
      const item = this.newTemp(elem, `${label}Item`);
      this.emit({
        k: "call",
        dst: item.index,
        func: "rho_array_get",
        args: [recv.index, idx.index, heapFlag.index],
        borrowRecv: true,
      });
      // twin.pushs(item): the decomposing push — the boxed struct's fields
      // copy into the element group (handle members dup'd), the shell drops
      // inside the helper. The same call the elemBoxed field-write
      // round-trip's write side stages.
      const pushRecv = this.newTemp(arrType, `${label}PushRecv`);
      this.emit({ k: "loadLocal", dst: pushRecv.index, src: twin.index, wasm: "i32" });
      const pushItem = this.newTemp(elem, `${label}PushItem`);
      this.emit({ k: "loadLocal", dst: pushItem.index, src: item.index, wasm: "i32" });
      this.emit({ k: "call", func: unboxedHelperName("push", ub.layout, false), args: [pushRecv.index, pushItem.index] });
      const step = this.newTemp(I32_TYPE, `${label}Step`);
      const one = this.emitConstI32(1, `${label}One`);
      this.emit({ k: "binop", dst: step.index, op: "add", wasm: "i32", lhs: counter.index, rhs: one.index });
      this.emit({ k: "storeLocal", dst: counter.index, src: step.index, wasm: "i32" });
    });
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
    return twin;
  }

  /**
   * The boxed pointer-array rebuilt element by element: `len` slots, one
   * `rho_array_get` per slot (the element pointer dup'd out) and one
   * `rho_array_push` per converted element into the twin. `convert` is the
   * direction's half — the OUT lift boxes an element's inner edges, the IN
   * unbox unboxes them. The source array releases at the caller's law (the
   * OUT reads let rc-insert retire it; the IN unbox drops it explicitly).
   */
  rebuildBoxedArrayLocal(src: IrLocal, type: { kind: "array"; elem: RhoType }, label: string, convert: (item: IrLocal, elem: RhoType) => IrLocal): IrLocal {
    const elem = type.elem;
    const arrType: RhoType = { kind: "array", elem };
    const lenArg = this.newTemp(arrType, `${label}LenArg`);
    this.emit({ k: "loadLocal", dst: lenArg.index, src: src.index, wasm: "i32" });
    const len = this.newTemp(I32_TYPE, `${label}Len`);
    this.emit({ k: "call", dst: len.index, func: "rho_array_len", args: [lenArg.index] });
    const tag = this.emitConstI32(ARRAY_HEAP_TYPE_TAG, `${label}Tag`);
    const twin = this.newTemp(arrType, `${label}Twin`);
    this.emit({ k: "call", dst: twin.index, func: "rho_array_new_cap", args: [tag.index, len.index] });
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
      const recv = this.newTemp(arrType, `${label}Recv`);
      this.emit({ k: "loadLocal", dst: recv.index, src: src.index, wasm: "i32" });
      const idx = this.newTemp(I32_TYPE, `${label}Idx`);
      this.emit({ k: "loadLocal", dst: idx.index, src: counter.index, wasm: "i32" });
      const heapFlag = this.emitConstI32(1, `${label}Heap`);
      const item = this.newTemp(elem, `${label}Item`);
      this.emit({
        k: "call",
        dst: item.index,
        func: "rho_array_get",
        args: [recv.index, idx.index, heapFlag.index],
        borrowRecv: true,
      });
      const converted = convert(item, elem);
      const pushRecv = this.newTemp(arrType, `${label}PushRecv`);
      this.emit({ k: "loadLocal", dst: pushRecv.index, src: twin.index, wasm: "i32" });
      const pushItem = this.newTemp(elem, `${label}PushItem`);
      this.emit({ k: "loadLocal", dst: pushItem.index, src: converted.index, wasm: "i32" });
      this.emit({ k: "call", func: "rho_array_push", args: [pushRecv.index, pushItem.index] });
      const step = this.newTemp(I32_TYPE, `${label}Step`);
      const one = this.emitConstI32(1, `${label}One`);
      this.emit({ k: "binop", dst: step.index, op: "add", wasm: "i32", lhs: counter.index, rhs: one.index });
      this.emit({ k: "storeLocal", dst: counter.index, src: step.index, wasm: "i32" });
    });
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
    return twin;
  }

  /**
   * The boxed enum rebuilt variant by variant: the clean tag reads first
   * (one `enumTag` over the borrowed source), then the per-variant chain —
   * each arm loads the variant's payload slots as fresh owning copies (the
   * `loadPayload` law's dup for heap words), converts the slots the
   * recursion reaches, and `allocEnum`s the twin's arm. The source releases
   * at the caller's law. Only the variants the boundary spells arrive here —
   * an inline enum never crosses (the checker refuses it outright).
   */
  rebuildBoxedEnumLocal(src: IrLocal, type: EnumType, label: string, convert: (payload: IrLocal, slotType: RhoType) => IrLocal): IrLocal {
    const def = type.def;
    const tag = this.newTemp(I32_TYPE, `${label}Tag`);
    this.emit({ k: "enumTag", dst: tag.index, local: src.index });
    const carrier = this.newTemp(type, `${label}Twin`);
    this.emit({ k: "declareLocal", local: carrier.index });
    const build = (vi: number): IrInstr[] => {
      const variant = def.variants[vi]!;
      const payloads: IrEnumPayload[] = [];
      const arm: IrInstr[] = [];
      for (let j = 0; j < variant.slots.length; j++) {
        const slot = variant.slots[j]!;
        const loaded = this.newTemp(slot.type, `${label}P${j}`);
        this.emit({
          k: "loadPayload",
          dst: loaded.index,
          local: src.index,
          slot: j,
          offset: slot.offset,
          wasm: wasmOf(slot.type) as WasmVal,
          heap: slot.heap,
        });
        const converted = convert(loaded, slot.type);
        const moved = this.newTemp(slot.type, `${label}PM${j}`);
        this.emit({ k: "loadLocal", dst: moved.index, src: converted.index, wasm: "i32" });
        payloads.push({ slot: j, offset: slot.offset, src: moved.index, wasm: wasmOf(slot.type) as IrWasmType });
      }
      arm.push({
        k: "allocEnum",
        dst: carrier.index,
        typeId: def.typeId,
        size: def.size,
        variantTag: vi,
        payloads,
      });
      return arm;
    };
    let chain: IrInstr[] = build(def.variants.length - 1);
    for (let vi = def.variants.length - 2; vi >= 0; vi--) {
      const want = this.emitConstI32(vi, `${label}Want${vi}`);
      const eq = this.newTemp(BOOL_TYPE, `${label}Eq${vi}`);
      this.emit({ k: "binop", dst: eq.index, op: "eq", wasm: "i32", lhs: tag.index, rhs: want.index });
      chain = [{ k: "if", cond: eq.index, then: build(vi), else: chain }];
    }
    // The folded chain is one `if` whose arms nest every other variant — the
    // same shape the boxed-enum construction sites spell.
    for (const instr of chain) this.emit(instr);
    return carrier;
  }

  /**
   * The boxed struct (or tuple — the def carries `isTuple`, the fields ride
   * the same law) rebuilt field by field: one `loadField` per field (a fresh
   * owning copy — the dup law for heap words), the reached fields converted,
   * and one `allocStruct` laying the twin down. The source releases at the
   * caller's law.
   */
  rebuildBoxedStructLocal(src: IrLocal, type: StructType, label: string, convert: (field: IrLocal, fieldType: RhoType) => IrLocal): IrLocal {
    const def = type.def;
    const twin = this.newTemp(type, `${label}Twin`);
    const fields: { offset: number; src: number; wasm: IrWasmType }[] = [];
    for (let j = 0; j < def.fields.length; j++) {
      const field = def.fields[j]!;
      if (wasmOf(field.type) === "none") continue; // a zero-width member contributes nothing
      const loaded = this.newTemp(field.type, `${label}F${j}`);
      this.emit({
        k: "loadField",
        dst: loaded.index,
        local: src.index,
        offset: field.offset,
        wasm: wasmOf(field.type) as WasmVal,
        heap: field.heap,
      });
      const converted = convert(loaded, field.type);
      const moved = this.newTemp(field.type, `${label}FM${j}`);
      this.emit({ k: "loadLocal", dst: moved.index, src: converted.index, wasm: "i32" });
      fields.push({ offset: field.offset, src: moved.index, wasm: wasmOf(field.type) as IrWasmType });
    }
    this.emit({ k: "allocStruct", dst: twin.index, typeId: def.typeId, size: def.size, fields });
    return twin;
  }

  /**
   * The Result-main epilogue: evaluate the `Result[T, E]` value a `main` is
   * about to return and split it the way the runtime contract needs.
   *
   * - `Ok(v)`: extract the payload and return it as the scalar main result —
   *   byte-for-byte the exit a `v`-typed main would have produced (the value
   *   printed by a quiet host, the status relayed by `_start`). The Result
   *   object itself stays a frame local, released by the ordinary frame-end
   *   disposal walk.
   * - `Err(e)`: the run is a failed run. One diagnostic line goes to stderr —
   *   `error: <payload> at <file>:<line>:<col>` — where the payload renders
   *   exactly the way `print` renders the same value (the Show source shape
   *   for an enum: `NotFound`, `NotFound(3)`, `NotFound("gone")`), and the
   *   position is the source site that produced the Err (an explicit
   *   `return`, a `?` site, or main's tail). The trap record then carries
   *   kind `TRAP_KIND_RESULT_ERR` (with the payload's string address when E
   *   is `string`, so a host can quote it) and the function traps — the same
   *   shape an `assert` failure takes, which is what makes the diagnostic
   *   and the nonzero exit work under every engine, wasmtime included.
   */
  emitResultMainReturn(value: Expr, site: Span, after: () => void): void {
    const main = this.resultMain!;
    const resTemp = this.evalToTemp(value, "mainRes");
    if (resTemp === undefined) {
      // Ill-typed operand (compile already failed): keep the wasm valid.
      after();
      this.emit({ k: "return" });
      return;
    }
    const resultEnum = main.fnType as EnumType;
    const okVariant = resultEnum.def.variants[0]!;
    const errVariant = resultEnum.def.variants[1]!;
    const tagTemp = this.newTemp(I32_TYPE, "mainTag");
    const zeroTemp = this.newTemp(I32_TYPE, "okTag");
    const isOkTemp = this.newTemp(BOOL_TYPE, "mainIsOk");
    this.emit({ k: "enumTag", dst: tagTemp.index, local: resTemp.index });
    this.emit({ k: "const", dst: zeroTemp.index, wasm: "i32", value: 0 });
    this.emit({
      k: "binop",
      dst: isOkTemp.index,
      op: "eq",
      wasm: "i32",
      lhs: tagTemp.index,
      rhs: zeroTemp.index,
    });

    const thenList: IrInstr[] = [];
    this.intoList(thenList, () => {
      // A unit main returns nothing on the Ok path; the branch must still
      // terminate explicitly, or the code after the `if` would run on Ok.
      if (wasmOf(main.okType) === "none") {
        after();
        this.emit({ k: "return" });
        return;
      }
      const okTemp = this.newTemp(main.okType, "mainOk");
      this.emit({
        k: "loadPayload",
        dst: okTemp.index,
        local: resTemp.index,
        slot: 0,
        offset: okVariant.slots[0]!.offset,
        wasm: wasmOf(main.okType) as WasmVal,
        heap: okVariant.slots[0]!.heap,
      });
      after();
      this.emit({ k: "return", src: okTemp.index });
    });

    const elseList: IrInstr[] = [];
    this.intoList(elseList, () => {
      this.emitResultMainErr(resTemp, errVariant, main.errType, site);
    });

    this.emit({ k: "if", cond: isOkTemp.index, then: thenList, else: elseList });
  }

  /**
   * The Err side of the Result-main epilogue: extract the payload from the
   * `Result` value in `res`, print the diagnostic line, stamp the record and
   * trap. See `emitResultMainErrDiagnose` for the line's exact shape.
   */
  emitResultMainErr(
    res: IrLocal,
    errVariant: VariantLayout,
    errType: RhoType,
    site: Span,
  ): void {
    // The payload, when the error type carries one the module can hold.
    let payload: IrLocal | undefined;
    if (wasmOf(errType) !== "none") {
      payload = this.newTemp(errType, "mainErr");
      this.emit({
        k: "loadPayload",
        dst: payload.index,
        local: res.index,
        slot: 0,
        offset: errVariant.slots[0]!.offset,
        wasm: wasmOf(errType) as WasmVal,
        heap: errVariant.slots[0]!.heap,
      });
    }
    this.emitResultMainErrDiagnose(payload, errType, site);
  }

  /**
   * The Err diagnostic of a Result main whose payload is already extracted
   * (the `?` short-circuit path).
   */
  emitResultMainErrPayload(payload: IrLocal, errType: RhoType, site: Span): void {
    this.emitResultMainErrDiagnose(payload, errType, site);
  }

  /**
   * The failure line itself: `error: <payload> at <file>:<line>:<col>` on
   * stderr, then the kind-7 trap record and the trap that ends the run. The
   * payload renders exactly the way `print` renders the same value — a
   * printable scalar through its formatter, a string raw, an enum through
   * the Show impl the checker resolved for the epilogue (`mainErrShow`: a
   * user impl, else the synthesized default — `NotFound`, `NotFound(3)`,
   * `NotFound("gone")`, `Bad(3, "x")` in the Show source shape); an enum no
   * printer can serve falls back to the matched variant's name. The record
   * carries the payload string's address when E is `string`, so a host can
   * quote the exact payload.
   */
  emitResultMainErrDiagnose(payload: IrLocal | undefined, errType: RhoType, site: Span): void {
    // `error: ` — a static immortal word.
    this.emitPrintStatic("error: ", 0);

    let recordText: IrLocal | undefined;
    if (errType.kind === "enum") {
      const showFn = this.check.mainErrShow;
      if (showFn !== undefined && payload !== undefined) {
        const text = this.newTemp(STRING_TYPE, "mainErrText");
        this.emit({ k: "call", dst: text.index, func: showFn, args: [payload.index] });
        recordText = text;
      } else {
        recordText = this.emitEnumVariantName(payload, errType);
      }
    } else if (payload !== undefined) {
      recordText = this.localAsText(payload, errType, "mainErrText");
    }
    if (recordText !== undefined) {
      if (isStringType(errType)) {
        // The print consumes its string (rho_print drops it); the trap record
        // below carries the ORIGINAL's address, so the printed text rides a
        // dup and the original is consumed exactly once, by the record's call.
        const printCopy = this.newTemp(STRING_TYPE, "errPrintCopy");
        this.emit({ k: "dup", dst: printCopy.index, src: recordText.index });
        this.emitPrintText(printCopy);
      } else {
        // No recorded payload address: the print consumes the rendered text
        // outright — a fresh string off the Show call, or the static word the
        // fallback loaded (rho_print's drop is a no-op on pool immortals).
        this.emitPrintText(recordText);
      }
    }

    // ` at <file>:<line>:<col>\n` — the producing site, baked in at compile
    // time from the module's source and display path.
    this.emitPrintStatic(this.siteSuffix(site), 1);

    // The record: kind 7, the payload string's address when there is one,
    // and the source offset the host resolves to the same file:line:col.
    const recordPayload =
      recordText !== undefined && isStringType(errType)
        ? recordText
        : this.emitConstI32(0, "err.noPayload");
    this.emit({
      k: "call",
      func: "__rho_trap",
      args: [
        this.emitConstI32(TRAP_KIND_RESULT_ERR, "err.kind").index,
        recordPayload.index,
        this.emitConstI32(0, "err.zeroLength").index,
        this.emitConstI32(site.start, "err.offset").index,
        this.emitConstI32(0, "err.zeroMsgPtr").index,
        this.emitConstI32(0, "err.zeroMsgLen").index,
      ],
    });
  }

  /** `rho_print(fd 2, text, newline 0)` for an already-rendered text local. */
  emitPrintText(text: IrLocal): void {
    const fd = this.emitConstI32(2, "fd");
    const nonewline = this.emitConstI32(0, "nonewline");
    this.emit({ k: "call", func: "rho_print", args: [fd.index, text.index, nonewline.index] });
  }

  /** Emit `rho_print(fd 2, text, newline)` for a compile-time string. */
  emitPrintStatic(text: string, newline: number): void {
    const entry = this.addString(text);
    const str = this.newTemp(STRING_TYPE, "errStatic");
    this.emit({ k: "loadStaticString", dst: str.index, dataOffset: entry.offset, len: entry.len });
    const fd = this.emitConstI32(2, "fd");
    const nl = this.emitConstI32(newline, "newline");
    this.emit({ k: "call", func: "rho_print", args: [fd.index, str.index, nl.index] });
  }

  /**
   * The ` at <file>:<line>:<col>` suffix for a source span: the same
   * file:line:col spelling the compile diagnostics and the trap reports use,
   * computed from the module's own source and display path. The newline
   * itself is not part of the text — the print's newline flag adds it.
   * Without either (a host that compiled without them) the suffix stays
   * position-less — the payload line still says what failed.
   */
  siteSuffix(site: Span): string {
    if (this.sourceText === undefined || this.displayPath === undefined) {
      return "";
    }
    const lineCol = offsetToLineCol(this.sourceText, site.start);
    const file = this.displayPath.length > 0 ? this.displayPath : "<main>";
    return ` at ${file}:${lineCol.line}:${lineCol.col}`;
  }

  /**
   * Render an enum value as its matched variant's name: a dispatch over the
   * enum def's tags, each arm loading one static immortal word. The value
   * local must already hold the enum object.
   */
  emitEnumVariantName(value: IrLocal | undefined, type: RhoType): IrLocal | undefined {
    const text = this.newTemp(STRING_TYPE, "errVariant");
    this.emit({ k: "declareLocal", local: text.index });
    const word = (name: string): IrInstr[] => {
      const entry = this.addString(name);
      return [{ k: "loadStaticString", dst: text.index, dataOffset: entry.offset, len: entry.len }];
    };
    if (value === undefined || type.kind !== "enum") {
      // Unreachable when the checker admitted the type; keep wasm valid.
      this.emitInstrs(word("<error>"));
      return text;
    }
    const tagTemp = this.newTemp(I32_TYPE, "errTag");
    this.emit({ k: "enumTag", dst: tagTemp.index, local: value.index });
    // One `if` chain, built bottom-up like the match dispatch: variant counts
    // are small and the path runs once, on the way out.
    let chain: IrInstr[] = word(type.def.variants[type.def.variants.length - 1]!.name);
    for (let i = type.def.variants.length - 2; i >= 0; i--) {
      const tag = this.emitConstI32(i, "variantTag");
      const eq = this.newTemp(BOOL_TYPE, "tagEq");
      this.emit({ k: "binop", dst: eq.index, op: "eq", wasm: "i32", lhs: tagTemp.index, rhs: tag.index });
      chain = [{ k: "if", cond: eq.index, then: word(type.def.variants[i]!.name), else: chain }];
    }
    this.emitInstrs(chain);
    return text;
  }

  /**
   * Render a LOCAL of a printable type as text — the local-based twin of
   * `evalAsText`: strings pass through, bools pick a static word, every other
   * printable scalar goes through its formatter call.
   */
  localAsText(local: IrLocal, type: RhoType, label: string): IrLocal | undefined {
    if (isStringType(type)) return local;
    if (type.kind === "prim" && type.name === "bool") {
      const text = this.newTemp(STRING_TYPE, label);
      this.emit({ k: "declareLocal", local: text.index });
      const word = (value: string): IrInstr[] => {
        const entry = this.addString(value);
        return [{ k: "loadStaticString", dst: text.index, dataOffset: entry.offset, len: entry.len }];
      };
      this.emit({ k: "if", cond: local.index, then: word("true"), else: word("false") });
      return text;
    }
    const formatter = textFormatter(type);
    if (formatter === undefined) return undefined;
    const text = this.newTemp(STRING_TYPE, label);
    this.emit({ k: "call", dst: text.index, func: formatter, args: [local.index] });
    return text;
  }
};
}
