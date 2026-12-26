// The cycle collector's bodies (push, pop, trailer, child, walk, dispose, collect, reset).

import { ALLOC_LOG_BASE, ALLOC_LOG_CAP, ALLOC_LOG_TOMB, ALLOC_LOG_USED, DROP_STACK_BASE, DROP_STACK_CAP, DROP_STACK_TOP, FREE_HEADS, FREE_LIST_CLASSES, GC_COLOR_BLACK, GC_COLOR_GRAY, GC_KIND_ENUM, GC_KIND_PLAIN, GC_REG_BYTES, GC_STATE_DEAD, GC_STATE_UNLINKED, GC_WORK_INIT_CAP, GLOBAL_HEAP_PTR, GLOBAL_LIVE_OBJECTS, HT_CAP, HT_CTRL_LIVE, HT_DATA, HT_SLOT_CTRL, HT_SLOT_KEY, HT_SLOT_SIZE_FIELD, HT_SLOT_VAL, STATS_BASE, STR_CAP, STR_CAP_MASK, STR_DATA } from "./layout.js";
import { TRACE_STACK_BASE, TRACE_STACK_CAPACITY, TRACE_STACK_COUNT, TRAP_ENTRY_LIVE, TRAP_RECORD_ADDR } from "../../ir.js";
import { ARRAY_HEAP_TYPE_TAG, ARRAY_WIDE_TYPE_TAG, MAP_KHEAP_TYPE_TAG, MAP_VHEAP_TYPE_TAG, SET_HEAP_TYPE_TAG, TYPE_TAG_LOW_MASK, TYPE_TAG_OFFSET } from "../../types.js";
import { BLOCK_VOID, OP_BLOCK, OP_BR, OP_BR_IF, OP_CALL, OP_CALL_INDIRECT, OP_DROP, OP_ELSE, OP_END, OP_GLOBAL_GET, OP_GLOBAL_SET, OP_I32_ADD, OP_I32_AND, OP_I32_CONST, OP_I32_EQ, OP_I32_EQZ, OP_I32_GE_S, OP_I32_GE_U, OP_I32_GT_U, OP_I32_LOAD, OP_I32_LT_U, OP_I32_MUL, OP_I32_NE, OP_I32_OR, OP_I32_SHL, OP_I32_SHR_U, OP_I32_STORE, OP_I32_SUB, OP_IF, OP_LOCAL_GET, OP_LOCAL_SET, OP_LOCAL_TEE, OP_LOOP, OP_PREFIX_0FC, OP_RETURN, SUB_MEMORY_COPY, SUB_MEMORY_FILL } from "./ops.js";
import { ByteWriter, ValType } from "../encoder.js";
import { FN_RHO_CLASS_INDEX, FN_RHO_CLASS_SIZE, FN_RHO_GC_CHILD, FN_RHO_GC_DISPOSE_ONE, FN_RHO_GC_POP, FN_RHO_GC_PUSH, FN_RHO_GC_TRAILER, FN_RHO_GC_WALK } from "./ordinals.js";
import { allocLogEmit, gcCollectEmit, gcEmit, gcRawHeads, gcShapesBase, globalGcHead, globalGcWorkBase, globalGcWorkCap, globalGcWorkTop, heapBase, rt, traceEmit } from "./state.js";
import { emitAllocLogRemoveCall, emitBumpPath, emitDropBufferPush, emitFreeListPush, emitStatsFreeCall } from "./alloc.js";
import { encodeLocals } from "./typetable.js";
import { IrModule } from "../../ir.js";

// ---------------------------------------------------------------------------
// The cycle collector's helpers (a `EmitOptions.cycleCollector` build; the
// registry's alloc/link/dead machinery above runs in every gc build). The
// five-pass Bacon–Rajan adaptation lives in `rho_gc_collect`'s body; these
// are its limbs.
// ---------------------------------------------------------------------------

/**
 * Emit `__rho_gc_push(x: i32)`: push one node pointer onto the collector's
 * scratch stack. The cells (base / top / cap) are globals — the collector
 * runs between calls, so nothing else contends for them — and the entries
 * live in a bump-reserved region that grows by doubling, the drop-stack's
 * reservation law (a raw advance of the bump pointer, never `rho_alloc`,
 * whose free-list pop could hand the stack's own memory to an allocation).
 * A refused grow reports OOM like every bump path (the trap record in trap
 * mode, the `rho.oom` import in hook mode). The region is kept across
 * collects; `rho_abi_reset` zeroes the cells so the rewind cannot strand it.
 */
export function emitGcPushBody(): Uint8Array {
  // param: 0 = x; locals: 1 = top, 2 = cap, 3 = newCap, 4 = newBase, 5 = newEnd, 6 = newBytes
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  w.byte(OP_GLOBAL_GET).u32(globalGcWorkTop).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkCap).byte(OP_LOCAL_SET).u32(2);

  // Fast path: top < cap — store at base + top*4, top += 1.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkBase);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_GLOBAL_SET).u32(globalGcWorkTop);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // Grow: newCap = cap == 0 ? 64 : cap * 2; newBytes = newCap * 4.
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(1).byte(OP_I32_SHL).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(GC_WORK_INIT_CAP).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL).byte(OP_LOCAL_SET).u32(6);

  // newBase = g_heap_ptr; grow as needed; g_heap_ptr = newBase + newBytes.
  emitBumpPath(w, 4, 6, 5);

  // Move the live entries (a first reservation has none).
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkBase);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4); // dst = newBase
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkBase); // src = old base
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL); // len = top * 4
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(4).byte(OP_GLOBAL_SET).u32(globalGcWorkBase);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_GLOBAL_SET).u32(globalGcWorkCap);

  // Store the entry at the new base and bump the top.
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkBase);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_GLOBAL_SET).u32(globalGcWorkTop);

  w.byte(OP_END);
  return w.bytes;
}

