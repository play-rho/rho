// The constant initializer fold: the checker's one-time evaluation of the
// aggregate-literal and constant-expression family (an array, struct, enum
// or tuple literal — nested — or arithmetic/bitwise/cast expressions over
// constants of scalar type), moved out of the monomorphization module to
// keep the split-layout ceiling. The fold reads only the checked state the
// const collection already ran (`typeOf`, the constant registry, the enum
// constructor table) and reports through the checker's own error sink; the
// E0209 refusal for the shapes it does not accept stays with the caller
// (mono.ts's const collection).

import {
  ArrayLitExpr,
  BinaryExpr,
  BoolLitExpr,
  CallExpr,
  CastExpr,
  CharLitExpr,
  Expr,
  FloatLitExpr,
  IdentExpr,
  IntLitExpr,
  PathExpr,
  StringLitExpr,
  TupleExpr,
  StructLitExpr,
  UnaryExpr,
} from "../ast.js";
import { Span } from "../span.js";
import { PrimName, PrimType, RhoType } from "../types.js";
import type { Diagnostic } from "../span.js";
import { ConstDef, ConstScalarValue, ConstValue } from "./records.js";

/**
 * The checked state the fold reads: the per-expression types the const
 * initializer's own check recorded, the constant registry (a constant
 * expression names constants declared before it), the enum constructor
 * table (the checked constructor call recorded its variant) and the
 * checker's diagnostic sink (a fold-specific refusal reports through it).
 */
export interface ConstFoldCtx {
  readonly typeOf: Map<Expr, RhoType>;
  readonly consts: Map<string, ConstDef>;
  readonly enumCtors: Map<Expr, { def: import("../types.js").EnumDef; variantIndex: number; payloadTypes: RhoType[] }>;
  /** Present on the checker: the `as`/`as?` sites resolved to project conversions. */
  readonly castCalls?: Map<Expr, string>;
  /** Present on the checker: the layout-constant calls' compile-time i32 answers (`sizeOf(T)` and friends). */
  readonly constCalls?: Map<Expr, number>;
  error(message: string, span: Span, code?: string): Diagnostic | undefined;
}

/** The E0209 refusal for an initializer shape the constant law does not
 * accept. The message states the whole accepted set: the literals of the
 * declared type (scalars and aggregates, nested) and the constant
 * expressions over other constants of scalar type. */
export const CONST_INIT_LAW_MESSAGE =
  "constant initializer must be a literal of the declared type — a number, bool, char or string literal, an array, struct, enum or tuple literal (nested), or a constant expression over constants of scalar type (E0209); a computed value needs a zero-arg function or a local binding";

/** The fold's outcome: a value, a refusal that already reported, or a plain refusal. */
type ConstFoldOutcome = { ok: true; value: ConstValue } | { ok: false; reported: boolean };

/** The shared refusal answer for shapes the fold does not accept. */
const CONST_FOLD_REFUSED: { ok: false; reported: false } = { ok: false, reported: false };

/**
 * The int families the constant arithmetic folds over: `wide` runs in
 * BigInt (i64/u64), `narrow` in doubles masked to the type's width
 * (everything up to 32 bits, char included). Anything else (floats, bool,
 * string) is not a constant-arithmetic family.
 */
function constIntFamily(name: PrimName): "wide" | "narrow" | undefined {
  switch (name) {
    case "i64":
    case "u64":
      return "wide";
    case "i32":
    case "byte":
    case "u32":
    case "u16":
    case "i8":
    case "i16":
    case "char":
      return "narrow";
    default:
      return undefined;
  }
}

function signExtendN(v: number, bits: number): number {
  const shift = 32 - bits;
  return (v << shift) >> shift;
}

/**
 * Normalize one int leaf to its type's host reading: BigInt for the 64-bit
 * families (wrapped to the width, signed or unsigned), a double masked to
 * the width for the rest (i8/i16 sign-extended, the unsigned families
 * masked). The checker's literal law already range-checked adapted
 * literals, so the wrap only ever bites on computed values — the release
 * semantics the runtime arithmetic follows. Shared with the comptime
 * evaluator's arithmetic (checker/comptime.ts), which computes at the same
 * wrap law.
 */
