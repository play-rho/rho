/**
 * Opcode-aware walker over emitted Wasm function bodies.
 *
 * Used by the emitter to discover, mechanically, which runtime helpers each
 * emitted body calls: the demand-driven helper inclusion walks this call graph
 * instead of a hand-maintained one, so adding a helper or editing a body can
 * never silently desync the inclusion sets. A final validation pass re-scans
 * every included body and fails loudly when a call points at a helper that was
 * left out. The same decoding machinery answers the stack-budget emitter's
 * other per-body question — the peak operand-stack depth (`scanBodyMaxStack`)
 * — so the frame-size constant in every prologue is measured from the body's
 * own bytes, never estimated by hand.
 *
 * Zero Node-only dependencies for browser compatibility.
 */

const OP_BLOCK = 0x02;
const OP_LOOP = 0x03;
const OP_IF = 0x04;
const OP_END = 0x0b;
/**
 * The exception-handling proposal's opcodes (item 129, an unwind build
 * only): `try_table blocktype vec(catch)` — the handler region; `throw
 * tagidx` — the raise (the trap tag's six record words or the exit tag's
 * status word are the parameters); `throw_ref` — a landing pad's rethrow
 * of the exnref it caught.
 */
const OP_THROW = 0x08;
const OP_THROW_REF = 0x0a;
const OP_TRY_TABLE = 0x1f;

/**
 * Skip a `try_table` header's catch-clause vector: the count LEB, then per
 * clause the kind byte and its immediates (kinds 0/1 name a tag AND a
 * label; kinds 2/3 a label alone). The labels resolve outside the
 * try_table — label 0 is the immediately enclosing block.
 */
function skipTryTableClauses(b: Uint8Array, pc: number): number {
  const [count, afterCount] = readU32(b, pc);
  pc = afterCount;
  for (let i = 0; i < count; i++) {
    const kind = b[pc++]!;
    if (kind <= 1) {
      const [, afterTag] = readU32(b, pc);
      const [, afterLabel] = readU32(b, afterTag);
      pc = afterLabel;
    } else {
      const [, afterLabel] = readU32(b, pc);
      pc = afterLabel;
    }
  }
  return pc;
}
const OP_CALL = 0x10;
const OP_CALL_INDIRECT = 0x11;
/** The tail-call proposal's two opcodes: a call whose caller frame does not survive. */
const OP_RETURN_CALL = 0x12;
const OP_RETURN_CALL_INDIRECT = 0x13;
const OP_LOCAL_GET = 0x20;
const OP_LOCAL_SET = 0x21;
const OP_LOCAL_TEE = 0x22;
const OP_GLOBAL_GET = 0x23;
const OP_GLOBAL_SET = 0x24;
/** Load/store opcodes 0x28..0x3e share the two-u32 memarg immediate. */
const FIRST_MEMARG = 0x28;
const LAST_MEMARG = 0x3e;
const OP_MEMORY_SIZE = 0x3f;
const OP_MEMORY_GROW = 0x40;
const OP_I32_CONST = 0x41;
const OP_I64_CONST = 0x42;
const OP_F32_CONST = 0x43;
const OP_F64_CONST = 0x44;
/** `0xFC` prefix: bulk-memory sub-opcodes follow as a u32 immediate. */
const OP_PREFIX_0FC = 0xfc;
const SUB_MEMORY_COPY = 0x0a;
const SUB_MEMORY_FILL = 0x0b;
/** `0xFD` prefix: SIMD sub-opcodes follow as a u32 immediate. */
const OP_PREFIX_0FD = 0xfd;
/**
 * `0xFE` prefix: the threads proposal's atomic space. One sub-opcode u32
 * follows; every atomic form the emitter writes then carries a memarg
 * (align, offset) exactly like the plain loads and stores, except
 * `atomic.fence` (sub 3), whose single immediate is one reserved zero byte.
 */
const OP_PREFIX_0FE = 0xfe;
const SUB_ATOMIC_FENCE = 0x03;

/** The atomic sub-opcodes the emitter writes and both walkers know. */
const ATOMIC_SUBS_MEMARG = new Set([0x00, 0x01, 0x02, 0x10, 0x11, 0x12, 0x13, 0x17, 0x18, 0x19, 0x1a, 0x1e, 0x1f, 0x25, 0x26, 0x2c, 0x2d, 0x33, 0x34, 0x3a, 0x3b, 0x41, 0x42, 0x48, 0x49]);

function scanAtomicImmediate(b: Uint8Array, pc: number, sub: number): number {
  if (sub === SUB_ATOMIC_FENCE) return pc + 1; // one reserved zero byte
  if (!ATOMIC_SUBS_MEMARG.has(sub)) {
    throw new Error(`internal: the body scan met the 0xfe sub-opcode ${sub}, outside the emitter's known set`);
  }
  const [, afterAlign] = readU32(b, pc);
  const [, afterOffset] = readU32(b, afterAlign);
  return afterOffset;
}

