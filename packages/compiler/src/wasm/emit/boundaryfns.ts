// The closures-out slice's runtime bodies: the registration table's keep-alive
// and release paths, and the `rho_invoke` dispatch trampoline. The bodies are
// hand-emitted wasm (the fixed runtime's law — the walks cannot see them), so
// the registration table's one-reference-per-crossing law is enforced by the
// pairing the LOWER side performs: every `closureKeepAlive` instruction emits
// exactly one `__rho_closure_register` call (one dup inside the body), and the
// host's `rho_js_release` drops exactly one row. A host that never releases
// leaks its registrations — visible in `__rho_live_objects`, named by the
// boundary security review's finding, and pinned by the boundary tests.

import { ByteWriter, ValType } from "../encoder.js";
import {
  BOUNDARY_REG_CAP,
  BOUNDARY_REG_DATA,
  BOUNDARY_REG_INITIAL,
  BOUNDARY_REG_LEN,
  BOUNDARY_SAVE_DEPTH,
  BOUNDARY_SAVE_SLOTS,
  BOUNDARY_SAVE_STACK,
} from "./layout.js";
/**
 * The helper names the module's export seeding adds when the module carries
 * handle declarations (module.ts reads this list): the drop walk's per-tag
 * branch calls the one release helper, which hands the host table's id back
 * through the module's `rho.js_release` import — the host entry's lifetime
 * mirrors the module-side references exactly.
 */
export const HANDLE_RUNTIME_SEEDS: readonly string[] = ["__rho_handle_drop", "rho_drop"];

import { boundaryRegionEmit } from "./state.js";

const I = ValType.I32;

const OP_BLOCK = 0x02;
const OP_LOOP = 0x03;
const OP_IF = 0x04;
const OP_END = 0x0b;
const OP_BR = 0x0c;
const OP_BR_IF = 0x0d;
const OP_CALL = 0x10;
const OP_CALL_INDIRECT = 0x11;
const OP_LOCAL_GET = 0x20;
const OP_LOCAL_SET = 0x21;
const OP_I32_CONST = 0x41;
const OP_I32_LOAD = 0x28;
const OP_I32_STORE = 0x36;
const OP_I32_EQ = 0x46;
const OP_I32_GE_U = 0x4f;
const OP_I32_ADD = 0x6a;
const OP_I32_SUB = 0x6b;
const OP_I32_SHL = 0x74;
const BLOCK_VOID = 0x40;

/** The boundary region's base plus one inhabitant's offset (read at build time). */
function region(offset: number): number {
  return boundaryRegionEmit + offset;
}

/**
 * The save-stack address of one entry's first word: the pairs layout is
 * entry i's `g_stack` at +516 + 8*i, its saved `TRAP_ENTRY_LIVE` at +4.
 * The funcemitter's prologue and return paths spell the same arithmetic
 * (they cannot import a body helper's writer), so this function is the
 * comment that keeps the two spellings honest.
 */
export function saveSlotAddress(base: number, index: number): number {
  return base + BOUNDARY_SAVE_STACK + index * 8;
}

/** The save depth cell's address for one region base. */
export function saveDepthAddress(base: number): number {
  return base + BOUNDARY_SAVE_DEPTH;
}

/** The save stack's capacity, the re-entrancy bound the entry law traps past. */
export { BOUNDARY_SAVE_SLOTS };

function encodeLocals(localTypes: number[]): Uint8Array {
  const groups: { count: number; type: number }[] = [];
  for (const t of localTypes) {
    const last = groups[groups.length - 1];
    if (last !== undefined && last.type === t) {
      last.count++;
    } else {
      groups.push({ count: 1, type: t });
    }
  }
  const w = new ByteWriter();
  w.u32(groups.length);
  for (const g of groups) {
    w.u32(g.count).byte(g.type);
  }
  return w.bytes;
}

/**
 * Emit `__rho_closure_register(env)`: append one registration of `env` to
 * the module-side table and take one strong reference (`rho_dup`) for it.
 * The table's block grows through `rho_raw_alloc` (bump memory, never
 * freed — registrations are rare and the superseded blocks stay below the
 * heap start, the raw buffers' own law).
 */
