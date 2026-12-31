/**
 * Mid-level IR for rho.
 *
 * Design: every value lives in an IR local slot (mirrored 1:1 by a Wasm local).
 * Instructions either produce into a slot, consume a slot (ownership transfer),
 * borrow a slot (read without taking ownership), or manage reference counts.
 * Heap-typed slots carry owned references; the dedicated `rc-insert` pass makes
 * ownership explicit by inserting `Dup` / `Drop` style instructions which are
 * then verified by `verifyRcBalance`.
 *
 * Heap object layout (little endian):
 *   +0  strong_rc: u32
 *   +4  weak_rc:   u32
 *   +8  type_tag:  u32   (0 = string; a struct/closure type id; for an enum
 *       the id ORs its variant into the word's high half: tag | (variant << 16))
 *   +12 payload:
 *     - struct fields (each aligned)
 *     - enum: payload slots packed from +12 (each slot aligned by its wasm
 *       type; the variant rides the tag word — the IR's allocEnum still
 *       names typeId + variantTag separately, the emitter packs them)
 *     - string: len: u32 at +12, cap: u32 at +16, UTF-8 bytes at +20
 */

import { ClosureDef, EnumDef, GuardedGroupArrayShape, HandleDef, ParamDefault, RhoType, SimdLanes, StructDef, UnboxedArrayShape, WasmVal } from "./types.js";
import { Span } from "./span.js";

export type IrWasmType = WasmVal;

/** A scalar piece of an interpolation: formatted straight into the concat result buffer. */
export type InterpPieceKind = "str" | "i32" | "byte" | "u32" | "u64" | "i64" | "char";

export interface IrLocal {
  index: number;
  /**
   * User variable name, or (debug builds only — `EmitOptions.debug`, or the
   * lab harness's `tempLabels` force) a debug label for compiler
   * temporaries. A release build leaves a temporary's name absent: nothing
   * in the release pipeline reads it, so the label string is never minted
   * (see `Lowerer.newTemp`).
   */
  name?: string;
  type: RhoType;
  wasm: WasmVal | "none";
  heap: boolean;
  isParam: boolean;
  isTemp: boolean;
  /**
   * True on a parameter the callee receives as a BORROWED view of the
   * caller's object — the RC pass initializes the slot to its borrowed
   * state instead of "owned" (no frame-end drop, balanced alive at exit per
   * the verifier's borrowed rule), and the tail-recursion pass bails on the
   * function (its re-binding would overwrite the caller's slot). Three
   * producers mark it: the lowering of a `fn m(mut self)` method's receiver
   * (unconditional by the method's declaration — the dyn dispatch box and
   * the fn-value `$env`/args words the same way), the read-only receiver
   * rewrite (`readOnlyCallOpt` — a first parameter the escape analysis
   * proves never stored), and the read-only heap-parameter rewrite
   * (`readOnlyParamsOpt` — every candidate parameter of a callee the same
   * analysis proves read-only above position 0).
   */
  borrowedRecv?: boolean;
  /**
   * The declared row a loop-header carrier row carries: the legalizer
   * annotates every heap block-argument row whose carried slot is a user
   * binding (never another carrier row), and the RC pass's overwrite law
   * reads it. A store into the declared row is the binding's overwrite —
   * the moment the value's last use names — so the carrier's held value
   * must die THERE, not at the carrier's frame-end drop: the release-point
   * law the spec states ("the release point is the value's LAST USE") and
   * the drop-hook timing the 20k-chain pin holds. Without the annotation
   * the carrier keeps the value alive past the overwrite and every hook
   * the value's death owed fires at the frame's end, after the program
   * moved on.
   */
  carrierOf?: number;
}

/**
 * `shr_s` is the arithmetic (sign-propagating) right shift used by i32/i64;
 * `shr_u` is the logical (zero-filling) shift used by `byte`, whose values are
 * unsigned 8-bit. `shl` wraps like wasm: the shift count is taken modulo the
 * width of the left operand (32 or 64 bits).
 *
 * `fmin` / `fmax` / `copysign` are the float-only operations of the f32/f64
 * method surface (never produced by rho's `+ - * / %` operator lowering): they
 * carry the wasm NaN law — if either operand is NaN, the result is NaN (the
 * left operand's payload wins, quieted when the input was signaling); and the
 * wasm zero law — `fmin(+0, -0) = -0`, `fmax(+0, -0) = +0`. They are not in
 * `isCommutativeBinop`: swapping the operands can permute which NaN payload
 * propagates, so the emitter keeps the written order.
 */
/**
 * The SIMD operators of the std/simd surface, one wasm SIMD instruction each.
 * The lane family is part of the operator name so the (op, wasm "v128") pair
 * stays self-describing. `f32x4_*`/`f64x2_*` follow the per-lane IEEE laws of
 * their scalar twins (`f32x4_min`/`f32x4_max` are `fmin`/`fmax`'s NaN/zero
 * law, per lane); the integer families' add/sub/mul wrap per lane like the
 * scalar ops of the lane's width; the saturating ops clamp at the lane
 * width; the compares answer the wasm lane masks (all-ones / all-zeros per
 * lane); the bit ops map to the lane-blind `v128.and`/`or`/`xor`
 * instructions; the shifts take the count in an i32 operand; `*_narrow_*`
 * truncate with saturation from two source vectors; `i32x4_dot_i16x8_s`
 * pairs the i16 lanes' signed products and sums adjacent pairs into the
 * i32 lanes. Like the scalar ops, they are never produced by rho's
 * `+ - * /` operator lowering — only by the std/simd method surface.
 */
type SimdBinOp =
  | "f32x4_add"
  | "f32x4_sub"
  | "f32x4_mul"
  | "f32x4_div"
  | "f32x4_min"
  | "f32x4_max"
  | "i32x4_add"
  | "i32x4_sub"
  | "i32x4_mul"
  | "i32x4_and"
  | "i32x4_or"
  | "i32x4_xor"
  | "i32x4_shl"
  | "i32x4_shr_s"
  | "i32x4_shr_u"
  | "i32x4_min_s"
  | "i32x4_min_u"
  | "i32x4_max_s"
  | "i32x4_max_u"
  | "i32x4_eq"
  | "i32x4_ne"
  | "i32x4_lt_s"
  | "i32x4_lt_u"
  | "i32x4_gt_s"
  | "i32x4_gt_u"
  | "i32x4_le_s"
  | "i32x4_le_u"
  | "i32x4_ge_s"
  | "i32x4_ge_u"
  | "i32x4_dot_i16x8_s"
  | "f64x2_add"
  | "f64x2_sub"
  | "f64x2_mul"
  | "f64x2_div"
  | "f64x2_min"
  | "f64x2_max"
  | "f64x2_eq"
  | "f64x2_ne"
  | "f64x2_lt"
  | "f64x2_gt"
  | "f64x2_le"
  | "f64x2_ge"
  | "i64x2_add"
  | "i64x2_sub"
  | "i64x2_mul"
  | "i64x2_and"
  | "i64x2_or"
  | "i64x2_xor"
  | "i64x2_shl"
  | "i64x2_shr_s"
  | "i64x2_shr_u"
  | "i64x2_eq"
  | "i64x2_ne"
  | "i64x2_lt_s"
  | "i64x2_gt_s"
  | "i64x2_le_s"
  | "i64x2_ge_s"
  | "i16x8_add"
  | "i16x8_sub"
  | "i16x8_mul"
  | "i16x8_add_sat_s"
  | "i16x8_add_sat_u"
  | "i16x8_sub_sat_s"
  | "i16x8_sub_sat_u"
  | "i16x8_min_s"
  | "i16x8_min_u"
  | "i16x8_max_s"
  | "i16x8_max_u"
  | "i16x8_q15mulr_sat_s"
  | "i16x8_avgr_u"
  | "i16x8_shl"
  | "i16x8_shr_s"
  | "i16x8_shr_u"
  | "i16x8_narrow_i32x4_s"
  | "i16x8_narrow_i32x4_u"
  | "i16x8_eq"
  | "i16x8_ne"
  | "i16x8_lt_s"
  | "i16x8_lt_u"
  | "i16x8_gt_s"
  | "i16x8_gt_u"
  | "i16x8_le_s"
  | "i16x8_le_u"
  | "i16x8_ge_s"
  | "i16x8_ge_u"
  | "i8x16_add"
  | "i8x16_sub"
  | "i8x16_add_sat_s"
  | "i8x16_add_sat_u"
  | "i8x16_sub_sat_s"
  | "i8x16_sub_sat_u"
  | "i8x16_min_s"
  | "i8x16_min_u"
  | "i8x16_max_s"
  | "i8x16_max_u"
  | "i8x16_avgr_u"
  | "i8x16_swizzle"
  | "i8x16_narrow_i16x8_s"
  | "i8x16_narrow_i16x8_u"
  | "i8x16_shl"
  | "i8x16_shr_s"
  | "i8x16_shr_u"
  | "i8x16_eq"
  | "i8x16_ne"
  | "i8x16_lt_s"
  | "i8x16_lt_u"
  | "i8x16_gt_s"
  | "i8x16_gt_u"
  | "i8x16_le_s"
  | "i8x16_le_u"
  | "i8x16_ge_s"
  | "i8x16_ge_u"
  | "f32x4_eq"
  | "f32x4_ne"
  | "f32x4_lt"
  | "f32x4_gt"
  | "f32x4_le"
  | "f32x4_ge";

export type IrBinOp =
  | "add"
  | "sub"
  | "mul"
  | "div"
  | "rem"
  | /**
     * The unsigned integer views (`udiv`/`urem` methods): both operands are
     * read as bit patterns — huge for negatives. `udiv` traps only on a zero
     * divisor (the signed `MIN / -1` corner does not exist unsigned);
     * `urem` traps only on a zero divisor too. Both carry the div-trap span
     * law: the emitter fills the trap record (div fault, operands, site)
     * before the raw instruction can fault.
     */ "udiv"
  | "urem"
  | /**
     * The rotate intrinsics (`rotl`/`rotr` methods): one wasm instruction.
     * The count is masked by the width (i32: low 5 bits, i64: low 6 bits), so
     * `rotl(x, 32)` on i32 is `x` and a negative count rotates by its
     * two's-complement residue — never a trap, never a widening.
     */ "rotl"
  | "rotr"
  | "and"
  | "or"
  | "xor"
  | "shl"
  | "shr_s"
  | "shr_u"
  | "fmin"
  | "fmax"
  | "copysign"
  | "eq"
  | "ne"
  | "lt"
  | "le"
  | "gt"
  | "ge"
  | /**
     * The unsigned ordering views (`ult`/`ule`/`ugt`/`uge` methods): both
     * operands are read as bit patterns — `0 - 1i32.ult(0)` is false, where
     * the signed `lt` reads -1 < 0. Each is exactly one wasm instruction
     * (`i32/i64.lt_u` and twins); the answer is the usual comparison 0/1 in
     * an i32 dst regardless of the operand width. Never traps.
     */ "lt_u"
  | "le_u"
  | "gt_u"
  | "ge_u"
  | SimdBinOp;

/**
 * The narrow-result law one arithmetic result carries — the byte masking law
 * generalized over the narrow primitives. `bits` is the width the result is
 * reduced to at production; `signed` says whether the reduction SIGN-extends
 * (i8/i16 keep their two's-complement reading) or zero-masks (byte/u16).
 * u32 and u64 carry no law: an i32/i64 word already holds their value, and
 * the unsigned instructions do the rest.
 */
export interface NarrowLaw {
  bits: 8 | 16;
  signed: boolean;
}

/**
 * `not` is boolean complement (i32). `neg` is numeric negation. The remaining
 * six are the float rounding/math intrinsics of the f32/f64 method surface,
 * each exactly one wasm instruction:
 * - `sqrt`: correctly rounded IEEE square root (NaN in -> canonical NaN out,
 *   negative operand -> NaN),
 * - `abs`: clears the sign bit (abs(-0.0) = +0.0, abs(NaN) = |payload| NaN),
 * - `floor` / `ceil` / `trunc`: toward -inf / +inf / 0, preserving +-0,
 * - `nearest`: round-half-to-even (the wasm instruction — 2.5 to 2, 3.5 to 4,
 *   -0.5 to -0; NOT JavaScript's Math.round).
 */
export type IrUnOp =
  | "neg"
  | "not"
  /**
   * The integer bit-count intrinsics (`clz`/`ctz`/`popcount` methods), each
   * exactly one wasm instruction over the receiver's own width:
   * - `clz` counts leading zero bits — 32 for an all-zero i32, 64 for an
   *   all-zero i64 (`clz(1)` is 31 on i32);
   * - `ctz` counts trailing zero bits — the same all-zero law;
   * - `popcnt` counts set bits (`popcount(0xFFFFFFFF)` is 32).
   * The result is the receiver's own width (the wasm instruction's), so
   * `0xFFFFFFFFi32.popcount()` answers 32 as i32.
   */
  | "clz"
  | "ctz"
  | "popcnt"
  | "sqrt"
  | "abs"
  | "floor"
  | "ceil"
  | "trunc"
  | "nearest"
  /**
   * The SIMD family-spelled unary ops (over v128, one 0xFD instruction
   * each): the float families' abs/neg/sqrt/rounding, the trunc_sat and
   * convert pairs (the converting op names both sides — the source family
   * and the destination family), the demote/promote pair, i8x16.popcnt and
   * the i16x8 extends. The plain `sqrt`/`abs`/`neg` names with wasm "v128"
   * remain the f32x4 readings (the surface's alias spellings).
   */
  | SimdUnOp;

