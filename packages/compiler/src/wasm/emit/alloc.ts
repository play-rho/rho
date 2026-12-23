// The allocator and its side tables: size-class free lists, the class ladder, the bump path, the RC header tail, the drop-stack push and the alloc-log (the leak report's window on the heap) — moved verbatim from wasm/emit.ts.

import { ALLOC_LOG_BASE, ALLOC_LOG_CAP, ALLOC_LOG_INIT_CAP, ALLOC_LOG_MAX_LOAD_DEN, ALLOC_LOG_MAX_LOAD_NUM, ALLOC_LOG_TOMB, ALLOC_LOG_TOMBSTONE, ALLOC_LOG_USED, DROP_STACK_BASE, DROP_STACK_CAP, DROP_STACK_INIT_CAP, DROP_STACK_TOP, FREE_HEADS, FREE_LIST_CLASSES, GC_REG_BYTES, GC_STATE_DEAD, GC_STATE_LIVE, GLOBAL_HEAP_PTR, GLOBAL_LIVE_OBJECTS, HT_CAP, HT_CTRLS, HT_CTRL_LIVE, HT_DATA, HT_GROUP, HT_SLOT_CTRL, HT_SLOT_KEY, HT_SLOT_SIZE_FIELD, HT_SLOT_VAL } from "./layout.js";
import { ALLOC_LOG_ENTRY_SIZE, TRAP_KIND_OOM } from "../../ir.js";
import { BLOCK_VOID, OP_BLOCK, OP_BR, OP_BR_IF, OP_CALL, OP_ELSE, OP_END, OP_GLOBAL_GET, OP_GLOBAL_SET, OP_I32_ADD, OP_I32_AND, OP_I32_CLZ, OP_I32_CONST, OP_I32_EQ, OP_I32_EQZ, OP_I32_GE_S, OP_I32_GE_U, OP_I32_GT_U, OP_I32_LOAD, OP_I32_LT_S, OP_I32_LT_U, OP_I32_MUL, OP_I32_NE, OP_I32_SHL, OP_I32_SHR_S, OP_I32_SHR_U, OP_I32_STORE, OP_I32_SUB, OP_IF, OP_LOCAL_GET, OP_LOCAL_SET, OP_LOCAL_TEE, OP_LOOP, OP_MEMORY_GROW, OP_MEMORY_SIZE, OP_PREFIX_0FC, OP_RETURN, OP_SELECT, OP_UNREACHABLE, RT_BULK_FILL_MIN, SUB_MEMORY_COPY, SUB_MEMORY_FILL } from "./ops.js";
import { ByteWriter, ValType } from "../encoder.js";
import { FN_RHO_ALLOCLOG_PUT, FN_RHO_ALLOCLOG_REMOVE, FN_RHO_CLASS_INDEX, FN_RHO_CLASS_SIZE, FN_RHO_DROP_CHILD, FN_RHO_STATS_ALLOC, FN_RHO_STATS_FREE, FN_RHO_TRAP } from "./ordinals.js";
import { TYPE_TAG_LOW_MASK, TYPE_TAG_OFFSET } from "../../types.js";
import { allocLogEmit, fixedMemoryEmit, fnRhoOom, gcEmit, gcRawHeads, globalGcHead, heapBase, oomEmit, rt } from "./state.js";
import { encodeLocals } from "./typetable.js";

/**
 * The OOM abort the allocator's grow path takes when linear memory cannot
 * satisfy an allocation. `sizeL` holds the refused byte count; `siteL`, when
 * given, holds the allocation site's composite source offset — the site
 * argument every `rho_alloc` call carries (see `emitAllocSiteArg`) — and the
 * record's offset word carries it, so the trap names the allocating
 * expression the way every other checked failure does. Callers from the
 * shared runtime helpers (the raw-buffer growth, the drop/trace-stack and
 * alloc-log reservations) pass no site: those allocations have no source
 * site of their own, the same 0-law the alloc-log's site column keeps.
 *
 * Hook mode calls the imported `rho.oom(bytes, site)` (the host throws
 * `RhoOOM` carrying both); the trailing `unreachable` keeps the module valid
 * for engines whose import returns anyway. Trap mode — the default — calls
 * `__rho_trap` with kind 2, the size and the site, which fills the fixed
 * trap record and traps: no import needed, and any host can read the record
 * from the exported memory after the trap. An allocation has no message,
 * so the record's msgPtr/msgLen words stay 0.
 */
export function emitOomAbort(w: ByteWriter, sizeL: number, siteL?: number): void {
  if (oomEmit === "hook") {
    w.byte(OP_LOCAL_GET).u32(sizeL);
    if (siteL !== undefined) {
      w.byte(OP_LOCAL_GET).u32(siteL);
    } else {
      w.byte(OP_I32_CONST).s32(0);
    }
    w.byte(OP_CALL).u32(fnRhoOom);
    w.byte(OP_UNREACHABLE);
  } else {
    w.byte(OP_I32_CONST).s32(TRAP_KIND_OOM);
    w.byte(OP_LOCAL_GET).u32(sizeL);
    w.byte(OP_I32_CONST).s32(0); // length: an allocation has no compared length
    if (siteL !== undefined) {
      w.byte(OP_LOCAL_GET).u32(siteL);
    } else {
      w.byte(OP_I32_CONST).s32(0);
    }
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_CALL).u32(rt(FN_RHO_TRAP));
  }
}

