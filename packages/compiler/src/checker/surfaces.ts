// Builtin method surfaces: SIMD lanes, slice/builtin method name tables, float/checked/int-bit op surfaces.

import { Expr, IntLitExpr } from "../ast.js";
import { SimdLanes, simdLaneCount } from "../types.js";

/**
 * The SIMD intrinsic named by a `simd` builtin call. Each one compiles to
 * exactly one wasm SIMD instruction (the 0xFD opcode space) over v128
 * locals — no runtime call anywhere in the lowering:
 *
 * - f32x4/f64x2 arithmetic follows the per-lane IEEE laws of the scalar
 *   methods (`f32x4Add` is four independent `+`; `f32x4Min`/`f32x4Max`
 *   propagate NaN per lane and order zeros exactly like scalar `min`/`max`;
 *   `f32x4Sqrt` is correctly rounded per lane). Reassociating a sum ACROSS
 *   lanes or over the loop (`(a+b)+(c+d)` versus `((a+b)+c)+d`) gives a
 *   different rounding — that is the one determinism note of the surface,
 *   stated in the spec.
 * - i32x4/i64x2/i16x8/i8x16 arithmetic wraps per lane exactly like the
 *   scalar integer ops of the lane's width; the bit ops are the lane-blind
 *   `v128.and`/`or`/`xor` instructions; the saturating ops clamp at the
 *   family's lane width; the compares answer the wasm lane masks
 *   (all-ones / all-zeros per lane) as a V128.
 * - `ExtractLane` takes the lane index as a compile-time integer literal
 *   0..3 (0..1 on the two-lane f64x2/i64x2) — the wasm instruction carries
 *   it as an immediate; `ReplaceLane` additionally takes the lane's value.
 * - `Splat` broadcasts one scalar into every lane; it is the only way to
 *   build a V128 from scalars (there are no vector literals).
 */
export type SimdOp =
  | "f32x4Splat"
  | "f32x4Add"
  | "f32x4Sub"
  | "f32x4Mul"
  | "f32x4Div"
  | "f32x4Min"
  | "f32x4Max"
  | "f32x4Abs"
  | "f32x4Neg"
  | "f32x4Sqrt"
  | "f32x4Ceil"
  | "f32x4Floor"
  | "f32x4Trunc"
  | "f32x4Nearest"
  | "f32x4ExtractLane"
  | "f32x4ReplaceLane"
  | "f32x4Eq"
  | "f32x4Ne"
  | "f32x4Lt"
  | "f32x4Le"
  | "f32x4Gt"
  | "f32x4Ge"
  | "f32x4ConvertI32x4S"
  | "f32x4ConvertI32x4U"
  | "f32x4DemoteF64x2Zero"
  | "i32x4Splat"
  | "i32x4Add"
  | "i32x4Sub"
  | "i32x4Mul"
  | "i32x4And"
  | "i32x4Or"
  | "i32x4Xor"
  | "i32x4Shl"
  | "i32x4ShrS"
  | "i32x4ShrU"
  | "i32x4MinS"
  | "i32x4MinU"
  | "i32x4MaxS"
  | "i32x4MaxU"
  | "i32x4ExtractLane"
  | "i32x4ReplaceLane"
  | "i32x4Eq"
  | "i32x4Ne"
  | "i32x4LtS"
  | "i32x4LtU"
  | "i32x4GtS"
  | "i32x4GtU"
  | "i32x4LeS"
  | "i32x4LeU"
  | "i32x4GeS"
  | "i32x4GeU"
  | "i32x4TruncSatF32x4S"
  | "i32x4TruncSatF32x4U"
  | "i32x4TruncSatF64x2SZero"
  | "i32x4TruncSatF64x2UZero"
  | "i32x4DotI16x8S"
  | "f64x2Splat"
  | "f64x2Add"
  | "f64x2Sub"
  | "f64x2Mul"
  | "f64x2Div"
  | "f64x2Min"
  | "f64x2Max"
  | "f64x2Abs"
  | "f64x2Neg"
  | "f64x2Sqrt"
  | "f64x2Ceil"
  | "f64x2Floor"
  | "f64x2Trunc"
  | "f64x2Nearest"
  | "f64x2ExtractLane"
  | "f64x2ReplaceLane"
  | "f64x2Eq"
  | "f64x2Ne"
  | "f64x2Lt"
  | "f64x2Le"
  | "f64x2Gt"
  | "f64x2Ge"
  | "f64x2ConvertLowI32x4S"
  | "f64x2ConvertLowI32x4U"
  | "f64x2PromoteLowF32x4"
  | "i64x2Splat"
  | "i64x2Add"
  | "i64x2Sub"
  | "i64x2Mul"
  | "i64x2And"
  | "i64x2Or"
  | "i64x2Xor"
  | "i64x2Shl"
  | "i64x2ShrS"
  | "i64x2ShrU"
  | "i64x2ExtractLane"
  | "i64x2ReplaceLane"
  | "i64x2Eq"
  | "i64x2Ne"
  | "i64x2LtS"
  | "i64x2GtS"
  | "i64x2LeS"
  | "i64x2GeS"
  | "i16x8Splat"
  | "i16x8Add"
  | "i16x8Sub"
  | "i16x8Mul"
  | "i16x8AddSatS"
  | "i16x8AddSatU"
  | "i16x8SubSatS"
  | "i16x8SubSatU"
  | "i16x8MinS"
  | "i16x8MinU"
  | "i16x8MaxS"
  | "i16x8MaxU"
  | "i16x8Q15MulrSatS"
  | "i16x8AvgrU"
  | "i16x8Shl"
  | "i16x8ShrS"
  | "i16x8ShrU"
  | "i16x8NarrowI32x4S"
  | "i16x8NarrowI32x4U"
  | "i16x8ExtendLowI8x16S"
  | "i16x8ExtendHighI8x16S"
  | "i16x8ExtendLowI8x16U"
  | "i16x8ExtendHighI8x16U"
  | "i16x8ExtractLaneS"
  | "i16x8ExtractLaneU"
  | "i16x8ReplaceLane"
  | "i16x8Eq"
  | "i16x8Ne"
  | "i16x8LtS"
  | "i16x8LtU"
  | "i16x8GtS"
  | "i16x8GtU"
  | "i16x8LeS"
  | "i16x8LeU"
  | "i16x8GeS"
  | "i16x8GeU"
  | "i8x16Splat"
  | "i8x16Add"
  | "i8x16Sub"
  | "i8x16AddSatS"
  | "i8x16AddSatU"
  | "i8x16SubSatS"
  | "i8x16SubSatU"
  | "i8x16MinS"
  | "i8x16MinU"
  | "i8x16MaxS"
  | "i8x16MaxU"
  | "i8x16AvgrU"
  | "i8x16Popcnt"
  | "i8x16Shl"
  | "i8x16ShrS"
  | "i8x16ShrU"
  | "i8x16Swizzle"
  | "i8x16Shuffle"
  | "i8x16NarrowI16x8S"
  | "i8x16NarrowI16x8U"
  | "i8x16ExtractLaneS"
  | "i8x16ExtractLaneU"
  | "i8x16ReplaceLane"
  | "i8x16Eq"
  | "i8x16Ne"
  | "i8x16LtS"
  | "i8x16LtU"
  | "i8x16GtS"
  | "i8x16GtU"
  | "i8x16LeS"
  | "i8x16LeU"
  | "i8x16GeS"
  | "i8x16GeU"
  | "v128BitSelect";

/** How one V128-receiver SIMD method lowers. */
interface SimdV128Method {
  op: SimdOp;
  lanes: SimdLanes;
  /**
   * - "bin": `(V128, V128) -> V128` — the arithmetic, the compares, the dot,
   *   the swizzle and the narrow ops (narrow takes TWO source vectors: the
   *   result's low half narrows the receiver's lanes, the high half the
   *   argument's).
   * - "un": `(V128) -> V128` — abs/neg/sqrt/rounding, the conversions, the
   *   extends and popcnt.
   * - "shift": `(V128, i32) -> V128` — the count wraps modulo the lane width
   *   exactly like the scalar shifts.
   * - "extract" / "replace": the lane-immediate laws (the wasm instruction
   *   carries the lane as an immediate; the two-lane f64x2/i64x2 bound is 1).
   * - "select": `(V128, V128, V128) -> V128` — bitselect, the one ternary:
   *   `(a & mask) | (b & ~mask)` per bit.
   * - "shuffle": `(V128, V128, 16 lane literals) -> V128` — i8x16.shuffle's
   *   byte permutation; each lane index is a compile-time literal 0..31
   *   (0..15 read the receiver's bytes, 16..31 the argument's).
   */
  kind: "bin" | "un" | "shift" | "extract" | "replace" | "select" | "shuffle";
  /** extract_lane signedness: "s" reads two's complement, "u" zero-extends (i8x16/i16x8 only). */
  ext?: "s" | "u";
}

