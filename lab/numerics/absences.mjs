/**
 * The stated-absence catalog: every exported operation the census carries
 * NO measured row for, named here with its reason — the design record's
 * coverage law ("the contract table covers every exported operation with
 * no unmeasured row", spec/internals/numeric-surface.md section 18) reads
 * this catalog as the census's honest remainder. The pin in
 * `tools/numerics.test.mjs` holds the catalog against the packages'
 * actual sources in both directions:
 *
 *   - every exported op of every `@rho-libs/kernels` unit is either a
 *     census row (any row, measured or pending) or named here,
 *   - every catalog entry names ops that still exist (a stale entry is a
 *     finding, not history),
 *   - every `@rho-libs/ndarray` unit is named (unit-level — the ndarray
 *     sources carry no per-operation perf-class annotations; the census
 *     measures the faces' high-level paths the parity promise names).
 *
 * A wave that lands rows for an entry shrinks the entry's op list; a wave
 * that lands every row deletes the entry. The catalog is the audit trail
 * between "the surface exports it" and "the census measures it" — nothing
 * outside it may be unmeasured silently.
 */

/** Kernels units: op-level entries. `ops` names exactly the exported ops
 * the census table carries no row for (the pin recomputes the list from
 * the sources and fails on either direction of drift). */
export const KERNELS_ABSENCES = {
  "kernels/ops": {
    ops: [
      "cellStride", "isFloatRow", "lessT", "leT", "greaterT", "geT", "eqT", "minT", "maxT", "absT",
      "divBadT", "remT", "unaryCells", "unaryIntoShape", "binCells", "binIntoShape",
      "fillInto", "fill", "copyInto", "copy",
      "addInto", "add", "subInto", "sub", "mulInto", "mul", "divInto", "div", "remInto", "rem",
      "addBcastInto",
      "addScalarInto", "addScalar", "subScalarInto", "subScalar", "mulScalarInto", "mulScalar",
      "divScalarInto", "divScalar", "remScalarInto", "remScalar",
      "scaleInto", "scale", "axpyInto", "axpy",
      "negInto", "neg", "absInto", "abs", "sqrtInto", "sqrt", "expInto", "exp",
      "lnInto", "ln", "log2Into", "log2", "log10Into", "log10",
      "floorInto", "floor", "ceilInto", "ceil", "roundInto", "round",
      "reluInto", "relu", "sigmoidInto", "sigmoid", "tanhInto", "tanh",
      "powInto", "pow", "powScalarInto", "powScalar",
      "minInto", "min", "maxInto", "max", "clipInto", "clip",
      "geluInto", "gelu", "siluInto", "silu", "signInto", "sign",
      "cbrtInto", "cbrt", "expm1Into", "expm1", "log1pInto", "log1p",
      "sinInto", "sin", "cosInto", "cos", "tanInto", "tan",
      "asinInto", "asin", "acosInto", "acos", "atanInto", "atan", "atan2Into", "atan2",
    ],
    reason:
      "the generic dense spine behind the ndarray faces — its concrete binary faces (fill/copy/add/sub/mul/div/rem, the scalar and scale/axpy forms) are the same walks the census rows measure through kernels/vector, kernels/vectorf32 and kernels/intvector; the unary and transcendental family (neg/abs/sqrt/exp/ln/log2/log10/floor/ceil/round/relu/sigmoid/tanh/pow/clip, the activations gelu/silu/sign, cbrt/expm1/log1p, and the trig family sin/cos/tan/asin/acos/atan/atan2) has no concrete-face row and its rows join a later wave",
  },
  "kernels/mask": {
    ops: [
      "eqInto", "eq", "eqScalarInto", "eqScalar", "ltInto", "lt", "ltScalarInto", "ltScalar",
      "leInto", "le", "leScalarInto", "leScalar", "gtInto", "gt", "gtScalarInto", "gtScalar",
      "geInto", "ge", "geScalarInto", "geScalar", "selectInto", "select", "countMask", "anyMask", "allMask",
    ],
    reason:
      "the comparison-mask family (section 3's masks and the selection/counting kernels over the mask row's byte cells) — rows join a later wave; the schema's mask family multiple is ready for them",
  },
  "kernels/quant": {
    ops: [
      "quantI8Into", "quantI8", "dequantI8Into", "dequantI8", "quantU8Into", "quantU8",
      "dequantU8Into", "dequantU8", "quantU8ChannelInto", "quantI8ChannelInto",
      "quantF8e4m3Into", "quantF8e4m3", "quantF8e5m2Into", "quantF8e5m2",
      "dequantF8e4m3Into", "dequantF8e4m3", "dequantF8e5m2Into", "dequantF8e5m2",
      "amaxF32", "scaleI8", "scaleU8",
      "packI4SymmetricInto", "packI4Symmetric", "packU4SymmetricInto", "packU4Symmetric",
      "packI4AsymInto", "packI4Asym",
      "dequantI4SymmetricInto", "dequantI4Symmetric", "dequantU4SymmetricInto", "dequantU4Symmetric",
      "dequantI4AsymInto", "dequantI4Asym",
    ],
    reason:
      "the quantize/dequantize family and the packed 4-bit weight blocks (the design record's quantized-GEMM inputs) — rows join a later wave; the schema's quant family multiple is ready for them",
  },
  "kernels/convert": {
    ops: [
      "decodeF8e4m3", "encodeF8e4m3", "decodeF8e5m2", "encodeF8e5m2",
      "decodeF16Lanes", "encodeF16Lanes", "decodeBf16Lanes", "encodeBf16Lanes",
      "decodeF8e4m3Lanes", "encodeF8e4m3Lanes", "decodeF8e5m2Lanes", "encodeF8e5m2Lanes",
      "f16ToF32Into", "f32ToF16Into", "bf16ToF32Into", "f32ToBf16Into",
      "f8e4m3ToF32Into", "f32ToF8e4m3Into", "f8e5m2ToF32Into", "f32ToF8e5m2Into",
      "packNibblesInto", "packNibbles", "unpackNibblesInto", "unpackNibbles",
    ],
    reason:
      "the lane-window conversion arms (the design record's 1.5x lane bar — each row joins with its row-declared conversionBar beside the reading), the allocating non-Into conversion twins, and the 4-bit pack/unpack pair — rows join a later wave; the production Into forms the census measures today carry the 2.0x copy band",
  },
  "kernels/mixed": {
    ops: [
      "gemmMixedInto",
      "gemmF16Into",
      "conv2dValidF16Into", "conv2dValidF16", "conv2dSameF16Into", "conv2dSameF16",
      "gemmBf16Into",
      "conv2dValidBf16Into", "conv2dValidBf16", "conv2dSameBf16Into", "conv2dSameBf16",
      "gemmF8e4m3Into",
      "conv2dValidF8e4m3Into", "conv2dValidF8e4m3", "conv2dSameF8e4m3Into", "conv2dSameF8e4m3",
      "gemmF8e5m2Into",
      "conv2dValidF8e5m2Into", "conv2dValidF8e5m2", "conv2dSameF8e5m2Into", "conv2dSameF8e5m2",
      "gemmI8Into",
      "conv2dValidI8Into", "conv2dValidI8", "conv2dSameI8Into", "conv2dSameI8",
      "gemmI16Into",
      "conv2dValidI16Into", "conv2dValidI16", "conv2dSameI16Into", "conv2dSameI16",
    ],
    reason:
      "the mixed-precision convolution band and the allocating gemm twins — the census measures the gemmMixedInto Into forms today (floor 5's gemm band); the conv2d band's rows join a later wave with the fraction floor per dtype",
  },
  "kernels/broadcast": {
    ops: ["addInto", "add", "subInto", "sub", "mulInto", "mul", "divInto", "div", "remInto", "rem"],
    reason:
      "the broadcasting elementwise family over dense handles — the dense face's addBroadcast/addBroadcastInto rows measure the face the parity promise names; the kernels-level broadcast rows join a later wave",
  },
  "kernels/convolve": {
    ops: [
      "conv2dDim", "conv2dStridedInto", "conv2dStrided", "conv2dValidInto", "conv2dValid",
      "conv2dSameInto", "conv2dSame", "firInto", "fir",
    ],
    reason:
      "the strided and generic convolution forms and the FIR family (the census measures the concrete f32 valid/same forms and convolveF64 through kernels/conv today) — rows join a later wave; conv2dDim is the shape helper the rows name beside",
  },
  "kernels/matmul": {
    ops: ["gemmInto", "gemm", "gemmBatchInto", "gemmBatch", "dotI8", "dotI16"],
    reason:
      "the generic dense GEMM and batch forms and the narrow-integer dot contract rows (the dtype table's declared i32-chain dot width) — rows join a later wave; the concrete f64/f32 matmul rows ride kernels/gemm today",
  },
  "kernels/smallint": {
    ops: [
      "addWrapInto", "addWrap", "subWrapInto", "subWrap", "mulWrapInto", "mulWrap",
      "satAddInto", "satAdd", "satSubInto", "satSub", "satMulInto", "satMul",
      "avgInto", "avg", "widenInto", "widen", "narrowSatInto", "narrowSat",
      "q15MulInto", "q15Mul", "ltInto", "lt",
    ],
    reason:
      "the narrow-integer wrapped/saturating family (the dtype table's byte-stored rows: i8, byte, i16, u16 computing in i32) — rows join a later wave",
  },
  "kernels/reduce": {
    ops: [
      "product", "count", "any", "all", "dotSequential", "norm1", "normInf",
      "sumSharedThreshold", "sumSharedFold",
    ],
    reason:
      "the remaining reductions (product, count, any, all, the sequential dot spelling, the L1 and L-infinity norms) join a later wave; the shared-arm rows table-threads.mjs declares (sumSharedWorker, sumSharedPooled) carry the threads shape, sumSharedFold is the combine step those arms ride, and sumSharedThreshold is the threshold query, a constant accessor beside the arms, never a timed operation",
  },
  "kernels/gemm": {
    ops: ["matmulSharedThreshold", "matmulSharedRowsF64", "matmulSharedRowsF32"],
    reason:
      "the row-split matmul variants join the threads rows when the arms land (the shared GEMM rows matmulSharedF64/F32 are table-threads.mjs's pending rows), and matmulSharedThreshold is the threshold query, never a timed operation",
  },
  "kernels/protocol": {
    ops: ["tagName"],
    reason:
      "the protocol's tag query — a constant accessor the tag-dispatch law pins by the IR (one arm per instantiation, no per-element dispatch), never a timed operation",
  },
  "kernels/shared": {
    ops: [
      "spanIsLive", "spanLiveWords", "spanBase", "spanLen", "spanArena", "spanGeneration", "arenaInit",
      "loadI8", "loadI16", "loadI32", "loadI64", "loadF32", "loadF64",
      "storeI8", "storeI16", "storeI32", "storeI64", "storeF32", "storeF64",
      "loadF32x4", "storeF32x4", "loadI32x4", "storeI32x4", "loadF64x2", "storeF64x2",
      "loadI64x2", "storeI64x2", "loadI16x8", "storeI16x8", "loadI8x16", "storeI8x16", "spanView",
    ],
    reason:
      "the arena accessors, the typed scalar loads/stores and the lane-window loads/stores over shared spans — the threads path's building blocks; they ride the threads arms' rows (and the threads-arms harness's legs) when the arms land, never as standalone census rows: a lane load in isolation measures nothing the arms' own legs don't already name",
  },
};