// ---------------------------------------------------------------------------
// Size-class free lists.
//
// The reuse law: every block whose strong AND weak reference counts reach
// zero is recycled instead of being left to the bump pointer. A block's class
// is the smallest class size >= max(8-aligned request size, 16) bytes. Small
// requests get a fine band — 8-byte steps 16..56, 16-byte steps 64..128, then
// 160/192/224 (classes 0..13) — because strings above all (request
// `align8(20 + len)`) hit every 8-aligned size and paid up to ~49% rounding
// waste at each power-of-two class top; 256 B and above the steps are the
// powers of two (classes 14..31, 256 B..32 MiB), where doubling growth makes
// the coarse steps free. The per-class lists are singly linked through the
// block's own first word and served LIFO, so identical programs reuse memory
// identically. Allocation pops the exact class only — a request never takes a
// block from a larger class (larger blocks stay on their lists; the
// retained-but-unmatched slack is the documented cost of no splitting). A
// popped block's payload is zeroed before reuse, exactly like a fresh bump
// allocation, so stale bytes are never observable.
//
// Capacity law: a BUMP allocation reserves its full class size (the bump
// pointer advances classSize bytes), so every block's capacity equals its
// class size and a pop from the request's class always fits the request.
// Every classification runs through ONE index law (the `emitSizeClassIndex`
// ladder below, mirrored by `__rho_class_index`) and its inverse
// (`__rho_class_size`), so a stated size and the reservation it rode in with
// always land in the same class — the fine band's uneven steps are exactly
// where a hand-rolled `1 << (idx + 4)` would silently diverge from the
// ladder. Requests of 32 MiB and up are outside the table: they skip the pop,
// bump their exact size, and — since the push side also refuses idx >= 32 —
// are simply abandoned at drop, never misclassified.
//
// Raw buffers (`rho_raw_alloc`) share the same table. Their sizes ride the
// call sites: the realloc sites (array/bytes push growth, hash-table growth)
// push the old buffer with its exact byte size; the drop walk pushes array
// and hash-table buffers from the object's cap field, at the width the
// object's tag names — the tag IS the element width the allocation used
// (`arrayElemTag` in lower/shared.ts decides both sides' widths from the one
// static element type). Wide scalar arrays (i64/u64/f64 slots) carry
// ARRAY_WIDE_TYPE_TAG and the walk pushes their buffers at cap*8: the shared
// scalar tag's cap*4 would state one class BELOW the block's bump
// reservation — sound (never above the true capacity) but leak-shaped, since
// the exact-class free lists never split and a mis-listed block can never
// serve its own class again (the measured 818-page strand). Byte-packed and
// half-packed arrays carry their own tags for the same law in the other
// direction (a stated cap*4 would be a class ABOVE their cap*1/cap*2 truth).
// Group-typed elements (value structs, fixed arrays, inline enums) share the
// scalar tag: their stride is never below one word, so cap*4 stays at or
// below the true capacity. Buffers under the 16-byte minimum class (the
// initial Bytes and byte-array starters) are abandoned.
//
// `__rho_live_objects` stays the count of allocated-but-not-yet-recycled
// blocks: `rho_alloc` increments it (bump or pop alike) and it is decremented
// exactly when a block is pushed to a free list, in `rho_drop` or
// `rho_weak_drop` — whichever of the last strong/weak reference dies second.
// A block reachable through a `weak[T]` reference (strong 0, weak > 0) has
// had its contents disposed but stays addressable, so it is not recycled
// until its weak count drops too. Exit-time leak checks (`__rho_live_objects
// === 0`) keep their meaning unchanged.
// ---------------------------------------------------------------------------

/**
 * Compute the free-list class index of the byte size in `sizeLocal` into
 * `idxLocal`: the smallest class size >= max(size, 16) in the fine band
 * (8-byte steps 16..56, 16-byte steps 64..128, then 160/192/224), or the
 * smallest power of two in (128, 32 MiB] above. An index of 32+ means
 * unclassifiable (outside the table); sub-16 sizes ride the minimum class.
 * The hot allocators inline this ladder; every cold push site calls it
 * through the `__rho_class_index` helper, and the bump paths invert it
 * through `__rho_class_size` — three bodies, one law.
 */
export function emitSizeClassIndex(w: ByteWriter, sizeLocal: number, idxLocal: number): void {
  // Bands: sizes 1..56 -> (size - 9) >> 3 clamped at 0 (classes 0..5);
  // 57..128 -> 3 + (size - 1) >> 4 (classes 6..10); 129..256 -> 7 +
  // (size - 1) >> 5 (classes 11..14); above 256 -> 38 - clz(size - 1)
  // (classes 15..31, then 32 = unclassifiable at 32 MiB and up).
  w.byte(OP_LOCAL_GET).u32(sizeLocal);
  w.byte(OP_I32_CONST).s32(56);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(sizeLocal);
  w.byte(OP_I32_CONST).s32(128);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(sizeLocal);
  w.byte(OP_I32_CONST).s32(256);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // 32 - clz(size - 1) - 4 + 10 = 38 - clz(size - 1): the power-of-two
  // band shifted onto classes 15.. (the constant rides first: i32.sub is
  // first - second).
  w.byte(OP_I32_CONST).s32(38);
  w.byte(OP_LOCAL_GET).u32(sizeLocal);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_CLZ);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_SET).u32(idxLocal);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(7);
  w.byte(OP_LOCAL_GET).u32(sizeLocal);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(5);
  w.byte(OP_I32_SHR_U);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(idxLocal);
  w.byte(OP_END);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_LOCAL_GET).u32(sizeLocal);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_I32_SHR_U);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(idxLocal);
  w.byte(OP_END);
  w.byte(OP_ELSE);
  // (size - 9) >> 3 is negative below size 9 (the arithmetic shift keeps
  // the sign); clamp at 0 so every sub-16 request rides the minimum class.
  w.byte(OP_LOCAL_GET).u32(sizeLocal);
  w.byte(OP_I32_CONST).s32(9);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_SHR_S);
  w.byte(OP_LOCAL_TEE).u32(idxLocal);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_GE_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_LOCAL_SET).u32(idxLocal);
  w.byte(OP_END);
  w.byte(OP_END);
}

/**
 * Emit the body of `__rho_class_size(idx: i32) -> i32`: the inverse of the
 * class ladder — 16 + idx*8 in the 8-step band, 64 + (idx-6)*16 in the
 * 16-step one, 160 + (idx-11)*32 for 160/192/224, then 1 << (idx - 6) for
 * the powers of two from 256 B (class 14) to 32 MiB (class 31).
 */
export function emitClassSizeBody(w: ByteWriter): void {
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(6);
  w.byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(0x7f); // block type: i32 result
  w.byte(OP_I32_CONST).s32(16);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(11);
  w.byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(0x7f);
  w.byte(OP_I32_CONST).s32(64);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(6);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(14);
  w.byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(0x7f);
  w.byte(OP_I32_CONST).s32(160);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(11);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(5);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(6);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_SHL);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
}