export function constIntLeaf(type: PrimType, value: number | bigint): ConstScalarValue {
  switch (type.name) {
    case "i64": {
      const v = BigInt(value) & 0xffffffffffffffffn;
      return { k: "int", type, value: v >= 0x8000000000000000n ? v - 0x10000000000000000n : v };
    }
    case "u64":
      return { k: "int", type, value: BigInt(value) & 0xffffffffffffffffn };
    case "i32":
      return { k: "int", type, value: signExtendN(Number(value) & 0xffffffff, 32) };
    case "u32":
      return { k: "int", type, value: Number(value) >>> 0 };
    case "byte":
      return { k: "int", type, value: Number(value) & 255 };
    case "u16":
      return { k: "int", type, value: Number(value) & 65535 };
    case "i16":
      return { k: "int", type, value: signExtendN(Number(value) & 65535, 16) };
    case "i8":
      return { k: "int", type, value: signExtendN(Number(value) & 255, 8) };
    case "char":
      return { k: "char", type, value: Number(value) };
    default:
      return { k: "int", type, value: Number(value) };
  }
}

/**
 * Normalize one float leaf to its type's host reading: f32 rounds to binary32
 * (`Math.fround`) — every f32 literal and operation rounds once, the wasm
 * semantics — while f64 is the double itself. Shared with the comptime
 * evaluator (checker/comptime.ts), whose float leaves and results follow the
 * same law.
 */
export function constFloatLeaf(type: PrimType, value: number): ConstScalarValue {
  return { k: "float", type, value: type.name === "f32" ? Math.fround(value) : value };
}

/**
 * The numeric `as` cast over a folded scalar, with the runtime's own
 * semantics: int→int wraps to the target width (two's complement, the
 * narrow families read their signed/unsigned law), float→int saturates
 * (trunc_sat — toward zero, clamped to the domain, NaN to 0), int→float
 * converts exactly (f32 rounds, `Math.fround`), float→float demotes or
 * promotes. `undefined` for a pair the fold does not carry (the heap `as
 * string` ride, a bool source) — the shape refusal then answers.
 */
export function constFoldCast(from: ConstScalarValue, to: PrimType): ConstScalarValue | undefined {
  const fromName = from.type.name;
  // char as char / byte as char: the code point rides.
  if (to.name === "char") {
    if (fromName === "char") return from;
    if (fromName === "byte" && from.k === "int") {
      return { k: "char", type: to, value: Number(from.value) };
    }
    return undefined;
  }
  if (to.name === "f32" || to.name === "f64") {
    let f: number;
    if (from.k === "float") f = from.value;
    else if (from.k === "int" || from.k === "char") {
      // The unsigned source families read their unsigned law: byte/u16/u32
      // convert unsigned (the folded value already IS the unsigned reading).
      f = typeof from.value === "bigint" ? Number(from.value) : from.value;
    } else return undefined;
    return { k: "float", type: to, value: to.name === "f32" ? Math.fround(f) : f };
  }
  // Int targets.
  if (from.k !== "int" && from.k !== "char" && from.k !== "float") return undefined;
  const signedRanges: Partial<Record<string, [number, number]>> = {
    i8: [-128, 127],
    i16: [-32768, 32767],
    i32: [-2147483648, 2147483647],
  };
  const unsignedRanges: Partial<Record<string, [number, number]>> = {
    byte: [0, 255],
    u16: [0, 65535],
    u32: [0, 4294967295],
  };
  if (to.name === "i64" || to.name === "u64") {
    if (from.k === "float") {
      const f = from.value;
      if (Number.isNaN(f)) return { k: "int", type: to, value: 0n };
      const lo = to.name === "i64" ? -9223372036854775808n : 0n;
      const hi = to.name === "i64" ? 9223372036854775807n : 18446744073709551615n;
      const t = Math.trunc(f);
      const big = BigInt(t);
      return { k: "int", type: to, value: big < lo ? lo : big > hi ? hi : big };
    }
    const v = from.value;
    const big = typeof v === "bigint" ? v : BigInt(Math.trunc(v));
    if (to.name === "u64") return { k: "int", type: to, value: big & 0xffffffffffffffffn };
    const wrapped = big & 0xffffffffffffffffn;
    return {
      k: "int",
      type: to,
      value: wrapped >= 0x8000000000000000n ? wrapped - 0x10000000000000000n : wrapped,
    };
  }
  // A float source saturates (the runtime's trunc_sat with the narrow
  // clamp law); an int source WRAPS — the i32→byte cast is a mask, not a
  // clamp, the same two's-complement narrowing every int→int cast runs.
  if (from.k === "float") {
    let v: number;
    const f = from.value;
    if (Number.isNaN(f)) v = 0;
    else v = Math.trunc(f);
    const signed = signedRanges[to.name];
    if (signed !== undefined) {
      const clamped = v < signed[0] ? signed[0] : v > signed[1] ? signed[1] : v;
      return { k: "int", type: to, value: clamped | 0 };
    }
    const unsigned = unsignedRanges[to.name];
    if (unsigned !== undefined) {
      const clamped = v < unsigned[0] ? unsigned[0] : v > unsigned[1] ? unsigned[1] : v;
      return { k: "int", type: to, value: clamped >>> 0 };
    }
    return undefined;
  }
  return constIntLeaf(to, from.value);
}