/** Emit `__rho_gc_pop() -> i32`: pop one node pointer, 0 when the stack is empty. */
export function emitGcPopBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  // top == 0: answer 0. Else top -= 1; answer *(base + top*4).
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkTop);
  w.byte(OP_IF).byte(0x7f); // block type: i32 result
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkTop);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_GLOBAL_SET).u32(globalGcWorkTop);
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkBase);
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkTop);
  w.byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_END);
  w.byte(OP_END); // end function
  return w.bytes;
}

/**
 * Emit `__rho_gc_trailer(x: i32) -> i32`: the address of object `x`'s
 * registry link word. The shape directory reads the record's `sizeAligned`
 * (word 0) as the trailer law's BASE — with the one dynamic law spelled
 * inline: a string records 0 there and the base is align8(20 + masked
 * capacity) — then runs the allocator's class ladder over `base + 8`: the
 * block's capacity is `__rho_class_size(__rho_class_index(base + 8))`, exact
 * (`base + 8`) when the ladder runs out. The link word sits at `x + capacity
 * - 8`, the mark/state word at `x + capacity - 4` — the same two words the
 * allocator's zero range stops short of and every reuse reads back (see the
 * registry section's class-end law). The directory is total over the closed
 * world of a module's tags (see the registry section's table layout).
 */
export function emitGcTrailerBody(): Uint8Array {
  // param: 0 = x; locals: 1 = tag, 2 = rec, 3 = base, 4 = capacity
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(1);
  // rec = gcShapesBase + DIR[tag] — the directory's words are the records'
  // table-relative byte offsets, so the record address adds the table base
  // (local 3 is free until the base lands there, so it holds the offset).
  w.byte(OP_I32_CONST).s32(gcShapesBase);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_I32_CONST).s32(gcShapesBase);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(2);
  // base = *rec; the string's dynamic law: align8(STR_DATA + (cap & MASK)).
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_IF).byte(0x7f); // block type: i32 result
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_CAP_MASK).byte(OP_I32_AND);
  w.byte(OP_I32_CONST).s32(STR_DATA).byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(7).byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(-8).byte(OP_I32_AND);
  w.byte(OP_END);
  w.byte(OP_LOCAL_SET).u32(3);
  // capacity = idx < 32 ? __rho_class_size(__rho_class_index(base + 8))
  //                      : base + 8   (an oversized block carries no slack).
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(GC_REG_BYTES);
  w.byte(OP_I32_ADD);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_INDEX));
  w.byte(OP_LOCAL_TEE).u32(4); // the index doubles as the oversize check's operand
  w.byte(OP_I32_CONST).s32(FREE_LIST_CLASSES);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(0x7f); // block type: i32 result
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_SIZE));
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(GC_REG_BYTES);
  w.byte(OP_I32_ADD);
  w.byte(OP_END);
  w.byte(OP_LOCAL_SET).u32(4);
  // answer x + capacity - 8: the link word's address (state at +4).
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_CONST).s32(-GC_REG_BYTES);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_ADD);
  w.byte(OP_END); // end function
  return w.bytes;
}

export /**
 * Emit `__rho_gc_child(c: i32, mode: i32, color: i32) -> i32`: apply one
 * walk mode to one child pointer (callers pre-guard null and immortals —
 * anything below the heap base is not a counted object and carries no
 * trailer). Returns the number of subgraph edges the mode counted — the
 * flood's answer sum is the circuit rank (only the collect reads it). The
 * modes:
 *   0 subtract — the Bacon–Rajan internal-reference pass: buffered -= 1
 *   1 mark     — root restoration: WHITE children turn `color` and push
 *   2 flood    — the garbage flood with the rank count: `color` carries the
 *                current drain piece's stamp; WHITE children take the stamp
 *                and push, a GRAY child stamped with the SAME piece answers
 *                1 (the edge closes a cycle), a GRAY child of an earlier
 *                piece and BLACK children answer 0 — the sum is the circuit
 *                rank, exact for any drain order (see the collect's pass-4
 *                comment)
 *   3 dispose  — the collect's kill step: a BLACK child's count decays
 *                (its parent's edge was one of its counts and the rooted
 *                owner keeps the object); GRAY children die through the pop
 *                loop's own once-guard and DEAD children have already left
 *                (their first word is a free-list link — writing it would
 *                bend the allocator), so both are skipped untouched
 */
function emitGcChildBody(): Uint8Array {
  // params: 0 = c, 1 = mode, 2 = color; locals: 3 = trailer, 4 = state/low,
  //         5 = the flood's edge answer
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_LOCAL_SET).u32(3);

  // mode 0 (subtract): *(t + 4) -= 4 — buffered -= 1 (the color rides the
  // low two bits, so the count moves in steps of 4). The arm owns mode 0
  // exactly: the other three fall through to their own arms below.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_LOAD).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(-4);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // st = *(t + 4); low = st & 3
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(3).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(4); // low

  // mode 1 (mark): if low == WHITE: state |= color (the low bits are 0, so
  // `or` writes the color); push. The guard owns WHITE exactly — a BLACK or
  // GRAY child is outside the flood and must not re-enter the stack.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_LOAD).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_PUSH));
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // mode 2 (flood + rank): the color argument carries the CURRENT drain
  // piece's stamp (piece id << 2 — bit 2+ of a garbage member's state is
  // free: every root was marked BLACK in pass 3, so what is left WHITE
  // reads buffered zero). WHITE -> take the stamp + push + 0; GRAY with
  // THIS piece's stamp -> 1 (the edge closes a cycle — the rank counts
  // same-piece back edges); GRAY with an earlier piece's stamp -> 0 (the
  // edge crosses pieces: every cross edge runs from a later piece to an
  // earlier one — a later piece's members were white, hence pushed, had an
  // earlier piece reached them — so the cross edge merges two piece-groups
  // and never closes a cycle); BLACK (rooted, outside the garbage) -> 0.
  // The drain's sum is the subgraph's circuit rank, independent of the
  // order the pieces drained in (see the collect's pass-4 comment).
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4); // low
  w.byte(OP_I32_EQZ); // WHITE exactly
  w.byte(OP_IF).byte(BLOCK_VOID);
  // WHITE: take this piece's stamp, push
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_CONST).s32(GC_COLOR_GRAY);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_PUSH));
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_ELSE);
  // GRAY: a back edge of this piece answers 1, an earlier piece's
  // member answers 0; BLACK cannot reach here (low 1 fails the GRAY test)
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_AND);
  w.byte(OP_I32_CONST).s32(GC_COLOR_GRAY);
  w.byte(OP_I32_EQ);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_LOAD).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(-4);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_EQ);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(1).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // mode 3 (dispose, the only mode left): release the child's count ONLY
  // when the child survives the collect (BLACK — rooted outside the island,
  // or flooded live): the dying parent's edge was one of its counts, and
  // the external owners keep it alive with the rest. A GRAY child dies
  // through the pop loop's own once-guard, so its count is irrelevant —
  // and its first word becomes a free-list link at its death. A DEAD child
  // already left: its first word IS a free-list link right now, and the
  // decrement would bend the allocator's list (the repeat law's first
  // break). So the mode writes exactly one word, on BLACK exactly — a GRAY
  // re-push would only queue duplicates (every GRAY list entry is queued
  // before the pop loop runs).
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_CONST).s32(GC_COLOR_BLACK);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit the hash-table slot walk shared by `__rho_gc_walk`'s modes: for every
 * LIVE slot (control >= 2 — empties and tombstones hold nothing), apply the
 * mode to the slot's key and/or value pointer. The slot stride is read off
 * the object (+28), the same law the drop walk's slot loop uses.
 */
