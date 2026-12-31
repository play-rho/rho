// The object-level runtime bodies (raw alloc, the weak family, builtin sizes, str/bytes equality and ordering).

import { ARRAY_BYTE_TYPE_TAG, TYPE_TAG_LOW_MASK, TYPE_TAG_OFFSET } from "../../types.js";
import { BLOCK_VOID, OP_BLOCK, OP_BR, OP_CALL, OP_ELSE, OP_END, OP_GLOBAL_GET, OP_GLOBAL_SET, OP_I32_ADD, OP_I32_AND, OP_I32_CONST, OP_I32_EQ, OP_I32_EQZ, OP_I32_GT_S, OP_I32_LOAD, OP_I32_LT_U, OP_I32_NE, OP_I32_STORE, OP_I32_SUB, OP_IF, OP_LOCAL_GET, OP_LOCAL_SET, OP_LOCAL_TEE, OP_RETURN } from "./ops.js";
import { ByteWriter, encodeLocals, ValType } from "../encoder.js";
import { FN_RHO_ALLOC, FN_RHO_CLASS_SIZE, FN_RHO_DROP, FN_RHO_DUP, FN_RHO_WEAK_DROP, FN_RHO_WEAK_DUP } from "./ordinals.js";
import { FREE_LIST_CLASSES, GC_REG_BYTES, GLOBAL_LIVE_OBJECTS, HT_OBJ_SIZE, STR_CAP, STR_CAP_MASK, STR_DATA } from "./layout.js";
import { IrModule } from "../../ir.js";
import { emitAllocSiteArg, emitBumpPath, emitFreeListPopKnownIdx, emitFreeListPush, emitNotHeapObject, emitSizeClassIndex, emitStatsFreeCall, emitZeroRange } from "./alloc.js";
import { gcEmit, rt } from "./state.js";

/**
 * Emit `rho_raw_alloc(size: i32) -> i32`:
 * Allocates `size` bytes (8-byte aligned) for collection buffers — free-list
 * pop when possible, geometric-grow bump (reserving the full class size, like
 * `rho_alloc`) otherwise — zeroing the payload. Does NOT allocate an RC header
 * or increment g_live_objects. The old buffer of a realloc is pushed to the
 * free list by the grow sites, where its exact byte size is at hand (see
 * emitRhoArrayPushBody / emitRhoBytesPushBody / emitHtGrow).
 */
