// The collection primitives: slot widths, the array/bytes bodies and array pop.

import { BLOCK_VOID, OP_BLOCK, OP_BR, OP_BR_IF, OP_CALL, OP_ELSE, OP_END, OP_F32_REINTERPRET_I32, OP_F64_REINTERPRET_I64, OP_I32_ADD, OP_I32_AND, OP_I32_CONST, OP_I32_EQZ, OP_I32_GE_S, OP_I32_GE_U, OP_I32_GT_S, OP_I32_GT_U, OP_I32_LOAD, OP_I32_LOAD8_S, OP_I32_LOAD8_U, OP_I32_LOAD16_S, OP_I32_LOAD16_U, OP_I32_MUL, OP_I32_REINTERPRET_F32, OP_I32_LT_S, OP_I32_LT_U, OP_I32_OR, OP_I32_SHL, OP_I32_SHR_S, OP_I32_SHR_U, OP_I32_STORE, OP_I32_STORE16, OP_I32_STORE8, OP_I32_SUB, OP_I32_WRAP_I64, OP_I64_CONST, OP_I64_EXTEND_I32_U, OP_I64_OR, OP_I64_REINTERPRET_F64, OP_I64_SHL, OP_I64_SHR_U, OP_IF, OP_LOCAL_GET, OP_LOCAL_SET, OP_LOOP, OP_PREFIX_0FC, OP_PREFIX_0FD, OP_SELECT, RT_BULK_COPY_MIN, SUB_MEMORY_COPY, SUB_MEMORY_FILL, SUB_V128_LOAD, SUB_V128_STORE, binOpOpcode, loadOp, storeOp } from "./ops.js";
import { BYTES_TYPE_TAG, WasmVal } from "../../types.js";
import { ByteWriter, encodeLocals, ValType, valTypeByte } from "../encoder.js";
import { FN_RHO_ALLOC, FN_RHO_CLASS_INDEX, FN_RHO_CLASS_SIZE, FN_RHO_DROP, FN_RHO_DUP, FN_RHO_RAW_ALLOC } from "./ordinals.js";
import { FREE_LIST_CLASSES } from "./layout.js";
import { emitAllocSiteArg, emitFreeListPush } from "./alloc.js";
import { emitBoundsCheck } from "./traps.js";
import { rt } from "./state.js";

/**
 * Slot law for collection elements and map values: a slot holds one value at
 * its static width. Elements whose Wasm representation is i64 or f64 use
 * 8-byte slots (I64/F64_LOAD, I64/F64_STORE, align 3); `byte` elements use
 * byte-packed 1-byte slots (I32_LOAD8_U / I32_STORE8, the Bytes layout —
 * Array[byte] carries its own type tag so the disposal walk recycles the
 * element buffer at cap * 1); everything else keeps the 4-byte word slots.
 * The runtime is monomorphized per width: the `8`-suffixed helper variants
 * carry i64 params/results, the `8f`-suffixed ones f64 params/results and
 * the `1`-suffixed ones the byte-packed array, and the lowerer picks the
 * variant from the static element type at each call site. Helpers whose
 * behavior depends only on the slot byte width (map_new / map_has /
 * map_remove and the `_v8` table-stride marker) stay shared by both wide
 * widths — their name keeps the plain `8`. Both wide widths are scalars —
 * no RC interaction — so the heap dup/drop branches of the 4-byte bodies
 * (dead for i64/f64 anyway, the lowerer passes isHeap = 0) are simply
 * omitted in the wide ones; the byte ones are scalars too (their push/pop
 * bodies share the word shapes at slot size 1).
 */
export interface SlotWidth {
  /** Byte width of one slot. */
  size: 1 | 2 | 4 | 8 | 16;
  /** The slot's Wasm value type ("i32" for word, byte and half slots, "i64"/"f64" for wide ones, "v128" for a vector slot). */
  wasm: WasmVal;
  /** True for the byte-packed slot: loads/stores use the 8-bit forms. */
  byte?: boolean;
  /** True for the half-packed slot (a packed struct's 2-byte member): 16-bit forms. */
  half?: boolean;
  /**
   * True for a SIGNED narrow member (i8/i16): the loads sign-extend
   * (LOAD8_S/LOAD16_S, and the assembly's shift form) so the i32 lane
   * carries the member's two's-complement value — the narrow law a value
   * struct's locals already speak. Absent (byte/u16/bool): zero-extend.
   */
  signed?: boolean;
}

