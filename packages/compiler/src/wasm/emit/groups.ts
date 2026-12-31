// The inline value-struct array family (the group bodies) and the collection length body.

import { BLOCK_VOID, OP_BLOCK, OP_BR, OP_BR_IF, OP_CALL, OP_ELSE, OP_END, OP_I32_ADD, OP_I32_AND, OP_I32_CONST, OP_I32_EQZ, OP_I32_GE_S, OP_I32_GT_S, OP_I32_GT_U, OP_I32_LOAD, OP_I32_LOAD8_U, OP_I32_LT_S, OP_I32_LT_U, OP_I32_MUL, OP_I32_SHR_U, OP_I32_STORE, OP_I32_STORE8, OP_I32_SUB, OP_I32_WRAP_I64, OP_IF, OP_LOCAL_GET, OP_LOCAL_SET, OP_LOCAL_TEE, OP_LOOP, OP_PREFIX_0FC, OP_SELECT, RT_BULK_COPY_MIN, SUB_MEMORY_COPY } from "./ops.js";
import { BYTES_TYPE_TAG, WasmVal } from "../../types.js";
import { ByteWriter, encodeLocals, ValType, valTypeByte } from "../encoder.js";
import { BYTE_SLOT, F32_SLOT, F64_SLOT, HALF_SLOT, SlotWidth, V128_SLOT, WIDE_SLOT, WORD_SLOT, emitGrowBufferCapToClass, emitPackedLoadInto, emitPackedStoreFrom, emitRhoArrayNewBody, emitRhoArrayNewCapBody, emitSlotLoad, emitSlotStore, packedMemberAligned } from "./collections.js";
import { FN_RHO_ALLOC, FN_RHO_DROP, FN_RHO_DUP, FN_RHO_RAW_ALLOC } from "./ordinals.js";
import { GroupArrayLayout, GroupArrayMember, UnboxedMember, UnboxedStructLayout, layoutFromWidths, parseFixArrayHelper, parseGroupArrayHelper, parseUnboxedArrayHelper } from "../../grouparray.js";
import { emitAllocSiteArg, emitFreeListPush } from "./alloc.js";
import { emitBoundsCheck } from "./traps.js";
import { rt } from "./state.js";

// ---------------------------------------------------------------------------
// Inline value-struct arrays — the group family (`...g` + width letters).
//
// An `Array[T]` whose T is a value struct (or a fixed array) stores elements
// INLINE in the array's own data buffer, one packed group per element, at
// the layout `grouparray.ts` computes (stride = aligned sizeof(T), never
// below one word). The family mirrors the scalar slots' runtime law: new and
// new_cap share the scalar object law (24-byte object, cap-4 starter,
// cap*stride buffer — the bodies take the stride through a plain SlotWidth),
// push carries the growth law (double, copy, recycle the old buffer at
// cap*stride), pop reads the last element member-wise, and get/set are real
// runtime calls with multi-value results — the scalar twins expand in place,
// but a group's multi-word copy-out has no single-slot expansion shape, so
// the family owns bodies. Members carry no RC words: nothing per element
// exists beyond the bytes, the disposal walk sees exactly the array's own
// object (the shared scalar-array tag), and the buffer recycles understated
// at cap*4 — safe because the stride is never below 4 (the free-list law
// only forbids overstating).
// ---------------------------------------------------------------------------

/**
 * The load/store width one group member speaks: the MEMORY byte width picks
 * the packed forms (1 byte BYTE_SLOT, 2 bytes HALF_SLOT) when the member is
 * narrower than its wasm lane; the word-slot widths keep their real scalar
 * ops (f32 keeps its real width in the group family); a v128 member is the
 * whole 16-byte vector slot (v128.load/store).
 */
export function groupMemberSlot(member: {
  wasm: WasmVal;
  bytes?: number;
  size?: number;
  signed?: boolean;
  type?: { kind: string; name?: string };
}): SlotWidth {
  const bytes = member.bytes ?? member.size ?? 4;
  const signed =
    (member as { signed?: boolean }).signed === true ||
    (member.type !== undefined && (member.type.name === "i8" || member.type.name === "i16"));
  if (bytes === 1) return signed ? { size: 1, wasm: "i32", byte: true, signed: true } : BYTE_SLOT;
  if (bytes === 2) return signed ? { size: 2, wasm: "i32", half: true, signed: true } : HALF_SLOT;
  switch (member.wasm) {
    case "i64":
      return WIDE_SLOT;
    case "f32":
      return F32_SLOT;
    case "f64":
      return F64_SLOT;
    case "v128":
      return V128_SLOT;
    default:
      return WORD_SLOT;
  }
}

/**
 * One group member's load out of a base-address local: the direct form when
 * the layout proves every element address aligned (the word-slot layouts
 * always do), the byte-assembly otherwise — the packed families' law.
 * `pushAddr` re-materializes the base local; the ANSWER lands on the stack.
 */
function emitGroupMemLoad(w: ByteWriter, baseLocal: number, member: GroupArrayMember, aligned: boolean): void {
  const slot = groupMemberSlot(member);
  const pushAddr = (): void => {
    w.byte(OP_LOCAL_GET).u32(baseLocal);
  };
  emitPackedLoadInto(w, pushAddr, slot, aligned, member.offset);
}

/** One group member's store into a base-address local from a value local. */
function emitGroupMemStore(w: ByteWriter, baseLocal: number, valueLocal: number, member: GroupArrayMember, aligned: boolean): void {
  const slot = groupMemberSlot(member);
  const pushAddr = (): void => {
    w.byte(OP_LOCAL_GET).u32(baseLocal);
  };
  const pushValue = (): void => {
    w.byte(OP_LOCAL_GET).u32(valueLocal);
  };
  emitPackedStoreFrom(w, pushAddr, pushValue, slot, aligned, member.offset);
}

/** The group family's alignment predicate: the data buffer is an 8-aligned raw allocation, so the member offset and the stride decide it. */
function groupLayoutAligned(layout: GroupArrayLayout, member: GroupArrayMember): boolean {
  return packedMemberAligned(member.offset, layout.stride, member.bytes);
}

/** Whether one layout member is a TAG-GUARDED handle word (the O/Q letters). */
function isGuardedMember(m: GroupArrayMember): boolean {
  return m.guarded === true;
}

/**
 * One guarded word's tag-guarded RC op over an ELEMENT in memory: read the
 * element's tag word at `base + tagOffset`, and when `(MASK >> tag) & 1` —
 * the `MASK` local holds the variant mask the call site passed — run `body`
 * (everything it pushes it pops; the block stays balanced). Stack order:
 * `i32.shr_u` pops the shift amount first, so the mask pushes before the
 * tag loads.
 */
function emitElementGuardedOp(
  w: ByteWriter,
  MASK: number,
  tagOffset: number,
  basePush: () => void,
  body: () => void,
): void {
  w.byte(OP_LOCAL_GET).u32(MASK);
  basePush();
  w.byte(OP_I32_LOAD).u32(2).u32(tagOffset >>> 0);
  w.byte(OP_I32_SHR_U);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  body();
  w.byte(OP_END);
}