type SimdUnOp =
  | "f32x4_abs"
  | "f32x4_neg"
  | "f32x4_sqrt"
  | "f32x4_ceil"
  | "f32x4_floor"
  | "f32x4_trunc"
  | "f32x4_nearest"
  | "f64x2_abs"
  | "f64x2_neg"
  | "f64x2_sqrt"
  | "f64x2_ceil"
  | "f64x2_floor"
  | "f64x2_trunc"
  | "f64x2_nearest"
  | "i8x16_popcnt"
  | "i16x8_extend_low_i8x16_s"
  | "i16x8_extend_high_i8x16_s"
  | "i16x8_extend_low_i8x16_u"
  | "i16x8_extend_high_i8x16_u"
  | "i32x4_trunc_sat_f32x4_s"
  | "i32x4_trunc_sat_f32x4_u"
  | "i32x4_trunc_sat_f64x2_s_zero"
  | "i32x4_trunc_sat_f64x2_u_zero"
  | "f32x4_convert_i32x4_s"
  | "f32x4_convert_i32x4_u"
  | "f32x4_demote_f64x2_zero"
  | "f64x2_convert_low_i32x4_s"
  | "f64x2_convert_low_i32x4_u"
  | "f64x2_promote_low_f32x4";

/**
 * Per-argument Wasm type conversion for `call`, used when an argument local's
 * Wasm type differs from the callee parameter. The hash-table runtime takes
 * 64-bit keys as two i32 halves, so an i64 key local is split by the emitter:
 * - "lo32": take the low 32 bits of an i64 local (i32.wrap_i64)
 * - "hi32": take the high 32 bits of an i64 local (i64.shr_u 32, i32.wrap_i64)
 * - "ext64": zero-extend an i32 local to i64 (i64.extend_i32_u)
 */
export type IrArgConv = "lo32" | "hi32" | "ext64" | "f32bits" | "bitsf32";

export interface IrFieldInit {
  offset: number;
  /** Local slot holding the field value; consumed by this instruction. */
  src: number;
  wasm: WasmVal;
}

export interface IrEnumPayload {
  /** Index of the payload slot within the variant (parallel to VariantLayout.slots). */
  slot: number;
  offset: number;
  src: number;
  wasm: WasmVal;
}

/** One capture value stored into a closure object at creation. */
export interface IrClosureCapture {
  /** Byte offset of the capture slot inside the closure object. */
  offset: number;
  /** Local slot holding the value; consumed by this instruction. */
  src: number;
  wasm: WasmVal;
  /**
   * The member index INSIDE a group-typed source local, when this entry
   * carries one member word of an inline group (a value struct, or an
   * inline enum — one entry per member, each at its own offset inside the
   * capture span): the emitter reads `wIdx(src) + member`, the same
   * consecutive-slot law every group copy speaks. Undefined for a whole
   * scalar capture (the default shape).
   */
  member?: number;
}

export type IrInstr =
  | {
      k: "const";
      dst: number;
      wasm: IrWasmType;
      value: number | bigint;
      /**
       * An i32 const whose value IS a funcref-table slot (a vtable-compare's
       * arm in the dyn downcast match and the dyn-to-dyn upcast): the
       * reachability pass keeps the slot alive beside the `allocDyn` boxes
       * and the emitter rewrites the value through `slotRemap`, so the
       * compare reads the table's final numbering, not the lower-time one.
       */
      slotRef?: number;
    }
  /**
   * A mention of a heap-shaped top-level constant: the static pool object's
   * address lands in `dst`. The name keys `IrModule.constPool` (and the
   * emitter's own map) — the emitter prunes the pool to the objects the
   * kept functions mention, so an unused constant costs no segment bytes.
   */
  | { k: "constAddr"; dst: number; name: string }
  /**
   * Load a string literal as a static-pool reference. The pool object's
   * strong-rc header carries the immortal sentinel (see lower.ts), so the
   * runtime treats dup/drop on it as no-ops and never frees or mutates it;
   * the RC discipline here is unchanged — the slot is owned, consumed, and
   * dropped like any heap value, and those drops are runtime no-ops.
   */
  | { k: "loadStaticString"; dst: number; dataOffset: number; len: number }
  /**
   * Concatenate two or more strings in one step: one total-size pass, one
   * allocation, one copy per piece. Every string piece is consumed (its
   * reference released); static pieces are copied as plain bytes.
   *
   * `pieceKinds` marks scalar pieces: their value rides the piece slot and is
   * formatted straight into the result buffer (no intermediate heap string,
   * nothing to consume). Absent `pieceKinds` means every piece is a string —
   * the shape every lowering that tracks no piece kinds produces.
   */
  | {
      k: "concatN";
      dst: number;
      pieces: number[];
      pieceKinds?: InterpPieceKind[];
    }
  | {
      k: "allocStruct";
      dst: number;
      typeId: number;
      size: number;
      fields: IrFieldInit[];
      /**
       * The allocating expression's source offset (its span's start in the
       * composite source), when the lowering carries one — the alloc-log
       * build stamps it into the side table so the leak report can name the
       * line. Absent on allocations the lowerer built without an expression
       * (the pass rewrites keep whatever the lowering wrote).
       */
      site?: number;
    }
  | {
      k: "allocEnum";
      dst: number;
      typeId: number;
      size: number;
      variantTag: number;
      payloads: IrEnumPayload[];
      /** The constructor call's source offset; see allocStruct's `site`. */
      site?: number;
    }
  /**
   * Assemble an INLINE enum value (see EnumDef.inline in types.ts) from one
   * temp per payload slot: the variant constructor's lowering for a
   * qualifying enum — the allocation it skips is the whole point. Member 0
   * of the destination group is the variant TAG word (the plain variant
   * index, not the boxed layout's packed type id — an inline value never
   * lives on the heap, so it carries no type id); each `payloads` entry then
   * copies its slot's words into the member span `inlineEnumSlotSpan` names
   * (a scalar payload is one word; a value-struct or nested-inline-enum
   * payload copies member-wise from its own group temp). The emitter lowers
   * this to plain local.get/local.set pairs — no heap object, no RC
   * traffic, nothing for the disposal walk to see. Every `src` is consumed
   * (a scalar moves; a group temp's members are read and the temp dies as
   * the scalar temps inside it do).
   */
  | { k: "enumInit"; dst: number; tag: number; payloads: { src: number; wasm: WasmVal }[] }
  /**
   * Allocate a closure object: header + type tag (the ClosureDef typeId) +
   * table slot of the hoisted body at +12, then the captures. Every capture
   * value is consumed. Value captures were copied/dup'd into their temp by the
   * lowerer; struct/enum captures arrive via a storeLocal that moved the
   * original's ownership into the temp.
   */
  | {
      k: "allocClosure";
      dst: number;
      typeId: number;
      size: number;
      /** Wasm funcref-table slot of the hoisted body (see IrModule.table). */
      fnSlot: number;
      captures: IrClosureCapture[];
      /** The closure expression's source offset; see allocStruct's `site`. */
      site?: number;
    }
  /**
   * Allocate a trait object (`expr as dyn Trait` or an implicit upcast): the
   * closure object shape with the vtable base in the fn-slot position and the
   * concrete value as the single capture.
   *
   *   +0/+4 strong/weak RC, +8 type tag (the payload layout's id, shared with
   *   closures of the same capture type), +12 vtable base, +16 payload.
   *
   * The vtable base names the first of `vtableCount` consecutive funcref-table
   * slots — one per trait method in declaration order, each a thunk that
   * forwards the payload to the concrete impl method. The payload value is
   * consumed and stored as a strong reference, so a dying box releases it
   * through the ordinary closure-capture drop law.
   */
  | {
      k: "allocDyn";
      dst: number;
      typeId: number;
      size: number;
      /** First funcref-table slot of the (concrete type, trait) vtable. */
      vtableSlot: number;
      /** Number of consecutive slots the vtable occupies. */
      vtableCount: number;
      /** Byte offset of the payload slot. */
      payloadOffset: number;
      payload: number;
      payloadWasm: WasmVal;
      /** The upcast expression's source offset; see allocStruct's `site`. */
      site?: number;
    }
  /** Copy a non-heap local (plain value copy). */
  | {
      k: "loadLocal";
      dst: number;
      src: number;
      wasm: WasmVal;
      /**
       * A BORROWED read: the word is copied out without RC effect — no dup
       * of the source slot, no transfer, the source keeps its reference and
       * the destination is an untracked scalar. Three sites produce this
       * shape: a slice creation's owner word (`xs[a..b]` over an
       * `Array`/`Bytes` binding — the view borrows the binding's reference,
       * which rc-insert still drops exactly once at the binding's scope
       * end), a `mut self` call's receiver read (the borrowed view the
       * callee mutates through; the caller's binding keeps ownership), and
       * a fn-value call's callee read (the env-carrying closure object the
       * call dispatches through, flagged `borrowRecv` on the callIndirect —
       * the borrowed-env calling convention, see that field).
       * Everywhere else a heap slot's reads stay `dup` discipline.
       */
      borrow?: true;
    }
  /**
   * Assemble a value struct (an inline group of scalar locals) from one
   * scalar temp per member: the struct literal's lowering — the allocation
   * it skips is the whole point. `fields` is one entry per group member in
   * `valueStructMembers` order (field-declaration order, depth-first);
   * every entry's `src` is a non-heap scalar local consumed by the copy.
   * The emitter lowers this to one `local.set` per member — no heap object,
   * no RC traffic, nothing for the disposal walk to see.
   */
  | { k: "groupInit"; dst: number; fields: { src: number; wasm: WasmVal }[] }
  /**
   * Read one member of a value-struct local into a scalar temp: `p.x` where
   * `p` is a binding of value-struct type. `member` is the flat member index
   * in `valueStructMembers` order; `wasm` is the MEMBER's width. When `dst`
   * is itself a group (reading a whole nested value-struct field, `p.a`),
   * `dstMember` names the destination's own member slot — the two indexes
   * differ whenever the source field does not start at member 0. The group
   * is only read — no ownership moves, no RC traffic.
   */
  | { k: "groupGet"; dst: number; src: number; member: number; wasm: WasmVal; dstMember?: number }
  /**
   * Write one member of a value-struct local from a scalar temp: `p.x = v`
   * (and one member of a compound `p.x op= v` write-back). `member` is the
   * flat member index in `valueStructMembers` order; `wasm` is the MEMBER's
   * width; `src` (a non-heap scalar) is consumed by the copy. Mutating one
   * member never touches the others and never touches memory.
   */
  | { k: "groupSet"; dst: number; member: number; src: number; wasm: WasmVal }
  /**
   * Register a closure object with the module-side boundary registration
   * table: the keep-alive the closures-out crossing performs before an
   * extern call hands the host the callable (`__rho_closure_register(env)`,
   * one strong reference into the table per crossing). The read is BORROWED
   * — the caller keeps its own reference, the table's reference is the
   * helper's own doing, and `rho_js_release` drops it when the host is done
   * — so the RC passes see nothing: no dup, no drop, no ownership move.
   */
  | { k: "closureKeepAlive"; src: number }
  /** Bump-copy a heap local into a new owned slot (inserted by rc-insert). */
  | { k: "dup"; dst: number; src: number }
  /**
   * Transfer a value into a user local (assignment); src consumed. A
   * GUARDED group slot's assignment carries the insert pass's decision:
   * `guardedCopy: true` marks the last-use COPY (the whole-group bump rides
   * immediately after and the source keeps ownership); absent/false marks
   * the MOVE (the source slot is consumed here). The mark rides the
   * instruction through the later passes' clones and reorderings — the
   * verifier reads it instead of guessing from adjacency.
   */
  | { k: "storeLocal"; dst: number; src: number; wasm: WasmVal; guardedCopy?: boolean }
  /**
   * Declare a user local; consumes `init` when present. A GUARDED group
   * row's declare carries the insert pass's decision (`guardedCopy: true`
   = the last-use COPY with the whole-group bump riding after; absent =
   * the MOVE) — the same law `storeLocal`'s mark spells.
   */
  | { k: "declareLocal"; local: number; init?: number; guardedCopy?: boolean }
  /**
   * Arithmetic or bitwise operation. `mask` marks a narrow result (byte,
   * u16, i8, i16 — see `NarrowLaw`): the byte masking law requires every
   * arithmetic result on narrow operands to be
   * reduced to its low 8 bits at the point the result is produced, so the
   * emitter follows the operation with `i32.const 255; i32.and`.
   *
   * `span` carries the expression's source span when the lowering had one.
   * Only the integer division/remainder sites (`/`, `%` and their
   * compound spellings on i32/i64/byte operands that the constant-divisor
   * strength reduction did NOT reduce away) set it: the emitter writes the
   * span's start into the trap record's offset when the plain div/rem
   * instruction would fault (divisor zero, or MIN / -1 overflow), so a host
   * can report the failing division as file:line:col. In a build with the
   * debug checks on, the source-level `+`, `-` and `*` sites on i32/i64
   * carry it too — the marker the overflow checks (trap kind 9) key on, and
   * the reason the constant-folding pass leaves those sites alone. Every
   * other binop emits without it.
   */
  | {
      k: "binop";
      dst: number;
      op: IrBinOp;
      wasm: IrWasmType;
      lhs: number;
      rhs: number;
      mask?: NarrowLaw;
      span?: Span;
    }
  | { k: "unop"; dst: number; op: IrUnOp; wasm: IrWasmType; src: number; mask?: NarrowLaw }
  /**
   * Broadcast one scalar into every lane of a fresh v128 — the only
   * scalar-to-vector constructor of the SIMD surface (there are no vector
   * literals). One wasm SIMD instruction (0xFD 15..20 per family), no RC
   * interaction: every operand is a non-heap scalar or a v128 value. The
   * i16x8/i8x16 splats take the scalar's low 16 / 8 bits per lane.
   */
  | { k: "simdSplat"; dst: number; src: number; lanes: SimdLanes }
  /**
   * Read one lane of a v128 local as a scalar (f32/f64/i32/i64 per family).
   * The lane index is a compile-time constant within the family's lane count
   * (checked at the surface): the wasm instruction carries it as an
   * immediate (0xFD 21..34 + lane byte). On i8x16/i16x8 the `ext` field
   * picks the signed read (two's-complement) or the unsigned read
   * (zero-extended); on the other families it is absent.
   */
  | { k: "simdExtractLane"; dst: number; src: number; lane: number; lanes: SimdLanes; ext?: "s" | "u" }
  /**
   * Copy a v128 local and write one lane with a scalar value: dst = src with
   * `lane` holding `value` (0xFD 23/26/28/30/32/34 + lane byte per family).
   * Both src and value are consumed by the instruction; dst receives the
   * result v128.
   */
  | { k: "simdReplaceLane"; dst: number; src: number; value: number; lane: number; lanes: SimdLanes }
  /**
   * `v128.bitselect` (0xFD 82): the one ternary of the SIMD surface —
   * `(a & mask) | (b & ~mask)` per bit, the lane-blind blend the compares'
   * lane masks drive. a, b and mask are v128 locals; dst receives the
   * blended vector. No RC interaction (all operands are pure values).
   */
  | { k: "simdBitSelect"; dst: number; a: number; b: number; mask: number }
  /**
   * `i8x16.shuffle` (0xFD 13): dst = the sixteen source bytes picked by the
   * sixteen compile-time lane indices (each 0..31: 0..15 read the first
   * operand's bytes, 16..31 the second's), checked at the surface. The
   * indices ride the instruction as sixteen immediate bytes; nothing runs
   * at runtime but the one instruction.
   */
  | { k: "simdShuffle"; dst: number; a: number; b: number; lanes: number[] }
  /**
   * Change an integer local's width: `to: "i64"` zero-extends an i32 (the
   * shift count an i64 shift consumes), `to: "i32"` wraps an i64
   * (feeding an i64 count to an i32 shift; the shift only looks at the low
   * bits, which the wrap preserves).
   */
  | { k: "convertInt"; dst: number; src: number; to: "i32" | "i64" }