const bin = (op: SimdOp, lanes: SimdLanes): [string, SimdV128Method] => [op, { op, lanes, kind: "bin" }];
const un = (op: SimdOp, lanes: SimdLanes): [string, SimdV128Method] => [op, { op, lanes, kind: "un" }];
const shift = (op: SimdOp, lanes: SimdLanes): [string, SimdV128Method] => [op, { op, lanes, kind: "shift" }];
const extract = (op: SimdOp, lanes: SimdLanes, ext?: "s" | "u"): [string, SimdV128Method] =>
  ext === undefined
    ? [op, { op, lanes, kind: "extract" }]
    : [op, { op, lanes, kind: "extract", ext }];
const replace = (op: SimdOp, lanes: SimdLanes): [string, SimdV128Method] => [op, { op, lanes, kind: "replace" }];

/**
 * The V128-receiver methods of the whole SIMD surface, keyed by method name.
 * A V128 carries no lane type, so the family rides the name — exactly the
 * law the wasm instructions follow.
 */
export const SIMD_V128_METHODS: ReadonlyMap<string, SimdV128Method> = new Map([
  // f32x4: the per-lane IEEE arithmetic and the rounding family.
  bin("f32x4Add", "f32x4"), bin("f32x4Sub", "f32x4"), bin("f32x4Mul", "f32x4"), bin("f32x4Div", "f32x4"),
  bin("f32x4Min", "f32x4"), bin("f32x4Max", "f32x4"),
  un("f32x4Abs", "f32x4"), un("f32x4Neg", "f32x4"), un("f32x4Sqrt", "f32x4"),
  un("f32x4Ceil", "f32x4"), un("f32x4Floor", "f32x4"), un("f32x4Trunc", "f32x4"), un("f32x4Nearest", "f32x4"),
  extract("f32x4ExtractLane", "f32x4"), replace("f32x4ReplaceLane", "f32x4"),
  bin("f32x4Eq", "f32x4"), bin("f32x4Ne", "f32x4"), bin("f32x4Lt", "f32x4"), bin("f32x4Le", "f32x4"),
  bin("f32x4Gt", "f32x4"), bin("f32x4Ge", "f32x4"),
  un("f32x4ConvertI32x4S", "f32x4"), un("f32x4ConvertI32x4U", "f32x4"), un("f32x4DemoteF64x2Zero", "f32x4"),
  // f64x2: the same laws at double width.
  bin("f64x2Add", "f64x2"), bin("f64x2Sub", "f64x2"), bin("f64x2Mul", "f64x2"), bin("f64x2Div", "f64x2"),
  bin("f64x2Min", "f64x2"), bin("f64x2Max", "f64x2"),
  un("f64x2Abs", "f64x2"), un("f64x2Neg", "f64x2"), un("f64x2Sqrt", "f64x2"),
  un("f64x2Ceil", "f64x2"), un("f64x2Floor", "f64x2"), un("f64x2Trunc", "f64x2"), un("f64x2Nearest", "f64x2"),
  extract("f64x2ExtractLane", "f64x2"), replace("f64x2ReplaceLane", "f64x2"),
  bin("f64x2Eq", "f64x2"), bin("f64x2Ne", "f64x2"), bin("f64x2Lt", "f64x2"), bin("f64x2Le", "f64x2"),
  bin("f64x2Gt", "f64x2"), bin("f64x2Ge", "f64x2"),
  un("f64x2ConvertLowI32x4S", "f64x2"), un("f64x2ConvertLowI32x4U", "f64x2"), un("f64x2PromoteLowF32x4", "f64x2"),
  // i32x4: wrapping arithmetic, the lane-blind bit ops, the shifts, the
  // min/max, the compares, the trunc_sat conversions and the dot product.
  bin("i32x4Add", "i32x4"), bin("i32x4Sub", "i32x4"), bin("i32x4Mul", "i32x4"),
  bin("i32x4And", "i32x4"), bin("i32x4Or", "i32x4"), bin("i32x4Xor", "i32x4"),
  shift("i32x4Shl", "i32x4"), shift("i32x4ShrS", "i32x4"), shift("i32x4ShrU", "i32x4"),
  bin("i32x4MinS", "i32x4"), bin("i32x4MinU", "i32x4"), bin("i32x4MaxS", "i32x4"), bin("i32x4MaxU", "i32x4"),
  extract("i32x4ExtractLane", "i32x4"), replace("i32x4ReplaceLane", "i32x4"),
  bin("i32x4Eq", "i32x4"), bin("i32x4Ne", "i32x4"), bin("i32x4LtS", "i32x4"), bin("i32x4LtU", "i32x4"),
  bin("i32x4GtS", "i32x4"), bin("i32x4GtU", "i32x4"), bin("i32x4LeS", "i32x4"), bin("i32x4LeU", "i32x4"),
  bin("i32x4GeS", "i32x4"), bin("i32x4GeU", "i32x4"),
  un("i32x4TruncSatF32x4S", "i32x4"), un("i32x4TruncSatF32x4U", "i32x4"),
  un("i32x4TruncSatF64x2SZero", "i32x4"), un("i32x4TruncSatF64x2UZero", "i32x4"),
  bin("i32x4DotI16x8S", "i32x4"),
  // i64x2: wrapping arithmetic, the bit ops, the shifts, the signed compares.
  bin("i64x2Add", "i64x2"), bin("i64x2Sub", "i64x2"), bin("i64x2Mul", "i64x2"),
  bin("i64x2And", "i64x2"), bin("i64x2Or", "i64x2"), bin("i64x2Xor", "i64x2"),
  shift("i64x2Shl", "i64x2"), shift("i64x2ShrS", "i64x2"), shift("i64x2ShrU", "i64x2"),
  extract("i64x2ExtractLane", "i64x2"), replace("i64x2ReplaceLane", "i64x2"),
  bin("i64x2Eq", "i64x2"), bin("i64x2Ne", "i64x2"), bin("i64x2LtS", "i64x2"), bin("i64x2GtS", "i64x2"),
  bin("i64x2LeS", "i64x2"), bin("i64x2GeS", "i64x2"),
  // i16x8: wrapping and saturating arithmetic, min/max, the q15 multiply,
  // the shifts, the narrow/extend pair, the compares.
  bin("i16x8Add", "i16x8"), bin("i16x8Sub", "i16x8"), bin("i16x8Mul", "i16x8"),
  bin("i16x8AddSatS", "i16x8"), bin("i16x8AddSatU", "i16x8"), bin("i16x8SubSatS", "i16x8"), bin("i16x8SubSatU", "i16x8"),
  bin("i16x8MinS", "i16x8"), bin("i16x8MinU", "i16x8"), bin("i16x8MaxS", "i16x8"), bin("i16x8MaxU", "i16x8"),
  bin("i16x8Q15MulrSatS", "i16x8"), bin("i16x8AvgrU", "i16x8"),
  shift("i16x8Shl", "i16x8"), shift("i16x8ShrS", "i16x8"), shift("i16x8ShrU", "i16x8"),
  bin("i16x8NarrowI32x4S", "i16x8"), bin("i16x8NarrowI32x4U", "i16x8"),
  un("i16x8ExtendLowI8x16S", "i16x8"), un("i16x8ExtendHighI8x16S", "i16x8"),
  un("i16x8ExtendLowI8x16U", "i16x8"), un("i16x8ExtendHighI8x16U", "i16x8"),
  extract("i16x8ExtractLaneS", "i16x8", "s"), extract("i16x8ExtractLaneU", "i16x8", "u"),
  replace("i16x8ReplaceLane", "i16x8"),
  bin("i16x8Eq", "i16x8"), bin("i16x8Ne", "i16x8"), bin("i16x8LtS", "i16x8"), bin("i16x8LtU", "i16x8"),
  bin("i16x8GtS", "i16x8"), bin("i16x8GtU", "i16x8"), bin("i16x8LeS", "i16x8"), bin("i16x8LeU", "i16x8"),
  bin("i16x8GeS", "i16x8"), bin("i16x8GeU", "i16x8"),
  // i8x16: wrapping and saturating arithmetic, min/max, the average, popcnt,
  // the shifts, the byte permutes, the narrow pair, the compares.
  bin("i8x16Add", "i8x16"), bin("i8x16Sub", "i8x16"),
  bin("i8x16AddSatS", "i8x16"), bin("i8x16AddSatU", "i8x16"), bin("i8x16SubSatS", "i8x16"), bin("i8x16SubSatU", "i8x16"),
  bin("i8x16MinS", "i8x16"), bin("i8x16MinU", "i8x16"), bin("i8x16MaxS", "i8x16"), bin("i8x16MaxU", "i8x16"),
  bin("i8x16AvgrU", "i8x16"),
  un("i8x16Popcnt", "i8x16"),
  shift("i8x16Shl", "i8x16"), shift("i8x16ShrS", "i8x16"), shift("i8x16ShrU", "i8x16"),
  bin("i8x16Swizzle", "i8x16"),
  ["i8x16Shuffle", { op: "i8x16Shuffle", lanes: "i8x16", kind: "shuffle" }],
  bin("i8x16NarrowI16x8S", "i8x16"), bin("i8x16NarrowI16x8U", "i8x16"),
  extract("i8x16ExtractLaneS", "i8x16", "s"), extract("i8x16ExtractLaneU", "i8x16", "u"),
  replace("i8x16ReplaceLane", "i8x16"),
  bin("i8x16Eq", "i8x16"), bin("i8x16Ne", "i8x16"), bin("i8x16LtS", "i8x16"), bin("i8x16LtU", "i8x16"),
  bin("i8x16GtS", "i8x16"), bin("i8x16GtU", "i8x16"), bin("i8x16LeS", "i8x16"), bin("i8x16LeU", "i8x16"),
  bin("i8x16GeS", "i8x16"), bin("i8x16GeU", "i8x16"),
  // The lane-blind ternary: bitselect.
  ["v128BitSelect", { op: "v128BitSelect", lanes: "i32x4", kind: "select" }],
]);