function readU32(b: Uint8Array, p: number): [number, number] {
  let r = 0, s = 0;
  for (;;) {
    const x = b[p++]!;
    r |= (x & 0x7f) << s;
    if ((x & 0x80) === 0) break;
    s += 7;
  }
  return [r >>> 0, p];
}

/** Signed LEB128 (i32.const immediates and block types). */
function readS32(b: Uint8Array, p: number): [number, number] {
  let r = 0, s = 0;
  for (;;) {
    const x = b[p++]!;
    r |= (x & 0x7f) << s;
    s += 7;
    if ((x & 0x80) === 0) {
      if (s < 32 && (x & 0x40)) r |= -1 << s;
      break;
    }
  }
  return [r, p];
}

/**
 * Walk one emitted body (locals declaration, then code) and return every
 * `call` target as an absolute function index. `call_indirect` targets are
 * table slots, not function indices, and are skipped. Throws when the body's
 * structure does not decode exactly to its end — the walker is a checksum of
 * the emitter's own instruction streaming.
 */
export function scanBodyCalls(body: Uint8Array): number[] {
  const b = body;
  let pc = 0;
  const [localGroups, afterLocals] = readU32(b, 0);
  pc = afterLocals;
  for (let g = 0; g < localGroups; g++) {
    const [, afterCount] = readU32(b, pc);
    pc = afterCount + 1; // count LEB, then one valtype byte
  }
  const calls: number[] = [];
  const end = b.length;
  while (pc < end) {
    const op = b[pc++]!;
    if (op === OP_BLOCK || op === OP_LOOP || op === OP_IF) {
      const [, next] = readS32(b, pc); // block type
      pc = next;
    } else if (op === OP_TRY_TABLE) {
      // The unwind build's handler region: the block type (possibly a
      // multi-byte positive s33 type index), then the catch clauses.
      const [, next] = readS32(b, pc);
      pc = skipTryTableClauses(b, next);
    } else if (op === OP_THROW) {
      // The raise: a tag index, no stack effect the call scan tracks.
      const [, next] = readU32(b, pc);
      pc = next;
    } else if (op === OP_THROW_REF) {
      // The rethrow: no immediate.
    } else if (op === OP_CALL) {
      const [target, next] = readU32(b, pc);
      pc = next;
      calls.push(target);
    } else if (op === OP_CALL_INDIRECT) {
      const [, afterType] = readU32(b, pc);
      const [, afterTable] = readU32(b, afterType);
      pc = afterTable; // type index LEB, then the table index LEB
    } else if (op === OP_RETURN_CALL) {
      // The tail form names a target exactly like `call` — a helper the
      // emitter tail-called still needs its inclusion edge discovered.
      const [target, next] = readU32(b, pc);
      pc = next;
      calls.push(target);
    } else if (op === OP_RETURN_CALL_INDIRECT) {
      // The tier's other opcode: dispatches through the table like
      // `call_indirect` (a type index LEB then the table index LEB, no
      // function index to record). No lowered shape reaches it today — the
      // walker decodes it so the tier's full vocabulary is known.
      const [, afterType] = readU32(b, pc);
      const [, afterTable] = readU32(b, afterType);
      pc = afterTable;
    } else if (op === OP_TABLE_GET) {
      // The optional externs' dispatch read: a table index LEB, then a
      // funcref the caller immediately null-checks or dispatches on.
      const [, next] = readU32(b, pc);
      pc = next;
    } else if (op === 0xd1) {
      // ref.is_null: pops the reference, pushes the i32 — no immediate.
    } else if (op >= FIRST_MEMARG && op <= LAST_MEMARG) {
      // loads and stores: align + offset
      const [, afterAlign] = readU32(b, pc);
      const [, afterOffset] = readU32(b, afterAlign);
      pc = afterOffset;
    } else {
      switch (op) {
        case OP_END:
          break;
        case OP_LOCAL_GET:
        case OP_LOCAL_SET:
        case OP_LOCAL_TEE:
        case OP_GLOBAL_GET:
        case OP_GLOBAL_SET:
        case 0x0c: // br
        case 0x0d: { // br_if
          const [, next] = readU32(b, pc);
          pc = next;
          break;
        }
        case 0x0e: { // br_table (the switch dispatch): count LEB + count+1 labels
          const [count, afterCount] = readU32(b, pc);
          pc = afterCount;
          for (let t = 0; t < count + 1; t++) {
            const [, next] = readU32(b, pc);
            pc = next;
          }
          break;
        }
        case OP_MEMORY_SIZE:
        case OP_MEMORY_GROW: {
          const [, next] = readU32(b, pc); // memory index
          pc = next;
          break;
        }
        case OP_I32_CONST: {
          const [, next] = readS32(b, pc);
          pc = next;
          break;
        }
        case OP_I64_CONST: {
          for (;;) {
            const x = b[pc++]!;
            if ((x & 0x80) === 0) break;
          }
          break;
        }
        case OP_F32_CONST:
          pc += 4;
          break;
        case OP_F64_CONST:
          pc += 8;
          break;
        case OP_PREFIX_0FC: {
          const [sub, next] = readU32(b, pc);
          pc = next;
          if (sub === SUB_MEMORY_COPY) pc += 2; // dst + src memory indices
          else if (sub === SUB_MEMORY_FILL) pc += 1; // memory index
          break;
        }
        case OP_PREFIX_0FD: {
          // The SIMD space: sub-opcode u32, then the instruction's own
          // immediates. The window loads/stores (0..11, the extended loads
          // 1..6 included) take a memarg; the lane instructions (21..34,
          // the extract/replace family) take one lane-index u32; v128.const
          // (12) carries the sixteen raw payload bytes; i8x16.shuffle (13)
          // its sixteen lane-immediate bytes; everything else the emitter
          // writes is immediate-free. The emitter's whole 0xFD vocabulary
          // is pinned by scan.test.ts's emitted-body sweep, and anything
          // outside it would mis-decode here and throw at the structural
          // checksum below, with that sweep as the guard.
          const [sub, next] = readU32(b, pc);
          pc = next;
          if (sub <= 11) {
            const [, afterAlign] = readU32(b, pc);
            const [, afterOffset] = readU32(b, afterAlign);
            pc = afterOffset;
          } else if (sub === 12) {
            pc += 16; // the literal's raw little-endian lanes
          } else if (sub === 13) {
            pc += 16; // the shuffle's sixteen lane immediates
          } else if (sub >= 21 && sub <= 34) {
            const [, afterLane] = readU32(b, pc);
            pc = afterLane;
          }
          break;
        }
        case OP_PREFIX_0FE: {
          // The atomic space: sub-opcode u32, then a memarg (fence: the
          // reserved zero byte). The sub set is the same pinned vocabulary
          // the stack-depth walk knows; an unknown sub throws here too.
          const [sub, next] = readU32(b, pc);
          pc = scanAtomicImmediate(b, next, sub);
          break;
        }
        default:
          break; // every remaining opcode takes no immediate
      }
    }
  }
  if (pc !== end) {
    throw new Error("internal: runtime body scan did not end where the body does");
  }
  return calls;
}