/** Emit `__rho_class_size(idx: i32) -> i32` (see `emitClassSizeBody`). */
export function emitRhoClassSizeBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  emitClassSizeBody(w);
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `__rho_class_index(size: i32) -> i32` (the shared ladder, cold copy). */
export function emitRhoClassIndexBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  emitSizeClassIndex(w, 0, 0); // the param doubles as the scratch local
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * The free-list head table a block recycles through: the reserved region's
 * table for OBJECT blocks, and — a gc build only (`EmitOptions
 * .cycleCollector` / `heapReset`) — the static `gcRawHeads` region for raw
 * collection buffers (see the FREE_HEADS comment for why the teams never
 * mix). Every non-gc build answers the one shared table at both calls.
 */
export function freeListHeadsBase(raw: boolean): number {
  return raw && gcEmit ? gcRawHeads : FREE_HEADS;
}

/** Address of the head word of the class `idxLocal` free list, into `headLocal`. */
export function emitFreeListHeadAddr(w: ByteWriter, idxLocal: number, headLocal: number, raw = false): void {
  w.byte(OP_I32_CONST).s32(freeListHeadsBase(raw));
  w.byte(OP_LOCAL_GET).u32(idxLocal);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(headLocal);
}

/**
 * Push the block at `ptrLocal` onto its class free list, using `idxLocal` and
 * `headLocal` as scratch. The size in `sizeLocal` must be the block's true
 * byte capacity or below it (call sites guarantee the stated class never
 * overstates the block); the classification calls the shared `__rho_class_size`
 * twin `__rho_class_index`, so a stated size always lands in the class its
 * bump reservation used. The block's first word becomes the list link; the
 * caller must not need it afterwards. Sizes beyond the table's top class
 * cannot be classified (and cannot have been allocated from a table-backed
 * block anyway), so the push is skipped — the block is abandoned like a
 * bump-only allocation. `raw` picks the raw buffers' table in a gc build
 * (see `freeListHeadsBase`).
 *
 * Static immortal memory never enters the free lists: a pointer below the
 * heap base (a string-pool object, an aggregate-constant pool object or its
 * inline data area) is memory the allocator never handed out — the RC
 * bookkeeping's own range check is the law — and a mutating grow that
 * recycled such an address would hand constant data to a later allocation.
 * The guard is one compare per free; ordinary heap frees pass untouched.
 */
export function emitFreeListPush(w: ByteWriter, ptrL: number, sizeL: number, idxL: number, headL: number, raw = false): void {
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_I32_CONST).s32(heapBase);
  w.byte(OP_I32_LT_U);
  w.byte(OP_BR_IF).u32(0); // a static immortal: skip the push, keep the caller's shape
  w.byte(OP_LOCAL_GET).u32(sizeL);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_INDEX));
  w.byte(OP_LOCAL_SET).u32(idxL);
  w.byte(OP_LOCAL_GET).u32(idxL);
  w.byte(OP_I32_CONST).s32(FREE_LIST_CLASSES);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitFreeListHeadAddr(w, idxL, headL, raw);
  // *(ptr) = head (the link to the previous top); head = ptr
  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_LOCAL_GET).u32(headL);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(headL);
  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
}

/**
 * Pop the class `idxLocal` free list (already computed inline by the hot
 * allocators) into `ptrLocal` (0 when the class is empty or unclassifiable),
 * using `headLocal` as scratch. The caller advances the head itself, after it
 * has read the link out of the popped block. `raw` picks the raw buffers'
 * table in a gc build (see `freeListHeadsBase`).
 */
export function emitFreeListPopKnownIdx(w: ByteWriter, idxL: number, ptrL: number, headL: number, raw = false): void {
  // ptr = idx < FREE_LIST_CLASSES ? head[idx] : 0
  w.byte(OP_LOCAL_GET).u32(idxL);
  w.byte(OP_I32_CONST).s32(FREE_LIST_CLASSES);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(0x7f); // block type: i32 result
  emitFreeListHeadAddr(w, idxL, headL, raw);
  w.byte(OP_LOCAL_GET).u32(headL);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_END);
  w.byte(OP_LOCAL_SET).u32(ptrL);
}

/**
 * Emit the zeroing shared by the free-list hit and the bump path: zero
 * [ptr, ptr + size), using `curL`/`endL` as scratch. Small sizes run through
 * the word loop: on V8 a `memory.fill` builtin call costs more than the
 * handful of iterations it would replace, while large fills (big buffers,
 * table growth) win big.
 */
export function emitZeroRange(w: ByteWriter, ptrL: number, sizeL: number, curL: number, endL: number): void {
  w.byte(OP_LOCAL_GET).u32(sizeL);
  w.byte(OP_I32_CONST).s32(RT_BULK_FILL_MIN);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(ptrL); // dst = ptr
  w.byte(OP_I32_CONST).s32(0); // value
  w.byte(OP_LOCAL_GET).u32(sizeL); // len
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_FILL).byte(0x00); // memory 0
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_LOCAL_SET).u32(curL);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(curL);
  w.byte(OP_LOCAL_GET).u32(endL);
  w.byte(OP_I32_GE_S);
  w.byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(curL);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(curL);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(curL);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
}

/**
 * Emit the counted-allocation tail shared by the free-list hit and the bump
 * path: write the RC header and type tag, increment `g_live_objects`, file
 * the allocation in the leak-report side table (an alloc-log build only;
 * `siteL` is the local holding the site argument), and leave the pointer on
 * the stack. A gc build passes `classSizeL` — the local holding the block's
 * reserved capacity — for the registry link (see the registry section's
 * reuse law).
 */