export function emitClosureRegisterBody(resolve: (name: string) => number): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([I, I])); // locals 1/2: the growth's newCap and newBlock
  // if REG_DATA == 0: REG_DATA = rho_raw_alloc(INITIAL*4); REG_CAP = INITIAL
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_DATA)).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_BR_IF).u32(0); // already reserved: skip the reservation
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_DATA));
  w.byte(OP_I32_CONST).s32(BOUNDARY_REG_INITIAL * 4);
  w.byte(OP_CALL).u32(resolve("rho_raw_alloc"));
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_CAP)).byte(OP_I32_CONST).s32(BOUNDARY_REG_INITIAL).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_END);
  // if REG_LEN >= REG_CAP: grow to double (fresh block, memory.copy, cap *= 2)
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_LEN)).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_CAP)).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_GE_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_CAP)).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SHL);
  w.byte(OP_LOCAL_SET).u32(1); // local 1 = newCap
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_SHL);
  w.byte(OP_CALL).u32(resolve("rho_raw_alloc"));
  w.byte(OP_LOCAL_SET).u32(2); // local 2 = newBlock
  w.byte(OP_LOCAL_GET).u32(2); // dst
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_DATA)).byte(OP_I32_LOAD).u32(2).u32(0); // src
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_LEN)).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_SHL); // size in bytes
  w.byte(0xfc).u32(0x0a).byte(0x00).byte(0x00); // memory.copy (the two zero bytes are the memory indices)
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_DATA)).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_CAP)).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_END);
  // REG_DATA[REG_LEN] = env; REG_LEN += 1
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_DATA)).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_LEN)).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_LEN));
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_LEN)).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  // the table's own reference: one dup per registration
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_CALL).u32(resolve("rho_dup"));
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_js_release(env) -> i32`: drop ONE registration of `env`
 * (swap-remove; the drop runs the object's ordinary disposal — its
 * captures included) and answer the table's remaining live entries. An
 * `env` with no row — never registered, or already released — answers the
 * count unchanged: the release is idempotent, and the count a test pins
 * moves exactly once per retained crossing.
 */
export function emitJsReleaseBody(resolve: (name: string) => number): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([I])); // local 1 = the scan cursor
  // for i in 0..REG_LEN: if REG_DATA[i] == env { swap-remove; rho_drop(env); break }
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  // i >= REG_LEN -> exit the block
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_LEN)).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_GE_U);
  w.byte(OP_BR_IF).u32(1);
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_DATA)).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // swap-remove: REG_DATA[i] = REG_DATA[REG_LEN-1]; REG_LEN -= 1
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_DATA)).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_DATA)).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_LEN)).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_LEN));
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_LEN)).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  // the registration's reference dies
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_CALL).u32(resolve("rho_drop"));
  w.byte(OP_BR).u32(2); // out of the block: one row per release
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
  // answer the remaining count
  w.byte(OP_I32_CONST).s32(region(BOUNDARY_REG_LEN)).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_invoke(slot, env) -> i32`: the one dispatch every host callable
 * enters — `call_indirect(slot)(env, invokeArea)` under the uniform
 * `(i32, i32) -> i32` signature every boundary thunk carries. The thunk's
 * own answer (its constant 0) is the export's answer, so no shape on the
 * host side ever depends on an fn signature at this door.
 */
export function emitRhoInvokeBody(intern: (params: number[], results: number[]) => number): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  w.byte(OP_LOCAL_GET).u32(1); // env
  w.byte(OP_I32_CONST).s32(region(0)); // the invoke area's base
  w.byte(OP_LOCAL_GET).u32(0); // slot
  w.byte(OP_CALL_INDIRECT).u32(intern([I, I], [I])).byte(0x00); // table 0
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_handle_drop(ptr)`: the drop walk's per-tag branch for one
 * dying handle object — the host table's id crosses back through the
 * module's `rho.js_release` import (one call per module-side reference
 * death; the host decrements the entry and drops its strong reference at
 * zero, answering the table's live entries, which this body ignores).
 */
export function emitHandleDropBody(resolve: (name: string) => number): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  // rho.js_release(load(ptr + 16)) — the id word the host wrote at
  // materialization; the answer is the table's live count, dropped (the
  // helper's own signature answers nothing).
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_LOAD).u32(2).u32(16);
  w.byte(OP_CALL).u32(resolve("rho.js_release"));
  w.byte(0x1a); // drop: the live-count answer is nobody's value
  w.byte(OP_END);
  return w.bytes;
}