/**
 * The guarded word's DUP, in place: bump the element's handle word at
 * `base + m.offset` under the element tag's guard (the get law — the array
 * keeps its own reference, the returned copy owns the new one). The wide
 * slot's pointer rides its low word (the i64 load wraps for the call).
 */
function emitElementGuardedDup(
  w: ByteWriter,
  MASK: number,
  tagOffset: number,
  m: GroupArrayMember,
  basePush: () => void,
): void {
  emitElementGuardedOp(w, MASK, tagOffset, basePush, () => {
    basePush();
    emitSlotLoad(w, groupMemberSlot(m), m.offset);
    if (m.wasm === "i64") w.byte(OP_I32_WRAP_I64);
    w.byte(OP_CALL).u32(rt(FN_RHO_DUP));
  });
}

/**
 * The guarded word's RELEASE, in place: drop the element's OLD handle word
 * at `base + m.offset` under the element tag's guard (the set law — the
 * overwritten word leaves), then the caller's store replaces it. The wide
 * slot's pointer rides its low word.
 */
function emitElementGuardedDrop(
  w: ByteWriter,
  MASK: number,
  tagOffset: number,
  m: GroupArrayMember,
  basePush: () => void,
): void {
  emitElementGuardedOp(w, MASK, tagOffset, basePush, () => {
    basePush();
    emitSlotLoad(w, groupMemberSlot(m), m.offset);
    if (m.wasm === "i64") w.byte(OP_I32_WRAP_I64);
    w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
  });
}

/** Emit `rho_array_newg<sig>(tag: i32) -> i32` — the scalar object law at the group stride. */
function emitGroupArrayNewBody(layout: GroupArrayLayout): Uint8Array {
  return emitRhoArrayNewBody({ size: layout.stride, wasm: "i32" } as SlotWidth);
}

/** Emit `rho_array_new_capg<sig>(tag: i32, n: i32) -> i32` — the scalar cap law at the group stride. */
function emitGroupArrayNewCapBody(layout: GroupArrayLayout): Uint8Array {
  return emitRhoArrayNewCapBody({ size: layout.stride, wasm: "i32" } as SlotWidth);
}

