// Wasm opcode bytes and the instruction-encoding picks (loadOp, storeOp, binOpOpcode).

import { IrBinOp, IrUnOp } from "../../ir.js";
import { ByteWriter } from "../encoder.js";
import { WasmVal } from "../../types.js";

// Wasm opcodes
export const OP_UNREACHABLE = 0x00;
export const OP_BLOCK = 0x02;
/** `ref.is_null`: 1 when the popped funcref is the null reference (reference-types proposal). */
export const OP_REF_IS_NULL = 0xd1;
export const OP_LOOP = 0x03;
export const OP_NOP = 0x01;
export const OP_IF = 0x04;
export const OP_ELSE = 0x05;
export const OP_END = 0x0b;
export const OP_BR = 0x0c;
export const OP_BR_IF = 0x0d;
/** `br_table vec(labelidx) labelidx`: the multi-target dispatch (the switch shape). */
export const OP_BR_TABLE = 0x0e;
export const OP_RETURN = 0x0f;
export const OP_CALL = 0x10;
/** `call_indirect typeidx tableidx`: dispatch through the funcref table. */
export const OP_CALL_INDIRECT = 0x11;
/** `return_call funcidx`: the tail-call proposal's direct form — the caller's frame does not survive the call. */
export const OP_RETURN_CALL = 0x12;
/** `return_call_indirect typeidx tableidx`: the tail-call proposal's table dispatch. */
export const OP_RETURN_CALL_INDIRECT = 0x13;
export const OP_DROP = 0x1a;
export const OP_SELECT = 0x1b;

/**
 * `throw tagidx` — the exception-handling proposal's raise: the tag's
 * parameters pop off the operand stack and the exception unwinds to the
 * innermost enclosing handler that names the tag. The unwind build's trap
 * path is exactly this: `__rho_trap` under `panic = "unwind"` throws the
 * trap tag (its six record words are the payload) instead of writing the
 * record and executing `unreachable`.
 */
export const OP_THROW = 0x08;
/**
 * `throw_ref` — rethrow the exnref operand: a landing pad's cleanup runs,
 * then hands the SAME exception back to the next enclosing handler.
 */
export const OP_THROW_REF = 0x0a;
/**
 * `try_table blocktype vec(catch)` — the proposal's handler region. The
 * catch clauses' labels resolve OUTSIDE the try_table itself: label 0 is
 * the block immediately enclosing it (verified against V8/wasmtime).
 */
export const OP_TRY_TABLE = 0x1f;
/** Catch clause kind byte: `catch tag label` — a typed catch delivering the tag's parameters. */
export const CATCH_CATCH = 0x00;
/** Catch clause kind byte: `catch_all_ref label` — the catch-everything clause delivering an exnref. */
export const CATCH_CATCH_ALL_REF = 0x03;

/** Reference type byte for the funcref table. */
export const REFTYPE_FUNCREF = 0x70;
/** The exception-handling proposal's `exnref` value type byte. */
export const REFTYPE_EXNREF = 0x69;

/** Offset of a closure object's funcref-table slot (after header + type tag). */
export const CLOSURE_FN_SLOT_OFFSET = 12;

export const OP_LOCAL_GET = 0x20;
export const OP_LOCAL_SET = 0x21;
export const OP_LOCAL_TEE = 0x22;
export const OP_GLOBAL_GET = 0x23;
export const OP_GLOBAL_SET = 0x24;
/** `table.get tableidx`: push the table element at the popped index (null when unset). */
export const OP_TABLE_GET = 0x25;

export const OP_I32_LOAD = 0x28;
export const OP_I64_LOAD = 0x29;
export const OP_F32_LOAD = 0x2a;
export const OP_F64_LOAD = 0x2b;
export const OP_I32_LOAD8_S = 0x2c;
export const OP_I32_LOAD8_U = 0x2d;
export const OP_I32_LOAD16_S = 0x2e;
export const OP_I32_LOAD16_U = 0x2f;

export const OP_I32_STORE = 0x36;
export const OP_I64_STORE = 0x37;
export const OP_F32_STORE = 0x38;
export const OP_F64_STORE = 0x39;
export const OP_I32_STORE8 = 0x3a;
export const OP_I32_STORE16 = 0x3b;

export const OP_MEMORY_SIZE = 0x3f;
export const OP_MEMORY_GROW = 0x40;

export const OP_I32_CONST = 0x41;
export const OP_I64_CONST = 0x42;
export const OP_F32_CONST = 0x43;
export const OP_F64_CONST = 0x44;

export const OP_I32_EQZ = 0x45;
export const OP_I32_EQ = 0x46;
export const OP_I32_NE = 0x47;
export const OP_I32_LT_S = 0x48;
export const OP_I32_GT_S = 0x4a;
export const OP_I32_GT_U = 0x4b;
export const OP_I32_LE_S = 0x4c;
/** `i32.le_u` — 0x4D, the unsigned twin of `le_s`. */
export const OP_I32_LE_U = 0x4d;
export const OP_I32_GE_S = 0x4e;
export const OP_I32_GE_U = 0x4f;

export const OP_I64_EQ = 0x51;
export const OP_I64_NE = 0x52;
export const OP_I64_LT_S = 0x53;
export const OP_I64_GT_S = 0x55;
export const OP_I64_LE_S = 0x57;
export const OP_I64_GE_S = 0x59;
/** The i64 unsigned-comparison twins: `lt_u` 0x54, `gt_u` 0x56, `le_u` 0x58, `ge_u` 0x5A. */
export const OP_I64_LT_U = 0x54;
export const OP_I64_GT_U = 0x56;
export const OP_I64_LE_U = 0x58;
export const OP_I64_GE_U = 0x5a;

export const OP_F32_EQ = 0x5b;
export const OP_F32_NE = 0x5c;
export const OP_F32_LT = 0x5d;
export const OP_F32_GT = 0x5e;
export const OP_F32_LE = 0x5f;
export const OP_F32_GE = 0x60;

export const OP_F64_EQ = 0x61;
export const OP_F64_NE = 0x62;
export const OP_F64_LT = 0x63;
export const OP_F64_GT = 0x64;
export const OP_F64_LE = 0x65;
export const OP_F64_GE = 0x66;