export const WORD_SLOT: SlotWidth = { size: 4, wasm: "i32" };
export const WIDE_SLOT: SlotWidth = { size: 8, wasm: "i64" };
export const F64_SLOT: SlotWidth = { size: 8, wasm: "f64" };
/** Group members keep their real f32 width (loads/stores and the ABI). */
export const F32_SLOT: SlotWidth = { size: 4, wasm: "f32" };
/**
 * A SIMD vector member's slot: the whole 16-byte vector, v128.load/store
 * (0xFD 0/11) at the natural-width alignment hint. The memarg alignment is
 * an optimization HINT — an address that is only 8-aligned (the class
 * allocator's floor) stays well-defined — so the hint never turns a
 * placement into a trap.
 */
export const V128_SLOT: SlotWidth = { size: 16, wasm: "v128" };
/** Array[byte] storage: one byte per element (the Bytes layout), byte loads/stores. */
export const BYTE_SLOT: SlotWidth = { size: 1, wasm: "i32", byte: true };
/** A packed struct's 2-byte member (u16/i16): one half word, 16-bit loads/stores. */
export const HALF_SLOT: SlotWidth = { size: 2, wasm: "i32", half: true };

/** Load one slot value; the slot address is already on the stack. */
export function emitSlotLoad(w: ByteWriter, slot: SlotWidth, offset = 0): void {
  if (slot.wasm === "v128") {
    w.byte(OP_PREFIX_0FD).u32(SUB_V128_LOAD).u32(4).u32(offset >>> 0);
    return;
  }
  if (slot.byte === true) {
    w.byte(slot.signed === true ? OP_I32_LOAD8_S : OP_I32_LOAD8_U).u32(0).u32(offset >>> 0);
    return;
  }
  if (slot.half === true) {
    w.byte(slot.signed === true ? OP_I32_LOAD16_S : OP_I32_LOAD16_U).u32(1).u32(offset >>> 0);
    return;
  }
  const ld = loadOp(slot.wasm);
  w.byte(ld.op).u32(ld.align).u32(offset >>> 0);
}

/** Store one slot value; address and value are already on the stack. */
export function emitSlotStore(w: ByteWriter, slot: SlotWidth, offset = 0): void {
  if (slot.wasm === "v128") {
    w.byte(OP_PREFIX_0FD).u32(SUB_V128_STORE).u32(4).u32(offset >>> 0);
    return;
  }
  if (slot.byte === true) {
    // The store keeps only the value's low byte — the same eight bits the
    // byte masking law produces, so the stored element is the byte value.
    w.byte(OP_I32_STORE8).u32(0).u32(offset >>> 0);
    return;
  }
  if (slot.half === true) {
    // The store keeps the value's low half — the same sixteen bits the
    // u16/i16 narrowing law produces, so the stored half is the member.
    w.byte(OP_I32_STORE16).u32(1).u32(offset >>> 0);
    return;
  }
  const st = storeOp(slot.wasm);
  w.byte(st.op).u32(st.align).u32(offset >>> 0);
}

// ---------------------------------------------------------------------------
// Packed member memory access — the packed layout's load/store law.
//
// A packed struct's members sit at BYTE offsets (no padding), so a member's
// address can break its natural alignment — a `u16` at an odd byte, an `f32`
// at base+5 — and a direct wasm load/store would trap. The emitter knows
// every packed address's static alignment (the bases the packed law reads
// are 8-aligned allocations, and the stride/offset arithmetic is
// compile-time arithmetic), so each access picks one of two forms:
//
// - ALIGNED: the natural-width load/store (a 4-byte member its word op, a
//   2-byte member LOAD16_U/STORE16, an 8-byte member its wide op) — the
//   common case, and the only form an aligned layout ever needs;
// - UNALIGNED: a byte-assembly — `k` byte loads (little-endian, the wasm
//   memory law) shifted and OR'd into the member's integer form, or the
//   value reinterpreted to its integer form and stored `k` bytes
//   low-first. The form is pure bytes: correct for every address, one
//   shape, no branch.
//
// The assembly re-materializes the ADDRESS (and the VALUE, on stores)
// through caller callbacks instead of stack tees or scratch locals: every
// caller computes its address from locals it still holds, so re-pushing is
// free and the helpers stay context-free. `aligned` is the caller's static
// predicate — the direct form fires only when EVERY address the access can
// compute is natural-aligned.
// ---------------------------------------------------------------------------

/**
 * Whether every address `addr + i * stride` (any element index i) stays
 * natural-aligned for a member of `bytes` bytes: the static arithmetic must
 * hold the alignment for every i. The bases the packed law reads are
 * 8-aligned allocations, so the member's own byte offset and the element
 * stride decide it.
 */
export function packedMemberAligned(offset: number, stride: number, bytes: number): boolean {
  return offset % bytes === 0 && stride % bytes === 0;
}

/** Whether one static byte offset (an 8-aligned base) lands aligned for `bytes`. */
export function packedOffsetAligned(offset: number, bytes: number): boolean {
  return offset % bytes === 0;
}