/** The scalar type a family's extract answers / replace takes. */
export function simdScalarTypeOf(lanes: SimdLanes): "i32" | "i64" | "f32" | "f64" {
  switch (lanes) {
    case "f32x4":
      return "f32";
    case "f64x2":
      return "f64";
    case "i64x2":
      return "i64";
    default:
      return "i32";
  }
}

/**
 * The splat methods: `f32x4Splat()` on an f32 receiver, `i32x4Splat()` on an
 * i32 receiver, `f64x2Splat()` on f64, `i64x2Splat()` on i64, and the narrow
 * splats `i16x8Splat()`/`i8x16Splat()` on i32 (the lane takes the scalar's
 * low 16 / 8 bits — the same law the wasm splat instruction follows) — the
 * scalar-to-vector constructors of the raw surface.
 */
export const SIMD_SPLAT_METHODS: ReadonlyMap<string, { op: SimdOp; lanes: SimdLanes; recv: "f32" | "f64" | "i32" | "i64" }> = new Map([
  ["f32x4Splat", { op: "f32x4Splat", lanes: "f32x4", recv: "f32" }],
  ["i32x4Splat", { op: "i32x4Splat", lanes: "i32x4", recv: "i32" }],
  ["f64x2Splat", { op: "f64x2Splat", lanes: "f64x2", recv: "f64" }],
  ["i64x2Splat", { op: "i64x2Splat", lanes: "i64x2", recv: "i64" }],
  ["i16x8Splat", { op: "i16x8Splat", lanes: "i16x8", recv: "i32" }],
  ["i8x16Splat", { op: "i8x16Splat", lanes: "i8x16", recv: "i32" }],
]);

// ---------------------------------------------------------------------------
// The typed surface: per-family method tables over the lane-typed primitives
// (F32x4, I32x4, F64x2, I64x2, I16x8, I8x16). The raw `V128` table above keys
// by the family-prefixed name because a V128 carries no lane type; a family
// value carries the family in its TYPE, so the methods lose the prefix
// (`a.add(b)`, `a.lt(b)`, `a.lane(0)`) and the checker takes op and lanes
// from the receiver. The lowering records the same `simdOp`/`simdLanes` pair
// the raw spelling records, so every instruction below the checker is
// byte-identical.
// ---------------------------------------------------------------------------

/** How one method on a lane-typed vector value lowers (the family rides the receiver's type). */
interface SimdFamilyMethod {
  op: SimdOp;
  /**
   * The same shapes the raw table spells: "bin" `(F, F) -> F`, "un" `(F) ->
   * F`, "shift" `(F, i32) -> F`, the lane-immediate "extract"/"replace", the
   * per-family ternary "select" (`a.select(b, mask)` — all three one
   * family), and i8x16's "shuffle".
   */
  kind: "bin" | "un" | "shift" | "extract" | "replace" | "select" | "shuffle";
  /** extract_lane signedness: "s" reads two's complement, "u" zero-extends (i8x16/i16x8 only). */
  ext?: "s" | "u";
}

/**
 * The method-name law of the typed surface, derived from the raw table so
 * the two can never disagree about what one family lowers to: the family
 * prefix strips off (`f32x4Add` -> `add`), the lane-immediate shapes take
 * their fixed names (`lane`/`laneS`/`laneU` for the extracts — the signed
 * suffix keeps the two read laws of the narrow families apart — and
 * `withLane` for replace), and the raw `v128BitSelect` ternary becomes the
 * per-family `select` (`a.select(b, mask)` — all three operands one family,
 * the cross-family mask hole the raw `(V128, V128, V128)` cannot name).
 */
const SIMD_FAMILY_METHOD_NAME = (op: SimdOp, lanes: SimdLanes, kind: SimdFamilyMethod["kind"], ext?: "s" | "u"): string => {
  if (kind === "extract") return ext === "s" ? "laneS" : ext === "u" ? "laneU" : "lane";
  if (kind === "replace") return "withLane";
  const bare = op.slice(lanes.length);
  return bare.charAt(0).toLowerCase() + bare.slice(1);
};

/**
 * Whether an op moves values BETWEEN families (the conversions, the
 * extends, the narrows and the dot product): its name mentions another
 * family's lanes token beside its own result family. These are not
 * same-family methods — the typed surface spells them as ASSOCIATED
 * functions on the result family (the direction rides the name, the source
 * family is the argument's type), the conversions slice's re-keying.
 */
function isCrossFamilySimdOp(op: SimdOp, lanes: SimdLanes): boolean {
  const rest = op.slice(lanes.length);
  const tokens: [string, SimdLanes][] = [
    ["F32x4", "f32x4"],
    ["I32x4", "i32x4"],
    ["F64x2", "f64x2"],
    ["I64x2", "i64x2"],
    ["I16x8", "i16x8"],
    ["I8x16", "i8x16"],
  ];
  return tokens.some(([token, family]) => family !== lanes && rest.includes(token));
}

/** The six family method tables, keyed by family then by the bare method name. */
export const SIMD_FAMILY_METHODS: ReadonlyMap<SimdLanes, ReadonlyMap<string, SimdFamilyMethod>> = new Map(
  (["f32x4", "i32x4", "f64x2", "i64x2", "i16x8", "i8x16"] as SimdLanes[]).map((lanes) => {
    const table = new Map<string, SimdFamilyMethod>();
    for (const [name, shape] of SIMD_V128_METHODS) {
      if (shape.lanes !== lanes || shape.kind === "select") continue;
      if (isCrossFamilySimdOp(shape.op, lanes)) continue;
      const methodName = SIMD_FAMILY_METHOD_NAME(shape.op, lanes, shape.kind, shape.ext);
      table.set(methodName, shape.ext !== undefined ? { op: shape.op, kind: shape.kind, ext: shape.ext } : { op: shape.op, kind: shape.kind });
    }
    // The lane-blind ternary joins every family as `select`: the raw
    // spelling is one V128 method, the typed spelling pins all three
    // operands to the receiver's own family.
    table.set("select", { op: "v128BitSelect", kind: "select" });
    return [lanes, table as ReadonlyMap<string, SimdFamilyMethod>];
  }),
);

/**
 * The typed surface's splat: the ASSOCIATED constructor
 * (`F32x4.splat(x)`, `I16x8.splat(x: i32)` — the type name is the whole
 * family list the raw spelling repeated in every method name). The narrow
 * splats keep the i32 argument and the low-bits law, exactly like the raw
 * spellings. A constant argument keeps the raw surface's `v128.const` fold:
 * the lowering records the same splat op either way.
 */