export const OP_I32_CLZ = 0x67;
/** `i32.ctz` (0x68) and `i32.popcnt` (0x69) — the bit-count twins of clz. */
export const OP_I32_CTZ = 0x68;
export const OP_I32_POPCNT = 0x69;
export const OP_I32_ADD = 0x6a;
export const OP_I32_SUB = 0x6b;
export const OP_I32_MUL = 0x6c;
export const OP_I32_DIV_S = 0x6d;
export const OP_I32_REM_S = 0x6f;
export const OP_I32_AND = 0x71;
export const OP_I32_SHL = 0x74;
export const OP_I32_SHR_S = 0x75;
/**
 * The sign-extension pair (0xC0/0xC1): one instruction in place of the
 * `i32.const N; shl; i32.const N; shr_s` pair spelling.
 * The i64 twins (`i64.extend8_s`/`i64.extend16_s`/`i64.extend32_s`,
 * the same bytes on an i64 word) have no production site in rho 0.1.x —
 * the narrow types are i32 words, so every signed narrow reduction runs on
 * i32.
 */
export const OP_I32_EXTEND8_S = 0xc0;
export const OP_I32_EXTEND16_S = 0xc1;
/** `i32.rotr` — 0x77 is `rotl`; the opposite-direction twin. */
export const OP_I32_ROTR = 0x78;

/** The i64 bit-count trio: clz 0x79, ctz 0x7a, popcnt 0x7b. */
export const OP_I64_CLZ = 0x79;
export const OP_I64_CTZ = 0x7a;
export const OP_I64_POPCNT = 0x7b;
export const OP_I64_ADD = 0x7c;
export const OP_I64_SUB = 0x7d;
export const OP_I64_MUL = 0x7e;
export const OP_I64_DIV_S = 0x7f;
export const OP_I64_REM_S = 0x81;
export const OP_I64_SHR_S = 0x87;

export const OP_F32_ABS = 0x8b;
export const OP_F32_NEG = 0x8c;
export const OP_F32_CEIL = 0x8d;
export const OP_F32_FLOOR = 0x8e;
export const OP_F32_TRUNC = 0x8f;
export const OP_F32_NEAREST = 0x90;
export const OP_F32_SQRT = 0x91;
export const OP_F32_ADD = 0x92;
export const OP_F32_SUB = 0x93;
export const OP_F32_MUL = 0x94;
export const OP_F32_DIV = 0x95;
export const OP_F32_MIN = 0x96;
export const OP_F32_MAX = 0x97;
export const OP_F32_COPYSIGN = 0x98;

export const OP_F64_ABS = 0x99;
export const OP_F64_NEG = 0x9a;
export const OP_F64_CEIL = 0x9b;
export const OP_F64_FLOOR = 0x9c;
export const OP_F64_TRUNC = 0x9d;
export const OP_F64_NEAREST = 0x9e;
export const OP_F64_SQRT = 0x9f;
export const OP_F64_ADD = 0xa0;
export const OP_F64_SUB = 0xa1;
export const OP_F64_MUL = 0xa2;
export const OP_F64_DIV = 0xa3;
export const OP_F64_MIN = 0xa4;
export const OP_F64_MAX = 0xa5;
export const OP_F64_COPYSIGN = 0xa6;

export const OP_I32_LT_U = 0x49;
export const OP_I32_DIV_U = 0x6e;
export const OP_I32_REM_U = 0x70;
export const OP_I32_OR = 0x72;
export const OP_I32_XOR = 0x73;
export const OP_I32_SHR_U = 0x76;
export const OP_I32_ROTL = 0x77;
export const OP_I64_EQZ = 0x50;
export const OP_I64_DIV_U = 0x80;
/** `i64.rem_u` — 0x81 is `rem_s`; the unsigned twin is 0x82. */
export const OP_I64_REM_U = 0x82;
export const OP_I64_AND = 0x83;
export const OP_I64_OR = 0x84;
export const OP_I64_XOR = 0x85;
export const OP_I64_SHL = 0x86;
export const OP_I64_SHR_U = 0x88;
/** `i64.rotl` (0x89) and `i64.rotr` (0x8a) — the i64 rotate pair. */
export const OP_I64_ROTL = 0x89;
export const OP_I64_ROTR = 0x8a;
export const OP_I32_WRAP_I64 = 0xa7;
export const OP_I64_EXTEND_I32_S = 0xac;
export const OP_I64_EXTEND_I32_U = 0xad;
export const OP_F32_CONVERT_I32_S = 0xb2;
/** `f32.convert_i32_u` — 0xB3: the unsigned conversion byte->f32 rides. */
export const OP_F32_CONVERT_I32_U = 0xb3;
export const OP_F32_CONVERT_I64_S = 0xb4;
/** `f32.convert_i64_u` — 0xB5: the unsigned conversion u64->f32 rides. */
export const OP_F32_CONVERT_I64_U = 0xb5;
export const OP_F32_DEMOTE_F64 = 0xb6;
export const OP_F64_CONVERT_I32_S = 0xb7;
/** `f64.convert_i32_u` — 0xB8: the unsigned conversion byte->f64 rides. */
export const OP_F64_CONVERT_I32_U = 0xb8;
export const OP_F64_CONVERT_I64_S = 0xb9;
/** `f64.convert_i64_u` — 0xBA: the unsigned conversion u64->f64 rides. */
export const OP_F64_CONVERT_I64_U = 0xba;
export const OP_F64_PROMOTE_F32 = 0xbb;
export const OP_I64_REINTERPRET_F64 = 0xbd;
export const OP_I32_REINTERPRET_F32 = 0xbc;
export const OP_F32_REINTERPRET_I32 = 0xbe;
export const OP_F64_REINTERPRET_I64 = 0xbf;