/**
 * Load one packed member. `pushAddr` re-materializes the base address each
 * time it is needed (the assembly needs `bytes` pushes); the ANSWER (the
 * member's wasm value) is left on the stack. `aligned` picks the direct
 * form; the byte-assembly reads `bytes` bytes low-first, shifts and ORs
 * them into the integer form (i64 assembles two i32 halves), and
 * reinterprets f32/f64 at the end.
 */
export function emitPackedLoadInto(w: ByteWriter, pushAddr: () => void, slot: SlotWidth, aligned: boolean, base = 0): void {
  if (aligned) {
    pushAddr();
    emitSlotLoad(w, slot, base);
    return;
  }
  // A vector member has no byte-assembly: the layouts place v128 members at
  // 16-byte-aligned offsets with 16-byte-aligned strides, so the direct
  // form is the only form. Reaching this guard means a layout broke the
  // placement law.
  if (slot.wasm === "v128") throw new Error("internal: a v128 member needs a 16-byte-aligned placement");
  const intWasm: "i32" | "i64" = slot.wasm === "i64" || slot.wasm === "f64" ? "i64" : "i32";
  if (intWasm === "i64") {
    // Low half: bytes 0..3 as one i32, zero-extended to i64. High half:
    // bytes 4..7 shifted to bits 32..63. (An 8-byte packed member is always
    // full width — i64/f64 carry no narrower packed span.)
    for (let k = 0; k < 4; k++) {
      pushAddr();
      w.byte(OP_I32_LOAD8_U).u32(0).u32((base + k) >>> 0);
      if (k > 0) w.byte(OP_I32_CONST).s32(k * 8).byte(OP_I32_SHL).byte(OP_I32_OR);
    }
    w.byte(OP_I64_EXTEND_I32_U);
    for (let k = 4; k < 8; k++) {
      pushAddr();
      w.byte(OP_I32_LOAD8_U).u32(0).u32((base + k) >>> 0);
      // The first byte of the high half STARTS the word's assembly — an
      // unconditional OR here would pair the lone i32 against the i64 the
      // low half's extend left below it (the invalid module the audit's
      // f64-member probe surfaced).
      if (k > 4) w.byte(OP_I32_CONST).s32((k - 4) * 8).byte(OP_I32_SHL).byte(OP_I32_OR);
    }
    w.byte(OP_I64_EXTEND_I32_U).byte(OP_I64_CONST).s64(32n).byte(OP_I64_SHL).byte(OP_I64_OR);
    if (slot.wasm === "f64") w.byte(OP_F64_REINTERPRET_I64);
    return;
  }
  for (let k = 0; k < slot.size; k++) {
    pushAddr();
    w.byte(OP_I32_LOAD8_U).u32(0).u32((base + k) >>> 0);
    if (k > 0) w.byte(OP_I32_CONST).s32(k * 8).byte(OP_I32_SHL).byte(OP_I32_OR);
  }
  if (slot.signed === true) {
    // The member's two's-complement value: the assembled bits shift to the
    // top and arithmetic-shift back — the sign-extension a direct
    // LOAD8_S/LOAD16_S would answer.
    w.byte(OP_I32_CONST).s32(32 - slot.size * 8).byte(OP_I32_SHL);
    w.byte(OP_I32_CONST).s32(32 - slot.size * 8).byte(OP_I32_SHR_S);
  }
  if (slot.wasm === "f32") w.byte(OP_F32_REINTERPRET_I32);
}

/**
 * Store one packed member. `pushAddr` re-materializes the base address and
 * `pushValue` re-materializes the member's wasm value, each every time the
 * assembly needs them (the address and value are CONSUMED per byte, so both
 * callbacks fire `bytes` times); both must be side-effect-free re-pushes of
 * values the caller holds in locals or params. The value reinterprets to
 * its integer form per byte (the reinterpret consumes, so every byte
 * re-pushes and re-reinterprets), then stores low-first.
 */