// ---------------------------------------------------------------------------
// The peak operand-stack depth walk (the stack-budget emitter's frame-size
// measurement).
//
// The emitter manages the operand stack by hand across thousands of emit
// sites, so the honest peak of a body is a property of its bytes, not of any
// plan structure. This walk decodes the same vocabulary `scanBodyCalls` does,
// tracking the stack height in 8-byte units (an i32/f32 slot is 1 unit, an
// i64/f64/v128 slot 2) and answers the maximum any point of any path reaches.
// Branches make an exact per-path maximum a path-sensitive question; this walk
// is deliberately path-insensitive and errs upward — a dead branch's transient
// heights can add phantom units, which only makes the budget fire marginally
// earlier, never later, and the engine's own static frame sizing reads the
// same way.
//
// Opcodes outside the emitter's known vocabulary throw: the walk doubles as a
// checksum of the instruction streaming, exactly like `scanBodyCalls`, and
// `scan.test.ts`'s emitted-body sweep pins that vocabulary.
// ---------------------------------------------------------------------------

/** Valtype bytes, mirrored from encoder.ts to keep this module standalone. */
const VT_I32 = 0x7f;
const VT_I64 = 0x7e;
const VT_F32 = 0x7d;
const VT_F64 = 0x7c;
const VT_V128 = 0x7b;

/** The stack-slot weight of one wasm value type, in 8-byte units. */
function weightOf(type: number): number {
  return type === VT_I32 || type === VT_F32 ? 1 : 2;
}

const OP_ELSE = 0x05;
const OP_BR_IF = 0x0d;
const OP_DROP = 0x1a;
const OP_SELECT = 0x1b;
const OP_TABLE_GET = 0x25;
const OP_TABLE_SET = 0x26;
const OP_BR_TABLE = 0x0e;

/**
 * Numeric opcodes that pop TWO operands and push one result (net -1 unit for
 * i32/f32 arithmetic and comparisons). Everything else in the numeric space
 * 0x45..0xc4 pops one operand and pushes one result of some width — a net of
 * 0 units, since the popped and pushed slots weigh the same. The families:
 * i32 comparisons 0x46..0x4f, i64 0x51..0x5a, f32 0x5b..0x60, f64 0x61..0x66;
 * i32 binary 0x6a..0x78, i64 0x7c..0x8a; f32 binary 0x92..0x98, f64 0xa0..0xa6.
 */