/**
 * Evaluate a constant initializer to its compile-time value, once. The
 * accepted shapes: the aggregate literals of the declared type (array —
 * the `[T; N]` fixed form and its `[v; N]` repeat spelling included —
 * struct, tuple, and enum constructor, nested to any depth), and the
 * constant expressions over constants of scalar type: the arithmetic and
 * bitwise operators, the leading `-`, and the numeric `as` cast. The
 * expression's own types come from the check that just ran (`typeOf`),
 * so the fold reads the adapted types the annotation law fixed and cannot
 * disagree with the unify above. Arithmetic follows the release wrap law
 * (two's complement at the type's width; float→int casts saturate, the
 * runtime's trunc_sat) — the value is a constant, and a compile-time
 * computation has no debug stamp to honor.
 *
 * Returns `{ ok: false, reported: true }` after emitting a fold-specific
 * diagnostic (a division by zero); `{ ok: false, reported: false }` for a
 * shape the law refuses, where the caller supplies the E0209.
 */
export function foldConstInit(c: ConstFoldCtx, expr: Expr, expected: RhoType): ConstFoldOutcome {
  const leafType = c.typeOf.get(expr);
  switch (expr.kind) {
    case "IntLitExpr":
    case "FloatLitExpr":
    case "BoolLitExpr":
    case "CharLitExpr":
    case "StringLitExpr": {
      if (leafType === undefined || leafType.kind !== "prim") return CONST_FOLD_REFUSED;
      return { ok: true, value: constScalarLeaf(c, expr, leafType) };
    }
    case "IdentExpr": {
      // Another constant of scalar type. The declaration-order law holds:
      // a constant's initializer sees the constants registered before it,
      // exactly like a scalar-literal initializer's mention already does.
      const cnst = c.consts.get(expr.name);
      if (cnst === undefined) return CONST_FOLD_REFUSED;
      if (cnst.value !== undefined) {
        return cnst.value.k === "struct" || cnst.value.k === "array" || cnst.value.k === "enum"
          ? CONST_FOLD_REFUSED // the expression family reads scalars only
          : { ok: true, value: cnst.value };
      }
      const scalar = constScalarInitValue(c, cnst.init, cnst.type);
      return scalar !== undefined ? { ok: true, value: scalar } : CONST_FOLD_REFUSED;
    }
    case "UnaryExpr": {
      if (expr.op !== "-") return CONST_FOLD_REFUSED;
      const operand = foldConstInit(c, expr.operand, expected);
      if (!operand.ok) return operand;
      const v = operand.value;
      if (v.k === "int") {
        return { ok: true, value: constIntLeaf(v.type, -v.value) };
      }
      if (v.k === "float") return { ok: true, value: constFloatLeaf(v.type, -v.value) };
      return CONST_FOLD_REFUSED;
    }
    case "BinaryExpr": {
      const left = foldConstInit(c, expr.left, expected);
      if (!left.ok) return left;
      const right = foldConstInit(c, expr.right, expected);
      if (!right.ok) return right;
      return foldConstBinary(c, expr, left.value, right.value);
    }
    case "CastExpr": {
      // A conversion the project provides (`impl From`/`TryFrom`) is a call,
      // not a compile-time table entry: the constant initializer law refuses
      // it exactly as it refuses any call.
      if (c.castCalls?.has(expr)) return CONST_FOLD_REFUSED;
      const operand = foldConstInit(c, expr.expr, expected);
      if (!operand.ok) return operand;
      if (leafType === undefined || leafType.kind !== "prim") return CONST_FOLD_REFUSED;
      const from = operand.value;
      if (from.k !== "int" && from.k !== "char" && from.k !== "float") return CONST_FOLD_REFUSED;
      const cast = constFoldCast(from, leafType);
      return cast !== undefined ? { ok: true, value: cast } : CONST_FOLD_REFUSED;
    }
    case "ArrayLitExpr": {
      // The heap `Array[T]` literal, and the `[T; N]` fixed-array
      // expectation the same spelling carries (an anonymous value struct
      // — the recorded type is the struct).
      const type = c.typeOf.get(expr);
      if (type === undefined) return CONST_FOLD_REFUSED;
      if (type.kind === "array") {
        if (expr.repeat !== undefined) return CONST_FOLD_REFUSED;
        const elems: ConstValue[] = [];
        for (const e of expr.elems) {
          const folded = foldConstInit(c, e, type.elem);
          if (!folded.ok) return folded;
          elems.push(folded.value);
        }
        return { ok: true, value: { k: "array", type, elems } };
      }
      if (type.kind === "struct" && type.def.fixArray !== undefined) {
        const elemType = type.def.fixArray.elem;
        const n = type.def.fixArray.n;
        const elems: ConstValue[] = [];
        if (expr.repeat !== undefined) {
          // The repeat spelling: the ONE value evaluates once, N copies.
          const folded = foldConstInit(c, expr.elems[0]!, elemType);
          if (!folded.ok) return folded;
          for (let i = 0; i < n; i++) elems.push(folded.value);
        } else {
          if (expr.elems.length !== n) return CONST_FOLD_REFUSED;
          for (const e of expr.elems) {
            const folded = foldConstInit(c, e, elemType);
            if (!folded.ok) return folded;
            elems.push(folded.value);
          }
        }
        return { ok: true, value: { k: "array", type: { kind: "array", elem: elemType }, elems } };
      }
      return CONST_FOLD_REFUSED;
    }
    case "StructLitExpr": {
      if (expr.base !== undefined) return CONST_FOLD_REFUSED; // not a literal form
      const type = c.typeOf.get(expr);
      if (type === undefined || type.kind !== "struct") return CONST_FOLD_REFUSED;
      const byName = new Map<string, ConstValue>();
      for (const field of expr.fields) {
        if (byName.has(field.name)) continue; // duplicate: the checker refused
        const folded = foldConstInit(c, field.value, { kind: "error" });
        if (!folded.ok) return folded;
        byName.set(field.name, folded.value);
      }
      const fields: (ConstValue | undefined)[] = [];
      for (const defField of type.def.fields) {
        const written = byName.get(defField.name);
        if (written === undefined) return CONST_FOLD_REFUSED;
        fields.push(written);
      }
      return { ok: true, value: { k: "struct", type, fields } };
    }
    case "TupleExpr": {
      const type = c.typeOf.get(expr);
      if (type === undefined || type.kind !== "struct" || type.def.isTuple !== true) {
        return CONST_FOLD_REFUSED;
      }
      if (expr.elems.length !== type.def.fields.length) return CONST_FOLD_REFUSED;
      const fields: (ConstValue | undefined)[] = [];
      for (let i = 0; i < expr.elems.length; i++) {
        const folded = foldConstInit(c, expr.elems[i]!, { kind: "error" });
        if (!folded.ok) return folded;
        fields.push(folded.value);
      }
      return { ok: true, value: { k: "struct", type, fields } };
    }
    case "CallExpr":
    case "PathExpr": {
      // A layout constant (`sizeOf(T)` and friends): the call's check
      // computed the answer and recorded it here — the same one-value law
      // the enum constructor table rides.
      const constValue = c.constCalls?.get(expr);
      if (constValue !== undefined) {
        if (leafType === undefined || leafType.kind !== "prim" || !constIntFamily(leafType.name)) {
          return CONST_FOLD_REFUSED;
        }
        return { ok: true, value: constIntLeaf(leafType, BigInt(constValue)) };
      }
      // An enum constructor: the checked call recorded its variant here.
      const info = c.enumCtors.get(expr);
      if (info === undefined) return CONST_FOLD_REFUSED;
      const variant = info.def.variants[info.variantIndex]!;
      const args = expr.kind === "CallExpr" ? expr.args : [];
      if (args.length !== variant.payloads.length) return CONST_FOLD_REFUSED;
      const payloads: ConstValue[] = [];
      for (let i = 0; i < args.length; i++) {
        const folded = foldConstInit(c, args[i]!, variant.payloads[i]!);
        if (!folded.ok) return folded;
        payloads.push(folded.value);
      }
      return {
        ok: true,
        value: { k: "enum", type: { kind: "enum", def: info.def }, variantIndex: info.variantIndex, payloads },
      };
    }
    default:
      return CONST_FOLD_REFUSED;
  }
}