export function emitPackedStoreFrom(w: ByteWriter, pushAddr: () => void, pushValue: () => void, slot: SlotWidth, aligned: boolean, base = 0): void {
  if (aligned) {
    pushAddr();
    pushValue();
    emitSlotStore(w, slot, base);
    return;
  }
  // The load side's guard: a v128 member never byte-assembles.
  if (slot.wasm === "v128") throw new Error("internal: a v128 member needs a 16-byte-aligned placement");
  const intWasm: "i32" | "i64" = slot.wasm === "i64" || slot.wasm === "f64" ? "i64" : "i32";
  const count = intWasm === "i64" ? 8 : slot.size;
  for (let k = 0; k < count; k++) {
    pushAddr();
    pushValue();
    if (intWasm === "i64") {
      if (slot.wasm === "f64") w.byte(OP_I64_REINTERPRET_F64);
      if (k > 0) w.byte(OP_I64_CONST).s64(BigInt(k * 8)).byte(OP_I64_SHR_U);
      // The wrap fires EVERY byte: the 8-bit store consumes an i32, and at
      // k = 0 the unshifted value is still the i64 the reinterpret left —
      // the invalid module the audit's f64-member push surfaced.
      w.byte(OP_I32_WRAP_I64);
    } else {
      if (slot.wasm === "f32") w.byte(OP_I32_REINTERPRET_F32);
      if (k > 0) w.byte(OP_I32_CONST).s32(k * 8).byte(OP_I32_SHR_U);
    }
    // The store keeps the shifted value's low byte — no mask needed, the
    // 8-bit store truncates exactly the byte the packed span holds.
    w.byte(OP_I32_STORE8).u32(0).u32((base + k) >>> 0);
  }
}

/** Emit `rho_array_new(typeTag: i32) -> i32`: 24-byte object, cap=4, len=0, data=raw_alloc(cap * slotSize). */
export function emitRhoArrayNewBody(slot: SlotWidth): Uint8Array {
  // param: 0 = typeTag; local: 1 = ptr
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_GET).u32(0);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(4).byte(OP_I32_STORE).u32(2).u32(16); // cap = 4
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(4 * slot.size).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_I32_STORE).u32(2).u32(20); // data
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_array_new_cap(typeTag: i32, n: i32) -> i32`: the `Array.new(n)`
 * constructor — the plain form's 24-byte object, still EMPTY (rho has no
 * default value for a generic T to fill it with), with the data buffer sized
 * for the requested capacity instead of the 4-slot starter. The clamp keeps
 * every downstream invariant the plain form owns: n below the starter
 * (including negative counts — the checker only pins i32, not sign) lands on
 * the same cap-4 object the plain form allocates, so the doubled growth, the
 * free-list law and the disposal walk's "free cap * stride bytes" recovery
 * hold unchanged, and `push` needs no new guard. Capacity is never observable
 * from rho code — only through the amortized push growth, which respects it
 * by construction (the next growth doubles the requested cap). A count whose
 * byte product leaves i32 behaves exactly as `Bytes.new` of the same
 * magnitude does (the allocation itself is the shared edge).
 */
export function emitRhoArrayNewCapBody(slot: SlotWidth): Uint8Array {
  // params: 0 = typeTag, 1 = n; locals: 2 = ptr, 3 = cap
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32]));
  // cap = n < 4 ? 4 : n — an i32-result if (block type 0x7f) leaves the
  // picked value on the stack for the store that follows.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_I32_GE_S);
  w.byte(OP_IF).byte(0x7f);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_END);
  w.byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_GET).u32(0);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_STORE).u32(2).u32(16); // cap
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_I32_STORE).u32(2).u32(20); // data
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_*_fill_new(tag?, byte: i32, n: i32) -> i32`: the bulk-fill twin
 * of `rho_array_new` / `rho_bytes_new` (bulkfill.ts). Allocates the object
 * exactly like the ordinary allocation (rho_alloc(24, tag), data =
 * rho_raw_alloc(cap * stride), cap starting at the same initial capacity) and
 * paints data[0 .. len*stride) with one `memory.fill` of the value byte.
 * len = max(0, n) — the counting loop the recognition replaced ran exactly
 * max(0, n) pushes; cap = max(len, initCap) keeps the disposal walk's
 * "free cap * stride bytes" law true for the real allocation size, so later
 * pushes behave identically (only their growth timing differs — allocation
 * timing is not observable).
 */