function isPop2Push1Numeric(op: number): boolean {
  return (
    (op >= 0x46 && op <= 0x4f) ||
    (op >= 0x51 && op <= 0x5a) ||
    (op >= 0x5b && op <= 0x60) ||
    (op >= 0x61 && op <= 0x66) ||
    (op >= 0x6a && op <= 0x78) ||
    (op >= 0x7c && op <= 0x8a) ||
    (op >= 0x92 && op <= 0x98) ||
    (op >= 0xa0 && op <= 0xa6)
  );
}

/** Load widths by opcode (0x28..0x35), in units. */
function loadWeight(op: number): number {
  // i64-family loads 0x29, 0x30..0x35; everything else answers 1.
  return op === 0x29 || (op >= 0x30 && op <= 0x35) ? 2 : 1;
}

/** Store stack footprints by opcode (0x36..0x3e): the value plus the address. */
function storeWeight(op: number): number {
  return op === 0x37 || op === 0x39 || op >= 0x3c ? 3 : 2;
}

/**
 * The SIMD (0xfd) sub-opcodes the emitter writes, with their unit deltas.
 * Loads pop an i32 address and push a v128 (+1), the narrow splats push
 * over a scalar (+1), stores pop a v128 and an address (-3), the lane
 * extracts trade a vector for a scalar (the i64x2/f64x2 extracts answer a
 * 2-unit scalar: 0), the replaces fold a scalar in (-1; the i64x2/f64x2
 * replaces -2), the binary families (and/or/xor, the lane arithmetic, the
 * compares, the shifts, the narrow pair, the swizzle and the shuffle) pop
 * two vectors for one (-1; the shifts take an i32 count: still -1), the
 * ternary bitselect pops three vectors for one (-4), and the unary
 * families (abs/neg/sqrt/rounding, the conversions, the extends, popcnt)
 * keep the height (-0).
 */