export const SIMD_FAMILY_SPLATS: ReadonlyMap<SimdLanes, { op: SimdOp; recv: "f32" | "f64" | "i32" | "i64" }> = new Map([
  ["f32x4", { op: "f32x4Splat", recv: "f32" }],
  ["i32x4", { op: "i32x4Splat", recv: "i32" }],
  ["f64x2", { op: "f64x2Splat", recv: "f64" }],
  ["i64x2", { op: "i64x2Splat", recv: "i64" }],
  ["i16x8", { op: "i16x8Splat", recv: "i32" }],
  ["i8x16", { op: "i8x16Splat", recv: "i32" }],
]);

/**
 * The raw V128's bitcast-bridge methods: `v.asF32x4()` and its five twins,
 * re-typing the raw value as a family value with no instruction — the
 * crossing points that let the raw and typed SIMD surfaces compose
 * (`bits()` on a family value answers the raw V128 back).
 */
export const BRIDGE_FAMILY_METHODS: ReadonlyMap<string, SimdLanes> = new Map([
  ["asF32x4", "f32x4"],
  ["asI32x4", "i32x4"],
  ["asF64x2", "f64x2"],
  ["asI64x2", "i64x2"],
  ["asI16x8", "i16x8"],
  ["asI8x16", "i8x16"],
]);

/** Whether `head` names one of the six lane-typed primitives (the associated-function heads: `F32x4.splat(x)`). */
export function isSimdFamilyHead(head: string): boolean {
  return (
    head === "F32x4" || head === "I32x4" || head === "F64x2" || head === "I64x2" || head === "I16x8" || head === "I8x16"
  );
}

/**
 * The typed surface's builtin OPERATORS per family, keyed family then
 * operator: `a * b + c` over `F32x4` lowers to the same 0xFD instructions
 * the method spelling emits — the scalar primitives' own arrangement (the
 * operator-trait-impl rejection keeps them builtin). The float families
 * carry `+ - * /` (the per-lane IEEE laws); the wide integer families
 * (i32x4, i64x2) carry `+ - *`, the lane-blind `& | ^` (the
 * v128.and/or/xor instructions the 32-bit families' names spell) and
 * `<< >>` (the count in an i32 operand, wrapping modulo the lane width —
 * the scalar shifts' own law; `>>` is the signed shift, `shrU` the method
 * for the logical one). The narrow families shift and add without the bit
 * ops (the wasm set spells no i16x8/i8x16 and/or/xor) and i8x16 has no
 * lane multiply either; nothing carries `%` or an integer `/` (extract,
 * divide as scalars, re-pack), and the integer families have no unary
 * minus (spell `I32x4.splat(0).sub(v)`). The compare MASKS stay methods (`a.lt(b)`
 * answering the family's lane mask) — rho's `==` answers `bool`, and the
 * mask is not one; the operators here produce the family's own type.
 */
const familyOperators = (entries: [string, SimdOp][]): ReadonlyMap<string, SimdOp> => new Map(entries);

export const SIMD_FAMILY_OPERATORS: ReadonlyMap<SimdLanes, ReadonlyMap<string, SimdOp>> = new Map<
  SimdLanes,
  ReadonlyMap<string, SimdOp>
>([
  ["f32x4", familyOperators([["+", "f32x4Add"], ["-", "f32x4Sub"], ["*", "f32x4Mul"], ["/", "f32x4Div"]])],
  ["f64x2", familyOperators([["+", "f64x2Add"], ["-", "f64x2Sub"], ["*", "f64x2Mul"], ["/", "f64x2Div"]])],
  [
    "i32x4",
    familyOperators([
      ["+", "i32x4Add"], ["-", "i32x4Sub"], ["*", "i32x4Mul"],
      ["&", "i32x4And"], ["|", "i32x4Or"], ["^", "i32x4Xor"],
      ["<<", "i32x4Shl"], [">>", "i32x4ShrS"],
    ]),
  ],
  [
    "i64x2",
    familyOperators([
      ["+", "i64x2Add"], ["-", "i64x2Sub"], ["*", "i64x2Mul"],
      ["&", "i64x2And"], ["|", "i64x2Or"], ["^", "i64x2Xor"],
      ["<<", "i64x2Shl"], [">>", "i64x2ShrS"],
    ]),
  ],
  [
    "i16x8",
    familyOperators([
      ["+", "i16x8Add"], ["-", "i16x8Sub"], ["*", "i16x8Mul"],
      ["<<", "i16x8Shl"], [">>", "i16x8ShrS"],
    ]),
  ],
  [
    "i8x16",
    familyOperators([
      ["+", "i8x16Add"], ["-", "i8x16Sub"],
      ["<<", "i8x16Shl"], [">>", "i8x16ShrS"],
    ]),
  ],
]);

/** The family whose surface type name `head` spells (undefined otherwise). */
export function simdFamilyHeadOf(head: string): SimdLanes | undefined {
  switch (head) {
    case "F32x4":
      return "f32x4";
    case "I32x4":
      return "i32x4";
    case "F64x2":
      return "f64x2";
    case "I64x2":
      return "i64x2";
    case "I16x8":
      return "i16x8";
    case "I8x16":
      return "i8x16";
    default:
      return undefined;
  }
}

/** How one associated conversion lowers: one source ("un") or two ("bin" — the narrows and the dot pair two same-family sources). */
interface SimdFamilyConversion {
  op: SimdOp;
  kind: "un" | "bin";
  /** The source family every argument must carry (the wrong-family argument is the ordinary type error). */
  source: SimdLanes;
}

/**
 * The typed surface's conversion set, keyed by RESULT family then the
 * family-named associated function — the direction rides the name because
 * wasm's ops are directional (`F32x4.convertI32x4S(iv)`,
 * `I32x4.truncSatF32x4S(fv)`, `F64x2.promoteLowF32x4(fv)`,
 * `I16x8.extendLowI8x16S(bv)`, the narrows and the dot taking two sources:
 * `I16x8.narrowI32x4S(low, high)` — the result's low half narrows `low`'s
 * lanes, the high half `high`'s, the raw spelling's own law). Derived from
 * the raw table's cross-family ops so the two surfaces stay one set. No
 * `as` casts — the V128 cast refusal's reasoning extends to the families:
 * lanes move through these named conversions.
 */
export const SIMD_FAMILY_CONVERSIONS: ReadonlyMap<SimdLanes, ReadonlyMap<string, SimdFamilyConversion>> = new Map(
  (function () {
    const tables = new Map<SimdLanes, Map<string, SimdFamilyConversion>>();
    for (const [, shape] of SIMD_V128_METHODS) {
      if (shape.kind !== "un" && shape.kind !== "bin") continue;
      if (!isCrossFamilySimdOp(shape.op, shape.lanes)) continue;
      // The source family: the other family token the op's name mentions.
      const rest = shape.op.slice(shape.lanes.length);
      const source = (["f32x4", "i32x4", "f64x2", "i64x2", "i16x8", "i8x16"] as SimdLanes[]).find(
        (f) => f !== shape.lanes && rest.includes(f.charAt(0).toUpperCase() + f.slice(1)),
      );
      if (source === undefined) continue;
      const bare = rest.charAt(0).toLowerCase() + rest.slice(1);
      let table = tables.get(shape.lanes);
      if (table === undefined) {
        table = new Map();
        tables.set(shape.lanes, table);
      }
      table.set(bare, { op: shape.op, kind: shape.kind, source });
    }
    return [...tables.entries()] as [SimdLanes, ReadonlyMap<string, SimdFamilyConversion>][];
  })(),
);

/**
 * The element type an array (or element-view) window method answers: the
 * family's own lane scalar. `loadF32x4` on Array[i32] refuses; `loadF64x2`
 * accepts Array[f64] and `loadI64x2` accepts Array[i64]. The i16x8/i8x16 families have NO array spelling (an
 * Array[i16]/Array[i8] element rides a 4-byte slot, so eight or sixteen
 * lanes are not contiguous memory) — they are Bytes/byte-view windows only.
 */
function arrayElemOf(lanes: SimdLanes): "f32" | "i32" | "f64" | "i64" | undefined {
  switch (lanes) {
    case "f32x4":
      return "f32";
    case "i32x4":
      return "i32";
    case "f64x2":
      return "f64";
    case "i64x2":
      return "i64";
    default:
      return undefined;
  }
}

interface WindowShape {
  lanes: SimdLanes;
  store: boolean;
  unchecked?: boolean;
  /** An extended load: the sign/zero-extended 8-byte window shape. */
  ext?: "8x8_s" | "8x8_u" | "16x4_s" | "16x4_u" | "32x2_s" | "32x2_u";
  /** The half-storage window: the i16x8 lanes over Array[f16]/Array[bf16]. */
  half?: boolean;
}