export function emitGcHashSlots(
  w: ByteWriter,
  objL: number,
  modeL: number,
  colorL: number,
  edgesL: number,
  dropKey: boolean,
  dropValue: boolean,
  scratch: { i: number; cap: number; data: number; slot: number },
): void {
  w.byte(OP_LOCAL_GET).u32(objL).byte(OP_I32_LOAD).u32(2).u32(HT_CAP).byte(OP_LOCAL_SET).u32(scratch.cap);
  w.byte(OP_LOCAL_GET).u32(objL).byte(OP_I32_LOAD).u32(2).u32(HT_DATA).byte(OP_LOCAL_SET).u32(scratch.data);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(scratch.i);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(scratch.i).byte(OP_LOCAL_GET).u32(scratch.cap).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(scratch.data);
  w.byte(OP_LOCAL_GET).u32(scratch.i);
  w.byte(OP_LOCAL_GET).u32(objL).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_SIZE_FIELD).byte(OP_I32_MUL);
  w.byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(scratch.slot);
  // if *(slot) > 1 (unsigned): live slot
  w.byte(OP_LOCAL_GET).u32(scratch.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_CTRL);
  w.byte(OP_I32_CONST).s32(HT_CTRL_LIVE - 1);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // A child below the heap base (null, or a static immortal — a string
  // literal can sit in a key slot) is not a counted object: the guard runs
  // before the mode call, exactly like the walk's other arms. The load runs
  // twice — the guard consumes the first copy, the call takes the second
  // (slot loads are side-effect-free).
  const slotChildGuard = (slotField: number): void => {
    w.byte(OP_LOCAL_GET).u32(scratch.slot).byte(OP_I32_LOAD).u32(2).u32(slotField);
    w.byte(OP_I32_CONST).s32(heapBase);
    w.byte(OP_I32_GE_U);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(scratch.slot).byte(OP_I32_LOAD).u32(2).u32(slotField);
    w.byte(OP_LOCAL_GET).u32(modeL).byte(OP_LOCAL_GET).u32(colorL);
    w.byte(OP_CALL).u32(rt(FN_RHO_GC_CHILD));
    w.byte(OP_LOCAL_GET).u32(edgesL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(edgesL);
    w.byte(OP_END);
  };
  if (dropKey) slotChildGuard(HT_SLOT_KEY);
  if (dropValue) slotChildGuard(HT_SLOT_VAL);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(scratch.i).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(scratch.i);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
}

/**
 * Emit `__rho_gc_walk(x: i32, mode: i32, color: i32) -> i32`: run one shape
 * walk over object `x`'s strong children in `mode` (see `__rho_gc_child`),
 * answering the edge count. The builtin collection tags walk their dynamic
 * regions inline — Array[heap] elements, and the LIVE slots of hash tables
 * with heap keys and/or values — and mode 3 recycles each raw buffer after
 * its children (the drop walk's own disposal order). Every other tag reads
 * its shape record: kind 0 walks `n` strong-field offsets, kind 1 selects
 * the tag word's high half as the variant and walks that variant's block.
 * Weak slots are not edges (they observe without keeping alive) and never
 * appear in a record's lists.
 */