function simdDelta(sub: number): number {
  switch (sub) {
    case 0: // v128.load
    case 1: // v128.load8x8_s
    case 2: // v128.load8x8_u
    case 3: // v128.load16x4_s
    case 4: // v128.load16x4_u
    case 5: // v128.load32x2_s
    case 6: // v128.load32x2_u
    case 12: // v128.const: the literal vector (the constant splat's shape)
    case 15: // i8x16.splat
    case 16: // i16x8.splat
    case 17: // i32x4.splat
    case 19: // f32x4.splat
      return 1;
    case 11: // v128.store
      return -3;
    case 13: // i8x16.shuffle (two vectors in, one out)
    case 14: // i8x16.swizzle
      return -2;
    case 21: // i8x16.extract_lane_s
    case 22: // i8x16.extract_lane_u
    case 23: // i8x16.replace_lane
    case 24: // i16x8.extract_lane_s
    case 25: // i16x8.extract_lane_u
    case 26: // i16x8.replace_lane
    case 27: // i32x4.extract_lane
    case 28: // i32x4.replace_lane
    case 31: // f32x4.extract_lane
    case 32: // f32x4.replace_lane
    case 35: // i8x16.eq
    case 36: // i8x16.ne
    case 37: // i8x16.lt_s
    case 38: // i8x16.lt_u
    case 39: // i8x16.gt_s
    case 40: // i8x16.gt_u
    case 41: // i8x16.le_s
    case 42: // i8x16.le_u
    case 43: // i8x16.ge_s
    case 44: // i8x16.ge_u
    case 45: // i16x8.eq
    case 46: // i16x8.ne
    case 47: // i16x8.lt_s
    case 48: // i16x8.lt_u
    case 49: // i16x8.gt_s
    case 50: // i16x8.gt_u
    case 51: // i16x8.le_s
    case 52: // i16x8.le_u
    case 53: // i16x8.ge_s
    case 54: // i16x8.ge_u
    case 55: // i32x4.eq
    case 56: // i32x4.ne
    case 57: // i32x4.lt_s
    case 58: // i32x4.lt_u
    case 59: // i32x4.gt_s
    case 60: // i32x4.gt_u
    case 61: // i32x4.le_s
    case 62: // i32x4.le_u
    case 63: // i32x4.ge_s
    case 64: // i32x4.ge_u
    case 65: // f32x4.eq
    case 66: // f32x4.ne
    case 67: // f32x4.lt
    case 68: // f32x4.gt
    case 69: // f32x4.le
    case 70: // f32x4.ge
    case 71: // f64x2.eq
    case 72: // f64x2.ne
    case 73: // f64x2.lt
    case 74: // f64x2.gt
    case 75: // f64x2.le
    case 76: // f64x2.ge
    case 78: // v128.and
    case 80: // v128.or
    case 81: // v128.xor
    case 101: // i8x16.narrow_i16x8_s
    case 102: // i8x16.narrow_i16x8_u
    case 107: // i8x16.shl
    case 108: // i8x16.shr_s
    case 109: // i8x16.shr_u
    case 110: // i8x16.add
    case 111: // i8x16.add_sat_s
    case 112: // i8x16.add_sat_u
    case 113: // i8x16.sub
    case 114: // i8x16.sub_sat_s
    case 115: // i8x16.sub_sat_u
    case 118: // i8x16.min_s
    case 119: // i8x16.min_u
    case 120: // i8x16.max_s
    case 121: // i8x16.max_u
    case 123: // i8x16.avgr_u
    case 130: // i16x8.q15mulr_sat_s
    case 133: // i16x8.narrow_i32x4_s
    case 134: // i16x8.narrow_i32x4_u
    case 139: // i16x8.shl
    case 140: // i16x8.shr_s
    case 141: // i16x8.shr_u
    case 142: // i16x8.add
    case 143: // i16x8.add_sat_s
    case 144: // i16x8.add_sat_u
    case 145: // i16x8.sub
    case 146: // i16x8.sub_sat_s
    case 147: // i16x8.sub_sat_u
    case 149: // i16x8.mul
    case 150: // i16x8.min_s
    case 151: // i16x8.min_u
    case 152: // i16x8.max_s
    case 153: // i16x8.max_u
    case 155: // i16x8.avgr_u
    case 171: // i32x4.shl
    case 172: // i32x4.shr_s
    case 173: // i32x4.shr_u
    case 174: // i32x4.add
    case 177: // i32x4.sub
    case 181: // i32x4.mul
    case 182: // i32x4.min_s
    case 183: // i32x4.min_u
    case 184: // i32x4.max_s
    case 185: // i32x4.max_u
    case 186: // i32x4.dot_i16x8_s
    case 203: // i64x2.shl
    case 204: // i64x2.shr_s
    case 205: // i64x2.shr_u
    case 206: // i64x2.add
    case 209: // i64x2.sub
    case 213: // i64x2.mul
    case 214: // i64x2.eq
    case 215: // i64x2.ne
    case 216: // i64x2.lt_s
    case 217: // i64x2.gt_s
    case 218: // i64x2.le_s
    case 219: // i64x2.ge_s
    case 228: // f32x4.add
    case 229: // f32x4.sub
    case 230: // f32x4.mul
    case 231: // f32x4.div
    case 232: // f32x4.min
    case 233: // f32x4.max
    case 240: // f64x2.add
    case 241: // f64x2.sub
    case 242: // f64x2.mul
    case 243: // f64x2.div
    case 244: // f64x2.min
    case 245: // f64x2.max
      return -1;
    case 29: // i64x2.extract_lane (a 2-unit scalar out of a 2-unit vector)
    case 33: // f64x2.extract_lane
    case 96: // i8x16.abs
    case 97: // i8x16.neg
    case 98: // i8x16.popcnt
    case 103: // f32x4.ceil
    case 104: // f32x4.floor
    case 105: // f32x4.trunc
    case 106: // f32x4.nearest
    case 116: // f64x2.ceil
    case 117: // f64x2.floor
    case 122: // f64x2.trunc
    case 128: // i16x8.abs
    case 129: // i16x8.neg
    case 135: // i16x8.extend_low_i8x16_s
    case 136: // i16x8.extend_high_i8x16_s
    case 137: // i16x8.extend_low_i8x16_u
    case 138: // i16x8.extend_high_i8x16_u
    case 148: // f64x2.nearest
    case 224: // f32x4.abs
    case 225: // f32x4.neg
    case 227: // f32x4.sqrt
    case 236: // f64x2.abs
    case 237: // f64x2.neg
    case 239: // f64x2.sqrt
    case 248: // i32x4.trunc_sat_f32x4_s
    case 249: // i32x4.trunc_sat_f32x4_u
    case 250: // f32x4.convert_i32x4_s
    case 251: // f32x4.convert_i32x4_u
    case 252: // i32x4.trunc_sat_f64x2_s_zero
    case 253: // i32x4.trunc_sat_f64x2_u_zero
    case 254: // f64x2.convert_low_i32x4_s
    case 255: // f64x2.convert_low_i32x4_u
    case 94: // f32x4.demote_f64x2_zero
    case 95: // f64x2.promote_low_f32x4
      return 0;
    case 18: // i64x2.splat (a 2-unit scalar in, a 2-unit vector out)
    case 20: // f64x2.splat
    case 30: // i64x2.replace_lane (2+2 in, 2 out)
    case 34: // f64x2.replace_lane
      return 0;
    case 82: // v128.bitselect (three vectors in, one out)
      return -4;
    default:
      throw new Error(`internal: the stack-depth scan met the SIMD sub-opcode ${sub}, outside the emitter's known set`);
  }
}

