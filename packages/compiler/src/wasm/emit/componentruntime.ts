// The component face's runtime helpers: the raw-memory primitives the
// canonical lift/lower adapters (componentthunks.ts) build on, hand-emitted
// like every fixed runtime body (the walks cannot see them).
//
// - `rho_cabi_realloc(old, oldSize, align, newSize) -> ptr` — the canonical
//   ABI's allocator, exported exactly when the component face is on (the
//   engine lowers incoming strings and lists through it, and the adapter's
//   result buffers free through it). Over the module's own raw allocator:
//   a zero `newSize` frees (the block pushed back to the raw buffers' free
//   list at its rounded class), a zero `oldSize` is a fresh allocation,
//   anything else allocates the new block, copies `min(oldSize, newSize)`
//   bytes and frees the old. The raw allocator's blocks are 8-aligned, so
//   every canonical alignment the component types carry (4 or 8) is met
//   without an alignment step; `align` rides the signature and the guard.
// - `__rho_raw_memcpy(dst, src, len)` — one `memory.copy` above the bulk
//   crossover, the byte loop under it (the alloc_string copy's own shape).
// - `__rho_bytes_from_raw(ptr, len) -> obj` — a `Bytes` object over a copy
//   of the bytes at `ptr` (the cap-clamped construction the push-growth
//   invariants own, the length stored after the copy).
// - `__rho_bytes_array_from_raw` / `__rho_word_array_from_raw` /
//   `__rho_wide_array_from_raw` / `__rho_f64_array_from_raw(ptr, count)` —
//   the scalar arrays (tags 10 and 1) over a copy of the elements at `ptr`,
//   one helper per slot width (the element buffer's stride is the helper's
//   own; the disposal walk's stride law rides the tags the constructors
//   bake).

/**
 * The helper names the module's export seeding adds when the component face
 * is on (module.ts reads this list): every one of them seeds whole — a face
 * with an all-flat-scalar export set still exports the realloc the engine's
 * lowering protocol expects.
 */
export const COMPONENT_RUNTIME_SEEDS: readonly string[] = [
  "rho_cabi_realloc",
  "__rho_raw_memcpy",
  "__rho_bytes_from_raw",
  "__rho_bytes_array_from_raw",
  "__rho_word_array_from_raw",
  "__rho_wide_array_from_raw",
  "__rho_f64_array_from_raw",
];

import { ByteWriter, ValType } from "../encoder.js";
import {
  BLOCK_VOID,
  OP_BLOCK,
  OP_BR,
  OP_BR_IF,
  OP_CALL,
  OP_ELSE,
  OP_END,
  OP_I32_ADD,
  OP_I32_AND,
  OP_I32_CONST,
  OP_I32_EQZ,
  OP_I32_GE_S,
  OP_I32_GT_U,
  OP_I32_LOAD,
  OP_I32_LOAD8_U,
  OP_I32_MUL,
  OP_I32_STORE,
  OP_I32_STORE8,
  OP_IF,
  OP_LOCAL_GET,
  OP_LOCAL_SET,
  OP_LOCAL_TEE,
  OP_LOOP,
  OP_PREFIX_0FC,
  OP_RETURN,
  RT_BULK_COPY_MIN,
  SUB_MEMORY_COPY,
} from "./ops.js";
import { emitAllocSiteArg, emitFreeListPush } from "./alloc.js";
import { rt } from "./state.js";
import { FN_RHO_ALLOC, FN_RHO_RAW_ALLOC } from "./ordinals.js";
import { encodeLocals } from "./typetable.js";
import { ARRAY_BYTE_TYPE_TAG, ARRAY_TYPE_TAG, ARRAY_WIDE_TYPE_TAG, BYTES_TYPE_TAG } from "../../types.js";

const I = ValType.I32;



/** The 8-aligned size class helper: `(size + 7) & -8` into `out`. */
function emitAlign8(w: ByteWriter, sizeL: number, outL: number): void {
  w.byte(OP_LOCAL_GET).u32(sizeL);
  w.byte(OP_I32_CONST).s32(7);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(-8);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_SET).u32(outL);
}

/**
 * Emit `rho_cabi_realloc(old: i32, oldSize: i32, align: i32, newSize: i32) -> i32`.
 * The raw allocator's own classing serves the block; the free push rides
 * the raw buffers' free list (raw=true, the same table rho_raw_alloc pops).
 */