// `0xFC`-prefixed opcodes: the saturating truncations of the non-trapping
// float-to-int conversion proposal, plus the bulk-memory `memory.copy` and
// `memory.fill`. The sub-opcode follows as a u32 immediate, then the memory
// index byte(s).
export const OP_PREFIX_0FC = 0xfc;
export const SUB_I32_TRUNC_SAT_F32_S = 0x00;
export const SUB_I32_TRUNC_SAT_F64_S = 0x02;
export const SUB_I64_TRUNC_SAT_F32_S = 0x04;
export const SUB_I64_TRUNC_SAT_F64_S = 0x06;
/** The unsigned saturating twins (0x01/0x03): the float->u32 clamp lands on
 * 0..4294967295 — `3e9 as u32` is 3000000000, not the signed saturate 2^31-1.
 * The i64 pair (0x05/0x07) is the float->u64 row: 0..2^64-1, NaN -> 0. */
export const SUB_I32_TRUNC_SAT_F32_U = 0x01;
export const SUB_I32_TRUNC_SAT_F64_U = 0x03;
export const SUB_I64_TRUNC_SAT_F32_U = 0x05;
export const SUB_I64_TRUNC_SAT_F64_U = 0x07;
export const SUB_MEMORY_COPY = 0x0a;
export const SUB_MEMORY_FILL = 0x0b;

// `0xFD`-prefixed opcodes: the fixed-width SIMD proposal's 128-bit space. The
// sub-opcode follows as a u32 immediate; lane instructions take one more u32
// (the lane index), memory forms take a memarg (align, offset). Every number
// below is validated against the engines the tests run on (Node/V8 and
// wasmtime) by the compiler suite's SIMD module checks.
export const OP_PREFIX_0FD = 0xfd;
export const SUB_V128_LOAD = 0;
/** The extended loads: an 8-byte window sign/zero-extended into the wide lanes. */
export const SUB_V128_LOAD8X8_S = 1;
export const SUB_V128_LOAD8X8_U = 2;
export const SUB_V128_LOAD16X4_S = 3;
export const SUB_V128_LOAD16X4_U = 4;
export const SUB_V128_LOAD32X2_S = 5;
export const SUB_V128_LOAD32X2_U = 6;
export const SUB_V128_STORE = 11;
/**
 * `v128.const 16 bytes`: a literal vector. The constant splat shape emits
 * this one instruction in place of the scalar const push plus the splat op —
 * the sixteen payload bytes are the lane value replicated (little-endian)
 * across the vector's lanes.
 */