/**
 * Numeric/char conversion of an `expr as T` cast. `from` and `to` are the
 * source/target rho types; both are non-heap scalars (the checker rejects
 * every cast touching a heap type), so no RC interaction is possible.
 */
| { k: "convert"; dst: number; src: number; from: RhoType; to: RhoType }
  /**
   * Bit reinterpretation of the f32/f64 bit-cast methods (`x.toBits()`,
   * `f64_from_bits(b)`): flip the wasm type without touching a bit. `wasm` is
   * the SOURCE operand's type; the result is its reinterpretation twin
   * (f64 -> i64, i64 -> f64, f32 -> i32, i32 -> f32). Both sides are non-heap
   * scalars, so no RC interaction is possible.
   */
  | { k: "reinterpret"; dst: number; src: number; wasm: IrWasmType }
  /** Read the variant tag of a borrowed enum local. */
  | { k: "enumTag"; dst: number; local: number }
  /**
   * Load a struct field from a borrowed local. With `borrowed` set, the read
   * yields a NON-OWNING copy of the field (a mut call's receiver step):
   * rc-insert keeps `heap: false` in the output but skips the `dupReg` and
   * never homes the destination — the reference the copy holds belongs to
   * the caller's field slot, not to this frame. With `envBits` set, the read
   * copies a GROUP's words out of a span whose owning count lives OUTSIDE
   * this frame's slots (a closure env's capture span, a mut-capture cell):
   * the destination is an untracked bit copy, and rc-insert marks it so the
   * guarded group read out of it takes its own count (the embedded copy
   * bump) instead of consuming the owner's reference.
   */
  | { k: "loadField"; dst: number; local: number; offset: number; wasm: WasmVal; heap: boolean; borrowed?: boolean; envBits?: boolean }
  /** Load an enum payload slot from a borrowed local. */
  | { k: "loadPayload"; dst: number; local: number; slot: number; offset: number; wasm: WasmVal; heap: boolean; borrowed?: boolean }
  /** Store into a struct field of a borrowed local; src consumed. */
  | { k: "storeField"; local: number; offset: number; wasm: WasmVal; src: number }
  /**
   * Load one PACKED member through a dynamic address local (a packed-struct
   * view's field read, or the struct-array lever's direct element field
   * read): the address is `addr + offset` — `addr` a runtime word (the
   * view's region pointer plus the view's offset, or the element's data
   * pointer plus the strided index, computed once per access), `offset` the
   * field's compile-time byte offset. The emitter picks the aligned direct
   * load or the byte-assembly by the static offset's alignment (the same
   * law the packed group families speak). Packed members are scalars — no
   * RC interaction — EXCEPT the direct element read's handle word: `heap:
   * true` marks the loaded word as an RC handle the destination owns a
   * reference to, the loadField law's twin (rc-insert rewrites the flag to
   * a dupReg; the verifier refuses a survivor).
   */
  | { k: "loadPacked"; dst: number; addr: number; offset: number; bytes: 1 | 2 | 4 | 8; wasm: WasmVal; signed?: boolean; heap?: boolean }
  /**
   * Store one PACKED member through a dynamic address local (a view's field
   * write): `addr + offset` per loadPacked, the value a scalar local the
   * store re-reads per assembled byte. No RC interaction.
   */
  | { k: "storePacked"; addr: number; offset: number; bytes: 1 | 2 | 4 | 8; wasm: WasmVal; src: number }
  /** In-place reference bump of a register-local (inserted by rc-insert). */
  | { k: "dupReg"; reg: number }
  /** Drop the object held by a local slot (inserted by rc-insert). */
  | { k: "drop"; local: number }
  /**
   * Tag-GUARDED reference bump of a group slot's handle word (inserted by
   * rc-insert for a GUARDED inline enum's slots — `inlineEnumGuardSlots`):
   * the slot is a group of wasm locals (tag word plus payload words) whose
   * payload word carries a heap pointer only for the element tag's masked
   * variants and raw scalar bits for the others. The emitter expands to
   * `rho_dup` under `(mask >> tag) & 1` — a count-only bump on a SHARED
   * word, exactly the plain `dupReg`'s law guarded per variant.
   *
   * The WHOLE-GROUP form (`src` absent) bumps the one guarded word of the
   * group slot `reg` (the qualification admits exactly one guarded slot per
   * enum); the MEMBER form (`src` and `member` present) bumps the guarded
   * word of the group READ FROM `src`'s memory at member `member`'s offset —
   * the groupGet twin: `src` stays owned, the freshly loaded word gains the
   * count. Both forms keep the group's tag word untouched.
   */
  | { k: "dupGuarded"; reg: number; src?: number; member?: number }
  /**
   * Tag-GUARDED release of a group slot's handle word (inserted by rc-insert
   * — the frame-end, overwrite and dead-temp drops of a GUARDED inline
   * enum's slot): the emitter expands to `rho_drop` under
   * `(mask >> tag) & 1`, reading the tag from the slot's own first word, and
   * then zeroes the word (the dropped slot must not keep a stale pointer the
   * next variant's scalar write would look like). The plain `drop`'s law
   * guarded per variant.
   *
   * The ROW form names a VALUE STRUCT local whose layout reaches a guarded
   * enum (the whole-slot release: every embedded handle word under its own
   * embedding's tag). The MEMBER form (`member` present) names the row
   * member index of one field's span start: the release walks only the
   * embedded sites within that field's span — the member-overwrite law's
   * pre-release, which must not touch the other members' words.
   */
  | { k: "dropGuarded"; local: number; member?: number }
  /** Drop a heap field of a borrowed local before an overwriting storeField. */
  | { k: "dropField"; local: number; offset: number; weak?: boolean }
  /**
   * Tag-GUARDED release of a STRUCT field's embedded guarded inline enum's
   * handle words (rc-insert spells it before an overwriting storeField whose
   * target field's type carries a guarded layout): the emitter expands to
   * `rho_drop` under `(mask >> tag) & 1` — the tag read from the field's own
   * first word at `offset`, the handle words at `offset` plus each guard's
   * member offset — and zeroes the released word. The `dropField` law
   * guarded per variant, for the fields the plain drop cannot name (the
   * embedded group's words are non-heap slots the heap field law never
   * walks).
   */
  | { k: "dropFieldGuarded"; local: number; offset: number }
  /**
   * Direct call. Every argument transfers to the callee — except when
   * `borrowRecv` is set, which marks a borrowed-receiver call: args[0] is
   * only read, the callee neither takes nor drops the reference, and the
   * caller keeps the receiver local's ownership unchanged. Set by three
   * producers: rc-insert's scan-proven rewrite to the `_b` collection
   * variants, the lowering of a mut call (`c.bump()` — the user method's
   * `mut self` receiver, unconditional by the method's declaration), and
   * the read-only receiver rewrite (`readOnlyCallOpt`).
   * `borrowArgs` extends the same law
   * to every heap-typed argument at once (rc-insert's two-operand rewrite
   * for `rho_str_eq` -> `rho_str_eq_borrow`, the extern boundary's
   * host-borrows ABI, and the read-only heap-parameter rewrite's sites —
   * `readOnlyParamsOpt`, whose callee borrows every heap parameter): the
   * callee only reads those
   * arguments, so the caller's operand locals keep their own references and
   * no slot is zeroed after the call. Scalar arguments need no marking (their
   * slots are untracked). The two flags never combine — the parameter
   * rewrite clears a site's `borrowRecv` when it sets `borrowArgs`, which
   * subsumes the receiver skip.
   */
  | { k: "call"; dst?: number; func: string; args: number[]; argConv?: (IrArgConv | undefined)[]; resultConv?: IrArgConv | undefined; borrowRecv?: boolean; borrowArgs?: boolean;
  /**
   * The closures-out expansion of an EXTERN call: one entry per argument
   * position whose declared parameter is an `fn` value (the wire's first
   * word), carrying the boundary thunk's funcref-table slot for that
   * parameter's signature. The emitter pushes `i32.const slot; local.get
   * env` for such a position — the two i32 words the import row spells —
   * instead of the one operand every other position pushes; the slot
   * constant rides the table compaction's remap at emit time (the same map
   * `allocClosure`'s stored slots read). Undefined for every other build
   * (no fn-typed extern parameter in the signature): the field is absent
   * and the bytes are exactly the plain shape's.
   */
      fnSlots?: (number | undefined)[];
  /**
   * The step-site marker of the instrumented build's debug hook
   * (`EmitOptions.debug === "full"`): the lowering inserts one zero-argument
   * call to the synthetic `rho_debug.step` extern at every statement
   * boundary and stamps it with the statement's id. The emitter spills the
   * site's visible locals into the frame shadow block and writes the frame
   * and statement ids into the block header before the call — the host
   * import reads the block to render the stopped frame. Every other field
   * rides the ordinary call machinery (reachability keeps the extern,
   * every IR pass treats the call like any other void extern call), so
   * non-instrumented builds carry no marker and no extern at all.
   */
      debugStep?: number;
      /**
       * The step site's slot-to-row pairs (`[slot, row, ...]`), stamped by
       * the structured-SSA conversion at the site and copied through
       * materialization: the row each source binding's value lives in at
       * this point of the FINAL body. The emitter spills those rows into
       * the frame shadow block — the metadata's lowering-era slots name
       * rows the row spread leaves stale at the first loop or join (a
       * carried binding rides fresh block-argument rows from then on).
       * Absent on every body the conversion never spelled (bails, where
       * the metadata's own rows are live) and on every non-step call.
       */
      debugStepRows?: number[];
  /**
   * The coverage-site marker (`EmitOptions.coverage`): the lowering inserts
   * one zero-argument call stamped with the statement's slot — its ordinal
   * in `IrModule.coverage.stmts` — at every statement boundary of a coverage
   * build, and the emitter expands the stamp into one balanced i32
   * load-add-store against the slot's word in the module-global counter
   * region. The stamp rides the SAME synthetic `rho_debug.step` call shape
   * the step hook uses (every IR pass between here and the emitter treats
   * it like any other void extern call), but a coverage-only build declares
   * no extern for it: the emitter answers the stamp before any callee
   * lookup, so no import exists, no host hook runs, and the per-statement
   * cost is the three instruction increment — the standard counter cost,
   * with no call out of the module. Loop unrolling may copy a stamped site
   * (both copies are the same source statement, so both bump the same
   * counter — the execution count stays exact); inlining may carry a stamped
   * site into a caller for the same reason (the slot, unlike the step
   * frame, is absolute and misattribution-proof).
   */
      covSlot?: number;
  /**
   * The source map's statement-boundary marker (`build.sourcemap`): the
   * lowering inserts one zero-argument call stamped with the statement's
   * span start (its composite source offset) at every statement boundary of
   * a source-map build — the same synthetic `rho_debug.step` call shape the
   * step hook and the coverage stamp ride, so every IR pass between here
   * and the emitter treats it like any other void extern call. The emitter
   * answers the stamp BEFORE any callee lookup by recording one mapping —
   * the statement's line at the current body offset — and emitting nothing:
   * no import exists (a source-map build declares no `rho_debug.step`
   * extern), no bytes change anywhere, and the module's code is exactly the
   * plain build's. The map's sites ride the emitted bytes' own order, so a
   * copied stamp (unrolling, inlining) simply maps its copy's offset to the
   * same statement's line.
   */
      smStmt?: number;
  /**
   * A borrowed-RESULT element get: the indexed-place read the field-assignment
   * law writes through (`items[0].n = v` over a `let mut` Array binding). The
   * slot's reference belongs to the collection — the call is `rho_array_get`
   * with `borrowRecv` on the (borrowed-read) array place and `borrowResult`
   * here — so rc-insert leaves the destination untracked (no dup, no frame-end
   * drop) and the verifier records a heap destination "borrowed"; the emitter's
   * element-inline expansion skips the heap element's dup it would emit for an
   * owned read. The site's bounds check is the ordinary get site's.
   */
  borrowResult?: boolean;
      /**
       * The argument indices whose region the call's returned SLICE VIEW
       * borrows (the slice-return law's caller half). The view
       * escapes the call with the callee's frame, so the argument's object
       * must outlive the callee: the RC pass's last-use move must refuse
       * these argument positions (letting the move through would hand the
       * binding to the callee, whose frame-end drop frees the region the
       * returned view borrows — the caller's dup stays). Read by rc-insert's
       * move guard only — no codegen meaning of its own.
       */
      resultBorrowsArg?: number[];
      /**
       * The writeback destination of a value-struct `mut self` call: a group
       * local of the receiver's own type collecting the EXTRA results the
       * callee's flattened signature appends after the declared ones — the
       * method's final `self` members, one wasm value per scalar, pushed by
       * every return path (IrFunc.extraResult names the parameter the words
       * come from). The caller then writes the group back through the
       * receiver place member-wise (groupSet / storeField), the field-wise
       * in-and-out the pointer-less receiver rides. Group locals are
       * untracked scalars, so the RC pass and the balance verifier see
       * nothing new; the planner never defers or folds a call that carries
       * `dst2` (the extra results must land in their slots at the site).
       */
      dst2?: number;
      /**
       * Source span of the call expression, when the lowering carried one.
       * Set on the element-access calls (`rho_array_get`/`rho_array_set`/
       * `rho_bytes_get` and the unchecked twins): the emitter writes the span's
       * start offset into the trap record's path when a bounds check fails, so
       * a host can report the failing access as file:line:col. Absent on calls
       * the lowerer built without an expression (snapshot loops' internals,
       * RC-inserted rewrites carry it through untouched).
       */
      span?: Span;
      /**
       * Loop-invariant access operands (set by `hoistInvariantAccess`): IR
       * locals holding the receiver's length (+12) and data pointer (+20),
       * loaded once before the enclosing loop by two plain `loadField`
       * instructions the pass splices in. The pass only annotates loops whose
       * body provably executes no header-mutating instruction, so the hoisted
       * words equal what a per-access load would read on every iteration —
       * traps (which read the length for the record) report the same value.
       * Only the emitter consumes these; a site without an inlinable shape
       * ignores them and keeps loading through the receiver.
       */
      hoistedLen?: number;
      hoistedPtr?: number;
      /**
       * Strength-reduced address register (set by `reduceInductionAddresses`):
       * an i32 local holding the site's element address, `dataPtr + index *
       * slotStride` maintained by the pass as a loop-carried value stepped at
       * the governing induction's step write. The pass only annotates loops
       * whose body provably executes no header-mutating instruction (the
       * sites carry `hoistedPtr` from the same scan) and whose index resolves
       * to `m * i + R` over the loop's induction `i` with R loop-invariant,
       * so the register equals what the per-access arithmetic computes on
       * every iteration. The emitter reads it instead of the index/pointer
       * arithmetic; a CHECKED site still reads the index operand for its
       * bounds check and trap record. Only the emitter consumes this; a site
       * without an inlinable shape ignores it.
       */
      addrLocal?: number;
      /**
       * Static byte offset from the site's `addrLocal` register to this
       * site's own element address (set by `reduceInductionAddresses` when a
       * second site's address form equals the register's form plus a
       * compile-time constant: same receiver, same scaled terms, same step,
       * constant part differing by `addrOffset`). The emitter folds the
       * delta into the load/store's memarg offset — one register walks where
       * two did, and the effective address (register + offset, wrapping
       * modulo 2^32 like every i32 address computation) is unchanged.
       */
      addrOffset?: number;
      /**
       * The site's index operand is a compile-time constant and its whole
       * address (data pointer plus index times the slot stride) is folded
       * into `addrOffset` (strength.ts's static fold): the emitter builds the
       * address from the pointer word alone and the memarg offset carries the
       * element — the index local is not part of the address. A CHECKED site
       * still reads the index operand for its bounds check and trap record.
       * The effective address is unchanged: the fold refuses offsets outside
       * the pass's small non-negative window, so the memarg addition matches
       * the arithmetic it replaces.
       */
      addrNoIdx?: true;
      /**
       * The site's bounds check was proven unnecessary and the call was
       * renamed to its `*_unchecked` twin by the elision pass (bounds.ts).
       * Unlike a user-written `setUnchecked` — the same runtime name with an
       * UNPROVEN index — the elided site's index is proven in bounds, so its
       * store writes element data and can never land on an object header.
       * The loop hoist reads this flag to distinguish the two: elided sets
       * are header-neutral, user `setUnchecked` calls reject the loop.
       */
      elided?: boolean }
  /**
   * Call a function value: `callee` is a local holding a closure object; the
   * table slot is read from env+12 into `slot` by the lowerer and pushed as
   * call_indirect's dynamic table-index operand (the wasm call_indirect
   * instruction pops the element index from the stack, above the arguments).
   * Stack shape: [env, args..., slot]. The callee local and every argument are
   * consumed (the callee reference must be dup'd by the caller if the value is
   * used again). The static signature (env first) selects the type index.
   *
   * `retWasm` is the single-result view (`"none"` for unit): set for every
   * call, it keeps the scalar shape every single-result site produces. A
   * VALUE-STRUCT result adds `retWasmList` — the flattened member widths
   * (`flattenWasmResults` order), the type index's actual result list, which
   * the emitter collects into the destination group's consecutive locals.
   * `retWasm` stays "i32" (the placeholder) on those sites, so every existing
   * single-result consumer reads the field unchanged.
   */
  | {
      k: "callIndirect";
      dst?: number;
      /** Local holding the closure object to invoke (passed as its env). */
      callee: number;
      /** Local holding the funcref-table slot read from env+12. */
      slot: number;
      /**
       * The BORROWED-ENV calling convention (a fn-value call, set by the
       * lowering; trait-object dispatch keeps the consumed-box law): the
       * callee object is passed as a read, not a consumed reference — the
       * caller's dup and the hoisted body's frame-end release of `$env`
       * both disappear, and the object's lifetime is governed purely by
       * its references, like every other heap value. rc-insert skips the
       * consumption, the balance verifier requires a live reference, and
       * the callee's `$env` parameter starts `borrowedRecv` so its frame
       * end drops nothing. Trait-object dispatch (a `binop`-biased slot
       * into a `dyn$` thunk whose box parameter is owned) never sets this.
       */
      borrowRecv?: boolean;
      args: number[];
      /** Wasm param types after the env parameter. */
      paramWasm: WasmVal[];
      retWasm: WasmVal | "none";
      /** Flattened result widths of a value-struct result (see flattenWasmResults). */
      retWasmList?: WasmVal[];
      /**
       * The user-written call expression's site, stamped by the expression
       * lowering (a fn-value call, a trait-object dispatch) for the debug
       * build's shadow entry. Compiler-introduced dispatch — a `show` call,
       * a fill closure — carries none, and its trace frame renders without a
       * location.
       */
      span?: { start: number };
    }
  | { k: "if"; cond: number; then: IrInstr[]; else: IrInstr[] }
  | { k: "while"; condInstrs: IrInstr[]; cond: number; body: IrInstr[] }
  /**
   * The enum-match dispatch the lowering emits when every arm is a
   * payload-free variant pattern (no guard) over contiguous tags, closed by
   * a wildcard arm or by nothing (a non-exhaustive match whose fallthrough
   * is `unreachable`). `cond` is the scrutinee's clean tag (the `enumTag`
   * result); `cases` lists one body per tag ascending from `base`; the
   * `fallback` runs for every tag outside the case set. The emitter lowers
   * the node to `br_table` over one nested `block` per target — one
   * dispatch decision in place of the per-arm test/flag `if` chain.
   * Only `lowerMatchDispatch` creates these.
   */
  | { k: "switch"; cond: number; base: number; cases: { body: IrInstr[] }[]; fallback: IrInstr[] }
  | { k: "return"; src?: number }
  | { k: "brk" }
  | { k: "continue" }
  | { k: "unreachable" }
  /**
   * A void Wasm block around `body`, which `leaveBlock` instructions inside it
   * branch out of. The inliner wraps every inlined callee whose body contains
   * an early `return` in one: the callee's `return src` becomes
   * `storeLocal <carrier> <- src` followed by `leaveBlock`, so control lands
   * after the block — the call site — instead of returning from the CALLER.
   * The carrier local is declared (and, on shapes whose fall-through is dead,
   * zero-initialized) by the inliner BEFORE the block, so rc-insert homes it
   * in the caller's own frame and never releases it at block exit. Only the
   * inliner creates these; the emitter lowers them to `block` / `br`.
   */
  | { k: "blockScope"; body: IrInstr[] }
  /** Branch to the end of the nearest enclosing `blockScope` (Wasm `br`). */
  | { k: "leaveBlock" };

