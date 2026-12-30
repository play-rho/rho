/**
 * The vectorizer's shared lane vocabulary — the op tables, the
 * flavor/carrier classifiers, the budgets and the window-call spellings
 * the substrate vectorizer (`oir/vec.ts`) reads. The vocabulary is the
 * vectorizer's SHARED LAW, not shape matching: every body op maps onto
 * exactly the same lane surface and every refusal names exactly the same
 * text, because there is one table and one owner. The tables moved here
 * verbatim from the retired MIR vectorizer when the fallback machinery
 * was deleted (the ADR's law: a pass's pins move with the pass).
 *
 * Deterministic like every table here: same inputs, same answers.
 */

import type { IrFunc, IrInstr } from "../ir.js";

/** One loop's vectorization decision, for the on-request report. */
export interface VectorizeRemark {
  /** The function holding the loop. */
  fn: string;
  /** The loop's source span (the first span found in the loop), when any —
   * some IR spans carry the start alone. */
  span?: { start: number; end?: number } | undefined;
  /** true: the loop rewrote into a windowed main loop plus the scalar tail. */
  vectorized: boolean;
  /** Elements per window (4 for the 4-byte slots, 2 for the 8-byte slots,
   * 16 for the byte-packed carriers) — vectorized loops only. */
  width?: number | undefined;
  /** The lane family and the lane ops the body mapped onto
   * (`"f32x4 mul"`, `"i32x4 add,xor"`) — vectorized loops only. */
  family?: string | undefined;
  /** `"map"` (element-wise stores), `"reduce"` (the exact-order chain), or
   * `"copy"` (window moves with no lane ops) — vectorized loops only. */
  shape?: string | undefined;
  /** How many widened receivers a proven stretch guard discharged — the
   * guard's own length check replaces the min-bound prelude's conjunct for
   * that receiver, so the emitted main condition stays the plain
   * `i + step <= end`. Present (and > 0) only on vectorized loops that
   * fired through the guard admission. */
  guardsDischarged?: number | undefined;
  /** Why the loop stayed scalar — refused loops only. */
  reason?: string | undefined;
}

/** The on-request vectorization report (the `vectorizeReport` option). */
export interface VectorizeReport {
  remarks: VectorizeRemark[];
}

/** Largest whole-body subtree (in instructions) the rewrite duplicates. */
export const MAX_BODY = 96;

/** Most loops one function may vectorize (the module-bytes guard). */
export const MAX_VECTORIZES_PER_FUNC = 8;

/** Numeric headroom for every constant that enters the trip arithmetic. */
export const NUM_LIMIT = 1 << 30;

/**
 * The length-preserving element accesses the strict scans admit (the same
 * family bounds.ts's SAFE_CALLS classifies): reads, writes and length reads.
 * The std/simd window twins are length-preserving too (a candidate's own
 * rewrite, or hand-written code, sitting in a later candidate's scanned
 * stretch). Everything else — pushes, pops, user calls, allocations — kills
 * the proof: the length stability ends where they begin.
 */
export const LENGTH_PRESERVING =
  /^(rho_array_get|rho_array_get1|rho_array_get8|rho_array_get8f|rho_array_set|rho_array_set1|rho_array_set8|rho_array_set8f|rho_bytes_get|rho_bytes_set|rho_array_len|rho_bytes_len|rho_simd_load_i16x8|rho_simd_store_i16x8|rho_simd_load_f32x4|rho_simd_store_f32x4|rho_simd_load_i32x4|rho_simd_store_i32x4|rho_simd_load_f64x2|rho_simd_store_f64x2|rho_simd_load_i64x2|rho_simd_store_i64x2|rho_simd_bytes_load_f32x4|rho_simd_bytes_store_f32x4|rho_simd_bytes_load_i32x4|rho_simd_bytes_store_i32x4|rho_simd_bytes_load_f64x2|rho_simd_bytes_store_f64x2|rho_simd_bytes_load_i64x2|rho_simd_bytes_store_i64x2|rho_simd_bytes_load_i16x8|rho_simd_bytes_store_i16x8|rho_simd_bytes_load_i8x16|rho_simd_bytes_store_i8x16|rho_simd_bytes_load_ext8x8_s|rho_simd_bytes_load_ext8x8_u|rho_simd_bytes_load_ext16x4_s|rho_simd_bytes_load_ext16x4_u|rho_simd_bytes_load_ext32x2_s|rho_simd_bytes_load_ext32x2_u)(_unchecked)?(_b)?$/;

/** The element flavor a recognized site carries. */
export type Flavor = "f32" | "f64" | "i32" | "i64" | "bytes";