export const SUB_V128_CONST = 12;
export const SUB_I8X16_SHUFFLE = 13;
export const SUB_I8X16_SWIZZLE = 14;
export const SUB_F32X4_DEMOTE_F64X2_ZERO = 94;
export const SUB_F64X2_PROMOTE_LOW_F32X4 = 95;
export const SUB_I8X16_SPLAT = 15;
export const SUB_I16X8_SPLAT = 16;
export const SUB_I32X4_SPLAT = 17;
export const SUB_I64X2_SPLAT = 18;
export const SUB_F32X4_SPLAT = 19;
export const SUB_F64X2_SPLAT = 20;
export const SUB_I8X16_EXTRACT_LANE_S = 21;
export const SUB_I8X16_EXTRACT_LANE_U = 22;
export const SUB_I8X16_REPLACE_LANE = 23;
export const SUB_I16X8_EXTRACT_LANE_S = 24;
export const SUB_I16X8_EXTRACT_LANE_U = 25;
export const SUB_I16X8_REPLACE_LANE = 26;
export const SUB_I32X4_EXTRACT_LANE = 27;
export const SUB_I32X4_REPLACE_LANE = 28;
export const SUB_I64X2_EXTRACT_LANE = 29;
export const SUB_I64X2_REPLACE_LANE = 30;
export const SUB_F32X4_EXTRACT_LANE = 31;
export const SUB_F32X4_REPLACE_LANE = 32;
export const SUB_F64X2_EXTRACT_LANE = 33;
export const SUB_F64X2_REPLACE_LANE = 34;
export const SUB_I8X16_EQ = 35;
export const SUB_I8X16_NE = 36;
export const SUB_I8X16_LT_S = 37;
export const SUB_I8X16_LT_U = 38;
export const SUB_I8X16_GT_S = 39;
export const SUB_I8X16_GT_U = 40;
export const SUB_I8X16_LE_S = 41;
export const SUB_I8X16_LE_U = 42;
export const SUB_I8X16_GE_S = 43;
export const SUB_I8X16_GE_U = 44;
export const SUB_I16X8_EQ = 45;
export const SUB_I16X8_NE = 46;
export const SUB_I16X8_LT_S = 47;
export const SUB_I16X8_LT_U = 48;
export const SUB_I16X8_GT_S = 49;
export const SUB_I16X8_GT_U = 50;
export const SUB_I16X8_LE_S = 51;
export const SUB_I16X8_LE_U = 52;
export const SUB_I16X8_GE_S = 53;
export const SUB_I16X8_GE_U = 54;
export const SUB_I32X4_EQ = 55;
export const SUB_I32X4_NE = 56;
export const SUB_I32X4_LT_S = 57;
export const SUB_I32X4_LT_U = 58;
export const SUB_I32X4_GT_S = 59;
export const SUB_I32X4_GT_U = 60;
export const SUB_I32X4_LE_S = 61;
export const SUB_I32X4_LE_U = 62;
export const SUB_I32X4_GE_S = 63;
export const SUB_I32X4_GE_U = 64;
export const SUB_F32X4_EQ = 65;
export const SUB_F32X4_NE = 66;
export const SUB_F32X4_LT = 67;
export const SUB_F32X4_GT = 68;
export const SUB_F32X4_LE = 69;
export const SUB_F32X4_GE = 70;
export const SUB_F64X2_EQ = 71;
export const SUB_F64X2_NE = 72;
export const SUB_F64X2_LT = 73;
export const SUB_F64X2_GT = 74;
export const SUB_F64X2_LE = 75;
export const SUB_F64X2_GE = 76;
export const SUB_V128_AND = 78;
export const SUB_V128_OR = 80;
export const SUB_V128_XOR = 81;
export const SUB_V128_BITSELECT = 82;
export const SUB_I8X16_NARROW_I16X8_S = 101;
export const SUB_I8X16_NARROW_I16X8_U = 102;
export const SUB_F32X4_CEIL = 103;
export const SUB_F32X4_FLOOR = 104;
export const SUB_F32X4_TRUNC = 105;
export const SUB_F32X4_NEAREST = 106;
export const SUB_I8X16_SHL = 107;
export const SUB_I8X16_SHR_S = 108;
export const SUB_I8X16_SHR_U = 109;
export const SUB_I8X16_ADD = 110;
export const SUB_I8X16_ADD_SAT_S = 111;
export const SUB_I8X16_ADD_SAT_U = 112;
export const SUB_I8X16_SUB = 113;
export const SUB_I8X16_SUB_SAT_S = 114;
export const SUB_I8X16_SUB_SAT_U = 115;
export const SUB_I8X16_MIN_S = 118;
export const SUB_I8X16_MIN_U = 119;
export const SUB_I8X16_MAX_S = 120;
export const SUB_I8X16_MAX_U = 121;
export const SUB_F64X2_CEIL = 116;
export const SUB_F64X2_FLOOR = 117;
export const SUB_F64X2_TRUNC = 122;
export const SUB_I8X16_AVGR_U = 123;
export const SUB_I8X16_POPCNT = 98;
export const SUB_I16X8_EXTADD_PAIRWISE_I8X16_S = 124;
export const SUB_I16X8_EXTADD_PAIRWISE_I8X16_U = 125;
export const SUB_I16X8_ABS = 128;
export const SUB_I16X8_Q15MULR_SAT_S = 130;
export const SUB_I16X8_NARROW_I32X4_S = 133;
export const SUB_I16X8_NARROW_I32X4_U = 134;
export const SUB_I16X8_EXTEND_LOW_I8X16_S = 135;
export const SUB_I16X8_EXTEND_HIGH_I8X16_S = 136;
export const SUB_I16X8_EXTEND_LOW_I8X16_U = 137;
export const SUB_I16X8_EXTEND_HIGH_I8X16_U = 138;
export const SUB_I16X8_SHL = 139;
export const SUB_I16X8_SHR_S = 140;
export const SUB_I16X8_SHR_U = 141;
export const SUB_I16X8_ADD = 142;
export const SUB_I16X8_ADD_SAT_S = 143;
export const SUB_I16X8_ADD_SAT_U = 144;
export const SUB_I16X8_SUB = 145;
export const SUB_I16X8_SUB_SAT_S = 146;
export const SUB_I16X8_SUB_SAT_U = 147;
export const SUB_F64X2_NEAREST = 148;
export const SUB_I16X8_MUL = 149;
export const SUB_I16X8_MIN_S = 150;
export const SUB_I16X8_MIN_U = 151;
export const SUB_I16X8_MAX_S = 152;
export const SUB_I16X8_MAX_U = 153;
export const SUB_I16X8_AVGR_U = 155;
export const SUB_I32X4_EXTEND_LOW_I16X8_S = 167;
export const SUB_I32X4_EXTEND_HIGH_I16X8_S = 168;
export const SUB_I32X4_SHL = 171;
export const SUB_I32X4_SHR_S = 172;
export const SUB_I32X4_SHR_U = 173;
export const SUB_I32X4_ADD = 174;
export const SUB_I32X4_SUB = 177;
export const SUB_I32X4_MUL = 181;
export const SUB_I32X4_MIN_S = 182;
export const SUB_I32X4_MIN_U = 183;
export const SUB_I32X4_MAX_S = 184;
export const SUB_I32X4_MAX_U = 185;
export const SUB_I32X4_DOT_I16X8_S = 186;
export const SUB_I64X2_SHL = 203;
export const SUB_I64X2_SHR_S = 204;
export const SUB_I64X2_SHR_U = 205;
export const SUB_I64X2_ADD = 206;
export const SUB_I64X2_SUB = 209;
export const SUB_I64X2_MUL = 213;
export const SUB_I64X2_EQ = 214;
export const SUB_I64X2_NE = 215;
export const SUB_I64X2_LT_S = 216;
export const SUB_I64X2_GT_S = 217;
export const SUB_I64X2_LE_S = 218;
export const SUB_I64X2_GE_S = 219;
export const SUB_F32X4_ABS = 224;
export const SUB_F32X4_NEG = 225;
export const SUB_F32X4_SQRT = 227;
export const SUB_F32X4_ADD = 228;
export const SUB_F32X4_SUB = 229;
export const SUB_F32X4_MUL = 230;
export const SUB_F32X4_DIV = 231;
export const SUB_F32X4_MIN = 232;
export const SUB_F32X4_MAX = 233;
export const SUB_F64X2_ABS = 236;
export const SUB_F64X2_NEG = 237;
export const SUB_F64X2_SQRT = 239;
export const SUB_F64X2_ADD = 240;
export const SUB_F64X2_SUB = 241;
export const SUB_F64X2_MUL = 242;
export const SUB_F64X2_DIV = 243;
export const SUB_F64X2_MIN = 244;
export const SUB_F64X2_MAX = 245;
export const SUB_I32X4_TRUNC_SAT_F32X4_S = 248;
export const SUB_I32X4_TRUNC_SAT_F32X4_U = 249;
export const SUB_F32X4_CONVERT_I32X4_S = 250;
export const SUB_F32X4_CONVERT_I32X4_U = 251;
export const SUB_I32X4_TRUNC_SAT_F64X2_S_ZERO = 252;
export const SUB_I32X4_TRUNC_SAT_F64X2_U_ZERO = 253;
export const SUB_F64X2_CONVERT_LOW_I32X4_S = 254;
export const SUB_F64X2_CONVERT_LOW_I32X4_U = 255;

