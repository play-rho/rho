// The runtime globals' section payload: g_heap_ptr (mut i32 = heapStart),
// g_live_objects (mut i32 = 0), g_trap_offset (mut i32 = 0, the staged
// source offset a checked access helper's trap path reads), and — with the
// stack-budget check on — g_stack (mut i32 = 0, the byte counter the
// prologues charge and the return paths discharge). A gc build appends
// g_gc_head (the cycle registry's head) and — a collector build — the
// scratch stack's base/top/cap. The dynamic-core shape defines NONE of
// them: the four globals are the core instance's, imported in their fixed
// index order (spec/abi.md chapter 6), so this module's global index space
// is exactly the imports 0..3 and the section is omitted.

import { ByteWriter, ValType } from "../encoder.js";
import { OP_END, OP_I32_CONST } from "./ops.js";

/** Input of `buildGlobalSectionPayload` — the build facts the payload's shape follows. */
export interface GlobalSectionInput {
  /** The dynamic-core shape: the count byte stays unwritten (the section is omitted). */
  dynamicCore: boolean;
  /** The stack-budget check on: g_stack joins the base globals. */
  stackOn: boolean;
  /** The gc globals' count: 0 without a registry, 1 with, 4 with the collector. */
  gcGlobalCount: number;
  /** The bump heap's start (global 0's init). */
  heapStart: number;
}

/** One mutable i32 global with a constant init, appended to `payload`. */
function mutI32(payload: ByteWriter, init: number): void {
  payload.byte(ValType.I32).byte(0x01).byte(OP_I32_CONST).s32(init).byte(OP_END);
}

/**
 * The Global section's payload. The dynamic-core shape writes no count (the
 * caller omits the section); this builder answers the bytes either way.
 */
export function buildGlobalSectionPayload(input: GlobalSectionInput): Uint8Array {
  const payload = new ByteWriter();
  if (!input.dynamicCore) {
    payload.u32((input.stackOn ? 4 : 3) + input.gcGlobalCount);
  }
  // Global 0: g_heap_ptr
  mutI32(payload, input.heapStart);
  // Global 1: g_live_objects
  mutI32(payload, 0);
  // Global 2: g_trap_offset
  mutI32(payload, 0);
  // Global 3: g_stack (stack-budget check on only; see EmitOptions.stackBudget)
  if (input.stackOn) {
    mutI32(payload, 0);
  }
  // The gc globals: g_gc_head (0 = empty registry), then the scratch
  // stack's base (0 = never reserved), top and capacity.
  for (let i = 0; i < input.gcGlobalCount; i++) {
    mutI32(payload, 0);
  }
  return payload.bytes;
}
