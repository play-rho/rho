// The lowering pass, the array/slice, Bytes, map and set case groups of lowerBuiltinCall; the closures they share ride in as parameters.

import { CallExpr, FieldExpr } from "../ast.js";
import { BuiltinCallInfo, KeyHelperSet } from "../checker.js";
import type { Span } from "../span.js";
import { IrArgConv, IrInstr, IrLocal } from "../ir.js";
import {
  MAP_KHEAP_TYPE_TAG,
  MAP_KVHEAP_TYPE_TAG,
  MAP_TYPE_TAG,
  MAP_VHEAP_TYPE_TAG,
  RhoType,
  SET_HEAP_TYPE_TAG,
  SET_TYPE_TAG,
  WasmVal,
  isFixArray,
  isHeap,
  valueStructFieldSpan,
  valueStructMembers,
  wasmOf,
} from "../types.js";
import { groupArrayLayout } from "../grouparray.js";
import { unboxedArrayElem, unboxedHelperName } from "./shared.js";
import {
  BOOL_TYPE,
  I32_TYPE,
  arrayElemSuffix,
  arrayElemTag,
  guardedGroupElemMask,
  isByteType,
  mapValueSuffix,
  slotSuffix,
  wideSlotSuffix,
} from "./shared.js";
import type { LowererCtor } from "./core.js";