export interface IrFunc {
  name: string;
  params: IrLocal[];
  /** All locals (params first, then user locals, then temporaries). */
  locals: IrLocal[];
  retType: RhoType;
  /**
   * The single-value view of the result: `"none"` for unit (and the empty
   * group), the `"i32"` placeholder for a non-empty value-struct result (the
   * placeholder every value-flow path treats as a real value — the SIGNATURE
   * never reads it: the emitter flattens `retType` through
   * `flattenWasmResults`, one wasm result per group member), the real width
   * for every scalar and heap result. Only the has-result/no-result split may
   * branch on this field; the width of a group result comes from the member
   * list.
   */
  wasmRet: WasmVal | "none";
  body: IrInstr[];
  /**
   * The extra-result channel of a value-struct `mut self` method: the index
   * of the `self` parameter whose FINAL member values the body must push
   * after the declared result at every `return` — the flattened extra
   * results the signature appends (module.ts reads the parameter's member
   * widths into the function type) and the writeback source every call
   * site's `dst2` collects. Group members are untracked scalars, so the RC
   * pass, the balance verifier and the tail's operand-stack accounting see
   * an ordinary function; only the signature builder, the return emission
   * and the call-result collection read the channel. The tail-call fold and
   * the inliner refuse every function and site that carries it.
   */
  extraResult?: number;
  /**
   * True for a root-module function that is one of the compiled module's
   * exports (the default mode's `pub fn`s, or the `#[export]`-annotated ones
   * in explicit mode): the emitter exports the function and roots the
   * dead-code walk at it, next to `main`. Closure bodies, thunks, methods
   * and monomorphized instances never carry it.
   */
  exported?: boolean;
  /**
   * The JS-facing export name a `#[export("jsName")]` rename spells, when it
   * differs from the function's rho name: the export section and the
   * `rho_abi` section record THIS name (declarations and glue read it back
   * verbatim) while call sites and the IR keep the rho name. Absent exports
   * under the rho name.
   */
  exportName?: string;
  /**
   * True on a handle-exported struct's method export (the handle face):
   * parameter 0 crosses as the boundary's HANDLE kind — the live pointer the
   * host class holds across calls, forwarded by the glue's own instance
   * check, never built from a plain object or copied. The export surface
   * spells the section row's first edge from this mark, and the handle
   * policy's presence reads it.
   */
  handleSelf?: boolean;
  /**
   * The canonical-flat thunk's back-reference (canonical.ts): the name of
   * the heap-signature body whose surface this thunk carries. The export
   * section points its wasm entry at the thunk (the flat wire form), while
   * the `rho_abi` section reads the boundary SHAPES off the body — the
   * section keeps describing the heap-form records, the `canonical-flat`
   * policy row saying the wire is their flat expansion.
   * Absent on every function but a synthesized thunk.
   */
  exportOf?: string;
  /**
   * The link door this function serves (the library build's `$name` surface,
   * the link slices' cross-module doors): the door's KEY — the function's own
   * name for a concrete `pub fn`, or the instantiation's canonical key
   * (`map__i32`, the checker's mangled spelling) for a `[lib.instantiate]`
   * instantiation compiled in without a call site. A door-keyed function is
   * a reachability ROOT exactly like an exported one (the door must survive
   * tree-shaking with no wasm-side caller), but it never joins the host's
   * export surface: its wasm export is the `$`-prefixed door name, recorded
   * in the section's link record beside its signature content hash (see
   * emit/linkplan.ts), never in the declarations or the glue. Absent on
   * every function but a door.
   */
  doorKey?: string;
  /**
   * The data segment ids this function's emitted code references (the
   * emitter records each pool address it bakes — the string-literal pool,
   * the constant pool's runs, the static-closures pool — against the
   * section's assembly order). The link record's per-function segment list
   * is what the consumer's link prunes from; filled by the body emitter,
   * read by the link plan. Present only on a library build's kept
   * functions.
   */
  segRefs?: number[];
  /**
   * True for a variadic function: the last parameter is the rest parameter
   * the call sites gather into. The `rho_abi` section reads it off the kept
   * functions to mark the variadic exports (ABI v10's export-name list), so
   * the generated declarations spell the JS rest parameter and the glue
   * packs the rest arguments into one array. An export never refines — the
   * host packs a real array the callee owns — so the boundary always sees
   * the owning form.
   */
  variadicRest?: boolean;
  /**
   * The function's attached `///` doc run (the declaration's, one
   * `\n`-joined string; absent when it carries none). The `rho_abi` section
   * records it for the exports (the docs record, keyed by the export's
   * surface name), so the generated `.d.ts` renders the author's words as
   * JSDoc — the doc-comment pipeline's one carriage, and the only one that
   * reaches a compiled module's consumers.
   */
  doc?: string;
  /**
   * True for a `#[export(worker)]` export: the `rho_abi` section marks the
   * export in the worker-exports record (abi 1.6's name list), and the
   * generated glue answers the export's call with a `Promise` — the call
   * running on a worker instance of the same module, the result crossing by
   * value. Refused at the checker when the module declares a required
   * extern (E0314), so the glue never meets one.
   */
  workerExport?: boolean;
  /**
   * An exported `pub fn`'s trailing parameter defaults, parallel to `params`
   * (each row `undefined` for an ordinary required parameter): the folded
   * constant VALUE the `rho_abi` section spells per defaulted parameter, so
   * the generated glue fills an omitted JS argument with the same constant
   * the rho source's call sites evaluate. Rho-side call sites never read
   * this — their fills are the checker's cloned expressions, lowered into
   * the call's own argument list. Carried only when at least one parameter
   * carries a default.
   */
  paramDefaults?: (ParamDefault | undefined)[];
  /**
   * The wasm tiers the function's own `#[requires(...)]` contract states,
   * canonical-order deduplicated (capabilities.ts carries the vocabulary).
   * The emitter unions them over the KEPT functions into the `rho_abi`
   * section's feature list, so a contract whose body's bytes stay baseline
   * still records its tier — a stated requirement must hold at instantiate
   * exactly as a declared one does. Carried only when the declaration
   * states at least one.
   */
  requires?: string[];
  /**
   * Present for an `extern` declaration: the wasm import the call sites bind.
   * The function has NO body — the emitter places it in the import section
   * when the reachability walk keeps it (an uncalled extern contributes no
   * import) and never emits code for it, so every IR pass over `module.funcs`
   * sees an empty body with scalar-only params (the checker restricted the
   * signature), which none of them can misbehave on. The field name is the
   * extern's (module-qualified) name, so two declarations never share one
   * import pair.
   *
   * An OPTIONAL extern (`extern "ns" optional fn …;`) contributes NO import:
   * its call sites dispatch through the module's exported optional-extern
   * table, whose slot the loader fills when the host's import object names
   * the pair. The stub then carries the table payload the emitter and the
   * generated helper read: the static pool addresses of the namespace and
   * field literals (`__rho_extern_bound` compares arguments against them by
   * content), the unbound-trap message's pool words ("unbound optional
   * extern 'ns.name'"), and — assigned at emit time, after the reachability
   * walk fixed the kept set — the slot's index in that table.
   */
  extern?: {
    module: string;
    name: string;
    /**
     * The wasm import's field name when it differs from the rho name: an
     * extern of a prefixed module spells the plain declared name here (the
     * qualification pass captured it before the mangle), because preview1's
     * namespace binds by the fixed vocabulary the engines carry natively —
     * the import section and the section's import row read this name.
     */
    wasmName?: string;
    /**
     * The exit intrinsic's mark (carried from the signature): the stub is
     * the compiler-owned intrinsic module's process-exit handoff, whose
     * import the unwind build's exit landing re-finds by this mark — never
     * by the module/field pair a source spelling would derive.
     */
    exitHandoff?: boolean;
    optional?: {
      nsPtr: number;
      nsLen: number;
      namePtr: number;
      nameLen: number;
      msgPtr: number;
      msgLen: number;
      /** The slot in the module's exported optional-extern table (table 1). */
      slot: number;
    };
    /**
     * Declared `throws` (`extern "ns" throws fn ...;`): the boundary catches
     * the group's host exceptions into the extern's own Result — the
     * function's retType IS the wrapped `Result[T, JsError]` the checker
     * built, and this mark is what the section's import row records so a
     * generated glue knows to catch and build the Err arm
     * (`JsError { name, message }`). Absent for the default law: the host
     * exception propagates uncaptured.
     */
    throws?: boolean;
    /**
     * Declared `async` (the import stub of an async extern): the wasm import
     * carries the declared parameters plus the trailing i32 ticket and
     * answers nothing; the section's import row records the mark with this
     * ordinal (the `rho_async_resolve$<ordinal>` export's name) and the
     * declared Ok type's edge (the delivered value's type the glue types the
     * Promise with). The lowerer synthesizes the resolve export beside the
     * stub.
     */
    asyncResolve?: { ordinal: number; declaredResult: RhoType };
    /**
     * An EXPORTED async fn's completion watcher (`rho_async_watch$<ordinal>`
     * — this function IS that export): the ordinal keys the module's
     * `rho_async_done` import row and the section's async-exports record.
     * Plumbing at the boundary — the frame and ticket cross as raw i32s, so
     * the row spells raw scalars and never joins the declared exports'
     * boundary walk (the same law the `$` resolve exports keep).
     */
  };
  /**
   * The exported async fn's ENTRY (this function IS the wasm export the
   * host's Promise call answers): the wasm result is the frame pointer —
   * a raw i32, never the boundary shape the declared answer would spell —
   * and this field carries the DECLARED answer type, the value the
   * section's async-exports record marks and the Promise's type reads. An
   * unexported async fn's entry carries no mark: its call sites compile to
   * an ordinary call answering the future.
   */
  asyncEntry?: RhoType;
  /**
   * The exported async fn's completion watcher (`rho_async_watch$<ordinal>`
   * — this function IS that export): the ordinal keys the module's
   * `rho_async_done$<ordinal>` import row and the section's async-exports
   * record. Plumbing at the boundary — the frame and ticket cross as raw
   * i32s, so the row spells raw scalars and never joins the declared
   * exports' boundary walk (the same law the `$` resolve exports keep).
   */
  asyncWatch?: number;
  /**
   * Source span of the declaration's name, when this function was lowered
   * from a checked module (closure thunks have none). Lets RC-balance
   * diagnostics point at the offending function instead of the file start.
   */
  declSpan?: Span;
  /**
   * The unwind build's landing-pad facts, carried per function.
   * All three stay undefined in an abort build (the default) — the abort
   * build's bytes — and in an unwind build for every function without
   * cleanup.
   *
   * `unwindFrames` — rc-insert's ownership frames, in creation order
   * (outermost first), each list holding the heap slots homed in that
   * frame in initialization order. The pad's drop walk replays them
   * reversed (innermost frame first, each frame's slots reverse-init
   * order, the exact shape the natural scope-end walks use), and it is
   * exact at every trap point because every consuming instruction zeroes
   * the source slot at emission and every `drop` stores 0 after the
   * release: a slot the body already released reads 0 and `rho_drop(0)`
   * is a no-op, so the pad replays the whole static walk and only the
   * still-owned slots do memory work.
   *
   * `padDefers` — the lowering's guarded defer replays, one `if` per
   * registration in reverse registration order: the guard is the
   * registration's pad-flag local (set 1 at the `defer` statement, set 0
   * before every natural replay), the branch body re-lowers the action
   * over its captured operands and clears the flag first. rc-insert
   * processes the list like a second body (a fresh frame whose every heap
   * slot enters `maybe`), so the actions' reads dup and their moves zero
   * exactly as they do at the natural exits. The guards make the replay
   * trap-exact: at any trap point, precisely the registrations whose
   * natural exit has not run yet execute — a block whose defers already
   * replayed at its end skips in the pad.
   *
   * `pad` — the composed landing-pad instruction list buildUnwindPads
   * writes: padDefers first (the defers run before any frame's drops, the
   * defers' own captured operands still owned), then the drop walk. The
   * emitter wraps the function in a `try_table` whose catch_all_ref lands
   * here; the pad runs and `throw_ref` hands the SAME exception to the
   * next enclosing handler.
   */
  unwindFrames?: number[][];
  padDefers?: IrInstr[];
  pad?: IrInstr[];
  /**
   * The inliner must keep every call to this function a call. Set for the
   * Show printer a `Result` main's Err diagnostic renders through: the call
   * sits in main's epilogue on the path that ends at the kind-7 trap, and a
   * splice there would leave the printer's internal slots owned past a
   * function exit nothing reaches — main's only exits are the Ok `return`
   * and the trap — which the balance verifier cannot prove. A plain call is
   * trivially balanced (the payload moves in, the string result moves out),
   * so the epilogue keeps one.
   */
  noInline?: boolean;
  /**
   * True on a trait impl method (the signature's `traitName` is set): the
   * function is one trait's concrete implementation. The inliner reads it to
   * admit a monomorphized trait leaf with array arguments — the protocol
   * method shape (`d.load(x, i)`) — at its borrowed-receiver sites: the
   * leaf's parameters ride the read-only/borrowed ABI the caller's call site
   * already names, so the call inlines into the caller's loop with zero RC
   * traffic. Inherent methods keep the call-site machinery (the window law,
   * escape promotion). */
  traitMethod?: boolean;
}

