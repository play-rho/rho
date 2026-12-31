// The lowering pass, binary operators, comparisons, equality walks, try, casts, division by constant.

import {
  BinaryExpr,
  CastExpr,
  Expr,
  IntLitExpr,
  TryExpr,
} from "../ast.js";
import type { Span } from "../span.js";
import {
  IrBinOp,
  IrInstr,
  IrLocal,
  TRAP_KIND_NEG_LEN,
} from "../ir.js";
import { groupTypeMembers, 
  RhoType,
  StructDef,
  ValueStructMember,
  WasmVal,
  inlineEnumMembers,
  isHeap,
  isSlice,
  simdFamilyOf,
  valueStructMembers,
  wasmOf,
} from "../types.js";
import { groupArrayLayout } from "../grouparray.js";
import { unboxedArrayElem, unboxedHelperName } from "./shared.js";
import {
  BINARY_IR_OP,
  BOOL_TYPE,
  simdLaneBinOp,
  F32_TYPE,
  F64_TYPE,
  I32_TYPE,
  I64_TYPE,
  arrayElemSuffix,
  guardedGroupElemMask,
  irOpForCompare,
  irOpForDivRem,
  irOpForRightShift,
  isByteType,
  isStringType,
  masksByteResult,
  narrowLawOf,
} from "./shared.js";
import type { LowererCtor } from "./core.js";


/**
 * The handle object's id word: the host object-table id sits at
 * +16 (header 16, then the namespace word at +12, the id at +16). Equality
 * reads exactly this word — one declaration is one namespace, so the pair
 * compares by the id alone.
 */
const HANDLE_ID_OFFSET = 16;

