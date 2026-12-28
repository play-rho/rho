// The lowering pass, the for-loop family: slice/string/table/fixed-array/zip/iterator.

import {
  DestructurePattern,
  Expr,
  ForStmt,
} from "../ast.js";
import {
  IrArgConv,
  IrFieldInit,
  IrInstr,
  IrLocal,
  MAP_MUTATED_TRAP_MESSAGE,
  TRAP_KIND_MAP_MUTATED,
} from "../ir.js";
import type { Span } from "../span.js";
import {
  FIX_INDEX_SWITCH_MAX,
  RhoType,
  StructType,
  ValueStructMember,
  WasmVal,
  enumVariantIndex,
  groupTypeMembers,
  isFixArray,
  isHeap,
  isInlineEnum,
  isSlice,
  isValueStruct,
  valueStructFieldSpan,
  valueStructMembers,
  wasmOf,
} from "../types.js";
import type { ForIteratorRecord } from "../checker.js";
import { fixAccessAligned, fixArrayHelperName, fixSlotMembers, groupArrayLayout } from "../grouparray.js";
import { unboxedArrayElem, unboxedHelperName } from "./shared.js";
import {
  BOOL_TYPE,
  BYTE_TYPE,
  CHAR_TYPE,
  HT_OBJ_CAP,
  HT_OBJ_MOD,
  I32_TYPE,
  LabeledJumpSite,
  LoopCtx,
  STATIC_STRING_DATA_OFFSET,
  STR_OBJ_LEN,
  STRING_TYPE,
  arrayElemSuffix,
  fixArrayElementStride,
  isByteType,
  isUnitType,
  mapValueSuffix,
  slotSuffix,
} from "./shared.js";
import type { LowererCtor } from "./core.js";