export function emitGcWalkBody(module: IrModule): Uint8Array {
  // params: 0 = x, 1 = mode, 2 = color
  // locals: 3 = tag, 4 = rec, 5 = i, 6 = len, 7 = data, 8 = slot addr,
  //         9 = child, 10 = variant/kind, 11 = block, 12 = edges
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(12);

  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(3);

  // Array[heap] (2): every element is a strong edge; the element buffer
  // recycles in dispose mode (cap * 4 — heap slots are always words).
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(ARRAY_HEAP_TYPE_TAG);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(6); // len
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(7); // data
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(4).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(9);
  // if child >= heapBase: edges += child(child, mode, color)
  w.byte(OP_LOCAL_GET).u32(9).byte(OP_I32_CONST).s32(heapBase).byte(OP_I32_GE_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(9).byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_CHILD));
  w.byte(OP_LOCAL_GET).u32(12).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(12);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitDropBufferPush(w, 0, 4, 4, 5, 6);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(12);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // Set[heap] (9): every live slot's key. Map[heap K/V] (5/6/7): the tag
  // decides which halves are strong edges.
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(SET_HEAP_TYPE_TAG);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitGcHashSlots(w, 0, 1, 2, 12, true, false, { i: 5, cap: 6, data: 7, slot: 8 });
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitDropBufferPush(w, 0, null, 4, 5, 6);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(12);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(MAP_KHEAP_TYPE_TAG).byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // dropK = tag != MAP_VHEAP (6); dropV = tag != MAP_KHEAP (5)
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(MAP_VHEAP_TYPE_TAG);
  w.byte(OP_I32_NE);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitGcHashSlots(w, 0, 1, 2, 12, true, false, { i: 5, cap: 6, data: 7, slot: 8 });
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(MAP_KHEAP_TYPE_TAG);
  w.byte(OP_I32_NE);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitGcHashSlots(w, 0, 1, 2, 12, false, true, { i: 5, cap: 6, data: 7, slot: 8 });
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitDropBufferPush(w, 0, null, 4, 5, 6);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(12);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // The scalar builtins (0 string, 1 scalar array, 3 bytes, 4 scalar map,
  // 8 scalar set, 10 byte-packed array, 11 half-packed array, 12 wide-slot
  // array) carry no strong children.
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(ARRAY_WIDE_TYPE_TAG + 1); // 13 — tags below it are builtins
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(12);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // Unboxed-struct arrays (the struct-array lever): one branch per minted
  // shape. Every element's heap-field words trace (modes 1/2) or dispose
  // (mode 3, the buffer recycled at the true cap * stride).
  for (const shape of module.unboxedArrays ?? []) {
    w.byte(OP_LOCAL_GET).u32(3);
    w.byte(OP_I32_CONST).s32(shape.tag);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(6); // len
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(7); // data
    w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
    w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
    for (const off of shape.handleElementOffsets) {
      w.byte(OP_LOCAL_GET).u32(7);
      w.byte(OP_LOCAL_GET).u32(5);
      w.byte(OP_I32_CONST).s32(shape.stride);
      w.byte(OP_I32_MUL);
      w.byte(OP_I32_ADD);
      if (off > 0) {
        w.byte(OP_I32_CONST).s32(off);
        w.byte(OP_I32_ADD);
      }
      w.byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(9);
      // if child >= heapBase: edges += child(child, mode, color)
      w.byte(OP_LOCAL_GET).u32(9).byte(OP_I32_CONST).s32(heapBase).byte(OP_I32_GE_U);
      w.byte(OP_IF).byte(BLOCK_VOID);
      w.byte(OP_LOCAL_GET).u32(9).byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(2);
      w.byte(OP_CALL).u32(rt(FN_RHO_GC_CHILD));
      w.byte(OP_LOCAL_GET).u32(12).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(12);
      w.byte(OP_END);
    }
    w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
    w.byte(OP_BR).u32(0);
    w.byte(OP_END).byte(OP_END);
    w.byte(OP_LOCAL_GET).u32(1);
    w.byte(OP_I32_CONST).s32(3);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    emitDropBufferPush(w, 0, shape.stride, 4, 5, 6);
    w.byte(OP_END);
    w.byte(OP_LOCAL_GET).u32(12);
    w.byte(OP_RETURN);
    w.byte(OP_END);
  }

  // A user tag: the shape record drives the walk (rec = base + DIR[tag];
  // local 9 holds the table-relative offset while the base joins it).
  w.byte(OP_I32_CONST).s32(gcShapesBase);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(9);
  w.byte(OP_I32_CONST).s32(gcShapesBase);
  w.byte(OP_LOCAL_GET).u32(9).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(4);

  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_LOAD).u32(2).u32(8); // kind at word 2
  w.byte(OP_I32_CONST).s32(GC_KIND_PLAIN);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // n at word 3; offsets from word 4.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  // off = *(rec + 16 + i*4) — the field's byte offset
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_CONST).s32(16).byte(OP_I32_ADD); // word 4 -> byte 16
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  // child = *(x + off)
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(9);
  w.byte(OP_LOCAL_GET).u32(9).byte(OP_I32_CONST).s32(heapBase).byte(OP_I32_GE_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(9).byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_CHILD));
  w.byte(OP_LOCAL_GET).u32(12).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(12);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(12);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // Kind 1 (enum): variant = the tag word's high half; the record's variant
  // table points at each variant's [n, offsets...] block.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_LOAD).u32(2).u32(8);
  w.byte(OP_I32_CONST).s32(GC_KIND_ENUM);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(6); // v
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_I32_CONST).s32(16).byte(OP_I32_SHR_U).byte(OP_LOCAL_SET).u32(10); // variant
  // variant < v (a runtime value is type-correct; defensively skip else)
  w.byte(OP_LOCAL_GET).u32(10).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // blockOff = *(rec + 16 + variant*4); block = rec + blockOff*4
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_CONST).s32(16).byte(OP_I32_ADD); // word 4 -> byte 16
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0); // word offset of the variant block
  w.byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(11);
  w.byte(OP_LOCAL_GET).u32(11).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(6); // n
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  // off = *(block + 4 + i*4); child = *(x + off)
  w.byte(OP_LOCAL_GET).u32(11);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_CONST).s32(4).byte(OP_I32_ADD); // word 1 -> byte 4
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(9);
  w.byte(OP_LOCAL_GET).u32(9).byte(OP_I32_CONST).s32(heapBase).byte(OP_I32_GE_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(9).byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_CHILD));
  w.byte(OP_LOCAL_GET).u32(12).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(12);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(12);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // Kind 2 (builtin) and any other record: no strong children from the
  // record — the builtins walked above.
  w.byte(OP_LOCAL_GET).u32(12);
  w.byte(OP_END);
  return w.bytes;
}

export /**
 * Emit `__rho_gc_dispose_one(x: i32)`: kill one gray object exactly once.
 * The Drop hook does NOT run here — the collect's pass 5a ran every gray
 * member's hook before anything was freed (a hook reads live fields, and a
 * hook that reads an island-internal field must not land on a block its
 * collect already recycled); disposal is hook-free so it allocates nothing
 * mid-walk. The dispose mode walks the children (rooted children's counts
 * decay; DEAD children — freed earlier in this same loop — are skipped),
 * then the block's registry entry goes DEAD (still linked — the next
 * collect's pass one unlinks it and marks it UNLINKED), the block recycles
 * at its exact class size (`(trailer - x) + 8` — the trailer helper's
 * class-end law), the live counter drops, and an alloc-log build
 * tombstones the leak-report entry. Builtin tags take their size from the
 * same record the trailer reads.
 */