// `0xFE`-prefixed opcodes: the threads proposal's atomic memory access space.
// The sub-opcode follows as a u32 immediate; the wait/notify/rmw/load/store
// forms take a memarg (align, offset) exactly like the plain loads and
// stores, and `atomic.fence` takes one reserved zero byte instead. Every
// number below was validated against a real engine by the threads lane's
// probe (V8 accepts each shape; the opcode scan in the probe record pinned
// the encodings, several of which sit at non-obvious numbers — notify at
// 0x00, the waits at 0x01/0x02, the fence at 0x03 with the reserved byte,
// and the cmpxchg family at 0x48, not adjacent to the rmw families it
// mirrors).
export const OP_PREFIX_0FE = 0xfe;
export const SUB_ATOMIC_NOTIFY = 0x00; // (count i32, addr i32) -> i32 — addr pushed first
export const SUB_ATOMIC_WAIT32 = 0x01; // (addr, expected i32, timeout i64) -> i32
export const SUB_ATOMIC_WAIT64 = 0x02; // (addr, expected i64, timeout i64) -> i32
export const SUB_ATOMIC_FENCE = 0x03; // one reserved zero byte, no memarg
export const SUB_ATOMIC_I32_LOAD = 0x10;
export const SUB_ATOMIC_I64_LOAD = 0x11;
export const SUB_ATOMIC_I32_LOAD8_U = 0x12;
export const SUB_ATOMIC_I32_LOAD16_U = 0x13;
export const SUB_ATOMIC_I32_STORE = 0x17;
export const SUB_ATOMIC_I64_STORE = 0x18;
export const SUB_ATOMIC_I32_STORE8 = 0x19;
export const SUB_ATOMIC_I32_STORE16 = 0x1a;
export const SUB_ATOMIC_I32_RMW_ADD = 0x1e;
export const SUB_ATOMIC_I64_RMW_ADD = 0x1f;
// The rest of the rmw family (the atomic additions): each operator
// occupies a 7-opcode run (full i32, full i64, then the five sub-width
// forms the emitter never writes — the narrow types are i32 words and the
// shared region's cells are program-laid-out full words), so the full-width
// forms sit at the run heads: sub 0x25/0x26, and 0x2c/0x2d, or 0x33/0x34,
// xor 0x3a/0x3b, xchg 0x41/0x42 — xchg the run just before cmpxchg's 0x48.
export const SUB_ATOMIC_I32_RMW_SUB = 0x25;
export const SUB_ATOMIC_I64_RMW_SUB = 0x26;
export const SUB_ATOMIC_I32_RMW_AND = 0x2c;
export const SUB_ATOMIC_I64_RMW_AND = 0x2d;
export const SUB_ATOMIC_I32_RMW_OR = 0x33;
export const SUB_ATOMIC_I64_RMW_OR = 0x34;
export const SUB_ATOMIC_I32_RMW_XOR = 0x3a;
export const SUB_ATOMIC_I64_RMW_XOR = 0x3b;
export const SUB_ATOMIC_I32_RMW_XCHG = 0x41;
export const SUB_ATOMIC_I64_RMW_XCHG = 0x42;
export const SUB_ATOMIC_I32_RMW_CMPXCHG = 0x48;
export const SUB_ATOMIC_I64_RMW_CMPXCHG = 0x49;

/**
 * The v128 binop encoding per SIMD operator. The IR's v128 binops spell the
 * lane family in the operator name (`f32x4_add`, `i32x4_and`, ...), so the
 * (op, wasm) pair stays self-describing; the bit ops map to the lane-blind
 * v128.and/or/xor instructions. The shifts' count rides an i32 operand; the
 * compares answer the lane masks; the narrow ops read two source vectors.
 * Undefined for any other operator (never lowered at the v128 width).
 */