/**
 * The window load/store methods over the array families: `loadF32x4(i)` /
 * `storeF32x4(i, v)` on Array[f32] (the element index selects a 4-element
 * window) and the i32x4 twins on Array[i32];  * window) and the i32x4 twins on Array[i32]; the extended families add the
 * 2-element windows over Array[f64] and  * 2-element windows over Array[f64] and Array[i64]; the 16-bit float
 *  * storage arrays add the 8-element i16x8 windows — the
 * standard SIMD proposal has no f16x8, so the patterns move as i16x8 (the
 * element slot is 2 bytes, the lanes contiguous). Bounds-checked like
 * element access, with the window's width: `i + 4 <= len` (or `i + 2`,
 * `i + 8`).
 */
export const SIMD_ARRAY_METHODS: ReadonlyMap<string, WindowShape> = new Map([
  ["loadF32x4", { lanes: "f32x4", store: false }],
  ["storeF32x4", { lanes: "f32x4", store: true }],
  ["loadI32x4", { lanes: "i32x4", store: false }],
  ["storeI32x4", { lanes: "i32x4", store: true }],
  ["loadF64x2", { lanes: "f64x2", store: false }],
  ["storeF64x2", { lanes: "f64x2", store: true }],
  ["loadI64x2", { lanes: "i64x2", store: false }],
  ["storeI64x2", { lanes: "i64x2", store: true }],
  ["loadI16x8", { lanes: "i16x8", store: false, half: true }],
  ["storeI16x8", { lanes: "i16x8", store: true, half: true }],
  // The explicit escape hatches (same contract as getUnchecked/setUnchecked):
  // out-of-range access is undefined within the sandbox.
  ["loadF32x4Unchecked", { lanes: "f32x4", store: false, unchecked: true }],
  ["storeF32x4Unchecked", { lanes: "f32x4", store: true, unchecked: true }],
  ["loadI32x4Unchecked", { lanes: "i32x4", store: false, unchecked: true }],
  ["storeI32x4Unchecked", { lanes: "i32x4", store: true, unchecked: true }],
  ["loadF64x2Unchecked", { lanes: "f64x2", store: false, unchecked: true }],
  ["storeF64x2Unchecked", { lanes: "f64x2", store: true, unchecked: true }],
  ["loadI64x2Unchecked", { lanes: "i64x2", store: false, unchecked: true }],
  ["storeI64x2Unchecked", { lanes: "i64x2", store: true, unchecked: true }],
  ["loadI16x8Unchecked", { lanes: "i16x8", store: false, unchecked: true, half: true }],
  ["storeI16x8Unchecked", { lanes: "i16x8", store: true, unchecked: true, half: true }],
]);

/** The array window methods' element law: the family's own element type. */
export function simdArrayElemOf(lanes: SimdLanes): string | undefined {
  return arrayElemOf(lanes);
}

/**
 * The half-storage arrays' window law: the i16x8 window acts on Array[f16]
 * AND Array[bf16] alike — the window is pattern-blind (16 bytes of 2-byte
 * slots),  * slots), so both storage types admit it. The width families' The width families'
 * windows answer undefined here (their element law is simdArrayElemOf's).
 */
export function simdHalfElemOf(lanes: SimdLanes): boolean {
  return lanes === "i16x8";
}

/**
 * The window methods over Bytes: the BYTE index selects a 16-byte window,
 * bounds-checked with the byte width: `b + 16 <= len`. Every lane family
 * reinterprets the same sixteen bytes (the lane-blind memory law); the
 * extended loads read an 8-byte window sign/zero-extended into the wide
 * lanes (`b + 8 <= len`) — loads only, the proposal has no extended stores.
 */
export const SIMD_BYTES_METHODS: ReadonlyMap<string, WindowShape> = new Map([
  ["loadF32x4", { lanes: "f32x4", store: false }],
  ["storeF32x4", { lanes: "f32x4", store: true }],
  ["loadI32x4", { lanes: "i32x4", store: false }],
  ["storeI32x4", { lanes: "i32x4", store: true }],
  ["loadF64x2", { lanes: "f64x2", store: false }],
  ["storeF64x2", { lanes: "f64x2", store: true }],
  ["loadI64x2", { lanes: "i64x2", store: false }],
  ["storeI64x2", { lanes: "i64x2", store: true }],
  ["loadI16x8", { lanes: "i16x8", store: false }],
  ["storeI16x8", { lanes: "i16x8", store: true }],
  ["loadI8x16", { lanes: "i8x16", store: false }],
  ["storeI8x16", { lanes: "i8x16", store: true }],
  ["load8x8S", { lanes: "i16x8", store: false, ext: "8x8_s" }],
  ["load8x8U", { lanes: "i16x8", store: false, ext: "8x8_u" }],
  ["load16x4S", { lanes: "i32x4", store: false, ext: "16x4_s" }],
  ["load16x4U", { lanes: "i32x4", store: false, ext: "16x4_u" }],
  ["load32x2S", { lanes: "i64x2", store: false, ext: "32x2_s" }],
  ["load32x2U", { lanes: "i64x2", store: false, ext: "32x2_u" }],
  ["loadF32x4Unchecked", { lanes: "f32x4", store: false, unchecked: true }],
  ["storeF32x4Unchecked", { lanes: "f32x4", store: true, unchecked: true }],
  ["loadI32x4Unchecked", { lanes: "i32x4", store: false, unchecked: true }],
  ["storeI32x4Unchecked", { lanes: "i32x4", store: true, unchecked: true }],
  ["loadF64x2Unchecked", { lanes: "f64x2", store: false, unchecked: true }],
  ["storeF64x2Unchecked", { lanes: "f64x2", store: true, unchecked: true }],
  ["loadI64x2Unchecked", { lanes: "i64x2", store: false, unchecked: true }],
  ["storeI64x2Unchecked", { lanes: "i64x2", store: true, unchecked: true }],
  ["loadI16x8Unchecked", { lanes: "i16x8", store: false, unchecked: true }],
  ["storeI16x8Unchecked", { lanes: "i16x8", store: true, unchecked: true }],
  ["loadI8x16Unchecked", { lanes: "i8x16", store: false, unchecked: true }],
  ["storeI8x16Unchecked", { lanes: "i8x16", store: true, unchecked: true }],
  ["load8x8SUnchecked", { lanes: "i16x8", store: false, unchecked: true, ext: "8x8_s" }],
  ["load8x8UUnchecked", { lanes: "i16x8", store: false, unchecked: true, ext: "8x8_u" }],
  ["load16x4SUnchecked", { lanes: "i32x4", store: false, unchecked: true, ext: "16x4_s" }],
  ["load16x4UUnchecked", { lanes: "i32x4", store: false, unchecked: true, ext: "16x4_u" }],
  ["load32x2SUnchecked", { lanes: "i64x2", store: false, unchecked: true, ext: "32x2_s" }],
  ["load32x2UUnchecked", { lanes: "i64x2", store: false, unchecked: true, ext: "32x2_u" }],
]);

/**
 * The window methods over a slice view: the ELEMENT index of an element
 * view selects the family's own window (4 elements for f32x4/i32x4, 2 for
 * f64x2/i64x2), the byte index of a `Slice[byte]` selects a 16-byte window
 * — every family's reinterprets included, the Bytes twin's law. The
 * extended loads ride the byte view like they ride Bytes. The same
 * spellings, the same window width per carrier; the view's own check and
 * nothing else.
 */