export function isArrayGet(func: string): boolean {
  return /^rho_array_get(_unchecked)?(_b)?$/.test(func);
}
export function isArraySet(func: string): boolean {
  return /^rho_array_set(_unchecked)?(_b)?$/.test(func);
}
export function isBytesGet(func: string): boolean {
  return /^rho_bytes_get(_unchecked)?(_b)?$/.test(func);
}
export function isBytesSet(func: string): boolean {
  return /^rho_bytes_set(_unchecked)?(_b)?$/.test(func);
}
/** Array[byte] — the byte-packed array carrier (one byte of storage per
 * element, the same layout Bytes uses; the window helpers' +12/+20 header
 * shape both carriers share). */
export function isByteSlotGet(func: string): boolean {
  return /^rho_array_get1(_unchecked)?(_b)?$/.test(func);
}
export function isByteSlotSet(func: string): boolean {
  return /^rho_array_set1(_unchecked)?(_b)?$/.test(func);
}

/** The flavor of a recognized get call (undefined = not a recognized get). */
export function flavorOfGet(instr: Extract<IrInstr, { k: "call" }>): Flavor | undefined {
  if (isArrayGet(instr.func)) return instr.resultConv === "bitsf32" ? "f32" : "i32";
  // The 8-byte-slot accessors: Array[f64] reads f64, Array[i64] reads i64
  // (no conversion wrinkle — the value IS the slot's 8 bytes).
  if (/^rho_array_get8f(_unchecked)?(_b)?$/.test(instr.func)) return "f64";
  if (/^rho_array_get8(_unchecked)?(_b)?$/.test(instr.func)) return "i64";
  if (isBytesGet(instr.func)) return "bytes";
  if (isByteSlotGet(instr.func)) return "bytes";
  return undefined;
}

/** The flavor of a recognized set call (undefined = not a recognized set). */
export function flavorOfSet(instr: Extract<IrInstr, { k: "call" }>): Flavor | undefined {
  if (isArraySet(instr.func)) return instr.argConv?.[2] === "f32bits" ? "f32" : "i32";
  if (/^rho_array_set8f(_unchecked)?(_b)?$/.test(instr.func)) return "f64";
  if (/^rho_array_set8(_unchecked)?(_b)?$/.test(instr.func)) return "i64";
  if (isBytesSet(instr.func)) return "bytes";
  if (isByteSlotSet(instr.func)) return "bytes";
  return undefined;
}

/** The site's window carrier: the bytes helpers index bytes over BOTH
 * byte-packed carriers (Bytes and Array[byte]); the array helpers index
 * elements of the slot families. Decided per site — one body may mix
 * carriers of one flavor (a Bytes load into an Array[byte] store), but a
 * receiver's own length always reads through its own carrier's helper. */
export function carrierOf(call: Extract<IrInstr, { k: "call" }>): "array" | "bytes" {
  return isBytesGet(call.func) || isBytesSet(call.func) ? "bytes" : "array";
}

/**
 * The reduction ops the exact-order chain admits: the rewrite replaces one
 * op per iteration with lane extracts chained onto the accumulator in
 * the scalar order (four over the 4-byte slots, two over the 8-byte
 * slots), so any deterministic non-trapping binop is
 * bit-identical to the scalar loop — the order is the scalar's own, and
 * associativity never enters. Wrapping integer add/sub/mul ride the release
 * law; fmin/fmax are associative to boot. Everything else (division and
 * remainder — the per-lane trap parity; the compares — no lane twin; the
 * casts) stays out.
 */
export const REDUCIBLE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["add", new Set(["f32", "f64", "i32", "i64"])],
  ["sub", new Set(["f32", "f64", "i32", "i64"])],
  ["mul", new Set(["f32", "f64", "i32", "i64"])],
  ["and", new Set(["i32", "i64"])],
  ["or", new Set(["i32", "i64"])],
  ["xor", new Set(["i32", "i64"])],
  ["fmin", new Set(["f32", "f64"])],
  ["fmax", new Set(["f32", "f64"])],
]);

/** The scalar wasm width a flavor's lanes ride (the extract/sum locals'). */
export function scalarWasmOf(flavor: Flavor): "f32" | "f64" | "i32" | "i64" {
  switch (flavor) {
    case "f32":
      return "f32";
    case "f64":
      return "f64";
    case "i64":
      return "i64";
    default:
      return "i32";
  }
}

/**
 * The lane family a body op's lane op belongs to — the one-family-per-candidate
 * law's unit. The four-lane float/integer families are the flavor's own; the
 * Bytes flavor splits: the bitwise ops ride the lane-blind i32x4 words (the
 * byte-uniform constant law), the wrap ops ride the true 8-bit lanes of
 * i8x16 — the scalar byte op wraps at 8 bits and so does i8x16_add/sub per
 * lane, so the map is exact where the i32x4 reading was not.
 */