export function emitRcHeaderTail(w: ByteWriter, ptrL: number, typeIdL: number, siteL: number, classSizeL?: number): void {
  // Header: strong_rc = 1 (+0), weak_rc = 0 (+4), type_tag = typeId (+8).
  // Enums pass the tag word pre-packed — typeId | (variant << 16) — from the
  // allocEnum site; every other kind passes its plain type id.
  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_STORE).u32(2).u32(0);

  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_STORE).u32(2).u32(4);

  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_LOCAL_GET).u32(typeIdL);
  w.byte(OP_I32_STORE).u32(2).u32(TYPE_TAG_OFFSET);

  // g_live_objects += 1
  w.byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_GLOBAL_SET).u32(GLOBAL_LIVE_OBJECTS);

  // alloc-log: (ptr, tag, site) -> the side table (a release build: nothing)
  emitAllocLogPutCall(w, ptrL, typeIdL, siteL);

  // gc build: register the block through its class-end trailer
  // (t = ptr + classSize - 8). The state word carries the reuse law's
  // evidence: DEAD means the block's stale entry is still linked — RESUME it
  // in place (state := LIVE; the link word and the head are untouched, the
  // block appears exactly once at its old position). Anything else — zero
  // virgin memory or UNLINKED from a past collect — links fresh at the head.
  // The fresh link's state starts at LIVE: between collects it is
  // meaningless (the collector's first pass overwrites it), and a Drop
  // hook's mid-collect allocation reads as live so it sits out the current
  // pass.
  if (gcEmit && classSizeL !== undefined) {
    // t = ptr + (classSize - GC_REG_BYTES); st = *(t + 4)
    w.byte(OP_LOCAL_GET).u32(ptrL);
    w.byte(OP_LOCAL_GET).u32(classSizeL);
    w.byte(OP_I32_CONST).s32(-GC_REG_BYTES);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_ADD);
    w.byte(OP_LOCAL_TEE).u32(classSizeL); // t rides the spent classSize local
    w.byte(OP_I32_LOAD).u32(2).u32(4);
    // if st == DEAD: *(t + 4) = LIVE; return ptr (the resumed branch)
    w.byte(OP_I32_CONST).s32(GC_STATE_DEAD);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(classSizeL);
    w.byte(OP_I32_CONST).s32(GC_STATE_LIVE);
    w.byte(OP_I32_STORE).u32(2).u32(4);
    w.byte(OP_ELSE);
    // fresh link: *(t) = g_gc_head; *(t + 4) = LIVE; g_gc_head = ptr
    w.byte(OP_LOCAL_GET).u32(classSizeL);
    w.byte(OP_GLOBAL_GET).u32(globalGcHead);
    w.byte(OP_I32_STORE).u32(2).u32(0);
    w.byte(OP_LOCAL_GET).u32(classSizeL);
    w.byte(OP_I32_CONST).s32(GC_STATE_LIVE);
    w.byte(OP_I32_STORE).u32(2).u32(4);
    w.byte(OP_LOCAL_GET).u32(ptrL);
    w.byte(OP_GLOBAL_SET).u32(globalGcHead);
    w.byte(OP_END);
  }

  // return ptr
  w.byte(OP_LOCAL_GET).u32(ptrL);
}

/**
 * Emit the bump-allocation middle of `rho_alloc`/`rho_raw_alloc`: advance the
 * bump pointer from `ptrL` by `sizeL` bytes, growing linear memory
 * geometrically when `newEnd` (in `endL`) exceeds it, and install the new bump
 * pointer. The grow delta is the pages still short plus half the current size
 * plus one, so repeated small allocations amortize into large, cheap grows
 * instead of one page per call; a refused grow takes the OOM abort (see
 * `emitOomAbort` — the trap record in trap mode, the `rho.oom` import in hook
 * mode), carrying `siteL` — the allocation site — when the caller has one.
 * In fixed-size mode no grow runs at all: the memory section pins the
 * maximum at the initial size, so a `newEnd` past it is the OOM abort
 * directly.
 */
export function emitBumpPath(w: ByteWriter, ptrL: number, sizeL: number, endL: number, siteL?: number): void {
  // newEnd = ptr + size
  w.byte(OP_GLOBAL_GET).u32(GLOBAL_HEAP_PTR);
  w.byte(OP_LOCAL_TEE).u32(ptrL);
  w.byte(OP_LOCAL_GET).u32(sizeL);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(endL);

  if (fixedMemoryEmit) {
    // newEnd past the fixed reservation is the abort; memory.grow never runs.
    w.byte(OP_LOCAL_GET).u32(endL);
    w.byte(OP_MEMORY_SIZE).byte(0x00);
    w.byte(OP_I32_CONST).s32(16);
    w.byte(OP_I32_SHL);
    w.byte(OP_I32_GT_U);
    w.byte(OP_IF).byte(BLOCK_VOID);
    emitOomAbort(w, sizeL, siteL);
    w.byte(OP_END);
  } else {
    w.byte(OP_BLOCK).byte(BLOCK_VOID);
    w.byte(OP_LOOP).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(endL);
    w.byte(OP_MEMORY_SIZE).byte(0x00);
    w.byte(OP_I32_CONST).s32(16);
    w.byte(OP_I32_SHL);
    w.byte(OP_I32_GT_U);
    w.byte(OP_I32_EQZ);
    w.byte(OP_BR_IF).u32(1); // break if enough memory
    // delta = ((newEnd - (memory.size << 16)) + 65535) >> 16 — pages still short
    w.byte(OP_LOCAL_GET).u32(endL);
    w.byte(OP_MEMORY_SIZE).byte(0x00);
    w.byte(OP_I32_CONST).s32(16);
    w.byte(OP_I32_SHL);
    w.byte(OP_I32_SUB);
    w.byte(OP_I32_CONST).s32(65535);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_CONST).s32(16);
    w.byte(OP_I32_SHR_U);
    // + memory.size / 2 + 1
    w.byte(OP_MEMORY_SIZE).byte(0x00);
    w.byte(OP_I32_CONST).s32(1);
    w.byte(OP_I32_SHR_U);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_CONST).s32(1);
    w.byte(OP_I32_ADD);
    w.byte(OP_MEMORY_GROW).byte(0x00);
    w.byte(OP_I32_CONST).s32(-1);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    emitOomAbort(w, sizeL, siteL);
    w.byte(OP_END);
    w.byte(OP_BR).u32(0);
    w.byte(OP_END);
    w.byte(OP_END);
  }

  // g_heap_ptr = newEnd
  w.byte(OP_LOCAL_GET).u32(endL);
  w.byte(OP_GLOBAL_SET).u32(GLOBAL_HEAP_PTR);
}