export function emitRhoFillNewBody(stride: number, withTag: boolean, initCap: number): Uint8Array {
  // params: [tag] byte n; locals: ptr, len, cap, data
  const byteL = withTag ? 1 : 0;
  const nL = byteL + 1;
  const ptrL = nL + 1;
  const lenL = nL + 2;
  const capL = nL + 3;
  const dataL = nL + 4;
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  // len = n > 0 ? n : 0
  w.byte(OP_LOCAL_GET).u32(nL).byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_GET).u32(nL).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(lenL);
  // cap = len < initCap ? initCap : len
  w.byte(OP_I32_CONST).s32(initCap).byte(OP_LOCAL_GET).u32(lenL).byte(OP_LOCAL_GET).u32(lenL).byte(OP_I32_CONST).s32(initCap).byte(OP_I32_LT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(capL);
  // ptr = rho_alloc(24, tag)
  w.byte(OP_I32_CONST).s32(24);
  if (withTag) {
    w.byte(OP_LOCAL_GET).u32(0);
  } else {
    w.byte(OP_I32_CONST).s32(BYTES_TYPE_TAG);
  }
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(ptrL);
  // data = rho_raw_alloc(cap * stride)
  w.byte(OP_LOCAL_GET).u32(capL).byte(OP_I32_CONST).s32(stride).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(dataL);
  // memory.fill(data, byte, len * stride); a zero length fills nothing
  // (memory.fill takes ONE memory-index immediate — unlike memory.copy's two).
  w.byte(OP_LOCAL_GET).u32(dataL).byte(OP_LOCAL_GET).u32(byteL).byte(OP_LOCAL_GET).u32(lenL).byte(OP_I32_CONST).s32(stride).byte(OP_I32_MUL);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_FILL).byte(0x00);
  // len / cap / data, then the object.
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_LOCAL_GET).u32(lenL).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_LOCAL_GET).u32(capL).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_LOCAL_GET).u32(dataL).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_array_fill_val{1,8,8f}(tag: i32, value, n: i32) -> i32`: the
 * `Array.new(count, fill)` constructor — the bulk-fill twin's object law
 * (`rho_alloc(24, tag)`, `cap = max(len, 4)`, `data = rho_raw_alloc(cap *
 * stride)`, `len = max(0, n)`) with a slot-store loop instead of one
 * `memory.fill`: `fill` may be ANY value (a non-uniform bit pattern is not
 * expressible as a fill byte), so each slot takes a full-width store of the
 * same value. The lowerer traps a negative count at the call site (the
 * located record — a length is not a hint), so `n` arrives non-negative and
 * the `max(0, n)` guard is dead code kept for the object law's shape. Value
 * elements only: the heap-typed fill (string/enum/tuple slots sharing one
 * object) rides `rho_array_fill_val_h`, whose loop takes a reference per
 * slot.
 */
export function emitRhoFillValBody(slot: SlotWidth): Uint8Array {
  // params: 0 = tag, 1 = value (slot.wasm), 2 = n; locals: 3 = ptr, 4 = len,
  // 5 = cap, 6 = data, 7 = i
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  // len = n > 0 ? n : 0
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(4);
  // cap = len < 4 ? 4 : len
  w.byte(OP_I32_CONST).s32(4).byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(4).byte(OP_I32_LT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(5);
  // ptr = rho_alloc(24, tag); data = rho_raw_alloc(cap * slot.size)
  w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_GET).u32(0);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(6);
  // len / cap / data into the object header.
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_STORE).u32(2).u32(20);
  // data[i * slot.size] = value for i in 0..len.
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(1);
  emitSlotStore(w, slot);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_array_fill_val_h(tag: i32, value: i32, n: i32) -> i32`: the
 * word-slot fill for HEAP-typed fill values (string, enum, tuple). Every slot
 * holds the SAME object, so the ownership the caller transferred (one strong
 * reference) becomes one strong reference per slot: slot 0 takes the
 * caller's, every later slot takes a `rho_dup`. A zero length leaves nothing
 * to hold the caller's reference, so the helper drops it — the balanced law
 * the disposal walk reads back when it drops each slot. Only word slots can
 * be heap-typed, so this helper has no `1`/`8`/`8f` twins.
 */
export function emitRhoFillValHeapBody(): Uint8Array {
  // params: 0 = tag, 1 = value, 2 = n; locals: 3 = ptr, 4 = len, 5 = cap,
  // 6 = data, 7 = i
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  // len = n > 0 ? n : 0
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(4);
  // cap = len < 4 ? 4 : len
  w.byte(OP_I32_CONST).s32(4).byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(4).byte(OP_I32_LT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(5);
  // ptr = rho_alloc(24, tag); data = rho_raw_alloc(cap * 4)
  w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_GET).u32(0);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(4).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(6);
  // len / cap / data into the object header.
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_STORE).u32(2).u32(20);
  // len == 0: nothing owns the caller's reference — drop it here.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  // data[i * 4] = (i == 0 ? value : dup(value)) for i in 0..len.
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DUP));
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(4).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_bytes_copy(dst, src, dOff, sOff, n)`: the bulk-copy twin of the
 * scalar `dst[dOff + i] = src[sOff + i]` counting loop (bulkcopy.ts). The
 * recognition fires only where the bounds law proved every touched byte
 * in-bounds, so with `n > 0` neither side traps; `n <= 0` returns before any
 * address is formed — a zero-iteration scalar loop dereferenced nothing.
 *
 * The one semantic care is overlap: `memory.copy` is a memmove (it copies
 * through an implicit snapshot) while the scalar ascending loop reads and
 * writes byte by byte. They agree everywhere except the direction where the
 * scalar's own earlier stores clobber its reads — destination window above
 * the source window, overlapping — where the scalar SMEARS and memmove does
 * not. That exact case takes a byte loop with the scalar's own order (the
 * same addresses, the same sequence), so every fire is byte-exact against
 * its scalar twin; everything else takes the one bulk instruction. The u32
 * compares are exact within the reachable heap (both windows are proven
 * resident object ranges, no interval wraps).
 */
export function emitRhoBytesCopyBody(): Uint8Array {
  // params: 0 = dst, 1 = src, 2 = dOff, 3 = sOff, 4 = n; locals: 5 = d, 6 = s, 7 = i
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(6);
  // The smear case: d > s && d < s + n (unsigned — both windows are live
  // object ranges, so the wrapped corner is unreachable).
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_GT_U);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_ADD).byte(OP_I32_LT_U);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // The scalar twin's own order: for i in 0..n { mem[d + i] = mem[s + i] }.
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_GE_U).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  w.byte(OP_ELSE);
  // Disjoint or destination-below-source: memmove equals the scalar.
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00); // memory 0 -> memory 0
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_bytes_fill(dst, dOff, val, n)`: the bulk-fill twin of the
 * scalar `dst[dOff + i] = v` counting loop (bulkcopy.ts). One memory.fill of
 * the value's low byte over the proven-in-bounds window — the scalar's
 * `i32.store8` keeps exactly the same low eight bits. `n <= 0` returns before
 * any address is formed, so the rewrite can never add a trap the scalar loop
 * (which ran zero iterations and dereferenced nothing) did not have.
 */