/** Emit `rho_array_pushg<sig>(a: i32, <members>)` — the growth law, then a member-wise store. */
function emitGroupArrayPushBody(layout: GroupArrayLayout): Uint8Array {
  const n = layout.members.length;
  // params: 0 = a, 1..n = members; locals: len, cap, data, newCap, newData, i, base
  const LEN = n + 1;
  const CAP = n + 2;
  const DATA = n + 3;
  const NEWCAP = n + 4;
  const NEWDATA = n + 5;
  const I = n + 6;
  const BASE = n + 7;
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(LEN);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(16).byte(OP_LOCAL_SET).u32(CAP);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(DATA);

  // if len >= cap: grow — the cap fills the class the request lands in above
  // the fine band (the grow-to-class law, the string lever's generalization;
  // non-pow2 strides are exactly where doubling straddled), doubling stands
  // below it. The live prefix copies bulk or member-wise, the old buffer
  // (cap * stride bytes, always >= the 16-byte minimum class) goes back to
  // its free list.
  w.byte(OP_LOCAL_GET).u32(LEN).byte(OP_LOCAL_GET).u32(CAP).byte(OP_I32_GE_S).byte(OP_IF).byte(BLOCK_VOID);
  emitGrowBufferCapToClass(w, LEN, CAP, NEWCAP, layout.stride, I);
  w.byte(OP_LOCAL_GET).u32(NEWCAP).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(NEWDATA);
  w.byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_CONST).s32(RT_BULK_COPY_MIN / layout.stride).byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(NEWDATA);
  w.byte(OP_LOCAL_GET).u32(DATA);
  w.byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(I);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(I).byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  for (const m of layout.members) {
    if (groupLayoutAligned(layout, m)) {
      w.byte(OP_LOCAL_GET).u32(NEWDATA).byte(OP_LOCAL_GET).u32(I).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD);
      w.byte(OP_LOCAL_GET).u32(DATA).byte(OP_LOCAL_GET).u32(I).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD);
      emitSlotLoad(w, groupMemberSlot(m), m.offset);
      emitSlotStore(w, groupMemberSlot(m), m.offset);
    } else {
      // The copy needs no re-materializable value: byte moves in lockstep,
      // one load and one store per byte (the member spans match byte for
      // byte — the layout is the same on both buffers).
      for (let b = 0; b < m.bytes; b++) {
        w.byte(OP_LOCAL_GET).u32(DATA).byte(OP_LOCAL_GET).u32(I).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD);
        w.byte(OP_I32_LOAD8_U).u32(0).u32((m.offset + b) >>> 0);
        w.byte(OP_LOCAL_GET).u32(NEWDATA).byte(OP_LOCAL_GET).u32(I).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD);
        w.byte(OP_I32_STORE8).u32(0).u32((m.offset + b) >>> 0);
      }
    }
  }
  w.byte(OP_LOCAL_GET).u32(I).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(I);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(CAP).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(BASE);
  emitFreeListPush(w, DATA, BASE, CAP, BASE, true); // the old raw data buffer
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(NEWCAP).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(NEWDATA).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(NEWDATA).byte(OP_LOCAL_SET).u32(DATA);
  w.byte(OP_END);

  // data[len] = the members, each at its own offset and width; len += 1.
  w.byte(OP_LOCAL_GET).u32(DATA).byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(BASE);
  for (let k = 0; k < n; k++) {
    const m = layout.members[k]!;
    emitGroupMemStore(w, BASE, k + 1, m, groupLayoutAligned(layout, m));
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_array_popg<sig>(a: i32) -> <members>` — the last element, member-wise. */
function emitGroupArrayPopBody(layout: GroupArrayLayout, checked = true): Uint8Array {
  // param: 0 = a; locals: 1 = newLen, 2 = base
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_LOCAL_SET).u32(1);
  if (checked) {
    // The old length is still in memory (the store below has not run), so the
    // trap's length operand reads the pre-pop count — the scalar pop's law.
    emitBoundsCheck(w, 1, 0, "staged");
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(2);
  // Member 0 first: the multi-value collect pops the LAST member first, so
  // member 0 must sit at the bottom of the operand frame (the call law).
  for (const m of layout.members) {
    emitGroupMemLoad(w, 2, m, groupLayoutAligned(layout, m));
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_array_fill_valg<sig>(tag: i32, <members>, n: i32) -> i32` — the
 * `Array.new(n, value)` constructor's group form: the bulk-fill object law
 * (cap = max(len, 4), data = raw_alloc(cap * stride)) with one member-wise
 * store loop over the n slots. The caller traps a negative count at the call
 * site, so n arrives non-negative; len = max(0, n) keeps the guard's law
 * regardless.
 */
function emitGroupArrayFillValBody(layout: GroupArrayLayout): Uint8Array {
  const n = layout.members.length;
  const hasGuarded = layout.members.some(isGuardedMember);
  // params: 0 = tag, 1..n = members, n+1 = len (n+2 = MASK when guarded);
  // locals: ptr, len, cap, data, i, base — one slot FURTHER when guarded,
  // so the ptr local never overwrites the mask param: the pre-cure shape
  // shared slot n+2 between them, the alloc's store clobbered the mask
  // before the paint loop's guarded dup read it, and every painted element
  // shared one un-dup'd handle (the disposal then freed the first slot's
  // object under the others).
  const MASK_OFF = hasGuarded ? 1 : 0;
  const LEN = n + 1;
  const PTR = n + 2 + MASK_OFF;
  const LENL = n + 3 + MASK_OFF;
  const CAP = n + 4 + MASK_OFF;
  const DATA = n + 5 + MASK_OFF;
  const I = n + 6 + MASK_OFF;
  const BASE = n + 7 + MASK_OFF;
  const MASKP = n + 2;
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ...(hasGuarded ? [ValType.I32] : [])]));
  // len = n > 0 ? n : 0 (mirrors the scalar fill's clamp)
  w.byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(LENL);
  // cap = len < 4 ? 4 : len
  w.byte(OP_I32_CONST).s32(4).byte(OP_LOCAL_GET).u32(LENL).byte(OP_LOCAL_GET).u32(LENL).byte(OP_I32_CONST).s32(4).byte(OP_I32_LT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(CAP);
  // ptr = rho_alloc(24, tag) — the plain scalar-array tag (group arrays share it)
  w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_GET).u32(0);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(PTR);
  // data = rho_raw_alloc(cap * stride)
  w.byte(OP_LOCAL_GET).u32(CAP).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(DATA);
  // len == 0: nothing owns the caller's TRANSFERRED reference — drop its
  // guarded words here (the heap `rho_array_fill_val_h` twin's law), under
  // the value's own tag word.
  if (hasGuarded) {
    w.byte(OP_LOCAL_GET).u32(LENL).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
    for (let k = 0; k < n; k++) {
      const m = layout.members[k]!;
      if (m.guarded !== true) continue;
      w.byte(OP_LOCAL_GET).u32(MASKP);
      w.byte(OP_LOCAL_GET).u32(1); // the element tag word (member 0's param)
      w.byte(OP_I32_SHR_U);
      w.byte(OP_I32_CONST).s32(1);
      w.byte(OP_I32_AND);
      w.byte(OP_IF).byte(BLOCK_VOID);
      w.byte(OP_LOCAL_GET).u32(k + 1);
      if (m.wasm === "i64") w.byte(OP_I32_WRAP_I64);
      w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
      w.byte(OP_END);
    }
    w.byte(OP_END);
  }
  // every slot paints member-wise; a zero length paints nothing
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(I);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(I).byte(OP_LOCAL_GET).u32(LENL).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(DATA).byte(OP_LOCAL_GET).u32(I).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(BASE);
  for (let k = 0; k < n; k++) {
    const m = layout.members[k]!;
    // A guarded word dups for every painted element EXCEPT THE FIRST: slot 0
    // takes the caller's transferred reference itself (the heap
    // `rho_array_fill_val_h` twin's law — the body owns one strong reference
    // and turns it into one per slot), every later slot takes a `rho_dup`,
    // both under the element tag's guard, the tag read straight off the
    // member-0 param.
    if (m.guarded === true) {
      w.byte(OP_LOCAL_GET).u32(MASKP);
      w.byte(OP_LOCAL_GET).u32(1); // the element tag word (member 0's param)
      w.byte(OP_I32_SHR_U);
      w.byte(OP_I32_CONST).s32(1);
      w.byte(OP_I32_AND);
      w.byte(OP_IF).byte(BLOCK_VOID);
      w.byte(OP_LOCAL_GET).u32(I).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
      w.byte(OP_ELSE);
      w.byte(OP_LOCAL_GET).u32(k + 1);
      if (m.wasm === "i64") w.byte(OP_I32_WRAP_I64);
      w.byte(OP_CALL).u32(rt(FN_RHO_DUP));
      w.byte(OP_END);
      w.byte(OP_END);
    }
    emitGroupMemStore(w, BASE, k + 1, m, groupLayoutAligned(layout, m));
  }
  w.byte(OP_LOCAL_GET).u32(I).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(I);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  // len / cap / data, then the object.
  w.byte(OP_LOCAL_GET).u32(PTR).byte(OP_LOCAL_GET).u32(LENL).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(PTR).byte(OP_LOCAL_GET).u32(CAP).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(PTR).byte(OP_LOCAL_GET).u32(DATA).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(PTR);
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_array_getg<sig>(a: i32, i: i32[, mask]) -> <members>` — one element, member-wise. A GUARDED element's handle words dup under the element tag's guard (param 2 carries the variant mask; the plain family's no-op heap flag word is the same slot). */
function emitGroupArrayGetBody(layout: GroupArrayLayout, checked: boolean, dropReceiver: boolean): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  // param: 0 = a, 1 = idx, 2 = mask (guarded family); the base lives in the
  // body's own declared local (params.length = 3) whenever the layout carries
  // a guarded member — reusing the mask param's slot (the pre-cure shape)
  // let the base's store overwrite the mask word, and every guard test then
  // shifted the BASE POINTER (8-aligned, bit 0 = 0) instead of the mask: the
  // guarded dup never fired. A plain layout keeps the old reuse (the mask
  // word is dead there; the emission stays byte-identical).
  const MASK = 2;
  const hasGuarded = layout.members.some(isGuardedMember);
  const BASE = hasGuarded ? 3 : 2;
  const tagOffset = layout.members[0]?.offset ?? 0;
  if (checked) {
    emitBoundsCheck(w, 1, 0, "staged");
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(BASE);
  for (const m of layout.members) {
    // The guarded dup rides BEFORE the member's result load: the bump needs
    // the base address local, which stays intact across the block.
    if (m.guarded === true) {
      emitElementGuardedDup(w, MASK, tagOffset, m, () => {
        w.byte(OP_LOCAL_GET).u32(BASE);
      });
    }
    emitGroupMemLoad(w, BASE, m, groupLayoutAligned(layout, m));
  }
  if (dropReceiver) {
    // The owned-call law: the caller transferred a reference it gave up (the
    // `loadLocal`-dup shape rc-insert keeps balanced) and the body releases
    // it. The `_b` twin skips this — its caller passes a kept reference
    // under `borrowRecv` (the view's owner word, the binding's own local),
    // the scalar twins' law.
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_array_setg<sig>(a: i32, i: i32, <members>[, mask])` — one element write, member-wise (the `_b` twin skips the release). A GUARDED element's overwritten handle words release under the OLD element tag's guard BEFORE any store (the new tag word would clobber the guard's read). */
function emitGroupArraySetBody(layout: GroupArrayLayout, checked: boolean, dropReceiver = true): Uint8Array {
  const n = layout.members.length;
  // params: 0 = a, 1 = idx, 2..2+n = members, 2+n = mask (guarded family);
  // the base lives in the body's own declared local (params.length = n+3)
  // whenever the layout carries a guarded member — reusing the mask param's
  // slot (the pre-cure shape) let the base's store overwrite the mask word
  // BEFORE the release pass read it, and every guard test then shifted the
  // BASE POINTER (8-aligned, bit 0 = 0) instead of the mask: the guarded
  // release never fired and every overwritten handle leaked. A plain layout
  // keeps the old reuse (the mask word is dead there; the emission stays
  // byte-identical).
  const hasGuarded = layout.members.some(isGuardedMember);
  const BASE = hasGuarded ? n + 3 : n + 2;
  const MASK = n + 2;
  const tagOffset = layout.members[0]?.offset ?? 0;
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  if (checked) {
    emitBoundsCheck(w, 1, 0, "staged");
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(BASE);
  // The old words' release pass: every guarded member's word drops under
  // the tag still in memory (this pass runs before ANY store, so the old
  // element's variant decides the mask's read).
  for (const m of layout.members) {
    if (m.guarded === true) {
      emitElementGuardedDrop(w, MASK, tagOffset, m, () => {
        w.byte(OP_LOCAL_GET).u32(BASE);
      });
    }
  }
  for (let k = 0; k < n; k++) {
    const m = layout.members[k]!;
    emitGroupMemStore(w, BASE, k + 2, m, groupLayoutAligned(layout, m));
  }
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

/** Valtype byte the group-family signatures speak (module level: the builder runs per module). */
const GROUP_I32 = ValType.I32;

// ---------------------------------------------------------------------------
// The fixed-array access family (`rho_fix_getg<sig>` / `rho_fix_setg<sig>`).
//
// A fixed array's runtime-indexed element access over a MEMORY-BACKED
// receiver — the elements are the object's own bytes at `off + idx * stride`
// (a heap struct's inline field, or the by-index loop's snapshot buffer).
// The body is the static length's whole bounds story: one unsigned compare
// of the index against the length parameter and the OOB trap (negatives wrap
// huge and take the same branch), then the member loads or stores at the
// layout the suffix spells. The object reference rides the owned-call law —
// the body releases it with `rho_drop`, and the disposal walk frees the
// buffer (every member a scalar) exactly once.
// ---------------------------------------------------------------------------

/** Emit `rho_fix_getg<sig>(obj, off, idx, len, stride) -> <members>` (the `_b` twin skips the release). */
function emitFixArrayGetBody(layout: GroupArrayLayout, dropReceiver: boolean, safe = false): Uint8Array {
  const w = new ByteWriter();
  // params: 0 = obj, 1 = off, 2 = idx, 3 = len, 4 = stride; local: 5 = base
  w.raw(encodeLocals([ValType.I32]));
  emitBoundsCheck(w, 2, 0, "staged", 3);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_MUL);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(5);
  for (const m of layout.members) {
    // The safe twin (the site's static proof failed — a packed chain whose
    // offsets break the member's natural alignment) assembles bytes; the
    // direct form keeps the word ops the aligned layouts always speak.
    emitGroupMemLoad(w, 5, m, !safe);
  }
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_fix_setg<sig>(obj, off, idx, len, stride, <members>)` (the `_b` twin skips the release). */
function emitFixArraySetBody(layout: GroupArrayLayout, dropReceiver: boolean, safe = false): Uint8Array {
  const n = layout.members.length;
  // params: 0 = obj, 1 = off, 2 = idx, 3 = len, 4 = stride, 5..5+n = members; local: 5+n = base
  const BASE = n + 5;
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  emitBoundsCheck(w, 2, 0, "staged", 3);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_MUL);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(BASE);
  for (let k = 0; k < n; k++) {
    const m = layout.members[k]!;
    emitGroupMemStore(w, BASE, k + 5, m, !safe);
  }
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

/**
 * One fixed-array helper descriptor, built from its name — the same law the
 * group family's builder carries: the parsed suffix IS the layout, so the
 * name the lowering emitted fully determines the signature and the body.
 * The `_b` twin keeps the check and drops nothing (the borrowed-receiver
 * law: the caller keeps its own reference across the calls).
 */
export function buildFixArrayHelper(name: string): {
  name: string;
  params: number[];
  results: number[];
  calls: string[];
  body: (indexOf: (name: string) => number) => Uint8Array;
} {
  const parsed = parseFixArrayHelper(name)!;
  // The parsed suffix IS the layout — `g` re-derives the word-slotted law,
  // `p` the packed one — so the name carries everything the body needs, the
  // safe marker included.
  const layout = parsed.layout;
  const memberParams = parsed.widths.map((wasm) => valTypeByte(wasm));
  const calls = parsed.borrowed ? ["__rho_trap"] : ["rho_drop", "__rho_trap"];
  if (parsed.kind === "get") {
    return {
      name,
      params: [GROUP_I32, GROUP_I32, GROUP_I32, GROUP_I32, GROUP_I32],
      results: memberParams,
      calls,
      body: () => emitFixArrayGetBody(layout, !parsed.borrowed, parsed.safe),
    };
  }
  return {
    name,
    params: [GROUP_I32, GROUP_I32, GROUP_I32, GROUP_I32, GROUP_I32, ...memberParams],
    results: [],
    calls,
    body: () => emitFixArraySetBody(layout, !parsed.borrowed, parsed.safe),
  };
}

/**
 * One group-family helper descriptor, built from its name: the parsed suffix
 * IS the layout (the flattened member widths, offsets re-derived by the
 * shared law), so the name the lowering emitted fully determines the
 * signature and the body. The `calls` edges are fixed runtime names only.
 */
export function buildGroupArrayHelper(name: string): {
  name: string;
  params: number[];
  results: number[];
  calls: string[];
  body: (indexOf: (name: string) => number) => Uint8Array;
} {
  const parsed = parseGroupArrayHelper(name)!;
  const layout = parsed.layout ?? layoutFromWidths(parsed.widths);
  const memberParams = parsed.widths.map((wasm) => valTypeByte(wasm));
  switch (parsed.kind) {
    case "new":
      return { name, params: [GROUP_I32], results: [GROUP_I32], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitGroupArrayNewBody(layout) };
    case "new_cap":
      return { name, params: [GROUP_I32, GROUP_I32], results: [GROUP_I32], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitGroupArrayNewCapBody(layout) };
    case "fill":
      // The GUARDED family carries the variant mask in a trailing word (the
      // plain family has no trailing word, so the guarded fill ADDS one).
      return {
        name,
        params: [GROUP_I32, ...memberParams, GROUP_I32, ...(layout.members.some(isGuardedMember) ? [GROUP_I32] : [])],
        results: [GROUP_I32],
        calls: ["rho_alloc", "rho_raw_alloc"],
        body: () => emitGroupArrayFillValBody(layout),
      };
    case "push":
      return { name, params: [GROUP_I32, ...memberParams], results: [], calls: ["rho_drop", "rho_raw_alloc", "__rho_class_size", "__rho_class_index"], body: () => emitGroupArrayPushBody(layout) };
    case "pop":
      return { name, params: [GROUP_I32], results: memberParams, calls: ["rho_drop", "__rho_trap"], body: () => emitGroupArrayPopBody(layout) };
    case "get":
      // The trailing heap-flag word stays in the signature: the lowerer
      // passes it at every site (a constant 0 for groups — nothing to dup),
      // and the body ignores it, so the scalar and group call shapes share
      // one spelling. The `_b` twin skips the receiver release: its caller
      // passes a kept reference under `borrowRecv` (the view's owner word or
      // the binding's own local — the scalar twins' law). The negative-
      // matrix audit found the owned body's release firing under sites that
      // kept the reference — every second element read of an Array whose
      // element is a group read freed memory.
      return {
        name,
        // The trailing word IS the mask for a guarded element (the plain
        // family passes its no-op heap flag there — the lowerer's one call
        // shape covers both).
        params: [GROUP_I32, GROUP_I32, GROUP_I32],
        results: memberParams,
        calls: parsed.unchecked || parsed.borrowed ? [] : ["__rho_trap"],
        body: () => emitGroupArrayGetBody(layout, !parsed.unchecked, !parsed.borrowed),
      };
    case "set":
      // The `_b` twin skips the receiver release exactly like the get twin:
      // a slice write passes the view's owner word (a kept reference), so
      // the owned body's `rho_drop` would free the array under the live
      // view (the first write's free-list link then clobbers the element).
      return {
        name,
        params: [GROUP_I32, GROUP_I32, ...memberParams, GROUP_I32],
        results: [],
        calls: parsed.unchecked
          ? (parsed.borrowed ? [] : ["rho_drop"])
          : (parsed.borrowed ? ["__rho_trap"] : ["rho_drop", "__rho_trap"]),
        body: () => emitGroupArraySetBody(layout, !parsed.unchecked, !parsed.borrowed),
      };
  }
}

/** Emit the shared collection-length body (`rho_bytes_len` / `rho_map_len` / `rho_set_len`). */
export function emitRhoCollectionLenBody(dropReceiver = true): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(1);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_bytes_new() -> i32`: 24-byte object, cap=8, len=0, data=raw_alloc(8). */
export function emitRhoBytesNewBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  w.byte(OP_I32_CONST).s32(24).byte(OP_I32_CONST).s32(BYTES_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_CONST).s32(8).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_CONST).s32(8).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_bytes_new_cap(n: i32) -> i32`: the `Bytes.new(n)` constructor —
 * the plain form's 24-byte object with len 0, but the data buffer sized for
 * the requested capacity. The clamp keeps every downstream invariant the
 * plain form owns: n below the 8-byte starter (including negative counts —
 * the checker only pins i32, not sign) lands on the same cap-8 object the
 * plain form allocates, so the doubled growth and the free-list law
 * ("buffers under 16 bytes are abandoned on growth") hold unchanged, and
 * `push` needs no new guard. Capacity is never observable from rho code —
 * only through the amortized `+=`/push growth, which respects it by
 * construction (the next growth doubles the requested cap).
 */
export function emitRhoBytesNewCapBody(): Uint8Array {
  // param: 0 = n; locals: 1 = obj, 2 = cap
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32]));
  w.byte(OP_I32_CONST).s32(24).byte(OP_I32_CONST).s32(BYTES_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(1);
  // cap = n < 8 ? 8 : n — an i32-result if (block type 0x7f) leaves the
  // picked value on the stack for the store that follows.
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(8);
  w.byte(OP_I32_GE_S);
  w.byte(OP_IF).byte(0x7f);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(8);
  w.byte(OP_END);
  w.byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(2).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_bytes_push(b: i32, v: i32)`. */
export function emitRhoBytesPushBody(dropReceiver = true): Uint8Array {
  // params: 0 = b, 1 = v; locals: 2 = len, 3 = cap, 4 = data, 5 = newCap, 6 = newData, 7 = i
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(16).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(4);


  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_GE_S).byte(OP_IF).byte(BLOCK_VOID);
  // The growth fills the class above the fine band (the grow-to-class law —
  // the string lever's own, at the byte stride; below it the doubling stands).
  emitGrowBufferCapToClass(w, 2, 3, 5, 1, 7);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(RT_BULK_COPY_MIN).byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(6); // dst = newData
  w.byte(OP_LOCAL_GET).u32(4); // src = data
  w.byte(OP_LOCAL_GET).u32(2); // len bytes = len
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00); // memory 0 -> memory 0
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  w.byte(OP_END);
  // The old buffer (cap bytes) goes back to its free list once it reaches the
  // 16-byte minimum class; the 8-byte initial buffer is abandoned.
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(16);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_SET).u32(7);
  emitFreeListPush(w, 4, 7, 3, 7, true); // the old raw data buffer
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_I32_STORE).u32(2).u32(12);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_bytes_get(b: i32, i: i32) -> i32`. */
export function emitRhoBytesGetBody(dropReceiver = true, checked = true): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  if (checked) {
    emitBoundsCheck(w, 1, 0, "staged");
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0).byte(OP_LOCAL_SET).u32(2);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_bytes_set(b: i32, i: i32, v: i32)`: the element write behind the
 * `set` builtin and the `b[i] = v` sugar. The bounds check and the trap law
 * are the get's own (kind-1 record, the caller stages the site offset), the
 * store keeps exactly the value's low eight bits — `i32.store8`, the same
 * law `rho_bytes_push` writes with — and the receiver's release closes the
 * body (the `_b` twins keep it, like every borrowed helper).
 */