export type LaneFam = "f32x4" | "f64x2" | "i32x4" | "i64x2" | "i8x16";

/** The v128 lane op (with its family) a scalar body op maps onto, or
 * undefined = refuse. */
export function laneOpOf(op: string, wasm: string, flavor: Flavor): { lane: string; fam: LaneFam } | undefined {
  if (flavor === "f32") {
    if (wasm !== "f32") return undefined;
    switch (op) {
      case "add":
        return { lane: "f32x4_add", fam: "f32x4" };
      case "sub":
        return { lane: "f32x4_sub", fam: "f32x4" };
      case "mul":
        return { lane: "f32x4_mul", fam: "f32x4" };
      case "div":
        return { lane: "f32x4_div", fam: "f32x4" };
      case "fmin":
        return { lane: "f32x4_min", fam: "f32x4" };
      case "fmax":
        return { lane: "f32x4_max", fam: "f32x4" };
      default:
        return undefined;
    }
  }
  if (flavor === "f64") {
    if (wasm !== "f64") return undefined;
    switch (op) {
      case "add":
        return { lane: "f64x2_add", fam: "f64x2" };
      case "sub":
        return { lane: "f64x2_sub", fam: "f64x2" };
      case "mul":
        return { lane: "f64x2_mul", fam: "f64x2" };
      case "div":
        return { lane: "f64x2_div", fam: "f64x2" };
      case "fmin":
        return { lane: "f64x2_min", fam: "f64x2" };
      case "fmax":
        return { lane: "f64x2_max", fam: "f64x2" };
      default:
        return undefined;
    }
  }
  if (flavor === "i64") {
    // The wrapping integer ops of the 64-bit lanes: add/sub/mul wrap per
    // lane exactly like scalar i64; the bitwise ops are lane-blind; the
    // shifts take the count modulo 64 on both sides of the map.
    if (wasm !== "i64") return undefined;
    switch (op) {
      case "add":
        return { lane: "i64x2_add", fam: "i64x2" };
      case "sub":
        return { lane: "i64x2_sub", fam: "i64x2" };
      case "mul":
        return { lane: "i64x2_mul", fam: "i64x2" };
      case "and":
        return { lane: "i64x2_and", fam: "i64x2" };
      case "or":
        return { lane: "i64x2_or", fam: "i64x2" };
      case "xor":
        return { lane: "i64x2_xor", fam: "i64x2" };
      case "shl":
        return { lane: "i64x2_shl", fam: "i64x2" };
      case "shr_s":
        return { lane: "i64x2_shr_s", fam: "i64x2" };
      case "shr_u":
        return { lane: "i64x2_shr_u", fam: "i64x2" };
      default:
        return undefined;
    }
  }
  // i32 and Bytes windows: the wrapping integer ops.
  if (wasm !== "i32") return undefined;
  switch (op) {
    case "add":
      return flavor === "i32" ? { lane: "i32x4_add", fam: "i32x4" } : { lane: "i8x16_add", fam: "i8x16" };
    case "sub":
      return flavor === "i32" ? { lane: "i32x4_sub", fam: "i32x4" } : { lane: "i8x16_sub", fam: "i8x16" };
    case "mul":
      return flavor === "i32" ? { lane: "i32x4_mul", fam: "i32x4" } : undefined;
    case "and":
      return { lane: "i32x4_and", fam: "i32x4" };
    case "or":
      return { lane: "i32x4_or", fam: "i32x4" };
    case "xor":
      return { lane: "i32x4_xor", fam: "i32x4" };
    case "shl":
      // i32 windows: the count rides the lane instruction as the scalar i32
      // operand it already is, modulo 32 on both sides — any invariant count
      // is exact. Bytes windows: the lane shifts by count mod 8 where the
      // scalar shifts by count mod 32 before the byte mask — exact only for
      // a constant count already below 8 (checked at the plan).
      return flavor === "i32" ? { lane: "i32x4_shl", fam: "i32x4" } : { lane: "i8x16_shl", fam: "i8x16" };
    case "shr_s":
      // i32 windows only. Bytes refuse: a byte lane at 0x80 reads as a
      // negative i8, and the lane's arithmetic shift answers a different
      // byte than the scalar's shift over the unsigned element.
      return flavor === "i32" ? { lane: "i32x4_shr_s", fam: "i32x4" } : undefined;
    case "shr_u":
      return flavor === "i32" ? { lane: "i32x4_shr_u", fam: "i32x4" } : { lane: "i8x16_shr_u", fam: "i8x16" };
    default:
      return undefined;
  }
}

/** Whether a mapped lane op takes its second operand as the scalar i32
 * count (the shifts' shape — no v128 image, no splat). */