export function emitRhoBytesFillBody(): Uint8Array {
  // params: 0 = dst, 1 = dOff, 2 = val, 3 = n; no locals
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_FILL).byte(0x00);
  w.byte(OP_END);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_words_copy(dst, src, dOff, sOff, n)` and its wide twin
 * `__rho_wides_copy(...)` (`wide` picks the 8-byte slot's i64 moves): the
 * word/wide-slot twins of `__rho_bytes_copy` (bulkcopy.ts's word-slot
 * generalization). The offsets and count ride in ELEMENT units — the
 * recognition's index forms are element indices, so the helper scales them
 * by the slot stride once at entry (`d = data + dOff * stride`), and the
 * bulk `memory.copy` moves `n * stride` bytes. Everything else is the byte
 * helper's own law, restated for the wider slots:
 *
 * - The recognition fires only where the bounds law proved every touched
 *   ELEMENT index in range, so with `n > 0` neither window leaves its
 *   object's data region; `n <= 0` returns before any address is formed —
 *   a zero-iteration scalar loop dereferenced nothing.
 * - Overlap: `memory.copy` is a memmove while the scalar ascending loop
 *   reads-then-writes element by element; they agree except where the
 *   scalar's own earlier stores clobber its later reads — destination
 *   window above the source window, overlapping — where the scalar SMEARS
 *   and memmove does not. That exact case takes the scalar's own order
 *   (whole slot loads/stores, the same addresses in the same sequence), so
 *   every fire is element-exact against its scalar twin. The byte windows
 *   of the two slots (d .. d + n*stride, s .. s + n*stride) are what the
 *   unsigned compares name — both windows are live object ranges, so no
 *   interval wraps.
 * - The `8` and `8f` slot widths share the wide twin: the move carries the
 *   slot's raw bits either way (an f64 slot rides i64 load/store bit-exact
 *   — the same law the fill/fill-new bodies' shared strides keep).
 */
export function emitRhoWordsCopyBody(wide: boolean): Uint8Array {
  // params: 0 = dst, 1 = src, 2 = dOff, 3 = sOff, 4 = n
  // locals: 5 = d, 6 = s, 7 = i — all i32 (the wide slot's value moves
  // stack-direct: one i64 load feeds one i64 store, no scratch local)
  const stride = wide ? 8 : 4;
  const ldst = loadOp(wide ? "i64" : "i32");
  const sst = storeOp(wide ? "i64" : "i32");
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32]));
  // if n > 0: d = dst.data + dOff * stride; s = src.data + sOff * stride
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(stride).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(stride).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(6);
  // The smear case: d > s && d < s + n * stride (unsigned — both windows
  // are live object ranges, so the wrapped corner is unreachable).
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_GT_U);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(stride).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(OP_I32_LT_U);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // The scalar twin's own order: for i in 0..n { mem[d + i*stride] =
  // mem[s + i*stride] } — whole slot moves, the same addresses, the same
  // sequence.
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_GE_U).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(stride).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(stride).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(ldst.op).u32(ldst.align).u32(0);
  w.byte(sst.op).u32(sst.align).u32(0);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  w.byte(OP_ELSE);
  // Disjoint or destination-below-source: memmove equals the scalar.
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(stride).byte(OP_I32_MUL);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00); // memory 0 -> memory 0
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_array_alloc_new{,8,1}(tag, n) -> i32`: `rho_array_new`'s
 * object law with the length already set and NO data fill — the
 * construction allocation the fill-then-overwrite fusion (bulkcopy.ts)
 * emits when a copy provably writes every cell of the fresh buffer, so
 * the zero fill the construction law paints is dead and skipping it
 * loses nothing. The object state ({len, cap, data}, `cap = max(len, 4)`,
 * `data = rho_raw_alloc(cap * stride)`) is exactly `rho_array_fill_val`'s
 * modulo the data bytes: every cell is written by the fused copy before
 * any read (the whole-window proof), a zero length leaves no cells, and
 * the scalar slots moved are never heap-typed (the recognition refuses
 * heap elements), so no ownership walks the uninit bytes either. The
 * stride picks the twin: 4 word slots, 8 the wide (i64/f64 shared), 1 the
 * byte-packed array.
 */