export const SIMD_SLICE_METHODS: ReadonlyMap<string, WindowShape> = new Map([
  ["loadF32x4", { lanes: "f32x4", store: false }],
  ["storeF32x4", { lanes: "f32x4", store: true }],
  ["loadI32x4", { lanes: "i32x4", store: false }],
  ["storeI32x4", { lanes: "i32x4", store: true }],
  ["loadF64x2", { lanes: "f64x2", store: false }],
  ["storeF64x2", { lanes: "f64x2", store: true }],
  ["loadI64x2", { lanes: "i64x2", store: false }],
  ["storeI64x2", { lanes: "i64x2", store: true }],
  ["loadF32x4Unchecked", { lanes: "f32x4", store: false, unchecked: true }],
  ["storeF32x4Unchecked", { lanes: "f32x4", store: true, unchecked: true }],
  ["loadI32x4Unchecked", { lanes: "i32x4", store: false, unchecked: true }],
  ["storeI32x4Unchecked", { lanes: "i32x4", store: true, unchecked: true }],
  ["loadF64x2Unchecked", { lanes: "f64x2", store: false, unchecked: true }],
  ["storeF64x2Unchecked", { lanes: "f64x2", store: true, unchecked: true }],
  ["loadI64x2Unchecked", { lanes: "i64x2", store: false, unchecked: true }],
  ["storeI64x2Unchecked", { lanes: "i64x2", store: true, unchecked: true }],
  ["loadI16x8", { lanes: "i16x8", store: false }],
  ["storeI16x8", { lanes: "i16x8", store: true }],
  ["loadI8x16", { lanes: "i8x16", store: false }],
  ["storeI8x16", { lanes: "i8x16", store: true }],
  ["loadI16x8Unchecked", { lanes: "i16x8", store: false, unchecked: true }],
  ["storeI16x8Unchecked", { lanes: "i16x8", store: true, unchecked: true }],
  ["loadI8x16Unchecked", { lanes: "i8x16", store: false, unchecked: true }],
  ["storeI8x16Unchecked", { lanes: "i8x16", store: true, unchecked: true }],
  ["load8x8S", { lanes: "i16x8", store: false, ext: "8x8_s" }],
  ["load8x8U", { lanes: "i16x8", store: false, ext: "8x8_u" }],
  ["load16x4S", { lanes: "i32x4", store: false, ext: "16x4_s" }],
  ["load16x4U", { lanes: "i32x4", store: false, ext: "16x4_u" }],
  ["load32x2S", { lanes: "i64x2", store: false, ext: "32x2_s" }],
  ["load32x2U", { lanes: "i64x2", store: false, ext: "32x2_u" }],
  ["load8x8SUnchecked", { lanes: "i16x8", store: false, unchecked: true, ext: "8x8_s" }],
  ["load8x8UUnchecked", { lanes: "i16x8", store: false, unchecked: true, ext: "8x8_u" }],
  ["load16x4SUnchecked", { lanes: "i32x4", store: false, unchecked: true, ext: "16x4_s" }],
  ["load16x4UUnchecked", { lanes: "i32x4", store: false, unchecked: true, ext: "16x4_u" }],
  ["load32x2SUnchecked", { lanes: "i64x2", store: false, unchecked: true, ext: "32x2_s" }],
  ["load32x2UUnchecked", { lanes: "i64x2", store: false, unchecked: true, ext: "32x2_u" }],
]);

/** Every SIMD method name, for the "not a method value" diagnostic set. */
const SIMD_METHOD_NAMES: ReadonlySet<string> = new Set([
  ...SIMD_V128_METHODS.keys(),
  ...SIMD_SPLAT_METHODS.keys(),
  ...SIMD_ARRAY_METHODS.keys(),
  // The bitcast bridges: `v.asF32x4()` and its twins (and a family value's
  // `bits()` back) name no other surface — the composition law's spellings.
  ...BRIDGE_FAMILY_METHODS.keys(),
  "bits",
]);

/**
 * The SIMD builtin surface's COMPLETE method-name set — everything above
 * plus the Bytes window loads/stores (`SIMD_BYTES_METHODS`, which the
 * method-value gate has no reason to name: a Bytes receiver cannot hold a
 * method value) and the slice-view windows (`SIMD_SLICE_METHODS`, the same
 * reason: a view cannot hold a method value). Exported for the source-level
 * capability inference (`inferSourceCapabilities`), which reads a module's
 * bodies without the checker: a call naming one of these infers the `simd`
 * tier exactly as the emitted v128 bytes later will.
 */
export const SIMD_SURFACE_METHOD_NAMES: ReadonlySet<string> = new Set([
  ...SIMD_METHOD_NAMES,
  ...SIMD_BYTES_METHODS.keys(),
  ...SIMD_SLICE_METHODS.keys(),
]);

/**
 * The typed scalar form a byte-storage load/store names. The narrow forms
 * ride the scalar types the language already speaks (i8, byte, i16, u16);
 * the wide forms ride i32/u32/i64/f32/f64. `u8` has no scalar spelling of
 * its own — the unsigned 8-bit scalar IS `byte` — so `loadU8` answers byte
 * like the dtype table's unsigned-8-bit row names it.
 */
export type ScalarMemForm = "i8" | "u8" | "i16" | "u16" | "i32" | "u32" | "i64" | "f32" | "f64";

export interface ScalarMemShape {
  form: ScalarMemForm;
  store: boolean;
  unchecked?: boolean;
}

/**
 * The typed scalar loads/stores over BYTE STORAGE (`Bytes`, `Array[byte]`
 * and the `Slice[byte]` view): `loadI32(off)` reads the little-endian i32 at
 * the byte offset, `storeF32(off, v)` writes one. Every form is
 * bounds-checked against the byte length with its whole width (`off + width
 * <= len`), sign- or zero-extending as its name says (`loadI8` sign-extends,
 * `loadU8` zero-extends, the 32/64-bit forms move the word), and each has an
 * `*Unchecked` twin — the same one wasm instruction without the check. The
 * offset is a BYTE offset on every carrier and any byte offset is legal:
 * the access lowers to the same one load/store instruction wherever it
 * lands (the wasm memarg alignment is a hint, never a promise).
 */
export const SCALAR_MEM_METHODS: ReadonlyMap<string, ScalarMemShape> = new Map([
  ["loadI8", { form: "i8", store: false }],
  ["loadU8", { form: "u8", store: false }],
  ["loadI16", { form: "i16", store: false }],
  ["loadU16", { form: "u16", store: false }],
  ["loadI32", { form: "i32", store: false }],
  ["loadU32", { form: "u32", store: false }],
  ["loadI64", { form: "i64", store: false }],
  ["loadF32", { form: "f32", store: false }],
  ["loadF64", { form: "f64", store: false }],
  ["storeI8", { form: "i8", store: true }],
  ["storeU8", { form: "u8", store: true }],
  ["storeI16", { form: "i16", store: true }],
  ["storeU16", { form: "u16", store: true }],
  ["storeI32", { form: "i32", store: true }],
  ["storeU32", { form: "u32", store: true }],
  ["storeI64", { form: "i64", store: true }],
  ["storeF32", { form: "f32", store: true }],
  ["storeF64", { form: "f64", store: true }],
  ["loadI8Unchecked", { form: "i8", store: false, unchecked: true }],
  ["loadU8Unchecked", { form: "u8", store: false, unchecked: true }],
  ["loadI16Unchecked", { form: "i16", store: false, unchecked: true }],
  ["loadU16Unchecked", { form: "u16", store: false, unchecked: true }],
  ["loadI32Unchecked", { form: "i32", store: false, unchecked: true }],
  ["loadU32Unchecked", { form: "u32", store: false, unchecked: true }],
  ["loadI64Unchecked", { form: "i64", store: false, unchecked: true }],
  ["loadF32Unchecked", { form: "f32", store: false, unchecked: true }],
  ["loadF64Unchecked", { form: "f64", store: false, unchecked: true }],
  ["storeI8Unchecked", { form: "i8", store: true, unchecked: true }],
  ["storeU8Unchecked", { form: "u8", store: true, unchecked: true }],
  ["storeI16Unchecked", { form: "i16", store: true, unchecked: true }],
  ["storeU16Unchecked", { form: "u16", store: true, unchecked: true }],
  ["storeI32Unchecked", { form: "i32", store: true, unchecked: true }],
  ["storeU32Unchecked", { form: "u32", store: true, unchecked: true }],
  ["storeI64Unchecked", { form: "i64", store: true, unchecked: true }],
  ["storeF32Unchecked", { form: "f32", store: true, unchecked: true }],
  ["storeF64Unchecked", { form: "f64", store: true, unchecked: true }],
]);

/** The byte-storage scalar stores' names — the mut-method law's write set. */
const SCALAR_STORE_NAMES: ReadonlySet<string> = new Set(
  [...SCALAR_MEM_METHODS.entries()].filter(([, shape]) => shape.store).map(([name]) => name),
);

/** The access WIDTH of one scalar form, in bytes — the bounds check's window. */
export function scalarMemFormWidth(form: ScalarMemForm): number {
  switch (form) {
    case "i8":
    case "u8":
      return 1;
    case "i16":
    case "u16":
      return 2;
    case "i32":
    case "u32":
    case "f32":
      return 4;
    case "i64":
    case "f64":
      return 8;
  }
}