/**
 * Emit `rho_alloc(size: i32, typeId: i32, site: i32) -> i32`: the third
 * argument is the ALLOCATION SITE — the allocating expression's composite
 * source offset, stamped `i32.const` at every call site (`emitAllocSiteArg`;
 * 0 where the call comes from a shared runtime helper with no source site of
 * its own). The failed-grow path files it into the trap record's offset word
 * (see `emitOomAbort`), and an alloc-log build (`EmitOptions.allocLog`) also
 * stores it in the leak-report side table's entry — one argument serving
 * both readers. Allocates `size` bytes (8-byte aligned) — popping a zeroed
 * block from the size-class free list when one is free, bumping (and growing
 * linear memory geometrically if needed) otherwise — initializes the 8-byte
 * RC header (`strong_rc = 1`, `weak_rc = 0`) and `type_tag`, zeros the
 * payload, and increments `g_live_objects`. The alloc-log tail also files
 * the block in the leak-report side table (see the section comment on the
 * helpers). The bump path reserves the FULL class size (see the free-list
 * law), so every block's capacity is its class size and a pop from the
 * request's class always fits. A gc build appends the registry trailer's
 * eight bytes to the request (the class math sees the grown shape), stops
 * the zero range eight bytes short of the class end (the trailer keeps its
 * previous life's state word — the reuse law's evidence), and registers the
 * block through its class-end trailer (resume in place, or link fresh — see
 * the registry section).
 */
export function emitRhoAllocBody(): Uint8Array {
  // params: 0 = size, 1 = typeId, 2 = site
  // locals: 3 = alignedSize, 4 = ptr, 5 = newEnd, 6 = cur,
  //         7 = class idx, 8 = head addr, 9 = classSize
  const siteL = 2; // the site param's local index
  const base = 3; // first scratch local
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  // alignedSize = (size + 7) & ~7 — a gc build appends the registry trailer's
  // eight bytes (GC_REG_BYTES): the class math, the bump path and the zero
  // range below all see the grown request, so the block's capacity covers
  // payload + trailer exactly like it covers payload alone in a plain build.
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(7);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(-8);
  w.byte(OP_I32_AND);
  if (gcEmit) {
    w.byte(OP_I32_CONST).s32(GC_REG_BYTES);
    w.byte(OP_I32_ADD);
  }
  w.byte(OP_LOCAL_SET).u32(base);

  // classSize = the block's reserved capacity: idx < 32 ? __rho_class_size(idx)
  // (the class size itself) : alignedSize (oversized requests skip the free
  // list entirely, so they keep their exact size and bump exactly).
  emitSizeClassIndex(w, base, base + 4);
  w.byte(OP_LOCAL_GET).u32(base + 4);
  w.byte(OP_I32_CONST).s32(FREE_LIST_CLASSES);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(0x7f); // block type: i32 result
  w.byte(OP_LOCAL_GET).u32(base + 4);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_SIZE));
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(base);
  w.byte(OP_END);
  w.byte(OP_LOCAL_SET).u32(base + 6);

  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  // Free-list fast path: ptr = head[class(alignedSize)]; when non-zero the
  // head advances past it and the bump path is skipped.
  emitFreeListPopKnownIdx(w, base + 4, base + 1, base + 5);
  w.byte(OP_LOCAL_GET).u32(base + 1);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // head[class] = *(ptr): unlink the popped block.
  w.byte(OP_LOCAL_GET).u32(base + 5);
  w.byte(OP_LOCAL_GET).u32(base + 1);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_BR).u32(1); // leave the block with ptr set
  w.byte(OP_END);

  // Bump path: ptr = g_heap_ptr; grow as needed; g_heap_ptr = newEnd. The
  // bump advances by classSize, so the fresh block also fits its class.
  emitBumpPath(w, base + 1, base + 6, base + 2, siteL);
  w.byte(OP_END); // end $block

  // The statistics tail: count the allocation (the region reserves itself on
  // the first call — a raw bump advance, so the count lands after the block
  // is already taken and before the header write; see STATS_BASE_ADDR). idx
  // (base+4) and classSize (base+6) are exactly the ladder's outputs here —
  // the gc branch below spends base+6 as the trailer address, so the call
  // must precede it. An oversized block (idx >= 32) counts the event only.
  w.byte(OP_LOCAL_GET).u32(base + 4);
  w.byte(OP_LOCAL_GET).u32(base + 6);
  w.byte(OP_CALL).u32(rt(FN_RHO_STATS_ALLOC));

  // Zero + header + live count (+ alloc-log put, + gc link) + return (shared
  // by both paths; ptr in base+1, end bound in base+2 for the word loop). A
  // gc build zeroes ptr + (classSize - 8) bytes — the class-end trailer's
  // words keep their previous life's values, which is exactly the reuse
  // law's evidence (see the registry section); the alignedSize local is
  // spent by then and becomes the zero length.
  if (gcEmit) {
    w.byte(OP_LOCAL_GET).u32(base + 6);
    w.byte(OP_I32_CONST).s32(-GC_REG_BYTES);
    w.byte(OP_I32_ADD);
    w.byte(OP_LOCAL_SET).u32(base); // zeroLen = classSize - 8
    w.byte(OP_LOCAL_GET).u32(base + 1);
    w.byte(OP_LOCAL_GET).u32(base);
    w.byte(OP_I32_ADD);
    w.byte(OP_LOCAL_SET).u32(base + 2);
  } else {
    w.byte(OP_LOCAL_GET).u32(base + 1);
    w.byte(OP_LOCAL_GET).u32(base);
    w.byte(OP_I32_ADD);
    w.byte(OP_LOCAL_SET).u32(base + 2);
  }
  emitZeroRange(w, base + 1, base, base + 3, base + 2);
  emitRcHeaderTail(w, base + 1, 1, siteL, gcEmit ? base + 6 : undefined);
  w.byte(OP_END);
  return w.bytes;
}


/**
 * The statistics call the object-recycle sites share: with the block's
 * stated byte size in `sizeL`, count the recycle (see `__rho_stats_free`).
 * Gated on the size being known — an unknown tag abandons the block, never
 * misclassified, and abandons its count with it (the one shape where the
 * statistics and `__rho_live_objects` can differ, and a well-formed heap
 * never produces it).
 */
export function emitStatsFreeCall(w: ByteWriter, sizeL: number): void {
  w.byte(OP_LOCAL_GET).u32(sizeL);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(sizeL);
  w.byte(OP_CALL).u32(rt(FN_RHO_STATS_FREE));
  w.byte(OP_END);
}