const SIMD_BIN_ENC: ReadonlyMap<string, number> = new Map([
  ["f32x4_add", SUB_F32X4_ADD], ["f32x4_sub", SUB_F32X4_SUB], ["f32x4_mul", SUB_F32X4_MUL],
  ["f32x4_div", SUB_F32X4_DIV], ["f32x4_min", SUB_F32X4_MIN], ["f32x4_max", SUB_F32X4_MAX],
  ["f32x4_eq", SUB_F32X4_EQ], ["f32x4_ne", SUB_F32X4_NE], ["f32x4_lt", SUB_F32X4_LT],
  ["f32x4_gt", SUB_F32X4_GT], ["f32x4_le", SUB_F32X4_LE], ["f32x4_ge", SUB_F32X4_GE],
  ["f64x2_add", SUB_F64X2_ADD], ["f64x2_sub", SUB_F64X2_SUB], ["f64x2_mul", SUB_F64X2_MUL],
  ["f64x2_div", SUB_F64X2_DIV], ["f64x2_min", SUB_F64X2_MIN], ["f64x2_max", SUB_F64X2_MAX],
  ["f64x2_eq", SUB_F64X2_EQ], ["f64x2_ne", SUB_F64X2_NE], ["f64x2_lt", SUB_F64X2_LT],
  ["f64x2_gt", SUB_F64X2_GT], ["f64x2_le", SUB_F64X2_LE], ["f64x2_ge", SUB_F64X2_GE],
  ["i32x4_add", SUB_I32X4_ADD], ["i32x4_sub", SUB_I32X4_SUB], ["i32x4_mul", SUB_I32X4_MUL],
  ["i32x4_and", SUB_V128_AND], ["i32x4_or", SUB_V128_OR], ["i32x4_xor", SUB_V128_XOR],
  ["i32x4_shl", SUB_I32X4_SHL], ["i32x4_shr_s", SUB_I32X4_SHR_S], ["i32x4_shr_u", SUB_I32X4_SHR_U],
  ["i32x4_min_s", SUB_I32X4_MIN_S], ["i32x4_min_u", SUB_I32X4_MIN_U],
  ["i32x4_max_s", SUB_I32X4_MAX_S], ["i32x4_max_u", SUB_I32X4_MAX_U],
  ["i32x4_eq", SUB_I32X4_EQ], ["i32x4_ne", SUB_I32X4_NE], ["i32x4_lt_s", SUB_I32X4_LT_S],
  ["i32x4_lt_u", SUB_I32X4_LT_U], ["i32x4_gt_s", SUB_I32X4_GT_S], ["i32x4_gt_u", SUB_I32X4_GT_U],
  ["i32x4_le_s", SUB_I32X4_LE_S], ["i32x4_le_u", SUB_I32X4_LE_U], ["i32x4_ge_s", SUB_I32X4_GE_S],
  ["i32x4_ge_u", SUB_I32X4_GE_U], ["i32x4_dot_i16x8_s", SUB_I32X4_DOT_I16X8_S],
  ["i64x2_add", SUB_I64X2_ADD], ["i64x2_sub", SUB_I64X2_SUB], ["i64x2_mul", SUB_I64X2_MUL],
  ["i64x2_and", SUB_V128_AND], ["i64x2_or", SUB_V128_OR], ["i64x2_xor", SUB_V128_XOR],
  ["i64x2_shl", SUB_I64X2_SHL], ["i64x2_shr_s", SUB_I64X2_SHR_S], ["i64x2_shr_u", SUB_I64X2_SHR_U],
  ["i64x2_eq", SUB_I64X2_EQ], ["i64x2_ne", SUB_I64X2_NE], ["i64x2_lt_s", SUB_I64X2_LT_S],
  ["i64x2_gt_s", SUB_I64X2_GT_S], ["i64x2_le_s", SUB_I64X2_LE_S], ["i64x2_ge_s", SUB_I64X2_GE_S],
  ["i16x8_add", SUB_I16X8_ADD], ["i16x8_sub", SUB_I16X8_SUB], ["i16x8_mul", SUB_I16X8_MUL],
  ["i16x8_add_sat_s", SUB_I16X8_ADD_SAT_S], ["i16x8_add_sat_u", SUB_I16X8_ADD_SAT_U],
  ["i16x8_sub_sat_s", SUB_I16X8_SUB_SAT_S], ["i16x8_sub_sat_u", SUB_I16X8_SUB_SAT_U],
  ["i16x8_min_s", SUB_I16X8_MIN_S], ["i16x8_min_u", SUB_I16X8_MIN_U],
  ["i16x8_max_s", SUB_I16X8_MAX_S], ["i16x8_max_u", SUB_I16X8_MAX_U],
  ["i16x8_q15mulr_sat_s", SUB_I16X8_Q15MULR_SAT_S], ["i16x8_avgr_u", SUB_I16X8_AVGR_U],
  ["i16x8_shl", SUB_I16X8_SHL], ["i16x8_shr_s", SUB_I16X8_SHR_S], ["i16x8_shr_u", SUB_I16X8_SHR_U],
  ["i16x8_narrow_i32x4_s", SUB_I16X8_NARROW_I32X4_S], ["i16x8_narrow_i32x4_u", SUB_I16X8_NARROW_I32X4_U],
  ["i16x8_eq", SUB_I16X8_EQ], ["i16x8_ne", SUB_I16X8_NE], ["i16x8_lt_s", SUB_I16X8_LT_S],
  ["i16x8_lt_u", SUB_I16X8_LT_U], ["i16x8_gt_s", SUB_I16X8_GT_S], ["i16x8_gt_u", SUB_I16X8_GT_U],
  ["i16x8_le_s", SUB_I16X8_LE_S], ["i16x8_le_u", SUB_I16X8_LE_U], ["i16x8_ge_s", SUB_I16X8_GE_S],
  ["i16x8_ge_u", SUB_I16X8_GE_U],
  ["i8x16_add", SUB_I8X16_ADD], ["i8x16_sub", SUB_I8X16_SUB],
  ["i8x16_add_sat_s", SUB_I8X16_ADD_SAT_S], ["i8x16_add_sat_u", SUB_I8X16_ADD_SAT_U],
  ["i8x16_sub_sat_s", SUB_I8X16_SUB_SAT_S], ["i8x16_sub_sat_u", SUB_I8X16_SUB_SAT_U],
  ["i8x16_min_s", SUB_I8X16_MIN_S], ["i8x16_min_u", SUB_I8X16_MIN_U],
  ["i8x16_max_s", SUB_I8X16_MAX_S], ["i8x16_max_u", SUB_I8X16_MAX_U],
  ["i8x16_avgr_u", SUB_I8X16_AVGR_U], ["i8x16_swizzle", SUB_I8X16_SWIZZLE],
  ["i8x16_narrow_i16x8_s", SUB_I8X16_NARROW_I16X8_S], ["i8x16_narrow_i16x8_u", SUB_I8X16_NARROW_I16X8_U],
  ["i8x16_shl", SUB_I8X16_SHL], ["i8x16_shr_s", SUB_I8X16_SHR_S], ["i8x16_shr_u", SUB_I8X16_SHR_U],
  ["i8x16_eq", SUB_I8X16_EQ], ["i8x16_ne", SUB_I8X16_NE], ["i8x16_lt_s", SUB_I8X16_LT_S],
  ["i8x16_lt_u", SUB_I8X16_LT_U], ["i8x16_gt_s", SUB_I8X16_GT_S], ["i8x16_gt_u", SUB_I8X16_GT_U],
  ["i8x16_le_s", SUB_I8X16_LE_S], ["i8x16_le_u", SUB_I8X16_LE_U], ["i8x16_ge_s", SUB_I8X16_GE_S],
  ["i8x16_ge_u", SUB_I8X16_GE_U],
]);

export function simdBinOpEnc(op: IrBinOp): { prefix: number; sub: number } | undefined {
  const sub = SIMD_BIN_ENC.get(op);
  return sub === undefined ? undefined : { prefix: OP_PREFIX_0FD, sub };
}

/**
 * The v128 unop sub-opcode per SIMD operator: the family-spelled abs/neg/
 * sqrt/rounding names, the trunc_sat/convert pairs, the demote/promote
 * pair, i8x16.popcnt and the i16x8 extends — plus the pre-family plain
 * `abs`/`neg`/`sqrt` spellings, which stay the f32x4 readings.
 */