export function WithBuiltinsCollections<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {
  /** The `s` pop helper name for an unboxed element, or undefined. */
  unboxedPopName(elem: RhoType | undefined): string | undefined {
    const ub = unboxedArrayElem(elem);
    return ub === undefined ? undefined : unboxedHelperName("pop", ub.layout, false);
  }

  /** The `s` pop call's argument list: the receiver plus the boxed twin's type tag. */
  unboxedPopArgs(elem: RhoType | undefined, recvIndex: number): number[] {
    const ub = unboxedArrayElem(elem);
    if (ub === undefined) return [recvIndex];
    const tag = this.emitConstI32(ub.structTypeId, "popTag");
    return [recvIndex, tag.index];
  }

  /**
   * The g-family get/set call sites' trailing word: a GUARDED group
   * element's variant mask, else the plain family's no-op heap flag (the
   * emitter's one call shape covers both — see grouparray's registration
   * comment). `isHeapFlag` alone answers 0 for a guarded inline enum
   * (isHeap answers false — the lever's whole point), which silenced the
   * body's per-element dup (get) or overwritten-word release (set): the
   * consuming context then released, or the array kept, a word whose count
   * nobody had touched — the recycled tree corrupted on the second cycle.
   */
  elemMaskWord(elem: RhoType | undefined, isHeapFlag: (t: RhoType | undefined) => number): number {
    if (elem === undefined) return isHeapFlag(elem);
    return guardedGroupElemMask(elem) ?? isHeapFlag(elem);
  }

  lowerBuiltinArrays(
    expr: CallExpr,
    info: BuiltinCallInfo,
    dst: IrLocal | undefined,
    evalArgs: () => IrLocal[],
    emitCall: (func: string, args: number[], argConv?: (IrArgConv | undefined)[], resultConv?: IrArgConv, span?: Span, borrowRecv?: boolean) => void,
    isHeapFlag: (t: RhoType | undefined) => number,
  ): void {
    switch (info.kind) {
      case "array_new": {
        const elem = info.typeArgs?.[0];
        // Array[byte] is byte-packed: its own tag tells the disposal walk the
        // element buffer is cap bytes, not cap words.
        const tag = this.emitConstI32(
          arrayElemTag(elem, isHeapFlag(elem) !== 0),
          "arrTag",
        );
        emitCall(`rho_array_new${arrayElemSuffix(elem)}`, [tag.index]);
        return;
      }
      case "array_new_cap": {
        // Array.new(n): the preallocating constructor — a fresh, EMPTY array
        // (rho has no default value for a generic T) with the buffer sized
        // for `n` appends before the next growth, the rho_bytes_new_cap law
        // at the array's 4-slot starter and slot stride.
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const tag = this.emitConstI32(
          arrayElemTag(elem, isHeapFlag(elem) !== 0),
          "arrTag",
        );
        emitCall(`rho_array_new_cap${arrayElemSuffix(elem)}`, [tag.index, args[0]!.index]);
        return;
      }
      case "array_new_fill": {
        // Array.new(count, fill): the value evaluates ONCE (written order —
        // the count first) and every slot holds it. The helper is the
        // bulk-fill object law with one full-slot store loop; a heap-typed
        // fill (string/enum/tuple slots sharing one object) rides the `_h`
        // twin, which turns the caller's one transferred reference into one
        // per slot. A negative count is a LENGTH, not the one-argument
        // form's capacity hint: the guard traps with the located record
        // before the fill evaluates. Scalar fills need no mut on anything —
        // the checker refused every mutable-reference fill already.
        const elem = info.typeArgs?.[0];
        const count = this.evalToTemp(expr.args[0]!, "fill.count");
        if (count === undefined) return;
        this.emitNegativeCountGuard(count, expr.span);
        const value = this.evalToTemp(expr.args[1]!, "fill.value");
        const tag = this.emitConstI32(
          arrayElemTag(elem, isHeapFlag(elem) !== 0),
          "arrTag",
        );
        const heapFill = elem !== undefined && isHeap(elem);
        const zero = value !== undefined ? value.index : this.emitZeroOf("i32", "fill.zero").index;
        if (elem !== undefined && groupArrayLayout(elem) !== undefined) {
          // The group fill: (tag, members..., n[, mask]) — one allocation,
          // every slot painted member-wise. The value's members ride the
          // call flattened; a GUARDED element appends its variant mask (the
          // body dups the painted word per element under the element tag's
          // guard).
          const maskConst = guardedGroupElemMask(elem);
          const maskArg = maskConst !== undefined ? this.emitConstI32(maskConst, "fill.mask") : undefined;
          emitCall(
            `rho_array_fill_val${arrayElemSuffix(elem)}`,
            maskArg !== undefined ? [tag.index, zero, count.index, maskArg.index] : [tag.index, zero, count.index],
          );
          return;
        }
        emitCall(
          heapFill ? "rho_array_fill_val_h" : `rho_array_fill_val${arrayElemSuffix(elem)}`,
          [tag.index, zero, count.index],
          [undefined, this.f32ArgConv(elem), undefined],
        );
        return;
      }
      case "array_new_tabulate": {
        // Array.new(count, fn(i) => …): the closure (evaluated once — it is
        // one object) allocates into a `count`-sized EMPTY array, then the
        // counting loop appends one call result per index, so each slot is a
        // fresh value and no slot aliases another. The shape is the array
        // literal's own (allocate empty, then one append per element through
        // the receiver's read), so rc-insert's borrowed-call rewrite sees
        // the identical pair per iteration; the preallocated cap (the
        // count, floored at the 4-slot starter) means the pushes never
        // grow — one object, one data buffer, the loop's own per-slot
        // allocation aside. The negative-count guard runs before anything.
        const elem = info.typeArgs?.[0];
        const arrType = { kind: "array", elem: elem ?? I32_TYPE } as RhoType;
        const count = this.evalToTemp(expr.args[0]!, "tab.count");
        if (count === undefined) {
          this.evalExpr(expr.args[1]!, undefined);
          return;
        }
        this.emitNegativeCountGuard(count, expr.span);
        const closure = this.evalToTemp(expr.args[1]!, "tab.fn");
        if (closure === undefined || dst === undefined || dst.wasm === "none") {
          return;
        }
        const tag = this.emitConstI32(
          arrayElemTag(elem, isHeapFlag(elem) !== 0),
          "arrTag",
        );
        emitCall(`rho_array_new_cap${arrayElemSuffix(elem)}`, [tag.index, count.index]);
        const counter = this.newTemp(I32_TYPE, "tab.i");
        const zero = this.emitConstI32(0, "tab.zero");
        this.emit({ k: "storeLocal", dst: counter.index, src: zero.index, wasm: "i32" });
        const condInstrs: IrInstr[] = [];
        const condTemp = this.newTemp(BOOL_TYPE, "tab.cond");
        this.intoList(condInstrs, () => {
          const left = this.newTemp(I32_TYPE, "tab.left");
          this.emit({ k: "loadLocal", dst: left.index, src: counter.index, wasm: "i32" });
          const right = this.newTemp(I32_TYPE, "tab.right");
          this.emit({ k: "loadLocal", dst: right.index, src: count.index, wasm: "i32" });
          this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: left.index, rhs: right.index });
        });
        const bodyInstrs: IrInstr[] = [];
        this.intoList(bodyInstrs, () => {
          // The receiver read rides the array literal's own shape
          // (loadLocal feeding a collection builtin), and the closure rides
          // the borrowed-env convention: a borrowed per-iteration read (no
          // dup) feeds a `borrowRecv` call_indirect, so the loop body
          // performs zero RC operations on the closure object.
          const recv = this.newTemp(arrType, "tab.recv");
          this.emit({ k: "loadLocal", dst: recv.index, src: dst.index, wasm: wasmOf(arrType) as WasmVal });
          const env = this.borrowedRead(closure, "tab.env")!;
          const item = this.newTemp(elem ?? I32_TYPE, "tab.item");
          this.emitCallIndirect(env, [counter.index], [I32_TYPE], elem ?? I32_TYPE, item, 0, undefined, true);
          const ubTab = unboxedArrayElem(elem);
          this.emitLiteralCall(
            undefined,
            ubTab !== undefined ? unboxedHelperName("push", ubTab.layout, false) : `rho_array_push${arrayElemSuffix(elem)}`,
            ubTab !== undefined ? [recv.index, item.index] : [recv.index, item.index],
            ubTab !== undefined ? [undefined, undefined] : [undefined, this.f32ArgConv(elem)],
          );
          const step = this.newTemp(I32_TYPE, "tab.step");
          const one = this.emitConstI32(1, "tab.one");
          this.emit({ k: "binop", dst: step.index, op: "add", wasm: "i32", lhs: counter.index, rhs: one.index });
          this.emit({ k: "storeLocal", dst: counter.index, src: step.index, wasm: "i32" });
        });
        this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
        return;
      }
      case "array_push": {
        const args = evalArgs();
        const ubPush = unboxedArrayElem(info.typeArgs?.[0]);
        emitCall(
          ubPush !== undefined ? unboxedHelperName("push", ubPush.layout, false) : `rho_array_push${arrayElemSuffix(info.typeArgs?.[0])}`,
          args.map((a) => a.index),
          ubPush !== undefined ? [undefined, undefined] : [undefined, this.f32ArgConv(info.typeArgs?.[0])],
        );
        return;
      }
      case "array_pop": {
        const args = evalArgs();
        const ubPop = unboxedArrayElem(info.typeArgs?.[0]);
        if (ubPop !== undefined) {
          const tagArg = this.emitConstI32(ubPop.structTypeId, "popTag");
          emitCall(
            unboxedHelperName("pop", ubPop.layout, false),
            [...args.map((a) => a.index), tagArg.index],
            undefined,
            this.f32ResultConv(info.typeArgs?.[0]),
            expr.span,
          );
          return;
        }
        emitCall(
          `rho_array_pop${arrayElemSuffix(info.typeArgs?.[0])}`,
          args.map((a) => a.index),
          undefined,
          this.f32ResultConv(info.typeArgs?.[0]),
          expr.span,
        );
        return;
      }
      case "array_get": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        // The g-family get's trailing word is the GUARDED element's variant
        // mask (the body dups the handle word under `(mask >> tag) & 1` —
        // the emitter's registration comment names the lowerer's one call
        // shape as covering both families). The plain `isHeapFlag` const
        // answered 0 for a guarded inline enum (isHeap answers false — the
        // lever's whole point), so the dup never fired and the consuming
        // context's release took a reference nobody had added: a premature
        // free of a live element (a recycled tree corrupted on the second
        // cycle; a decoded json element read a stale header).
        const heapFlag = this.emitConstI32(this.elemMaskWord(elem, isHeapFlag), "elemHeap");
        // A group element rides the get family's `_b` twin under borrowRecv:
        // the receiver can be the BINDING's own reference (no loadLocal dup
        // feeds it), and the owned body's release moved the array into the
        // callee — the first read freed it (the audit's use-after-free).
        // Scalars keep the owned name (their sites always inline-expand).
        const groupElem = elem !== undefined && groupArrayLayout(elem) !== undefined;
        const ubGet = unboxedArrayElem(elem);
        if (ubGet !== undefined) {
          const tagArg = this.emitConstI32(ubGet.structTypeId, "getTag");
          emitCall(
            unboxedHelperName("get", ubGet.layout, false),
            [...args.map((a) => a.index), tagArg.index],
            undefined,
            undefined,
            expr.span,
            true,
          );
          return;
        }
        emitCall(
          `rho_array_get${arrayElemSuffix(elem)}${groupElem ? "_b" : ""}`,
          [...args.map((a) => a.index), heapFlag.index],
          undefined,
          this.f32ResultConv(elem),
          expr.span,
          groupElem,
        );
        return;
      }
      case "array_get_unchecked": {
        // Explicit escape hatch: identical lowering to `get`, but the emitted
        // access performs no bounds check — out-of-range is undefined. The
        // width suffix keeps its usual place before `_unchecked` (and before
        // the `_b` rc-insert adds).
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        // The same mask law array_get spells: the g-family get's trailing
        // word is the guarded element's variant mask, never the heap flag.
        const heapFlag = this.emitConstI32(this.elemMaskWord(elem, isHeapFlag), "elemHeap");
        const groupElem = elem !== undefined && groupArrayLayout(elem) !== undefined;
        const ubGetU = unboxedArrayElem(elem);
        if (ubGetU !== undefined) {
          const tagArg = this.emitConstI32(ubGetU.structTypeId, "getTag");
          emitCall(
            unboxedHelperName("get", ubGetU.layout, true),
            [...args.map((a) => a.index), tagArg.index],
            undefined,
            undefined,
            expr.span,
            true,
          );
          return;
        }
        emitCall(
          `rho_array_get${arrayElemSuffix(elem)}_unchecked${groupElem ? "_b" : ""}`,
          [...args.map((a) => a.index), heapFlag.index],
          undefined,
          this.f32ResultConv(elem),
          expr.span,
          groupElem,
        );
        return;
      }
      case "array_set": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const ubSet = unboxedArrayElem(elem);
        if (ubSet !== undefined) {
          emitCall(
            unboxedHelperName("set", ubSet.layout, false),
            args.map((a) => a.index),
            [undefined, undefined, undefined],
            undefined,
            expr.span,
            true,
          );
          return;
        }
        // The set family's trailing word is the same guarded mask (the body
        // releases the OVERWRITTEN element's handle words under
        // `(mask >> tag) & 1`): the heap flag's 0 for a guarded element
        // skipped the release and every overwrite leaked the old word.
        const heapFlag = this.emitConstI32(this.elemMaskWord(elem, isHeapFlag), "elemHeap");
        emitCall(
          `rho_array_set${arrayElemSuffix(elem)}`,
          [...args.map((a) => a.index), heapFlag.index],
          [undefined, undefined, this.f32ArgConv(elem)],
          undefined,
          expr.span,
        );
        return;
      }
      case "array_set_unchecked": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const ubSetU = unboxedArrayElem(elem);
        if (ubSetU !== undefined) {
          emitCall(
            unboxedHelperName("set", ubSetU.layout, true),
            args.map((a) => a.index),
            [undefined, undefined, undefined],
            undefined,
            expr.span,
            true,
          );
          return;
        }
        // The same mask law array_set spells (the `_unchecked` twin shares
        // the body).
        const heapFlag = this.emitConstI32(this.elemMaskWord(elem, isHeapFlag), "elemHeap");
        emitCall(
          `rho_array_set${arrayElemSuffix(elem)}_unchecked`,
          [...args.map((a) => a.index), heapFlag.index],
          [undefined, undefined, this.f32ArgConv(elem)],
          undefined,
          expr.span,
        );
        return;
      }
      case "fixarr_toArray": {
        // `arr.toArray()`: the explicit, copying escape hatch to a heap
        // `Array[T]` — exactly ONE allocation (`rho_array_new`), then N
        // `push`es in element order. The shape is the heap ARRAY LITERAL's
        // own (allocate empty, then one append per element): rc-insert's
        // borrowed-call rewrite recognizes that shape (`loadLocal` feeding a
        // collection builtin), len grows 0..N inside the preallocated
        // starter, and the appends cannot grow the array a second time —
        // the element is a scalar (value-struct elements are refused at the
        // checker), so N elements always fit the growth law the literal
        // rides. Every element reads member-wise out of the receiver's
        // group; the result array is owned by the destination like any heap
        // value.
        const recvType = expr.callee.kind === "FieldExpr" ? this.typeOf((expr.callee as FieldExpr).object) : ({ kind: "error" } as RhoType);
        const elem = info.typeArgs?.[0] ?? ({ kind: "error" } as RhoType);
        const argLocals = evalArgs();
        const recv = argLocals[0];
        if (dst === undefined || dst.wasm === "none" || recv === undefined) {
          if (recv === undefined && !isFixArray(recvType)) return;
          // receiverless or discarded: nothing left to emit
          return;
        }
        const recvFix = isFixArray(recvType) ? recvType : undefined;
        if (recvFix === undefined) return;
        const fa = recvFix.def.fixArray;
        const recvDef = recvFix.def;
        // The destination array: fresh and empty, elements appended below.
        // The element is non-heap (the eligibility law), so the tag rides
        // the shared array-tag decision (the packed tags for `byte` and the
        // half floats, the wide tag for the 8-byte slots).
        const tag = this.emitConstI32(arrayElemTag(elem, false), "toArrayTag");
        this.emitLiteralCall(dst, `rho_array_new${arrayElemSuffix(elem)}`, [tag.index]);
        // The per-push receiver rides the RESULT ARRAY's type — never the
        // receiver's own. A fixed array is an inline GROUP, and a group-typed
        // temp fed the heap array's reference would put the RC dup's tee on
        // the group's first member slot (an f32/i32 word), an invalid module.
        // The array type is the heap pointer the pushes read.
        const arrType: RhoType = { kind: "array", elem };
        const all = valueStructMembers(recvDef);
        for (let i = 0; i < fa.n; i++) {
          const span = valueStructFieldSpan(recvDef, String(i));
          if (span === undefined || span.count === 0) continue; // zero-width element
          const piece = this.newTemp(elem, `toArray.${i}`);
          for (let k = 0; k < span.count; k++) {
            const m = all[span.start + k]!;
            this.emit({
              k: "groupGet",
              dst: piece.index,
              src: recv.index,
              member: span.start + k,
              wasm: m.wasm,
              ...(span.count > 1 ? { dstMember: k } : {}),
            });
          }
          // The receiver read rides the same loadLocal shape an `a.push(v)`
          // call produces (see lowerArrayLit) so rc-insert folds the appends
          // the same way it folds a literal's.
          const recvArg = this.newTemp(arrType, "toArrayRecv");
          this.emit({ k: "loadLocal", dst: recvArg.index, src: dst.index, wasm: wasmOf(arrType) as WasmVal });
          this.emitLiteralCall(
            undefined,
            `rho_array_push${arrayElemSuffix(elem)}`,
            [recvArg.index, piece.index],
            [undefined, this.f32ArgConv(elem)],
          );
        }
        return;
      }
      case "array_len": {
        // The refined rest parameter IS the view: its length is the view's
        // own word, read member-wise — no array header call.
        if (info.isMethod && expr.callee.kind === "FieldExpr") {
          const recvType = this.typeOf((expr.callee as FieldExpr).object);
          if (recvType.kind === "struct" && recvType.def.slice !== undefined) {
            const view = this.evalToTemp((expr.callee as FieldExpr).object, "restView");
            if (view !== undefined) {
              const len = dst !== undefined && dst.wasm !== "none" ? dst : this.newTemp(I32_TYPE, "restLen");
              this.emit({ k: "groupGet", dst: len.index, src: view.index, member: 2, wasm: "i32" });
              return;
            }
          }
        }
        const args = evalArgs();
        emitCall("rho_array_len", args.map((a) => a.index));
        return;
      }
      // `a.insert(at, v)`: push first (the growth law, at most one
      // allocation, both spellings' element law), then slide the tail up one
      // slot back-to-front, then write the value into `at`. The final store
      // carries the bounds law: an index outside 0..len traps with the
      // element access record (kind 1, the staged site) — `at == len`
      // appends without entering the slide; the record's length word is the
      // post-push length the failed store saw. A discarded receiver still
      // mutates: the work is in the calls, not the result.
      case "array_insert": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const a = args[0]!;
        const at = args[1]!;
        const v = args[2]!;
        // push(a, dup v): the value's first copy rides the append.
        const pushRecv = this.newTemp(a.type, "insertRecv");
        this.emit({ k: "loadLocal", dst: pushRecv.index, src: a.index, wasm: "i32" });
        const pushVal = this.newTemp(elem ?? BOOL_TYPE, "insertPushVal");
        if (pushVal.wasm !== "none") {
          this.emit({ k: "loadLocal", dst: pushVal.index, src: v.index, wasm: wasmOf(elem ?? BOOL_TYPE) as WasmVal });
        }
        const ubIns = unboxedArrayElem(elem);
        emitCall(
          ubIns !== undefined ? unboxedHelperName("push", ubIns.layout, false) : `rho_array_push${arrayElemSuffix(elem)}`,
          [pushRecv.index, pushVal.index],
          ubIns !== undefined ? [undefined, undefined] : [undefined, this.f32ArgConv(elem)],
        );
        // The new length, read once; the slide cursor runs from len-1 down
        // to at+1 moving each element up one slot.
        const len = this.newTemp(I32_TYPE, "insertLen");
        const lenArg = this.newTemp(a.type, "insertLenArg");
        this.emit({ k: "loadLocal", dst: lenArg.index, src: a.index, wasm: "i32" });
        this.emit({ k: "call", dst: len.index, func: "rho_array_len", args: [lenArg.index] });
        const one = this.emitConstI32(1, "insertOne");
        const cursor = this.newTemp(I32_TYPE, "insertI");
        this.emit({ k: "binop", dst: cursor.index, op: "sub", wasm: "i32", lhs: len.index, rhs: one.index });
        const condTemp = this.newTemp(BOOL_TYPE, "insertCond");
        const condInstrs: IrInstr[] = [];
        this.intoList(condInstrs, () => {
          const l = this.newTemp(I32_TYPE, "insertCmpL");
          this.emit({ k: "loadLocal", dst: l.index, src: cursor.index, wasm: "i32" });
          this.emit({ k: "binop", dst: condTemp.index, op: "gt", wasm: "i32", lhs: l.index, rhs: at.index });
        });
        const bodyInstrs: IrInstr[] = [];
        this.intoList(bodyInstrs, () => {
          // a[i] = a[i - 1]
          const prevIdx = this.newTemp(I32_TYPE, "insertPrev");
          this.emit({ k: "binop", dst: prevIdx.index, op: "sub", wasm: "i32", lhs: cursor.index, rhs: one.index });
          const moved = this.emitMethodElemRead(a, prevIdx, elem, "insertMove");
          this.emitMethodElemWrite(a, cursor, moved, elem, "insertStore");
          const next = this.newTemp(I32_TYPE, "insertNext");
          this.emit({ k: "binop", dst: next.index, op: "sub", wasm: "i32", lhs: cursor.index, rhs: one.index });
          this.emit({ k: "storeLocal", dst: cursor.index, src: next.index, wasm: "i32" });
        });
        this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
        // a[at] = dup v
        const storeVal = this.newTemp(elem ?? BOOL_TYPE, "insertStoreVal");
        if (storeVal.wasm !== "none") {
          this.emit({ k: "loadLocal", dst: storeVal.index, src: v.index, wasm: wasmOf(elem ?? BOOL_TYPE) as WasmVal });
        }
        this.emitMethodElemWrite(a, at, storeVal, elem, "insertPlace");
        return;
      }
      // `a.removeAt(at) -> T`: the element comes out first (`get` — the OOB
      // law lives here: any index outside 0..len-1 traps with the element
      // access record, empty array included), the tail slides down one slot,
      // and the final pop retires the duplicated last slot — its returned
      // element is discarded, which drops it (a heap tail dies, its surviving
      // copy keeps the array's own reference). pop's own empty law is this
      // shape at `at == len-1`; the record spells the index the call named.
      case "array_remove_at": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const a = args[0]!;
        const at = args[1]!;
        const out = dst !== undefined && dst.wasm !== "none" ? dst : this.newTemp(elem ?? BOOL_TYPE, "removeOut");
        const taken = this.emitMethodElemRead(a, at, elem, "removeTake");
        if (taken !== undefined) {
          this.emit({ k: "storeLocal", dst: out.index, src: taken.index, wasm: wasmOf(elem ?? BOOL_TYPE) as WasmVal });
        }
        // Slide a[i] = a[i+1] for i in at..len-2.
        const len = this.newTemp(I32_TYPE, "removeLen");
        const lenArg = this.newTemp(a.type, "removeLenArg");
        this.emit({ k: "loadLocal", dst: lenArg.index, src: a.index, wasm: "i32" });
        this.emit({ k: "call", dst: len.index, func: "rho_array_len", args: [lenArg.index] });
        const one = this.emitConstI32(1, "removeOne");
        const bound = this.newTemp(I32_TYPE, "removeBound");
        this.emit({ k: "binop", dst: bound.index, op: "sub", wasm: "i32", lhs: len.index, rhs: one.index });
        const cursor = this.newTemp(I32_TYPE, "removeI");
        this.emit({ k: "loadLocal", dst: cursor.index, src: at.index, wasm: "i32" });
        const condTemp = this.newTemp(BOOL_TYPE, "removeCond");
        const condInstrs: IrInstr[] = [];
        this.intoList(condInstrs, () => {
          const l = this.newTemp(I32_TYPE, "removeCmpL");
          this.emit({ k: "loadLocal", dst: l.index, src: cursor.index, wasm: "i32" });
          const r = this.newTemp(I32_TYPE, "removeCmpR");
          this.emit({ k: "loadLocal", dst: r.index, src: bound.index, wasm: "i32" });
          this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: l.index, rhs: r.index });
        });
        const bodyInstrs: IrInstr[] = [];
        this.intoList(bodyInstrs, () => {
          const nextIdx = this.newTemp(I32_TYPE, "removeNextIdx");
          this.emit({ k: "binop", dst: nextIdx.index, op: "add", wasm: "i32", lhs: cursor.index, rhs: one.index });
          const moved = this.emitMethodElemRead(a, nextIdx, elem, "removeMove");
          this.emitMethodElemWrite(a, cursor, moved, elem, "removeStore");
          const step = this.newTemp(I32_TYPE, "removeStep");
          this.emit({ k: "binop", dst: step.index, op: "add", wasm: "i32", lhs: cursor.index, rhs: one.index });
          this.emit({ k: "storeLocal", dst: cursor.index, src: step.index, wasm: "i32" });
        });
        this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
        // The duplicated tail slot comes off; its element is discarded into
        // a scratch the RC pass drops (a destination-less call would strand
        // the returned heap element — a discarded rho statement lowers via
        // evalToTemp, and this internal pop follows that law). The scratch
        // cannot be the method's own result local: it already holds the
        // taken element.
        const popRecv = this.newTemp(a.type, "removePopRecv");
        this.emit({ k: "loadLocal", dst: popRecv.index, src: a.index, wasm: "i32" });
        const popped = this.newTemp(elem ?? BOOL_TYPE, "removePopDiscard");
        const popCall: IrInstr =
          popped.wasm !== "none"
            ? {
                k: "call",
                dst: popped.index,
                func: this.unboxedPopName(elem) ?? `rho_array_pop${arrayElemSuffix(elem)}`,
                args: this.unboxedPopArgs(elem, popRecv.index),
                resultConv: this.f32ResultConv(elem),
                span: expr.span,
              }
            : { k: "call", func: this.unboxedPopName(elem) ?? `rho_array_pop${arrayElemSuffix(elem)}`, args: this.unboxedPopArgs(elem, popRecv.index), span: expr.span };
        this.emit(popCall);
        return;
      }
      // `a.contains(v) -> bool`: one linear walk, the equality walk's own
      // per-element compare (`emitElemEqCompare`), stopping at the first
      // hit. The searched value arrives as one owned temp; every iteration
      // compares a fresh copy of it (the loadLocal-feeding-a-call idiom the
      // RC pass dups).
      case "array_contains": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const a = args[0]!;
        const v = args[1]!;
        const result = dst !== undefined && dst.wasm !== "none" ? dst : this.newTemp(BOOL_TYPE, "containsRes");
        this.emitSearchLoop(a, v, elem, result, "containsHit", true);
        return;
      }
      // `a.indexOf(v) -> i32`: the same walk carrying the cursor — -1 when
      // nothing hit, the first matching index otherwise.
      case "array_indexOf": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const a = args[0]!;
        const v = args[1]!;
        const result = dst !== undefined && dst.wasm !== "none" ? dst : this.newTemp(I32_TYPE, "indexOfRes");
        this.emitSearchLoop(a, v, elem, result, "indexOfHit", false);
        return;
      }
      // `a.first()` / `a.last() -> Option[T]`: None for an empty array,
      // Some(element) otherwise — the element read with the ordinary get
      // law (last reads len-1). The destination pre-declares (the lowerTry
      // law): a heap Option written only on the Some arm would otherwise be
      // homed to that arm's frame and dropped before the caller reads it.
      case "array_first":
      case "array_last": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const a = args[0]!;
        const opt = info.optionType!;
        const isLast = info.kind === "array_last";
        if (dst === undefined || dst.wasm === "none") {
          // Discarded answer: the read is pure; nothing to emit beyond the
          // already-evaluated temps (the RC pass releases them).
          return;
        }
        this.emit({ k: "declareLocal", local: dst.index });
        const len = this.newTemp(I32_TYPE, "endLen");
        const lenArg = this.newTemp(a.type, "endLenArg");
        this.emit({ k: "loadLocal", dst: lenArg.index, src: a.index, wasm: "i32" });
        this.emit({ k: "call", dst: len.index, func: "rho_array_len", args: [lenArg.index] });
        const zero = this.emitConstI32(0, "endZero");
        const isEmpty = this.newTemp(BOOL_TYPE, "endIsEmpty");
        this.emit({ k: "binop", dst: isEmpty.index, op: "eq", wasm: "i32", lhs: len.index, rhs: zero.index });
        const thenList: IrInstr[] = [];
        this.intoList(thenList, () => {
          // Both arms build through emitAllocEnum, so an INLINE Option
          // assembles its group and a boxed one allocates — one construction
          // law for both layouts.
          this.emitAllocEnum({ def: opt.def, variantIndex: 1, payloadTypes: [] }, dst, []);
        });
        const elseList: IrInstr[] = [];
        this.intoList(elseList, () => {
          // The index: 0 for first, len-1 for last.
          let idx: IrLocal;
          if (isLast) {
            const one = this.emitConstI32(1, "endOne");
            idx = this.newTemp(I32_TYPE, "endIdx");
            this.emit({ k: "binop", dst: idx.index, op: "sub", wasm: "i32", lhs: len.index, rhs: one.index });
          } else {
            idx = this.emitConstI32(0, "endIdx");
          }
          const elemLocal = this.emitMethodElemRead(a, idx, elem, "endElem");
          this.emitAllocEnum(
            { def: opt.def, variantIndex: 0, payloadTypes: [opt.def.variants[0]!.slots[0]!.type] },
            dst,
            elemLocal !== undefined ? [elemLocal] : [],
          );
        });
        this.emit({ k: "if", cond: isEmpty.index, then: thenList, else: elseList });
        return;
      }
      // `a.clear()`: pop until empty — every element comes out through the
      // pop law (a heap element's returned copy is discarded, which drops
      // it; the array's own slot refs go with it), leaving len 0 with the
      // capacity kept.
      case "array_clear": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const a = args[0]!;
        const zero = this.emitConstI32(0, "clearZero");
        const condTemp = this.newTemp(BOOL_TYPE, "clearCond");
        const condInstrs: IrInstr[] = [];
        this.intoList(condInstrs, () => {
          const lenArg = this.newTemp(a.type, "clearLenArg");
          this.emit({ k: "loadLocal", dst: lenArg.index, src: a.index, wasm: "i32" });
          const len = this.newTemp(I32_TYPE, "clearLen");
          this.emit({ k: "call", dst: len.index, func: "rho_array_len", args: [lenArg.index] });
          this.emit({ k: "binop", dst: condTemp.index, op: "gt", wasm: "i32", lhs: len.index, rhs: zero.index });
        });
        const bodyInstrs: IrInstr[] = [];
        this.intoList(bodyInstrs, () => {
          const popRecv = this.newTemp(a.type, "clearPopRecv");
          this.emit({ k: "loadLocal", dst: popRecv.index, src: a.index, wasm: "i32" });
          // Each popped element lands in a per-iteration scratch the RC pass
          // drops when the iteration ends (a destination-less call would
          // strand a heap element).
          const popped = this.newTemp(elem ?? BOOL_TYPE, "clearPopDiscard");
          const popCall: IrInstr =
            popped.wasm !== "none"
              ? {
                  k: "call",
                  dst: popped.index,
                  func: this.unboxedPopName(elem) ?? `rho_array_pop${arrayElemSuffix(elem)}`,
                  args: this.unboxedPopArgs(elem, popRecv.index),
                  resultConv: this.f32ResultConv(elem),
                  span: expr.span,
                }
              : { k: "call", func: this.unboxedPopName(elem) ?? `rho_array_pop${arrayElemSuffix(elem)}`, args: this.unboxedPopArgs(elem, popRecv.index), span: expr.span };
          this.emit(popCall);
        });
        this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
        return;
      }
      // `a.truncate(n)`: keep the first n elements, drop the rest — n
      // clamped into 0..len (the std clamp law: fill/retain/slice), so the
      // call never traps and never grows. The pops ride pop's own law, so a
      // heap tail dies element-wise exactly as clear's does.
      case "array_truncate": {
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const a = args[0]!;
        const n = args[1]!;
        const zero = this.emitConstI32(0, "truncZero");
        const lenArg = this.newTemp(a.type, "truncLenArg");
        this.emit({ k: "loadLocal", dst: lenArg.index, src: a.index, wasm: "i32" });
        const len = this.newTemp(I32_TYPE, "truncLen");
        this.emit({ k: "call", dst: len.index, func: "rho_array_len", args: [lenArg.index] });
        // keep = n < 0 ? 0 : (n > len ? len : n)
        const keep = this.newTemp(I32_TYPE, "truncKeep");
        const negCond = this.newTemp(BOOL_TYPE, "truncNeg");
        this.emit({ k: "binop", dst: negCond.index, op: "lt", wasm: "i32", lhs: n.index, rhs: zero.index });
        const overCond = this.newTemp(BOOL_TYPE, "truncOver");
        this.emit({ k: "binop", dst: overCond.index, op: "gt", wasm: "i32", lhs: n.index, rhs: len.index });
        const keepThen: IrInstr[] = [];
        this.intoList(keepThen, () => this.emit({ k: "loadLocal", dst: keep.index, src: zero.index, wasm: "i32" }));
        const keepElse: IrInstr[] = [];
        this.intoList(keepElse, () => {
          const keepInner: IrInstr[] = [];
          this.intoList(keepInner, () => this.emit({ k: "loadLocal", dst: keep.index, src: len.index, wasm: "i32" }));
          const keepInnerElse: IrInstr[] = [];
          this.intoList(keepInnerElse, () => this.emit({ k: "loadLocal", dst: keep.index, src: n.index, wasm: "i32" }));
          this.emit({ k: "if", cond: overCond.index, then: keepInner, else: keepInnerElse });
        });
        this.emit({ k: "if", cond: negCond.index, then: keepThen, else: keepElse });
        const condTemp = this.newTemp(BOOL_TYPE, "truncCond");
        const condInstrs: IrInstr[] = [];
        this.intoList(condInstrs, () => {
          const lenNowArg = this.newTemp(a.type, "truncLenNowArg");
          this.emit({ k: "loadLocal", dst: lenNowArg.index, src: a.index, wasm: "i32" });
          const lenNow = this.newTemp(I32_TYPE, "truncLenNow");
          this.emit({ k: "call", dst: lenNow.index, func: "rho_array_len", args: [lenNowArg.index] });
          this.emit({ k: "binop", dst: condTemp.index, op: "gt", wasm: "i32", lhs: lenNow.index, rhs: keep.index });
        });
        const bodyInstrs: IrInstr[] = [];
        this.intoList(bodyInstrs, () => {
          const popRecv = this.newTemp(a.type, "truncPopRecv");
          this.emit({ k: "loadLocal", dst: popRecv.index, src: a.index, wasm: "i32" });
          // Per-iteration scratch, dropped by the RC pass like clear's.
          const popped = this.newTemp(elem ?? BOOL_TYPE, "truncPopDiscard");
          const popCall: IrInstr =
            popped.wasm !== "none"
              ? {
                  k: "call",
                  dst: popped.index,
                  func: this.unboxedPopName(elem) ?? `rho_array_pop${arrayElemSuffix(elem)}`,
                  args: this.unboxedPopArgs(elem, popRecv.index),
                  resultConv: this.f32ResultConv(elem),
                  span: expr.span,
                }
              : { k: "call", func: this.unboxedPopName(elem) ?? `rho_array_pop${arrayElemSuffix(elem)}`, args: this.unboxedPopArgs(elem, popRecv.index), span: expr.span };
          this.emit(popCall);
        });
        this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
        return;
      }
      case "slice_len": {
        // The slice's own length: its third word, a plain group read — no
        // runtime call, no RC traffic.
        const args = evalArgs();
        const recv = args[0]!;
        if (dst !== undefined && dst.wasm !== "none") {
          this.emit({ k: "groupGet", dst: dst.index, src: recv.index, member: 2, wasm: "i32" });
        }
        return;
      }
      case "slice_get_unchecked": {
        // The explicit hatch: no view check — the owner array's header stays
        // the truth about the region (documented contract). The borrowed
        // receiver leaves the view's words and the owner's refcount alone:
        // the calls spell `borrowRecv` exactly as the indexed access does,
        // because the owner word is a groupGet temp here — no loadLocal
        // sandwich for rc-insert to cancel — and an unmarked receiver makes
        // every call drop the owner, freeing it mid-loop (observed live: a
        // 16-slot fill loop scribbled the freed block's link byte over slot
        // 0).
        const args = evalArgs();
        const recv = args[0]!;
        const idx = args[1]!;
        const elem = info.typeArgs?.[0] ?? ({ kind: "error" } as RhoType);
        const { owner, addr } = this.emitSliceAccessParts(recv, idx, expr.span, false);
        if (isByteType(elem)) {
          const call: IrInstr =
            dst !== undefined && dst.wasm !== "none"
              ? { k: "call", dst: dst.index, func: "rho_bytes_get_unchecked", args: [owner.index, addr.index], borrowRecv: true, span: expr.span }
              : { k: "call", func: "rho_bytes_get_unchecked", args: [owner.index, addr.index], borrowRecv: true, span: expr.span };
          this.emit(call);
        } else {
          const ubSg = unboxedArrayElem(elem);
          if (ubSg !== undefined) {
            const tagSg = this.emitConstI32(ubSg.structTypeId, "elemTag");
            const callU: IrInstr =
              dst !== undefined && dst.wasm !== "none"
                ? { k: "call", dst: dst.index, func: unboxedHelperName("get", ubSg.layout, true), args: [owner.index, addr.index, tagSg.index], borrowRecv: true, span: expr.span }
                : { k: "call", func: unboxedHelperName("get", ubSg.layout, true), args: [owner.index, addr.index, tagSg.index], borrowRecv: true, span: expr.span };
            this.emit(callU);
            return;
          }
          // The guarded mask law (the checked get spells it at array_get).
          const heapFlag = this.emitConstI32(guardedGroupElemMask(elem) ?? (isHeap(elem) ? 1 : 0), "elemHeap");
          // A group element rides the borrowed twin (`_unchecked_b`): the
          // view's owner word is a lent reference, so the owned body's
          // release would free the array under the live view.
          const groupSlice = groupArrayLayout(elem) !== undefined;
          const readName = `rho_array_get${arrayElemSuffix(elem)}_unchecked${groupSlice ? "_b" : ""}`;
          const call: IrInstr =
            dst !== undefined && dst.wasm !== "none"
              ? { k: "call", dst: dst.index, func: readName, args: [owner.index, addr.index, heapFlag.index], borrowRecv: true, resultConv: this.f32ResultConv(elem), span: expr.span }
              : { k: "call", func: readName, args: [owner.index, addr.index, heapFlag.index], borrowRecv: true, resultConv: this.f32ResultConv(elem), span: expr.span };
          this.emit(call);
        }
        return;
      }
      case "slice_set_unchecked": {
        const args = evalArgs();
        const recv = args[0]!;
        const idx = args[1]!;
        const value = args[2]!;
        const elem = info.typeArgs?.[0] ?? ({ kind: "error" } as RhoType);
        const { owner, addr } = this.emitSliceAccessParts(recv, idx, expr.span, false);
        if (isByteType(elem)) {
          this.emit({ k: "call", func: "rho_bytes_set_unchecked", args: [owner.index, addr.index, value.index], borrowRecv: true, span: expr.span });
        } else {
          const ubSs = unboxedArrayElem(elem);
          if (ubSs !== undefined) {
            this.emit({ k: "call", func: unboxedHelperName("set", ubSs.layout, true), args: [owner.index, addr.index, value.index], borrowRecv: true, span: expr.span });
            return;
          }
          // The same guarded mask law (the set body releases the
          // overwritten element's handle words under the element tag's
          // guard; the heap flag's 0 for a guarded element skipped the
          // release and every overwrite leaked the old word).
          const heapFlag = this.emitConstI32(guardedGroupElemMask(elem) ?? (isHeap(elem) ? 1 : 0), "elemHeap");
          // A group element rides the borrowed set twin: the view's owner
          // word is a lent reference, and the owned body's release would
          // free the array behind the view.
          const groupSlice = groupArrayLayout(elem) !== undefined;
          this.emit({
            k: "call",
            func: `rho_array_set${arrayElemSuffix(elem)}_unchecked${groupSlice ? "_b" : ""}`,
            args: [owner.index, addr.index, value.index, heapFlag.index],
            argConv: [undefined, undefined, this.f32ArgConv(elem)],
            borrowRecv: true,
            span: expr.span,
          });
        }
        return;
      }
    }
  }

  lowerBuiltinBytes(
    expr: CallExpr,
    info: BuiltinCallInfo,
    dst: IrLocal | undefined,
    evalArgs: () => IrLocal[],
    emitCall: (func: string, args: number[], argConv?: (IrArgConv | undefined)[], resultConv?: IrArgConv, span?: Span, borrowRecv?: boolean) => void,
    isHeapFlag: (t: RhoType | undefined) => number,
  ): void {
    switch (info.kind) {
      case "bytes_new": {
        emitCall("rho_bytes_new", []);
        return;
      }
      case "bytes_new_cap": {
        // Bytes.new(n): the preallocating constructor — len 0, capacity at
        // least n (the runtime clamps to the same 8-byte starter the plain
        // form uses, so the growth law and the free-list behavior are the
        // plain form's own).
        const args = evalArgs();
        emitCall("rho_bytes_new_cap", [args[0]!.index]);
        return;
      }
      case "bytes_new_fill": {
        // Bytes.new(count, fill): a length-`count` buffer whose every byte
        // is `fill` — the bulk-fill helper's one `memory.fill` over the
        // exact allocation. A negative count is a LENGTH (not the one-arg
        // form's capacity hint): the guard traps with the located record
        // before the fill evaluates. Written-order evaluation, count first.
        const count = this.evalToTemp(expr.args[0]!, "bfill.count");
        if (count === undefined) return;
        this.emitNegativeCountGuard(count, expr.span);
        const value = this.evalToTemp(expr.args[1]!, "bfill.value");
        emitCall("__rho_bytes_fill_new", [value?.index ?? this.emitZeroOf("i32", "bfill.zero").index, count.index]);
        return;
      }
      case "bytes_push": {
        const args = evalArgs();
        emitCall("rho_bytes_push", args.map((a) => a.index));
        return;
      }
      case "bytes_get": {
        const args = evalArgs();
        emitCall("rho_bytes_get", args.map((a) => a.index), undefined, undefined, expr.span);
        return;
      }
      case "bytes_get_unchecked": {
        const args = evalArgs();
        emitCall("rho_bytes_get_unchecked", args.map((a) => a.index), undefined, undefined, expr.span);
        return;
      }
      case "bytes_set": {
        const args = evalArgs();
        emitCall("rho_bytes_set", args.map((a) => a.index), undefined, undefined, expr.span);
        return;
      }
      case "bytes_set_unchecked": {
        // Explicit escape hatch: identical lowering to `set`, but the emitted
        // store performs no bounds check — out-of-range is undefined. The
        // `_b` suffix rc-insert adds keeps its usual place after `_unchecked`.
        const args = evalArgs();
        emitCall("rho_bytes_set_unchecked", args.map((a) => a.index), undefined, undefined, expr.span);
        return;
      }
      case "bytes_len": {
        const args = evalArgs();
        emitCall("rho_bytes_len", args.map((a) => a.index));
        return;
      }
    }
  }

  lowerBuiltinMaps(
    expr: CallExpr,
    info: BuiltinCallInfo,
    dst: IrLocal | undefined,
    evalArgs: () => IrLocal[],
    emitCall: (func: string, args: number[], argConv?: (IrArgConv | undefined)[], resultConv?: IrArgConv, span?: Span, borrowRecv?: boolean) => void,
    keyMode: (t: RhoType | undefined) => number,
    isHeapFlag: (t: RhoType | undefined) => number,
    compositeKeyFlag: (t: RhoType | undefined) => number,
    stagedCompositeKey: (keyType: RhoType | undefined, keyTemp: IrLocal | undefined, label: string) => { key: IrLocal; kh: KeyHelperSet } | undefined,
    stagedKeyHashEq: (staged: { key: IrLocal; kh: KeyHelperSet }, label: string) => { h: IrLocal; eq: IrLocal },
    stagedKeyClone: (staged: { key: IrLocal; kh: KeyHelperSet }, label: string) => IrLocal,
    emitKeyArgs: (keyType: RhoType | undefined, keyLocal: IrLocal) => { args: number[]; conv: (IrArgConv | undefined)[] },
  ): void {
    switch (info.kind) {
      case "map_new": {
        const kHeap = compositeKeyFlag(info.typeArgs?.[0]);
        const vHeap = isHeapFlag(info.typeArgs?.[1]);
        const tagVal =
          kHeap && vHeap
            ? MAP_KVHEAP_TYPE_TAG
            : kHeap
              ? MAP_KHEAP_TYPE_TAG
              : vHeap
                ? MAP_VHEAP_TYPE_TAG
                : MAP_TYPE_TAG;
        const tag = this.emitConstI32(tagVal, "mapTag");
        // The value width decides the table's slot layout; the initial slot
        // array must match (see rho_map_new8 / HT_SLOT_SIZE8). The layout is
        // the same for i64 and f64 values, so the plain `8` body serves both.
        emitCall(`rho_map_new${wideSlotSuffix(info.typeArgs?.[1])}`, [tag.index]);
        return;
      }
      case "map_new_cap": {
        // Map.new(n): the capacity hint — the table pre-sizes to the next
        // power of two at or above the hint (the runtime clamps to the same
        // 8-slot starter the plain form allocates), so building a known-size
        // map skips the doubling chain. The growth law below the hint is the
        // plain form's own.
        const args = evalArgs();
        const kHeap = compositeKeyFlag(info.typeArgs?.[0]);
        const vHeap = isHeapFlag(info.typeArgs?.[1]);
        const tagVal =
          kHeap && vHeap
            ? MAP_KVHEAP_TYPE_TAG
            : kHeap
              ? MAP_KHEAP_TYPE_TAG
              : vHeap
                ? MAP_VHEAP_TYPE_TAG
                : MAP_TYPE_TAG;
        const tag = this.emitConstI32(tagVal, "mapTag");
        emitCall(`rho_map_new_cap${wideSlotSuffix(info.typeArgs?.[1])}`, [tag.index, args[0]!.index]);
        return;
      }
      case "map_set": {
        const args = evalArgs();
        // args = [m, k, v]; a unit value evaluates to no temp, store a dummy 0.
        // A composite key stages first — the deep copy the table will own,
        // the cached hash, the eq closure — then rides the `_c` variant as
        // one heap pointer (see emitCompositeMapSetBody's contract).
        const staged = stagedCompositeKey(info.typeArgs?.[0], args[1], "mapSet");
        if (staged !== undefined) {
          const value = args[2] ?? this.emitConstI32(0, "unitVal");
          const vHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[1]), "vHeap");
          const clone = stagedKeyClone(staged, "mapSet");
          const { h, eq } = stagedKeyHashEq(staged, "mapSet");
          emitCall(
            `rho_map_set${mapValueSuffix(info.typeArgs?.[1])}_c`,
            [args[0]!.index, clone.index, h.index, eq.index, value.index, vHeap.index],
            [undefined, undefined, undefined, undefined, this.f32ArgConv(info.typeArgs?.[1]), undefined],
            undefined,
            // The mutating calls carry their site: the emitter stages it, and
            // the helper records it in the table's modSite word — a Map/Set
            // iteration trap names this line.
            expr.span,
          );
          return;
        }
        const key = emitKeyArgs(info.typeArgs?.[0], args[1]!);
        const value = args[2] ?? this.emitConstI32(0, "unitVal");
        const kStr = this.emitConstI32(keyMode(info.typeArgs?.[0]), "kStr");
        const kHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[0]), "kHeap");
        const vHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[1]), "vHeap");
        emitCall(
          `rho_map_set${mapValueSuffix(info.typeArgs?.[1])}`,
          [args[0]!.index, ...key.args, value.index, kStr.index, kHeap.index, vHeap.index],
          [undefined, ...key.conv, this.f32ArgConv(info.typeArgs?.[1]), undefined, undefined, undefined, undefined],
          undefined,
          // The mutating calls carry their site: the emitter stages it, and
          // the helper records it in the table's modSite word — a Map/Set
          // iteration trap names this line.
          expr.span,
        );
        return;
      }
      case "map_get": {
        const args = evalArgs();
        const opt = info.optionType!;
        const staged = stagedCompositeKey(info.typeArgs?.[0], args[1], "mapGet");
        if (staged !== undefined) {
          const { h, eq } = stagedKeyHashEq(staged, "mapGet");
          // An INLINE result Option takes the flat `_co` flavor — the
          // (tag, value) pair lands in the destination group's own locals,
          // exactly like the primitive-key path's `_o`.
          if (opt.def.inline === true) {
            emitCall(
              `rho_map_get${mapValueSuffix(info.typeArgs?.[1])}_co`,
              [args[0]!.index, staged.key.index, h.index, eq.index],
              undefined,
              this.f32ResultConv(info.typeArgs?.[1]),
              expr.span,
            );
            return;
          }
          const vHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[1]), "vHeap");
          const optTypeId = this.emitConstI32(opt.def.typeId, "optTypeId");
          const optSize = this.emitConstI32(opt.def.size, "optSize");
          emitCall(
            `rho_map_get${mapValueSuffix(info.typeArgs?.[1])}_c`,
            [args[0]!.index, staged.key.index, h.index, eq.index, vHeap.index, optTypeId.index, optSize.index],
          );
          return;
        }
        const key = emitKeyArgs(info.typeArgs?.[0], args[1]!);
        const kStr = this.emitConstI32(keyMode(info.typeArgs?.[0]), "kStr");
        const kHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[0]), "kHeap");
        const vHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[1]), "vHeap");
        // The INLINE Option flavor: the (tag, value) pair lands in the
        // destination group's own locals — no object build, no optTypeId/
        // optSize pair, no vHeap flag (an inline payload is a scalar).
        if (opt.def.inline === true) {
          emitCall(
            `rho_map_get${mapValueSuffix(info.typeArgs?.[1])}_o`,
            [args[0]!.index, ...key.args, kStr.index, kHeap.index],
            [undefined, ...key.conv, undefined, undefined],
            this.f32ResultConv(info.typeArgs?.[1]),
            expr.span,
          );
          return;
        }
        const optTypeId = this.emitConstI32(opt.def.typeId, "optTypeId");
        const optSize = this.emitConstI32(opt.def.size, "optSize");
        emitCall(
          `rho_map_get${mapValueSuffix(info.typeArgs?.[1])}`,
          [
            args[0]!.index,
            ...key.args,
            kStr.index,
            kHeap.index,
            vHeap.index,
            optTypeId.index,
            optSize.index,
          ],
          [undefined, ...key.conv, undefined, undefined, undefined, undefined, undefined],
        );
        return;
      }
      case "map_get_or": {
        // getOr's lowering is get's lookup plus unwrapOr's branch, and it
        // composes the two proven shapes rather than inventing a third:
        // rho_map_get builds the Option temp (the same call, the same
        // receiver law — rc-insert's borrowed rewrite applies unchanged),
        // then the tag test answers the payload copy on Some and the
        // fallback copy on None. The three arguments evaluate eagerly —
        // evalArgs below, the language's one argument law, so the fallback
        // is materialized before the branch even on a hit. Both arms only
        // copy: the temp Option dies at scope end on both paths and the
        // receiver keeps its value exactly like `get` does. An INLINE
        // Option composes the same two shapes over the flat (tag, value)
        // lookup flavor — the temp is a group, the tag test reads member 0.
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        const opt = info.optionType!;
        const staged = stagedCompositeKey(info.typeArgs?.[0], args[1], "getOr");
        const optTemp = this.newTemp(opt, "getOrOpt");
        if (staged !== undefined) {
          // A composite key stages the stored-key clone, the walk hash and
          // the eq closure; the `_c` body answers a boxed Option that the
          // shared unwrapOr branch below unwraps. An INLINE result Option
          // takes the flat `_co` flavor instead — the (tag, value) pair
          // fills the group's own locals, and the shared unwrapOr branch
          // reads member 0 the same way it does on the `_o` path.
          const { h, eq } = stagedKeyHashEq(staged, "getOr");
          if (opt.def.inline === true) {
            this.emit({
              k: "call",
              dst: optTemp.index,
              func: `rho_map_get${mapValueSuffix(info.typeArgs?.[1])}_co`,
              args: [args[0]!.index, staged.key.index, h.index, eq.index],
              ...(this.f32ResultConv(info.typeArgs?.[1]) !== undefined
                ? { resultConv: this.f32ResultConv(info.typeArgs?.[1]) }
                : {}),
            });
          } else {
            const vHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[1]), "vHeap");
            const optTypeId = this.emitConstI32(opt.def.typeId, "optTypeId");
            const optSize = this.emitConstI32(opt.def.size, "optSize");
            this.emit({
              k: "call",
              dst: optTemp.index,
              func: `rho_map_get${mapValueSuffix(info.typeArgs?.[1])}_c`,
              args: [args[0]!.index, staged.key.index, h.index, eq.index, vHeap.index, optTypeId.index, optSize.index],
            });
          }
        } else {
          const key = emitKeyArgs(info.typeArgs?.[0], args[1]!);
          const kStr = this.emitConstI32(keyMode(info.typeArgs?.[0]), "kStr");
          const kHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[0]), "kHeap");
          const vHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[1]), "vHeap");
          if (opt.def.inline === true) {
            const inlineConv =
              key.conv.some((c) => c !== undefined)
                ? [undefined, ...key.conv, undefined, undefined]
                : undefined;
            this.emit({
              k: "call",
              dst: optTemp.index,
              func: `rho_map_get${mapValueSuffix(info.typeArgs?.[1])}_o`,
              args: [args[0]!.index, ...key.args, kStr.index, kHeap.index],
              ...(inlineConv !== undefined ? { argConv: inlineConv } : {}),
              ...(this.f32ResultConv(info.typeArgs?.[1]) !== undefined
                ? { resultConv: this.f32ResultConv(info.typeArgs?.[1]) }
                : {}),
            });
          } else {
            const optTypeId = this.emitConstI32(opt.def.typeId, "optTypeId");
            const optSize = this.emitConstI32(opt.def.size, "optSize");
            const argConv =
              key.conv.some((c) => c !== undefined)
                ? [undefined, ...key.conv, undefined, undefined, undefined, undefined, undefined]
                : undefined;
            this.emit({
              k: "call",
              dst: optTemp.index,
              func: `rho_map_get${mapValueSuffix(info.typeArgs?.[1])}`,
              args: [
                args[0]!.index,
                ...key.args,
                kStr.index,
                kHeap.index,
                vHeap.index,
                optTypeId.index,
                optSize.index,
              ],
              ...(argConv !== undefined ? { argConv } : {}),
            });
          }
        }
        // unwrapOr's branch: variant 0 carries the payload on Option.
        const tag = this.newTemp(I32_TYPE, "getOrTag");
        this.emit({ k: "enumTag", dst: tag.index, local: optTemp.index });
        const zero = this.emitConstI32(0, "getOrWant");
        const carrying = this.newTemp(I32_TYPE, "getOrCarrying");
        this.emit({ k: "binop", dst: carrying.index, op: "eq", wasm: "i32", lhs: tag.index, rhs: zero.index });
        const carryingSlot = opt.def.variants[0]!.slots[0]!;
        // The destination homes before the branch (the `?` law): a heap
        // answer written on one arm only stays balanced.
        this.emit({ k: "declareLocal", local: dst.index });
        const carryingList: IrInstr[] = [];
        this.intoList(carryingList, () => {
          this.emit({
            k: "loadPayload",
            dst: dst.index,
            local: optTemp.index,
            slot: 0,
            offset: carryingSlot.offset,
            wasm: wasmOf(carryingSlot.type) as WasmVal,
            heap: carryingSlot.heap,
          });
        });
        const absentList: IrInstr[] = [];
        this.intoList(absentList, () => {
          // The fallback keeps its own reference (evalArgs moved it into a
          // temp); the copy into dst leaves that temp to the RC pass.
          this.emit({ k: "loadLocal", dst: dst.index, src: args[2]!.index, wasm: args[2]!.wasm as WasmVal });
        });
        this.emit({ k: "if", cond: carrying.index, then: carryingList, else: absentList });
        return;
      }
      case "map_get_or_init": {
        // getOrInit's lowering is get's lookup, then — on the None arm only —
        // the zero-parameter closure's call plus the set that stores its
        // answer under the key. The closure object itself is materialized
        // eagerly (evalArgs below — one allocation, no call), so a hit pays
        // the object but never runs the body: the lazy law is about the
        // CALL, not the closure value. The storing set is the same runtime
        // call `set` lowers to (an existing key replaces in place, a new one
        // inserts), and it carries this site so the iteration trap names the
        // mutation line. RC: the receiver and a heap key are dup'd up front
        // — the get consumes its own copies, the miss arm's set consumes the
        // others — and a heap build result is dup'd before the set, so the
        // destination keeps the reference it answers with.
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        const opt = info.optionType!;
        const keyType = info.typeArgs?.[0];
        const valType = info.typeArgs?.[1];
        // The receiver rides twice (get, then the miss arm's set): one dup
        // up front, consumed by the set on the miss arm alone (the Some arm
        // leaves it owned — a "maybe" the frame-end drop disposes of).
        const mForSet = this.newTemp(args[0]!.type, "getOrInit.m2");
        this.emit({ k: "dup", dst: mForSet.index, src: args[0]!.index });
        // A heap key (string, Bytes) is the same story. A scalar key's two
        // words are plain copies — no dup, no RC. A composite key stages
        // once and both operations take their own dup'd reads of the
        // staging (the clone/hash/eq helpers' own law).
        const staged = stagedCompositeKey(keyType, args[1], "getOrInit");
        let keyForSet: IrLocal | undefined;
        let stagedForGet: IrLocal | undefined;
        if (staged !== undefined) {
          // The staged box feeds BOTH operations: the get consumes a dup,
          // the miss arm's clone/hash/eq helpers take their own dup'd reads
          // of the staging (whose law keeps it live for them).
          stagedForGet = this.newTemp(staged.key.type, "getOrInit.keyGet");
          this.emit({ k: "dup", dst: stagedForGet.index, src: staged.key.index });
        } else if (keyType !== undefined && isHeap(keyType)) {
          keyForSet = this.newTemp(args[1]!.type, "getOrInit.key2");
          this.emit({ k: "dup", dst: keyForSet.index, src: args[1]!.index });
        }
        const optTemp = this.newTemp(opt, "getOrInitOpt");
        if (staged !== undefined) {
          const { h, eq } = stagedKeyHashEq(staged, "getOrInit");
          if (opt.def.inline === true) {
            this.emit({
              k: "call",
              dst: optTemp.index,
              func: `rho_map_get${mapValueSuffix(valType)}_co`,
              args: [args[0]!.index, stagedForGet!.index, h.index, eq.index],
              ...(this.f32ResultConv(valType) !== undefined
                ? { resultConv: this.f32ResultConv(valType) }
                : {}),
            });
          } else {
            const vHeap = this.emitConstI32(isHeapFlag(valType), "vHeap");
            const optTypeId = this.emitConstI32(opt.def.typeId, "optTypeId");
            const optSize = this.emitConstI32(opt.def.size, "optSize");
            this.emit({
              k: "call",
              dst: optTemp.index,
              func: `rho_map_get${mapValueSuffix(valType)}_c`,
              args: [args[0]!.index, stagedForGet!.index, h.index, eq.index, vHeap.index, optTypeId.index, optSize.index],
            });
          }
        } else {
          const key = emitKeyArgs(keyType, args[1]!);
          const kStr = this.emitConstI32(keyMode(keyType), "kStr");
          const kHeap = this.emitConstI32(isHeapFlag(keyType), "kHeap");
          const vHeap = this.emitConstI32(isHeapFlag(valType), "vHeap");
          if (opt.def.inline === true) {
            const inlineConv =
              key.conv.some((c) => c !== undefined)
                ? [undefined, ...key.conv, undefined, undefined]
                : undefined;
            this.emit({
              k: "call",
              dst: optTemp.index,
              func: `rho_map_get${mapValueSuffix(valType)}_o`,
              args: [args[0]!.index, ...key.args, kStr.index, kHeap.index],
              ...(inlineConv !== undefined ? { argConv: inlineConv } : {}),
              ...(this.f32ResultConv(valType) !== undefined
                ? { resultConv: this.f32ResultConv(valType) }
                : {}),
            });
          } else {
            const optTypeId = this.emitConstI32(opt.def.typeId, "optTypeId");
            const optSize = this.emitConstI32(opt.def.size, "optSize");
            const argConv =
              key.conv.some((c) => c !== undefined)
                ? [undefined, ...key.conv, undefined, undefined, undefined, undefined, undefined]
                : undefined;
            this.emit({
              k: "call",
              dst: optTemp.index,
              func: `rho_map_get${mapValueSuffix(valType)}`,
              args: [
                args[0]!.index,
                ...key.args,
                kStr.index,
                kHeap.index,
                vHeap.index,
                optTypeId.index,
                optSize.index,
              ],
              ...(argConv !== undefined ? { argConv } : {}),
            });
          }
        }
        // The same tag test getOr runs: variant 0 carries the payload.
        const tag = this.newTemp(I32_TYPE, "getOrInitTag");
        this.emit({ k: "enumTag", dst: tag.index, local: optTemp.index });
        const zero = this.emitConstI32(0, "getOrInitWant");
        const carrying = this.newTemp(I32_TYPE, "getOrInitCarrying");
        this.emit({ k: "binop", dst: carrying.index, op: "eq", wasm: "i32", lhs: tag.index, rhs: zero.index });
        const carryingSlot = opt.def.variants[0]!.slots[0]!;
        // The destination homes before the branch (the `?` law).
        this.emit({ k: "declareLocal", local: dst.index });
        const carryingList: IrInstr[] = [];
        this.intoList(carryingList, () => {
          // The stored value answers; the closure object never runs.
          this.emit({
            k: "loadPayload",
            dst: dst.index,
            local: optTemp.index,
            slot: 0,
            offset: carryingSlot.offset,
            wasm: wasmOf(carryingSlot.type) as WasmVal,
            heap: carryingSlot.heap,
          });
        });
        const absentList: IrInstr[] = [];
        this.intoList(absentList, () => {
          // The build: the zero-parameter closure through its env slot, the
          // answer landing in dst (owned).
          const env = this.borrowedRead(args[2]!, "getOrInit.env");
          if (env === undefined) return; // ill-typed callee (compile already failed)
          this.emitCallIndirect(env, [], [], valType ?? I32_TYPE, dst, 0, undefined, true);
          // Store the built value under the key — the same call `set`
          // lowers to. A heap value dups first: dst keeps the reference it
          // answers with, the table takes its own.
          let setValue = dst;
          if (valType !== undefined && isHeap(valType)) {
            setValue = this.newTemp(valType, "getOrInit.val2");
            this.emit({ k: "dup", dst: setValue.index, src: dst.index });
          }
          if (staged !== undefined) {
            const vHeap = this.emitConstI32(isHeapFlag(valType), "vHeap");
            const clone = stagedKeyClone(staged, "getOrInit.set");
            const { h, eq } = stagedKeyHashEq(staged, "getOrInit.set");
            this.emit({
              k: "call",
              func: `rho_map_set${mapValueSuffix(valType)}_c`,
              args: [mForSet.index, clone.index, h.index, eq.index, setValue.index, vHeap.index],
              ...(this.f32ArgConv(valType) !== undefined
                ? { argConv: [undefined, undefined, undefined, undefined, this.f32ArgConv(valType), undefined] }
                : {}),
              span: expr.span,
            });
          } else {
            const key = emitKeyArgs(keyType, keyForSet ?? args[1]!);
            const kStr = this.emitConstI32(keyMode(keyType), "kStr");
            const kHeap = this.emitConstI32(isHeapFlag(keyType), "kHeap");
            const vHeap = this.emitConstI32(isHeapFlag(valType), "vHeap");
            this.emit({
              k: "call",
              func: `rho_map_set${mapValueSuffix(valType)}`,
              args: [mForSet.index, ...key.args, setValue.index, kStr.index, kHeap.index, vHeap.index],
              ...(key.conv.some((c) => c !== undefined) || this.f32ArgConv(valType) !== undefined
                ? { argConv: [undefined, ...key.conv, this.f32ArgConv(valType), undefined, undefined, undefined, undefined] }
                : {}),
              span: expr.span,
            });
          }
        });
        this.emit({ k: "if", cond: carrying.index, then: carryingList, else: absentList });
        return;
      }
      case "map_has": {
        const args = evalArgs();
        const staged = stagedCompositeKey(info.typeArgs?.[0], args[1], "mapHas");
        if (staged !== undefined) {
          const { h, eq } = stagedKeyHashEq(staged, "mapHas");
          // The value width decides the table's slot stride, so `has` probes
          // through the wide variant on Map[K, i64] and Map[K, f64] alike.
          emitCall(`rho_map_has${wideSlotSuffix(info.typeArgs?.[1])}_c`, [
            args[0]!.index,
            staged.key.index,
            h.index,
            eq.index,
          ]);
          return;
        }
        const key = emitKeyArgs(info.typeArgs?.[0], args[1]!);
        const kStr = this.emitConstI32(keyMode(info.typeArgs?.[0]), "kStr");
        const kHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[0]), "kHeap");
        // The value width decides the table's slot stride, so `has` probes
        // through the wide variant on Map[K, i64] and Map[K, f64] alike.
        emitCall(
          `rho_map_has${wideSlotSuffix(info.typeArgs?.[1])}`,
          [args[0]!.index, ...key.args, kStr.index, kHeap.index],
          [undefined, ...key.conv, undefined, undefined],
        );
        return;
      }
      case "map_remove": {
        const args = evalArgs();
        const staged = stagedCompositeKey(info.typeArgs?.[0], args[1], "mapRemove");
        if (staged !== undefined) {
          const vHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[1]), "vHeap");
          const { h, eq } = stagedKeyHashEq(staged, "mapRemove");
          emitCall(`rho_map_remove${wideSlotSuffix(info.typeArgs?.[1])}_c`, [
            args[0]!.index,
            staged.key.index,
            h.index,
            eq.index,
            vHeap.index,
          ]);
          return;
        }
        const key = emitKeyArgs(info.typeArgs?.[0], args[1]!);
        const kStr = this.emitConstI32(keyMode(info.typeArgs?.[0]), "kStr");
        const kHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[0]), "kHeap");
        const vHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[1]), "vHeap");
        emitCall(
          `rho_map_remove${wideSlotSuffix(info.typeArgs?.[1])}`,
          [args[0]!.index, ...key.args, kStr.index, kHeap.index, vHeap.index],
          [undefined, ...key.conv, undefined, undefined, undefined],
        );
        return;
      }
      case "map_len": {
        const args = evalArgs();
        emitCall("rho_map_len", args.map((a) => a.index));
        return;
      }
      case "map_keys":
      case "map_values": {
        // The runtime walks the live slots in slot order (hash-table order,
        // deliberately unspecified) and returns a fresh snapshot array; the
        // receiver is consumed like in every other rho_map_* helper.
        const args = evalArgs();
        const picked = info.kind === "map_keys" ? info.typeArgs?.[0] : info.typeArgs?.[1];
        const heapFlag = this.emitConstI32(isHeapFlag(picked), "snapHeap");
        const tag = this.emitConstI32(
          arrayElemTag(picked, isHeapFlag(picked) !== 0),
          "snapTag",
        );
        // Snapshot variant names compose two widths: the picked entry type
        // (suffix `8`/`8f` = i64/f64 entries pushed from the 8-byte key/value
        // field) and the map's value type (suffix `_v8` = the table itself
        // uses the 24-byte wide-value slot layout the walk must stride).
        emitCall(
          `${info.kind === "map_keys" ? "rho_map_keys" : "rho_map_values"}${slotSuffix(picked)}${
            wideSlotSuffix(info.typeArgs?.[1]) === "8" && info.kind === "map_keys" ? "_v8" : ""
          }`,
          [args[0]!.index, heapFlag.index, tag.index],
        );
        return;
      }
    }
  }

  lowerBuiltinSets(
    expr: CallExpr,
    info: BuiltinCallInfo,
    dst: IrLocal | undefined,
    evalArgs: () => IrLocal[],
    emitCall: (func: string, args: number[], argConv?: (IrArgConv | undefined)[], resultConv?: IrArgConv, span?: Span, borrowRecv?: boolean) => void,
    keyMode: (t: RhoType | undefined) => number,
    isHeapFlag: (t: RhoType | undefined) => number,
    compositeKeyFlag: (t: RhoType | undefined) => number,
    stagedCompositeKey: (keyType: RhoType | undefined, keyTemp: IrLocal | undefined, label: string) => { key: IrLocal; kh: KeyHelperSet } | undefined,
    stagedKeyHashEq: (staged: { key: IrLocal; kh: KeyHelperSet }, label: string) => { h: IrLocal; eq: IrLocal },
    stagedKeyClone: (staged: { key: IrLocal; kh: KeyHelperSet }, label: string) => IrLocal,
    emitKeyArgs: (keyType: RhoType | undefined, keyLocal: IrLocal) => { args: number[]; conv: (IrArgConv | undefined)[] },
  ): void {
    switch (info.kind) {
      case "set_new": {
        const elem = info.typeArgs?.[0];
        const tag = this.emitConstI32(compositeKeyFlag(elem) === 1 ? SET_HEAP_TYPE_TAG : SET_TYPE_TAG, "setTag");
        emitCall("rho_set_new", [tag.index]);
        return;
      }
      case "set_new_cap": {
        // Set.new(n): the same capacity hint as Map.new(n) — the table
        // pre-sizes, the add/dedup/growth laws stay the plain form's own.
        const args = evalArgs();
        const elem = info.typeArgs?.[0];
        const tag = this.emitConstI32(compositeKeyFlag(elem) === 1 ? SET_HEAP_TYPE_TAG : SET_TYPE_TAG, "setTag");
        emitCall("rho_set_new_cap", [tag.index, args[0]!.index]);
        return;
      }
      case "set_add": {
        const args = evalArgs();
        const staged = stagedCompositeKey(info.typeArgs?.[0], args[1], "setAdd");
        if (staged !== undefined) {
          const clone = stagedKeyClone(staged, "setAdd");
          const { h, eq } = stagedKeyHashEq(staged, "setAdd");
          emitCall("rho_set_add_c", [args[0]!.index, clone.index, h.index, eq.index], undefined, undefined, expr.span);
          return;
        }
        const elem = emitKeyArgs(info.typeArgs?.[0], args[1]!);
        const eStr = this.emitConstI32(keyMode(info.typeArgs?.[0]), "eStr");
        const eHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[0]), "eHeap");
        emitCall(
          "rho_set_add",
          [args[0]!.index, ...elem.args, eStr.index, eHeap.index],
          [undefined, ...elem.conv, undefined, undefined],
        );
        return;
      }
      case "set_has": {
        const args = evalArgs();
        const staged = stagedCompositeKey(info.typeArgs?.[0], args[1], "setHas");
        if (staged !== undefined) {
          const { h, eq } = stagedKeyHashEq(staged, "setHas");
          emitCall("rho_set_has_c", [args[0]!.index, staged.key.index, h.index, eq.index]);
          return;
        }
        const elem = emitKeyArgs(info.typeArgs?.[0], args[1]!);
        const eStr = this.emitConstI32(keyMode(info.typeArgs?.[0]), "eStr");
        const eHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[0]), "eHeap");
        emitCall(
          "rho_set_has",
          [args[0]!.index, ...elem.args, eStr.index, eHeap.index],
          [undefined, ...elem.conv, undefined, undefined],
        );
        return;
      }
      case "set_remove": {
        const args = evalArgs();
        const staged = stagedCompositeKey(info.typeArgs?.[0], args[1], "setRemove");
        if (staged !== undefined) {
          const { h, eq } = stagedKeyHashEq(staged, "setRemove");
          emitCall("rho_set_remove_c", [args[0]!.index, staged.key.index, h.index, eq.index]);
          return;
        }
        const elem = emitKeyArgs(info.typeArgs?.[0], args[1]!);
        const eStr = this.emitConstI32(keyMode(info.typeArgs?.[0]), "eStr");
        const eHeap = this.emitConstI32(isHeapFlag(info.typeArgs?.[0]), "eHeap");
        emitCall(
          "rho_set_remove",
          [args[0]!.index, ...elem.args, eStr.index, eHeap.index],
          [undefined, ...elem.conv, undefined, undefined],
        );
        return;
      }
      case "set_len": {
        const args = evalArgs();
        emitCall("rho_set_len", args.map((a) => a.index));
        return;
      }
      // The f32/f64 math intrinsics: each lowers to exactly one IR
      // unop/binop, which emits exactly one wasm instruction. The IR ops are
      // float-only (`fmin`/`fmax`/`copysign` and the rounding group), so the
      // wasm semantics carry over unchanged — see FloatMathOp in checker.ts
      // for the NaN/zero law each name pins.
    }
  }
};
}