function emitGcDisposeOneBody(): Uint8Array {
  // param: 0 = x; locals: 1 = trailer (then the push size), 5/6 = the
  //         free-list push's scratch (class index, head address)
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  // t = trailer(x)
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_LOCAL_SET).u32(1);

  // children: dispose mode (the walk answers an edge count; dispose discards)
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_WALK));
  w.byte(OP_DROP);

  // *(t + 4) = DEAD — the registry entry goes stale (lazily unlinked).
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(GC_STATE_DEAD);
  w.byte(OP_I32_STORE).u32(2).u32(4);

  // recycle: push size = (t - x) + 8, the grown request.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(GC_REG_BYTES);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(1); // size in local 1 (the trailer address is spent)
  emitFreeListPush(w, 0, 1, 5, 6);

  // g_live_objects -= 1
  w.byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_GLOBAL_SET).u32(GLOBAL_LIVE_OBJECTS);

  // The statistics: the collector's disposal is a recycle like any other
  // (the stated push size rides local 1 — the class end, always nonzero).
  emitStatsFreeCall(w, 1);

  // alloc-log: the entry goes with the block (a build with the log on)
  emitAllocLogRemoveCall(w, 0);

  w.byte(OP_END);
  return w.bytes;
}

export /**
 * Emit `rho_gc_collect() -> i32`: Bacon–Rajan trial deletion over the whole
 * registry. Five passes over the linked list (each step reads its next
 * pointer through the shape trailer):
 *
 *  1. Unlink + snapshot: stale (DEAD) entries leave the list (their state
 *     word goes UNLINKED, so a later free-list reuse of the block links
 *     fresh — the registry section's reuse law); every live entry's state
 *     becomes `(strong_rc << 2) | WHITE` — the buffered count the trial
 *     deletion works on.
 *  2. Subtract internal references: every strong edge from a registered
 *     object decrements its target's buffered count. For RC the internal
 *     count IS the strong count, so what remains is the EXTERNAL reference
 *     count — the algorithm's rootness, computed per object.
 *  3. Root restoration: everything externally referenced marks BLACK and
 *     floods BLACK through its strong children — the live set.
 *  4. Garbage flood + rank: each remaining WHITE entry starts one drain
 *     under a fresh piece stamp (the piece id shifted into the state's free
 *     bits — a garbage member's buffered count is zero, every root having
 *     been marked BLACK in pass 3), the flood carries the stamp, and the
 *     walk's mode-2 answers sum the piece's back edges — an edge to a
 *     member already stamped with the SAME piece. Back edges are the
 *     circuit rank, exact for any drain order (the proof rides the pass-4
 *     comment in the body): a cycle always drains whole inside the piece of
 *     its earliest-listed member, tree pieces that drain beside it
 *     contribute no back edges, and every cross-piece edge merges two
 *     piece-groups without closing one. The freed answer is the sum — the
 *     number of independent cycles (a plain mutual pair is one, a ring one,
 *     a cycle holding a tree still one, two rings joined by a path two).
 *     Zombies (weak-retained, DEAD since their strong death) are not in the
 *     list.
 *  5. Disposal, in two phases so a Drop hook never lands on a freed field.
 *     5a runs every GRAY member's `impl Drop` hook straight off the registry
 *     walk — nothing is freed yet, so a hook reading an island-internal
 *     field retains and releases a live header (and a hook may allocate:
 *     its blocks are born LIVE and sit the pass out). 5b then queues the
 *     gray set and kills each once — color-guarded against the duplicates
 *     the walk itself queues — through the hook-free `__rho_gc_dispose_one`
 *     (the child walk's dispose mode skips DEAD children, so blocks freed
 *     earlier in the loop are never written).
 *
 * Returns the cycle count. Deterministic for a deterministic program: the
 * registry order is a deterministic function of the run's allocation and
 * reuse history (a resumed block sits where it first linked — see the
 * registry section's reuse law), and the rank the floods sum is exact for
 * any order the list gave the drains.
 * Full-heap and O(live + dead-since-last-collect) (plus the edge walks) —
 * idle-time work between calls, never mid-call.
 */