export interface StringPoolEntry {
  offset: number;
  len: number;
  /**
   * Pool-relative offset of the literal's build-time side index (the scalar
   * count word, then each scalar's byte offset), present exactly when the
   * literal holds a non-ASCII scalar. The datasection pass patches its
   * absolute address into the object's side-index slot once poolBase is
   * known; an absent field spells an unbuilt slot (an ASCII literal).
   */
  idxOff?: number;
}

/**
 * One spillable local of an instrumented build's frame shadow block: the
 * user variable's name, the IR local whose slot carries its current value
 * (a boxed `let mut` capture carries the CELL pointer — `cellOffset` names
 * the field the value rides), the value's wasm width and the rho type
 * spelling the host decodes with, and the local's 8-byte slot offset inside
 * the frame's shadow block. Group-typed locals (value structs, inline
 * enums) and v128 locals are not spillable and never carry an entry.
 */
export interface DebugStepLocal {
  name: string;
  local: number;
  wasm: WasmVal;
  type: string;
  cellOffset?: number;
  slot: number;
}

/** One statement boundary of an instrumented build: the statement's id (the
 * `debugStep` stamp on its `rho_debug.step` call), its source span, and the
 * locals visible at the boundary — the list the emitter spills. */
interface DebugStepSite {
  stmt: number;
  start: number;
  end: number;
  locals: DebugStepLocal[];
}

/** One instrumented function's frame shadow block: the frame's id (the
 * value the step calls write into the block header), the function's IR
 * name, the block's byte offset from the shadow region's base, the union of
 * the frame's spillable locals (every site's list is a subset), and the
 * statement boundaries in body order. */
export interface DebugFrameInfo {
  id: number;
  name: string;
  base: number;
  locals: DebugStepLocal[];
  steps: DebugStepSite[];
}

/**
 * The instrumented build's debug layout (`EmitOptions.debug === "full"`,
 * the lowering's `debugFull` mode): the frame shadow blocks of every
 * function that carries at least one step site, in id order. `shadowBytes`
 * is the whole region's size; the emitter places the region after the
 * static data (bumping the effective heap start past it) and records the
 * absolute base in the module's `rho_debug` custom section, which spells
 * the same frames with absolute bases for the host. Absent on every
 * non-instrumented build — and on an instrumented build whose program has
 * no statement boundaries at all, which is why such a build stays
 * byte-identical to the plain debug build.
 */
interface DebugModuleInfo {
  shadowBytes: number;
  frames: DebugFrameInfo[];
}

/**
 * The instrumented build's step-site spill rows over one function body: the
 * rows the sites' slot-to-row snapshots name for the frame's spillable
 * locals — the rows the emitter's spill loads at every park. These are the
 * step sites' own use set, the law the optimizer's treatments must respect:
 * a row here may not lose its definition (the DCE may not kill it, a
 * write-once fold may not defer its store), or the park spills a row nobody
 * wrote and the panel renders a stale zero where the program computes with
 * the value.
 *
 * A snapshot carries the pairs the conversion stamped (`debugStepRows`);
 * its rows are the pair values whose key slot is one of the frame's
 * spillable locals (a binding — the metadata never spills a temporary). A
 * site whose call carries no pairs (a body the conversion never spelled)
 * spills the metadata's own rows: the frame's site locals, keyed by the IR
 * local index. `frames` is the module's `debugInfo.frames` (the lookup is
 * by function name); absent on bodies without sites, where the set stays
 * empty and every guard that consults it is inert.
 */
/** The spill rows one step-site call names, into `into`: the pairs' values
 * whose key slot is one of the frame's spillable locals (a binding), or —
 * on a snapshot without pairs (a body the conversion never spelled) — the
 * frame's site locals keyed by the IR local index. No-op on a call without
 * the `debugStep` stamp. */