export function emitRhoBytesSetBody(dropReceiver = true, checked = true): Uint8Array {
  const w = new ByteWriter();
  // The locals vector: this body carries no locals beyond its three
  // parameters, so the declaration is the empty vector — but it must still
  // be WRITTEN (the wasm body format demands the vector; a body starting at
  // its first opcode reads that opcode byte as the locals-group count and is
  // invalid). The core-provider build's full-surface inclusion is what
  // exposed the missing vector: no program before it reached a checked
  // `set` whose shape the inliner refused, so no compiled module ever
  // carried this body. The emitter's own body scan (the walk that fails
  // loudly on a mismatch) is the guard that catches it now.
  w.raw(encodeLocals([]));
  if (checked) {
    emitBoundsCheck(w, 1, 0, "staged");
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_STORE8).u32(0).u32(0);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

// ---------------------------------------------------------------------------
// The unboxed heap-struct array family (`...s` + width letters) — the
// struct-array lever's runtime bodies (see grouparray.ts's
// unboxedStructLayout law).
//
// An `Array[S]` whose S is a qualifying heap struct stores elements INLINE
// (one strided member group per element); the IR value of S stays a boxed
// pointer, so this family converts at the edges: push/set DECOMPOSE the
// boxed struct (its fields read at the boxed offsets, heap-field handles
// DUP'd — the element holds copies, the struct's own death releases the
// originals), get/pop BOX an element (a fresh struct allocation, the
// members copied out — get dups the handles it copies, pop MOVES them: the
// element is being retired, its words transfer). The receiver laws are the
// runtime's ordinary ones — push/pop consume the array reference their
// bodies release; get/set borrow it (every site passes `borrowRecv`, so
// there are no `_b` twins) — and the RC story stays entirely inside these
// bodies: the IR call shapes are the ordinary consumption/ownership laws
// the balance verifier already speaks. The disposal walk (drop.ts) and the
// gc walk branch per shape tag to release each element's handle words and
// recycle the buffer at `cap * stride`.
//
// The element buffer carries no per-element RC words, so the growth law is
// the group family's own (the grow-to-class cap fill included) — a handle
// word moves with its bytes, the pointees never move, no RC traffic on
// copy.
// ---------------------------------------------------------------------------

/** The element-side slot width one member lane speaks (word slots; handles ride words). */
function unboxedElementSlot(m: UnboxedMember): SlotWidth {
  switch (m.wasm) {
    case "i64":
      return WIDE_SLOT;
    case "f32":
      return F32_SLOT;
    case "f64":
      return F64_SLOT;
    case "v128":
      return V128_SLOT;
    default:
      return WORD_SLOT;
  }
}

/** The boxed-side slot width one member's boxed field speaks (a half-float keeps its 2-byte span). */
function unboxedBoxedSlot(m: UnboxedMember): SlotWidth {
  if (m.boxedBytes === 2) return HALF_SLOT;
  return unboxedElementSlot(m);
}

/** One member's load out of the BOXED struct (param local `ptrL`) onto the stack. */
function emitUnboxedBoxedLoad(w: ByteWriter, ptrL: number, m: UnboxedMember): void {
  w.byte(OP_LOCAL_GET).u32(ptrL);
  emitSlotLoad(w, unboxedBoxedSlot(m), m.boxedOffset);
}

/** One member's load out of the element at base local `baseL` onto the stack. */
function emitUnboxedElementLoad(w: ByteWriter, baseL: number, m: UnboxedMember): void {
  w.byte(OP_LOCAL_GET).u32(baseL);
  emitSlotLoad(w, unboxedElementSlot(m), m.offset);
}

/** Emit `rho_array_pushs<sig>(a: i32, ptr: i32[, mask])`: the group growth law, then the boxed struct's fields decompose member-wise (handles dup; GUARDED words dup under the incoming struct's own embedded tag word's guard — `mask` rides the trailing param when the layout splices a guarded enum). */
function emitUnboxedArrayPushBody(layout: UnboxedStructLayout): Uint8Array {
  // params: 0 = a, 1 = ptr; locals: 2 = len, 3 = cap, 4 = data, 5 = newCap,
  // 6 = newData, 7 = i, 8 = base, 9 = dup scratch (10 = wide dup scratch
  // when a guarded member is wide). The GUARDED mask rides the name's
  // `_m<num>` segment — a compile-time constant here.
  const hasGuarded = layout.nestedGuards !== undefined && layout.nestedGuards.length > 0;
  const MASK = hasGuarded ? layout.nestedGuards![0]!.mask : -1;
  const wideGuarded = hasGuarded && layout.members.some((m) => m.guarded === true && m.wasm === "i64");
  const LEN = 2;
  const CAP = 3;
  const DATA = 4;
  const NEWCAP = 5;
  const NEWDATA = 6;
  const I = 7;
  const BASE = 8;
  const SCRATCH = 9;
  const SCRATCH64 = 10;
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ...(wideGuarded ? [ValType.I64] : [])]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(LEN);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(16).byte(OP_LOCAL_SET).u32(CAP);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(DATA);

  // if len >= cap: grow — the group family's growth law verbatim (the
  // grow-to-class cap fill included; a handle word moves with its bytes).
  w.byte(OP_LOCAL_GET).u32(LEN).byte(OP_LOCAL_GET).u32(CAP).byte(OP_I32_GE_S).byte(OP_IF).byte(BLOCK_VOID);
  emitGrowBufferCapToClass(w, LEN, CAP, NEWCAP, layout.stride, I);
  w.byte(OP_LOCAL_GET).u32(NEWCAP).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(NEWDATA);
  w.byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_CONST).s32(RT_BULK_COPY_MIN / layout.stride).byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(NEWDATA);
  w.byte(OP_LOCAL_GET).u32(DATA);
  w.byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(I);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(I).byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  for (const m of layout.members) {
    const slot = unboxedElementSlot(m);
    // Element addresses are stride-gridded: the member's offset alignment
    // holds for every element (packedMemberAligned's law at stride grid).
    const aligned = packedMemberAligned(m.offset, layout.stride, slot.size);
    if (aligned) {
      w.byte(OP_LOCAL_GET).u32(NEWDATA).byte(OP_LOCAL_GET).u32(I).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD);
      w.byte(OP_LOCAL_GET).u32(DATA).byte(OP_LOCAL_GET).u32(I).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD);
      emitSlotLoad(w, slot, m.offset);
      emitSlotStore(w, slot, m.offset);
    } else {
      // Byte moves in lockstep (the member spans match byte for byte).
      for (let b = 0; b < m.slotBytes; b++) {
        w.byte(OP_LOCAL_GET).u32(DATA).byte(OP_LOCAL_GET).u32(I).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD);
        w.byte(OP_I32_LOAD8_U).u32(0).u32((m.offset + b) >>> 0);
        w.byte(OP_LOCAL_GET).u32(NEWDATA).byte(OP_LOCAL_GET).u32(I).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD);
        w.byte(OP_I32_STORE8).u32(0).u32((m.offset + b) >>> 0);
      }
    }
  }
  w.byte(OP_LOCAL_GET).u32(I).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(I);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  w.byte(OP_END);
  // The old buffer (cap * stride bytes, always >= the 16-byte minimum class)
  // goes back to its free list.
  w.byte(OP_LOCAL_GET).u32(CAP).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(BASE);
  emitFreeListPush(w, DATA, BASE, CAP, BASE, true);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(NEWCAP).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(NEWDATA).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(NEWDATA).byte(OP_LOCAL_SET).u32(DATA);
  w.byte(OP_END);

  // The decomposition: base = data + len * stride; each member loads at its
  // BOXED offset, a handle member dups (the element keeps a copy — the
  // struct's own death, below, releases the originals), and stores at its
  // element slot. rho_dup is VOID and must read the FIELD WORD itself (the
  // count that matters is the pointee's, not the dying struct's): the loaded
  // word tees into the scratch local, the dup reads it there, and the
  // stack's own copy feeds the store.
  w.byte(OP_LOCAL_GET).u32(DATA).byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(BASE);
  for (const m of layout.members) {
    // address first, value on top (the store's operand order)
    w.byte(OP_LOCAL_GET).u32(BASE);
    emitUnboxedBoxedLoad(w, 1, m);
    if (m.handle) {
      w.byte(OP_LOCAL_TEE).u32(SCRATCH);
      w.byte(OP_LOCAL_GET).u32(SCRATCH);
      w.byte(OP_CALL).u32(rt(FN_RHO_DUP));
    }
    if (m.guarded === true) {
      // The guarded word dups under the incoming struct's own embedded tag
      // word (the variant lives in the struct's boxed field words — read it
      // straight off param 1 at the tag member's boxed offset). The word
      // parks in the width-matched scratch while the guard block runs; the
      // tee's own copy feeds the store (see the get body's note — a re-read
      // here doubled the value and the store's address operand ate the
      // scratch word).
      const g = layout.nestedGuards!.find((ng) => ng.handleMember === layout.members.indexOf(m))!;
      const tagM = layout.members[g.tagMember]!;
      const scratch = m.wasm === "i64" ? SCRATCH64 : SCRATCH;
      w.byte(OP_LOCAL_TEE).u32(scratch);
      w.byte(OP_I32_CONST).s32(MASK);
      w.byte(OP_LOCAL_GET).u32(1);
      emitSlotLoad(w, unboxedBoxedSlot(tagM), tagM.boxedOffset);
      w.byte(OP_I32_SHR_U);
      w.byte(OP_I32_CONST).s32(1);
      w.byte(OP_I32_AND);
      w.byte(OP_IF).byte(BLOCK_VOID);
      w.byte(OP_LOCAL_GET).u32(scratch);
      if (m.wasm === "i64") w.byte(OP_I32_WRAP_I64);
      w.byte(OP_CALL).u32(rt(FN_RHO_DUP));
      w.byte(OP_END);
    }
    emitSlotStore(w, unboxedElementSlot(m), m.offset);
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP)); // the decomposed struct
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP)); // the receiver
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_array_gets<sig>(a: i32, idx: i32, tag: i32[, mask]) -> i32`: box one element — a fresh struct, the members copied in, handle members DUP'd (the element keeps its own; the fresh copy owns its dups), GUARDED words dup under the element tag's guard (the embedded enum's tag word, read off the element base). The receiver rides borrowed (no release). */
function emitUnboxedArrayGetBody(layout: UnboxedStructLayout, structSize: number, checked: boolean): Uint8Array {
  // params: 0 = a, 1 = idx, 2 = tag; locals: 3 = base, 4 = ptr, 5 = dup
  // scratch (6 = wide dup scratch when a guarded member is wide). The
  // GUARDED mask rides the name's `_m<num>` segment — a constant here.
  const hasGuarded = layout.nestedGuards !== undefined && layout.nestedGuards.length > 0;
  const MASK = hasGuarded ? layout.nestedGuards![0]!.mask : -1;
  const wideGuarded = hasGuarded && layout.members.some((m) => m.guarded === true && m.wasm === "i64");
  const BASE = 3;
  const PTR = 4;
  const SCRATCH = 5;
  const SCRATCH64 = 6;
  const g0 = hasGuarded ? layout.nestedGuards![0]! : undefined;
  const tagM = g0 !== undefined ? layout.members[g0.tagMember]! : undefined;
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ...(wideGuarded ? [ValType.I64] : [])]));
  if (checked) {
    emitBoundsCheck(w, 1, 0, "staged");
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(BASE);
  // ptr = rho_alloc(structSize, tag)
  w.byte(OP_I32_CONST).s32(structSize).byte(OP_LOCAL_GET).u32(2);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(PTR);
  for (const m of layout.members) {
    // address first, value on top (the store's operand order). rho_dup is
    // VOID (the count increment): the loaded word tees into the scratch
    // local, the dup reads it there, and the stack's own copy feeds the
    // store. A GUARDED word dups under the element's own tag (read off the
    // element base at the tag member's offset — the fresh copy owns the
    // dup, the element keeps its reference).
    w.byte(OP_LOCAL_GET).u32(PTR);
    emitUnboxedElementLoad(w, BASE, m);
    if (m.handle) {
      w.byte(OP_LOCAL_TEE).u32(SCRATCH);
      w.byte(OP_LOCAL_GET).u32(SCRATCH);
      w.byte(OP_CALL).u32(rt(FN_RHO_DUP));
    }
    if (m.guarded === true) {
      const scratch = m.wasm === "i64" ? SCRATCH64 : SCRATCH;
      w.byte(OP_LOCAL_TEE).u32(scratch);
      w.byte(OP_I32_CONST).s32(MASK);
      w.byte(OP_LOCAL_GET).u32(BASE);
      emitSlotLoad(w, unboxedElementSlot(tagM!), tagM!.offset);
      w.byte(OP_I32_SHR_U);
      w.byte(OP_I32_CONST).s32(1);
      w.byte(OP_I32_AND);
      w.byte(OP_IF).byte(BLOCK_VOID);
      w.byte(OP_LOCAL_GET).u32(scratch);
      if (m.wasm === "i64") w.byte(OP_I32_WRAP_I64);
      w.byte(OP_CALL).u32(rt(FN_RHO_DUP));
      w.byte(OP_END);
      // The tee's own copy feeds the store (the handle twin's shape): the
      // guard block is VOID and balanced, so no re-read follows it — a
      // second push here left the store's ADDRESS operand holding the
      // scratch word (invalid wasm for the wide slot, a wild store for the
      // narrow one).
    }
    emitSlotStore(w, unboxedBoxedSlot(m), m.boxedOffset);
  }
  w.byte(OP_LOCAL_GET).u32(PTR);
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_array_sets<sig>(a: i32, idx: i32, ptr: i32[, mask])`: release the old element's handle words (GUARDED words under the OLD element tag's guard — the release pass runs before any store), decompose the new struct member-wise (handles dup; GUARDED words dup under the incoming struct's own embedded tag word), release the struct. The receiver rides borrowed. */
function emitUnboxedArraySetBody(layout: UnboxedStructLayout, checked: boolean): Uint8Array {
  // params: 0 = a, 1 = idx, 2 = ptr; locals: 3 = base, 4 = dup scratch
  // (5 = wide dup scratch when a guarded member is wide). The GUARDED mask
  // rides the name's `_m<num>` segment — a constant here.
  const hasGuarded = layout.nestedGuards !== undefined && layout.nestedGuards.length > 0;
  const MASK = hasGuarded ? layout.nestedGuards![0]!.mask : -1;
  const wideGuarded = hasGuarded && layout.members.some((m) => m.guarded === true && m.wasm === "i64");
  const BASE = 3;
  const SCRATCH = 4;
  const SCRATCH64 = 5;
  const g0 = hasGuarded ? layout.nestedGuards![0]! : undefined;
  const tagM = g0 !== undefined ? layout.members[g0.tagMember]! : undefined;
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ...(wideGuarded ? [ValType.I64] : [])]));
  if (checked) {
    emitBoundsCheck(w, 1, 0, "staged");
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(BASE);
  // The overwritten element's handle words release first (the field-level
  // overwrite law — the same story a boxed struct-field overwrite keeps).
  // A GUARDED word releases under the element tag STILL IN MEMORY (this
  // pass runs before any store, so the old element's variant decides).
  for (const h of layout.handleMembers) {
    const m = layout.members[h]!;
    w.byte(OP_LOCAL_GET).u32(BASE);
    emitSlotLoad(w, unboxedElementSlot(m), m.offset);
    w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  for (const m of layout.members) {
    if (m.guarded === true) {
      w.byte(OP_I32_CONST).s32(MASK);
      w.byte(OP_LOCAL_GET).u32(BASE);
      emitSlotLoad(w, unboxedElementSlot(tagM!), tagM!.offset);
      w.byte(OP_I32_SHR_U);
      w.byte(OP_I32_CONST).s32(1);
      w.byte(OP_I32_AND);
      w.byte(OP_IF).byte(BLOCK_VOID);
      w.byte(OP_LOCAL_GET).u32(BASE);
      emitSlotLoad(w, unboxedElementSlot(m), m.offset);
      if (m.wasm === "i64") w.byte(OP_I32_WRAP_I64);
      w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
      w.byte(OP_END);
    }
  }
  for (const m of layout.members) {
    // address first, value on top (the store's operand order). rho_dup is
    // VOID and must read the FIELD WORD itself (the pointee's count is the
    // one that grows): the loaded word tees into the scratch local, the dup
    // reads it there, and the stack's own copy feeds the store. A GUARDED
    // word dups under the incoming struct's own embedded tag word (read off
    // param 2 — the variant the NEW value carries).
    w.byte(OP_LOCAL_GET).u32(BASE);
    emitUnboxedBoxedLoad(w, 2, m);
    if (m.handle) {
      w.byte(OP_LOCAL_TEE).u32(SCRATCH);
      w.byte(OP_LOCAL_GET).u32(SCRATCH);
      w.byte(OP_CALL).u32(rt(FN_RHO_DUP));
    }
    if (m.guarded === true) {
      const g = layout.nestedGuards!.find((ng) => ng.handleMember === layout.members.indexOf(m))!;
      const newTagM = layout.members[g.tagMember]!;
      const scratch = m.wasm === "i64" ? SCRATCH64 : SCRATCH;
      w.byte(OP_LOCAL_TEE).u32(scratch);
      w.byte(OP_I32_CONST).s32(MASK);
      w.byte(OP_LOCAL_GET).u32(2);
      emitSlotLoad(w, unboxedBoxedSlot(newTagM), newTagM.boxedOffset);
      w.byte(OP_I32_SHR_U);
      w.byte(OP_I32_CONST).s32(1);
      w.byte(OP_I32_AND);
      w.byte(OP_IF).byte(BLOCK_VOID);
      w.byte(OP_LOCAL_GET).u32(scratch);
      if (m.wasm === "i64") w.byte(OP_I32_WRAP_I64);
      w.byte(OP_CALL).u32(rt(FN_RHO_DUP));
      w.byte(OP_END);
      // The tee's own copy feeds the store (see the get body's note): a
      // re-read here doubled the value and the store's address operand ate
      // the scratch word.
    }
    emitSlotStore(w, unboxedElementSlot(m), m.offset);
  }
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_CALL).u32(rt(FN_RHO_DROP)); // the decomposed struct
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_array_pops<sig>(a: i32, tag: i32) -> i32`: the staged empty-pop law, then one element boxes member-wise with its handle words MOVED (the element is being retired; its words transfer). The receiver's release closes the body. */
function emitUnboxedArrayPopBody(layout: UnboxedStructLayout, structSize: number, checked = true): Uint8Array {
  // params: 0 = a, 1 = tag; locals: 2 = newLen, 3 = base, 4 = ptr
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_LOCAL_SET).u32(2);
  if (checked) {
    // The old length is still in memory (the store below has not run), so
    // the trap's length operand reads the pre-pop count — the scalar pop's law.
    emitBoundsCheck(w, 2, 0, "staged");
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_I32_CONST).s32(structSize).byte(OP_LOCAL_GET).u32(1);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(4);
  for (const m of layout.members) {
    // address first, value on top (the store's operand order); the element
    // word MOVES (no dup — the vacated slot is beyond len, unreachable).
    w.byte(OP_LOCAL_GET).u32(4);
    emitUnboxedElementLoad(w, 3, m);
    emitSlotStore(w, unboxedBoxedSlot(m), m.boxedOffset);
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * One unboxed-family helper descriptor, built from its name — the parsed
 * suffix IS both layouts (the element slots and the boxed widths/offsets
 * the boxed-field law re-derives), so the name the lowering emitted fully
 * determines the signature and the body. The struct's own type id rides
 * the get/pop call sites as an argument (the allocation's tag), never the
 * name.
 */
export function buildUnboxedArrayHelper(name: string): {
  name: string;
  params: number[];
  results: number[];
  calls: string[];
  body: (indexOf: (name: string) => number) => Uint8Array;
} {
  const parsed = parseUnboxedArrayHelper(name)!;
  const layout = parsed.layout;
  const boxedSize = parsed.boxedSize;
  const hasHandles = layout.handleMembers.length > 0;
  const hasGuarded = layout.nestedGuards !== undefined && layout.nestedGuards.length > 0;
  switch (parsed.kind) {
    case "push":
      return {
        name,
        params: [GROUP_I32, GROUP_I32],
        results: [],
        calls: hasHandles ? ["rho_drop", "rho_dup", "rho_raw_alloc", "__rho_class_size", "__rho_class_index"] : ["rho_drop", "rho_raw_alloc", "__rho_class_size", "__rho_class_index"],
        body: () => emitUnboxedArrayPushBody(layout),
      };
    case "pop":
      return {
        name,
        params: [GROUP_I32, GROUP_I32],
        results: [GROUP_I32],
        calls: hasHandles ? ["rho_drop", "rho_alloc"] : ["rho_drop", "rho_alloc"],
        body: () => emitUnboxedArrayPopBody(layout, boxedSize),
      };
    case "get":
      return {
        name,
        // The GUARDED family reads its variant mask from the name's
        // `_m<num>` segment — the signature is the plain family's.
        params: [GROUP_I32, GROUP_I32, GROUP_I32],
        results: [GROUP_I32],
        calls: hasHandles ? ["rho_alloc", "rho_dup"] : ["rho_alloc"],
        body: () => emitUnboxedArrayGetBody(layout, boxedSize, !parsed.unchecked),
      };
    case "set":
      return {
        name,
        params: [GROUP_I32, GROUP_I32, GROUP_I32],
        results: [],
        calls: hasHandles ? ["rho_drop", "rho_dup"] : ["rho_drop"],
        body: () => emitUnboxedArraySetBody(layout, !parsed.unchecked),
      };
  }
}