function emitGcCollectBody(hookType: () => number): Uint8Array {
  // locals: 0.. = freed, prev, prevT, cur, t, st, nxt, piece, rank, y
  const L_FREED = 0;
  const L_PREV = 1;
  const L_PREVT = 2;
  const L_CUR = 3;
  const L_T = 4;
  const L_ST = 5;
  const L_NXT = 6;
  const L_PIECE = 7;
  const L_EDGES = 8; // the rank accumulator (the flood's back-edge sum)
  const L_Y = 9;
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L_FREED);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L_PREV);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L_PREVT);

  // -- Pass 1: unlink DEAD entries, snapshot buffered counts.
  w.byte(OP_GLOBAL_GET).u32(globalGcHead).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_LOCAL_SET).u32(L_T);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_LOCAL_SET).u32(L_ST);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(L_NXT);
  w.byte(OP_LOCAL_GET).u32(L_ST);
  w.byte(OP_I32_CONST).s32(GC_STATE_DEAD);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // unlink: prev == 0 -> g_gc_head = next; else *prevT = next. The state
  // word goes UNLINKED so a later free-list reuse of the block links fresh
  // instead of resuming a dead entry (the reuse law).
  w.byte(OP_LOCAL_GET).u32(L_T);
  w.byte(OP_I32_CONST).s32(GC_STATE_UNLINKED);
  w.byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(L_PREV);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_PREVT);
  w.byte(OP_LOCAL_GET).u32(L_NXT);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(L_NXT).byte(OP_GLOBAL_SET).u32(globalGcHead);
  w.byte(OP_END);
  w.byte(OP_ELSE);
  // state = strong_rc << 2 (WHITE bits are 0)
  w.byte(OP_LOCAL_GET).u32(L_T);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_LOCAL_SET).u32(L_PREV);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_LOCAL_SET).u32(L_PREVT);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L_NXT).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);

  // -- Pass 2: subtract internal references.
  w.byte(OP_GLOBAL_GET).u32(globalGcHead).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L_CUR);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_WALK));
  w.byte(OP_DROP); // the walk's edge count is meaningless in subtract mode
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);

  // -- Pass 3: root restoration. Roots: buffered > 0 (state >= 4).
  w.byte(OP_GLOBAL_GET).u32(globalGcHead).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_LOCAL_SET).u32(L_T);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_LOCAL_SET).u32(L_ST);
  w.byte(OP_LOCAL_GET).u32(L_ST);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_I32_GE_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_T);
  w.byte(OP_LOCAL_GET).u32(L_ST);
  w.byte(OP_I32_CONST).s32(GC_COLOR_BLACK);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(L_CUR);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_PUSH));
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  // drain: flood BLACK through the rooted set
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_POP)).byte(OP_LOCAL_SET).u32(L_Y);
  w.byte(OP_LOCAL_GET).u32(L_Y).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L_Y);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_CONST).s32(GC_COLOR_BLACK);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_WALK));
  w.byte(OP_DROP); // mark mode answers no edges
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);

  // -- Pass 4: garbage flood + rank. Each WHITE head starts one drain: the
  // head takes a fresh piece stamp (the piece id << 2 — a garbage member's
  // state bits 2+ are free, every root having been marked BLACK in pass 3)
  // and the flood carries the stamp to every member it reaches, summing the
  // walk's mode-2 answers. A mode-2 answer of 1 is a BACK edge — an edge
  // whose target was already gray WITHIN THIS PIECE — and the back edges
  // are exactly the circuit rank: gray-target edges = edges − nodes + pieces
  // (one per member beyond the piece heads), each edge to an EARLIER piece
  // is a cross edge, every cross edge runs from a later piece to an earlier
  // one (a later piece's members were white, hence pushed, had the earlier
  // piece's flood reached them) and merges two piece-groups into one, so
  // same-piece gray edges = (edges − nodes + pieces) − (pieces − components)
  // = edges − nodes + components — the cyclomatic number, exact for ANY
  // order the list gave the drains: a cycle always drains whole inside the
  // piece of its earliest-listed member, and the tree pieces that may drain
  // beside it contribute no back edges. The freed answer IS the sum — no
  // component flood, no edges/nodes bookkeeping.
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L_PIECE);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L_EDGES);
  w.byte(OP_GLOBAL_GET).u32(globalGcHead).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_LOCAL_SET).u32(L_T);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_LOCAL_SET).u32(L_ST);
  w.byte(OP_LOCAL_GET).u32(L_ST);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_AND);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID); // WHITE
  // piece id increments per drain; its stamp rides the color argument below
  w.byte(OP_LOCAL_GET).u32(L_PIECE).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L_PIECE);
  w.byte(OP_LOCAL_GET).u32(L_T);
  w.byte(OP_LOCAL_GET).u32(L_PIECE).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_CONST).s32(GC_COLOR_GRAY);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(L_CUR);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_PUSH));
  // drain the piece: sum the flood's back edges (the rank)
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_POP)).byte(OP_LOCAL_SET).u32(L_Y);
  w.byte(OP_LOCAL_GET).u32(L_Y).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L_EDGES);
  w.byte(OP_LOCAL_GET).u32(L_Y);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_LOCAL_GET).u32(L_PIECE).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_WALK));
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(L_EDGES);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);

  // freed = the rank the floods summed — one per independent cycle (a
  // mutual pair one, a ring one, a cycle holding a tree still one, two
  // rings joined by a path two).
  w.byte(OP_LOCAL_GET).u32(L_EDGES);
  w.byte(OP_LOCAL_SET).u32(L_FREED);

  // -- Pass 5a: the hooks. Every gray island member's Drop hook runs NOW,
  // before pass 5b frees the first block — a hook that reads an
  // island-internal field (the string a `print(self.name)` hook prints)
  // then retains and releases a block whose disposal has not even started,
  // so the read's count round trip lands on a real header and can never
  // re-kill a freed block (the audit's over-dispose: a hook running after
  // its field's disposal read a header that was already a free-list link —
  // with link 0 the release read it as a fresh death and pushed the block
  // a second time). Nothing is freed during the walk, so a hook may also
  // allocate freely: its blocks are born LIVE (BLACK color bits) and sit
  // the pass out. A hook that drops one of the island's own members (the
  // finalizer law forbids resurrecting, dropping is allowed) runs RC's own
  // death path, which marks the member DEAD — pass 5b's once-guard then
  // skips it, so the member still dies exactly once. The walk reads each
  // entry's hook straight off the shape record and steps through the list
  // with the link fetched BEFORE the call: a hook's own allocation can pop
  // a stale block and link it fresh at the head, but never rewrites the
  // link of a registered block, so the saved next step stays valid.
  w.byte(OP_GLOBAL_GET).u32(globalGcHead).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_LOCAL_SET).u32(L_T);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_LOCAL_SET).u32(L_ST);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(L_NXT);
  w.byte(OP_LOCAL_GET).u32(L_ST);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_AND);
  w.byte(OP_I32_CONST).s32(GC_COLOR_GRAY);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // rec = gcShapesBase + DIR[cur.tag & 0xffff]; hook = rec[1]. The record's
  // offset rides L_PREVT (spent since pass 3) while the base joins it, and
  // the hook word lands in L_Y (the pop loop below re-fills it).
  w.byte(OP_I32_CONST).s32(gcShapesBase);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK).byte(OP_I32_AND);
  w.byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(L_PREVT);
  w.byte(OP_I32_CONST).s32(gcShapesBase);
  w.byte(OP_LOCAL_GET).u32(L_PREVT).byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_LOCAL_SET).u32(L_Y);
  w.byte(OP_LOCAL_GET).u32(L_Y);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR);
  w.byte(OP_LOCAL_GET).u32(L_Y);
  w.byte(OP_CALL_INDIRECT).u32(hookType()).byte(0x00); // table 0
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L_NXT).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);

  // -- Pass 5b: disposal. Queue the gray set, then kill once each. The
  // hooks ran in pass 5a (nothing was freed then), so disposal itself
  // allocates nothing and the pop loop frees while later islands' fields
  // may still point at freed blocks — reads of those stale words go
  // through the child walk, whose dispose mode skips DEAD children.
  w.byte(OP_GLOBAL_GET).u32(globalGcHead).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_LOCAL_SET).u32(L_T);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_I32_LOAD).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_AND);
  w.byte(OP_I32_CONST).s32(GC_COLOR_GRAY);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_PUSH));
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);

  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_POP)).byte(OP_LOCAL_SET).u32(L_Y);
  w.byte(OP_LOCAL_GET).u32(L_Y).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  // once-guard: still GRAY (dispose_one flips it to DEAD)
  w.byte(OP_LOCAL_GET).u32(L_Y).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_I32_LOAD).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_AND);
  w.byte(OP_I32_CONST).s32(GC_COLOR_GRAY);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_Y);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_DISPOSE_ONE));
  w.byte(OP_END);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(L_FREED);
  w.byte(OP_END);
  return w.bytes;
}