export function noteStepSpillRow(
  call: Extract<IrInstr, { k: "call" }>,
  fn: Pick<IrFunc, "name" | "locals">,
  frame: DebugFrameInfo | undefined,
  into: Set<number>,
): void {
  if (call.debugStep === undefined) return;
  const rows = call.debugStepRows;
  if (rows !== undefined) {
    for (let i = 0; i + 1 < rows.length; i += 2) {
      if (!fn.locals[rows[i]!]?.isTemp) into.add(rows[i + 1]!);
    }
  } else {
    const site = frame?.steps[call.debugStep];
    if (site !== undefined) for (const l of site.locals) into.add(l.local);
  }
}

export function stepSpillRowSet(
  fn: Pick<IrFunc, "name" | "locals" | "body">,
  frames: DebugFrameInfo[] | undefined,
  into: Set<number> = new Set(),
): Set<number> {
  const frame = frames?.find((f) => f.name === fn.name);
  // The explicit frame stack, the deep-match law every body walk here
  // carries: a recursive descent overflows the compiler stack on a wide
  // match chain's nesting.
  const work: IrInstr[][] = [fn.body];
  while (work.length > 0) {
    for (const instr of work.pop()!) {
      if (instr.k === "call") noteStepSpillRow(instr, fn, frame, into);
      else if (instr.k === "if") work.push(instr.then, instr.else);
      else if (instr.k === "switch") {
        for (const c of instr.cases) work.push(c.body);
        work.push(instr.fallback);
      } else if (instr.k === "while") work.push(instr.condInstrs, instr.body);
      else if (instr.k === "blockScope") work.push(instr.body);
    }
  }
  return into;
}

/** One statement site of a coverage build: its source span (composite
 * coordinates, the same offsets the `debugInfo` steps and the diagnostics
 * carry). Slot i of the counter region counts executions of the statement
 * whose site is `coverage.stmts[i]`. */
export interface CoverageSite {
  start: number;
  end: number;
}

/** The coverage build's statement map: one site per stamped boundary, in
 * stamp order (site i answers counter word i). */
export interface CoverageInfo {
  stmts: CoverageSite[];
}

export interface IrModule {
  structs: StructDef[];
  enums: EnumDef[];
  /**
   * The unboxed-array shapes this module minted (`UnboxedArrayShape`,
   * types.ts): one row per concrete struct whose fields ride `Array[S]`
   * elements INLINE. The disposal walk branches per row (release each
   * element's heap-field handles, recycle the buffer at cap * stride), the
   * gc build's shape table records each row's tag, and the `s` runtime
   * family's bodies parse the suffix the rows carry. Absent when the
   * module unboxes nothing.
   */
  unboxedArrays?: UnboxedArrayShape[];
  /**
   * The guarded GROUP arrays' shape rows (the guarded inline enum lever):
   * one row per minted `Array[E]` tag — the disposal walk's per-shape
   * branch (the tag names it) releases each element's guarded handle words
   * under the element tag's variant guard and recycles the buffer at the
   * true cap * stride. Absent when the module arrays no guarded enum.
   */
  guardedGroupArrays?: GuardedGroupArrayShape[];
  /**
   * The exported async fns' Promise-face rows, in declaration order: the
   * JS-facing export name, the ordinal keying its `rho_async_done$<ordinal>`
   * import and its `rho_async_watch$<ordinal>` plumbing export, and the
   * done import's trailing result word (the boundary word the completion
   * hands the host — absent for a unit answer). Empty when the module
   * exports no async fn; the section's async-exports record and the done
   * imports ride the rows, so a module with none stays byte-identical to a
   * build that knows none.
   */
  asyncExports?: { export: string; ordinal: number; word?: WasmVal }[];
  /** Closure capture layouts referenced by this module (drop dispatch). */
  closures?: ClosureDef[];
  /**
   * The extern handle declarations: the opaque host-object
   * records whose drop path releases the host table's id. The drop walk
   * emits one branch per def (the tag dispatch calling the module's
   * `rho.js_release` import), the GC shape table records each tag's plain
   * no-slots record, and the ABI section writes the namespace rank into
   * every handle edge.
   */
  handles?: HandleDef[];
  /**
   * Heap cell layouts for mutably captured variables (one-field structs).
   * Like closures, they are invisible to the type system but their boxed
   * values must be released by `rho_drop`, so they take part in the drop
   * dispatch.
   */
  cells?: StructDef[];
  funcs: IrFunc[];
  /**
   * Wasm funcref table: slot i holds the function named `table[i]` (a hoisted
   * closure body or a fn-reference thunk). Call sites of function-typed
   * values dispatch through `call_indirect` with the env object's slot.
   * Empty (or omitted) when the program has no function values.
   */
  table?: string[];
  /**
   * The boundary thunks' names (`bndry$<slot>` — the uniform `(env, argsPtr)
   * -> i32` trampolines behind the fn-value kind): hoisted bodies no IR call
   * names, kept only through this list (the reachability walk roots them;
   * the table compaction keeps their slots). Absent when no fn value
   * crossed to the host.
   */
  boundaryThunks?: string[];
  /** Concatenated UTF-8 bytes of all string literals (offsets are pool-relative).
   * One byte per pool byte — a Uint8Array, compacted to exact size at the
   * lowering boundary. */
  stringPool: {
    bytes: Uint8Array;
    entries: Map<string, StringPoolEntry>;
  };
  /**
   * The aggregate-constant pool: the static objects every MENTIONED
   * heap-shaped `const` names (an `Array`, a heap struct or tuple, a boxed
   * enum), laid out 8-aligned above the string pool and below `heapStart`.
   * Every object carries the immortal strong-rc word — the string pool's
   * law — so dup/drop range-check out, the allocator never hands the bytes
   * out, and the leak counter never counts them; every mention reads its
   * object's address through a `constAddr` instruction. Objects carry the
   * ids of the other objects their slots point at, so the emitter prunes
   * the pool to what the kept functions can still reach — an aggregate
   * constant no live code mentions costs no segment bytes. `heapStart`
   * reserves the whole pool (the upper bound, the closure pool's own
   * reservation law): the pruned tail stays zero memory below the heap.
   * Absent when the program mentions no heap-shaped constant: such a
   * module stays byte-identical to the no-pool shape.
   */
  constPool?: {
    base: number;
    objects: { name?: string; offset: number; deps: number[]; bytes: number[] }[];
  };
  /** Absolute linear-memory offset where the bump allocator starts. */
  heapStart: number;
  /**
   * The instrumented build's step-hook layout (DebugModuleInfo above).
   * Present only when the lowering ran in `debugFull` mode AND the program
   * carries at least one statement boundary to hook; absent otherwise, so
   * an instrumented build without the step hook stays byte-identical to
   * the plain debug build.
   */
  debugInfo?: DebugModuleInfo;
  /**
   * The coverage build's statement map (`EmitOptions.coverage`): one entry
   * per statement boundary the lowering stamped, in stamp order — entry i is
   * the statement whose `covSlot` stamp is i, with its source span (composite
   * coordinates, exactly the `debugInfo` steps' spans). The emitter reserves
   * one i32 word per entry in the counter region it places below the bump
   * heap, records the region's absolute base in the `rho_debug` section's
   * `cov` payload and in `EmitReport.coverage`, and expands each stamp into
   * the word's increment. Absent on every non-coverage build — and on a
   * coverage build whose program carries no statement boundaries at all,
   * which keeps such a build byte-identical to the plain release shape.
   */
  coverage?: CoverageInfo;
  /**
   * Display path of the entry source, when the caller gave one (`rho run
   * file.rho`, `rho build`). Emitted into the fixed source-name region
   * (TRAP_SOURCE_NAME) so a host reading the trap record can label the
   * location; hosts that compiled from a string without a path see count 0.
   */
  sourcePath?: string;
  /**
   * Function name -> its pool bytes as (ptr, len), for the debug build's
   * shadow call stack: each pushed trace entry names the CALLER function, so
   * a call site needs its enclosing function's name address and length to
   * hand the host. Present only in a debug build (the lowering interns every
   * lowered function's name — user functions, closure bodies, hoisted
   * helpers — into the string pool; the emitter reads the map when the
   * instrumentation is on). A release build carries no map and pushes no
   * entries.
   */
  traceNames?: Map<string, { ptr: number; len: number }>;
}

/**
 * Absolute base offset of the string literal pool in linear memory.
 *
 * The memory below it belongs to the runtime, laid out like this:
 *
 *       32..45  stdio scratch: one iovec (32..40), the count fd_write wrote
 *               or fd_read read (40..44), and the newline byte print emits
 *               (44..45). Lives between a call into the module and the host
 *               call it makes. Both syscalls share the cells because a single
 *              -threaded module never makes them at the same time.
 *      64..1084 working area of the number formatter (see wasm/fmt_float.ts)
 *   1084..1736 working area of the interpolation spec formatters (see
 *              wasm/fmt_spec.ts)
 *    2048..2056 raw hash-table key staging (see wasm/emit.ts)
 *      2056..2088 direct print staging: an integer's digits (at most 20 plus a
 *               sign) or a char's UTF-8 bytes, then the optional newline, so
 *               one fd_write carries the whole line (see wasm/emit.ts)
 *      2088..2092 memory-statistics base cell: the u32 address of the
 *               bump-reserved statistics region (0 = never reserved; see
 *               STATS_BASE_ADDR below)
 *      2096..2104 panic hook state: the registered hook's closure pointer
 *               (0 = none registered) and the hook path's re-entry flag,
 *               written only by a module whose reachable code called
 *               `setPanicHook` (see PANIC_HOOK_FN below)
 *      2112..2128 alloc-log state: the leak-report side table's base address
 *               (0 = never reserved), entry capacity (a power of two), live
 *               entry count and tombstone count — four u32 words, written
 *               only by a module built with the allocation log on
 *               (`debug = true` or `[build] alloc-log = true`; see
 *               ALLOC_LOG_STATE_ADDR below)
 *      2128..2140 async completion registry state: the delivery-closure
 *               table's base pointer (0 = never reserved — the first push
 *               reserves), live top and capacity in slots, three u32 words
 *               written only by the two fixed helpers (`__rho_async_push` /
 *               `__rho_async_take`; see ASYNC_TABLE_BASE below)
 *      2560..2568 stdin queue state: the count of bytes readLine has not
 *               consumed yet (2560) and the end-of-input flag (2564)
 *    2688..3712 stdin queue byte buffer, 1024 bytes (see wasm/emit.ts)
 *    3712..3840 free-list head table: one LIFO head word per size class,
 *               32 classes — the fine band (8-byte steps 16..56, 16-byte
 *               steps 64..128, then 160/192/224) plus powers of two 256 B ..
 *               32 MiB (see wasm/emit.ts)
 *    3840..3864 trap record: written only when a checked runtime failure
 *               (out-of-bounds access, integer division fault, call-depth
 *               overflow, failed assertion) is about to trap —
 *               layout below (see TRAP_RECORD_ADDR)
 *    3864..3876 drop-stack state: the disposal walk's stack base address
 *               (0 = never reserved), live entry count and entry capacity
 *               (see wasm/emit.ts)
 *    3876..3888 shadow-stack state (debug builds only): the trace stack's
 *               heap base address (0 = never reserved), live entry count and
 *               entry capacity (see TRACE_STACK_BASE below)
 *    3888..3892 trap-entry live count: the live-object count the most recent
 *               crossing of an export entry recorded (main and every `pub fn`
 *               export store `g_live_objects` here in their prologues — see
 *               TRAP_ENTRY_LIVE in wasm/emit/layout.ts). After a trap,
 *               `g_live_objects` minus this word is what the trapped call
 *               allocated and left alive; the specification export
 *               `__rho_trap_leaked()` answers exactly that difference
 *    3904..4096 source name: a u32 byte count, then the UTF-8 bytes of the
 *               entry source path the compiler was given (no trailing NUL).
 *               A path longer than the 188-byte capacity, or no path at all,
 *               leaves the count 0 (the memory zero-initializes, so a module
 *               that emits no segment reads the same). See TRAP_SOURCE_NAME.
 *
 * The stdio scratch and the formatter area live between a call into the module
 * and the host call it makes; the stdin queue is the one runtime area that
 * persists across calls: `readLine` fills it from WASI fd 0 and consumes it
 * line by line, so bytes arriving in one chunk stay available to later calls.
 */
export const STRING_POOL_BASE = 4096;