/** The rho scalar type one scalar form answers or takes, by name. */
export function scalarMemFormTypeName(form: ScalarMemForm): string {
  switch (form) {
    case "i8":
      return "i8";
    case "u8":
      return "byte";
    case "i16":
      return "i16";
    case "u16":
      return "u16";
    case "i32":
      return "i32";
    case "u32":
      return "u32";
    case "i64":
      return "i64";
    case "f32":
      return "f32";
    case "f64":
      return "f64";
  }
}

/**
 * The lane index of an extract/replace call must be a compile-time integer
 * literal within the family's lane count (0..3 on the four-lane families,
 * 0..1 on f64x2/i64x2): the wasm instruction carries it as an immediate
 * operand, so a runtime index cannot lower to one instruction. Returns
 * undefined when the argument is not a plain integer literal or is out of
 * range.
 */
export function laneIndexOf(arg: Expr | undefined, lanes: SimdLanes): number | undefined {
  if (arg === undefined || arg.kind !== "IntLitExpr") return undefined;
  const v = arg.value;
  const bound = BigInt(simdLaneCount(lanes));
  if (v < 0n || v >= bound) return undefined;
  return Number(v);
}

/** The i8x16.shuffle lane-literal law: the call's arguments are the second
 * source vector followed by sixteen compile-time integers 0..31 (0..15 read
 * the receiver's bytes, 16..31 the second operand's). Returns undefined when
 * the shape or any literal is off. */
export function shuffleLanesOf(args: readonly Expr[]): number[] | undefined {
  if (args.length !== 17) return undefined;
  const lanes: number[] = [];
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.kind !== "IntLitExpr") return undefined;
    const v = arg.value;
    if (v < 0n || v > 31n) return undefined;
    lanes.push(Number(v));
  }
  return lanes;
}
/** Builtin method names, for the "method values are not supported" diagnostic. */
/** The method spellings a slice view carries (see checkFieldExpr's refusal). */
export const SLICE_METHOD_NAMES: ReadonlySet<string> = new Set(["len", "getUnchecked", "setUnchecked"]);

/**
 * The builtin surface names an ext block may not take, per ext target: the
 * ext-block law's collision half. The builtin containers take ext blocks
 * (`ext[T] Array[T] { ... }`), and their builtin method vocabulary stays the
 * compiler's own — an ext method of one of these names would sit BEHIND the
 * builtin dispatch forever (the type's own surface wins the lookup), a silent
 * trap, so the collection refuses it by name (E0236) instead. The names are
 * duplicated here rather than derived from builtins-doc's documentation
 * tables so the checker's bundle does not grow by the whole doc census; the
 * builtins-doc census asserts the sets agree (the BARE_BUILTIN_NAMES
 * precedent). `show`, `toJson` and `clone` join every family: the
 * compiler-provided impls own those names on the containers, and a method
 * value never forms for them.
 */
export const BUILTIN_EXT_SURFACE_NAMES: ReadonlyMap<string, ReadonlySet<string>> = new Map<string, ReadonlySet<string>>([
  [
    "Array",
    new Set([
      "push", "pop", "get", "getUnchecked", "set", "setUnchecked", "len",
      "insert", "removeAt", "clear", "truncate", "contains", "indexOf",
      "first", "last",
      ...SIMD_ARRAY_METHODS.keys(),
      ...SCALAR_MEM_METHODS.keys(),
      "show", "toJson", "clone",
    ]),
  ],
  [
    "Bytes",
    new Set([
      "push", "get", "getUnchecked", "set", "setUnchecked", "len",
      ...SIMD_BYTES_METHODS.keys(),
      ...SCALAR_MEM_METHODS.keys(),
      "show", "toJson", "clone",
    ]),
  ],
  [
    "Map",
    new Set([
      "get", "getOr", "getOrInit", "set", "has", "len", "remove",
      "keys", "values",
      "show", "toJson", "clone",
    ]),
  ],
  [
    "Set",
    new Set([
      "add", "has", "len", "remove",
      "show", "toJson", "clone",
    ]),
  ],
]);

export const BUILTIN_METHOD_NAMES = new Set([
  "push",
  "pop",
  "get",
  "getOr",
  "set",
  "len",
  "has",
  "remove",
  "add",
  // The string -> bytes move consumes its receiver, so it has no method value.
  "intoBytes",
  // The weak observer's upgrade: it answers a fresh Option[T] and keeps the
  // receiver, so there is no closure object to capture either.
  "upgrade",
  // The f32/f64 math intrinsics: each compiles to exactly one wasm
  // instruction on the receiver, so there is no closure object to capture.
  "sqrt",
  "abs",
  "floor",
  "ceil",
  "trunc",
  "nearest",
  "min",
  "max",
  "copysign",
  // The classification methods: bool answers over the IEEE categories.
  "isNaN",
  "isInfinite",
  "isFinite",
  "isNormal",
  "toBits",
  // The checked arithmetic methods: each builds its Option[T] answer right
  // in the lowering, so there is no closure object to capture.
  "checked_add",
  "checked_sub",
  "checked_mul",
  "checked_div",
  "checked_rem",
  // The integer bit intrinsics (INT_BIT_METHODS): each is one wasm
  // instruction (byteswap: a fixed instruction-pair expansion), so there is
  // no closure object to capture either. The unsigned views retired with
  // the unsigned types: udiv/urem/shr_u/ult/ule/ugt/uge/ucmp are no method
  // on any width — the unsigned word types carry the operators themselves.
  "rotl",
  "rotr",
  "clz",
  "ctz",
  "popcount",
  "byteswap",
  // The SIMD methods: each compiles to exactly one wasm SIMD instruction
  // (or one checked window load/store expansion), so there is no closure
  // object to capture.
  ...SIMD_METHOD_NAMES,
]);

/**
 * The builtin mutator methods per receiver type — the writes through a
 * binding the one mutability law names. Every entry mutates the object the
 * receiver references (an element write, a table entry, the byte buffer),
 * so a `let` root binding refuses exactly like a `mut self` call (E0217):
 * mutability is a property of the binding, and "immutable by default" must
 * be true for collections the way it already is for fields. `getOrInit`
 * rides the map's set: it inserts on a miss, so a `let` map refuses it too. The readers of
 * the same surfaces (`get`, `len`, `keys`, `has`, `values`, snapshots) stay
 * free on `let` — iteration snapshots and copies are reads, not writes.
 * The `store*` names are the SIMD window stores over `Array[f32|i32]`,
 * `Bytes` and `Slice[f32|i32|byte]`; `setUnchecked` on a `Slice` writes
 * through the view into the owner region.
 */
export const MUTATING_BUILTIN_METHODS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  [
    "array",
    new Set([
      "push",
      "pop",
      "set",
      "setUnchecked",
      "insert",
      "removeAt",
      "clear",
      "truncate",
      "storeF32x4",
      "storeI32x4",
      "storeF32x4Unchecked",
      "storeI32x4Unchecked",
      "storeF64x2",
      "storeI64x2",
      "storeF64x2Unchecked",
      "storeI64x2Unchecked",
      // The byte-storage scalar stores (Array[byte] carrier): writes, the
      // same mut law as every store method.
      ...SCALAR_STORE_NAMES,
    ]),
  ],
  [
    "bytes",
    new Set([
      "push",
      "set",
      "setUnchecked",
      "storeF32x4",
      "storeI32x4",
      "storeF32x4Unchecked",
      "storeI32x4Unchecked",
      "storeF64x2",
      "storeI64x2",
      "storeI16x8",
      "storeI8x16",
      "storeF64x2Unchecked",
      "storeI64x2Unchecked",
      "storeI16x8Unchecked",
      "storeI8x16Unchecked",
      // The byte-storage scalar stores (Bytes carrier).
      ...SCALAR_STORE_NAMES,
    ]),
  ],
  ["map", new Set(["set", "remove", "getOrInit"])],
  ["set", new Set(["add", "remove"])],
  [
    "slice",
    new Set([
      "setUnchecked",
      "storeF32x4",
      "storeI32x4",
      "storeF32x4Unchecked",
      "storeI32x4Unchecked",
      "storeF64x2",
      "storeI64x2",
      "storeF64x2Unchecked",
      "storeI64x2Unchecked",
      "storeI16x8",
      "storeI8x16",
      "storeI16x8Unchecked",
      "storeI8x16Unchecked",
      // The byte view's scalar stores (Slice[byte] carrier).
      ...SCALAR_STORE_NAMES,
    ]),
  ],
]);