export /**
 * Emit `rho_abi_reset() -> i32`: the whole-heap reset. One registry walk —
 * every non-DEAD entry runs its shape record's Drop hook exactly once
 * (registry order, a deterministic function of the run's allocation and
 * reuse history), and EVERY walked entry's state word goes UNLINKED: the
 * head zeroes below, so a post-reset reuse of any block must link fresh —
 * never resume a dead entry. Then the allocator resets
 * wholesale: the live counter and the registry head zero, the bump pointer
 * back to `heapStart`, both free-list head tables emptied (the reserved
 * object table, and the gc build's static raw table), and (when the build
 * carries them) the collector's scratch-stack cells and the alloc-log table
 * cells zeroed so the next use re-reserves — and the disposal walk's stack
 * cells too (the debug build's shadow-stack cells with them), because their
 * region sits in the heap the rewind hands back out: a stale base with a
 * stale capacity sends the push's fast path (`top < cap`) writing entries
 * straight into whatever the fresh bump allocates there — round two's own
 * blocks — corrupting their headers, counts and trailers while block writes
 * shred the entries themselves (the repeat-after-reset law's leak: two of
 * thirty-two objects survived the next collect). And the rewound heap span
 * itself zeroed, because every lazily-initialized bump region reads the
 * bump law's zero-above-the-pointer on its next reservation and a rewind
 * that left the previous round's words in place would hang the first
 * structure whose probe waits for a virgin slot. Returns the number of
 * objects dropped.
 *
 * THE VIEW LAW: a reset drops every object, including one a host holds a
 * view over — legal only while the host holds no view and no unreleased
 * result (the generated glue refuses by name; a raw host upholds the law
 * itself). A Drop hook that allocates during the walk sees its object go
 * with the wholesale reset; hooks must not resurrect, the finalizer law.
 *
 * THE OUTSTANDING-COUNT LAW: a pending trap's surviving objects stay
 * counted and addressable until the host has read the leak, so a reset
 * entered while the trap record is pending AND the outstanding count
 * (`g_live_objects - TRAP_ENTRY_LIVE`, the difference `__rho_trap_leaked()`
 * answers) is nonzero refuses: it answers 0, drops nothing, and leaves the
 * record and the survivors exactly as the trap left them. The record half
 * of the guard is what keeps the law honest — a clean call's net
 * allocation (a raw host still holding a constructed object) leaves the
 * record clear and resets freely, and the way out of a refused reset is
 * the one the generated glue spells: read trapState() first, then make a
 * clean export call (every export entry's prologue clears the record), and
 * the reset goes through, dropping the survivors with the rest. The
 * generated glue runs the same two-word check before the call and refuses
 * by name; this module-side answer is the raw host's.
 */