/**
 * The scalar leaf one literal expression holds under its adapted
 * primitive type. The int families read `number` up to 32 bits and
 * `bigint` for i64/u64 — the same host reading the lowering's constant
 * instructions take.
 */
function constScalarLeaf(c: ConstFoldCtx, expr: Expr, type: PrimType): ConstScalarValue {
  switch (expr.kind) {
    case "IntLitExpr":
      // An unsuffixed integer literal adapted to a float context (the
      // checker's literal law typed it f32/f64) holds a float leaf, the same
      // value the runtime lowering emits — never an int leaf wearing a float
      // type, which no arithmetic family could fold.
      if (type.name === "f32" || type.name === "f64") return constFloatLeaf(type, Number(expr.value));
      return constIntLeaf(type, expr.value);
    case "FloatLitExpr":
      return constFloatLeaf(type, expr.value);
    case "BoolLitExpr":
      return { k: "bool", type, value: expr.value };
    case "CharLitExpr":
      return { k: "char", type, value: expr.value };
    default:
      return { k: "string", type, value: (expr as StringLitExpr).value };
  }
}

/**
 * The scalar value of a scalar-LITERAL initializer (the source-inlining
 * family): the leaf a constant expression reads when it names a constant
 * declared before it. The literal family carries no folded value — its
 * mentions re-evaluate the source — so the expression family extracts the
 * literal's value here, under the declaring annotation's type. Shared with
 * the comptime evaluator (checker/comptime.ts), whose constant reads use
 * the same fallback for the source-inlining family.
 */
