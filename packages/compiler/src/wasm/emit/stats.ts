// The memory-statistics bodies: the two counting helpers the allocation and
// recycle sites call (`__rho_stats_alloc` / `__rho_stats_free`) and the six
// specification exports every module carries (`__rho_stats_allocs`,
// `__rho_stats_frees`, `__rho_stats_live_bytes`, `__rho_stats_high_water`,
// `__rho_stats_pages`, `__rho_stats_hist`). The state lives in a bump-
// reserved region whose address the base cell at STATS_BASE carries (see
// STATS_BASE_ADDR in ir.ts for the region's layout and the counting law).

import { OP_END, OP_ELSE, OP_I32_ADD, OP_I32_CONST, OP_I32_EQZ, OP_I32_GE_U, OP_I32_LOAD, OP_I32_SHL, OP_I32_STORE, OP_I32_SUB, OP_I32_LT_U, OP_I64_ADD, OP_I64_CONST, OP_I64_EXTEND_I32_U, OP_I64_GT_S, OP_I64_LOAD, OP_I64_STORE, OP_I64_SUB, OP_LOCAL_GET, OP_LOCAL_SET, OP_MEMORY_SIZE, OP_CALL, OP_RETURN, BLOCK_VOID, OP_IF } from "./ops.js";
import { ByteWriter, ValType } from "../encoder.js";
import { encodeLocals } from "./typetable.js";
import { STATS_ALLOCS_OFFSET, STATS_FREES_OFFSET, STATS_HIST_OFFSET, STATS_HIGH_WATER_OFFSET, STATS_LIVE_BYTES_OFFSET, STATS_REGION_BYTES } from "../../ir.js";
import { STATS_BASE } from "./layout.js";
import { FN_RHO_CLASS_INDEX, FN_RHO_CLASS_SIZE } from "./ordinals.js";
import { emitBumpPath } from "./alloc.js";
import { rt } from "./state.js";

/** Load the base cell into `dstL` (`i32.load` at STATS_BASE, zero-init). */
function loadBase(w: ByteWriter, dstL: number): void {
  w.byte(OP_I32_CONST).s32(STATS_BASE);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_SET).u32(dstL);
}

/**
 * Emit `__rho_stats_alloc(idx: i32, classSize: i32)`: the counting tail
 * `rho_alloc` calls after a block is taken (pop or bump alike — the two
 * paths converge on one shared tail). Reserves the statistics region on the
 * first call (a raw bump advance, like the drop stack's — never `rho_alloc`
 * itself, whose recursion would be absurd and whose pop could not serve a
 * reservation), then counts the allocation: `allocations += 1` always; the
 * bytes and the histogram only when the class index is inside the ladder
 * (`idx < 32`) — an oversized block is never recycled, so counting its
 * bytes would make live bytes never come down (see the counting law at
 * STATS_BASE_ADDR). The high-water mark tracks every live-bytes increase.
 *
 * `idx` and `classSize` arrive from `rho_alloc`'s own locals: the body
 * computed the ladder once and both paths hold the reserved capacity, so
 * the helper recomputes nothing on the hot path.
 */