function emitGcResetBody(hookType: () => number): Uint8Array {
  // locals: 0 = dropped, 1 = cur, 2 = t, 3 = st, 4 = nxt, 5 = rec,
  //         6 = hook (then the free-list head sweep's loop index),
  //         7 = the trap record's kind word (the outstanding-count law's read)
  const L_DROPPED = 0;
  const L_CUR = 1;
  const L_T = 2;
  const L_ST = 3;
  const L_NXT = 4;
  const L_REC = 5;
  const L_HOOK = 6;
  const L_KIND = 7;
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  // The outstanding-count law's guard, ahead of everything: kind == 0 (the
  // every-call path) falls straight through; a pending kind reads the
  // outstanding count and a nonzero count answers 0 without touching the
  // heap. Two loads on the fast path — the record word and nothing else.
  w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(L_KIND);
  w.byte(OP_LOCAL_GET).u32(L_KIND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS);
  w.byte(OP_I32_CONST).s32(TRAP_ENTRY_LIVE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_SUB);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_RETURN);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L_DROPPED);

  // The walk: hook each live entry once, count; EVERY walked entry goes
  // UNLINKED — the head zeroes below, so a post-reset reuse must link fresh,
  // and a dead-but-still-linked entry (stale since its strong death) must
  // not read as a resume candidate. A DEAD entry's Drop hook already ran at
  // its death; it is neither hooked nor counted here.
  w.byte(OP_GLOBAL_GET).u32(globalGcHead).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_LOCAL_SET).u32(L_T);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_LOCAL_SET).u32(L_ST);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(L_NXT);
  w.byte(OP_LOCAL_GET).u32(L_ST);
  w.byte(OP_I32_CONST).s32(GC_STATE_DEAD);
  w.byte(OP_I32_NE);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // rec = gcShapesBase + DIR[cur.tag & 0xffff]; hook = rec[1]. The record's
  // table-relative offset rides the spent st local while the base joins it
  // (nxt — the walk's next step — must survive the arm).
  w.byte(OP_I32_CONST).s32(gcShapesBase);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK).byte(OP_I32_AND);
  w.byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(L_ST);
  w.byte(OP_I32_CONST).s32(gcShapesBase);
  w.byte(OP_LOCAL_GET).u32(L_ST).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L_REC);
  w.byte(OP_LOCAL_GET).u32(L_REC).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_LOCAL_SET).u32(L_HOOK);
  w.byte(OP_LOCAL_GET).u32(L_HOOK);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR);
  w.byte(OP_LOCAL_GET).u32(L_HOOK);
  w.byte(OP_CALL_INDIRECT).u32(hookType()).byte(0x00); // table 0
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L_DROPPED).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L_DROPPED);
  w.byte(OP_END);
  // *(t + 4) = UNLINKED — every entry, live or stale (see the walk comment).
  w.byte(OP_LOCAL_GET).u32(L_T);
  w.byte(OP_I32_CONST).s32(GC_STATE_UNLINKED);
  w.byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(L_NXT).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);

  // The wholesale reset. `heapBase` is the effective heap start (emitWasm
  // assigns it before any body generates). The rewind ZEROES the span it
  // gives back: every lazily-initialized bump region (the drop stack, the
  // collector's scratch stack, the alloc-log table, the trace stack) reads
  // the bump law's "zero above the pointer" when it re-reserves, and a
  // rewind that left the old round's words in place would hang the first
  // structure whose probe waits for a virgin slot (the alloc-log put's
  // empty-or-tombstone scan spun forever on the previous round's entries).
  // The old pointer rides the hook local (its loop work is done).
  w.byte(OP_GLOBAL_GET).u32(GLOBAL_HEAP_PTR).byte(OP_LOCAL_SET).u32(L_HOOK);
  w.byte(OP_I32_CONST).s32(heapBase).byte(OP_GLOBAL_SET).u32(GLOBAL_HEAP_PTR);
  w.byte(OP_I32_CONST).s32(heapBase);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_LOCAL_GET).u32(L_HOOK).byte(OP_I32_CONST).s32(heapBase).byte(OP_I32_SUB);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_FILL).byte(0x00);
  w.byte(OP_I32_CONST).s32(0).byte(OP_GLOBAL_SET).u32(globalGcHead);
  w.byte(OP_I32_CONST).s32(0).byte(OP_GLOBAL_SET).u32(GLOBAL_LIVE_OBJECTS);
  // The statistics region rode the heap the rewind just gave back — clear
  // the base cell, so the next allocation reserves it fresh and the
  // counters restart with the round (the zero fill above already wiped the
  // region's own words).
  w.byte(OP_I32_CONST).s32(STATS_BASE).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  // 32 object free-list heads: *(FREE_HEADS + i*4) = 0
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L_HOOK); // loop scratch
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_HOOK).byte(OP_I32_CONST).s32(FREE_LIST_CLASSES).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_I32_CONST).s32(FREE_HEADS);
  w.byte(OP_LOCAL_GET).u32(L_HOOK).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(L_HOOK).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L_HOOK);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  if (gcEmit) {
    // 32 raw free-list heads (the gc build's static second table): zeroed
    // the same way, so both teams start the fresh module state empty.
    w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L_HOOK);
    w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(L_HOOK).byte(OP_I32_CONST).s32(FREE_LIST_CLASSES).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
    w.byte(OP_I32_CONST).s32(gcRawHeads);
    w.byte(OP_LOCAL_GET).u32(L_HOOK).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_I32_STORE).u32(2).u32(0);
    w.byte(OP_LOCAL_GET).u32(L_HOOK).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L_HOOK);
    w.byte(OP_BR).u32(0);
    w.byte(OP_END).byte(OP_END);
  }
  // The disposal walk's stack: its cells sit in the low-memory runtime
  // region, OUTSIDE the zeroed span, and its entries live in the heap the
  // rewind hands back out — a stale base with a stale capacity kept the
  // push's fast path (`top < cap`) writing entries straight into whatever
  // the fresh bump allocated over the old region (the repeat-after-reset
  // law's leak). Zeroing all three sends the next push down the
  // reservation branch: the region re-reserves above the then-current
  // bump, exactly like the first round's.
  w.byte(OP_I32_CONST).s32(DROP_STACK_BASE).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(DROP_STACK_TOP).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(DROP_STACK_CAP).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  if (traceEmit) {
    // The debug shadow stack: the same law (entries in the heap, cells in
    // the runtime region — a stale base poisons both the backtraces and
    // the blocks the fresh bump hands out over them).
    w.byte(OP_I32_CONST).s32(TRACE_STACK_BASE).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
    w.byte(OP_I32_CONST).s32(TRACE_STACK_COUNT).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
    w.byte(OP_I32_CONST).s32(TRACE_STACK_CAPACITY).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  }
  if (gcCollectEmit) {
    // the collector's scratch stack cells: the rewind strands the region,
    // so the next collect re-reserves.
    w.byte(OP_I32_CONST).s32(0).byte(OP_GLOBAL_SET).u32(globalGcWorkBase);
    w.byte(OP_I32_CONST).s32(0).byte(OP_GLOBAL_SET).u32(globalGcWorkTop);
    w.byte(OP_I32_CONST).s32(0).byte(OP_GLOBAL_SET).u32(globalGcWorkCap);
  }
  if (allocLogEmit) {
    // the leak-report table lived in the heap: its cells go with the rewind.
    w.byte(OP_I32_CONST).s32(ALLOC_LOG_BASE).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
    w.byte(OP_I32_CONST).s32(ALLOC_LOG_CAP).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
    w.byte(OP_I32_CONST).s32(ALLOC_LOG_USED).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
    w.byte(OP_I32_CONST).s32(ALLOC_LOG_TOMB).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  }

  w.byte(OP_LOCAL_GET).u32(L_DROPPED);
  w.byte(OP_END);
  return w.bytes;
}