const SIMD_UN_ENC: ReadonlyMap<string, number> = new Map([
  ["f32x4_abs", SUB_F32X4_ABS], ["f32x4_neg", SUB_F32X4_NEG], ["f32x4_sqrt", SUB_F32X4_SQRT],
  ["f32x4_ceil", SUB_F32X4_CEIL], ["f32x4_floor", SUB_F32X4_FLOOR], ["f32x4_trunc", SUB_F32X4_TRUNC],
  ["f32x4_nearest", SUB_F32X4_NEAREST],
  ["f64x2_abs", SUB_F64X2_ABS], ["f64x2_neg", SUB_F64X2_NEG], ["f64x2_sqrt", SUB_F64X2_SQRT],
  ["f64x2_ceil", SUB_F64X2_CEIL], ["f64x2_floor", SUB_F64X2_FLOOR], ["f64x2_trunc", SUB_F64X2_TRUNC],
  ["f64x2_nearest", SUB_F64X2_NEAREST],
  ["i8x16_popcnt", SUB_I8X16_POPCNT],
  ["i16x8_extend_low_i8x16_s", SUB_I16X8_EXTEND_LOW_I8X16_S], ["i16x8_extend_high_i8x16_s", SUB_I16X8_EXTEND_HIGH_I8X16_S],
  ["i16x8_extend_low_i8x16_u", SUB_I16X8_EXTEND_LOW_I8X16_U], ["i16x8_extend_high_i8x16_u", SUB_I16X8_EXTEND_HIGH_I8X16_U],
  ["i32x4_trunc_sat_f32x4_s", SUB_I32X4_TRUNC_SAT_F32X4_S], ["i32x4_trunc_sat_f32x4_u", SUB_I32X4_TRUNC_SAT_F32X4_U],
  ["i32x4_trunc_sat_f64x2_s_zero", SUB_I32X4_TRUNC_SAT_F64X2_S_ZERO], ["i32x4_trunc_sat_f64x2_u_zero", SUB_I32X4_TRUNC_SAT_F64X2_U_ZERO],
  ["f32x4_convert_i32x4_s", SUB_F32X4_CONVERT_I32X4_S], ["f32x4_convert_i32x4_u", SUB_F32X4_CONVERT_I32X4_U],
  ["f32x4_demote_f64x2_zero", SUB_F32X4_DEMOTE_F64X2_ZERO],
  ["f64x2_convert_low_i32x4_s", SUB_F64X2_CONVERT_LOW_I32X4_S], ["f64x2_convert_low_i32x4_u", SUB_F64X2_CONVERT_LOW_I32X4_U],
  ["f64x2_promote_low_f32x4", SUB_F64X2_PROMOTE_LOW_F32X4],
  // The pre-family spellings: plain abs/neg/sqrt over v128 mean f32x4.
  ["abs", SUB_F32X4_ABS], ["neg", SUB_F32X4_NEG], ["sqrt", SUB_F32X4_SQRT],
]);

export function simdUnOpEnc(op: IrUnOp): { prefix: number; sub: number } | undefined {
  const sub = SIMD_UN_ENC.get(op);
  return sub === undefined ? undefined : { prefix: OP_PREFIX_0FD, sub };
}

/** The extract/replace lane instruction per family (and the extract's
 * signedness on i8x16/i16x8). */
export function simdLaneOpEnc(
  lanes: string,
  replace: boolean,
  ext?: "s" | "u",
): { prefix: number; sub: number } {
  if (replace) {
    const sub =
      lanes === "f32x4" ? SUB_F32X4_REPLACE_LANE
        : lanes === "f64x2" ? SUB_F64X2_REPLACE_LANE
          : lanes === "i64x2" ? SUB_I64X2_REPLACE_LANE
            : lanes === "i16x8" ? SUB_I16X8_REPLACE_LANE
              : lanes === "i8x16" ? SUB_I8X16_REPLACE_LANE
                : SUB_I32X4_REPLACE_LANE;
    return { prefix: OP_PREFIX_0FD, sub };
  }
  const sub =
    lanes === "f32x4" ? SUB_F32X4_EXTRACT_LANE
      : lanes === "f64x2" ? SUB_F64X2_EXTRACT_LANE
        : lanes === "i64x2" ? SUB_I64X2_EXTRACT_LANE
          : lanes === "i16x8" ? (ext === "u" ? SUB_I16X8_EXTRACT_LANE_U : SUB_I16X8_EXTRACT_LANE_S)
            : lanes === "i8x16" ? (ext === "u" ? SUB_I8X16_EXTRACT_LANE_U : SUB_I8X16_EXTRACT_LANE_S)
              : SUB_I32X4_EXTRACT_LANE;
  return { prefix: OP_PREFIX_0FD, sub };
}

/** The splat instruction per family. */
export function simdSplatEnc(lanes: string): { prefix: number; sub: number } {
  const sub =
    lanes === "f32x4" ? SUB_F32X4_SPLAT
      : lanes === "f64x2" ? SUB_F64X2_SPLAT
        : lanes === "i64x2" ? SUB_I64X2_SPLAT
          : lanes === "i16x8" ? SUB_I16X8_SPLAT
            : lanes === "i8x16" ? SUB_I8X16_SPLAT
              : SUB_I32X4_SPLAT;
  return { prefix: OP_PREFIX_0FD, sub };
}

/**
 * Bulk-memory crossover points, in bytes. V8 lowers `memory.fill`/`memory.copy`
 * to builtin calls whose fixed cost exceeds a handful of inlined loop
 * iterations, so runtime paths branch: tight loop for small sizes, one bulk
 * instruction above the threshold. Measured on Node 24 / wasmtime 40, arm64.
 */
export const RT_BULK_FILL_MIN = 256;
export const RT_BULK_COPY_MIN = 16;

export const BLOCK_VOID = 0x40;

export function loadOp(wasm: WasmVal): { op: number; align: number } {
  switch (wasm) {
    case "i32":
      return { op: OP_I32_LOAD, align: 2 };
    case "i64":
      return { op: OP_I64_LOAD, align: 3 };
    case "f32":
      return { op: OP_F32_LOAD, align: 2 };
    case "f64":
      return { op: OP_F64_LOAD, align: 3 };
    // v128 values never load through the scalar slot law; the field and
    // placement paths take `emitMemLoad`, the SIMD window loads their own.
    case "v128":
      throw new Error("internal: no scalar load for v128");
  }
}