export function emitRhoCabiReallocBody(): Uint8Array {
  // params: 0 = old, 1 = oldSize, 2 = align, 3 = newSize
  // locals: 4 = newPtr, 5 = alignedOld, 6 = alignedNew, 7 = classIdx,
  //         8 = head, 9 = minBytes, 10 = copyCur
  const w = new ByteWriter();
  w.raw(encodeLocals([I, I, I, I, I, I, I]));

  // One if/else expression: the zero-size arm frees and answers the stub,
  // the realloc arm allocates, copies and frees — both leave the result the
  // function returns.
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(0x7f); // block type: i32 result — taken when newSize == 0
  // The free arm: newSize == 0 frees the old block (when it held bytes)
  // and answers a non-null stub — the canonical ABI's size-0 realloc.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitAlign8(w, 1, 5);
  emitFreeListPush(w, 0, 5, 7, 8, true);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_ELSE);
  // The realloc arm: rho_raw_alloc(newSize) — zero-filled, 8-aligned (the
  // canonical alignments the component types carry top out at 8).
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC));
  w.byte(OP_LOCAL_SET).u32(4);
  // The copy law: with old bytes on the table, min(oldSize, newSize) moves.
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitAlign8(w, 1, 5);
  emitAlign8(w, 3, 6);
  // minBytes = alignedOld < alignedNew ? alignedOld : alignedNew — the
  // class-rounded sizes (the copy never reads past the old block's class
  // size, never writes past the new one's).
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_I32_GE_S);
  w.byte(OP_IF).byte(0x7f);
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_END);
  w.byte(OP_LOCAL_SET).u32(9);
  // The copy: memory.copy above the bulk crossover, the byte loop under it.
  w.byte(OP_LOCAL_GET).u32(9);
  w.byte(OP_I32_CONST).s32(RT_BULK_COPY_MIN);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(9);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_LOCAL_SET).u32(10);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(10);
  w.byte(OP_LOCAL_GET).u32(9);
  w.byte(OP_I32_GE_S);
  w.byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_LOCAL_GET).u32(10);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(10);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(0).u32(0);
  w.byte(OP_I32_STORE8).byte(0).byte(0);
  w.byte(OP_LOCAL_GET).u32(10);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(10);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
  // The old block frees (its rounded class), after the copy.
  emitFreeListPush(w, 0, 5, 7, 8, true);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_END); // closes the outer if/else
  w.byte(OP_END); // the function frame's own end
  return w.bytes;
}

/** Emit `__rho_raw_memcpy(dst: i32, src: i32, len: i32)`: the raw byte run. */
export function emitRhoRawMemcpyBody(): Uint8Array {
  // params: 0 = dst, 1 = src, 2 = len; locals: 3 = i
  const w = new ByteWriter();
  w.raw(encodeLocals([I]));
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_CONST).s32(RT_BULK_COPY_MIN);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_RETURN);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_GE_S);
  w.byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD8_U).byte(0).byte(0);
  w.byte(OP_I32_STORE8).byte(0).byte(0);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * The from-raw array/bytes builders: the object the module's own
 * constructors shape (24-byte header, cap at +16 clamped to the four-slot
 * starter, indirect data pointer at +20), the bytes copied, the length
 * stored. `slotSize` is the helper's element stride; `tag` the header tag
 * the disposal walk's stride law reads.
 */
function emitArrayFromRawBody(slotSize: number, tag: number): Uint8Array {
  // params: 0 = ptr, 1 = count; locals: 2 = obj, 3 = cap, 4 = bytes, 5 = tmp
  const w = new ByteWriter();
  w.raw(encodeLocals([I, I, I]));
  // cap = count < 4 ? 4 : count (the starter clamp the push-growth owns).
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_I32_GE_S);
  w.byte(OP_IF).byte(0x7f);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_END);
  w.byte(OP_LOCAL_SET).u32(3);
  // obj = rho_alloc(24, tag, site 0) — the object allocator (header, live
  // counter, stats), the same call the array constructors make.
  w.byte(OP_I32_CONST).s32(24);
  w.byte(OP_I32_CONST).s32(tag);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
  w.byte(OP_LOCAL_SET).u32(2);
  // data = rho_raw_alloc(cap * slotSize); *(obj + 20) = data;
  // *(obj + 16) = cap — the capacity the buffer rode in with, the field the
  // disposal walk's buffer push reads back (a zero cap would state size 0
  // and abandon the buffer below the minimum class). The store's operands
  // run address-then-value: the object pointer pushes first and the buffer
  // pointer rides the scratch local, because every later reader — the
  // element copy below, the lift side's layout writer, and the disposal
  // walk's buffer push — reads *(obj + 20). A pointer stored anywhere else
  // (the inverted stack order lands it in the buffer's own payload) leaves
  // obj + 20 at its zeroed bump bytes, so the copy routes through low
  // memory, the walk's immortal guard skips the buffer push, and the block
  // the bump reserved never reaches the exact-class free list — the strand
  // the boundary churn pins hold at zero.
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(slotSize);
  w.byte(OP_I32_MUL);
  w.byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC));
  w.byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_STORE).u32(2).u32(16);
  // bytes = count * slotSize; copy; *(obj + 12) = count
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(slotSize);
  w.byte(OP_I32_MUL);
  w.byte(OP_LOCAL_TEE).u32(4);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_LOAD).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_END);
  return w.bytes;
}

export function emitRhoBytesFromRawBody(): Uint8Array {
  return emitArrayFromRawBody(1, BYTES_TYPE_TAG);
}

export function emitRhoBytesArrayFromRawBody(): Uint8Array {
  return emitArrayFromRawBody(1, ARRAY_BYTE_TYPE_TAG);
}

export function emitRhoWordArrayFromRawBody(): Uint8Array {
  return emitArrayFromRawBody(4, ARRAY_TYPE_TAG);
}

export function emitRhoWideArrayFromRawBody(): Uint8Array {
  return emitArrayFromRawBody(8, ARRAY_WIDE_TYPE_TAG);
}

export function emitRhoF64ArrayFromRawBody(): Uint8Array {
  return emitArrayFromRawBody(8, ARRAY_WIDE_TYPE_TAG);
}