export function emitRhoRawAllocBody(): Uint8Array {
  // param: 0 = size; locals: 1 = alignedSize, 2 = ptr, 3 = newEnd, 4 = cur,
  //        5 = class idx, 6 = head addr, 7 = classSize
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_CONST).s32(7).byte(OP_I32_ADD).byte(OP_I32_CONST).s32(-8).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(1);

  // classSize = idx < 32 ? __rho_class_size(idx) : alignedSize (see rho_alloc).
  emitSizeClassIndex(w, 1, 5);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_I32_CONST).s32(FREE_LIST_CLASSES);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(0x7f); // block type: i32 result
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_SIZE));
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_END);
  w.byte(OP_LOCAL_SET).u32(7);

  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  emitFreeListPopKnownIdx(w, 5, 2, 6, true); // the raw buffers' table (a gc build)
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_BR).u32(1);
  w.byte(OP_END);

  emitBumpPath(w, 2, 7, 3);
  w.byte(OP_END); // end $block

  // Zero [ptr, ptr + alignedSize): word loop under RT_BULK_FILL_MIN bytes, one
  // `memory.fill` above it (hash-table growth reallocates big tables).
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(3);
  emitZeroRange(w, 2, 1, 4, 3);

  w.byte(OP_LOCAL_GET).u32(2).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_weak_dup(ptr: i32)`: null-safe increment of weak_rc at ptr + 4. */
export function emitRhoWeakDupBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  emitNotHeapObject(w, 0);
  w.byte(OP_IF).byte(BLOCK_VOID).byte(OP_RETURN).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit the builtin part of the dropped-object size recovery shared by
 * `rho_drop` and `rho_weak_drop`: string = align8(20 + cap), arrays/bytes 24,
 * maps/sets 32. The dying object's pointer lives in `ptrL`. Struct/enum/
 * closure tags are handled by their own branches at the call sites. Unknown
 * tags leave 0 (abandon, never misclassify).
 */
export function emitBuiltinObjSize(w: ByteWriter, ptrL: number, tagL: number, sizeL: number, unboxedTags: number[] = []): void {
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(sizeL);
  // tag == 0: string — cap is fixed at allocation, so 20 + cap is exactly the
  // original request. The capacity word carries the ASCII flag in bit 31
  // (see STR_CAP); masking it off recovers the size the allocator saw.
  w.byte(OP_LOCAL_GET).u32(tagL);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_CAP_MASK);
  w.byte(OP_I32_AND);
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(7);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(-8);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_SET).u32(sizeL);
  w.byte(OP_END);
  // tag - 1 < 3 (unsigned): scalar array (1), heap array (2), bytes (3);
  // byte-packed arrays (10) share the 24-byte object shape.
  w.byte(OP_LOCAL_GET).u32(tagL).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(3).byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_SET).u32(sizeL);
  w.byte(OP_END);
  // tag - 10 < 3 (unsigned): byte-packed (10), half-packed (11) and
  // wide-slot (12) scalar arrays — the same 24-byte object shape, their own
  // element strides.
  w.byte(OP_LOCAL_GET).u32(tagL).byte(OP_I32_CONST).s32(ARRAY_BYTE_TYPE_TAG).byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(3).byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_SET).u32(sizeL);
  w.byte(OP_END);
  // tag - 4 < 6 (unsigned): maps (4..7) and sets (8..9)
  w.byte(OP_LOCAL_GET).u32(tagL).byte(OP_I32_CONST).s32(4).byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(6).byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(HT_OBJ_SIZE).byte(OP_LOCAL_SET).u32(sizeL);
  w.byte(OP_END);
  // The unboxed-struct array tags (the struct-array lever): the same
  // 24-byte object shape, one compare per minted shape.
  for (const tag of unboxedTags) {
    w.byte(OP_LOCAL_GET).u32(tagL);
    w.byte(OP_I32_CONST).s32(tag);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_SET).u32(sizeL);
    w.byte(OP_END);
  }
}

/**
 * Emit `rho_weak_drop(ptr: i32)`: null-safe decrement of weak_rc at ptr + 4.
 * If weak_rc == 0 and strong_rc == 0, the object is unreachable through both
 * counts: decrements g_live_objects and pushes the block to its size-class
 * free list (its contents were disposed when the strong count hit zero in
 * `rho_drop`; the raw buffers went back then too).
 */
export function emitRhoWeakDropBody(module: IrModule): Uint8Array {
  // param: 0 = ptr; locals: 1 = wrc, 2 = typeTag, 3 = objSize
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32]));
  emitNotHeapObject(w, 0);
  w.byte(OP_IF).byte(BLOCK_VOID).byte(OP_RETURN).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_LOCAL_TEE).u32(1).byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_GLOBAL_SET).u32(GLOBAL_LIVE_OBJECTS);

  // Recover the block size and recycle it (same law as rho_drop's push).
  // The tag is masked to its low half first: an enum's variant rides the
  // high half (see the drop walk's load), and the compares below match the
  // plain type tag.
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET).byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(2);
  emitBuiltinObjSize(w, 0, 2, 3, (module.unboxedArrays ?? []).map((sh) => sh.tag));
  for (const s of [...module.structs, ...(module.cells ?? [])]) {
    w.byte(OP_LOCAL_GET).u32(2);
    w.byte(OP_I32_CONST).s32(s.typeId);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_I32_CONST).s32(s.size).byte(OP_LOCAL_SET).u32(3);
    w.byte(OP_END);
  }
  for (const e of module.enums) {
    // A NICHE enum def allocates no object (the word IS the payload pointer,
    // 0 = None), so no retiring block ever carries its tag — the size entry
    // is dead density, skipped like the drop walk's arm.
    if (e.niche === true) continue;
    w.byte(OP_LOCAL_GET).u32(2);
    w.byte(OP_I32_CONST).s32(e.typeId);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_I32_CONST).s32(e.size).byte(OP_LOCAL_SET).u32(3);
    w.byte(OP_END);
  }
  for (const c of module.closures ?? []) {
    w.byte(OP_LOCAL_GET).u32(2);
    w.byte(OP_I32_CONST).s32(c.typeId);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_I32_CONST).s32(c.size).byte(OP_LOCAL_SET).u32(3);
    w.byte(OP_END);
  }
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // A gc build states the grown request (align8(objSize) + 8), the same law
  // the death walk's push uses; the registry entry died at the strong death,
  // so the retirement itself needs no registry write.
  if (gcEmit) {
    w.byte(OP_LOCAL_GET).u32(3);
    w.byte(OP_I32_CONST).s32(7);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_CONST).s32(-8);
    w.byte(OP_I32_AND);
    w.byte(OP_I32_CONST).s32(GC_REG_BYTES);
    w.byte(OP_I32_ADD);
    w.byte(OP_LOCAL_SET).u32(3);
  }
  emitStatsFreeCall(w, 3);
  emitFreeListPush(w, 0, 3, 1, 2);
  w.byte(OP_END);

  w.byte(OP_END).byte(OP_END);
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_weak_new(ptr: i32) -> i32`: bumps weak_rc, drops strong ref, returns ptr. */
export function emitRhoWeakNewBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_WEAK_DUP));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_weak_upgrade(ptr: i32, optTypeId: i32, optSize: i32) -> i32`:
 * If ptr != 0 && strong_rc > 0: dup strong_rc, return Option.Some(ptr).
 * Else: return Option.None.
 * Always calls rho_weak_drop(ptr) to consume the argument.
 */
export function emitRhoWeakUpgradeBody(): Uint8Array {
  // params: 0 = ptr, 1 = optTypeId, 2 = optSize; local: 3 = optPtr
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  // The shell allocates under the None packing (variant 1 in the tag word's
  // high half, see ENUM_VARIANT_SHIFT in types.ts); Some rewrites the tag
  // word with variant 0 and stores the payload at +12.
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(1 << 16);
  w.byte(OP_I32_ADD); // typeId < 2^16, so add and or agree
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(3);

  // if ptr != 0 && *(ptr + 0) > 0
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_CONST).s32(0).byte(OP_I32_NE);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // Some(ptr): tag word = optTypeId (variant 0), payload = ptr at +12
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DUP));
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_STORE).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_ELSE);
  // None: already packed into the tag word at allocation
  w.byte(OP_END);
  w.byte(OP_ELSE);
  w.byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_WEAK_DROP));
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_weak_upgrade_niche(ptr: i32) -> i32`: the nullable-pointer
 * Option's twin of `rho_weak_upgrade`. The niche repr carries the Option AS
 * the word — 0 is None, the payload pointer is Some — so the upgrade is no
 * allocation and no tag arithmetic: a live strong count dups the pointer and
 * answers it (Some IS the pointer), anything else answers 0 (None). Always
 * calls rho_weak_drop(ptr) to consume the argument, exactly like the boxed
 * body. The call site picks this twin by the Option def's niche flag
 * (lower/builtins.ts's weak_upgrade case); the boxed twin stays for every
 * boxed instantiation (Result-adjacent shapes, boundary-declensed modules).
 */
export function emitRhoWeakUpgradeNicheBody(): Uint8Array {
  // params: 0 = ptr; local: 1 = the answer (0 = None, the default)
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  // if ptr != 0 && *(ptr + 0) > 0: rho_dup(ptr); answer = ptr
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_CONST).s32(0).byte(OP_I32_NE);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DUP));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_END);
  w.byte(OP_END);
  // consume the argument (the same law the boxed body keeps)
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_WEAK_DROP));
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_END);
  return w.bytes;
}
