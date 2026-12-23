// The async completion registry's two fixed helpers: `__rho_async_push`
// (register a delivery closure, answer its ticket) and `__rho_async_take`
// (claim it back when the host resolves). The registry is a growable word
// vector in the scratch window's immortal bump region (the state cells at
// ASYNC_TABLE_BASE/TOP/CAP in ir.ts, beside the alloc-log's block) — the
// same law the drop stack lives by: a bump reservation nothing frees, the
// abandoned front blocks immortal on each doubling (raw allocations are
// invisible to the live-objects counter, so a registry growth is never a
// leak the exit check reports).
//
// The ticket IS the slot index: a resolve names the slot, the take clears it
// (a stale or doubled resolve reads 0 — the empty slot — and the caller
// no-ops), and the delivery closure pointer's ownership moves through the
// word: the push consumed the caller's reference, the take hands it to the
// resolve body, whose dispatch and final release free the closure exactly
// once.

import { ByteWriter, encodeLocals, ValType } from "../encoder.js";
import type { WasmImport } from "./threads.js";
import {
  BLOCK_VOID,
  OP_CALL,
  OP_END,
  OP_I32_CONST,
  OP_I32_EQ,
  OP_I32_EQZ,
  OP_I32_GE_U,
  OP_I32_LOAD,
  OP_I32_SHL,
  OP_I32_STORE,
  OP_IF,
  OP_LOCAL_GET,
  OP_LOCAL_SET,
  OP_LOCAL_TEE,
  OP_PREFIX_0FC,
  OP_RETURN,
  SUB_MEMORY_COPY,
  OP_I32_ADD,
} from "./ops.js";
import { rt } from "./state.js";
import { FN_RHO_RAW_ALLOC } from "./ordinals.js";
import { ASYNC_TABLE_BASE, ASYNC_TABLE_CAP, ASYNC_TABLE_TOP } from "../../ir.js";

const I = ValType.I32;

/**
 * Emit `__rho_async_push(deliv: i32) -> i32`: lazily reserve the registry's
 * first block (16 slots), double it when full (the old block stays where the
 * bump region put it — immortal, uncounted), append the closure pointer,
 * and answer the slot index the resolve will name.
 */
export function emitAsyncPushBody(): Uint8Array {
  const w = new ByteWriter();
  // locals: 1 = base, 2 = top, 3 = cap, 4 = scratch/newBase, 5 = byte size
  w.raw(encodeLocals([I, I, I, I, I]));
  w.byte(OP_I32_CONST).s32(ASYNC_TABLE_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_TEE).u32(1);
  // The init runs on the FIRST use only: the base cell reads 0 before any
  // push reserved a block (and never reads 0 again). Without the eqz the
  // condition inverts — every push re-reserved a fresh block, stranding
  // every ticket written under an earlier base (a single-pending-push
  // program worked by accident: the take ran before the next re-reserve).
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // First use: reserve 16 slots (64 bytes).
  w.byte(OP_I32_CONST).s32(64).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC));
  w.byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_I32_CONST).s32(ASYNC_TABLE_BASE).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(ASYNC_TABLE_CAP).byte(OP_I32_CONST).s32(16).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(ASYNC_TABLE_TOP).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_I32_CONST).s32(ASYNC_TABLE_CAP).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_SET).u32(3);
  // Full: double. The copy moves the live prefix; the old block is abandoned
  // where the bump region put it (the immortal-raw law in the header).
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(1).byte(OP_I32_SHL);
  w.byte(OP_LOCAL_TEE).u32(3);
  w.byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC));
  w.byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00); // memory 0 -> memory 0
  w.byte(OP_I32_CONST).s32(ASYNC_TABLE_BASE).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(ASYNC_TABLE_CAP).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_END);
  // The slot: base + top*4 <- deliv; the ticket is the top index.
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(ASYNC_TABLE_TOP).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_RETURN);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_async_take(ticket: i32) -> i32`: the resolve's claim. Out of
 * range or already-claimed (a stale or doubled resolve — a host bug, never
 * a program shape) answers 0, the caller's no-op; a live slot answers the
 * closure pointer and clears the word, moving the ownership to the caller.
 */
export function emitAsyncTakeBody(): Uint8Array {
  const w = new ByteWriter();
  // locals: 1 = top, 2 = slot address, 3 = the pointer
  w.raw(encodeLocals([I, I, I]));
  w.byte(OP_I32_CONST).s32(ASYNC_TABLE_TOP).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_GE_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_RETURN);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(ASYNC_TABLE_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_TEE).u32(3);
  w.byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_END);
  return w.bytes;
}

/** The asyncExports row's boundary word to its wasm type (a `none` never reaches — the row carries no word). */
const wordValType = (word: string): ValType =>
  word === "i64" ? ValType.I64 : word === "f32" ? ValType.F32 : word === "f64" ? ValType.F64 : ValType.I32;

/**
 * The asyncExports rows' done imports: `rho_async_done$<ordinal>(ordinal,
 * ticket, ok, ...answerWord) -> unit` — the done closure's completion
 * handoff, the host's Promise settle. The word is the answer's boundary
 * word (a unit answer passes none); the scalars stay raw i32s — the
 * boundary never shapes this import, the same law the `$` resolve exports
 * keep on the way out. A module with no exported async fn pushes none and
 * stays byte-identical to a build that knows none.
 */
export function pushAsyncDoneImports(
  imports: WasmImport[],
  funcIndices: Map<string, number>,
  intern: (params: ValType[], results: ValType[]) => number,
  rows: readonly { ordinal: number; word?: string }[],
): void {
  for (const row of rows) {
    const params = [I, I, I, ...(row.word !== undefined ? [wordValType(row.word)] : [])];
    imports.push({ module: "env", name: `rho_async_done$${row.ordinal}`, typeIndex: intern(params, []) });
    funcIndices.set(`rho_async_done$${row.ordinal}`, imports.length - 1);
  }
}