export function WithBinary<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {

  /**
   * Shift counts may have any int type, but the wasm shift instruction needs
   * both operands at the left operand's width. Widen an i32 count to i64, or
   * wrap an i64 count to i32; both keep the low bits the shift actually uses.
   */
  convertShiftCount(count: IrLocal, leftType: RhoType): IrLocal {
    const from = count.wasm;
    const to = wasmOf(leftType);
    if ((from === "i32" || from === "i64") && (to === "i32" || to === "i64") && from !== to) {
      const converted = this.newTemp(leftType, "shiftCount");
      this.emit({ k: "convertInt", dst: converted.index, src: count.index, to });
      return converted;
    }
    return count;
  }

  lowerBinary(expr: BinaryExpr, dst: IrLocal | undefined): void {
    // Short-circuit logical operators
    if (expr.op === "&&" || expr.op === "||") {
      if (dst === undefined) {
        this.evalExpr(expr.left, undefined);
        this.evalExpr(expr.right, undefined);
        return;
      }
      this.emit({ k: "declareLocal", local: dst.index });
      const lhsTemp = this.evalToTemp(expr.left, "lhs");
      if (lhsTemp === undefined) return;

      const thenList: IrInstr[] = [];
      const elseList: IrInstr[] = [];
      if (expr.op === "&&") {
        this.intoList(thenList, () => this.evalExpr(expr.right, dst));
        this.intoList(elseList, () => {
          this.emit({ k: "const", dst: dst.index, wasm: "i32", value: 0 });
        });
      } else {
        this.intoList(thenList, () => {
          this.emit({ k: "const", dst: dst.index, wasm: "i32", value: 1 });
        });
        this.intoList(elseList, () => this.evalExpr(expr.right, dst));
      }
      this.emit({ k: "if", cond: lhsTemp.index, then: thenList, else: elseList });
      return;
    }

    if (dst === undefined) {
      this.evalExpr(expr.left, undefined);
      this.evalExpr(expr.right, undefined);
      return;
    }

    // Overloaded operator: the checker resolved the node to an impl method.
    // The call consumes both operand references exactly like a method call;
    // `!=` negates the shared `eq` impl's result, and the ordering operators
    // compare the shared `cmp` impl's i32 result against zero.
    const opTarget = this.check.operatorCalls.get(expr);
    if (opTarget !== undefined) {
      const lhsTemp = this.evalToTemp(expr.left, "opLhs");
      const rhsTemp = this.evalToTemp(expr.right, "opRhs");
      if (lhsTemp === undefined || rhsTemp === undefined) return;
      if (expr.op === "!=") {
        const eqTemp = this.newTemp(BOOL_TYPE, "opEq");
        this.emit({ k: "call", dst: eqTemp.index, func: opTarget, args: [lhsTemp.index, rhsTemp.index] });
        this.emit({ k: "unop", dst: dst.index, op: "not", wasm: "i32", src: eqTemp.index });
      } else if (expr.op === "<" || expr.op === "<=" || expr.op === ">" || expr.op === ">=") {
        const cmpTemp = this.newTemp(I32_TYPE, "opCmp");
        this.emit({ k: "call", dst: cmpTemp.index, func: opTarget, args: [lhsTemp.index, rhsTemp.index] });
        const zero = this.newTemp(I32_TYPE, "opCmpZero");
        this.emit({ k: "const", dst: zero.index, wasm: "i32", value: 0 });
        this.emit({
          k: "binop",
          dst: dst.index,
          op: BINARY_IR_OP[expr.op],
          wasm: "i32",
          lhs: cmpTemp.index,
          rhs: zero.index,
        });
      } else {
        this.emit({ k: "call", dst: dst.index, func: opTarget, args: [lhsTemp.index, rhsTemp.index] });
      }
      return;
    }

    // Tuple structural equality: element-wise comparison, no impl involved.
    // Builtin collection equality (`Array[T]`, `[T; N]`, `Bytes`) rides the
    // same law one level up: the checker verified the element types (the
    // tuple wording's refusal names the offender), the expansions below do
    // the element-wise compares. `!=` negates the shared expansion's result.
    const eqCollectionType = this.check.collectionEqs.get(expr);
    if ((expr.op === "==" || expr.op === "!=") && eqCollectionType !== undefined) {
      if (dst === undefined) {
        // The answer is discarded; the operands still evaluate (and the RC
        // pass releases their temps) — nothing else to emit.
        this.evalExpr(expr.left, undefined);
        this.evalExpr(expr.right, undefined);
        return;
      }
      const lhsTemp = this.evalToTemp(expr.left, "eqLhs");
      const rhsTemp = this.evalToTemp(expr.right, "eqRhs");
      if (lhsTemp === undefined || rhsTemp === undefined) return;
      if (eqCollectionType.kind === "bytes") {
        // Bytewise equality: the hash-table key comparator (it reads both
        // buffers' bytes through their indirect data pointers), operands
        // borrowed — the temps die where the RC pass drops them.
        this.emit({
          k: "call",
          dst: dst.index,
          func: "rho_bytes_eq_borrow",
          args: [lhsTemp.index, rhsTemp.index],
          borrowArgs: true,
        });
      } else if (eqCollectionType.kind === "array") {
        this.emitArrayEq(lhsTemp, rhsTemp, eqCollectionType.elem, dst);
      } else if (isSlice(eqCollectionType)) {
        this.emitSliceEq(lhsTemp, rhsTemp, eqCollectionType.def.slice.elem, expr.span, dst);
      } else {
        this.emitFixArrayEq(lhsTemp, rhsTemp, eqCollectionType, dst);
      }
      if (expr.op === "!=") {
        this.emit({ k: "unop", dst: dst.index, op: "not", wasm: "i32", src: dst.index });
      }
      return;
    }
    // Builtin Bytes ordering (`<`, `<=`, `>`, `>=` — the checker verified
    // both sides are `Bytes`): one runtime compare answers the three-way
    // sign, the operator reads it against zero. Operands borrowed, exactly
    // like the equality sites above — the callee reads without consuming,
    // so the RC pass drops the temps where they die.
    const cmpCollectionType = this.check.collectionCmps.get(expr);
    if (cmpCollectionType !== undefined) {
      if (dst === undefined) {
        // The answer is discarded; the operands still evaluate (and the RC
        // pass releases their temps) — nothing else to emit.
        this.evalExpr(expr.left, undefined);
        this.evalExpr(expr.right, undefined);
        return;
      }
      const lhsTemp = this.evalToTemp(expr.left, "cmpLhs");
      const rhsTemp = this.evalToTemp(expr.right, "cmpRhs");
      if (lhsTemp === undefined || rhsTemp === undefined) return;
      const cmpTemp = this.newTemp(I32_TYPE, "bytesCmp");
      this.emit({
        k: "call",
        dst: cmpTemp.index,
        func: "rho_bytes_cmp_borrow",
        args: [lhsTemp.index, rhsTemp.index],
        borrowArgs: true,
      });
      const zero = this.newTemp(I32_TYPE, "bytesCmpZero");
      this.emit({ k: "const", dst: zero.index, wasm: "i32", value: 0 });
      this.emit({
        k: "binop",
        dst: dst.index,
        op: BINARY_IR_OP[expr.op],
        wasm: "i32",
        lhs: cmpTemp.index,
        rhs: zero.index,
      });
      return;
    }
    const tupleLeftType = this.typeOf(expr.left);
    if (
      (expr.op === "==" || expr.op === "!=") &&
      tupleLeftType.kind === "struct" &&
      tupleLeftType.def.isTuple
    ) {
      const lhsTemp = this.evalToTemp(expr.left, "eqLhs");
      const rhsTemp = this.evalToTemp(expr.right, "eqRhs");
      if (lhsTemp === undefined || rhsTemp === undefined) return;
      this.emitTupleCompare(lhsTemp, rhsTemp, tupleLeftType.def, dst);
      if (expr.op === "!=") {
        this.emit({ k: "unop", dst: dst.index, op: "not", wasm: "i32", src: dst.index });
      }
      return;
    }

    // Division / remainder by a constant POWER-OF-TWO divisor: the
    // shift-plus-bias strength reduction (the measured verdict keeps only
    // this window — the multiply-high magic path lost 1.1-2.0x to the
    // native division on the built-in engine and is gone; see
    // lab/results/i64-div-strength.json). Only i32/i64 left operands;
    // divisor 0 keeps the trapping runtime div and ±1 stay plain, so the
    // trap law (i32.MIN / -1 still traps) is preserved exactly.
    if ((expr.op === "/" || expr.op === "%") && dst !== undefined) {
      const lt = this.typeOf(expr.left);
      if (lt.kind === "prim" && (lt.name === "i32" || lt.name === "i64")) {
        const d = this.strengthDivRem ? this.constDivisorValue(expr.right, lt) : undefined;
        if (d !== undefined) {
          const lhsTemp = this.evalToTemp(expr.left, "lhs");
          if (lhsTemp !== undefined) {
            this.emitDivRemByConst(lhsTemp, d, expr.op === "%", lt, dst);
          }
          return;
        }
      }
    }

    const lhsTemp = this.evalToTemp(expr.left, "lhs");
    const rhsTemp = this.evalToTemp(expr.right, "rhs");
    if (lhsTemp === undefined || rhsTemp === undefined) return;

    const leftType = this.typeOf(expr.left);
    if (isStringType(leftType) && expr.op === "+") {
      // Concatenation: the helper consumes both operands.
      this.emit({ k: "call", dst: dst.index, func: "rho_str_concat", args: [lhsTemp.index, rhsTemp.index] });
      return;
    }
    if (isStringType(leftType) && (expr.op === "==" || expr.op === "!=")) {
      if (expr.op === "==") {
        this.emit({ k: "call", dst: dst.index, func: "rho_str_eq", args: [lhsTemp.index, rhsTemp.index] });
      } else {
        const eqTemp = this.newTemp(BOOL_TYPE, "strEq");
        this.emit({ k: "call", dst: eqTemp.index, func: "rho_str_eq", args: [lhsTemp.index, rhsTemp.index] });
        this.emit({ k: "unop", dst: dst.index, op: "not", wasm: "i32", src: eqTemp.index });
      }
      return;
    }
    // A handle pair compares by the host id: two bindings are the
    // same host object exactly when their objects carry one id word (the
    // namespace is the declaration's own — the checker refuses a cross-type
    // compare). Two loads and one i32 eq, no helper: the ids are scalars.
    if (leftType.kind === "handle" && (expr.op === "==" || expr.op === "!=")) {
      const lId = this.newTemp(I32_TYPE, "handleIdL");
      const rId = this.newTemp(I32_TYPE, "handleIdR");
      this.emit({ k: "loadField", dst: lId.index, local: lhsTemp.index, offset: HANDLE_ID_OFFSET, wasm: "i32", heap: false });
      this.emit({ k: "loadField", dst: rId.index, local: rhsTemp.index, offset: HANDLE_ID_OFFSET, wasm: "i32", heap: false });
      if (expr.op === "==") {
        this.emit({ k: "binop", dst: dst.index, op: "eq", wasm: "i32", lhs: lId.index, rhs: rId.index });
      } else {
        const eqTemp = this.newTemp(BOOL_TYPE, "handleEq");
        this.emit({ k: "binop", dst: eqTemp.index, op: "eq", wasm: "i32", lhs: lId.index, rhs: rId.index });
        this.emit({ k: "unop", dst: dst.index, op: "not", wasm: "i32", src: eqTemp.index });
      }
      return;
    }

    let rhsOperand = rhsTemp;
    if (expr.op === "<<" || expr.op === ">>") {
      rhsOperand = this.convertShiftCount(rhsTemp, leftType);
    }
    // The typed SIMD surface: the checker verified the family law, and the
    // family op derives from (operator, receiver family) — the same table
    // it judged with. One 0xFD instruction per operator, the same
    // instructions the method spelling emits; no RC traffic (pure values).
    const leftLanes = simdFamilyOf(leftType);
    if (leftLanes !== undefined) {
      const laneOp = simdLaneBinOp(expr.op, leftLanes);
      if (laneOp === undefined) throw new Error(`internal: no SIMD lane operator for '${expr.op}'`);
      this.emit({
        k: "binop",
        dst: dst.index,
        op: laneOp,
        wasm: "v128",
        lhs: lhsTemp.index,
        rhs: rhsOperand.index,
      });
      return;
    }
    // The narrow law: every arithmetic result on narrow operands (byte,
    // u16, i8, i16) is reduced to its width where the result is produced.
    const mask = narrowLawOf(leftType) !== undefined && masksByteResult(expr.op) ? narrowLawOf(leftType) : undefined;
    // The unsigned word picks its own instructions: u32 divides, orders and
    // shifts its bit pattern unsigned (udiv/urem, lt_u and twins, shr_u);
    // every other type keeps the signed table entry.
    const op =
      expr.op === ">>"
        ? irOpForRightShift(leftType)
        : expr.op === "/" || expr.op === "%"
          ? irOpForDivRem(expr.op, leftType)
          : expr.op === "<" || expr.op === "<=" || expr.op === ">" || expr.op === ">="
            ? irOpForCompare(BINARY_IR_OP[expr.op] as "lt" | "le" | "gt" | "ge", leftType)
            : BINARY_IR_OP[expr.op];
    const operandWasm = wasmOf(leftType);
    this.emit({
      k: "binop",
      dst: dst.index,
      op,
      wasm: operandWasm === "none" ? "i32" : operandWasm,
      lhs: lhsTemp.index,
      rhs: rhsOperand.index,
      ...(mask ? { mask } : {}),
      // A plain division keeps its site's span: the emitter puts it in the
      // trap record when the div would fault (kind 3), so a host can report
      // file:line:col. Reduced sites (constant divisor) never reach here.
      ...((expr.op === "/" || expr.op === "%") ? { span: expr.span } : {}),
      // Debug builds stamp source-level + - * with the same kind of marker:
      // the emitter's overflow check (kind 9) reads it (debugArithSpan gates
      // to i32/i64, so byte's mask law and the floats stay untouched).
      ...(expr.op === "+" || expr.op === "-" || expr.op === "*" ? this.debugArithSpan(leftType, expr.span) : {}),
    });
  }

  /**
   * Emit an element-wise tuple comparison of `lhs` and `rhs` (both locals
   * holding tuple objects of layout `def`) into the bool local `dst`. Every
   * element is read as a fresh reference and consumed by its own comparison —
   * `rho_str_eq` for string elements, a recursive element-wise compare for
   * nested tuples, a plain `eq` binop for scalars — and the results AND
   * together into `dst`. Elements the checker rejected for equality never
   * reach here.
   */
  /**
   * Structural equality of two boxed copies of one unboxed-element struct
   * (the Array[unboxed S] element law): every field compares at its boxed
   * offset — a scalar by value, a string by content (rho_str_eq), a
   * heap-typed field by identity (the word compare — two handles are equal
   * exactly when they name the same object, the boxed struct == law), a
   * nested inline group member-wise (its own words, recursively).
   */
  emitUnboxedStructCompare(lhs: IrLocal, rhs: IrLocal, def: StructDef, dst: IrLocal): void {
    let started = false;
    const emitFieldCompare = (
      lLocal: IrLocal,
      rLocal: IrLocal,
      fType: RhoType,
      offset: number,
      target: IrLocal,
    ): void => {
      const nested = groupTypeMembers(fType);
      if (nested !== undefined) {
        // A nested inline group: member words pairwise at their own widths.
        let subStarted = false;
        for (const m of nested) {
          const ml = this.newTemp(I32_TYPE, "eqNmL");
          this.emit({ k: "loadField", dst: ml.index, local: lLocal.index, offset: offset + m.offset, wasm: m.wasm === "v128" ? "v128" : (m.wasm as WasmVal), heap: false });
          const mr = this.newTemp(I32_TYPE, "eqNmR");
          this.emit({ k: "loadField", dst: mr.index, local: rLocal.index, offset: offset + m.offset, wasm: m.wasm === "v128" ? "v128" : (m.wasm as WasmVal), heap: false });
          const mTarget = subStarted ? this.newTemp(BOOL_TYPE, "eqNmCmp") : target;
          this.emit({
            k: "binop",
            dst: mTarget.index,
            op: "eq",
            wasm: m.wasm,
            lhs: ml.index,
            rhs: mr.index,
          });
          if (subStarted) {
            const mBoth = this.newTemp(BOOL_TYPE, "eqNmAll");
            this.emit({ k: "binop", dst: mBoth.index, op: "and", wasm: "i32", lhs: target.index, rhs: mTarget.index });
            this.emit({ k: "loadLocal", dst: target.index, src: mBoth.index, wasm: "i32" });
          }
          subStarted = true;
        }
        if (!subStarted) this.emit({ k: "const", dst: target.index, wasm: "i32", value: 1 });
        return;
      }
      if (isStringType(fType)) {
        this.emit({ k: "call", dst: target.index, func: "rho_str_eq", args: [lLocal.index, rLocal.index] });
        return;
      }
      const wasm = wasmOf(fType);
      this.emit({
        k: "binop",
        dst: target.index,
        op: "eq",
        wasm: (wasm === "none" ? "i32" : wasm) as WasmVal,
        lhs: lLocal.index,
        rhs: rLocal.index,
      });
    };
    const walk = (fields: { type: RhoType; offset: number; heap: boolean }[]): void => {
      for (const f of fields) {
        const wasm = wasmOf(f.type);
        if (wasm === "none") continue; // unit field: compares as nothing
        const l = this.newTemp(f.type, "eqUL");
        this.emit({
          k: "loadField",
          dst: l.index,
          local: lhs.index,
          offset: f.offset,
          wasm: wasm as WasmVal,
          heap: f.heap,
        });
        const r = this.newTemp(f.type, "eqUR");
        this.emit({
          k: "loadField",
          dst: r.index,
          local: rhs.index,
          offset: f.offset,
          wasm: wasm as WasmVal,
          heap: f.heap,
        });
        const target = started ? this.newTemp(BOOL_TYPE, "eqUCmp") : dst;
        emitFieldCompare(l, r, f.type, f.offset, target);
        if (!started) {
          started = true;
          continue;
        }
        const both = this.newTemp(BOOL_TYPE, "eqUAll");
        this.emit({ k: "binop", dst: both.index, op: "and", wasm: "i32", lhs: dst.index, rhs: target.index });
        this.emit({ k: "loadLocal", dst: dst.index, src: both.index, wasm: "i32" });
      }
    };
    walk(def.fields);
    if (!started) {
      this.emit({ k: "const", dst: dst.index, wasm: "i32", value: 1 });
    }
  }

  emitTupleCompare(lhs: IrLocal, rhs: IrLocal, def: StructDef, dst: IrLocal): void {
    let started = false;
    for (const field of def.fields) {
      const wasm = wasmOf(field.type);
      if (wasm === "none") continue; // unit element: compares as nothing
      const l = this.newTemp(field.type, "eqL");
      this.emit({
        k: "loadField",
        dst: l.index,
        local: lhs.index,
        offset: field.offset,
        wasm: wasm as WasmVal,
        heap: field.heap,
      });
      const r = this.newTemp(field.type, "eqR");
      this.emit({
        k: "loadField",
        dst: r.index,
        local: rhs.index,
        offset: field.offset,
        wasm: wasm as WasmVal,
        heap: field.heap,
      });
      const target = started ? this.newTemp(BOOL_TYPE, "eqCmp") : dst;
      if (isStringType(field.type)) {
        this.emit({ k: "call", dst: target.index, func: "rho_str_eq", args: [l.index, r.index] });
      } else if (field.type.kind === "struct" && field.type.def.isTuple) {
        this.emitTupleCompare(l, r, field.type.def, target);
      } else {
        this.emit({
          k: "binop",
          dst: target.index,
          op: "eq",
          wasm,
          lhs: l.index,
          rhs: r.index,
        });
      }
      if (!started) {
        started = true;
        continue;
      }
      const both = this.newTemp(BOOL_TYPE, "eqAll");
      this.emit({
        k: "binop",
        dst: both.index,
        op: "and",
        wasm: "i32",
        lhs: dst.index,
        rhs: target.index,
      });
      this.emit({ k: "loadLocal", dst: dst.index, src: both.index, wasm: "i32" });
    }
    if (!started) {
      // No comparable element (an all-unit tuple cannot be written — `()` is
      // unit — but guard anyway): equal iff both sides exist.
      this.emit({ k: "const", dst: dst.index, wasm: "i32", value: 1 });
    }
  }

  /**
   * Member-wise equality of two INLINE GROUP values (a value struct or fixed
   * array stored in an array slot, or an inline enum — its tag word plus
   * payload words — `emitElemEqCompare`'s group case): one `groupGet` pair
   * per flat member and a scalar compare each, folded with the same
   * and-chain the tuple compare runs. A group carries no heap members, so
   * every pair is one binop — no RC law rides the walk, and both sides are
   * read in place (no copies move). `all` is the group's own flat member
   * list (`valueStructMembers` or `inlineEnumMembers` — one shape both
   * group kinds share).
   */
  emitGroupCompare(lhs: IrLocal, rhs: IrLocal, all: ValueStructMember[], dst: IrLocal): void {
    let started = false;
    for (let k = 0; k < all.length; k++) {
      const m = all[k]!;
      const memberType = m.wasm === "i64" ? I64_TYPE : m.wasm === "f32" ? F32_TYPE : m.wasm === "f64" ? F64_TYPE : I32_TYPE;
      const l = this.newTemp(memberType, "geqL");
      this.emit({ k: "groupGet", dst: l.index, src: lhs.index, member: k, wasm: m.wasm });
      const r = this.newTemp(memberType, "geqR");
      this.emit({ k: "groupGet", dst: r.index, src: rhs.index, member: k, wasm: m.wasm });
      const target = started ? this.newTemp(BOOL_TYPE, "geqCmp") : dst;
      this.emit({
        k: "binop",
        dst: target.index,
        op: "eq",
        wasm: m.wasm,
        lhs: l.index,
        rhs: r.index,
      });
      if (!started) {
        started = true;
        continue;
      }
      const both = this.newTemp(BOOL_TYPE, "geqAll");
      this.emit({
        k: "binop",
        dst: both.index,
        op: "and",
        wasm: "i32",
        lhs: dst.index,
        rhs: target.index,
      });
      this.emit({ k: "loadLocal", dst: dst.index, src: both.index, wasm: "i32" });
    }
    if (!started) {
      // An empty group compares as equal (nothing to disagree on).
      this.emit({ k: "const", dst: dst.index, wasm: "i32", value: 1 });
    }
  }

  /**
   * The per-element equality of `l` and `r` (element type `t`) into bool
   * local `dst` — the one compare law every builtin equality site shares
   * (`==` on `Array[T]`/`[T; N]`, the `contains`/`indexOf` searches). A
   * scalar element is one binop; a string element rides `rho_str_eq` (the
   * temps arrive owned; the helper consumes them); a Bytes element rides
   * the hash tables' borrowed comparator (`borrowArgs` — the callee reads
   * without consuming, so the RC pass drops the temps); a tuple element
   * recurses through the tuple's own field walk; a nested Array element
   * recurses through the collection expansion.
   */
  emitElemEqCompare(l: IrLocal, r: IrLocal, t: RhoType, dst: IrLocal): void {
    if (isStringType(t)) {
      this.emit({ k: "call", dst: dst.index, func: "rho_str_eq", args: [l.index, r.index] });
      return;
    }
    if (t.kind === "bytes") {
      this.emit({
        k: "call",
        dst: dst.index,
        func: "rho_bytes_eq_borrow",
        args: [l.index, r.index],
        borrowArgs: true,
      });
      return;
    }
    if (t.kind === "array") {
      this.emitArrayEq(l, r, t.elem, dst);
      return;
    }
    if (t.kind === "struct" && t.def.isTuple) {
      this.emitTupleCompare(l, r, t.def, dst);
      return;
    }
    if (t.kind === "struct" && t.def.value === true && t.def.slice === undefined) {
      // An inline group element (a value struct or fixed array stored in an
      // array slot): member-wise group reads — no heap members exist in a
      // value struct, so every pair is a plain scalar compare folded with
      // the and-chain.
      this.emitGroupCompare(l, r, valueStructMembers(t.def), dst);
      return;
    }
    if (t.kind === "struct" && unboxedArrayElem(t) !== undefined) {
      // An unboxed-struct element compares STRUCTURALLY (the value-struct
      // element law): the members at their boxed offsets — scalars by
      // value, a string field by content (the tuple compare's own law),
      // a heap-typed field by identity (the word compare), a nested
      // inline group member-wise. The boxed pointers arrived as fresh
      // element copies (the get law), so no aliasing question arises.
      this.emitUnboxedStructCompare(l, r, t.def, dst);
      return;
    }
    if (t.kind === "enum" && t.def.inline === true) {
      // An inline-enum element compares member-wise: the tag word (member 0)
      // plus the payload words — the same flat list the group array's buffer
      // laid the elements out at, one scalar compare per member, no impl
      // dispatch (the checker's eligibility walk guarantees every member is
      // a scalar or a nested group).
      this.emitGroupCompare(l, r, inlineEnumMembers(t.def), dst);
      return;
    }
    const wasm = wasmOf(t);
    this.emit({
      k: "binop",
      dst: dst.index,
      op: "eq",
      wasm: wasm === "none" ? "i32" : wasm,
      lhs: l.index,
      rhs: r.index,
    });
  }

  /**
   * Element-wise equality of two heap arrays (element type `elem`) into
   * bool local `dst`: unequal lengths answer false without touching any
   * element; equal lengths walk the index range, comparing each element
   * pair through `emitElemEqCompare` and stopping at the first mismatch.
   * Both arrays arrive as owned temps; every read dup's its receiver (the
   * get helper consumes the dup), so the arrays stay owned by the expansion
   * and the RC pass releases them at the enclosing frame's end — the same
   * discipline the for-loop's element reads use. The loop is the for-loop's
   * own IR shape (`while` over a cursor) with no user code inside: nothing
   * can label it, so the `brk` on a mismatch is the expansion's private
   * exit.
   */
  emitArrayEq(lhs: IrLocal, rhs: IrLocal, elem: RhoType, dst: IrLocal): void {
    const lenA = this.newTemp(I32_TYPE, "eqLenA");
    const lenArgA = this.newTemp(lhs.type, "eqLenArgA");
    this.emit({ k: "loadLocal", dst: lenArgA.index, src: lhs.index, wasm: "i32" });
    this.emit({ k: "call", dst: lenA.index, func: "rho_array_len", args: [lenArgA.index] });
    const lenB = this.newTemp(I32_TYPE, "eqLenB");
    const lenArgB = this.newTemp(rhs.type, "eqLenArgB");
    this.emit({ k: "loadLocal", dst: lenArgB.index, src: rhs.index, wasm: "i32" });
    this.emit({ k: "call", dst: lenB.index, func: "rho_array_len", args: [lenArgB.index] });
    // dst := len(lhs) == len(rhs) — the gate, written before any branch.
    this.emit({ k: "binop", dst: dst.index, op: "eq", wasm: "i32", lhs: lenA.index, rhs: lenB.index });
    // The element walk only runs when the gate opened: unequal lengths
    // answer false without touching a single element.
    const eqLen = this.newTemp(BOOL_TYPE, "eqLenGate");
    this.emit({ k: "binop", dst: eqLen.index, op: "eq", wasm: "i32", lhs: lenA.index, rhs: lenB.index });
    const walkInstrs: IrInstr[] = [];
    this.intoList(walkInstrs, () => {
      this.emitArrayEqWalk(lhs, rhs, elem, lenA, dst);
    });
    this.emit({ k: "if", cond: eqLen.index, then: walkInstrs, else: [] });
  }

  /**
   * The equality walk proper, run only under the length gate: both arrays
   * have equal lengths here, so every cursor read lands in range on both
   * sides.
   */
  emitArrayEqWalk(lhs: IrLocal, rhs: IrLocal, elem: RhoType, lenA: IrLocal, dst: IrLocal): void {
    const cursor = this.newTemp(I32_TYPE, "eqIdx");
    this.emit({ k: "const", dst: cursor.index, wasm: "i32", value: 0 });
    const condTemp = this.newTemp(BOOL_TYPE, "eqCond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const l = this.newTemp(I32_TYPE, "eqCmpL");
      this.emit({ k: "loadLocal", dst: l.index, src: cursor.index, wasm: "i32" });
      const r = this.newTemp(I32_TYPE, "eqCmpR");
      this.emit({ k: "loadLocal", dst: r.index, src: lenA.index, wasm: "i32" });
      this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: l.index, rhs: r.index });
    });
    const bodyInstrs: IrInstr[] = [];
    this.intoList(bodyInstrs, () => {
      const x = this.emitMethodElemRead(lhs, cursor, elem, "eqElemL");
      const y = this.emitMethodElemRead(rhs, cursor, elem, "eqElemR");
      const cmp = this.newTemp(BOOL_TYPE, "eqElemCmp");
      if (x !== undefined && y !== undefined) {
        this.emitElemEqCompare(x, y, elem, cmp);
      } else {
        // A zero-width element (unit): nothing to compare, always equal.
        this.emit({ k: "const", dst: cmp.index, wasm: "i32", value: 1 });
      }
      // if (!cmp) { dst = false; break }
      const failed = this.newTemp(BOOL_TYPE, "eqGoOn");
      this.emit({ k: "unop", dst: failed.index, op: "not", wasm: "i32", src: cmp.index });
      const thenList: IrInstr[] = [];
      this.intoList(thenList, () => {
        const zero = this.newTemp(BOOL_TYPE, "eqFail");
        this.emit({ k: "const", dst: zero.index, wasm: "i32", value: 0 });
        this.emit({ k: "storeLocal", dst: dst.index, src: zero.index, wasm: "i32" });
        this.emit({ k: "brk" });
      });
      this.emit({ k: "if", cond: failed.index, then: thenList, else: [] });
      // cursor += 1
      const one = this.newTemp(I32_TYPE, "eqStep");
      this.emit({ k: "const", dst: one.index, wasm: "i32", value: 1 });
      const next = this.newTemp(I32_TYPE, "eqNext");
      this.emit({ k: "binop", dst: next.index, op: "add", wasm: "i32", lhs: cursor.index, rhs: one.index });
      this.emit({ k: "storeLocal", dst: cursor.index, src: next.index, wasm: "i32" });
    });
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * Member-wise equality of two fixed arrays (an inline group of scalar
   * members) into bool local `dst`: one `groupGet` per member pair and the
   * shared compare — a heap member read yields the member's own reference
   * discipline (the RC pass sees the group reads exactly like `p.name`
   * field reads), a nested heap array member recurses. Zero-width members
   * (unit) compare as nothing. No loop: a fixed array's length is part of
   * its type, so the expansion is straight-line.
   */
  emitFixArrayEq(lhs: IrLocal, rhs: IrLocal, type: RhoType, dst: IrLocal): void {
    if (type.kind !== "struct") return; // the checker only routes fixarray types here
    const members = valueStructMembers(type.def);
    let started = false;
    for (const m of members) {
      const l = this.newTemp(m.type, "fixEqL");
      this.emit({ k: "groupGet", dst: l.index, src: lhs.index, member: m.index, wasm: m.wasm as WasmVal });
      const r = this.newTemp(m.type, "fixEqR");
      this.emit({ k: "groupGet", dst: r.index, src: rhs.index, member: m.index, wasm: m.wasm as WasmVal });
      if (l.wasm === "none") continue;
      const target = started ? this.newTemp(BOOL_TYPE, "fixEqCmp") : dst;
      this.emitElemEqCompare(l, r, m.type, target);
      if (!started) {
        started = true;
        continue;
      }
      const both = this.newTemp(BOOL_TYPE, "fixEqAll");
      this.emit({ k: "binop", dst: both.index, op: "and", wasm: "i32", lhs: dst.index, rhs: target.index });
      this.emit({ k: "storeLocal", dst: dst.index, src: both.index, wasm: "i32" });
    }
    if (!started) {
      // No comparable member: equal iff both sides exist.
      this.emit({ k: "const", dst: dst.index, wasm: "i32", value: 1 });
    }
  }

  /**
   * Element-wise equality of two slice views (element type `elem`) into bool
   * local `dst`: unequal window lengths answer false without touching any
   * element; equal lengths walk the windows' indexes, comparing each element
   * pair through the views' own bounds-checked reads (`s[i]`'s exact check
   * and trap record) and `emitElemEqCompare`, stopping at the first mismatch.
   * Both views arrive as temps of the anonymous three-word group — pure
   * scalar words, so every read is groupGets plus the unchecked helper over
   * the borrowed owner pointer, no RC traffic anywhere: the views hold no
   * reference of their own and the owner's own slot keeps the region alive.
   * The loop is the for-loop's own IR shape (`while` over a cursor) with no
   * user code inside: nothing can label it, so the `brk` on a mismatch is
   * the expansion's private exit.
   */
  emitSliceEq(lhs: IrLocal, rhs: IrLocal, elem: RhoType, span: Span, dst: IrLocal): void {
    const lenA = this.newTemp(I32_TYPE, "eqLenA");
    this.emit({ k: "groupGet", dst: lenA.index, src: lhs.index, member: 2, wasm: "i32" });
    const lenB = this.newTemp(I32_TYPE, "eqLenB");
    this.emit({ k: "groupGet", dst: lenB.index, src: rhs.index, member: 2, wasm: "i32" });
    // dst := lhs.len == rhs.len — the gate, written before any branch.
    this.emit({ k: "binop", dst: dst.index, op: "eq", wasm: "i32", lhs: lenA.index, rhs: lenB.index });
    // The element walk only runs when the gate opened: unequal lengths
    // answer false without touching a single element.
    const eqLen = this.newTemp(BOOL_TYPE, "eqLenGate");
    this.emit({ k: "binop", dst: eqLen.index, op: "eq", wasm: "i32", lhs: lenA.index, rhs: lenB.index });
    const walkInstrs: IrInstr[] = [];
    this.intoList(walkInstrs, () => {
      this.emitSliceEqWalk(lhs, rhs, elem, span, lenA, dst);
    });
    this.emit({ k: "if", cond: eqLen.index, then: walkInstrs, else: [] });
  }

  /**
   * The slice equality walk proper, run only under the length gate: both
   * views have equal lengths here, so every cursor read lands in range on
   * both sides (each view's own check still runs — `s[i]`'s law, not the
   * unchecked hatch).
   */
  emitSliceEqWalk(lhs: IrLocal, rhs: IrLocal, elem: RhoType, span: Span, lenA: IrLocal, dst: IrLocal): void {
    const cursor = this.newTemp(I32_TYPE, "eqIdx");
    this.emit({ k: "const", dst: cursor.index, wasm: "i32", value: 0 });
    const condTemp = this.newTemp(BOOL_TYPE, "eqCond");
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const l = this.newTemp(I32_TYPE, "eqCmpL");
      this.emit({ k: "loadLocal", dst: l.index, src: cursor.index, wasm: "i32" });
      const r = this.newTemp(I32_TYPE, "eqCmpR");
      this.emit({ k: "loadLocal", dst: r.index, src: lenA.index, wasm: "i32" });
      this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: l.index, rhs: r.index });
    });
    const bodyInstrs: IrInstr[] = [];
    this.intoList(bodyInstrs, () => {
      const x = this.emitSliceElemRead(lhs, cursor, elem, span, "eqElemL");
      const y = this.emitSliceElemRead(rhs, cursor, elem, span, "eqElemR");
      const cmp = this.newTemp(BOOL_TYPE, "eqElemCmp");
      if (x !== undefined && y !== undefined) {
        this.emitElemEqCompare(x, y, elem, cmp);
      } else {
        // A zero-width element (unit): nothing to compare, always equal.
        this.emit({ k: "const", dst: cmp.index, wasm: "i32", value: 1 });
      }
      // if (!cmp) { dst = false; break }
      const failed = this.newTemp(BOOL_TYPE, "eqGoOn");
      this.emit({ k: "unop", dst: failed.index, op: "not", wasm: "i32", src: cmp.index });
      const thenList: IrInstr[] = [];
      this.intoList(thenList, () => {
        const zero = this.newTemp(BOOL_TYPE, "eqFail");
        this.emit({ k: "const", dst: zero.index, wasm: "i32", value: 0 });
        this.emit({ k: "storeLocal", dst: dst.index, src: zero.index, wasm: "i32" });
        this.emit({ k: "brk" });
      });
      this.emit({ k: "if", cond: failed.index, then: thenList, else: [] });
      // cursor += 1
      const one = this.newTemp(I32_TYPE, "eqStep");
      this.emit({ k: "const", dst: one.index, wasm: "i32", value: 1 });
      const next = this.newTemp(I32_TYPE, "eqNext");
      this.emit({ k: "binop", dst: next.index, op: "add", wasm: "i32", lhs: cursor.index, rhs: one.index });
      this.emit({ k: "storeLocal", dst: cursor.index, src: next.index, wasm: "i32" });
    });
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  /**
   * One bounds-checked element read against a slice temp — `s[idx]` with the
   * view's own check and trap record (the kind-1 record carrying the site's
   * offset), then the unchecked helper over the borrowed owner word. Answers
   * undefined for a zero-width element (the read still runs; there is no
   * value).
   */
  emitSliceElemRead(slice: IrLocal, idx: IrLocal, elem: RhoType, span: Span, hint: string): IrLocal | undefined {
    const { owner, addr } = this.emitSliceAccessParts(slice, idx, span, true);
    if (isByteType(elem)) {
      const out = this.newTemp(I32_TYPE, hint);
      this.emit({
        k: "call",
        dst: out.index,
        func: "rho_bytes_get_unchecked",
        args: [owner.index, addr.index],
        borrowRecv: true,
        span,
      });
      return out;
    }
    // The trailing word: the plain family's no-op heap flag, or a GUARDED
    // group element's variant mask (the body reads it under the element
    // tag's guard).
    const heapFlag = this.emitConstI32(guardedGroupElemMask(elem) ?? (isHeap(elem) ? 1 : 0), `${hint}Heap`);
    // A group element rides the get family's `_b` twin: the view's owner
    // word is a kept reference, and the owned body's release freed the array
    // under the live view (the audit's phantom-release finding).
    const groupElem = groupArrayLayout(elem) !== undefined;
    const funcName = `rho_array_get${arrayElemSuffix(elem)}_unchecked${groupElem ? "_b" : ""}`;
    const out = this.newTemp(elem, hint);
    if (out.wasm === "none") {
      this.emit({
        k: "call",
        func: funcName,
        args: [owner.index, addr.index, heapFlag.index],
        borrowRecv: true,
        span,
      });
      return undefined;
    }
    this.emit({
      k: "call",
      dst: out.index,
      func: funcName,
      args: [owner.index, addr.index, heapFlag.index],
      borrowRecv: true,
      resultConv: this.f32ResultConv(elem),
      span,
    });
    return out;
  }

  /**
   * One bounds-checked element read against an array temp — `a[idx]` with
   * the ordinary call law (a fresh dup'd receiver per read, the helper
   * consumes it; the span stages the trap site). Answers undefined for a
   * zero-width element (the read still runs; there is no value).
   */
  emitMethodElemRead(arr: IrLocal, idx: IrLocal, elem: RhoType | undefined, hint: string): IrLocal | undefined {
    const t = elem ?? BOOL_TYPE;
    // An unboxed-struct element boxes on read: the `s` get allocates the
    // boxed twin (the element's members copied in, handle fields dup'd) and
    // answers its pointer — the caller owns a fresh struct exactly like the
    // scalar read owns its scalar. The receiver rides borrowed.
    const ubRead = unboxedArrayElem(elem);
    if (ubRead !== undefined) {
      const recvU = this.newTemp(arr.type, `${hint}Recv`);
      this.emit({ k: "loadLocal", dst: recvU.index, src: arr.index, wasm: "i32" });
      const idxU = this.newTemp(I32_TYPE, `${hint}Idx`);
      this.emit({ k: "loadLocal", dst: idxU.index, src: idx.index, wasm: "i32" });
      const tagU = this.emitConstI32(ubRead.structTypeId, `${hint}Tag`);
      const outU = this.newTemp(t, hint);
      if (outU.wasm === "none") {
        this.emit({
          k: "call",
          func: unboxedHelperName("get", ubRead.layout, false),
          args: [recvU.index, idxU.index, tagU.index],
          borrowRecv: true,
        });
        return undefined;
      }
      this.emit({
        k: "call",
        dst: outU.index,
        func: unboxedHelperName("get", ubRead.layout, false),
        args: [recvU.index, idxU.index, tagU.index],
        borrowRecv: true,
      });
      return outU;
    }
    const recv = this.newTemp(arr.type, `${hint}Recv`);
    this.emit({ k: "loadLocal", dst: recv.index, src: arr.index, wasm: "i32" });
    const idxArg = this.newTemp(I32_TYPE, `${hint}Idx`);
    this.emit({ k: "loadLocal", dst: idxArg.index, src: idx.index, wasm: "i32" });
    // The trailing word: the plain family's no-op heap flag, or a GUARDED
    // group element's variant mask.
    const heapFlag = this.emitConstI32(guardedGroupElemMask(t) ?? (isHeap(t) ? 1 : 0), `${hint}Heap`);
    const out = this.newTemp(t, hint);
    if (out.wasm === "none") {
      this.emit({
        k: "call",
        func: `rho_array_get${arrayElemSuffix(t)}`,
        args: [recv.index, idxArg.index, heapFlag.index],
      });
      return undefined;
    }
    this.emit({
      k: "call",
      dst: out.index,
      func: `rho_array_get${arrayElemSuffix(t)}`,
      args: [recv.index, idxArg.index, heapFlag.index],
      resultConv: this.f32ResultConv(t),
    });
    return out;
  }

  /**
   * One bounds-checked element write into an array temp — `a[idx] = value`
   * with the ordinary call law (a fresh dup'd receiver per write; the set
   * helper drops the overwritten slot's old reference, which is the whole
   * RC story of the slide loops).
   */
  emitMethodElemWrite(
    arr: IrLocal,
    idx: IrLocal,
    value: IrLocal | undefined,
    elem: RhoType | undefined,
    hint: string,
  ): void {
    const t = elem ?? BOOL_TYPE;
    // An unboxed-struct element decomposes on write: the `s` set releases
    // the old element's handle words, copies the boxed struct's fields in
    // (handles dup'd) and releases the struct — the receiver rides borrowed.
    const ubWrite = unboxedArrayElem(elem);
    if (ubWrite !== undefined) {
      const recvW = this.newTemp(arr.type, `${hint}Recv`);
      this.emit({ k: "loadLocal", dst: recvW.index, src: arr.index, wasm: "i32" });
      const idxW = this.newTemp(I32_TYPE, `${hint}Idx`);
      this.emit({ k: "loadLocal", dst: idxW.index, src: idx.index, wasm: "i32" });
      const valW = value ?? idxW; // zero-width element: any i32 word fills the slot
      this.emit({
        k: "call",
        func: unboxedHelperName("set", ubWrite.layout, false),
        args: [recvW.index, idxW.index, valW.index],
        borrowRecv: true,
      });
      return;
    }
    const recv = this.newTemp(arr.type, `${hint}Recv`);
    this.emit({ k: "loadLocal", dst: recv.index, src: arr.index, wasm: "i32" });
    const idxArg = this.newTemp(I32_TYPE, `${hint}Idx`);
    this.emit({ k: "loadLocal", dst: idxArg.index, src: idx.index, wasm: "i32" });
    // The trailing word: the plain family's no-op heap flag, or a GUARDED
    // group element's variant mask (the body releases the overwritten word
    // under the old element tag's guard).
    const heapFlag = this.emitConstI32(guardedGroupElemMask(t) ?? (isHeap(t) ? 1 : 0), `${hint}Heap`);
    const valArg = value ?? idxArg; // zero-width element: any i32 word fills the slot
    this.emit({
      k: "call",
      func: `rho_array_set${arrayElemSuffix(t)}`,
      args: [recv.index, idxArg.index, valArg.index, heapFlag.index],
      argConv: [undefined, undefined, this.f32ArgConv(t), undefined],
    });
  }

  /**
   * The search loop behind `contains` and `indexOf`: one linear walk whose
   * per-element compare is `emitElemEqCompare` (the builtin equality law),
   * stopping at the first hit. `result` starts at 0 / -1 and takes 1 / the
   * cursor on a hit. The searched value arrives as one owned temp; every
   * iteration compares a fresh copy of it (the loadLocal-feeding-a-call
   * idiom the RC pass dups — the value stays owned by the call).
   */
  emitSearchLoop(
    a: IrLocal,
    v: IrLocal,
    elem: RhoType | undefined,
    result: IrLocal,
    hint: string,
    answerBool: boolean,
  ): void {
    const t = elem ?? BOOL_TYPE;
    // result := 0 (contains) / -1 (indexOf)
    const seed = this.emitConstI32(answerBool ? 0 : -1, `${hint}Miss`);
    this.emit({ k: "storeLocal", dst: result.index, src: seed.index, wasm: "i32" });
    const len = this.newTemp(I32_TYPE, `${hint}Len`);
    const lenArg = this.newTemp(a.type, `${hint}LenArg`);
    this.emit({ k: "loadLocal", dst: lenArg.index, src: a.index, wasm: "i32" });
    this.emit({ k: "call", dst: len.index, func: "rho_array_len", args: [lenArg.index] });
    const zero = this.emitConstI32(0, `${hint}Zero`);
    const cursor = this.newTemp(I32_TYPE, `${hint}I`);
    this.emit({ k: "loadLocal", dst: cursor.index, src: zero.index, wasm: "i32" });
    const condTemp = this.newTemp(BOOL_TYPE, `${hint}Cond`);
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const l = this.newTemp(I32_TYPE, `${hint}CmpL`);
      this.emit({ k: "loadLocal", dst: l.index, src: cursor.index, wasm: "i32" });
      const r = this.newTemp(I32_TYPE, `${hint}CmpR`);
      this.emit({ k: "loadLocal", dst: r.index, src: len.index, wasm: "i32" });
      this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: l.index, rhs: r.index });
    });
    const bodyInstrs: IrInstr[] = [];
    this.intoList(bodyInstrs, () => {
      const x = this.emitMethodElemRead(a, cursor, t, `${hint}Elem`);
      const cmp = this.newTemp(BOOL_TYPE, `${hint}Cmp`);
      if (x !== undefined) {
        const vIter = this.newTemp(t, `${hint}Val`);
        this.emit({ k: "loadLocal", dst: vIter.index, src: v.index, wasm: wasmOf(t) as WasmVal });
        this.emitElemEqCompare(x, vIter, t, cmp);
      } else {
        // A zero-width element (unit): equal to anything.
        this.emit({ k: "const", dst: cmp.index, wasm: "i32", value: 1 });
      }
      const thenList: IrInstr[] = [];
      this.intoList(thenList, () => {
        const hit: IrLocal = answerBool
          ? this.emitConstI32(1, `${hint}Yes`)
          : this.newTemp(I32_TYPE, `${hint}At`);
        if (!answerBool) {
          this.emit({ k: "loadLocal", dst: hit.index, src: cursor.index, wasm: "i32" });
        }
        this.emit({ k: "storeLocal", dst: result.index, src: hit.index, wasm: "i32" });
        this.emit({ k: "brk" });
      });
      this.emit({ k: "if", cond: cmp.index, then: thenList, else: [] });
      const one = this.emitConstI32(1, `${hint}Step`);
      const next = this.newTemp(I32_TYPE, `${hint}Next`);
      this.emit({ k: "binop", dst: next.index, op: "add", wasm: "i32", lhs: cursor.index, rhs: one.index });
      this.emit({ k: "storeLocal", dst: cursor.index, src: next.index, wasm: "i32" });
    });
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
  }

  lowerTry(expr: TryExpr, dst: IrLocal | undefined): void {
    const info = this.check.tryInfos.get(expr);
    if (info === undefined) {
      this.evalExpr(expr.expr, undefined);
      return;
    }
    const resTemp = this.evalToTemp(expr.expr, "tryRes");
    if (resTemp === undefined) return;

    const tagTemp = this.newTemp(I32_TYPE, "tryTag");
    const zeroTemp = this.newTemp(I32_TYPE, "okTag");
    const isOkTemp = this.newTemp(BOOL_TYPE, "isOk");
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

    const okVariant = info.resultType.def.variants[0]!;
    const okSlot = okVariant.slots[0]!;

    // The absent arm's shape differs by kind: an Option ride propagates the
    // payload-less None (no extraction at all), a Result ride carries the
    // Err payload through the early return.
    const isOptionRide = info.resultType.def.genericBase === "Option";

    // Declare the destination before the branch like the `&&`/`||` and
    // if-expression lowerings do. Without this, a heap payload written into
    // `dst` only on the Ok path makes the RC inserter home `dst` to the
    // then-branch frame, which drops it at branch end — before the statement
    // after the `?` consumes it (E9000, use after move). A pre-declared slot
    // keeps its home in the enclosing frame, so exactly one owner survives
    // the join: the Ok path's dup is consumed by the next read, and the Err
    // path returns without ever touching `dst`.
    if (dst !== undefined) {
      this.emit({ k: "declareLocal", local: dst.index });
    }

    const thenList: IrInstr[] = [];
    this.intoList(thenList, () => {
      if (dst !== undefined && wasmOf(info.okType) !== "none") {
        this.emit({
          k: "loadPayload",
          dst: dst.index,
          local: resTemp.index,
          slot: 0,
          offset: okSlot.offset,
          wasm: wasmOf(info.okType) as WasmVal,
          heap: okSlot.heap,
        });
      }
    });

    const elseList: IrInstr[] = [];
    this.intoList(elseList, () => {
      if (isOptionRide) {
        // None propagates: allocate the function's own None (payload-less,
        // the same shape every None construction takes) and early-return it.
        const retEnumTemp = this.newTemp(info.fnRetType, "tryRet");
        this.emitAllocEnum(
          { def: info.fnRetType.def, variantIndex: 1, payloadTypes: [] },
          retEnumTemp,
          [],
        );
        // The `?` is an exit of the function: inside an async fn the state
        // machine COMPLETES with the None (the parent's delivery closure
        // carries it onward); otherwise the defers run, last registered
        // first, before the frame actually returns.
        if (this.asyncPlan !== undefined) {
          this.awComplete(retEnumTemp);
          return;
        }
        this.emitDefersAll();
        this.emit({ k: "return", src: retEnumTemp.index });
        return;
      }
      const errVariant = info.resultType.def.variants[1]!;
      const errSlot = errVariant.slots[0]!;
      const errValTemp = this.newTemp(info.errType, "tryErr");
      const hasErrValue = wasmOf(info.errType) !== "none";
      if (hasErrValue) {
        this.emit({
          k: "loadPayload",
          dst: errValTemp.index,
          local: resTemp.index,
          slot: 0,
          offset: errSlot.offset,
          wasm: wasmOf(info.errType) as WasmVal,
          heap: errSlot.heap,
        });
      }
      // Cross-error-type `?`: the From impl's `from` method lifts the
      // extracted error into the function's error type. The call consumes the
      // extracted value (a plain function call's argument ownership), and the
      // converted value carries the rest of the early-return path.
      let errPayload: IrLocal = errValTemp;
      let errPayloadType = info.errType;
      if (info.fromFn !== undefined && info.convertedErrType !== undefined) {
        const converted = this.newTemp(info.convertedErrType, "tryFrom");
        this.emit({
          k: "call",
          dst: converted.index,
          func: info.fromFn,
          args: hasErrValue ? [errValTemp.index] : [],
        });
        errPayload = converted;
        errPayloadType = info.convertedErrType;
      }
      // `?` inside the program's Result-returning main short-circuits
      // straight to the failure epilogue: the diagnostic prints here, with
      // the `?` site as the position, and the run ends — no Result object is
      // built to return. The ending is a trap, and a trap runs no defers.
      if (this.resultMain !== undefined) {
        this.emitResultMainErrPayload(errPayload, errPayloadType, expr.span);
        return;
      }
      const retEnumTemp = this.newTemp(info.fnRetType, "tryRet");
      this.emitAllocEnum(
        { def: info.fnRetType.def, variantIndex: 1, payloadTypes: [errPayloadType] },
        retEnumTemp,
        [errPayload],
      );
      // The `?` is an exit of the function: inside an async fn the state
      // machine COMPLETES with the Err (the parent's delivery closure
      // carries it onward); otherwise the defers run, last registered
      // first, after the Err return value exists and before the frame
      // actually returns.
      if (this.asyncPlan !== undefined) {
        this.awComplete(retEnumTemp);
        return;
      }
      this.emitDefersAll();
      this.emit({ k: "return", src: retEnumTemp.index });
    });

    this.emit({ k: "if", cond: isOkTemp.index, then: thenList, else: elseList });
  }

  /** `expr as T`: evaluate the operand, then convert it into `dst`. */
  lowerCast(expr: CastExpr, dst: IrLocal | undefined): void {
    // The dynamic leaf conversion (`d as? T`): the checker resolved it to
    // the `dynamic.as.<T>` door. The receiver borrows exactly like a
    // method call's (the bridge only reads the shell's id word), the
    // argument list is the receiver alone, and the Result[T, JsError]
    // answer enters owned — the ordinary call's RC law drops the tree at
    // the binding's scope end.
    const asDoor = this.check.dynamicAsCasts.get(expr);
    if (asDoor !== undefined) {
      const recvArg = this.evalBorrowedReceiver(expr.expr);
      let recv = recvArg;
      if (recv === undefined) {
        const recvTemp = this.newTemp(this.typeOf(expr.expr), "asRecv");
        this.evalExpr(expr.expr, recvTemp);
        recv = recvTemp.index;
      }
      if (dst !== undefined && dst.wasm !== "none") {
        this.emit({ k: "call", dst: dst.index, func: asDoor, args: [recv], borrowArgs: true, span: expr.span });
      } else {
        this.emit({ k: "call", func: asDoor, args: [recv], borrowArgs: true, span: expr.span });
      }
      return;
    }
    // A conversion the project provides (`impl From[S] for T` for `as`,
    // `impl TryFrom[S] for T` answering `Result[T, E]` for `as?`): the plain
    // call the impl's method is, the operand its one argument. The RC
    // discipline is the ordinary call's — a heap operand moves into the
    // conversion, the reference dups when the operand is used again.
    const convFn = this.check.castCalls.get(expr);
    if (convFn !== undefined) {
      const arg = this.evalToTemp(expr.expr, "castArg");
      if (arg === undefined) return;
      if (dst !== undefined && dst.wasm !== "none") {
        this.emit({ k: "call", dst: dst.index, func: convFn, args: [arg.index], span: expr.span });
      } else {
        this.emit({ k: "call", func: convFn, args: [arg.index], span: expr.span });
      }
      return;
    }
    if (dst === undefined) {
      this.evalExpr(expr.expr, undefined);
      return;
    }
    const fromType = this.typeOf(expr.expr);
    // The checker recorded the resolved target type on the CastExpr itself.
    const toType = this.typeOf(expr);
    const srcTemp = this.evalToTemp(expr.expr, "cast");
    if (srcTemp === undefined) return;
    // `c as string`: the one cast whose answer is a heap value — the char's
    // UTF-8 encoding becomes a fresh one-character string, the same helper
    // the formatter's scalar path calls. The value owns its reference; the
    // RC discipline is the plain call's (allocation consumes nothing).
    if (fromType.kind === "prim" && fromType.name === "char" && toType.kind === "prim" && toType.name === "string") {
      this.emit({ k: "call", dst: dst.index, func: "rho_fmt_char", args: [srcTemp.index] });
      return;
    }
    this.emit({
      k: "convert",
      dst: dst.index,
      src: srcTemp.index,
      from: fromType,
      to: toType,
    });
  }

  emitConstI32(value: number, label: string): IrLocal {
    const t = this.newTemp(I32_TYPE, label);
    this.emit({ k: "const", dst: t.index, wasm: "i32", value });
    return t;
  }

  /**
   * An i32 const whose value is a funcref-table slot: a vtable-compare arm
   * (the downcast match's and the dyn-to-dyn upcast's slot identity). The
   * slot rides the const as `slotRef`, so the emitter's table compaction
   * keeps it and rewrites the value to the final numbering — the box's +12
   * word was stored through the same remap.
   */
  emitVtableSlotConst(slot: number, label: string): IrLocal {
    const t = this.newTemp(I32_TYPE, label);
    this.emit({ k: "const", dst: t.index, wasm: "i32", value: slot, slotRef: slot });
    return t;
  }

  emitConstI64(value: bigint, label: string): IrLocal {
    const t = this.newTemp(I64_TYPE, label);
    this.emit({ k: "const", dst: t.index, wasm: "i64", value });
    return t;
  }

  /**
   * The negative-count guard of the fill/tabulate constructors
   * (`Array.new(count, fill)` / `Array.new(count, fn(i) => …)` /
   * `Bytes.new(count, fill)`): a signed `count < 0` compare branches to the
   * kind-9 trap record with the count as computed and the call site as the
   * reported position — a length is data, not the capacity forms' clampable
   * hint. Emitted BEFORE the fill argument evaluates, so a negative count
   * runs nothing else of the call.
   */
  emitNegativeCountGuard(count: IrLocal, span: Span): void {
    const zero = this.emitConstI32(0, "neglen.zero");
    const cond = this.newTemp(BOOL_TYPE, "neglen.cond");
    this.emit({ k: "binop", dst: cond.index, op: "lt", wasm: "i32", lhs: count.index, rhs: zero.index });
    const kind = this.emitConstI32(TRAP_KIND_NEG_LEN, "neglen.kind");
    const zeroLength = this.emitConstI32(0, "neglen.zeroLength");
    const offset = this.emitConstI32(span.start, "neglen.offset");
    const msgPtr = this.emitConstI32(0, "neglen.msgPtr");
    const msgLen = this.emitConstI32(0, "neglen.msgLen");
    this.emit({
      k: "if",
      cond: cond.index,
      then: [
        {
          k: "call",
          func: "__rho_trap",
          args: [kind.index, count.index, zeroLength.index, offset.index, msgPtr.index, msgLen.index],
        },
      ],
      else: [],
    });
  }

  /**
   * The effective signed divisor of an integer literal (optionally written
   * behind a unary `-`), when division by it may be strength-reduced: the
   * left operand's type must be i32 or i64, the literal must be suffix-free
   * or carry the left type's own suffix, and its magnitude must stay
   * Number-exact (< 2^53). The value mirrors exactly what a plain `const`
   * lowering would produce — the literal wraps in the divisor's width, the
   * same window `i32.const`/`i64.const` apply. Divisor 0 keeps the runtime
   * div (it traps) and ±1 keep plain div (conservative), so every trap law —
   * including i32.MIN / -1 — is preserved unchanged.
   *
   * The kept window is powers of two ONLY (the measured verdict):
   * the shift-plus-bias rewrite is as fast as the native division on the
   * built-in engine and smaller in bytes, while the multiply-high magic
   * path measured 1.1-2.0x SLOWER than the native `div_s` on the same
   * engine (chained and throughput kernels, min-of-11 interleaved, load
   * 117-195 named in lab/results/i64-div-strength.json) and a wash on
   * wasmtime — so non-power-of-two constant divisors keep the native
   * division and the magic construction is gone from the tree.
   */
  constDivisorValue(e: Expr, lhsType: RhoType): bigint | undefined {
    if (lhsType.kind !== "prim" || (lhsType.name !== "i32" && lhsType.name !== "i64")) {
      return undefined;
    }
    let lit: IntLitExpr | undefined;
    let negative = false;
    if (e.kind === "IntLitExpr") {
      lit = e;
    } else if (e.kind === "UnaryExpr" && e.op === "-" && e.operand.kind === "IntLitExpr") {
      lit = e.operand;
      negative = true;
    }
    if (lit === undefined) return undefined;
    if (lit.suffix !== undefined && lit.suffix !== lhsType.name) return undefined;
    if (lit.value >= 1n << 53n) return undefined;
    const width = lhsType.name === "i64" ? 64 : 32;
    const d = BigInt.asIntN(width, negative ? -lit.value : lit.value);
    if (d === 0n || d === 1n || d === -1n) return undefined;
    // Powers of two only (the measured verdict above): the shift path.
    const ad = d < 0n ? -d : d;
    if ((ad & (ad - 1n)) !== 0n) return undefined;
    return d;
  }

  /**
   * Emit `lhs / d` or `lhs % d` for a constant signed divisor d (0, ±1 and
   * non-powers-of-two excluded by constDivisorValue — the measured verdict
   * keeps only the power-of-two window —
   * lab/results/i64-div-strength.json): the shift-plus-bias rewrite. Every
   * emitted instruction is a plain scalar IR op, so the RC and
   * operand-stack folding passes see nothing new. Signed division truncates
   * toward zero, and the rewrite is bit-identical to the runtime div/rem
   * (the differential tests pin this) including the trap corner: no divisor
   * handled here can trap.
   *
   * The remainder identity is `a % d = a - trunc(a/d) * d`; because the
   * truncated remainder carries the dividend's sign, `|trunc(a/d) * d| <=
   * |a|`, so neither the multiply nor the subtract can overflow.
   */
  emitDivRemByConst(lhs: IrLocal, d: bigint, rem: boolean, type: RhoType, dst?: IrLocal): IrLocal {
    const is64 = type.kind === "prim" && type.name === "i64";
    const w = is64 ? 64 : 32;
    const wasm: WasmVal = is64 ? "i64" : "i32";
    const out = dst !== undefined && dst.wasm !== "none" ? dst : this.newTemp(type, "divQ");
    const binop = (op: IrBinOp, l: IrLocal, r: IrLocal, into?: IrLocal, label = "divT"): IrLocal => {
      const t = into ?? this.newTemp(type, label);
      this.emit({ k: "binop", dst: t.index, op, wasm, lhs: l.index, rhs: r.index });
      return t;
    };
    const konst = (v: bigint | number, label: string): IrLocal =>
      is64 ? this.emitConstI64(BigInt(v), label) : this.emitConstI32(Number(v), label);
    const negate = (v: IrLocal): IrLocal => binop("add", binop("xor", v, konst(-1n, "divNeg1")), konst(1n, "divOne"));
    const ad = d < 0n ? -d : d;
    // trunc(a / 2^k) is the arithmetic shift with a sign-fill rounding bias
    // — floor semantics alone would round -2^k * |x| away from zero. Adding
    // (2^k - 1) exactly when a is negative gives ceil(a / 2^k) = trunc(a /
    // 2^k) for negative a, floor otherwise; no addition can overflow
    // (|bias| <= 2^(w-1) - 1 and a >= -2^(w-1) only when k = w-1, where
    // a + bias <= -1). A negative divisor negates the truncated quotient
    // (safe: |trunc(a/2^k)| <= 2^(w-2)).
    const k = ad.toString(2).length - 1;
    const signFill = binop("shr_s", lhs, konst(w - 1, "divSF"));
    const bias = binop("and", signFill, konst(is64 ? (1n << BigInt(k)) - 1n : (1 << k) - 1, "divBias"));
    const biased = binop("add", lhs, bias);
    const t = binop("shr_s", biased, konst(k, "divK"));
    const q = d > 0n ? t : negate(t);
    if (!rem) {
      if (q !== out) {
        this.emit({ k: "loadLocal", dst: out.index, src: q.index, wasm });
      }
      return out;
    }
    // a % d = a - trunc(a/d) * d (safe: the remainder carries a's sign).
    binop("sub", lhs, binop("mul", q, konst(d, "divD")), out);
    return out;
  }
};
}