export function emitRhoArrayAllocNewBody(stride: number): Uint8Array {
  // params: 0 = tag, 1 = n; locals: 2 = ptr, 3 = len, 4 = cap, 5 = data
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  // len = n > 0 ? n : 0
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(3);
  // cap = len < 4 ? 4 : len
  w.byte(OP_I32_CONST).s32(4).byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(4).byte(OP_I32_LT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(4);
  // ptr = rho_alloc(24, tag); data = rho_raw_alloc(cap * stride)
  w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_GET).u32(0);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(stride).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(5);
  // len / cap / data into the object header. No fill: the fused copy
  // writes every cell before any read (bulkcopy.ts's whole-window proof).
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * The array-buffer grow-to-class cap fill (the string lever's law,
 * generalized to every collection buffer): inside a push-growth branch, pick
 * the fresh buffer's capacity into `newCapL`.
 *
 * Above the fine band the classes are powers of two (256 B .. 32 MiB), and a
 * DOUBLED cap (`2 * cap` elements at `stride` bytes) straddles a class
 * boundary whenever the stride is not itself a power-of-two-friendly width:
 * `rho_raw_alloc(newCap * stride)` then reserves the next power of two — up
 * to a block twice the bytes the live elements need. So when the request's
 * class is one of the table's power-of-two classes, the capacity rounds UP to
 * fill that class exactly (`classSize(idx) / stride`, floor — the request
 * `newCap * stride` then lands inside the class it names and still covers the
 * needed element count, since a class size is >= the request that named it).
 * Invariants, in order: the stored cap is always >= the length the growth
 * serves (needed = len + 1, and a class size is >= the request); the
 * free-list law's "stated size never overstates the block" holds exactly
 * (the stated `cap * stride` IS the request the block was allocated with);
 * and growth stays amortized (each realloc lands one class above the last,
 * so a growing array copies O(total) bytes overall, the doubling chain's own
 * bound).
 *
 * Below class 14 (the 224 B fine-band top) the doubling stands unchanged —
 * the fine classes make the straddle at most one 8-step, and the fine-band
 * cap sequence is pinned behavior (the string law's own exception). At class
 * 32+ (requests of 32 MiB and up) the table is skipped and the oversized
 * path reserves the request exactly, so there is nothing to fill — doubling
 * stands there too. `lenL` holds the length local, `capL` the capacity local
 * the fallback doubles, `idxL` a scratch local (the small-copy loop's
 * counter at every call site — first written after the growth block).
 */
export function emitGrowBufferCapToClass(w: ByteWriter, lenL: number, capL: number, newCapL: number, stride: number, idxL: number): void {
  // idx = __rho_class_index(stride * (len + 1)): the ladder is
  // align-invariant — every class size is a multiple of 8, so no class size
  // lies in [x, align8(x)) and the un-aligned product names the class the
  // aligned request lands in (the string law's own note).
  w.byte(OP_LOCAL_GET).u32(lenL);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(stride);
  w.byte(OP_I32_MUL);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_INDEX));
  w.byte(OP_LOCAL_SET).u32(idxL);
  // 14 <= idx < FREE_LIST_CLASSES: the power-of-two band (256 B .. 32 MiB).
  w.byte(OP_LOCAL_GET).u32(idxL);
  w.byte(OP_I32_CONST).s32(14);
  w.byte(OP_I32_GE_S);
  w.byte(OP_LOCAL_GET).u32(idxL);
  w.byte(OP_I32_CONST).s32(FREE_LIST_CLASSES);
  w.byte(OP_I32_LT_S);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // newCap = __rho_class_size(idx) / stride: the request fills the class
  // (floor — exact for the 1/2/4/8 slot strides, and for any wider group
  // stride the floored cap keeps the request inside the class it names).
  w.byte(OP_LOCAL_GET).u32(idxL);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_SIZE));
  w.byte(OP_I32_CONST).s32(stride);
  w.byte(binOpOpcode("div", "i32"));
  w.byte(OP_LOCAL_SET).u32(newCapL);
  w.byte(OP_ELSE);
  // Fine band or oversized: the doubling law as it stood.
  w.byte(OP_LOCAL_GET).u32(capL);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_MUL);
  w.byte(OP_LOCAL_SET).u32(newCapL);
  w.byte(OP_END);
}