/**
 * The atomic (0xfe) sub-opcodes the emitter writes, with their unit deltas.
 * The operand orders follow the threads proposal: notify pops a count and an
 * address for one i32 (−1); wait32/wait64 pop an address, an expected word
 * (i32/i64) and an i64 timeout for one i32 (−3); fence is height-neutral;
 * the loads pop an address for the value (i32 0, i64 +1); the stores pop
 * value and address (i32 −2, i64 −3); the whole rmw family (add/sub/and/
 * or/xor/xchg — item 96's additions ride the add shape) pops value and
 * address for the OLD value (−1 in both widths); the cmpxchgs pop expected
 * and swap too (−2 in both widths). Everything else throws — the same
 * pinned-vocabulary checksum the SIMD space keeps.
 */
function atomicDelta(sub: number): number {
  switch (sub) {
    case 0x00: // memory.atomic.notify
      return -1;
    case 0x01: // memory.atomic.wait32
      return -3;
    case 0x03: // atomic.fence
      return 0;
    case 0x10: // i32.atomic.load
      return 0;
    case 0x11: // i64.atomic.load
      return 1;
    case 0x12: // i32.atomic.load8_u (the narrow widths are i32 words)
    case 0x13: // i32.atomic.load16_u
      return 0;
    case 0x17: // i32.atomic.store
      return -2;
    case 0x18: // i64.atomic.store
      return -3;
    case 0x19: // i32.atomic.store8
    case 0x1a: // i32.atomic.store16
      return -2;
    case 0x02: // memory.atomic.wait64: address, expected i64, timeout i64
      return -3;
    case 0x1e: // i32.atomic.rmw.add
    case 0x1f: // i64.atomic.rmw.add
    case 0x25: // i32.atomic.rmw.sub
    case 0x26: // i64.atomic.rmw.sub
    case 0x2c: // i32.atomic.rmw.and
    case 0x2d: // i64.atomic.rmw.and
    case 0x33: // i32.atomic.rmw.or
    case 0x34: // i64.atomic.rmw.or
    case 0x3a: // i32.atomic.rmw.xor
    case 0x3b: // i64.atomic.rmw.xor
    case 0x41: // i32.atomic.rmw.xchg
    case 0x42: // i64.atomic.rmw.xchg
      return -1;
    case 0x48: // i32.atomic.rmw.cmpxchg
    case 0x49: // i64.atomic.rmw.cmpxchg
      return -2;
    default:
      throw new Error(`internal: the stack-depth scan met the 0xfe sub-opcode ${sub}, outside the emitter's known set`);
  }
}

export interface WasmFuncSig {
  params: number[];
  results: number[];
}

/**
 * Walk one emitted body (locals declaration, then code) and answer its peak
 * operand-stack height in 8-byte units. The caller supplies the context the
 * bytes alone cannot carry: the entry signature's parameter and result types
 * (parameters are stack-frame slots and their `local.get`s push), the module's
 * global types, a resolver for `call` targets (imports included), and one for
 * `call_indirect` type indices. Throws when the body does not decode exactly
 * to its end, or when an opcode outside the emitter's vocabulary appears.
 */
