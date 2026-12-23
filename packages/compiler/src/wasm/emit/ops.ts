// Wasm opcode bytes and the instruction-encoding picks (loadOp, storeOp, binOpOpcode), moved verbatim from wasm/emit.ts.

import { IrBinOp } from "../../ir.js";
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

/** Reference type byte for the funcref table. */
export const REFTYPE_FUNCREF = 0x70;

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
export const OP_I32_LOAD8_U = 0x2d;

export const OP_I32_STORE = 0x36;
export const OP_I64_STORE = 0x37;
export const OP_F32_STORE = 0x38;
export const OP_F64_STORE = 0x39;
export const OP_I32_STORE8 = 0x3a;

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
 * `i32.const N; shl; i32.const N; shr_s` spelling the emitter used to
 * write. The i64 twins (`i64.extend8_s`/`i64.extend16_s`/`i64.extend32_s`,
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
export const SUB_V128_STORE = 11;
/**
 * `v128.const 16 bytes`: a literal vector. The constant splat shape emits
 * this one instruction in place of the scalar `i32.const`/`f32.const` plus
 * the splat op — the sixteen payload bytes are the lane value replicated
 * (little-endian) across the vector's lanes.
 */
export const SUB_V128_CONST = 12;
export const SUB_I32X4_SPLAT = 17;
export const SUB_F32X4_SPLAT = 19;
export const SUB_I32X4_EXTRACT_LANE = 27;
export const SUB_I32X4_REPLACE_LANE = 28;
export const SUB_F32X4_EXTRACT_LANE = 31;
export const SUB_F32X4_REPLACE_LANE = 32;
export const SUB_V128_AND = 78;
export const SUB_V128_OR = 80;
export const SUB_V128_XOR = 81;
export const SUB_I32X4_ADD = 174;
export const SUB_I32X4_SUB = 177;
export const SUB_I32X4_MUL = 181;
export const SUB_F32X4_ABS = 224;
export const SUB_F32X4_NEG = 225;
export const SUB_F32X4_SQRT = 227;
export const SUB_F32X4_ADD = 228;
export const SUB_F32X4_SUB = 229;
export const SUB_F32X4_MUL = 230;
export const SUB_F32X4_DIV = 231;
export const SUB_F32X4_MIN = 232;
export const SUB_F32X4_MAX = 233;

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
// The rest of the rmw family (item 96's atomic additions): each operator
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
 * v128.and/or/xor instructions. Undefined for any other operator (never
 * lowered at the v128 width).
 */
export function simdBinOpEnc(op: IrBinOp): { prefix: number; sub: number } | undefined {
  switch (op) {
    case "f32x4_add": return { prefix: OP_PREFIX_0FD, sub: SUB_F32X4_ADD };
    case "f32x4_sub": return { prefix: OP_PREFIX_0FD, sub: SUB_F32X4_SUB };
    case "f32x4_mul": return { prefix: OP_PREFIX_0FD, sub: SUB_F32X4_MUL };
    case "f32x4_div": return { prefix: OP_PREFIX_0FD, sub: SUB_F32X4_DIV };
    case "f32x4_min": return { prefix: OP_PREFIX_0FD, sub: SUB_F32X4_MIN };
    case "f32x4_max": return { prefix: OP_PREFIX_0FD, sub: SUB_F32X4_MAX };
    case "i32x4_add": return { prefix: OP_PREFIX_0FD, sub: SUB_I32X4_ADD };
    case "i32x4_sub": return { prefix: OP_PREFIX_0FD, sub: SUB_I32X4_SUB };
    case "i32x4_mul": return { prefix: OP_PREFIX_0FD, sub: SUB_I32X4_MUL };
    case "i32x4_and": return { prefix: OP_PREFIX_0FD, sub: SUB_V128_AND };
    case "i32x4_or": return { prefix: OP_PREFIX_0FD, sub: SUB_V128_OR };
    case "i32x4_xor": return { prefix: OP_PREFIX_0FD, sub: SUB_V128_XOR };
    default: return undefined;
  }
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
    // v128 values never load through the scalar slot law (V128 is refused
    // inside heap objects); the SIMD window loads emit their own opcode.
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