export function WithLoops<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {

  /**
   * Desugar `for` into the existing while machinery. The iterable is evaluated
   * exactly once, at loop entry, into temps; the loop variable is re-bound at
   * the top of every iteration exactly like a `let` inside the loop body, so
   * the RC pass sees per-iteration ownership of heap elements.
   */
  /**
   * `for v in s` over a slice view: the ordinary index-loop shape — one
   * cursor 0..s.len (the window read once at entry, like every collection
   * loop's length), each element read through (owner, start + cursor) with
   * the view's own check and the existing unchecked helper. The check
   * region here is exactly the shape the range analysis's slice law deletes
   * (the cursor starts at 0, the bound is the view's own len word, and
   * every element read is the bare pre-step counter), so this loop runs
   * unchecked after elision; a store loop's compound sites keep the checks
   * the bulk fill/copy recognitions still refuse (their flat-body law
   * rejects the address shape). `for i, v in s` binds the cursor like the
   * array loop's index binding does; `for (a, b) in s` needs a tuple view,
   * which cannot exist (collection elements are refused), so the
   * destructure form reports through the checker's element law.
   */
  lowerForOverSlice(stmt: ForStmt, varType: RhoType): void {
    const iterable = stmt.iterable as { kind: "expr"; expr: Expr };
    const elemType = isSlice(varType) ? varType.def.slice.elem : varType;
    const bytesView = isByteType(elemType);
    const elemAccessSpan = iterable.expr.span;

    const seqTemp = this.evalToTemp(iterable.expr, "forSeq");
    if (seqTemp === undefined) return;

    // The window's length: the view's own word, read once at loop entry.
    const lenTemp = this.newTemp(I32_TYPE, "forLen");
    this.emit({ k: "groupGet", dst: lenTemp.index, src: seqTemp.index, member: 2, wasm: "i32" });

    const cursor = this.newTemp(I32_TYPE, "forIdx");
    this.emit({ k: "const", dst: cursor.index, wasm: "i32", value: 0 });

    const condTemp = this.newTemp(BOOL_TYPE, "forCond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const lhs = this.newTemp(I32_TYPE, "forCmpL");
      this.emit({ k: "loadLocal", dst: lhs.index, src: cursor.index, wasm: "i32" });
      const rhs = this.newTemp(I32_TYPE, "forCmpR");
      this.emit({ k: "loadLocal", dst: rhs.index, src: lenTemp.index, wasm: "i32" });
      this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: lhs.index, rhs: rhs.index });
    });

    const bodyInstrs: IrInstr[] = [];
    this.killFactsAssignedIn(stmt.body);
    // The field-path binder (lower/fieldbind.ts): the body's field-path
    // element accesses bind once into the preheader.
    this.bindLoopFieldPaths([iterable.expr], stmt.body);
    const ctx: LoopCtx = { kind: "forArray", cursor, node: stmt };
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);
    this.intoList(bodyInstrs, () => {
      const loopVar = this.makeLocal(elemType, stmt.name, false, false);
      // s[cursor]: the view's own check, then the unchecked read — the
      // returned element is owned by the loop variable until the iteration
      // ends (a heap element rides the helper's dup, exactly like a[i]).
      const { owner, addr } = this.emitSliceAccessParts(seqTemp!, cursor, elemAccessSpan, true);
      const elem = this.newTemp(elemType, "forElem");
      if (elem.wasm !== "none") {
        if (bytesView) {
          this.emit({
            k: "call",
            dst: elem.index,
            func: "rho_bytes_get_unchecked",
            args: [owner.index, addr.index],
            borrowRecv: true,
            span: elemAccessSpan,
          });
        } else {
          const heapFlag = this.emitConstI32(isHeap(elemType) ? 1 : 0, "forElemHeap");
          // A group element rides the get family's `_b` twin: the view's
          // owner word is a kept reference, and the owned body's release
          // freed the array under the live walk (the audit's finding).
          const groupElem = groupArrayLayout(elemType) !== undefined;
          const ubFor = unboxedArrayElem(elemType);
          if (ubFor !== undefined) {
            // The per-iteration read boxes (the `s` get, the owner word
            // borrowed): the loop variable owns a fresh struct each
            // iteration, dropped at its end — the same copy law the
            // value-struct loop variable's member-wise read keeps.
            const tagF = this.emitConstI32(ubFor.structTypeId, "forElemTag");
            this.emit({
              k: "call",
              dst: elem.index,
              func: unboxedHelperName("get", ubFor.layout, true),
              args: [owner.index, addr.index, tagF.index],
              borrowRecv: true,
              span: elemAccessSpan,
            });
          } else {
            this.emit({
              k: "call",
              dst: elem.index,
              func: `rho_array_get${arrayElemSuffix(elemType)}_unchecked${groupElem ? "_b" : ""}`,
              args: [owner.index, addr.index, heapFlag.index],
              borrowRecv: true,
              resultConv: this.f32ResultConv(elemType),
              span: elemAccessSpan,
            });
          }
        }
        this.emit({ k: "declareLocal", local: loopVar.index, init: elem.index });
      } else {
        this.emit({ k: "declareLocal", local: loopVar.index });
      }

      this.pushScope();
      if (stmt.destructure !== undefined) {
        this.declareDestructuredLoopVars(stmt.destructure, loopVar);
      } else {
        this.declareInScope(stmt.name, loopVar);
      }
      if (stmt.indexName !== undefined) {
        const indexLocal = this.makeLocal(I32_TYPE, stmt.indexName, false, false);
        const indexVal = this.newTemp(I32_TYPE, "forIndexVal");
        this.emit({ k: "loadLocal", dst: indexVal.index, src: cursor.index, wasm: "i32" });
        this.emit({ k: "declareLocal", local: indexLocal.index, init: indexVal.index });
        this.declareInScope(stmt.indexName, indexLocal);
      }
      this.loopStack.push(ctx);
      this.lowerStmtBlock(stmt.body);
      this.loopStack.pop();
      this.popScope();

      this.emitLoopJumpExits(stmt, ctx, jumpSites);
      this.emitForStep(ctx);
    });

    this.unregisterLabelFlags(stmt);
    this.unbindLoopFieldPaths();
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  lowerFor(stmt: ForStmt): void {
    const varType = this.check.forVarTypes.get(stmt) ?? { kind: "error" as const };
    const iterable = stmt.iterable;

    // `for a, b in xs, ys`: the two-sequence zip form rides its own lowering
    // — one shared ordinal, two sides keeping their single-sequence laws.
    if (stmt.second !== undefined) {
      this.lowerForZip(stmt);
      return;
    }

    // `for v in fixedArray`: the unrolled element sequence — the iterable
    // evaluates once into a group temp, then N straight-line copies of the
    // body follow, each binding the loop variable to one element (member
    // order, groupGet per copy). There is no loop to step and no bounds to
    // check: N is part of the type.
    if (iterable.kind === "expr") {
      const srcType = this.typeOf(iterable.expr);
      // `for v in it` over a user iterator (a type implementing the record's
      // Iterator trait): the checker's row keys the seventh for shape. The
      // builtin shapes never reach it (their element laws answer first and
      // record no row), so the record is the dispatch's whole law.
      const iterRec = this.check.forIterators.get(stmt);
      if (iterRec !== undefined) {
        this.lowerForOverIterator(stmt, iterRec);
        return;
      }
      if (isFixArray(srcType)) {
        this.lowerFixArrayFor(stmt, srcType);
        return;
      }
      if (isSlice(srcType)) {
        this.lowerForOverSlice(stmt, varType);
        return;
      }
      if (srcType.kind === "set") {
        this.lowerForOverTable(stmt, srcType.elem, undefined);
        return;
      }
      if (srcType.kind === "map") {
        this.lowerForOverTable(stmt, srcType.key, srcType.val);
        return;
      }
      if (srcType.kind === "prim" && srcType.name === "string") {
        this.lowerForOverString(stmt);
        return;
      }
      if (srcType.kind === "handle" && srcType.def.dynamic === true) {
        this.lowerForOverDynamic(stmt);
        return;
      }
    }

    if (iterable.kind === "range") {
      // ---- for v in a..b / a..=b ----
      // (An open form never lowers: the check refused the unset endpoint.)
      const startTemp = iterable.start !== undefined ? this.evalToTemp(iterable.start, "forStart") : undefined;
      const endTemp = iterable.end !== undefined ? this.evalToTemp(iterable.end, "forEnd") : undefined;
      const cursor = this.newTemp(varType, "forCtr");
      if (startTemp !== undefined) {
        this.emit({ k: "loadLocal", dst: cursor.index, src: startTemp.index, wasm: wasmOf(varType) as WasmVal });
      }

      const condTemp = this.newTemp(BOOL_TYPE, "forCond");
      const condInstrs: IrInstr[] = [];
      this.intoList(condInstrs, () => {
        const lhs = this.newTemp(varType, "forCmpL");
        this.emit({ k: "loadLocal", dst: lhs.index, src: cursor.index, wasm: cursor.wasm as WasmVal });
        const rhs = this.newTemp(varType, "forCmpR");
        if (endTemp !== undefined) {
          this.emit({ k: "loadLocal", dst: rhs.index, src: endTemp.index, wasm: endTemp.wasm as WasmVal });
        }
        this.emit({
          k: "binop",
          dst: condTemp.index,
          op: iterable.inclusive ? "le" : "lt",
          wasm: cursor.wasm === "none" ? "i32" : cursor.wasm,
          lhs: lhs.index,
          rhs: rhs.index,
        });
      });

      const bodyInstrs: IrInstr[] = [];
      // The body re-runs every iteration: assignments inside it are
      // loop-carried, so devirtualization facts die before the body lowers.
      this.killFactsAssignedIn(stmt.body);
      // The field-path binder: the range loop's body binds like a while's.
      // Unset endpoints refuse at the checker, so both are present in every
      // lowered loop; the filter only keeps the optional type honest.
      this.bindLoopFieldPaths(
        [iterable.start, iterable.end].filter((e) => e !== undefined),
        stmt.body,
      );
      const ctx: LoopCtx = {
        kind: "forRange",
        cursor,
        end: endTemp,
        inclusive: iterable.inclusive,
        node: stmt,
      };
      const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
      this.registerLabelFlags(stmt, jumpSites);
      this.intoList(bodyInstrs, () => {
        // Bind the loop variable from the counter, like `let v = ctr;`.
        const loopVar = this.makeLocal(varType, stmt.name, false, false);
        const value = this.newTemp(varType, "forVal");
        this.emit({ k: "loadLocal", dst: value.index, src: cursor.index, wasm: cursor.wasm as WasmVal });
        this.emit({ k: "declareLocal", local: loopVar.index, init: value.index });

        this.pushScope();
        this.declareInScope(stmt.name, loopVar);
        this.loopStack.push(ctx);
        this.lowerStmtBlock(stmt.body);
        this.loopStack.pop();
        this.popScope();

        this.emitLoopJumpExits(stmt, ctx, jumpSites);
        this.emitForStep(ctx);
      });

      this.unregisterLabelFlags(stmt);
      this.unbindLoopFieldPaths();
      this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
      return;
    }

    // Element accesses the loop itself performs (the implicit `seq[idx]` get)
    // carry the iterable's span, so a failing bounds check reports the loop.
    const elemAccessSpan = iterable.kind === "expr" ? iterable.expr.span : stmt.span;

    // ---- for v in array / bytes ----
    //
    // Every source lowers to the same index loop shape, so the RC pass and the
    // balance checker see one discipline for all of them:
    // - Array[T]: the array itself is the loop's sequence.
    // - Bytes: the buffer is read byte by byte (`rho_bytes_len` /
    //   `rho_bytes_get`); byte elements are unboxed, so no snapshot is needed.
    // The other collection sources have their own shapes: a Set/Map walks the
    // live table (lowerForOverTable — the fail-fast modification rule), and a
    // string decodes in place (lowerForOverString) — neither materializes a
    // snapshot any more.
    const srcType = this.typeOf(iterable.expr);
    let seqType: RhoType;
    let elemType: RhoType;
    let lenFunc: string;
    let getFunc: string;
    let getNeedsHeapFlag: boolean;
    if (srcType.kind === "bytes") {
      elemType = BYTE_TYPE;
      seqType = srcType;
      lenFunc = "rho_bytes_len";
      getFunc = "rho_bytes_get";
      getNeedsHeapFlag = false;
    } else {
      elemType = srcType.kind === "array" ? srcType.elem : varType;
      seqType = srcType;
      lenFunc = "rho_array_len";
      const ubLoop = unboxedArrayElem(elemType);
      if (ubLoop !== undefined) {
        // The per-iteration read boxes (the `s` get): the receiver rides a
        // borrowed read (the sequence temp keeps its own reference until the
        // loop's scope end), and the boxed twin's tag rides the call.
        getFunc = unboxedHelperName("get", ubLoop.layout, false);
        getNeedsHeapFlag = false;
      } else {
        getFunc = `rho_array_get${arrayElemSuffix(elemType)}`;
        getNeedsHeapFlag = true;
      }
    }

    const seqTemp = this.evalToTemp(iterable.expr, "forSeq");

    const cursor = this.newTemp(I32_TYPE, "forIdx");
    this.emit({ k: "const", dst: cursor.index, wasm: "i32", value: 0 });

    // Length is read once at loop entry; the dup keeps the sequence owned by
    // the enclosing scope for the element reads inside the body.
    let lenTemp: IrLocal | undefined;
    if (seqTemp !== undefined) {
      const lenArg = this.newTemp(seqType, "forLenArg");
      this.emit({ k: "loadLocal", dst: lenArg.index, src: seqTemp.index, wasm: "i32" });
      lenTemp = this.newTemp(I32_TYPE, "forLen");
      this.emit({ k: "call", dst: lenTemp.index, func: lenFunc, args: [lenArg.index] });
    }

    const condTemp = this.newTemp(BOOL_TYPE, "forCond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const lhs = this.newTemp(I32_TYPE, "forCmpL");
      this.emit({ k: "loadLocal", dst: lhs.index, src: cursor.index, wasm: "i32" });
      const rhs = this.newTemp(I32_TYPE, "forCmpR");
      if (lenTemp !== undefined) {
        this.emit({ k: "loadLocal", dst: rhs.index, src: lenTemp.index, wasm: "i32" });
      }
      this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: lhs.index, rhs: rhs.index });
    });

    const bodyInstrs: IrInstr[] = [];
    // The body re-runs every iteration: assignments inside it are
    // loop-carried, so devirtualization facts die before the body lowers.
    this.killFactsAssignedIn(stmt.body);
    // The field-path binder: the collection loop's body binds like a while's.
    this.bindLoopFieldPaths([iterable.expr], stmt.body);
    const ctx: LoopCtx = { kind: "forArray", cursor, node: stmt };
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);
    this.intoList(bodyInstrs, () => {
      const loopVar = this.makeLocal(elemType, stmt.name, false, false);
      if (seqTemp !== undefined) {
        // seq[idx]: the receiver is dup'd so the sequence stays owned by the
        // loop (the runtime drops its argument), and the returned element is
        // owned by the loop variable until the iteration ends.
        const recv = this.newTemp(seqType, "forSeqElem");
        this.emit({ k: "loadLocal", dst: recv.index, src: seqTemp.index, wasm: "i32" });
        const idxArg = this.newTemp(I32_TYPE, "forIdxArg");
        this.emit({ k: "loadLocal", dst: idxArg.index, src: cursor.index, wasm: "i32" });
        const elem = this.newTemp(elemType, "forElem");
        const ubLoopCall = unboxedArrayElem(elemType);
        if (ubLoopCall !== undefined) {
          const tagLoop = this.emitConstI32(ubLoopCall.structTypeId, "forElemTag");
          const loopCall: IrInstr =
            elem.wasm === "none"
              ? { k: "call", func: getFunc, args: [recv.index, idxArg.index, tagLoop.index], borrowRecv: true, span: elemAccessSpan }
              : { k: "call", dst: elem.index, func: getFunc, args: [recv.index, idxArg.index, tagLoop.index], borrowRecv: true, span: elemAccessSpan };
          this.emit(loopCall);
        } else if (elem.wasm === "none") {
          if (getNeedsHeapFlag) {
            const heapFlag = this.emitConstI32(isHeap(elemType) ? 1 : 0, "forElemHeap");
            this.emit({ k: "call", func: getFunc, args: [recv.index, idxArg.index, heapFlag.index], span: elemAccessSpan });
          } else {
            this.emit({ k: "call", func: getFunc, args: [recv.index, idxArg.index], span: elemAccessSpan });
          }
        } else if (getNeedsHeapFlag) {
          const heapFlag = this.emitConstI32(isHeap(elemType) ? 1 : 0, "forElemHeap");
          this.emit({
            k: "call",
            dst: elem.index,
            func: getFunc,
            args: [recv.index, idxArg.index, heapFlag.index],
            resultConv: this.f32ResultConv(elemType),
            span: elemAccessSpan,
          });
        } else {
          this.emit({
            k: "call",
            dst: elem.index,
            func: getFunc,
            args: [recv.index, idxArg.index],
            resultConv: this.f32ResultConv(elemType),
            span: elemAccessSpan,
          });
        }
        this.emit({ k: "declareLocal", local: loopVar.index, init: elem.index });
      } else {
        this.emit({ k: "declareLocal", local: loopVar.index });
      }

      this.pushScope();
      if (stmt.destructure !== undefined) {
        // `for (k, v) in ...`: read each binding out of the pair local, like a
        // destructuring `let` of the loop variable (heap elements load with a
        // fresh reference, so each binding owns its value for the iteration).
        this.declareDestructuredLoopVars(stmt.destructure, loopVar);
      } else {
        this.declareInScope(stmt.name, loopVar);
      }
      // `for i, v in items`: the iteration index rides the same cursor the
      // element reads use, so the binding is a per-iteration copy of it —
      // exactly the loop variable's own discipline, for an immutable i32.
      if (stmt.indexName !== undefined) {
        const indexLocal = this.makeLocal(I32_TYPE, stmt.indexName, false, false);
        const indexVal = this.newTemp(I32_TYPE, "forIndexVal");
        this.emit({ k: "loadLocal", dst: indexVal.index, src: cursor.index, wasm: "i32" });
        this.emit({ k: "declareLocal", local: indexLocal.index, init: indexVal.index });
        this.declareInScope(stmt.indexName, indexLocal);
      }
      this.loopStack.push(ctx);
      this.lowerStmtBlock(stmt.body);
      this.loopStack.pop();
      this.popScope();

      this.emitLoopJumpExits(stmt, ctx, jumpSites);
      this.emitForStep(ctx);
    });

    this.unregisterLabelFlags(stmt);
    this.unbindLoopFieldPaths();
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * `for c in s` over a string: decode in place. One cursor rides the BYTE
   * offsets (the byte length is read once at loop entry, like every
   * collection loop's window), and each iteration decodes ONE scalar through
   * `rho_str_decode_at` — the chars() decode law, one U+FFFD per byte that
   * cannot join a well-formed sequence — then advances the cursor by the
   * decoded step. No `Array[char]` is materialized: the loop walks the
   * string's own bytes, so a string loop allocates nothing. `for i, c in s`
   * binds the character ORDINAL (0, 1, 2, ... — the same numbers the old
   * snapshot positions were), not the byte offset; the ordinal counts yielded
   * characters, so a `continue` steps it like the loop variable's own
   * discipline.
   */
  /**
   * `for v in d` over a dynamic: the host iterable streams. The
   * loop binds the bridge's iterator once (`dynamic.iter`), then per
   * iteration pulls one step (`dynamic.next` — the {value, done} wrapper as
   * a fresh dynamic), ends on `dynamic.doneOf`, and binds the loop variable
   * from `dynamic.get(n, "value")` — the JS iterator protocol through the
   * same doors a written call takes, so the object table, the codec and
   * the drop walk see one discipline.
   */
  lowerForOverString(stmt: ForStmt): void {
    const iterable = stmt.iterable as { kind: "expr"; expr: Expr };
    const seqType = this.typeOf(iterable.expr);
    const seqTemp = this.evalToTemp(iterable.expr, "forSeq");
    if (seqTemp === undefined) return;

    // The byte length: the string's own word, read once at loop entry. A
    // string is immutable, so the window is exact for the whole walk.
    const lenTemp = this.newTemp(I32_TYPE, "forLen");
    this.emit({ k: "loadField", dst: lenTemp.index, local: seqTemp.index, offset: STR_OBJ_LEN, wasm: "i32", heap: false });

    const cursor = this.newTemp(I32_TYPE, "forByteIdx");
    this.emit({ k: "const", dst: cursor.index, wasm: "i32", value: 0 });

    // The element ordinal, only when the loop binds an index; the decoded
    // step local, written per iteration and consumed by emitForStep.
    const ordinal = stmt.indexName !== undefined ? this.newTemp(I32_TYPE, "forOrd") : undefined;
    if (ordinal !== undefined) {
      this.emit({ k: "const", dst: ordinal.index, wasm: "i32", value: 0 });
    }
    const stepLocal = this.newTemp(I32_TYPE, "forStep");

    const condTemp = this.newTemp(BOOL_TYPE, "forCond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const lhs = this.newTemp(I32_TYPE, "forCmpL");
      this.emit({ k: "loadLocal", dst: lhs.index, src: cursor.index, wasm: "i32" });
      const rhs = this.newTemp(I32_TYPE, "forCmpR");
      this.emit({ k: "loadLocal", dst: rhs.index, src: lenTemp.index, wasm: "i32" });
      this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: lhs.index, rhs: rhs.index });
    });

    const bodyInstrs: IrInstr[] = [];
    this.killFactsAssignedIn(stmt.body);
    // The field-path binder: the string loop's body binds like a while's.
    this.bindLoopFieldPaths([iterable.expr], stmt.body);
    const ctx: LoopCtx = { kind: "forString", cursor, stepLocal, ordinal, node: stmt };
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);
    this.intoList(bodyInstrs, () => {
      // Decode one scalar in place: one zero-allocation call, then the packed
      // answer comes apart — bits 0..20 the scalar, bits 21..23 the byte step.
      const recv = this.newTemp(seqType, "forSeqElem");
      this.emit({ k: "loadLocal", dst: recv.index, src: seqTemp.index, wasm: "i32" });
      const idxArg = this.newTemp(I32_TYPE, "forIdxArg");
      this.emit({ k: "loadLocal", dst: idxArg.index, src: cursor.index, wasm: "i32" });
      const packed = this.newTemp(I32_TYPE, "forDecoded");
      this.emit({ k: "call", dst: packed.index, func: "rho_str_decode_at", args: [recv.index, idxArg.index] });
      const cp = this.newTemp(I32_TYPE, "forCp");
      const cpMask = this.emitConstI32(0x1fffff, "forCpMask");
      this.emit({ k: "binop", dst: cp.index, op: "and", wasm: "i32", lhs: packed.index, rhs: cpMask.index });
      const step = this.newTemp(I32_TYPE, "forStepVal");
      const stepShift = this.emitConstI32(21, "forStepShift");
      this.emit({ k: "binop", dst: step.index, op: "shr_u", wasm: "i32", lhs: packed.index, rhs: stepShift.index });
      this.emit({ k: "storeLocal", dst: stepLocal.index, src: step.index, wasm: "i32" });

      // The loop variable owns the scalar for the iteration (char is a
      // scalar: the binding is a plain copy, no RC traffic).
      const loopVar = this.makeLocal(CHAR_TYPE, stmt.name, false, false);
      this.emit({ k: "declareLocal", local: loopVar.index, init: cp.index });

      this.pushScope();
      this.declareInScope(stmt.name, loopVar);
      if (stmt.indexName !== undefined && ordinal !== undefined) {
        const indexLocal = this.makeLocal(I32_TYPE, stmt.indexName, false, false);
        const indexVal = this.newTemp(I32_TYPE, "forIndexVal");
        this.emit({ k: "loadLocal", dst: indexVal.index, src: ordinal.index, wasm: "i32" });
        this.emit({ k: "declareLocal", local: indexLocal.index, init: indexVal.index });
        this.declareInScope(stmt.indexName, indexLocal);
      }
      this.loopStack.push(ctx);
      this.lowerStmtBlock(stmt.body);
      this.loopStack.pop();
      this.popScope();

      this.emitLoopJumpExits(stmt, ctx, jumpSites);
      this.emitForStep(ctx);
    });

    this.unregisterLabelFlags(stmt);
    this.unbindLoopFieldPaths();
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * `for x in set` / `for (k, v) in m`: walk the table's slots DIRECTLY —
   * no snapshot array, no fresh pair objects per entry up front. The loop
   * records the table's modification counter at entry and, at the top of
   * every iteration, compares it against the counter's current word BEFORE
   * any slot read: a `set`/`add`/`remove` on the same table bumped it, and
   * the loop traps (the fail-fast Java rule, TRAP_KIND_MAP_MUTATED) with a
   * record whose offset names the mutation site (the table's modSite word,
   * staged by the mutating call), `index`/`length` the recorded generation
   * and the counter the check read. An add of an element the set already
   * holds, a removal of an absent key and every read bump nothing, so they
   * never trip the loop. The check keeps the table frozen for the walk —
   * cap, data and the slot fields stay exactly what entry read — so the
   * iteration order is the slot order (hash-table order, deliberately
   * unspecified), the same order the old snapshots had and `keys()`/
   * `values()` still have.
   *
   * Shapes per source:
   * - Set: the element rides the key field; `rho_ht_key` returns it owned
   *   (a narrow heap element dup'd inside, the table keeps its own), the
   *   loop variable binds it for the iteration. Zero allocation.
   * - Map, flat `(k, v)` / `(k, _)` pattern: each binding reads its own
   *   field directly (wildcards read nothing) — zero allocation.
   * - Map, whole-pair `kv` or a nested pattern: the pair is the loop
   *   variable's value, and a pair is a heap tuple, so each iteration
   *   allocates exactly the one pair the binding owns (the iteration-end
   *   drop releases it) — no entry-sized array up front any more.
   *
   * `for i, v` binds the element ORDINAL (the count of yielded elements —
   * the same numbers the old snapshot positions had), not the slot index.
   */
  /**
   * `for v in d` over a dynamic: the host iterable streams —
   * the JS iterator protocol through the bridge's own doors, the same
   * doors a written call takes, so the object table, the codec and the
   * drop walk see one discipline. The shape is the read-ahead walk:
   *
   *   it   = dynamic__iter(d)      — bound once, before the loop
   *   n    = dynamic__next(it)     — the { value, done } wrapper, a fresh
   *                                  dynamic per step
   *   done = dynamic__doneOf(n)
   *   while !done:
   *     v = dynamic__get(n, "value") — the element as a fresh dynamic
   *     body
   *     n = dynamic__next(it); done = dynamic__doneOf(n)   (the step)
   *
   * The disposal walk the loop-carried slots ride: `it` and the first `n`
   * home in the function frame (the RC pass releases them at frame exit;
   * every door call borrows its receiver, so nothing consumes them
   * mid-loop), the per-step `n` re-bind drops the previous wrapper through
   * the RC reinit law, and the per-iteration element homes in the loop
   * frame (one iteration-end drop, like a Map loop's pair). The element
   * stays opaque — the loop variable is a `dynamic` the body reads through
   * the surface's own doors.
   */
  lowerForOverDynamic(stmt: ForStmt): void {
    const iterable = stmt.iterable as { kind: "expr"; expr: Expr };
    const seqType = this.typeOf(iterable.expr);
    const seqTemp = this.evalToTemp(iterable.expr, "forSeq");
    if (seqTemp === undefined) return;

    // The iterator: one bridge call, the receiver borrowed (a host value
    // is never consumed by a door).
    const itTemp = this.newTemp(seqType, "forIter");
    this.emit({ k: "call", dst: itTemp.index, func: "dynamic__iter", args: [seqTemp.index], borrowArgs: true, span: iterable.expr.span });

    // The first step, run BEFORE the loop so the condition reads a flag:
    // the wrapper (loop-carried, re-bound per step) and the scalar done.
    const wrapper = this.newTemp(seqType, "forStepWrap");
    this.emit({ k: "call", dst: wrapper.index, func: "dynamic__next", args: [itTemp.index], borrowArgs: true, span: iterable.expr.span });
    const doneLocal = this.newTemp(BOOL_TYPE, "forDone");
    this.emit({ k: "call", dst: doneLocal.index, func: "dynamic__doneOf", args: [wrapper.index], borrowArgs: true, span: iterable.expr.span });

    const condTemp = this.newTemp(BOOL_TYPE, "forCond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      // continue while NOT done: (done == 0)
      const lhs = this.newTemp(I32_TYPE, "forDoneL");
      this.emit({ k: "loadLocal", dst: lhs.index, src: doneLocal.index, wasm: "i32" });
      const zero = this.emitConstI32(0, "forDoneZero");
      this.emit({ k: "binop", dst: condTemp.index, op: "eq", wasm: "i32", lhs: lhs.index, rhs: zero.index });
    });

    const bodyInstrs: IrInstr[] = [];
    this.killFactsAssignedIn(stmt.body);
    // The field-path binder: the dynamic loop's body binds like a while's.
    this.bindLoopFieldPaths([iterable.expr], stmt.body);
    const ctx: LoopCtx = { kind: "forDynamic", iterator: itTemp, stepWrap: wrapper, doneLocal, node: stmt };
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);
    this.intoList(bodyInstrs, () => {
      // v = dynamic__get(n, "value"): the element as a fresh dynamic. The
      // key temp is the loop body's own (a static string, homed in the
      // loop frame — one iteration-end release, borrowed by the door).
      const recv = this.newTemp(seqType, "forStepWrapRead");
      this.emit({ k: "loadLocal", dst: recv.index, src: wrapper.index, wasm: "i32" });
      const keyTemp = this.newTemp(STRING_TYPE, "forValueKey");
      const entry = this.addString("value");
      this.emit({ k: "loadStaticString", dst: keyTemp.index, dataOffset: entry.offset, len: entry.len });
      const elem = this.newTemp(seqType, "forElem");
      this.emit({ k: "call", dst: elem.index, func: "dynamic__get", args: [recv.index, keyTemp.index], borrowArgs: true, span: iterable.expr.span });

      // The loop variable owns the element for the iteration (a dynamic
      // binding, per-iteration like a Map loop's pair).
      const loopVar = this.makeLocal(seqType, stmt.name, false, false);
      this.emit({ k: "declareLocal", local: loopVar.index, init: elem.index });

      this.pushScope();
      this.declareInScope(stmt.name, loopVar);
      this.loopStack.push(ctx);
      this.lowerStmtBlock(stmt.body);
      this.loopStack.pop();
      this.popScope();

      this.emitLoopJumpExits(stmt, ctx, jumpSites);
      this.emitForStep(ctx);
    });

    this.unregisterLabelFlags(stmt);
    this.unbindLoopFieldPaths();
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * `for v in it` over a user iterator (a struct or enum whose type
   * implements the record's Iterator trait — `spec/internals/numeric-surface.md`
   * section 12): the seventh for shape, the `while let` form the trait's law
   * names. The iterable evaluates exactly once (the header law) into the
   * loop's own `mut` iterator binding — the value the loop owns and every
   * pull advances. `next` is pulled ONCE BEFORE the loop so the condition
   * reads the answer's tag (the shape forDynamic and the spelled `while let`
   * share — the call never moves into the condition, which would pull twice
   * per iteration), the condition compares the tag against the Option's own
   * `None` index, the body binds the loop variable from the Some payload
   * (fresh per iteration — a heap payload rides the read's dup, the
   * per-iteration ownership the RC pass keeps), and every path back to the
   * loop head — natural fall-through and `continue` alike — re-pulls through
   * emitForStep, re-binding the answer in place (the RC reinit law drops the
   * previous answer). The iterator local's RC home sits before the while
   * (dropped once at the block's exit; a `break` lands inside the block, so
   * the drop still runs), the exact home the dynamic walk's bridge rides.
   * The pull's receiver follows the iterator's own kind — see
   * emitIteratorNext. No new IR instruction kind: the loop is the while
   * machinery, the tag compare and the payload read the match dispatch and
   * the Option methods already emit.
   */
  lowerForOverIterator(stmt: ForStmt, rec: ForIteratorRecord): void {
    const iterable = stmt.iterable as { kind: "expr"; expr: Expr };
    const iterType = this.typeOf(iterable.expr);
    const optType = rec.optionType;
    const itemType = rec.itemType;

    // The loop's iterator binding: the iterable's value, owned by the loop's
    // scope from here to the block's exit.
    const itLocal = this.evalToTemp(iterable.expr, "forIter");
    if (itLocal === undefined) return;

    // The tag law derives from the Option's own variants, never a constant:
    // the condition continues while the tag is not `None`'s index, and the
    // body reads `Some`'s first payload slot. The checker's record verified
    // the Option shape (the requirement-agreement law answers an
    // `Option[Item]`), so the narrowing is the record's own guarantee.
    if (optType.kind !== "enum") return;
    const opt = optType;
    const noneIndex = enumVariantIndex(opt.def, "None");
    const someIndex = enumVariantIndex(opt.def, "Some");
    if (noneIndex < 0 || someIndex < 0) return;
    const someSlot = opt.def.variants[someIndex]!.slots[0]!;

    // The range value's walk (the compiler-provided `Range`): the
    // walk-entry invariants check here, at the header's own spelling — the
    // loop's iterator is the loop's private copy, so one check covers the
    // whole walk (the record's trap rows: unset endpoints, step zero, step
    // i32's minimum).
    if (this.check.isRangeType(iterType)) {
      this.emitRangeWalkInvariantCheck(itLocal, iterable.expr.span);
    }

    // The first pull, BEFORE the loop (the condition reads a tag).
    const stepOpt = this.newTemp(optType, "forStepOpt");
    this.emitIteratorNext(itLocal, stepOpt, rec.nextMangled, iterType, iterable.expr.span);

    const condTemp = this.newTemp(BOOL_TYPE, "forCond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const tag = this.newTemp(I32_TYPE, "forTag");
      this.emit({ k: "enumTag", dst: tag.index, local: stepOpt.index });
      const noneConst = this.emitConstI32(noneIndex, "forNoneTag");
      this.emit({
        k: "binop",
        dst: condTemp.index,
        op: "ne",
        wasm: "i32",
        lhs: tag.index,
        rhs: noneConst.index,
      });
    });

    const bodyInstrs: IrInstr[] = [];
    // The body re-runs every iteration: assignments inside it are
    // loop-carried, so devirtualization facts die before the body lowers.
    this.killFactsAssignedIn(stmt.body);
    // The field-path binder: the iterator loop's body binds like a while's.
    this.bindLoopFieldPaths([iterable.expr], stmt.body);
    const ctx: LoopCtx = {
      kind: "forIterator",
      iterator: itLocal,
      stepOpt,
      nextMangled: rec.nextMangled,
      node: stmt,
    };
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);
    this.intoList(bodyInstrs, () => {
      // v = the Some payload: a fresh binding per iteration, exactly the
      // match dispatch's payload read (a heap payload dups at the read, so
      // the loop variable owns the round's value alone).
      const loopVar = this.makeLocal(itemType, stmt.name, false, false);
      if (loopVar.wasm !== "none") {
        const payload = this.newTemp(itemType, "forElem");
        this.emit({
          k: "loadPayload",
          dst: payload.index,
          local: stepOpt.index,
          slot: 0,
          offset: someSlot.offset,
          wasm: wasmOf(itemType) as WasmVal,
          heap: isHeap(itemType),
        });
        this.emit({ k: "declareLocal", local: loopVar.index, init: payload.index });
      } else {
        this.emit({ k: "declareLocal", local: loopVar.index });
      }

      this.pushScope();
      // A tuple Item destructures like every form's pair bind: the pattern's
      // names declare over the whole-tuple binding (the array loop's shape),
      // and the plain name binds alone.
      if (stmt.destructure !== undefined) {
        this.declareDestructuredLoopVars(stmt.destructure, loopVar);
      } else {
        this.declareInScope(stmt.name, loopVar);
      }
      this.loopStack.push(ctx);
      this.lowerStmtBlock(stmt.body);
      this.loopStack.pop();
      this.popScope();

      this.emitLoopJumpExits(stmt, ctx, jumpSites);
      this.emitForStep(ctx);
    });

    this.unregisterLabelFlags(stmt);
    this.unbindLoopFieldPaths();
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * One `next` pull on the loop's iterator binding, dst collecting the
   * `Option[Item]` answer. The receiver shape follows the iterator's own
   * kind, the two shapes the mut-self law already keeps:
   * - a heap struct/enum borrows: the receiver rides one borrowed read into
   *   a temp and the call flags `borrowRecv` — zero RC operations at the
   *   site, the callee never drops the receiver, the binding stays fully
   *   usable (evalBorrowedReceiver's plain-binding shape);
   * - a value struct (or inline enum) rides the group ABI field-wise, the
   *   shape lowerValueStructMutCall keeps for a place-root receiver: the
   *   members copy in as the flattened first parameter, the call's extra
   *   results (`dst2`) carry the final `self` members back, and one
   *   whole-group storeLocal lands the write through the iterator local —
   *   the `mut self` write-back the record's law names. The mut-ness rides
   *   the emitted call's own shape (the dst2 ABI and the writeback), no
   *   checker record anywhere — the rc pass reads the IR, where the site is
   *   an ordinary call plus a group store.
   */
  emitIteratorNext(
    itLocal: IrLocal,
    dst: IrLocal,
    nextMangled: string,
    iterType: RhoType,
    span?: Span,
  ): void {
    if (isValueStruct(iterType) || isInlineEnum(iterType)) {
      const writeback = this.newTemp(iterType, "forIterWriteback");
      this.emit({ k: "call", dst: dst.index, dst2: writeback.index, func: nextMangled, args: [itLocal.index], ...(span !== undefined ? { span } : {}) });
      this.emit({ k: "storeLocal", dst: itLocal.index, src: writeback.index, wasm: "i32" });
      return;
    }
    const recv = this.newTemp(iterType, "forIterRecv");
    this.emit({ k: "loadLocal", dst: recv.index, src: itLocal.index, wasm: "i32", borrow: true });
    this.emit({ k: "call", dst: dst.index, func: nextMangled, args: [recv.index], borrowRecv: true, ...(span !== undefined ? { span } : {}) });
  }

  lowerForOverTable(stmt: ForStmt, keyType: RhoType, valType: RhoType | undefined): void {
    const iterable = stmt.iterable as { kind: "expr"; expr: Expr };
    const varType = this.check.forVarTypes.get(stmt) ?? { kind: "error" as const };
    const seqType = this.typeOf(iterable.expr);
    const seqTemp = this.evalToTemp(iterable.expr, "forSeq");
    if (seqTemp === undefined) return;

    // The window words, read once at loop entry: the slot count the cond
    // walks and the modification generation the fail-fast check compares.
    // The check keeps the table unchanged, so both stay exact.
    const capTemp = this.newTemp(I32_TYPE, "forLen");
    this.emit({ k: "loadField", dst: capTemp.index, local: seqTemp.index, offset: HT_OBJ_CAP, wasm: "i32", heap: false });
    const genTemp = this.newTemp(I32_TYPE, "forGen");
    this.emit({ k: "loadField", dst: genTemp.index, local: seqTemp.index, offset: HT_OBJ_MOD, wasm: "i32", heap: false });

    const cursor = this.newTemp(I32_TYPE, "forSlotIdx");
    this.emit({ k: "const", dst: cursor.index, wasm: "i32", value: 0 });
    const ordinal = stmt.indexName !== undefined ? this.newTemp(I32_TYPE, "forOrd") : undefined;
    if (ordinal !== undefined) {
      this.emit({ k: "const", dst: ordinal.index, wasm: "i32", value: 0 });
    }

    const condTemp = this.newTemp(BOOL_TYPE, "forCond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const lhs = this.newTemp(I32_TYPE, "forCmpL");
      this.emit({ k: "loadLocal", dst: lhs.index, src: cursor.index, wasm: "i32" });
      const rhs = this.newTemp(I32_TYPE, "forCmpR");
      this.emit({ k: "loadLocal", dst: rhs.index, src: capTemp.index, wasm: "i32" });
      this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: lhs.index, rhs: rhs.index });
    });

    const bodyInstrs: IrInstr[] = [];
    this.killFactsAssignedIn(stmt.body);
    // The field-path binder: the table walk's body binds like a while's.
    this.bindLoopFieldPaths([iterable.expr], stmt.body);
    const ctx: LoopCtx = { kind: "forTable", cursor, ordinal, node: stmt };
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);
    this.intoList(bodyInstrs, () => {
      // ---- the fail-fast modification check ----
      // Before ANY slot read: compare the counter against the recorded
      // generation. A mismatch means the body mutated the table since the
      // last check — the loop refuses to guess and traps, naming itself (the
      // same "where the check ran" law every other record kind follows)
      // plus both generation words for the host's diagnostics.
      const modT = this.newTemp(I32_TYPE, "forMod");
      this.emit({ k: "loadField", dst: modT.index, local: seqTemp.index, offset: HT_OBJ_MOD, wasm: "i32", heap: false });
      const mutated = this.newTemp(BOOL_TYPE, "forMutated");
      this.emit({ k: "binop", dst: mutated.index, op: "ne", wasm: "i32", lhs: modT.index, rhs: genTemp.index });
      const trapList: IrInstr[] = [];
      this.intoList(trapList, () => {
        const kind = this.emitConstI32(TRAP_KIND_MAP_MUTATED, "forTrapKind");
        const siteT = this.emitConstI32(iterable.expr.span.start, "forTrapSite");
        const msgEntry = this.addString(MAP_MUTATED_TRAP_MESSAGE);
        const msgPtr = this.emitConstI32(
          this.poolBase + msgEntry.offset + STATIC_STRING_DATA_OFFSET,
          "forTrapMsgPtr",
        );
        const msgLen = this.emitConstI32(msgEntry.len, "forTrapMsgLen");
        this.emit({
          k: "call",
          func: "__rho_trap",
          args: [kind.index, genTemp.index, modT.index, siteT.index, msgPtr.index, msgLen.index],
        });
      });
      this.emit({ k: "if", cond: mutated.index, then: trapList, else: [] });

      // ---- skip dead slots (empty or tombstoned) ----
      const live = this.newTemp(I32_TYPE, "forLive");
      this.emitTableWalkCall("rho_ht_live", seqTemp, seqType, cursor, undefined, live, undefined);
      const dead = this.newTemp(BOOL_TYPE, "forDead");
      const deadZero = this.emitConstI32(0, "forDeadZero");
      this.emit({ k: "binop", dst: dead.index, op: "eq", wasm: "i32", lhs: live.index, rhs: deadZero.index });
      const skipList: IrInstr[] = [];
      this.intoList(skipList, () => {
        // The cursor steps alone here: the ordinal counts YIELDED elements,
        // and a dead slot yields none.
        this.emitIntStepBy(cursor, 1);
        this.emit({ k: "continue" });
      });
      this.emit({ k: "if", cond: dead.index, then: skipList, else: [] });

      // ---- bind the element(s) ----
      const flat =
        stmt.destructure !== undefined && valType !== undefined
          ? this.flatPairNames(stmt.destructure)
          : undefined;
      if (valType === undefined) {
        // Set: the element rides the key field, owned for the iteration. A
        // `value struct` element unboxes: the walker hands back the staged
        // box pointer and the binding assembles the group member-wise.
        const keyKh = this.compositeKeyHelpers(keyType);
        const keyIsBox = keyKh !== undefined && groupTypeMembers(keyType) !== undefined;
        const loopVar = this.makeLocal(keyType, stmt.name, false, false);
        const elem = this.newTemp(keyIsBox ? keyKh!.boxType : keyType, "forElem");
        this.emitTableWalkCall(this.tableEntryFunc("key", keyType), seqTemp, seqType, cursor, this.tableHeapFlag("key", keyType), elem, this.f32ResultConv(keyType));
        if (keyIsBox) {
          this.emit({ k: "declareLocal", local: loopVar.index });
          this.unboxCompositeKey(elem, keyType, keyKh!, loopVar, "forSet");
        } else {
          this.emit({ k: "declareLocal", local: loopVar.index, init: elem.index });
        }
        this.pushScope();
        this.declareInScope(stmt.name, loopVar);
        this.emitTableBody(stmt, ctx, jumpSites, ordinal);
        this.popScope();
      } else if (flat !== undefined) {
        // Flat (k, v) / (k, _): each binding reads its own field directly —
        // a wildcard reads nothing, so there is nothing to own or drop. The
        // whole path allocates nothing.
        const fields: [RhoType, string | undefined, "key" | "val"][] = [
          [keyType, flat[0], "key"],
          [valType, flat[1], "val"],
        ];
        const bound: { name: string; local: IrLocal }[] = [];
        for (const [elemType, name, position] of fields) {
          if (name === undefined) continue;
          const elemKh = position === "key" ? this.compositeKeyHelpers(elemType) : undefined;
          const elemIsBox = elemKh !== undefined && groupTypeMembers(elemType) !== undefined;
          const elem = this.newTemp(elemIsBox ? elemKh!.boxType : elemType, "forElem");
          this.emitTableWalkCall(this.tableEntryFunc(position, elemType), seqTemp, seqType, cursor, this.tableHeapFlag(position, elemType), elem, this.f32ResultConv(elemType));
          const local = this.makeLocal(elemType, name, false, false);
          if (elemIsBox) {
            this.emit({ k: "declareLocal", local: local.index });
            this.unboxCompositeKey(elem, elemType, elemKh!, local, "forKv");
          } else {
            this.emit({ k: "declareLocal", local: local.index, init: elem.index });
          }
          bound.push({ name, local });
        }
        this.pushScope();
        for (const b of bound) this.declareInScope(b.name, b.local);
        this.emitTableBody(stmt, ctx, jumpSites, ordinal);
        this.popScope();
      } else {
        // Whole-pair `kv` (or a nested pattern): the pair is the loop
        // variable's value and a tuple is a heap struct, so each iteration
        // allocates the one pair the binding owns (the iteration-end drop
        // releases it).
        const loopVar = this.makeLocal(varType, stmt.name, false, false);
        const pair = this.newTemp(varType, "forPair");
        const pairKeyKh = this.compositeKeyHelpers(keyType);
        // A `value struct` key rides the box POINTER, not the group: the
        // walker's word lands in a plain i32 temp the member reads deref.
        const kTemp = this.newTemp(
          pairKeyKh !== undefined && groupTypeMembers(keyType) !== undefined ? pairKeyKh.boxType : keyType,
          "forKey",
        );
        this.emitTableWalkCall(this.tableEntryFunc("key", keyType), seqTemp, seqType, cursor, this.tableHeapFlag("key", keyType), kTemp, this.f32ResultConv(keyType));
        const vTemp = this.newTemp(valType!, "forVal");
        this.emitTableWalkCall(this.tableEntryFunc("val", valType!), seqTemp, seqType, cursor, this.tableHeapFlag("val", valType!), vTemp, this.f32ResultConv(valType!));
        const pairDef = varType.kind === "struct" ? varType.def : undefined;
        const fields: IrFieldInit[] = [];
        if (pairDef !== undefined && wasmOf(keyType) !== "none") {
          const pairKeyMembers = keyType !== undefined ? groupTypeMembers(keyType) : undefined;
          if (pairKeyKh !== undefined && pairKeyMembers !== undefined) {
            // The key embeds member-wise: the box pointer the walker handed
            // back unboxes into the pair's own inline members — each member
            // read at the box tuple's own field offset, written at the
            // pair's field base plus the member's packed offset inside the
            // group (the same relative law the field reads use).
            const boxDef = (pairKeyKh.boxType as StructType).def;
            const pairBase = pairDef.fields[0]?.offset ?? 12;
            pairKeyMembers.forEach((slot: ValueStructMember, i: number) => {
              const m = this.newTemp(slot.type, "forPair.key");
              this.emit({ k: "loadField", dst: m.index, local: kTemp.index, offset: boxDef.fields[i]!.offset, wasm: wasmOf(slot.type) as WasmVal, heap: false });
              fields.push({ offset: pairBase + slot.offset, src: m.index, wasm: wasmOf(slot.type) as WasmVal });
            });
          } else {
            fields.push({ offset: pairDef.fields[0]?.offset ?? 12, src: kTemp.index, wasm: wasmOf(keyType) as WasmVal });
          }
        }
        if (pairDef !== undefined && wasmOf(valType!) !== "none") {
          fields.push({ offset: pairDef.fields[1]?.offset ?? 16, src: vTemp.index, wasm: wasmOf(valType!) as WasmVal });
        }
        this.emit({
          k: "allocStruct",
          dst: pair.index,
          typeId: pairDef?.typeId ?? 0,
          size: pairDef?.size ?? 0,
          fields,
        });
        this.emit({ k: "declareLocal", local: loopVar.index, init: pair.index });
        this.pushScope();
        if (stmt.destructure !== undefined) {
          this.declareDestructuredLoopVars(stmt.destructure, loopVar);
        } else {
          this.declareInScope(stmt.name, loopVar);
        }
        this.emitTableBody(stmt, ctx, jumpSites, ordinal);
        this.popScope();
      }

      this.emitLoopJumpExits(stmt, ctx, jumpSites);
      this.emitForStep(ctx);
    });

    this.unregisterLabelFlags(stmt);
    this.unbindLoopFieldPaths();
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * The shared tail of the table loop's per-iteration body: the index
   * binding (a copy of the yielded-elements ordinal) and the user body,
   * inside the caller's pushed scope. `skipOrdinal` is set on the flat-pair
   * path, which pushes its own scope around this.
   */
  emitTableBody(
    stmt: ForStmt,
    ctx: LoopCtx,
    jumpSites: LabeledJumpSite[],
    ordinal: IrLocal | undefined,
  ): void {
    if (stmt.indexName !== undefined && ordinal !== undefined) {
      const indexLocal = this.makeLocal(I32_TYPE, stmt.indexName, false, false);
      const indexVal = this.newTemp(I32_TYPE, "forIndexVal");
      this.emit({ k: "loadLocal", dst: indexVal.index, src: ordinal.index, wasm: "i32" });
      this.emit({ k: "declareLocal", local: indexLocal.index, init: indexVal.index });
      this.declareInScope(stmt.indexName, indexLocal);
    }
    this.loopStack.push(ctx);
    this.lowerStmtBlock(stmt.body);
    this.loopStack.pop();
  }

  /**
   * The per-slot walker name for one table entry: a set element or a map key
   * rides the slot's key field (`rho_ht_key`, or `rho_ht_key8` when the
   * entry is an i64 scalar); a map value rides the value word (`rho_ht_val`),
   * an 8-byte one the full field (`rho_ht_val8` i64 / `rho_ht_val8f` f64).
   * The value side names its width through `mapValueSuffix` — the map-value
   * slot law — so a byte value walks the word row like every other narrow
   * value and can never drift onto the byte-packed Array row the map
   * runtime does not carry.
   */
  tableEntryFunc(position: "key" | "val", t: RhoType): string {
    if (position === "key") {
      return slotSuffix(t) === "8" ? "rho_ht_key8" : "rho_ht_key";
    }
    if (t.kind === "prim" && t.name === "f64") return "rho_ht_val8f";
    return mapValueSuffix(t) === "8" ? "rho_ht_val8" : "rho_ht_val";
  }

  /**
   * One per-slot walker call (`rho_ht_live` / `rho_ht_key*` / `rho_ht_val*`):
   * the receiver rides a fresh temp (rc-insert's borrowed rewrite applies —
   * the loop owns the table across the whole walk), the cursor is the slot
   * index, and the word-width entry calls carry the entry's heap flag so the
   * helper hands back an owned reference (the 8-byte twins carry none: a
   * wide entry is always a scalar).
   */
  emitTableWalkCall(
    func: string,
    seqTemp: IrLocal,
    seqType: RhoType,
    cursor: IrLocal,
    heapFlag: number | undefined,
    dst: IrLocal,
    resultConv: IrArgConv | undefined,
  ): void {
    const recv = this.newTemp(seqType, "forSeqElem");
    this.emit({ k: "loadLocal", dst: recv.index, src: seqTemp.index, wasm: "i32" });
    const idxArg = this.newTemp(I32_TYPE, "forIdxArg");
    this.emit({ k: "loadLocal", dst: idxArg.index, src: cursor.index, wasm: "i32" });
    const args: number[] = [recv.index, idxArg.index];
    if (heapFlag !== undefined) {
      args.push(this.emitConstI32(heapFlag, "forElemHeap").index);
    }
    this.emit({
      k: "call",
      dst: dst.index,
      func,
      args,
      ...(resultConv !== undefined ? { resultConv } : {}),
    });
  }

  /**
   * The heap flag a per-slot walker call carries, or `undefined` for the
   * helpers that take none (`rho_ht_live`, the 8-byte twins): a narrow heap
   * entry comes back owned (the helper dups it, the table keeps its own).
   */
  tableHeapFlag(position: "key" | "val", t: RhoType): number | undefined {
    const func = this.tableEntryFunc(position, t);
    // Only the word-width walkers take the flag (a byte element rides them
    // too — its table slot is a word). The 8-byte twins are always scalars.
    if (func !== "rho_ht_key" && func !== "rho_ht_val") return undefined;
    // A composite key reads as heap even when its written type is a `value
    // struct`: the slot stores the pointer to the staged (boxed) key object,
    // so the walker hands back an owned reference either way.
    return isHeap(t) || this.compositeKeyHelpers(t) !== undefined ? 1 : 0;
  }

  /**
   * The flat `(a, b)` names of a destructure pattern — `undefined` when the
   * pattern nests (the whole-pair path handles it through the ordinary
   * destructure reads). A wildcard element answers `undefined` in its slot:
   * the direct binding reads nothing for it.
   */
  flatPairNames(pat: DestructurePattern): [string | undefined, string | undefined] | undefined {
    if (pat.elems.length !== 2) return undefined;
    const out: (string | undefined)[] = [];
    for (const elem of pat.elems) {
      if (elem.kind !== "name") return undefined;
      out.push(elem.wildcard ? undefined : elem.name);
    }
    return [out[0], out[1]];
  }

  /**
   * `for v in arr` over a fixed array, lowered as the BY-INDEX loop — a real
   * `while` whose cursor runs 0..N, one body, no unrolling at this level
   * (the unroll pass's own budget decides upstream, and its flat-body gate
   * refuses the dispatch-based element reads, so the loop stays one body).
   * The iterable evaluates ONCE at loop entry, and the per-iteration element
   * read rides the runtime index law the receiver's storage serves:
   *
   * - N <= 16: the group temp dispatches member-wise — one index `switch`
   *   whose case k reads element k into the loop variable and whose
   *   fallback (unreachable here: the cursor is 0..N-1 by construction) is
   *   the OOB trap. Zero allocations, zero copies.
   * - N > 16: a member dispatch per iteration would outgrow the dispatch
   *   budget, so the loop SNAPSHOTS the array once into a heap buffer of the
   *   array's own layout (`allocStruct`, one member-wise store pass) and
   *   reads element i through the `rho_fix_getg` family by address. One
   *   allocation per loop run, released when the loop ends; the elements are
   *   all scalars, so the drop is the whole RC story.
   *
   * `for i, v` binds the index to the cursor itself. `break` and `continue`
   * are the real loop's jumps (the forArray ctx machinery: the step runs on
   * every path back to the head, `continue` included). Destructuring the
   * loop variable is a checker refusal and never reaches here.
   */
  lowerFixArrayFor(stmt: ForStmt, srcType: StructType): void {
    const fa = srcType.def.fixArray!;
    const varType = this.check.forVarTypes.get(stmt) ?? fa.elem;
    const iterable = stmt.iterable as { kind: "expr"; expr: Expr };

    // The iterable evaluates once into a group temp — the value the loop
    // reads. The memory path snapshots it (member-wise) into the heap
    // buffer whose layout the helper family addresses.
    const seqTemp = this.evalToTemp(iterable.expr, "forSeq");
    if (seqTemp === undefined) return;
    const bySnapshot = fa.n > FIX_INDEX_SWITCH_MAX;
    let snap: IrLocal | undefined;
    if (bySnapshot) {
      // The heap view of the array's own type: the same def, seen as a heap
      // object (value flag off), so the pointer local takes ONE slot and
      // rc-insert releases it — the drop's disposal walk reads the object's
      // own type tag (every member a scalar) and frees the buffer exactly
      // once. allocStruct copies the group member-wise into the def's own
      // field offsets, which is the whole snapshot.
      const heapDef = { ...srcType.def };
      delete (heapDef as { value?: boolean }).value;
      const heapView: RhoType = { kind: "struct", def: heapDef };
      snap = this.newTemp(heapView, "forSnap");
      this.emit({
        k: "allocStruct",
        dst: snap.index,
        typeId: srcType.def.typeId,
        size: srcType.def.size,
        fields: [{ src: seqTemp.index, offset: srcType.def.fields[0]!.offset, wasm: wasmOf(fa.elem) as WasmVal }],
        site: iterable.expr.span.start,
      });
    }

    const cursor = this.newTemp(I32_TYPE, "forIdx");
    this.emit({ k: "const", dst: cursor.index, wasm: "i32", value: 0 });
    const nTemp = this.newTemp(I32_TYPE, "forLen");
    this.emit({ k: "const", dst: nTemp.index, wasm: "i32", value: fa.n });

    const condTemp = this.newTemp(BOOL_TYPE, "forCond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const lhs = this.newTemp(I32_TYPE, "forCmpL");
      this.emit({ k: "loadLocal", dst: lhs.index, src: cursor.index, wasm: "i32" });
      const rhs = this.newTemp(I32_TYPE, "forCmpR");
      this.emit({ k: "loadLocal", dst: rhs.index, src: nTemp.index, wasm: "i32" });
      this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: lhs.index, rhs: rhs.index });
    });

    const bodyInstrs: IrInstr[] = [];
    // The body re-runs every iteration: assignments inside it are
    // loop-carried, so devirtualization facts die before the body lowers.
    this.killFactsAssignedIn(stmt.body);
    // The field-path binder: the fixed-array loop is a real while over the
    // snapshot; its body binds like every other loop's.
    this.bindLoopFieldPaths([iterable.expr], stmt.body);
    const ctx: LoopCtx = { kind: "forArray", cursor, node: stmt };
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);
    this.intoList(bodyInstrs, () => {
      const loopVar = this.makeLocal(varType, stmt.name, false, false);
      if (seqTemp !== undefined && !isUnitType(varType)) {
        const elem = this.newTemp(varType, "forElem");
        if (bySnapshot && snap !== undefined) {
          // The snapshot read: the borrowed twin (the buffer's reference
          // stays with the frame across the whole loop) — the helper's own
          // compare never trips here (the cursor is 0..N-1 by construction),
          // and the flattened members land in the element's own group.
          const offN = srcType.def.fields[0]!.offset;
          const off = this.emitConstI32(offN, "forSnapOff");
          const len = this.emitConstI32(fa.n, "forSnapLen");
          const strideN = fixArrayElementStride(srcType.def);
          const stride = this.emitConstI32(strideN, "forSnapStride");
          // The alignment proof rides the name: the snapshot's addresses are
          // `snap + off + i * stride + m.offset`; a packed chain names the
          // `_safe` twin (byte assembly, never assumes).
          const snapMembers = fixSlotMembers(fa.elem, strideN);
          const snapSafe = !fixAccessAligned(offN, strideN, snapMembers);
          if (elem.wasm !== "none") {
            this.emit({
              k: "call",
              dst: elem.index,
              func: `${fixArrayHelperName("get", snapMembers, snapSafe)}_b`,
              args: [snap.index, off.index, cursor.index, len.index, stride.index],
              borrowRecv: true,
              resultConv: this.f32ResultConv(fa.elem),
              span: iterable.expr.span,
            });
            this.emit({ k: "declareLocal", local: loopVar.index, init: elem.index });
          } else {
            this.emit({
              k: "call",
              func: `${fixArrayHelperName("get", snapMembers, snapSafe)}_b`,
              args: [snap.index, off.index, cursor.index, len.index, stride.index],
              borrowRecv: true,
              span: iterable.expr.span,
            });
            this.emit({ k: "declareLocal", local: loopVar.index });
          }
        } else {
          // The dispatch read: case k reads element k member-wise into the
          // element temp; the cursor never leaves 0..N-1, so the fallback
          // is dead but present (the trap is the dispatch's own law).
          const all = valueStructMembers(srcType.def);
          const cases = [];
          for (let k = 0; k < fa.n; k++) {
            const body: IrInstr[] = [];
            const span = valueStructFieldSpan(srcType.def, String(k));
            if (span !== undefined && span.count > 0 && elem.wasm !== "none") {
              this.intoList(body, () => {
                for (let m = 0; m < span.count; m++) {
                  const member = all[span.start + m]!;
                  this.emit({
                    k: "groupGet",
                    dst: elem.index,
                    src: seqTemp!.index,
                    member: span.start + m,
                    wasm: member.wasm,
                    ...(span.count > 1 ? { dstMember: m } : {}),
                  });
                }
              });
            }
            cases.push({ body });
          }
          this.emit({
            k: "switch",
            cond: cursor.index,
            base: 0,
            cases,
            fallback: this.emitFixTrapFallback(cursor, fa.n, iterable.expr.span.start),
          });
          if (elem.wasm !== "none") {
            this.emit({ k: "declareLocal", local: loopVar.index, init: elem.index });
          } else {
            this.emit({ k: "declareLocal", local: loopVar.index });
          }
        }
      } else {
        this.emit({ k: "declareLocal", local: loopVar.index });
      }
      if (stmt.indexName !== undefined) {
        const indexLocal = this.makeLocal(I32_TYPE, stmt.indexName, false, false);
        const indexVal = this.newTemp(I32_TYPE, "forIndexVal");
        this.emit({ k: "loadLocal", dst: indexVal.index, src: cursor.index, wasm: "i32" });
        this.emit({ k: "declareLocal", local: indexLocal.index, init: indexVal.index });
        this.declareInScope(stmt.indexName, indexLocal);
      }

      this.pushScope();
      if (stmt.destructure === undefined) {
        this.declareInScope(stmt.name, loopVar);
      } // a destructured fixed-array loop variable is a checker error
      this.loopStack.push(ctx);
      this.lowerStmtBlock(stmt.body);
      this.loopStack.pop();
      this.popScope();

      this.emitLoopJumpExits(stmt, ctx, jumpSites);
      this.emitForStep(ctx);
    });

    this.unregisterLabelFlags(stmt);
    this.unbindLoopFieldPaths();
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
    // The snapshot is an owned heap temp: rc-insert releases it at the
    // enclosing block's end, one drop, exactly the schedule any allocation
    // takes. The loop's reads ride the borrowed helper twins (`_b`, the
    // call flagged `borrowRecv`), so no call touches the buffer's
    // reference count.
  }

  /**
   * Bind the names of a `for (a, b)` destructuring pattern from `pair`, a
   * local holding the loop's tuple value. Wildcards read nothing. Same field
   * law as `lowerDestructuringLet`: heap fields load with `heap: true`, so the
   * RC pass gives each binding a strong reference that dies with the iteration.
   */
  declareDestructuredLoopVars(pat: DestructurePattern, pair: IrLocal): void {
    if (pair.type.kind !== "struct") return;
    this.emitDestructureReads(pat.elems, pair, pair.type.def);
  }

  /**
   * The two-sequence zip form: `for a, b in xs, ys` — position-wise iteration
   * over two collections, to the shorter side. The shape is the existing
   * index loop with BOTH sides' windows checked: one shared ordinal counts
   * the yielded iterations, each side keeps its own single-sequence law
   * (arrays read live through the entry length, tables fail-fast on their
   * modification counter and skip dead slots, strings decode in place,
   * Bytes read the entry length), and both sequences evaluate once, in
   * order, at loop entry. A side that cannot yield this iteration (a
   * table's dead slot) continues ALONE — its private cursor steps, the
   * shared ordinal and the other side do not — so the pair the body sees is
   * always both sides' next yielded element.
   */
  lowerForZip(stmt: ForStmt): void {
    const second = stmt.second!;
    const types = this.check.forZipTypes.get(stmt);
    const elem1 = types?.[0] ?? ({ kind: "error" } as RhoType);
    const elem2 = types?.[1] ?? ({ kind: "error" } as RhoType);
    const firstExpr = (stmt.iterable as { kind: "expr"; expr: Expr }).expr;
    const secondExpr = (second.iterable as { kind: "expr"; expr: Expr }).expr;

    const side1 = this.zipSideOf(firstExpr, elem1, stmt.name);
    const side2 = this.zipSideOf(secondExpr, elem2, second.name);
    if (side1 === undefined || side2 === undefined) {
      // Ill-typed iterable (compile already failed): lower best-effort so the
      // wasm stays valid.
      this.evalToTemp(firstExpr, "forSeq");
      this.evalToTemp(secondExpr, "forSeq");
      return;
    }

    // Both sequences evaluate once, in order: side 1's entry rituals run
    // before side 2's.
    side1.enter();
    side2.enter();

    // The shared ordinal: the count of iterations both sides yielded.
    const ordinal = this.newTemp(I32_TYPE, "forOrd");
    this.emit({ k: "const", dst: ordinal.index, wasm: "i32", value: 0 });

    const condTemp = this.newTemp(BOOL_TYPE, "forCond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      // has-next on both sides: the loop runs while BOTH can yield — the
      // to-the-shorter law, each side against its own entry window.
      const has1 = this.newTemp(BOOL_TYPE, "forHas1");
      side1.emitHasNext(has1, ordinal);
      const has2 = this.newTemp(BOOL_TYPE, "forHas2");
      side2.emitHasNext(has2, ordinal);
      this.emit({ k: "binop", dst: condTemp.index, op: "and", wasm: "i32", lhs: has1.index, rhs: has2.index });
    });

    const bodyInstrs: IrInstr[] = [];
    // The body re-runs every iteration: assignments inside it are
    // loop-carried, so devirtualization facts die before the body lowers.
    this.killFactsAssignedIn(stmt.body);
    // The field-path binder: the zip loop's body binds like a while's.
    this.bindLoopFieldPaths([firstExpr, secondExpr], stmt.body);
    const ctx: LoopCtx = { kind: "forZip", cursor: ordinal, node: stmt, zip: [side1, side2] };
    const jumpSites = this.scanLabeledJumps(stmt.body.stmts, stmt.body.tail, stmt).sites;
    this.registerLabelFlags(stmt, jumpSites);
    this.intoList(bodyInstrs, () => {
      // Each side's per-iteration law first: the fail-fast mod check and the
      // dead-slot skip (the skip continues stepping that side's cursor only).
      side1.perIteration();
      side2.perIteration();

      this.pushScope();
      // `for mut` is the checker's law (it relaxed both bindings when they
      // were declared); the lowered form is identical either way.
      side1.bind(ordinal);
      side2.bind(ordinal);
      this.loopStack.push(ctx);
      this.lowerStmtBlock(stmt.body);
      this.loopStack.pop();
      this.popScope();

      this.emitLoopJumpExits(stmt, ctx, jumpSites);
      this.emitForStep(ctx);
    });

    this.unregisterLabelFlags(stmt);
    this.unbindLoopFieldPaths();
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * One zip side's per-iteration rituals, built from the CHECKED iterable
   * type (the same classification the checker's element-type law ran). The
   * rituals are closures over the entry temps so the shared ordinal is the
   * only state two sides negotiate through.
   */
  zipSideOf(
    expr: Expr,
    elemType: RhoType,
    bindName: string,
  ): {
    enter(): void;
    emitHasNext(dst: IrLocal, ordinal: IrLocal): void;
    perIteration(): void;
    bind(ordinal: IrLocal): void;
    step(): void;
  } | undefined {
    const srcType = this.typeOf(expr);
    const elemAccessSpan = expr.span;

    // ---- Array[T] / Bytes: the entry-length index walk over the shared ordinal ----
    if (srcType.kind === "array" || srcType.kind === "bytes") {
      const isBytes = srcType.kind === "bytes";
      const elem = isBytes ? BYTE_TYPE : srcType.elem;
      const lenFunc = isBytes ? "rho_bytes_len" : "rho_array_len";
      const getFunc = isBytes ? "rho_bytes_get" : `rho_array_get${arrayElemSuffix(elem)}`;
      const getNeedsHeapFlag = !isBytes;
      let seqTemp: IrLocal | undefined;
      let lenTemp: IrLocal | undefined;
      return {
        enter: () => {
          seqTemp = this.evalToTemp(expr, "forSeq");
          // Length read once at loop entry (the dup keeps the sequence owned
          // by the enclosing scope for the element reads inside the body).
          if (seqTemp !== undefined) {
            const lenArg = this.newTemp(srcType, "forLenArg");
            this.emit({ k: "loadLocal", dst: lenArg.index, src: seqTemp.index, wasm: "i32" });
            lenTemp = this.newTemp(I32_TYPE, "forLen");
            this.emit({ k: "call", dst: lenTemp.index, func: lenFunc, args: [lenArg.index] });
          }
        },
        emitHasNext: (dst, ordinal) => {
          const lhs = this.newTemp(I32_TYPE, "forCmpL");
          this.emit({ k: "loadLocal", dst: lhs.index, src: ordinal.index, wasm: "i32" });
          const rhs = this.newTemp(I32_TYPE, "forCmpR");
          if (lenTemp !== undefined) {
            this.emit({ k: "loadLocal", dst: rhs.index, src: lenTemp.index, wasm: "i32" });
          }
          this.emit({ k: "binop", dst: dst.index, op: "lt", wasm: "i32", lhs: lhs.index, rhs: rhs.index });
        },
        // No per-iteration law: every index yields.
        perIteration: () => {},
        bind: (ordinal) => {
          const loopVar = this.makeLocal(elem, bindName, false, false);
          if (seqTemp !== undefined && wasmOf(elem) !== "none") {
            // seq[ordinal]: the receiver is dup'd so the sequence stays owned
            // by the loop (the runtime drops its argument), and the returned
            // element is owned by the loop variable until the iteration ends.
            const recv = this.newTemp(srcType, "forSeqElem");
            this.emit({ k: "loadLocal", dst: recv.index, src: seqTemp.index, wasm: "i32" });
            const idxArg = this.newTemp(I32_TYPE, "forIdxArg");
            this.emit({ k: "loadLocal", dst: idxArg.index, src: ordinal.index, wasm: "i32" });
            const elemTmp = this.newTemp(elem, "forElem");
            // An unboxed element boxes per iteration (the `s` get): the loop
            // variable owns a fresh struct each round, dropped at its end —
            // the copy law the plain for-in's element read keeps.
            const ubZip = unboxedArrayElem(elem);
            if (ubZip !== undefined) {
              const tagZ = this.emitConstI32(ubZip.structTypeId, "forElemTag");
              this.emit({
                k: "call",
                dst: elemTmp.index,
                func: unboxedHelperName("get", ubZip.layout, false),
                args: [recv.index, idxArg.index, tagZ.index],
                borrowRecv: true,
                resultConv: this.f32ResultConv(elem),
                span: elemAccessSpan,
              });
            } else if (getNeedsHeapFlag) {
              const heapFlag = this.emitConstI32(isHeap(elem) ? 1 : 0, "forElemHeap");
              this.emit({
                k: "call",
                dst: elemTmp.index,
                func: getFunc,
                args: [recv.index, idxArg.index, heapFlag.index],
                resultConv: this.f32ResultConv(elem),
                span: elemAccessSpan,
              });
            } else {
              this.emit({
                k: "call",
                dst: elemTmp.index,
                func: getFunc,
                args: [recv.index, idxArg.index],
                resultConv: this.f32ResultConv(elem),
                span: elemAccessSpan,
              });
            }
            this.emit({ k: "declareLocal", local: loopVar.index, init: elemTmp.index });
          } else {
            this.emit({ k: "declareLocal", local: loopVar.index });
          }
          this.declareInScope(bindName, loopVar);
        },
        // The shared ordinal IS this side's cursor.
        step: () => {},
      };
    }

    // ---- Slice[T]: the view's own window and bounds check over the shared ordinal ----
    if (isSlice(srcType)) {
      const elem = srcType.def.slice.elem;
      const bytesView = isByteType(elem);
      let seqTemp: IrLocal | undefined;
      let lenTemp: IrLocal | undefined;
      return {
        enter: () => {
          seqTemp = this.evalToTemp(expr, "forSeq");
          // The window's length: the view's own word, read once at entry.
          if (seqTemp !== undefined) {
            lenTemp = this.newTemp(I32_TYPE, "forLen");
            this.emit({ k: "groupGet", dst: lenTemp.index, src: seqTemp.index, member: 2, wasm: "i32" });
          }
        },
        emitHasNext: (dst, ordinal) => {
          const lhs = this.newTemp(I32_TYPE, "forCmpL");
          this.emit({ k: "loadLocal", dst: lhs.index, src: ordinal.index, wasm: "i32" });
          const rhs = this.newTemp(I32_TYPE, "forCmpR");
          if (lenTemp !== undefined) {
            this.emit({ k: "loadLocal", dst: rhs.index, src: lenTemp.index, wasm: "i32" });
          }
          this.emit({ k: "binop", dst: dst.index, op: "lt", wasm: "i32", lhs: lhs.index, rhs: rhs.index });
        },
        perIteration: () => {},
        bind: (ordinal) => {
          const loopVar = this.makeLocal(elem, bindName, false, false);
          if (seqTemp !== undefined && wasmOf(elem) !== "none") {
            // s[ordinal]: the view's own check, then the unchecked read —
            // the returned element is owned by the loop variable until the
            // iteration ends (a heap element rides the helper's dup).
            const { owner, addr } = this.emitSliceAccessParts(seqTemp, ordinal, elemAccessSpan, true);
            const elemTmp = this.newTemp(elem, "forElem");
            if (bytesView) {
              this.emit({
                k: "call",
                dst: elemTmp.index,
                func: "rho_bytes_get_unchecked",
                args: [owner.index, addr.index],
                borrowRecv: true,
                span: elemAccessSpan,
              });
            } else {
              const heapFlag = this.emitConstI32(isHeap(elem) ? 1 : 0, "forElemHeap");
              // A group element rides the get family's `_b` twin: the view's
              // owner word is a kept reference, and the owned body's release
              // freed the array under the live walk (the audit's finding).
              const groupElem = groupArrayLayout(elem) !== undefined;
              const ubFor2 = unboxedArrayElem(elem);
              if (ubFor2 !== undefined) {
                // The per-iteration read boxes (the `s` get, the owner word
                // borrowed): the loop variable owns a fresh struct each
                // iteration — the same copy law the value-struct loop
                // variable's member-wise read keeps.
                const tagF2 = this.emitConstI32(ubFor2.structTypeId, "forElemTag");
                this.emit({
                  k: "call",
                  dst: elemTmp.index,
                  func: unboxedHelperName("get", ubFor2.layout, true),
                  args: [owner.index, addr.index, tagF2.index],
                  borrowRecv: true,
                  span: elemAccessSpan,
                });
              } else {
                this.emit({
                  k: "call",
                  dst: elemTmp.index,
                  func: `rho_array_get${arrayElemSuffix(elem)}_unchecked${groupElem ? "_b" : ""}`,
                  args: [owner.index, addr.index, heapFlag.index],
                  borrowRecv: true,
                  resultConv: this.f32ResultConv(elem),
                  span: elemAccessSpan,
                });
              }
            }
            this.emit({ k: "declareLocal", local: loopVar.index, init: elemTmp.index });
          } else {
            this.emit({ k: "declareLocal", local: loopVar.index });
          }
          this.declareInScope(bindName, loopVar);
        },
        step: () => {},
      };
    }

    // ---- string: decode in place, one private byte cursor ----
    if (srcType.kind === "prim" && srcType.name === "string") {
      let seqTemp: IrLocal | undefined;
      let lenTemp: IrLocal | undefined;
      let byteCursor: IrLocal | undefined;
      let stepLocal: IrLocal | undefined;
      return {
        enter: () => {
          seqTemp = this.evalToTemp(expr, "forSeq");
          if (seqTemp !== undefined) {
            // The byte length: the string's own word, read once at entry. A
            // string is immutable, so the window is exact for the whole walk.
            lenTemp = this.newTemp(I32_TYPE, "forLen");
            this.emit({ k: "loadField", dst: lenTemp.index, local: seqTemp.index, offset: STR_OBJ_LEN, wasm: "i32", heap: false });
            byteCursor = this.newTemp(I32_TYPE, "forByteIdx");
            this.emit({ k: "const", dst: byteCursor.index, wasm: "i32", value: 0 });
            stepLocal = this.newTemp(I32_TYPE, "forStep");
          }
        },
        emitHasNext: (dst) => {
          const lhs = this.newTemp(I32_TYPE, "forCmpL");
          if (byteCursor !== undefined) {
            this.emit({ k: "loadLocal", dst: lhs.index, src: byteCursor.index, wasm: "i32" });
          }
          const rhs = this.newTemp(I32_TYPE, "forCmpR");
          if (lenTemp !== undefined) {
            this.emit({ k: "loadLocal", dst: rhs.index, src: lenTemp.index, wasm: "i32" });
          }
          this.emit({ k: "binop", dst: dst.index, op: "lt", wasm: "i32", lhs: lhs.index, rhs: rhs.index });
        },
        // Every byte position decodes (invalid UTF-8 yields U+FFFD): no skip.
        perIteration: () => {},
        bind: (ordinal) => {
          const loopVar = this.makeLocal(CHAR_TYPE, bindName, false, false);
          if (seqTemp !== undefined && byteCursor !== undefined && stepLocal !== undefined) {
            // Decode one scalar in place: one zero-allocation call, then the
            // packed answer comes apart — bits 0..20 the scalar, bits 21..23
            // the byte step (the chars() decode law, one U+FFFD per byte
            // that cannot join a well-formed sequence).
            const recv = this.newTemp(srcType, "forSeqElem");
            this.emit({ k: "loadLocal", dst: recv.index, src: seqTemp.index, wasm: "i32" });
            const idxArg = this.newTemp(I32_TYPE, "forIdxArg");
            this.emit({ k: "loadLocal", dst: idxArg.index, src: byteCursor.index, wasm: "i32" });
            const packed = this.newTemp(I32_TYPE, "forDecoded");
            this.emit({ k: "call", dst: packed.index, func: "rho_str_decode_at", args: [recv.index, idxArg.index] });
            const cp = this.newTemp(I32_TYPE, "forCp");
            const cpMask = this.emitConstI32(0x1fffff, "forCpMask");
            this.emit({ k: "binop", dst: cp.index, op: "and", wasm: "i32", lhs: packed.index, rhs: cpMask.index });
            const step = this.newTemp(I32_TYPE, "forStepVal");
            const stepShift = this.emitConstI32(21, "forStepShift");
            this.emit({ k: "binop", dst: step.index, op: "shr_u", wasm: "i32", lhs: packed.index, rhs: stepShift.index });
            this.emit({ k: "storeLocal", dst: stepLocal.index, src: step.index, wasm: "i32" });
            // The binding owns the scalar for the iteration (char is a
            // scalar: a plain copy, no RC traffic).
            this.emit({ k: "declareLocal", local: loopVar.index, init: cp.index });
          } else {
            this.emit({ k: "declareLocal", local: loopVar.index });
          }
          this.declareInScope(bindName, loopVar);
        },
        step: () => {
          // Advance the byte cursor by the step the decoder answered this
          // iteration (1..4).
          if (byteCursor === undefined || stepLocal === undefined) return;
          const step = this.newTemp(I32_TYPE, "forStepVal");
          this.emit({ k: "loadLocal", dst: step.index, src: stepLocal.index, wasm: "i32" });
          const next = this.newTemp(I32_TYPE, "forNext");
          this.emit({ k: "binop", dst: next.index, op: "add", wasm: "i32", lhs: byteCursor.index, rhs: step.index });
          this.emit({ k: "storeLocal", dst: byteCursor.index, src: next.index, wasm: "i32" });
        },
      };
    }

    // ---- Set[T] / Map[K, V]: the live table walk, fail-fast ----
    if (srcType.kind === "set" || srcType.kind === "map") {
      const isMap = srcType.kind === "map";
      const keyType = isMap ? srcType.key : srcType.elem;
      const valType = isMap ? srcType.val : undefined;
      const seqType = srcType;
      let seqTemp: IrLocal | undefined;
      let capTemp: IrLocal | undefined;
      let genTemp: IrLocal | undefined;
      let slotCursor: IrLocal | undefined;
      return {
        enter: () => {
          seqTemp = this.evalToTemp(expr, "forSeq");
          if (seqTemp !== undefined) {
            // The window words, read once at loop entry: the slot count the
            // has-next check walks and the modification generation the
            // fail-fast check compares.
            capTemp = this.newTemp(I32_TYPE, "forLen");
            this.emit({ k: "loadField", dst: capTemp.index, local: seqTemp.index, offset: HT_OBJ_CAP, wasm: "i32", heap: false });
            genTemp = this.newTemp(I32_TYPE, "forGen");
            this.emit({ k: "loadField", dst: genTemp.index, local: seqTemp.index, offset: HT_OBJ_MOD, wasm: "i32", heap: false });
            slotCursor = this.newTemp(I32_TYPE, "forSlotIdx");
            this.emit({ k: "const", dst: slotCursor.index, wasm: "i32", value: 0 });
          }
        },
        emitHasNext: (dst) => {
          const lhs = this.newTemp(I32_TYPE, "forCmpL");
          if (slotCursor !== undefined) {
            this.emit({ k: "loadLocal", dst: lhs.index, src: slotCursor.index, wasm: "i32" });
          }
          const rhs = this.newTemp(I32_TYPE, "forCmpR");
          if (capTemp !== undefined) {
            this.emit({ k: "loadLocal", dst: rhs.index, src: capTemp.index, wasm: "i32" });
          }
          this.emit({ k: "binop", dst: dst.index, op: "lt", wasm: "i32", lhs: lhs.index, rhs: rhs.index });
        },
        perIteration: () => {
          if (seqTemp === undefined || genTemp === undefined) return;
          // ---- the fail-fast modification check ----
          // Before ANY slot read: compare the counter against the recorded
          // generation. A mismatch traps (kind 11, the fail-fast Java rule)
          // naming the loop — the same law the single-sequence table loop
          // keeps.
          const modT = this.newTemp(I32_TYPE, "forMod");
          this.emit({ k: "loadField", dst: modT.index, local: seqTemp.index, offset: HT_OBJ_MOD, wasm: "i32", heap: false });
          const mutated = this.newTemp(BOOL_TYPE, "forMutated");
          this.emit({ k: "binop", dst: mutated.index, op: "ne", wasm: "i32", lhs: modT.index, rhs: genTemp.index });
          const trapList: IrInstr[] = [];
          this.intoList(trapList, () => {
            const kind = this.emitConstI32(TRAP_KIND_MAP_MUTATED, "forTrapKind");
            const siteT = this.emitConstI32(elemAccessSpan.start, "forTrapSite");
            const msgEntry = this.addString(MAP_MUTATED_TRAP_MESSAGE);
            const msgPtr = this.emitConstI32(
              this.poolBase + msgEntry.offset + STATIC_STRING_DATA_OFFSET,
              "forTrapMsgPtr",
            );
            const msgLen = this.emitConstI32(msgEntry.len, "forTrapMsgLen");
            this.emit({
              k: "call",
              func: "__rho_trap",
              args: [kind.index, genTemp!.index, modT.index, siteT.index, msgPtr.index, msgLen.index],
            });
          });
          this.emit({ k: "if", cond: mutated.index, then: trapList, else: [] });

          // ---- skip dead slots (empty or tombstoned) ----
          if (slotCursor === undefined) return;
          const live = this.newTemp(I32_TYPE, "forLive");
          this.emitTableWalkCall("rho_ht_live", seqTemp, seqType, slotCursor, undefined, live, undefined);
          const dead = this.newTemp(BOOL_TYPE, "forDead");
          const deadZero = this.emitConstI32(0, "forDeadZero");
          this.emit({ k: "binop", dst: dead.index, op: "eq", wasm: "i32", lhs: live.index, rhs: deadZero.index });
          const skipList: IrInstr[] = [];
          this.intoList(skipList, () => {
            // This side's cursor steps alone: the shared ordinal counts
            // YIELDED iterations, and a dead slot yields none.
            if (slotCursor !== undefined) this.emitIntStepBy(slotCursor, 1);
            this.emit({ k: "continue" });
          });
          this.emit({ k: "if", cond: dead.index, then: skipList, else: [] });
        },
        bind: (ordinal) => {
          if (seqTemp === undefined || slotCursor === undefined) return;
          if (!isMap) {
            // Set: the element rides the key field, owned for the iteration.
            const keyKh = this.compositeKeyHelpers(keyType);
            const keyIsBox = keyKh !== undefined && groupTypeMembers(keyType) !== undefined;
            const loopVar = this.makeLocal(keyType, bindName, false, false);
            const elemTmp = this.newTemp(keyIsBox ? keyKh!.boxType : keyType, "forElem");
            this.emitTableWalkCall(this.tableEntryFunc("key", keyType), seqTemp, seqType, slotCursor, this.tableHeapFlag("key", keyType), elemTmp, this.f32ResultConv(keyType));
            if (keyIsBox) {
              this.emit({ k: "declareLocal", local: loopVar.index });
              this.unboxCompositeKey(elemTmp, keyType, keyKh!, loopVar, "forSet");
            } else {
              this.emit({ k: "declareLocal", local: loopVar.index, init: elemTmp.index });
            }
            this.declareInScope(bindName, loopVar);
            return;
          }
          // Map: the pair is the binding's value and a tuple is a heap
          // struct, so each iteration allocates the one pair the binding
          // owns (the iteration-end drop releases it).
          const loopVar = this.makeLocal(elemType, bindName, false, false);
          const pair = this.newTemp(elemType, "forPair");
          const pairKeyKh = this.compositeKeyHelpers(keyType);
          // A `value struct` key rides the box POINTER, not the group.
          const kTemp = this.newTemp(
            pairKeyKh !== undefined && groupTypeMembers(keyType) !== undefined ? pairKeyKh.boxType : keyType,
            "forKey",
          );
          this.emitTableWalkCall(this.tableEntryFunc("key", keyType), seqTemp, seqType, slotCursor, this.tableHeapFlag("key", keyType), kTemp, this.f32ResultConv(keyType));
          const vTemp = this.newTemp(valType!, "forVal");
          this.emitTableWalkCall(this.tableEntryFunc("val", valType!), seqTemp, seqType, slotCursor, this.tableHeapFlag("val", valType!), vTemp, this.f32ResultConv(valType!));
          const pairDef = elemType.kind === "struct" ? elemType.def : undefined;
          const fields: IrFieldInit[] = [];
          if (pairDef !== undefined && wasmOf(keyType) !== "none") {
            const pairKeyMembers = groupTypeMembers(keyType);
            if (pairKeyKh !== undefined && pairKeyMembers !== undefined) {
              // The key embeds member-wise: the box pointer the walker
              // handed back unboxes into the pair's own inline members.
              const boxDef = (pairKeyKh.boxType as StructType).def;
              const pairBase = pairDef.fields[0]?.offset ?? 12;
              pairKeyMembers.forEach((slot: ValueStructMember, i: number) => {
                const m = this.newTemp(slot.type, "forPair.key");
                this.emit({ k: "loadField", dst: m.index, local: kTemp.index, offset: boxDef.fields[i]!.offset, wasm: wasmOf(slot.type) as WasmVal, heap: false });
                fields.push({ offset: pairBase + slot.offset, src: m.index, wasm: wasmOf(slot.type) as WasmVal });
              });
            } else {
              fields.push({ offset: pairDef.fields[0]?.offset ?? 12, src: kTemp.index, wasm: wasmOf(keyType) as WasmVal });
            }
          }
          if (pairDef !== undefined && wasmOf(valType!) !== "none") {
            fields.push({ offset: pairDef.fields[1]?.offset ?? 16, src: vTemp.index, wasm: wasmOf(valType!) as WasmVal });
          }
          this.emit({
            k: "allocStruct",
            dst: pair.index,
            typeId: pairDef?.typeId ?? 0,
            size: pairDef?.size ?? 0,
            fields,
          });
          this.emit({ k: "declareLocal", local: loopVar.index, init: pair.index });
          this.declareInScope(bindName, loopVar);
        },
        step: () => {
          if (slotCursor !== undefined) this.emitIntStepBy(slotCursor, 1);
        },
      };
    }

    // Ranges and fixed arrays never reach here (the checker refuses both in
    // a zip header); anything else was refused with the iterate law.
    return undefined;
  }

  /**
   * Emit the end-of-iteration step: advance the counter / index, so that it
   * runs on every path back to the loop head (normal fall-through and
   * `continue` alike).
   *
   * Inclusive ranges guard the increment with `if ctr == end { break }`:
   * stepping past the bound first would wrap the counter (an i64 range ending
   * at i64 max, or an i32 one at i32 max, would otherwise wrap negative and
   * satisfy `<= end` forever). Comparing before incrementing keeps the step in
   * range: it only runs while ctr < end, so ctr + 1 never overflows.
   */
  emitForStep(ctx: LoopCtx): void {
    if (ctx.kind === "while") return;
    if (ctx.kind === "forDynamic") {
      // The streaming walks step: the next wrapper re-binds in
      // place (the RC reinit law drops the previous wrapper) and the done
      // flag re-reads — the same two doors the loop head ran, so a
      // `continue` pulls the next step exactly like a natural fall-through.
      const wrap = ctx.stepWrap!;
      const it = ctx.iterator!;
      this.emit({ k: "call", dst: wrap.index, func: "dynamic__next", args: [it.index], borrowArgs: true });
      this.emit({ k: "call", dst: ctx.doneLocal!.index, func: "dynamic__doneOf", args: [wrap.index], borrowArgs: true });
      return;
    }
    if (ctx.kind === "forIterator") {
      // The iterator loop steps: one `next` pull re-binds the answer in
      // place (the RC reinit law drops the previous answer) — the same pull
      // the loop head ran, so a `continue` advances the iterator exactly
      // like a natural fall-through. The condition re-reads the tag against
      // the same `None` index.
      const stepOpt = ctx.stepOpt!;
      const it = ctx.iterator!;
      this.emitIteratorNext(it, stepOpt, ctx.nextMangled!, it.type);
      return;
    }
    if (ctx.kind === "forZip") {
      // The shared ordinal counts YIELDED iterations (a dead-slot skip
      // continues without it), and each side advances its own private cursor:
      // the table side's slot walk, the string side's byte decode step.
      if (ctx.cursor !== undefined) this.emitIntStepBy(ctx.cursor, 1);
      for (const side of ctx.zip ?? []) side.step();
      return;
    }
    if (ctx.kind === "forTable") {
      // Advance the slot cursor; the element ordinal counts YIELDED elements,
      // so it steps only here (the dead-slot skip steps the cursor alone).
      this.emitIntStepBy(ctx.cursor!, 1);
      if (ctx.ordinal !== undefined) this.emitIntStepBy(ctx.ordinal, 1);
      return;
    }
    if (ctx.kind === "forString") {
      // Advance the byte cursor by the step the decoder answered this
      // iteration (1..4), and the character ordinal by one.
      if (ctx.stepLocal === undefined) return;
      const step = this.newTemp(I32_TYPE, "forStepVal");
      this.emit({ k: "loadLocal", dst: step.index, src: ctx.stepLocal.index, wasm: "i32" });
      const next = this.newTemp(I32_TYPE, "forNext");
      this.emit({ k: "binop", dst: next.index, op: "add", wasm: "i32", lhs: ctx.cursor!.index, rhs: step.index });
      this.emit({ k: "storeLocal", dst: ctx.cursor!.index, src: next.index, wasm: "i32" });
      if (ctx.ordinal !== undefined) this.emitIntStepBy(ctx.ordinal, 1);
      return;
    }
    if (ctx.kind === "forRange") {
      if (ctx.inclusive && ctx.end !== undefined) {
        const lhs = this.newTemp(ctx.cursor!.type, "forEqL");
        this.emit({ k: "loadLocal", dst: lhs.index, src: ctx.cursor!.index, wasm: ctx.cursor!.wasm as WasmVal });
        const rhs = this.newTemp(ctx.cursor!.type, "forEqR");
        this.emit({ k: "loadLocal", dst: rhs.index, src: ctx.end.index, wasm: ctx.end.wasm as WasmVal });
        const isLast = this.newTemp(BOOL_TYPE, "forLast");
        this.emit({
          k: "binop",
          dst: isLast.index,
          op: "eq",
          wasm: ctx.cursor!.wasm === "none" ? "i32" : ctx.cursor!.wasm,
          lhs: lhs.index,
          rhs: rhs.index,
        });
        this.emit({ k: "if", cond: isLast.index, then: [{ k: "brk" }], else: [] });
      }
      const one = this.newTemp(ctx.cursor!.type, "forOne");
      this.emit({ k: "const", dst: one.index, wasm: ctx.cursor!.wasm === "none" ? "i32" : ctx.cursor!.wasm, value: 1 });
      const next = this.newTemp(ctx.cursor!.type, "forNext");
      this.emit({
        k: "binop",
        dst: next.index,
        op: "add",
        wasm: ctx.cursor!.wasm === "none" ? "i32" : ctx.cursor!.wasm,
        lhs: ctx.cursor!.index,
        rhs: one.index,
      });
      this.emit({ k: "storeLocal", dst: ctx.cursor!.index, src: next.index, wasm: ctx.cursor!.wasm as WasmVal });
      return;
    }
    // forArray: advance the element index by one.
    this.emitIntStepBy(ctx.cursor!, 1);
  }

  /** `local += n` for an i32 cursor/ordinal local (the for-loop steppers). */
  emitIntStepBy(local: IrLocal, n: number): void {
    const one = this.newTemp(I32_TYPE, "forOne");
    this.emit({ k: "const", dst: one.index, wasm: "i32", value: n });
    const next = this.newTemp(I32_TYPE, "forNext");
    this.emit({ k: "binop", dst: next.index, op: "add", wasm: "i32", lhs: local.index, rhs: one.index });
    this.emit({ k: "storeLocal", dst: local.index, src: next.index, wasm: "i32" });
  }
};
}
