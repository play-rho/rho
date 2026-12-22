// Builtin method surfaces: SIMD lanes, slice/builtin method name tables, float/checked/int-bit op surfaces — moved verbatim from checker.ts.

import { Expr, IntLitExpr } from "../ast.js";
import { SimdLanes } from "../types.js";

/**
 * The SIMD intrinsic named by a `simd` builtin call. Each one compiles to
 * exactly one wasm SIMD instruction (the 0xFD opcode space) over v128
 * locals — no runtime call anywhere in the lowering:
 *
 * - f32x4 arithmetic follows the per-lane IEEE laws of the scalar methods
 *   (`f32x4Add` is four independent `+`; `f32x4Min`/`f32x4Max` propagate NaN
 *   per lane and order zeros exactly like scalar `min`/`max`; `f32x4Sqrt` is
 *   correctly rounded per lane). Reassociating a sum ACROSS lanes or over
 *   the loop (`(a+b)+(c+d)` versus `((a+b)+c)+d`) gives a different
 *   rounding — that is the one determinism note of the surface, stated in
 *   the spec.
 * - i32x4 arithmetic wraps per lane exactly like scalar i32 ops; the bit ops
 *   are the lane-blind `v128.and`/`or`/`xor` instructions.
 * - `ExtractLane` takes the lane index as a compile-time integer literal
 *   0..3 (the wasm instruction carries it as an immediate); `ReplaceLane`
 *   additionally takes the lane's value.
 * - `Splat` broadcasts one scalar into all four lanes; it is the only way to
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
  | "f32x4ExtractLane"
  | "f32x4ReplaceLane"
  | "i32x4Splat"
  | "i32x4Add"
  | "i32x4Sub"
  | "i32x4Mul"
  | "i32x4And"
  | "i32x4Or"
  | "i32x4Xor"
  | "i32x4ExtractLane"
  | "i32x4ReplaceLane";

/** The f32x4 method names on a V128 receiver, keyed to their SimdOp. */
export const F32X4_V128_METHODS: ReadonlyMap<string, SimdOp> = new Map([
  ["f32x4Add", "f32x4Add"],
  ["f32x4Sub", "f32x4Sub"],
  ["f32x4Mul", "f32x4Mul"],
  ["f32x4Div", "f32x4Div"],
  ["f32x4Min", "f32x4Min"],
  ["f32x4Max", "f32x4Max"],
  ["f32x4Abs", "f32x4Abs"],
  ["f32x4Neg", "f32x4Neg"],
  ["f32x4Sqrt", "f32x4Sqrt"],
  ["f32x4ExtractLane", "f32x4ExtractLane"],
  ["f32x4ReplaceLane", "f32x4ReplaceLane"],
]);

/** The i32x4 method names on a V128 receiver. */
export const I32X4_V128_METHODS: ReadonlyMap<string, SimdOp> = new Map([
  ["i32x4Add", "i32x4Add"],
  ["i32x4Sub", "i32x4Sub"],
  ["i32x4Mul", "i32x4Mul"],
  ["i32x4And", "i32x4And"],
  ["i32x4Or", "i32x4Or"],
  ["i32x4Xor", "i32x4Xor"],
  ["i32x4ExtractLane", "i32x4ExtractLane"],
  ["i32x4ReplaceLane", "i32x4ReplaceLane"],
]);

/**
 * The splat methods: `f32x4Splat()` on an f32 receiver, `i32x4Splat()` on an
 * i32 receiver — the scalar-to-vector constructors of the surface.
 */
export const SIMD_SPLAT_METHODS: ReadonlyMap<string, { op: SimdOp; lanes: SimdLanes }> = new Map([
  ["f32x4Splat", { op: "f32x4Splat", lanes: "f32x4" }],
  ["i32x4Splat", { op: "i32x4Splat", lanes: "i32x4" }],
]);

/**
 * The window load/store methods over the array families: `loadF32x4(i)` /
 * `storeF32x4(i, v)` on Array[f32] (the element index selects a 4-element
 * window) and the i32x4 twins on Array[i32]. Bounds-checked like element
 * access, with the window's width: `i + 4 <= len` must hold.
 */