/**
 * Emit `rho_dup(ptr: i32)`: null-safe increment of `strong_rc` at `ptr + 0`.
 */
/** The RC guard: true (on the stack) when `ptr` is not a counted heap object —
 * null, runtime scratch, or a static immortal pool object. */
export function emitNotHeapObject(w: ByteWriter, ptr: number): void {
  w.byte(OP_LOCAL_GET).u32(ptr);
  w.byte(OP_I32_CONST).s32(heapBase);
  w.byte(OP_I32_LT_U);
}


export function emitRhoDupBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));

  // Static immortals (and null) are shared without touching the count.
  emitNotHeapObject(w, 0);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // *(ptr + 0) = *(ptr + 0) + 1
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(2).u32(0);

  w.byte(OP_END);
  return w.bytes;
}

/**
 * Inside the `rho_drop` disposal walk (`ptrL` = collection pointer local;
 * locals 4 = i, 5 = cap, 6 = dataPtr, 7 = slotAddr): emit a loop over every
 * hash-table slot, dropping the key and/or value word of each live slot.
 * Control words 0 and 1 mark empty slots and tombstones, which hold nothing
 * to release. The slot stride is read from the object (+28): a map whose
 * value is an i64 or f64 lays its slots out at 24 bytes, and the type tag
 * does not carry that bit. Owned slots go through `__rho_drop_child`, so a
 * dying child queues on the walk stack instead of recursing.
 */
export function emitDropHashTableSlots(w: ByteWriter, ptrL: number, dropKey: boolean, dropValue: boolean): void {
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(HT_CAP).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(HT_DATA).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  // slotAddr = dataPtr + i * slotSize (16, or 24 for wide-value maps)
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_SIZE_FIELD).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(7);
  // if *(slotAddr) > 1 (unsigned): drop key and/or value
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_CTRL);
  w.byte(OP_I32_CONST).s32(HT_CTRL_LIVE - 1);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  if (dropKey) {
    w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY).byte(OP_CALL).u32(rt(FN_RHO_DROP_CHILD));
  }
  if (dropValue) {
    w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_CALL).u32(rt(FN_RHO_DROP_CHILD));
  }
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
}

/**
 * Emit the free-list push of a dropped collection's raw buffer, reading cap,
 * data pointer and (for hash tables) the slot stride off the dying object at
 * `ptrL`. `mulL` receives the byte size; `idxL`/`headL` are push scratch. Used
 * by the drop walk, so the buffer's block leaves the heap during disposal,
 * before the object block itself is pushed (the object's own push happens
 * last, at the end of the walk iteration, after its children are disposed).
 */
export function emitDropBufferPush(w: ByteWriter, ptrL: number, stride: number | null, mulL: number, idxL: number, headL: number): void {
  // cap = *(ptr + 16); data = *(ptr + 20)
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(16).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(6);
  if (stride === null) {
    // Hash tables carry their slot size at +28 (16, or 24 for wide values).
    w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_SIZE_FIELD).byte(OP_LOCAL_SET).u32(7);
    w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(mulL);
  } else {
    w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(stride).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(mulL);
  }
  emitFreeListPush(w, 6, mulL, idxL, headL, true); // a raw buffer (a gc build: the raw table)
}

/**
 * The hash-table disposal's second push: the control-byte array at HT_CTRLS,
 * stated at its exact allocation length `htCtrlBytes(cap)` so the block lands
 * back on the class it came from (locals 5 = cap, 6 = data, 7 = length
 * scratch — all dead after the slot-array push at every call site).
 */
export function emitDropCtrlPush(w: ByteWriter, ptrL: number, idxL: number, headL: number): void {
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(HT_CAP).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(HT_CTRLS).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(HT_GROUP).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(HT_GROUP).byte(OP_I32_GE_U).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(7);
  emitFreeListPush(w, 6, 7, idxL, headL);
}

/**
 * Emit `__rho_drop_push(entry: i32)`: push one entry onto the disposal walk's
 * stack. The entry packs the dying block's pointer with bit 0 = its
 * "weakly reachable at death" flag (pointers are 8-aligned, so the bit is
 * free). The stack's base / top / capacity cells sit in the reserved runtime
 * region (DROP_STACK_BASE); the entries live in a bump-reserved heap region
 * that grows by doubling. The reservation is a raw advance of the bump
 * pointer — never `rho_alloc`, whose free-list pop could hand a pending
 * walk's memory to an allocation. On exhaustion the region moves to a fresh
 * bump block twice the size and the live entries are copied; a refused
 * memory grow reports OOM through the imported `rho.oom`, like the
 * allocator's bump path. The region is kept after the walk (the top cell
 * returns to 0), so repeated deep drops reuse the same reservation.
 */
export function emitRhoDropPushBody(): Uint8Array {
  // param: 0 = entry
  // locals: 1 = top, 2 = cap, 3 = newCap, 4 = newBase, 5 = newEnd, 6 = newBytes
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  w.byte(OP_I32_CONST).s32(DROP_STACK_TOP).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_I32_CONST).s32(DROP_STACK_CAP).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(2);

  // Fast path: top < cap — store at base + top*4 and bump the top.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(DROP_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(DROP_STACK_TOP);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // Grow: newCap = cap == 0 ? 64 : cap * 2; newBytes = newCap * 4.
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(1).byte(OP_I32_SHL).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(DROP_STACK_INIT_CAP).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL).byte(OP_LOCAL_SET).u32(6);

  // newBase = g_heap_ptr; grow memory as needed; g_heap_ptr = newBase + newBytes.
  emitBumpPath(w, 4, 6, 5);

  // Move the live entries (a first reservation has none).
  w.byte(OP_I32_CONST).s32(DROP_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4); // dst = newBase
  w.byte(OP_I32_CONST).s32(DROP_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0); // src = old base
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL); // len = top * 4
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_END);

  w.byte(OP_I32_CONST).s32(DROP_STACK_BASE).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(DROP_STACK_CAP).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_STORE).u32(2).u32(0);

  // Store the entry at the new base and bump the top (as in the fast path).
  w.byte(OP_I32_CONST).s32(DROP_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(DROP_STACK_TOP);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(2).u32(0);

  w.byte(OP_END);
  return w.bytes;
}