export function isLaneShift(lane: string): boolean {
  return lane.endsWith("_shl") || lane.endsWith("_shr_s") || lane.endsWith("_shr_u");
}

/** The v128 unop name (with its family) a scalar body unop maps onto, or
 * undefined = refuse. */
export function laneUnopOf(op: string, wasm: string, flavor: Flavor): { lane: string; fam: LaneFam } | undefined {
  if (flavor === "f32" && wasm === "f32") {
    switch (op) {
      case "abs":
        return { lane: "abs", fam: "f32x4" };
      case "neg":
        return { lane: "neg", fam: "f32x4" };
      case "sqrt":
        return { lane: "sqrt", fam: "f32x4" };
      case "ceil":
        return { lane: "f32x4_ceil", fam: "f32x4" };
      case "floor":
        return { lane: "f32x4_floor", fam: "f32x4" };
      case "trunc":
        return { lane: "f32x4_trunc", fam: "f32x4" };
      case "nearest":
        return { lane: "f32x4_nearest", fam: "f32x4" };
      default:
        return undefined;
    }
  }
  if (flavor === "f64" && wasm === "f64") {
    switch (op) {
      case "abs":
        return { lane: "f64x2_abs", fam: "f64x2" };
      case "neg":
        return { lane: "f64x2_neg", fam: "f64x2" };
      case "sqrt":
        return { lane: "f64x2_sqrt", fam: "f64x2" };
      case "ceil":
        return { lane: "f64x2_ceil", fam: "f64x2" };
      case "floor":
        return { lane: "f64x2_floor", fam: "f64x2" };
      case "trunc":
        return { lane: "f64x2_trunc", fam: "f64x2" };
      case "nearest":
        return { lane: "f64x2_nearest", fam: "f64x2" };
      default:
        return undefined;
    }
  }
  return undefined;
}

/** The lane family a flavor's window copies ride when the body has no ops
 * (the load/store names' family — every family's 16-byte reinterpret moves
 * the same bytes, so the pick is free). */
export function defaultFamOf(flavor: Flavor): LaneFam {
  switch (flavor) {
    case "f64":
      return "f64x2";
    case "i64":
      return "i64x2";
    case "f32":
      return "f32x4";
    default:
      return "i32x4"; // i32 arrays and Bytes copies
  }
}

/** A byte-uniform constant: all four bytes equal, so a lane-wide bitwise op
 * with it computes the masked byte op on every element. */
export function byteUniformConst(v: number): boolean {
  const b0 = v & 0xff;
  return b0 === ((v >>> 8) & 0xff) && b0 === ((v >>> 16) & 0xff) && b0 === ((v >>> 24) & 0xff);
}

/**
 * What the recognizer decided about one scalar slot the main loop consumes:
 * the window load of a get's result, a splat of a constant, a splat of a
 * loop-invariant scalar local, or the result of a lane op. Keyed by the slot
 * the scalar producer wrote. A lane op whose mapped instruction takes the
 * second operand as the scalar i32 count (the shifts) carries `count`
 * instead of planning the rhs as a v128 image — the lane shift instruction
 * has no splat shape.
 */
export type CountPlan =
  | { kind: "countConst"; wasm: "i32"; value: number | bigint }
  // `wrap`: the scalar count rides an i64 slot (the lowerer widens a shift
  // count to the left operand's width) and the lane instruction takes the
  // count as an i32 — the rewrite emits the i32 wrap first. Exact: the
  // lane shift takes the count modulo 64, and 64 divides 2^32, so the
  // wrapped count's mod-64 answer is the scalar's.
  | { kind: "countLocal"; local: number; wrap?: boolean };

/** The loop's own source span: the first span any instruction in the loop's
 * subtree carries (the accesses' spans name the loop's source region). */
export function loopSpan(loop: Extract<IrInstr, { k: "while" }>): { start: number; end?: number } | undefined {
  const stack: IrInstr[][] = [loop.condInstrs, loop.body];
  while (stack.length > 0) {
    for (const ins of stack.pop()!) {
      if ("span" in ins && ins.span !== undefined) return ins.span;
      if (ins.k === "while") stack.push(ins.condInstrs, ins.body);
      else if (ins.k === "if") stack.push(ins.then, ins.else);
      else if (ins.k === "blockScope") stack.push(ins.body);
    }
  }
  return undefined;
}

/** One fresh temp local of the given wasm width (the rewrites' plumbing). */
export function newTempLocal(fn: IrFunc, name: string, wasm: "i32" | "f32" | "f64" | "i64" | "v128"): number {
  const idx = fn.locals.length;
  fn.locals.push({
    index: idx,
    name,
    type: { kind: "prim", name: wasm, wasm, heap: false },
    wasm,
    heap: false,
    isParam: false,
    isTemp: true,
  });
  return idx;
}