/**
 * Base address of the trap record, a small fixed region every host can read
 * after a wasm trap to learn what failed and where. The pending flag is the
 * kind word itself: 0 means nothing is pending, a nonzero kind means the
 * record was fully written just before the `unreachable` that trapped. The
 * word order below is written index/length/offset-first and kind last, so a
 * host that reads kind != 0 sees a complete record.
 *
 *   +0  kind:   0 = none pending, 1 = index out of bounds, 2 = out of memory,
 *               3 = integer division fault, 4 = stack budget exceeded,
 *               5 = assertion failure (future kinds share the shape: one kind
 *               word, three operands, and the message pointer/length pair)
 *   +4  index:  i32 — the offending index as the bits the program computed
 *               (a negative index reads back negative through Int32); for
 *               kind 2, the allocation size that did not fit, in bytes; for
 *               kind 3, the DIVISOR's low 32 bits (i64 divisors ride their
 *               low word — a 0 divisor still reads 0); for kind 4, the stack
 *               budget in bytes the check compared against
 *   +8  length: u32 — the collection length the check compared against; for
 *               kind 3, the DIVIDEND's low 32 bits; for kind 4, the bytes
 *               charged when the check fired (at or under the budget — the
 *               frame that would have passed it is never charged)
 *  +12  offset: u32 — 0-based byte offset of the failing access in the source
 *               the compiler was given (the composite source for multi-file
 *               programs); 0 = the compiler did not know the site's span.
 *               Kind 2 reads 0 exactly where the allocation rode a shared
 *               runtime helper with no source site of its own (the raw
 *               buffer growth behind a push, the string builders) — an
 *               allocation whose call site stamps one (a heap struct, enum,
 *               closure or trait-object construction) carries its site, the
 *               same 0-law the alloc-log's site column keeps
 *  +16  msgPtr: u32 — for kind 5, the absolute linear-memory address of the
 *               failed assertion's message bytes (inside the static string
 *               pool, so they stay valid after the trap); for the library
 *               kinds 14-17, the trap site's source offset (the same 0-based
 *               byte offset the offset word carries for every other kind —
 *               the library kinds spend all three operand words on their
 *               own, so their site moves here, and the message-length word
 *               stays 0: a message is not part of the record); 0 for every
 *               other kind
 *  +20  msgLen: u32 — for kind 5, the message's byte length; 0 otherwise
 *
 * The record is write-on-trap: within a call nothing resets it, and the
 * bytes survive the trap for the host to read. Every EXPORT ENTRY's
 * prologue stores kind 0 at entry — `main` and every `pub fn` export, the
 * instance-entry set (the trap law's entry recording rides the same set) —
 * so a clean call after a trap clears the record at its door: a host that
 * re-runs main, or makes its recovery call after reading the record, never
 * sees a stale one, and a host that inspects the record after a trap sees
 * the trap that ended that call. The boundary plumbing (`rho_abi_alloc`,
 * `rho_abi_alloc_obj`, `rho_abi_free`, `rho_abi_reset`) is not in the set:
 * a raw host may read the record through `rho_trap` after the trap and
 * before the recovery entry, which is the pair `trapState()` reports. A
 * host resolves the offset to a file:line:col against the source it
 * compiled (the compiler has no source text at emit time, so line/col are
 * the host's job — `offsetToLineCol` in span.ts).
 */
export const TRAP_RECORD_ADDR = 3840;
/** Record size in bytes (six u32 words: kind, index, length, offset, msgPtr, msgLen). */
export const TRAP_RECORD_SIZE = 24;
/** Trap kinds. Zero is "nothing pending"; the writer stores the kind last. */
export const TRAP_KIND_NONE = 0;
export const TRAP_KIND_INDEX_OOB = 1;
/**
 * Out of memory: the allocator's grow path filled the record just before
 * trapping. The record's `index` field carries the allocation size that did
 * not fit, in bytes; `length` stays 0; `offset` carries the allocation
 * site's source offset when the allocation rode a sited call (a heap
 * struct/enum/closure construction — every `rho_alloc` call carries the site
 * as its third argument) and 0 where a shared runtime helper allocated (raw
 * buffer growth, string building) — the same 0-law the alloc-log's site
 * column keeps.
 */
export const TRAP_KIND_OOM = 2;
/**
 * Integer division fault: a plain `/` or `%` on i32/i64 (byte division
 * included, lowered as i32) was about to execute `div_s`/`rem_s` with a
 * divisor that makes the instruction trap — zero, or (for `/` only) the
 * signed-overflow pair MIN / -1. The check lives at every site the constant-
 * divisor strength reduction did not reduce away (reduced sites are provably
 * trap-free and carry no check). The record's `index` carries the divisor's
 * low 32 bits (`0` for a zero divisor, `-1` for the overflow pair), `length`
 * the dividend's low 32 bits, `offset` the division site's source offset.
 */
export const TRAP_KIND_DIV_FAULT = 3;
/**
 * Stack budget exceeded: a function prologue found its frame's charge would
 * take g_stack past the build's budget just before trapping. `index` carries
 * the budget in bytes, `length` the bytes charged so far (the running total
 * BEFORE the frame that would not fit — always at or under the budget), and
 * `offset` the source offset of the ENTRY function's declaration — the
 * function whose prologue discovered the overflow, which for runaway
 * recursion is the recursive function itself. `msgPtr`/`msgLen` stay 0.
 */
export const TRAP_KIND_STACK = 4;
/**
 * Assertion failure: `assert`/`debug_assert` saw a false condition (or
 * `unreachable` was reached). `index` and `length` stay 0, `offset` names the
 * builtin call site, and `msgPtr`/`msgLen` carry the absolute address and
 * byte length of the message bytes. A plain-literal message points inside the
 * static string pool — the pool is immortal, so a host may read the bytes any
 * time after the trap. An interpolated (template) message points into the
 * heap string the trap path just assembled (data at +20, length at +12 — the
 * string object layout): the values are formatted exactly as an ordinary
 * `"${...}"` prints them, and the trap abandons the object the way it
 * abandons every frame, so the bytes stay readable after the trap. Either
 * way the words mean "absolute message address plus byte length", and a host
 * prints the formatted text without knowing templates exist.
 */
export const TRAP_KIND_ASSERT = 5;
/**
 * Extern result allocation failure: an `extern` whose result is a rich value
 * (string, Bytes, Array[byte] — see wasm/abiwrappers.ts) came back 0, the
 * one value no heap object can occupy. The host could not allocate the
 * result through the module's `rho_abi_alloc` (or chose to report failure
 * with a nullish return under the generated glue). The record carries no
 * operands: `index` and `length` stay 0, `offset` names the extern call
 * site, and `msgPtr`/`msgLen` stay 0. The zero-check lives at every call
 * site of such an extern — an i32 result of 0 is an ordinary value and
 * never checked.
 */
export const TRAP_KIND_EXTERN = 6;
/**
 * A `main` returning `Result[T, E]` produced an `Err`. The module has already
 * printed the diagnostic line — `error: <payload> at <file>:<line>:<col>`, the
 * payload rendered like `print` when E is printable and as the matched
 * variant's name when E is an enum — to stderr (fd 2) through the ordinary
 * print path, so the line reaches the user under every engine, wasmtime
 * included. The record then ends the run the same way an assert failure does.
 * `index` carries the payload string object's absolute address when E is
 * `string` (len at +12, bytes at +20 — a host may quote the exact payload
 * after the trap; the object is leaked like everything else a trap
 * abandons), 0 otherwise; `offset` names the source site that produced the
 * Err (an explicit `return`, a `?` site, or main's tail); `length`,
 * `msgPtr` and `msgLen` stay 0.
 */
export const TRAP_KIND_RESULT_ERR = 7;
/**
 * `unwrap()` on `Option.None`: the trapping builtin method filled the record
 * just before trapping. The shape is the assertion family's — `index` and
 * `length` stay 0, `offset` names the `unwrap` call site, and `msgPtr`/
 * `msgLen` carry the absolute address and byte length of the fixed message
 * ("unwrap on None") inside the static string pool, immortal like every
 * pool literal, so a host may read it any time after the trap. There is no
 * value interpolation: the trap names the operation, never the payload.
 */
export const TRAP_KIND_OPTION_NONE = 8;
/**
 * Integer overflow: a source-level `+`, `-` or `*` on `i32`/`i64` wrapped in
 * a build with the overflow checks on — a debug build (`debug = true`, the
 * flag that also keeps `debug_assert`) or a release build that opted in
 * (`[build] overflow = "trap"` / `EmitOptions.overflow`; the default stays
 * `"wrap"`, the wasm law). The check runs AFTER the raw instruction: the wasm
 * add, sub and mul wrap silently by contract, so the operands and the wrapped
 * result are compared in the width's two's-complement algebra and a wrapped
 * site traps with this kind before the run can carry the bad value on. A
 * plain release build (or any arithmetic the lowering introduced itself —
 * loop cursor steps, strength-reduced addressing) carries no check and wraps,
 * and byte arithmetic always wraps modulo 256 (the byte masking law). The
 * record names the operands like the division fault does: `index` carries the
 * right operand's low 32 bits, `length` the left operand's low 32 bits, and
 * `offset` the operator's source site; `msgPtr`/`msgLen` stay 0.
 */
export const TRAP_KIND_INT_OVERFLOW = 9;
/**
 * Negative constructor count: `Array.new(count, fill)` / `Array.new(count,
 * fn(i) => …)` or `Bytes.new(count, fill)` saw a negative count. A length is
 * data, not a hint — unlike the one-argument capacity forms, whose counts
 * clamp to the starter buffer, a negative length traps. `index` carries the
 * count exactly as the program computed it (a negative read through Int32),
 * `length` stays 0, and `offset` names the call site — the record is the
 * located kind, resolved to file:line:col the way a bounds record is.
 * `msgPtr`/`msgLen` stay 0.
 */
export const TRAP_KIND_NEG_LEN = 10;
/** The fixed message an `unwrap()` on None puts in the trap record's pool words. */
export const OPTION_NONE_TRAP_MESSAGE = "unwrap on None";
/**
 * Whether the instruction is a source-level arithmetic binop the debug
 * builds instrument: a `+`, `-` or `*` over i32/i64 scalars (never a masked
 * byte op — the byte masking law keeps wrapping modulo 256) whose lowering
 * stamped the operator's source site. In such a build (`EmitOptions.debug`)
 * the emitter writes the overflow check after the instruction, and the
 * constant-folding pass refuses to fold the site away — folding it would
 * delete exactly the run-time check the stamp exists for. The lowering's own
 * internal arithmetic never stamps, so it stays unchecked in every build.
 */
export function isOverflowCheckedBinop(instr: IrInstr): boolean {
  return (
    instr.k === "binop" &&
    (instr.op === "add" || instr.op === "sub" || instr.op === "mul") &&
    (instr.wasm === "i32" || instr.wasm === "i64") &&
    instr.mask === undefined &&
    instr.span !== undefined
  );
}
/**
 * A `for` loop over a `Map` or a `Set` found its table changed underneath it:
 * a `set` / `add` / `remove` (or a growth-triggering insert) on the SAME table
 * bumped its modification counter past the generation the loop recorded at
 * entry. The fail-fast rule: the loop walks the live table and refuses to
 * guess. The record's `index` carries
 * the generation the loop recorded, `length` the counter the check read, and
 * `offset` the LOOP's own site — the iteration check that discovered the
 * change, the same "where the check ran" law every other record kind follows
 * (the division site, the access site, the entry function's declaration).
 * `msgPtr`/`msgLen` carry the fixed message's pool words. An add of an element
 * the table already holds, an overwrite of an existing key (the entry keeps
 * its slot and its key; only the value word moves), a removal of an absent
 * key and every read (`get`/`has`/`keys()`) change nothing and bump nothing,
 * so they iterate (or run) without a trap. What the counter guards is the
 * walk's structure — the slots and their order — not the values behind them.
 */
export const TRAP_KIND_MAP_MUTATED = 11;
/** The fixed message a Map/Set iteration trap puts in the record's pool words. */
export const MAP_MUTATED_TRAP_MESSAGE = "map changed during iteration";
/**
 * Call of an UNBOUND optional extern: the module's exported optional-extern
 * table slot was still null when a call site dispatched through it — the
 * host never bound the pair (the loader found no import object entry for it,
 * or the host bound no loader at all). The compile knew the trap was
 * possible: an optional extern contributes no import, every call site
 * guards the slot's nullness first, and the guard is the trap. The record is
 * the assertion family's shape — `index` and `length` stay 0, `offset` names
 * the call site (staged into the trap-offset global before the guard, so a
 * host resolves it to `file:line:col` like any located record), and
 * `msgPtr`/`msgLen` carry the pool words of the extern's own fixed message
 * ("unbound optional extern 'ns.name'", one immortal literal per optional
 * extern), so the record names the extern the program missed. The instance
 * stays usable: binding the slot after the trap and re-entering is legal.
 */
export const TRAP_KIND_EXTERN_BOUND = 12;
/**
 * Invalid boundary span: a boundary crossing handed the module a pointer
 * and a length whose span does not lie inside linear memory — the
 * deterministic refusal the flat boundary's checks report (spec/abi.md,
 * the boundary laws of chapter 5). The check runs BEFORE the first byte of
 * the span moves, so a corrupt length never truncates silently and never
 * faults with the engine's bare out-of-bounds trap: the record names the
 * span instead. `index` carries the span's start address exactly as the
 * crossing handed it over, `length` the span's byte length (the value the
 * check refused), `offset` the boundary site's source offset (the export
 * or extern declaration the crossing rode; a generated thunk carries the
 * export's declaration), and `msgPtr`/`msgLen` stay 0. The JavaScript
 * path reports the same refusal as a thrown error naming the numbers
 * (the glue's span law, @play-rho/runtime's `checkSpan`) — the two spell
 * one law over the two hosts.
 */
export const TRAP_KIND_BOUNDARY_SPAN = 13;
/**
 * Library invariant failed: a library raised the std trap entry
 * (`std/trap`'s `raise`) with the invariant kind — an internal invariant the
 * library's own law pins (a stale shared span's hand-out counts, a bulk
 * write through a zero stride's axis and requested cell count). The numeric
 * surface's invariant trap (the design record's kinds), spelled so a
 * library never has to stage a fake out-of-range access to reach the trap
 * door. The kind joins 15/16/17 as the library entry's closed set: the
 * entry takes a `TrapKind` and up to three integer operand words, and the
 * record's law for the four library kinds moves the site — `index`,
 * `length` and `offset` carry the kind's three operands (a kind that needs
 * fewer zeroes the rest), and the trap site's source offset rides the
 * MESSAGE-POINTER word with the message-length word staying 0: a message is
 * not part of the record, the host's rendered operands and the panic hook
 * speak. `msgPtr` therefore resolves to file:line:col the way every other
 * kind's `offset` does.
 */