/** The ndarray units and the other numeric-stack areas: unit-level
 * entries (the ndarray sources carry no per-operation perf-class
 * annotations; the census measures the faces' high-level paths the
 * parity promise names, and the areas below state exactly what that
 * leaves unmeasured). */
export const UNIT_ABSENCES = {
  "ndarray/numeric": {
    measured:
      "the f32 face's headline paths (add, mul, addInto, mulScalarInto, mulAddInto, sum, dot, min, matmul, addBroadcast, addBroadcastInto) and the cross-dtype add/sum rows (f64, i32, i64)",
    reason:
      "the remaining numeric paths (sub/div/rem and their Into and scalar forms, the mask family's face spellings, the remaining reductions and statistics, cumsum/cumprod, the remaining broadcasting forms) join a later wave, shrinking this entry as they land",
  },
  "ndarray/array": {
    measured: "the from row (f32) — the construction path the parity promise names",
    reason:
      "the view/copy/shape names are O(1)-in-cells operations the storage law pins by allocation, not by wall (section 7's view law); the copying family (flatten, roll, tile, repeat, concat, stack, astype, toArray) joins a later wave as conversion-class rows",
  },
  "ndarray/anyarray": {
    reason:
      "the erased handle's conversions and byte in/out — the boundary record measures the host boundary's copy and view directions; the erased handle's per-tag rows join a later wave",
  },
  "ndarray/storage": {
    reason: "the storage constructors and span plumbing — internal doors the buffer law pins, not timed operations",
  },
  "ndarray/fft": {
    reason:
      "the plan-based FFT states its absence this wave (the README's stated absences): its like-for-like baseline rides the plan's butterfly, which the checksum law refuses until a bit-identical twin or a named-tolerance arm class exists for it — the census measures the FFT compute row through lab/kernels/fft.rho today",
  },
  "ndarray/linalggeneric": {
    reason:
      "the dense linear algebra states its absence this wave (the README's stated absences): the factorization orders ride tolerance-shaped laws the checksum law refuses — the rows join when a bit-identical twin or a named-tolerance arm class exists",
  },
  "ndarray/linrow": {
    reason: "the per-row linear algebra rides linalggeneric's absence — same law, same answer",
  },
};

/** The areas outside the two rho packages, named so the renderer's
 * stated absences and this catalog agree. */
export const AREA_ABSENCES = {
  "std math": {
    reason:
      "std's math functions are the language's builtin primitives (the compiler's own lowering) — no package unit exports them as calls a census row would drive; the area states its absence until a family spells them as callable rows",
  },
  "tensor container read/write": {
    reason:
      "the tensor container's read/write rows state their absence this wave (the README's stated absences) — the container's record format rides the CRC and tag laws, not a timed kernel",
  },
};

/** Does the catalog name this unit (op-level or unit-level)? */
export function unitIsNamed(unit) {
  return KERNELS_ABSENCES[unit] !== undefined || UNIT_ABSENCES[unit] !== undefined;
}

/** Does the catalog name this op of this kernels unit? */
export function opIsNamed(unit, op) {
  const entry = KERNELS_ABSENCES[unit];
  return entry !== undefined && entry.ops.includes(op);
}
