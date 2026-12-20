// The debug build's shadow-call-stack push body, moved verbatim from wasm/emit.ts.

import { BLOCK_VOID, OP_ELSE, OP_END, OP_I32_ADD, OP_I32_CONST, OP_I32_LOAD, OP_I32_LT_U, OP_I32_SHL, OP_I32_STORE, OP_IF, OP_LOCAL_GET, OP_LOCAL_SET, OP_PREFIX_0FC, OP_RETURN, SUB_MEMORY_COPY } from "./ops.js";
import { ByteWriter, ValType } from "../encoder.js";
import { TRACE_STACK_BASE, TRACE_STACK_CAPACITY, TRACE_STACK_COUNT, TRACE_STACK_INIT_CAP } from "../../ir.js";
import { emitBumpPath } from "./alloc.js";
import { encodeLocals } from "./typetable.js";

/**
 * Emit `__rho_trace_push(namePtr: i32, nameLen: i32, site: i32)`: append one
 * shadow-stack entry — the CALLER function's pool-interned name bytes and
 * the call site's source offset — for the debug build's backtraces. The
 * state cells sit in the reserved runtime region (TRACE_STACK_BASE; see
 * ir.ts); the entries live in a bump-reserved heap region that grows by
 * doubling, the drop-stack's reservation law (a raw advance of the bump
 * pointer — never `rho_alloc`, whose free-list pop could hand a frame's
 * bookkeeping memory to an allocation). On exhaustion the region moves to a
 * fresh bump block twice the size and the live entries are copied; a refused
 * memory grow reports OOM through the imported `rho.oom`, like the
 * allocator's bump path. The region is kept after the entries pop (only the
 * count cell returns to 0 — main's and the exports' reset), so repeated deep
 * call chains reuse the same reservation.
 */
export function emitRhoTracePushBody(): Uint8Array {
  // params: 0 = namePtr, 1 = nameLen, 2 = site
  // locals: 3 = count, 4 = cap, 5 = entryAddr, 6 = newBase, 7 = newEnd, 8 = newBytes
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  w.byte(OP_I32_CONST).s32(TRACE_STACK_COUNT).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_I32_CONST).s32(TRACE_STACK_CAPACITY).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(4);

  // Fast path: count < cap — store the three words at base + count*12 and
  // bump the count. (count*12 = (count << 3) + (count << 2).)
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(TRACE_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(3).byte(OP_I32_SHL);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(4).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(8).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(TRACE_STACK_COUNT);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // Grow: newCap = cap == 0 ? 64 : cap * 2; newBytes = newCap * 12
  // ((cap << 3) + (cap << 2) — the entry stride is 12 bytes).
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_SHL).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(TRACE_STACK_INIT_CAP).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(3).byte(OP_I32_SHL);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(8); // newCap * 12

  // newBase = g_heap_ptr; grow memory as needed; g_heap_ptr = newBase + newBytes.
  emitBumpPath(w, 6, 8, 7);

  // Move the live entries (a first reservation has none).
  w.byte(OP_I32_CONST).s32(TRACE_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(6); // dst = newBase
  w.byte(OP_I32_CONST).s32(TRACE_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0); // src = old base
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(3).byte(OP_I32_SHL); // len = count * 12
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_END);

  w.byte(OP_I32_CONST).s32(TRACE_STACK_BASE).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(TRACE_STACK_CAPACITY).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_STORE).u32(2).u32(0);

  // Store the entry at the new base and bump the count (as in the fast path).
  w.byte(OP_I32_CONST).s32(TRACE_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(3).byte(OP_I32_SHL);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(4).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(8).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(TRACE_STACK_COUNT);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(2).u32(0);

  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_drop_child(ptr: i32)`: dispose one owned reference from inside
 * the disposal walk — the same null/immortal guard and strong-count
 * decrement `rho_drop` performs, but when the count hits 0 the block is
 * pushed onto the walk stack (with its weak-reachability flag) instead of
 * recursing into disposal. Every owned slot of a dying object — array
 * element, hash slot, struct/enum/closure field — drops through this helper,
 * which is what keeps the walk at constant Wasm-call depth: neither this
 * helper nor `__rho_drop_push` ever calls back into `rho_drop`. In a module
 * with drop hooks, the death also writes the pending marker (-1) into the
 * strong count, the same law `rho_drop`'s own death path applies, so a
 * pending block is never retired mid-walk while a hook's allocations run.
 */