// ---------------------------------------------------------------------------
// The alloc-log side table: the leak report's window on the heap. A module
// built with `EmitOptions.allocLog` records every `rho_alloc` in an open-
// addressing hash set keyed by the block's address — one entry of three
// words (address, type tag, allocation-site offset; ALLOC_LOG_ENTRY_SIZE
// bytes) — and removes the entry when the disposal walk recycles the block,
// so the table's live entries are exactly the objects the exit-time leak
// counter (`__rho_live_objects`) counts.
//
// The table rides in the bump heap beside the objects: the entry array is
// bump-reserved (never freed, like the drop stack) and rehash-grows by
// doubling when the load would pass 3/4. Its law rests on two facts the
// allocator already guarantees:
//
// - bump-reserved memory is zero: nothing is ever written above g_heap_ptr,
//   so a freshly reserved capacity is an all-empty table without a wipe;
// - addresses are unique among live entries: a block re-entering the table
//   always went through the free list, and the free-list push removed its
//   old entry first, so `put` never has to update a key in place (it still
//   does, defensively — a torn invariant writes one entry, not two).
//
// Removal is tombstoning (the ptr word flips to ALLOC_LOG_TOMBSTONE); the
// next rehash compacts them away. Probes stay bounded because the load law
// keeps at least a quarter of the slots empty, so every probe hits an empty
// slot in bounded steps.
//
// The host reads the state cells at ALLOC_LOG_STATE_ADDR (ir.ts) after
// `main` returns: base, capacity, live count, tombstones. `rho run
// --leak-report` walks the entries, buckets them by (type, site) and
// resolves each site offset against the source it compiled — the same
// offset-to-line law the trap record's location reports use.
// ---------------------------------------------------------------------------

/**
 * The `rho_alloc` site argument every build emits: the allocation site as an
 * `i32.const` (0 for the shared runtime helpers, which have no source site of
 * their own). The failed-grow path reads the same argument into the trap
 * record's offset word, so a release build's out-of-memory names its site
 * exactly like a debug build's; the alloc-log build's table additionally
 * files the argument per block (see `emitRhoAllocLogPutBody`).
 */
export function emitAllocSiteArg(w: ByteWriter, site: number): void {
  w.byte(OP_I32_CONST).s32(site);
}

/** The alloc-log build's `__rho_alloclog_put(ptr, tag, site)` tail call, or nothing in a release build. */
export function emitAllocLogPutCall(w: ByteWriter, ptrL: number, tagL: number, siteL: number): void {
  if (!allocLogEmit) return;
  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_LOCAL_GET).u32(tagL);
  w.byte(OP_LOCAL_GET).u32(siteL);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOCLOG_PUT));
}

/** The alloc-log build's `__rho_alloclog_remove(ptr)` call at a disposal step, or nothing in a release build. */
export function emitAllocLogRemoveCall(w: ByteWriter, ptrL: number): void {
  if (!allocLogEmit) return;
  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOCLOG_REMOVE));
}

/**
 * The probe hash: the multiplicative high bits of the block address,
 * `ptr * 0x9E3779B1 >> (clz(cap) + 1)`. A power-of-two capacity has
 * `clz(cap) + 1 = 32 - log2(cap)`, so the shift keeps exactly the top
 * log2(cap) bits and the value lands in [0, cap) with no second mask.
 * Pointers are 8-aligned, so the multiply's low bits would be useless — the
 * golden-ratio high bits spread them.
 */
export function emitAllocLogHash(w: ByteWriter, ptrL: number, capL: number, dstL: number): void {
  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_I32_CONST).s32(0x9E3779B1 | 0);
  w.byte(OP_I32_MUL);
  w.byte(OP_LOCAL_GET).u32(capL);
  w.byte(OP_I32_CLZ);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_SHR_U);
  w.byte(OP_LOCAL_SET).u32(dstL);
}

/**
 * Add `delta` to the u32 cell at `addr` (one of the alloc-log state words),
 * using `tmpL` as scratch. The computed sum lands in `tmpL` first and the
 * address is pushed below it after — `i32.store` pops value-then-address, so
 * the naive `addr; load; ...; addr; store` re-push hands the store the
 * computed sum as the ADDRESS and the constant as the value.
 */
export function emitAllocLogCellAdd(w: ByteWriter, addr: number, delta: number, tmpL: number): void {
  w.byte(OP_I32_CONST).s32(addr);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(delta);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(tmpL);
  w.byte(OP_I32_CONST).s32(addr);
  w.byte(OP_LOCAL_GET).u32(tmpL);
  w.byte(OP_I32_STORE).u32(2).u32(0);
}

/**
 * Emit `__rho_alloclog_put(ptr: i32, tag: i32, site: i32)`: file one live
 * allocation in the side table. Doubles the entry array first when the new
 * load would pass 3/4 — the growth is a bump reservation whose region is zero
 * by the bump law, rehashed from the old array — then probes for the first
 * empty-or-tombstone slot from the hash and writes the entry there, reusing a
 * tombstone (its counter falls) before spending an empty slot (the live count
 * rises). The tag is masked to its low half before the store: enums pass
 * their variant packed into the high half and the host names types by the
 * plain tag. Included only in an alloc-log build.
 */