export function constScalarInitValue(c: ConstFoldCtx, init: Expr, type: RhoType): ConstScalarValue | undefined {
  if (type.kind !== "prim") return undefined;
  if (init.kind === "UnaryExpr" && init.op === "-") {
    const inner = constScalarInitValue(c, init.operand, type);
    if (inner === undefined) return undefined;
    if (inner.k === "int") {
      return constIntLeaf(type, typeof inner.value === "bigint" ? -inner.value : -inner.value);
    }
    if (inner.k === "float") return constFloatLeaf(type, -inner.value);
    return undefined;
  }
  switch (init.kind) {
    case "IntLitExpr":
      if (type.name === "f32" || type.name === "f64") return constFloatLeaf(type, Number(init.value));
      if (constIntFamily(type.name) === undefined) return undefined;
      return constIntLeaf(type, init.value);
    case "FloatLitExpr":
      if (type.name !== "f32" && type.name !== "f64") return undefined;
      return constFloatLeaf(type, init.value);
    case "BoolLitExpr":
      if (type.name !== "bool") return undefined;
      return { k: "bool", type, value: init.value };
    case "CharLitExpr":
      if (type.name !== "char") return undefined;
      return { k: "char", type, value: init.value };
    case "StringLitExpr":
      if (type.name !== "string") return undefined;
      return { k: "string", type, value: init.value };
    default:
      return undefined;
  }
}