export const SIMD_ARRAY_METHODS: ReadonlyMap<string, { lanes: SimdLanes; store: boolean; unchecked?: boolean }> = new Map([
  ["loadF32x4", { lanes: "f32x4", store: false }],
  ["storeF32x4", { lanes: "f32x4", store: true }],
  ["loadI32x4", { lanes: "i32x4", store: false }],
  ["storeI32x4", { lanes: "i32x4", store: true }],
  // The explicit escape hatches (same contract as getUnchecked/setUnchecked):
  // out-of-range access is undefined within the sandbox.
  ["loadF32x4Unchecked", { lanes: "f32x4", store: false, unchecked: true }],
  ["storeF32x4Unchecked", { lanes: "f32x4", store: true, unchecked: true }],
  ["loadI32x4Unchecked", { lanes: "i32x4", store: false, unchecked: true }],
  ["storeI32x4Unchecked", { lanes: "i32x4", store: true, unchecked: true }],
]);

/**
 * The window load/store methods over Bytes: the byte index selects a
 * 16-byte window (four f32 or four i32 lanes), bounds-checked with the
 * byte width: `b + 16 <= len`.
 */
export const SIMD_BYTES_METHODS: ReadonlyMap<string, { lanes: SimdLanes; store: boolean; unchecked?: boolean }> = new Map([
  ["loadF32x4", { lanes: "f32x4", store: false }],
  ["storeF32x4", { lanes: "f32x4", store: true }],
  ["loadI32x4", { lanes: "i32x4", store: false }],
  ["storeI32x4", { lanes: "i32x4", store: true }],
  ["loadF32x4Unchecked", { lanes: "f32x4", store: false, unchecked: true }],
  ["storeF32x4Unchecked", { lanes: "f32x4", store: true, unchecked: true }],
  ["loadI32x4Unchecked", { lanes: "i32x4", store: false, unchecked: true }],
  ["storeI32x4Unchecked", { lanes: "i32x4", store: true, unchecked: true }],
]);

/**
 * The window load/store methods over a slice view: the ELEMENT index of a
 * `Slice[f32]`/`Slice[i32]` selects a 4-element window (the array twin's
 * law, `i + 4 <= s.len()` against the view's own length), and the byte
 * index of a `Slice[byte]` selects a 16-byte window (the Bytes twin's law,
 * `b + 16 <= s.len()`). The same eight spellings, the same window width
 * per carrier; the view's own check and nothing else.
 */
export const SIMD_SLICE_METHODS: ReadonlyMap<string, { lanes: SimdLanes; store: boolean; unchecked?: boolean }> = new Map([
  ["loadF32x4", { lanes: "f32x4", store: false }],
  ["storeF32x4", { lanes: "f32x4", store: true }],
  ["loadI32x4", { lanes: "i32x4", store: false }],
  ["storeI32x4", { lanes: "i32x4", store: true }],
  ["loadF32x4Unchecked", { lanes: "f32x4", store: false, unchecked: true }],
  ["storeF32x4Unchecked", { lanes: "f32x4", store: true, unchecked: true }],
  ["loadI32x4Unchecked", { lanes: "i32x4", store: false, unchecked: true }],
  ["storeI32x4Unchecked", { lanes: "i32x4", store: true, unchecked: true }],
]);

/** Every SIMD method name, for the "not a method value" diagnostic set. */
export const SIMD_METHOD_NAMES: ReadonlySet<string> = new Set([
  ...F32X4_V128_METHODS.keys(),
  ...I32X4_V128_METHODS.keys(),
  ...SIMD_SPLAT_METHODS.keys(),
  ...SIMD_ARRAY_METHODS.keys(),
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
 * The lane index of an extract/replace call must be a compile-time integer
 * literal in 0..3: the wasm instruction carries it as an immediate operand,
 * so a runtime index cannot lower to one instruction. Returns undefined when
 * the argument is not a plain integer literal.
 */
export function laneIndexOf(arg: Expr | undefined): number | undefined {
  if (arg === undefined || arg.kind !== "IntLitExpr") return undefined;
  const v = arg.value;
  if (v < 0n || v > 3n) return undefined;
  return Number(v);
}
/** Builtin method names, for the "method values are not supported" diagnostic. */
/** The method spellings a slice view carries (see checkFieldExpr's refusal). */
export const SLICE_METHOD_NAMES: ReadonlySet<string> = new Set(["len", "getUnchecked", "setUnchecked"]);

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
 * so a `let` root binding refuses exactly like a `mut self` call (E0218):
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
    ]),
  ],
  ["map", new Set(["set", "remove", "getOrInit"])],
  ["set", new Set(["add", "remove"])],
  ["slice", new Set(["setUnchecked", "storeF32x4", "storeI32x4", "storeF32x4Unchecked", "storeI32x4Unchecked"])],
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