export function storeOp(wasm: WasmVal): { op: number; align: number } {
  switch (wasm) {
    case "i32":
      return { op: OP_I32_STORE, align: 2 };
    case "i64":
      return { op: OP_I64_STORE, align: 3 };
    case "f32":
      return { op: OP_F32_STORE, align: 2 };
    case "f64":
      return { op: OP_F64_STORE, align: 3 };
    case "v128":
      throw new Error("internal: no scalar store for v128");
  }
}

/**
 * Emit one whole memory load of `wasm` width at `offset` — the scalar slot
 * ops through `loadOp`, a v128 width through the prefixed SIMD form
 * (`v128.load`, 0xFD 0, natural-width alignment hint). The address sits on
 * the stack; the loaded value is the answer. The memarg alignment is an
 * optimization HINT — wasm keeps a misaligned access well defined — so a
 * vector member in an object whose base is only 8-aligned (the class
 * allocator's floor) stays sound.
 */
export function emitMemLoad(w: ByteWriter, wasm: WasmVal, offset: number): void {
  if (wasm === "v128") {
    w.byte(OP_PREFIX_0FD).u32(SUB_V128_LOAD).u32(4).u32(offset >>> 0);
    return;
  }
  const ld = loadOp(wasm);
  w.byte(ld.op).u32(ld.align).u32(offset >>> 0);
}

/** The store twin of `emitMemLoad` (`v128.store`, 0xFD 11, for a v128 width). */
export function emitMemStore(w: ByteWriter, wasm: WasmVal, offset: number): void {
  if (wasm === "v128") {
    w.byte(OP_PREFIX_0FD).u32(SUB_V128_STORE).u32(4).u32(offset >>> 0);
    return;
  }
  const st = storeOp(wasm);
  w.byte(st.op).u32(st.align).u32(offset >>> 0);
}

export function binOpOpcode(op: IrBinOp, wasm: WasmVal): number {
  if (wasm === "i32") {
    switch (op) {
      case "add": return OP_I32_ADD;
      case "sub": return OP_I32_SUB;
      case "mul": return OP_I32_MUL;
      case "div": return OP_I32_DIV_S;
      case "rem": return OP_I32_REM_S;
      case "and": return OP_I32_AND;
      case "or": return OP_I32_OR;
      case "xor": return OP_I32_XOR;
      case "shl": return OP_I32_SHL;
      case "shr_s": return OP_I32_SHR_S;
      case "shr_u": return OP_I32_SHR_U;
      case "rotl": return OP_I32_ROTL;
      case "rotr": return OP_I32_ROTR;
      case "udiv": return OP_I32_DIV_U;
      case "urem": return OP_I32_REM_U;
      case "eq": return OP_I32_EQ;
      case "ne": return OP_I32_NE;
      case "lt": return OP_I32_LT_S;
      case "le": return OP_I32_LE_S;
      case "gt": return OP_I32_GT_S;
      case "ge": return OP_I32_GE_S;
      case "lt_u": return OP_I32_LT_U;
      case "le_u": return OP_I32_LE_U;
      case "gt_u": return OP_I32_GT_U;
      case "ge_u": return OP_I32_GE_U;
      default: return OP_UNREACHABLE; // unreachable (typechecked): float-only operators
    }
  }
  if (wasm === "i64") {
    switch (op) {
      case "add": return OP_I64_ADD;
      case "sub": return OP_I64_SUB;
      case "mul": return OP_I64_MUL;
      case "div": return OP_I64_DIV_S;
      case "rem": return OP_I64_REM_S;
      case "and": return OP_I64_AND;
      case "or": return OP_I64_OR;
      case "xor": return OP_I64_XOR;
      case "shl": return OP_I64_SHL;
      case "shr_s": return OP_I64_SHR_S;
      case "shr_u": return OP_I64_SHR_U;
      case "rotl": return OP_I64_ROTL;
      case "rotr": return OP_I64_ROTR;
      case "udiv": return OP_I64_DIV_U;
      case "urem": return OP_I64_REM_U;
      case "eq": return OP_I64_EQ;
      case "ne": return OP_I64_NE;
      case "lt": return OP_I64_LT_S;
      case "le": return OP_I64_LE_S;
      case "gt": return OP_I64_GT_S;
      case "ge": return OP_I64_GE_S;
      case "lt_u": return OP_I64_LT_U;
      case "le_u": return OP_I64_LE_U;
      case "gt_u": return OP_I64_GT_U;
      case "ge_u": return OP_I64_GE_U;
      default: return OP_UNREACHABLE; // unreachable (typechecked): float-only operators
    }
  }
  if (wasm === "f32") {
    switch (op) {
      case "add": return OP_F32_ADD;
      case "sub": return OP_F32_SUB;
      case "mul": return OP_F32_MUL;
      case "div": return OP_F32_DIV;
      case "rem": return OP_F32_DIV; // unreachable (typechecked)
      case "fmin": return OP_F32_MIN;
      case "fmax": return OP_F32_MAX;
      case "copysign": return OP_F32_COPYSIGN;
      case "eq": return OP_F32_EQ;
      case "ne": return OP_F32_NE;
      case "lt": return OP_F32_LT;
      case "le": return OP_F32_LE;
      case "gt": return OP_F32_GT;
      case "ge": return OP_F32_GE;
      default: return OP_UNREACHABLE; // unreachable (typechecked): integer-only operators
    }
  }
  switch (op) {
    case "add": return OP_F64_ADD;
    case "sub": return OP_F64_SUB;
    case "mul": return OP_F64_MUL;
    case "div": return OP_F64_DIV;
    case "rem": return OP_F64_DIV; // unreachable (typechecked)
    case "fmin": return OP_F64_MIN;
    case "fmax": return OP_F64_MAX;
    case "copysign": return OP_F64_COPYSIGN;
    case "eq": return OP_F64_EQ;
    case "ne": return OP_F64_NE;
    case "lt": return OP_F64_LT;
    case "le": return OP_F64_LE;
    case "gt": return OP_F64_GT;
    case "ge": return OP_F64_GE;
    default: return OP_UNREACHABLE; // unreachable (typechecked): integer-only operators
  }
}