/**
 * One constant binary operation: the arithmetic and bitwise operators over
 * int or float leaves. Division and remainder by a folded zero report
 * their own diagnostic (the computation has no runtime to trap in); the
 * comparison and short-circuit operators are not constant forms — a
 * constant answers a value, not a condition.
 */
function foldConstBinary(c: ConstFoldCtx, expr: BinaryExpr, left: ConstValue, right: ConstValue): ConstFoldOutcome {
  const type = c.typeOf.get(expr);
  if (type === undefined || type.kind !== "prim") return CONST_FOLD_REFUSED;
  const op = expr.op;
  if (left.k === "float" && right.k === "float") {
    const a = left.value;
    const b = right.value;
    // constFloatLeaf rounds each f32 operation once (the wasm semantics),
    // so a chain like `(16777216.0f32 + 1.0f32) + 1.0f32` folds to the
    // runtime's bits instead of rounding once at the end.
    switch (op) {
      case "+": return { ok: true, value: constFloatLeaf(type, a + b) };
      case "-": return { ok: true, value: constFloatLeaf(type, a - b) };
      case "*": return { ok: true, value: constFloatLeaf(type, a * b) };
      case "/": return { ok: true, value: constFloatLeaf(type, a / b) };
      case "%": return { ok: true, value: constFloatLeaf(type, a % b) };
      default: return CONST_FOLD_REFUSED;
    }
  }
  if (left.k !== "int" || right.k !== "int") return CONST_FOLD_REFUSED;
  const family = constIntFamily(type.name);
  if (family === undefined) return CONST_FOLD_REFUSED;
  const wide = family === "wide";
  const a = left.value;
  const b = right.value;
  if (wide) {
    const av = BigInt(a);
    const bv = BigInt(b);
    let v: bigint;
    switch (op) {
      case "+": v = av + bv; break;
      case "-": v = av - bv; break;
      case "*": v = av * bv; break;
      case "/":
      case "%": {
        if (bv === 0n) {
          c.error(
            `constant initializer's '${op}' divides by zero — the value must be computable at compile time, and there is no runtime to trap in (E0209)`,
            expr.span,
            "E0209",
          );
          return { ok: false, reported: true };
        }
        v = op === "/" ? av / bv : av % bv;
        break;
      }
      case "<<": v = av << (bv & 63n); break;
      case ">>": v = av >> (bv & 63n); break;
      case "&": v = av & bv; break;
      case "|": v = av | bv; break;
      case "^": v = av ^ bv; break;
      default: return CONST_FOLD_REFUSED;
    }
    return { ok: true, value: constIntLeaf(type, v) };
  }
  const av = Number(a);
  const bv = Number(b);
  let v: number;
  switch (op) {
    case "+": v = av + bv; break;
    case "-": v = av - bv; break;
    case "*": v = av * bv; break;
    case "/":
    case "%": {
      if (bv === 0) {
        c.error(
          `constant initializer's '${op}' divides by zero — the value must be computable at compile time, and there is no runtime to trap in (E0209)`,
          expr.span,
          "E0209",
        );
        return { ok: false, reported: true };
      }
      v = op === "/" ? Math.trunc(av / bv) : av % bv;
      break;
    }
    case "<<": v = av << (bv & 31); break;
    case ">>": v = av >> (bv & 31); break;
    case "&": v = av & bv; break;
    case "|": v = av | bv; break;
    case "^": v = av ^ bv; break;
    default: return CONST_FOLD_REFUSED;
  }
  return { ok: true, value: constIntLeaf(type, v) };
}