export const TRAP_KIND_INVARIANT = 14;
/**
 * Library unsupported shape: the entry raised with the shape kind —
 broadcasting cannot resolve the operands' shapes, an erased handle's arity
 disagrees with its runtime rank, a constructor's shape breaks its law. The
 operands name the first offending axis and both lengths whole:
 `index` the axis, `length` one shape's length along it, `offset` the
 other's — the record names both shapes; the site rides `msgPtr` as for
 every library kind.
 */
export const TRAP_KIND_UNSUPPORTED_SHAPE = 15;
/**
 * Library buffer changed under a callback: the entry raised with the
 buffer-changed kind — an operation that ran a caller's closure re-read the
 buffer's data address and length after the return and the pair disagrees
 with what it validated before the loop. `index` carries the expected
 length, `length` the found one, `offset` stays 0; the site rides `msgPtr`.
 */
export const TRAP_KIND_BUFFER_CHANGED = 16;
/**
 * Library dense index out of range: the entry raised with the dense-index
 kind — the numeric surface's index law, whose bracket form reports the
 offending index, that axis's length, and the axis and the rank packed in
 one word. `index` carries the offending index, `length` the axis's length,
 `offset` the packed word (the axis in its low half, the rank in its high
 half, both lossless below 65,536); the site rides `msgPtr`.
 */
export const TRAP_KIND_DENSE_INDEX_OOB = 17;
/**
 * The first of the four LIBRARY kinds (14-17): the closed set the std trap
 entry takes, and the boundary the panic hook's site law keys on — a kind
 at or above this number reads its site from the record's message-pointer
 word, the operand words below it carrying the kind's own operands.
 */
export const TRAP_KIND_LIBRARY_BASE = TRAP_KIND_INVARIANT;
/**
 * Base address of the source-name region (see the layout table above): a u32
 * byte count at TRAP_SOURCE_NAME, then that many UTF-8 bytes of the entry
 * source path. Capacity is TRAP_SOURCE_NAME_CAPACITY bytes; longer paths are
 * reported as count 0 (unknown), and so is a compile that got no path.
 */
export const TRAP_SOURCE_NAME = 3904;
export const TRAP_SOURCE_NAME_CAPACITY = 188;
/**
 * The trap law's entry word (slot 3888 of the runtime layout): the
 * live-object count the most recent crossing of an export entry recorded.
 * `main` and every `pub fn` export store `g_live_objects` here in their
 * prologues — the same instance-entry set that resets the stack budget and
 * the trace count — so after a trap the difference `g_live_objects` minus
 * this word is exactly what the trapped call allocated and left alive: the
 * leak the specification export `__rho_trap_leaked()` answers and
 * `trapState()` reports. A fresh module's zero-initial memory spells "no
 * entry crossed yet", which the export answers as the whole live count.
 */
export const TRAP_ENTRY_LIVE = 3888;

/**
 * Base of the shadow call stack's state cells (debug builds only — see the
 * layout table above), in the window the trap record's reservation kept for
 * future record fields: a u32 heap base address at TRACE_STACK_BASE (0 =
 * never reserved — a release build never writes these cells, which is how a
 * host tells a debug module from a release one), the live entry count at
 * TRACE_STACK_COUNT, and the reserved entry capacity at TRACE_STACK_CAPACITY.
 *
 * The entries themselves live in a bump-reserved heap region that grows by
 * doubling (the drop-stack's reservation law), TRACE_ENTRY_BYTES per entry:
 *
 *   +0  namePtr: u32 — absolute address of the CALLER function's UTF-8 name
 *       bytes (the frame the entry describes was executing this function),
 *       interned in the static string pool, immortal like every pool literal
 *   +4  nameLen: u32 — the name's byte length
 *   +8  site:    u32 — 0-based byte offset of the call site in the composite
 *       source (the same span the trap record's offset field carries, so the
 *       same host resolution applies)
 *
 * Every IR-level call pushes one entry before anything the call can trap on;
 * every return path pops the innermost entry (guarded: a count of 0 never
 * decrements, so the reset an exported function's prologue performs cannot
 * drive the count negative). A trap unwinds without running any return path,
 * so the entries for the frames in flight survive in linear memory until the
 * host reads them after the trap — engine-independent by construction (the
 * same law the trap record itself has: the bytes are there, and the host
 * that can reach the memory renders them).
 */
export const TRACE_STACK_BASE = 3876;
export const TRACE_STACK_COUNT = 3880;
export const TRACE_STACK_CAPACITY = 3884;
/**
 * The panic hook's state cells (2096, in the scratch window between the
 * direct-print staging and the stdin queue state — the one low-region stretch
 * with room to grow), written only by a module whose reachable code registered
 * a hook (`setPanicHook`): the registered hook's closure object pointer at
 * PANIC_HOOK_FN (0 = none registered — the default a fresh module's zero
 * memory spells), and the re-entry flag at PANIC_HOOK_IN. The trap path reads
 * both just before the `unreachable` that ends the call: with a hook present
 * and no re-entry in flight it fires the hook with the record's contents (the
 * program-facing panic hook), then clears the flag and traps. A trap INSIDE
 * the hook re-enters `__rho_trap` with the flag still set, skips the fire and
 * traps at once — the hook's own failure ends the run, never recurses. The
 * flag also resets in every export entry's prologue beside the trap record's
 * kind word, so a host that continues a trapped instance (the trap law) sees
 * the hook armed again on its next entry.
 */
export const PANIC_HOOK_FN = 2096;
export const PANIC_HOOK_IN = 2100;
/**
 * The async completion registry's state cells (the scratch window's free
 * stretch at 2128, between the alloc-log's block and the free-list heads at
 * 3712 — the low-region law the panic hook's cells state): the registry's
 * base pointer (0 = never reserved — a module whose program never awaits
 * spells zero memory, and the first push reserves), the live top (the next
 * slot's index, and the take's range bound) and the current capacity in
 * slots. The registry is a growable word vector in the immortal bump
 * region, one slot per in-flight completion: the push appends the delivery
 * closure pointer and answers the slot index as the ticket; the take clears
 * the word and moves the ownership to the resolve. Written only by the two
 * fixed helpers (asyncrt.ts); nothing else reads the cells.
 */
export const ASYNC_TABLE_BASE = 2128;
export const ASYNC_TABLE_TOP = 2132;
export const ASYNC_TABLE_CAP = 2136;
/** One shadow-stack entry's bytes: the caller's name pointer, length and the call-site offset. */
export const TRACE_ENTRY_BYTES = 12;
/**
 * The frames a host renders before eliding: a runaway recursion's trace shows
 * the innermost 20 frames and then `... N more`. A render cap, not a capture
 * cap — the stack itself holds every frame the budget admits.
 */
export const TRACE_STACK_MAX_FRAMES = 20;
/** The first shadow-stack reservation's entry capacity (later steps double it). */
export const TRACE_STACK_INIT_CAP = 64;
/**
 * Base address of the alloc-log state block (see the layout table above):
 * four u32 words a module built with the allocation log on
 * (`EmitOptions.allocLog` — `debug = true` or `[build] alloc-log = true`)
 * maintains beside the allocator, and a host reads after `main` returns to
 * render the leak report:
 *
 *   +0  base: absolute linear-memory address of the side table's entry array
 *       (0 = the table was never reserved — no logged allocation happened,
 *       or the module carries no log at all)
 *   +4  cap:  the table's entry capacity, a power of two
 *   +8  used: live entries (addresses still counted by `__rho_live_objects`)
 *   +12 tombs: tombstoned slots awaiting the next rehash
 *
 * An entry is three u32 words (ALLOC_LOG_ENTRY_SIZE bytes): the block's
 * address (0 = empty slot, -1 = tombstone; real addresses are 8-aligned and
 * at or above `heapStart`), the object's type tag with the enum variant half
 * masked off, and the allocation site — the 0-based byte offset of the
 * allocating expression in the source the compiler was given (the composite
 * source for multi-file programs), 0 when the allocation came from a shared
 * runtime helper and has no source site of its own. The table is the host's
 * window on the leak: `rho run --leak-report` buckets its live entries by
 * (type, site) and resolves the offsets to file:line exactly like a trap
 * record's. Everything else about the scheme — the open-addressing probe,
 * the rehash growth, the tombstone-on-free — lives in wasm/emit.ts.
 *
 * The block sits in the scratch window (2112, beside the panic hook's
 * cells), below the source-name region at 3904.
 */
export const ALLOC_LOG_STATE_ADDR = 2112;
/** One side-table entry, in bytes: pointer, type tag, allocation site. */
export const ALLOC_LOG_ENTRY_SIZE = 12;

/**
 * Base address of the memory-statistics base cell: one u32 word holding the
 * absolute linear-memory address of the statistics region in the bump heap
 * (0 = never reserved — no allocation has run yet, or the module cannot
 * allocate at all). The region itself is bump-reserved by `rho_alloc` on
 * its first call and kept for the module's whole life (like the drop stack
 * and the alloc-log table — a bump reservation nothing ever frees):
 *
 *    +0   allocations: i64 — every `rho_alloc` completion
 *    +8   deallocations: i64 — every object recycle (the same events the
 *         live-object counter decrements on)
 *    +16  live bytes: i64 — the sum of class sizes over the live counted
 *         objects
 *    +24  high-water: i64 — the largest live-bytes reading ever seen
 *    +32  histogram: 32 × i32 — the live counted objects per size class
 *
 * 160 bytes total (STATS_REGION_BYTES). The counted set is the RC-header
 * blocks `__rho_live_objects` counts — an allocation answers +1 there and
 * in the region, a recycle −1 on both sides, so `allocations -
 * deallocations === __rho_live_objects()` holds at every pause and the
 * exit-time check and the statistics agree by construction. Objects whose
 * class index is 32+ (requests of 32 MiB and up — the ladder's outside)
 * ride the two event counters but stay out of the bytes and the
 * histogram: they are never recycled, so counting their bytes would make
 * live bytes never come down. Collection buffers (`rho_raw_alloc`) and
 * static immortals are invisible to every counter. A heap-reset build
 * rewinds the region with the heap and clears the base cell, so the next
 * allocation reserves it fresh and the statistics restart.
 *
 * Nothing here is a host-readable layout: a host reads the statistics
 * through the module's specification exports (`__rho_stats_allocs`,
 * `__rho_stats_frees`, `__rho_stats_live_bytes`, `__rho_stats_high_water`,
 * `__rho_stats_pages`, `__rho_stats_hist`) — never through this cell,
 * which is module-internal state (std/memory's readers and the runtime
 * helpers share it).
 */
export const STATS_BASE_ADDR = 2088;
/** The statistics region's size in bytes: four i64 counters, 32 histogram words. */
export const STATS_REGION_BYTES = 160;
/** Region offset of the allocations counter (i64). */
export const STATS_ALLOCS_OFFSET = 0;
/** Region offset of the deallocations counter (i64). */
export const STATS_FREES_OFFSET = 8;
/** Region offset of the live-bytes counter (i64). */
export const STATS_LIVE_BYTES_OFFSET = 16;
/** Region offset of the high-water mark (i64). */
export const STATS_HIGH_WATER_OFFSET = 24;
/** Region offset of the per-class histogram (32 × i32, one per size class). */
export const STATS_HIST_OFFSET = 32;


export function isHeapLocal(local: IrLocal): boolean {
  return local.heap;
}

/** Whether an instruction consumes (takes ownership of) the given operand. */
export function instrConsumes(instr: IrInstr, operand: number): boolean {
  switch (instr.k) {
    case "binop":
      return operand === instr.lhs || operand === instr.rhs;
    case "unop":
      return operand === instr.src;
    case "convert":
    case "reinterpret":
      return operand === instr.src;
    case "call":
      // A borrowed receiver is only read, never taken over.
      if (instr.borrowRecv === true && operand === instr.args[0]) return false;
      // Same for a fully-borrowed call: the callee reads every heap argument.
      if (instr.borrowArgs === true) return false;
      return instr.args.includes(operand);
    case "storeLocal":
      return operand === instr.src;
    case "groupInit":
      return instr.fields.some((f) => f.src === operand);
    case "groupGet":
      return false; // a member read: the group keeps its value
    case "groupSet":
      return operand === instr.src; // the written scalar moves; the group is mutated in place
    case "declareLocal":
      return instr.init !== undefined && operand === instr.init;
    case "allocStruct":
      return instr.fields.some((f) => f.src === operand);
    case "allocEnum":
      return instr.payloads.some((p) => p.src === operand);
    case "enumInit":
      return instr.payloads.some((p) => p.src === operand);
    case "allocClosure":
      return instr.captures.some((c) => c.src === operand);
    case "allocDyn":
      return operand === instr.payload;
    case "callIndirect":
      return operand === instr.callee || instr.args.includes(operand);
    case "return":
      return instr.src !== undefined && operand === instr.src;
    case "if":
      return operand === instr.cond;
    case "while":
      return operand === instr.cond;
    case "switch":
      return operand === instr.cond;
    default:
      return false;
  }
}