export function emitRhoStatsAllocBody(): Uint8Array {
  // params: 0 = idx, 1 = classSize; locals: 2 = base, 3 = reserve size, 4 = end scratch
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32]));
  loadBase(w, 2);
  // First call: base == 0 — reserve the region and publish its address.
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(STATS_REGION_BYTES);
  w.byte(OP_LOCAL_SET).u32(3);
  emitBumpPath(w, 2, 3, 4); // base = old g_heap_ptr; g_heap_ptr += 160
  w.byte(OP_I32_CONST).s32(STATS_BASE);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_END);

  // allocations += 1
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I64_LOAD).u32(3).u32(STATS_ALLOCS_OFFSET);
  w.byte(OP_I64_CONST).s64(1n);
  w.byte(OP_I64_ADD);
  w.byte(OP_I64_STORE).u32(3).u32(STATS_ALLOCS_OFFSET);

  // Inside the ladder: live bytes += classSize; high-water; histogram[idx] += 1.
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(32);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);

  // live_bytes += classSize
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I64_LOAD).u32(3).u32(STATS_LIVE_BYTES_OFFSET);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I64_EXTEND_I32_U);
  w.byte(OP_I64_ADD);
  w.byte(OP_I64_STORE).u32(3).u32(STATS_LIVE_BYTES_OFFSET);

  // if live_bytes > high_water: high_water = live_bytes
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I64_LOAD).u32(3).u32(STATS_LIVE_BYTES_OFFSET);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I64_LOAD).u32(3).u32(STATS_HIGH_WATER_OFFSET);
  w.byte(OP_I64_GT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I64_LOAD).u32(3).u32(STATS_LIVE_BYTES_OFFSET);
  w.byte(OP_I64_STORE).u32(3).u32(STATS_HIGH_WATER_OFFSET);
  w.byte(OP_END);

  // histogram[idx] += 1 (the addr is base + 32 + idx*4)
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(STATS_HIST_OFFSET);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(2).u32(STATS_HIST_OFFSET);

  w.byte(OP_END);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_stats_free(size: i32)`: the counting twin the object-recycle
 * sites call — exactly the points `g_live_objects` decrements at (`rho_drop`'s
 * two retirement branches, `rho_weak_drop`'s, the collector's dispose-one),
 * with `size` holding the same stated byte size the free-list push classifies.
 * `deallocations += 1` always — so `allocations - deallocations` tracks
 * `__rho_live_objects` at every pause, the exit check and the statistics
 * agree unconditionally — while the bytes and the histogram mirror the
 * push's own skip law: the class index must land inside the ladder.
 */
export function emitRhoStatsFreeBody(): Uint8Array {
  // params: 0 = size; locals: 1 = base, 2 = idx
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32]));
  loadBase(w, 1);
  // No region (defensive — every recycle follows an allocation): done.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // deallocations += 1
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I64_LOAD).u32(3).u32(STATS_FREES_OFFSET);
  w.byte(OP_I64_CONST).s64(1n);
  w.byte(OP_I64_ADD);
  w.byte(OP_I64_STORE).u32(3).u32(STATS_FREES_OFFSET);

  // idx = __rho_class_index(size); inside the ladder: bytes and histogram.
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_INDEX));
  w.byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_CONST).s32(32);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);

  // live_bytes -= __rho_class_size(idx)
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I64_LOAD).u32(3).u32(STATS_LIVE_BYTES_OFFSET);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_SIZE));
  w.byte(OP_I64_EXTEND_I32_U);
  w.byte(OP_I64_SUB);
  w.byte(OP_I64_STORE).u32(3).u32(STATS_LIVE_BYTES_OFFSET);

  // histogram[idx] -= 1
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(STATS_HIST_OFFSET);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_STORE).u32(2).u32(STATS_HIST_OFFSET);

  w.byte(OP_END);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * The i64-counter getter shape: `base == 0 ? 0 : *(base + offset)` — the
 * module that has not allocated yet (or cannot allocate at all) answers 0,
 * which is also the correct statistic.
 */
function emitStatsI64Getter(offset: number): Uint8Array {
  // locals: 0 = base
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  loadBase(w, 0);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(0x7e); // block type: i64 result
  w.byte(OP_I64_CONST).s64(0n);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I64_LOAD).u32(3).u32(offset);
  w.byte(OP_END);
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `__rho_stats_allocs() -> i64`: total allocations so far. */
export function emitRhoStatsAllocsBody(): Uint8Array {
  return emitStatsI64Getter(STATS_ALLOCS_OFFSET);
}

/** Emit `__rho_stats_frees() -> i64`: total object recycles so far. */
export function emitRhoStatsFreesBody(): Uint8Array {
  return emitStatsI64Getter(STATS_FREES_OFFSET);
}

/** Emit `__rho_stats_live_bytes() -> i64`: live counted bytes right now. */
export function emitRhoStatsLiveBytesBody(): Uint8Array {
  return emitStatsI64Getter(STATS_LIVE_BYTES_OFFSET);
}

/** Emit `__rho_stats_high_water() -> i64`: the live-bytes peak so far. */
export function emitRhoStatsHighWaterBody(): Uint8Array {
  return emitStatsI64Getter(STATS_HIGH_WATER_OFFSET);
}

/** Emit `__rho_stats_pages() -> i32`: the linear memory's current page count. */
export function emitRhoStatsPagesBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  w.byte(OP_MEMORY_SIZE).byte(0x00);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_stats_hist(idx: i32) -> i32`: the live counted objects in one
 * size class. An index outside the ladder answers 0 (unsigned compare — a
 * negative argument wraps into the out-of-range half), and so does an
 * unreserved region: no allocation has run, so every class is empty.
 */
export function emitRhoStatsHistBody(): Uint8Array {
  // params: 0 = idx; locals: 1 = base
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  loadBase(w, 1);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(32);
  w.byte(OP_I32_GE_U);
  w.byte(OP_IF).byte(0x7f);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(0x7f);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(STATS_HIST_OFFSET);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
  return w.bytes;
}