/**
 * The math intrinsic named by a `float_math` builtin call. Every one compiles
 * to exactly one wasm instruction, so the semantics are the wasm spec's:
 * `sqrt` is correctly rounded IEEE; `nearest` is round-half-to-even (2.5 to
 * 2, -0.5 to -0); `min`/`max` follow the wasm zero law (min(+0,-0) = -0,
 * max(+0,-0) = +0) and propagate NaN whenever either operand is NaN; `abs`
 * flips only the sign bit; `copysign(y)` takes |self|'s magnitude with y's
 * sign bit.
 */
export type FloatMathOp =
  | "sqrt"
  | "abs"
  | "floor"
  | "ceil"
  | "trunc"
  | "nearest"
  | "min"
  | "max"
  | "copysign";

/**
 * The internal lowering op names of the f32/f64 classification methods (see
 * FLOAT_CLASS_OPS). `is_finite` and `is_normal` predate the camelCase
 * rename: the surface spellings are `isFinite` / `isNormal`, and the lowering
 * still switches on these internal values.
 */
export type FloatClassOp = "isNaN" | "isInfinite" | "is_finite" | "is_normal";

export const FLOAT_MATH_OPS: ReadonlySet<string> = new Set([
  "sqrt",
  "abs",
  "floor",
  "ceil",
  "trunc",
  "nearest",
  "min",
  "max",
  "copysign",
] as const);

/**
 * The f32/f64 classification methods: `isNaN`, `isInfinite`, `isFinite` and
 * `isNormal`, each answering bool. The laws are the IEEE categories the
 * names name, pinned bit-exact by tests:
 * - `isNaN` is `f != f` — true for every NaN payload, false for everything
 *   else (±0 are equal, so not NaN);
 * - the other three test `abs(f)` (sign-blind) against the exact boundary:
 *   `isInfinite` is `abs(f) == +inf`, `isFinite` is `abs(f) < +inf`
 *   (NaN and both infinities fail, every other value passes), and
 *   `isNormal` is `abs(f) >= the smallest normal` (NaN, ±0 and every
 *   subnormal fail; every normal and ±inf pass).
 * Keys are the surface method names; values are the internal lowering ops
 * (`FloatClassOp`) the lowering switches on.
 */
export const FLOAT_CLASS_OPS: ReadonlyMap<string, FloatClassOp> = new Map([
  ["isNaN", "isNaN"],
  ["isInfinite", "isInfinite"],
  ["isFinite", "is_finite"],
  ["isNormal", "is_normal"],
]);

/** The arithmetic half of a `checked_*` method name (see CHECKED_ARITH_OPS). */
export type CheckedArithOp = "add" | "sub" | "mul" | "div" | "rem";

/**
 * The i32/i64 checked arithmetic methods: `checked_add(y)`, `checked_sub(y)`,
 * `checked_mul(y)`, `checked_div(y)` and `checked_rem(y)`, each answering
 * `Option[T]` — Some of the mathematical result when it fits the width, None
 * on overflow. The laws, pinned at the exact boundaries by tests (and lived
 * by the rho-written std/checked.rho layer on top of the ordinary operators):
 * - add / sub: None when the result leaves T's range. The test is the
 *   branchless two's-complement trick — the sum overflowed iff BOTH operands'
 *   signs differ from the result's sign: `(a^t) & (b^t) < 0` for add, the
 *   same shape with `(a^b) & (a^t)` for sub.
 * - mul: None unless the product fits. The i32 form widens both operands to
 *   i64 and compares the exact product against the i32 range (no division,
 *   no traps); the i64 form wraps first, then answers None when `b != 0` and
 *   the wrapped product divided by `b` disagrees with `a` — the probe
 *   division is trap-free because its divisor is neither 0 nor -1, so the
 *   MIN / -1 corner the raw operator traps on cannot be reached (the b == -1
 *   case answers directly on `a == MIN`).
 * - div: None for a zero divisor AND for MIN / -1 (the one division the raw
 *   `/` traps on); every other pair answers Some of the quotient.
 * - rem: None ONLY for a zero divisor — MIN % -1 is defined here as 0,
 *   exactly what the wasm `rem_s` instruction and Rust's `checked_rem`
 *   answer.
 *
 * Byte arithmetic stays as-is (silent wrap): these are the demanding-code
 * forms for the wide integers. The lowerer builds the Some/None from these
 * tests over existing IR — no new runtime helpers.
 */
export const CHECKED_ARITH_OPS: ReadonlySet<string> = new Set([
  "checked_add",
  "checked_sub",
  "checked_mul",
  "checked_div",
  "checked_rem",
] as const);

/**
 * The internal lowering op names of the integer bit intrinsics (see
 * INT_BIT_METHODS). `popcnt` is the IR spelling of the surface name
 * `popcount` (the wasm instruction is `i32.popcnt`); every other name is
 * the surface spelling verbatim.
 */
export type IntBitOp =
  | "rotl"
  | "rotr"
  | "clz"
  | "ctz"
  | "popcount"
  | "byteswap";

/**
 * The i32/i64/u32/u64 bit intrinsics, keyed by surface method name, each
 * with its argument count. Every name is ONE wasm instruction on the
 * receiver's own width — except `byteswap`, which no wasm instruction
 * computes (the lowering expands it into a fixed rotate-and-mask pair, six
 * instructions, no branches and no traps; see `lowerBuiltinCall`). The laws
 * each name pins (documented per method in builtins-doc.ts, exercised by
 * tests and probes):
 * - `rotl(y)` / `rotr(y)`: rotate the receiver's bit pattern by `y`. wasm
 *   masks the count by the width (low 5 bits of an i32 count, low 6 of an
 *   i64), so counts >= width wrap: `rotl(x, 32)` on i32 is `x`, and a
 *   negative count rotates by its two's-complement residue. Never traps.
 * - `clz()` / `ctz()`: leading / trailing zero count; an all-zero receiver
 *   answers the width itself (32 / 64 — no undefined, unlike some ISAs).
 * - `popcount()`: number of set bits (`0xFFFFFFFFi32.popcount()` is 32).
 *   All three answer in the receiver's own width.
 * - `byteswap()`: reverse the receiver's bytes (0x12345678 -> 0x78563412 on
 *   i32). A pure bit permutation, never traps.
 *
 * The unsigned views (`udiv`/`urem`/`shr_u` and the ordering family) are
 * RETIRED with the unsigned word types: `x.ult(y)` and friends are a
 * pointed error (see RETIRED_UNSIGNED_METHODS), and the unsigned reading of
 * `/ % >> < <= > >=` lives on `u32` and `u64`.
 *
 * The receiver type is the argument type AND the result type: same width
 * in, same width out (`5i64.rotl(1i32)` is a type error, not a widening).
 * These are methods, exactly like the f32/f64 math intrinsics, because each
 * is (at worst) a fixed handful of instructions with no runtime call, no
 * allocation and no closure to capture — the placement law every
 * one-instruction builtin follows.
 */
export const INT_BIT_METHODS: ReadonlyMap<string, { op: IntBitOp; args: number }> = new Map([
  ["rotl", { op: "rotl", args: 1 }],
  ["rotr", { op: "rotr", args: 1 }],
  ["clz", { op: "clz", args: 0 }],
  ["ctz", { op: "ctz", args: 0 }],
  ["popcount", { op: "popcount", args: 0 }],
  ["byteswap", { op: "byteswap", args: 0 }],
]);

/**
 * The retired unsigned method views, with the pointed hint each names: the
 * unsigned reading the method carried is the OPERATOR on the unsigned word
 * types now — `u32` (an i32 word the compare/div/rem/shift instructions
 * read unsigned) and `u64` (the i64 twin). `x.ult(y)` on any integer
 * receiver is an error naming this table's hint, never a bare no-method.
 */
export const RETIRED_UNSIGNED_METHODS: ReadonlyMap<string, string> = new Map([
  ["udiv", "the unsigned quotient is '/' on u32 (or u64)"],
  ["urem", "the unsigned remainder is '%' on u32 (or u64)"],
  ["shr_u", "the logical shift is '>>' on u32 (or u64) — zeros shift in there"],
  ["ult", "the unsigned order is '<' on u32 (or u64) — cast the words with 'as' first"],
  ["ule", "the unsigned order is '<=' on u32 (or u64) — cast the words with 'as' first"],
  ["ugt", "the unsigned order is '>' on u32 (or u64) — cast the words with 'as' first"],
  ["uge", "the unsigned order is '>=' on u32 (or u64) — cast the words with 'as' first"],
  ["ucmp", "the unsigned three-way form is spelled with the operators on u32 (or u64): 'x < y', 'x > y', 'x == y'"],
]);