/**
 * Emit `rho_array_push(a: i32, v)`: appends v, growing to the class-filled
 * cap when needed (the grow-to-class law above), drops a. With
 * `dropReceiver` false (the `_b` borrowed-receiver variants) the body is
 * identical except it leaves the receiver's reference with the caller: the
 * RC pass only picks a borrowed variant when the receiver local provably
 * stays owned across the call, so no drop must happen here.
 */
export function emitRhoArrayPushBody(slot: SlotWidth, dropReceiver = true): Uint8Array {
  // params: 0 = a, 1 = v (i32 word slot / i64 wide slot)
  // locals: 2 = len, 3 = cap, 4 = data, 5 = newCap, 6 = newData, 7 = i
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(16).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(4);

  // if len >= cap: grow — the cap fills the class the request lands in above
  // the fine band (the grow-to-class law), doubling stands below it. Small
  // tables go through the word loop, larger ones through one bulk-memory
  // copy (see RT_BULK_COPY_MIN).
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_GE_S).byte(OP_IF).byte(BLOCK_VOID);
  emitGrowBufferCapToClass(w, 2, 3, 5, slot.size, 7);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(RT_BULK_COPY_MIN / slot.size).byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(6); // dst = newData
  w.byte(OP_LOCAL_GET).u32(4); // src = data
  w.byte(OP_LOCAL_GET).u32(2); // len bytes = len * slotSize
  w.byte(OP_I32_CONST).s32(slot.size);
  w.byte(OP_I32_MUL);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00); // memory 0 -> memory 0
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_I32_ADD);
  emitSlotLoad(w, slot);
  emitSlotStore(w, slot);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  w.byte(OP_END);
  // The old buffer (cap * slotSize bytes) goes back to its free list. Byte
  // slots state cap * 1, so the 4-byte starter buffer lands below the
  // 16-byte minimum class: guard it explicitly (like rho_bytes_push and the
  // drop walk's bytes branch) instead of relying on the bump reservation
  // reserving the full class — a block is never listed at a class above what
  // the stated size proves it can hold.
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(7);
  if (slot.byte === true) {
    w.byte(OP_LOCAL_GET).u32(7);
    w.byte(OP_I32_CONST).s32(16);
    w.byte(OP_I32_LT_U);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_ELSE);
    emitFreeListPush(w, 4, 7, 3, 7, true); // the old raw data buffer
    w.byte(OP_END);
  } else {
    emitFreeListPush(w, 4, 7, 3, 7, true); // the old raw data buffer
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_END);

  // data[len] = v; len += 1
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(1);
  emitSlotStore(w, slot);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_I32_STORE).u32(2).u32(12);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_array_pop(a: i32) -> slot`: decrements len, returns data[len],
 * drops a. Popping an empty array is out of bounds too (len - 1 wraps), so
 * the checked body compares the new length against the old one before the
 * store — the record then reads "index -1 out of bounds (length 0)".
 */
export function emitRhoArrayPopBody(slot: SlotWidth, dropReceiver = true, checked = true): Uint8Array {
  // param: 0 = a; locals: 1 = newLen (i32), 2 = val (slot width)
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, valTypeByte(slot.wasm)]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_LOCAL_SET).u32(1);
  if (checked) {
    // The old length is still in memory (the store below has not run), so the
    // trap's length operand reads the pre-pop count.
    emitBoundsCheck(w, 1, 0, "staged");
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_I32_ADD);
  emitSlotLoad(w, slot);
  w.byte(OP_LOCAL_SET).u32(2);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_END);
  return w.bytes;
}

/**
 * Element access and Array length have no runtime bodies: every call site
 * expands in place (the section below). The bodies the expansions must
 * reproduce — address arithmetic, the staged bounds check, the receiver
 * drop, the heap element's dup or the overwritten element's drop — are
 * pinned by the inline-access tests, and the demand-driven inclusion treats
 * an inlined site as calling `rho_dup` / `rho_drop` / `__rho_trap` directly.
 * The pop and Bytes-get helpers below stay runtime calls (pop has no
 * in-place expansion), and the bytes/map/set length trio keeps its one
 * shared body.
 */