export function scanBodyMaxStack(
  body: Uint8Array,
  paramTypes: number[],
  localTypes: number[],
  globalTypes: number[],
  fnResults: number[],
  callSig: (funcIndex: number) => WasmFuncSig,
  indirectSig: (typeIndex: number) => WasmFuncSig,
): number {
  const b = body;
  let pc = 0;
  const [localGroups, afterLocals] = readU32(b, 0);
  pc = afterLocals;
  const declared: number[] = [];
  for (let g = 0; g < localGroups; g++) {
    const [count, afterCount] = readU32(b, pc);
    const type = b[afterCount]!;
    pc = afterCount + 1;
    for (let i = 0; i < count; i++) declared.push(type);
  }
  // The local index space: parameters first (they ride the signature), then
  // the declared locals — the order FuncEmitter assigns slots in.
  const slotTypes = [...paramTypes, ...declared];
  const globalWeight = globalTypes.map(weightOf);

  let height = 0;
  let peak = 0;
  const note = (): void => {
    if (height > peak) peak = height;
  };
  // Entry heights of the enclosing control blocks, plus the weight the
  // block's own type adds at its end (the unwind build's landing blocks
  // carry results — the trap landing delivers six i32 words, the exnref
  // landings one reference; a void block adds nothing), and the function
  // body's own frame.
  const entries: { h: number; add: number }[] = [{ h: 0, add: 0 }];
  // The blocktype's shape as the scanners spell it: -64 (0x40) is void; a
  // negative s33 is a single valtype result (exnref -23, i32 -1 — weight
  // one); a positive s33 is a type-section index, and its RESULTS are the
  // block's end stack (the trap landing's `() -> (6 x i32)`).
  const blockAdd = (v: number): number => {
    if (v === -64) return 0;
    if (v < 0) return 1;
    const sig = indirectSig(v);
    let add = 0;
    for (const r of sig.results) add += weightOf(r);
    return add;
  };
  const end = b.length;
  while (pc < end) {
    const op = b[pc++]!;
    if (op === 0x00) {
      // unreachable: stack-polymorphic from here to the block's end — the
      // real height is unknowable, so the walk restarts from the floor and
      // the block markers restore the true heights.
      height = 0;
    } else if (op === 0x01) {
      // nop
    } else if (op === 0x02 || op === 0x03) {
      // block / loop: the block type may carry results (an unwind build's
      // landing blocks do); the end restores the entry height plus them.
      const [v, next] = readS32(b, pc);
      pc = next;
      entries.push({ h: height, add: blockAdd(v) });
    } else if (op === 0x04) {
      // if: the condition pops first
      height -= 1;
      entries.push({ h: height, add: 0 });
      const [, next] = readS32(b, pc);
      pc = next;
    } else if (op === OP_ELSE) {
      const top = entries[entries.length - 1];
      if (top === undefined) throw new Error("internal: the stack-depth scan met an else with no enclosing block");
      height = top.h;
    } else if (op === OP_TRY_TABLE) {
      // The unwind build's handler region (item 129): block type + catch
      // clauses, the same entry/restore law a block's.
      const [v, next] = readS32(b, pc);
      pc = skipTryTableClauses(b, next);
      entries.push({ h: height, add: blockAdd(v) });
    } else if (op === OP_THROW) {
      // The raise: the tag's parameters pop, the bytes after are
      // unreachable to the block ends — the walk restarts from the floor
      // the way `unreachable`'s case does.
      const [, next] = readU32(b, pc);
      pc = next;
      height = 0;
    } else if (op === OP_THROW_REF) {
      // A landing pad's rethrow: the exnref pops, the rest is unreachable.
      height = 0;
    } else if (op === 0x0b) {
      const entry = entries.pop();
      if (entry === undefined) throw new Error("internal: the stack-depth scan met an end with no enclosing block");
      height = entry.h + entry.add;
      note();
    } else if (op === 0x0c) {
      const [, next] = readU32(b, pc);
      pc = next;
      // br: the branch unwinds to its target's height; the bytes that follow
      // in the walk are unreachable, and the block markers restore. Popping
      // cannot raise the peak, so no height change.
    } else if (op === 0x0f) {
      // return: pops the results at run time; the bytes that follow in the
      // walk are unreachable. No height change (a pop cannot raise the peak).
    } else if (op === OP_BR_IF) {
      height -= 1;
    } else if (op === OP_TABLE_SET) {
      throw new Error(`internal: the stack-depth scan met opcode 0x${op.toString(16)}, which the emitter never writes`);
    } else if (op === OP_BR_TABLE) {
      // The switch dispatch: the i32 tag pops, the targets name blocks (no
      // stack effect beyond the pop). Immediates: the target-count LEB, then
      // count+1 label indices (the vector plus the default).
      const [count, afterCount] = readU32(b, pc);
      pc = afterCount;
      for (let t = 0; t < count + 1; t++) {
        const [, next] = readU32(b, pc);
        pc = next;
      }
      height -= 1;
    } else if (op === OP_TABLE_GET) {
      // The optional externs' dispatch read: the slot index pops, the
      // table's funcref pushes (one slot, like any reference value).
      const [, next] = readU32(b, pc);
      pc = next;
      height += 1 - 1; // pop the i32 index, push the funcref: net zero
      note();
    } else if (op === 0xd1) {
      // ref.is_null: the reference pops, the i32 answer pushes — one slot
      // either way, the guard's shape (`table.get; ref.is_null; if`).
      height += 0;
    } else if (op === 0x10) {
      const [target, next] = readU32(b, pc);
      pc = next;
      const sig = callSig(target);
      for (const p of sig.params) height -= weightOf(p);
      for (const r of sig.results) height += weightOf(r);
      note();
    } else if (op === 0x11) {
      const [typeIdx, afterType] = readU32(b, pc);
      const [, afterTable] = readU32(b, afterType);
      pc = afterTable; // type index LEB, then the table index LEB
      const sig = indirectSig(typeIdx);
      height -= 1; // the table slot index
      for (const p of sig.params) height -= weightOf(p);
      for (const r of sig.results) height += weightOf(r);
      note();
    } else if (op === 0x12) {
      // return_call: the params pop (their push already noted) and control
      // LEAVES this body — the callee's results are the caller's, delivered
      // after this frame is gone, so no result height is credited here. The
      // bytes that follow are unreachable until the block markers restore;
      // the pops cannot raise the peak.
      const [target, next] = readU32(b, pc);
      pc = next;
      const sig = callSig(target);
      for (const p of sig.params) height -= weightOf(p);
    } else if (op === 0x13) {
      // return_call_indirect: the same leave-the-frame law over the
      // call_indirect encoding (type index LEB, then the table index LEB).
      const [typeIdx, afterType] = readU32(b, pc);
      const [, afterTable] = readU32(b, afterType);
      pc = afterTable;
      const sig = indirectSig(typeIdx);
      height -= 1; // the table slot index
      for (const p of sig.params) height -= weightOf(p);
    } else if (op === OP_DROP) {
      height -= 1; // one slot at least — under-shooting the pop keeps the walk conservative
    } else if (op === OP_SELECT) {
      height -= 2; // two same-typed values plus an i32 condition, one back — i32/f32 shaped
    } else if (op >= 0x20 && op <= 0x22) {
      const [idx, next] = readU32(b, pc);
      pc = next;
      const w = weightOf(slotTypes[idx]!);
      if (op === 0x20) {
        height += w; // local.get
        note();
      } else if (op === 0x21) {
        height -= w; // local.set
      } // local.tee: pop and push the same slot, no net change
    } else if (op >= 0x23 && op <= 0x24) {
      const [idx, next] = readU32(b, pc);
      pc = next;
      if (op === 0x23) {
        height += globalWeight[idx]!; // global.get
        note();
      } else {
        height -= globalWeight[idx]!; // global.set
      }
    } else if (op >= 0x28 && op <= 0x3e) {
      // loads and stores: align + offset immediate
      const [, afterAlign] = readU32(b, pc);
      const [, afterOffset] = readU32(b, afterAlign);
      pc = afterOffset;
      if (op <= 0x35) {
        height += loadWeight(op) - 1; // pop the i32 address, push the value
      } else {
        height -= storeWeight(op); // pop the value and the address
      }
      note();
    } else if (op === 0x3f) {
      const [, next] = readU32(b, pc);
      pc = next;
      height += 1; // memory.size
      note();
    } else if (op === 0x40) {
      const [, next] = readU32(b, pc);
      pc = next;
      // memory.grow: pop the request, push the old size
    } else if (op === 0x41) {
      const [, next] = readS32(b, pc);
      pc = next;
      height += 1;
      note();
    } else if (op === 0x42) {
      for (;;) {
        const x = b[pc++]!;
        if ((x & 0x80) === 0) break;
      }
      height += 2;
      note();
    } else if (op === 0x43) {
      pc += 4;
      height += 1;
      note();
    } else if (op === 0x44) {
      pc += 8;
      height += 2;
      note();
    } else if (op >= 0x45 && op <= 0xc4) {
      if (isPop2Push1Numeric(op)) height -= 1;
    } else if (op === 0xfc) {
      const [sub, next] = readU32(b, pc);
      pc = next;
      if (sub === 0x0a) {
        pc += 2; // memory.copy: dst + src memory indices
        height -= 3;
      } else if (sub === 0x0b) {
        pc += 1; // memory.fill: memory index
        height -= 3;
      } else if (sub <= 0x07) {
        // The saturating truncations: float popped, integer pushed, no
        // immediate. The delta is the width crossing — f64 popped is 2
        // units, i64 pushed is 2.
        const popped = sub >= 0x02 && sub <= 0x03 || sub >= 0x06 ? 2 : 1; // f32 or f64
        const pushed = sub >= 0x04 ? 2 : 1; // i64 or i32
        height += pushed - popped;
        note();
      } else {
        throw new Error(`internal: the stack-depth scan met the 0xfc sub-opcode ${sub}, outside the emitter's known set`);
      }
    } else if (op === 0xfd) {
      const [sub, next] = readU32(b, pc);
      pc = next;
      if (sub <= 11) {
        // The window loads/stores and the extended loads: a memarg.
        const [, afterAlign] = readU32(b, pc);
        const [, afterOffset] = readU32(b, afterAlign);
        pc = afterOffset;
      } else if (sub === 12) {
        pc += 16; // v128.const's raw little-endian lanes
      } else if (sub === 13) {
        pc += 16; // i8x16.shuffle's sixteen lane immediates
      } else if (sub >= 21 && sub <= 34) {
        const [, afterLane] = readU32(b, pc);
        pc = afterLane;
      }
      height += simdDelta(sub);
      note();
    } else if (op === 0xfe) {
      const [sub, next] = readU32(b, pc);
      pc = scanAtomicImmediate(b, next, sub);
      height += atomicDelta(sub);
      note();
    } else {
      throw new Error(`internal: the stack-depth scan met opcode 0x${op.toString(16)}, outside the emitter's known set`);
    }
  }
  if (entries.length !== 0) {
    throw new Error("internal: the stack-depth scan left control blocks open");
  }
  return peak;
}