export function emitRhoAllocLogPutBody(): Uint8Array {
  // params: 0 = ptr, 1 = tag, 2 = site
  // locals: 3 = cap, 4 = probe idx, 5 = entry addr, 6 = key at entry,
  //         7 = first tombstone addr (-1 = none), 8/9 = grow base/end,
  //         10 = grow scratch (old base / loop bound), 11 = grow scratch
  //         (old idx), 12 = grow scratch (newCap / byte count)
  const w = new ByteWriter();
  w.raw(encodeLocals([
    ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32,
    ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32,
    ValType.I32,
  ]));

  // Lazy first reservation: cap == 0 means no table yet. Bump-reserve the
  // initial capacity; the region is zero (nothing above g_heap_ptr is ever
  // written), so the fresh bytes ARE the empty table.
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_CAP).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_INIT_CAP * ALLOC_LOG_ENTRY_SIZE).byte(OP_LOCAL_SET).u32(12);
  emitBumpPath(w, 8, 12, 9);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_BASE).byte(OP_LOCAL_GET).u32(8).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_CAP).byte(OP_I32_CONST).s32(ALLOC_LOG_INIT_CAP).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_USED).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_TOMB).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_END);

  // cap = *(ALLOC_LOG_CAP)
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_CAP).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(3);

  // Growth: (used + tombs + 1) * DEN > cap * NUM doubles the array — rehash
  // into a fresh bump region (zero), compacting the tombstones away.
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_USED).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_TOMB).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_MAX_LOAD_DEN);
  w.byte(OP_I32_MUL);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_MAX_LOAD_NUM);
  w.byte(OP_I32_MUL);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // newCap = cap * 2 (local 10); newBytes = newCap * 12 (local 12);
  // newBase = bump(newBytes). Local 12 is spent on the byte count — the
  // capacity rides local 10 through the whole growth step.
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(1).byte(OP_I32_SHL).byte(OP_LOCAL_SET).u32(10);
  w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_CONST).s32(ALLOC_LOG_ENTRY_SIZE).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(12);
  emitBumpPath(w, 8, 12, 9);
  // Rehash: for old = 0..cap, a live key (unsigned > 0 — skips empties and
  // tombstones alike) probes the new array for its first empty slot and
  // copies the three words across. The new array holds no tombstones.
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(11);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(11).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_GE_U).byte(OP_BR_IF).u32(1);
  // entry = oldBase + old * 12; key = *(entry)
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(11).byte(OP_I32_CONST).s32(ALLOC_LOG_ENTRY_SIZE).byte(OP_I32_MUL);
  w.byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // A tombstone is not a live entry: the walk skips it here, so the fresh
  // array carries real addresses only — a copied tombstone would sit
  // uncounted (the tomb cell resets below) and every later reuse of it
  // would drop the tomb count below zero, under-firing the growth law
  // until a probe ran past the last empty slot.
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_TOMBSTONE);
  w.byte(OP_I32_EQ);
  w.byte(OP_BR_IF).u32(0);
  // probe: j = hash(key, newCap); while *(newBase + j*12) != 0: j = (j+1) & (newCap-1)
  emitAllocLogHash(w, 6, 10, 4);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(8);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(ALLOC_LOG_ENTRY_SIZE).byte(OP_I32_MUL);
  w.byte(OP_I32_ADD).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_EQZ);
  w.byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  // copy the three words
  w.byte(OP_LOCAL_GET).u32(8).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(ALLOC_LOG_ENTRY_SIZE).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_ENTRY_SIZE);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_END); // end if key live
  w.byte(OP_LOCAL_GET).u32(11).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(11);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  // install the new array; the tombstones are gone
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_BASE).byte(OP_LOCAL_GET).u32(8).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_CAP).byte(OP_LOCAL_GET).u32(10).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_TOMB).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(10).byte(OP_LOCAL_SET).u32(3); // cap = newCap
  w.byte(OP_END);

  // Probe from the hash for the first empty slot (a live duplicate cannot
  // exist — every re-allocation's address had its entry removed at the
  // free-list push — but a match overwrites in place, defensively), naming
  // the first tombstone on the way as the preferred insert slot.
  emitAllocLogHash(w, 0, 3, 4);
  w.byte(OP_I32_CONST).s32(-1).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  // entry = *(ALLOC_LOG_BASE) + idx * 12; key = *(entry)
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(ALLOC_LOG_ENTRY_SIZE).byte(OP_I32_MUL);
  w.byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(6);
  // key == ptr: overwrite the tag/site words and leave (defensive)
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK).byte(OP_I32_AND).byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_STORE).u32(2).u32(8);
  w.byte(OP_RETURN);
  w.byte(OP_END);
  // key == 0: the insert slot is here (or the first tombstone seen) — leave
  // the loop with the empty slot's address in local 5
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_I32_EQZ);
  w.byte(OP_BR_IF).u32(1);
  // key == -1: remember the first tombstone's address
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_I32_CONST).s32(-1).byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(-1).byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END); // end loop
  w.byte(OP_END); // end block — idx (4) names an empty slot

  // Insert: a remembered tombstone first (the slot turns live again: the
  // live count rises, the tombstone count falls), else the empty slot (the
  // live count rises).
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(-1).byte(OP_I32_NE);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK).byte(OP_I32_AND).byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_STORE).u32(2).u32(8);
  emitAllocLogCellAdd(w, ALLOC_LOG_USED, 1, 13);
  emitAllocLogCellAdd(w, ALLOC_LOG_TOMB, -1, 13);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK).byte(OP_I32_AND).byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_STORE).u32(2).u32(8);
  emitAllocLogCellAdd(w, ALLOC_LOG_USED, 1, 13);
  w.byte(OP_END);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_alloclog_remove(ptr: i32)`: tombstone the live entry the dying
 * block's address names, moving one count from `used` to the tombstone side.
 * The probe walks until an empty slot: the load law keeps the table from
 * filling, so every probe terminates; a missing key (an allocation the log
 * never saw cannot die in it — but a doubly-removed one would) walks to the
 * same empty and leaves quietly. Included only in an alloc-log build.
 */
export function emitRhoAllocLogRemoveBody(): Uint8Array {
  // param: 0 = ptr; locals: 1 = cap, 2 = probe idx, 3 = entry addr, 4 = key
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  // No table (no logged allocation ever happened): nothing to remove.
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_CAP).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  emitAllocLogHash(w, 0, 1, 2);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(ALLOC_LOG_ENTRY_SIZE).byte(OP_I32_MUL);
  w.byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(4);
  // empty slot: the key is not present — done
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_EQZ);
  w.byte(OP_BR_IF).u32(1);
  // match: tombstone the slot and move one count from used to tombstones
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(ALLOC_LOG_TOMBSTONE).byte(OP_I32_STORE).u32(2).u32(0);
  emitAllocLogCellAdd(w, ALLOC_LOG_USED, -1, 4);
  emitAllocLogCellAdd(w, ALLOC_LOG_TOMB, 1, 4);
  w.byte(OP_RETURN);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END); // end loop
  w.byte(OP_END); // end block
  w.byte(OP_END);
  return w.bytes;
}
