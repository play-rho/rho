// The trap record writer and the checked-operation emitters (bounds, division, overflow).

import { BLOCK_VOID, CATCH_CATCH, CATCH_CATCH_ALL_REF, OP_BLOCK, OP_BR, OP_BR_IF, OP_CALL, OP_CALL_INDIRECT, OP_DROP, OP_ELSE, OP_END, OP_GLOBAL_GET, OP_GLOBAL_SET, OP_I32_ADD, OP_I32_AND, OP_I32_CONST, OP_I32_EQ, OP_I32_EQZ, OP_I32_GE_U, OP_I32_LOAD, OP_I32_LT_S, OP_I32_LT_U, OP_I32_OR, OP_I32_STORE, OP_I32_SUB, OP_I32_WRAP_I64, OP_I32_XOR, OP_I64_ADD, OP_I64_AND, OP_I64_CONST, OP_I64_DIV_S, OP_I64_EQ, OP_I64_EQZ, OP_I64_EXTEND_I32_S, OP_I64_GT_U, OP_I64_LT_S, OP_I64_MUL, OP_I64_NE, OP_I64_SHR_S, OP_I64_XOR, OP_IF, OP_LOCAL_GET, OP_LOCAL_SET, OP_THROW, OP_TRY_TABLE, OP_UNREACHABLE, REFTYPE_EXNREF } from "./ops.js";
import { ByteWriter, ValType } from "../encoder.js";
import { FN_RHO_TRAP } from "./ordinals.js";
import { BOUNDARY_SAVE_DEPTH, GLOBAL_LIVE_OBJECTS, GLOBAL_STACK_BYTES, GLOBAL_TRAP_OFFSET } from "./layout.js";
import { IrInstr, PANIC_HOOK_FN, PANIC_HOOK_IN, TRAP_ENTRY_LIVE, TRAP_KIND_ASSERT, TRAP_KIND_DIV_FAULT, TRAP_KIND_INDEX_OOB, TRAP_KIND_INT_OVERFLOW, TRAP_RECORD_ADDR } from "../../ir.js";
import { encodeLocals } from "./typetable.js";
import { boundaryRegionEmit, rt, smSiteMark, stackEmit } from "./state.js";

/**
 * Emit `__rho_trap(kind: i32, index: i32, length: i32, offset: i32, msgPtr:
 * i32, msgLen: i32)`: fill the fixed trap record (ir.ts) with the failing
 * operation's operands, source position and — for the assertion kinds — the
 * message's pool address and byte length, then trap. The kind word goes last,
 * so a host that reads kind != 0 after the trap sees a complete record. One
 * writer serves every trap kind — out-of-bounds, OOM, division fault, depth
 * overflow and failed assertion all report through this same helper.
 *
 * `resolve` names the panic hook's fire function (`panicHookFire`, the core
 * route's rho source). A module whose reachable code registered a hook
 * emits the variant: after the record, and only when the hook slot is
 * populated and no re-entry is in flight, it sets the re-entry flag, calls
 * the fire function with the record's words (the index word doubles as the
 * Err payload string — a wasm i32 is a wasm i32), clears the flag and then
 * traps. The fire function builds the `TrapInfo` the hook reads and
 * dispatches it. A trap INSIDE the fire re-enters this body with the flag
 * still set, skips the fire and traps at once — a hook failure ends the
 * run, it never recurses — and the export entries' prologues clear the flag
 * beside the kind word, so a host that continues the instance re-arms the
 * hook on its next entry. A module without a registration emits today's
 * body, byte for byte.
 */
export function emitRhoTrapBody(resolve: (name: string) => number, fireName: string, unwindTagIndex?: number): Uint8Array {
  // The unwind build's whole body: `throw` the trap tag — the
  // six record words are the tag's parameters, pushed in order so the
  // boundary's typed catch receives them in the record's own order. The
  // record is written ONCE, at the boundary's landing (the only place the
  // unwinding terminates), so the hook's fire moves there too and this
  // body stays three bytes per trap site.
  if (unwindTagIndex !== undefined) {
    const w = new ByteWriter();
    w.raw(encodeLocals([]));
    for (let i = 0; i < 6; i++) w.byte(OP_LOCAL_GET).u32(i);
    w.byte(OP_THROW).u32(unwindTagIndex);
    w.byte(OP_END); // every body ends with `end` — reachable only past the throw
    return w.bytes;
  }
  // The hook variant only exists where a registration was reachable
  // (`fireName` names the rooted fire function; empty means no registration,
  // and the body is the record-then-trap shape, byte for byte).
  const hook = fireName !== "";
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  if (stackEmit.on) {
    // The trap path's budget reset (the nested-entry law's third leg): the
    // trap unwinds the whole wasm stack — no return path will ever
    // discharge the charged frames or restore the save stack — so the
    // helper zeroes both before the engine unwinds, and the next entry
    // finds exactly the clean state the pre-slice law's reset assumed. The
    // trap-entry-live word is deliberately NOT touched: it holds the
    // trapped call's own baseline, which `__rho_trap_leaked` reads after
    // the trap.
    w.byte(OP_I32_CONST).s32(0).byte(OP_GLOBAL_SET).u32(GLOBAL_STACK_BYTES);
    if (boundaryRegionEmit >= 0) {
      w.byte(OP_I32_CONST).s32(boundaryRegionEmit + BOUNDARY_SAVE_DEPTH).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
    }
  }
  w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR + 4).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR + 8).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR + 12).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR + 16).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR + 20).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_STORE).u32(2).u32(0);
  if (hook) {
    // The hook variant: an empty hook slot or a re-entry in flight falls
    // through the block to the `unreachable`; the populated, disarmed path
    // fires and re-arms.
    w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(PANIC_HOOK_FN).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_EQZ);
  w.byte(OP_BR_IF).u32(0);
  w.byte(OP_I32_CONST).s32(PANIC_HOOK_IN).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_BR_IF).u32(0);
  w.byte(OP_I32_CONST).s32(PANIC_HOOK_IN).byte(OP_I32_CONST).s32(1).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(0); // kind
  w.byte(OP_LOCAL_GET).u32(1); // index
  w.byte(OP_LOCAL_GET).u32(3); // offset
  w.byte(OP_LOCAL_GET).u32(4); // msgPtr
  w.byte(OP_LOCAL_GET).u32(5); // msgLen
    w.byte(OP_LOCAL_GET).u32(1); // errPayload: the index word as the string it is on the Err kind
    w.byte(OP_CALL).u32(resolve(fireName));
    w.byte(OP_I32_CONST).s32(PANIC_HOOK_IN).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
    w.byte(OP_END);
  }
  w.byte(OP_UNREACHABLE);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_panic_hook_set(ptr: i32)`: the registration store. The call
 * transferred the closure object to this helper (the ordinary argument
 * law), so the slot's write takes that ownership over — one store, no
 * retain — and the PREVIOUS registration releases through the disposal walk
 * (its captures included) before it is overwritten. A null pointer stores
 * fine (disarming is a `setPanicHook(fn(t: TrapInfo) {})`-shaped no-op away,
 * and the fire path never dereferences an empty slot); the released hook is
 * whatever the last registration put there, most commonly nothing.
 */
export function emitRhoPanicHookSetBody(resolve: (name: string) => number): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32])); // local 1 = the previous registration
  w.byte(OP_I32_CONST).s32(PANIC_HOOK_FN).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_I32_CONST).s32(PANIC_HOOK_FN).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_STORE).u32(2).u32(0);
  // The armed closure is the runtime's own state now — the program gave up
  // its last reference and nothing else will ever drop it — so it leaves
  // the live-objects count under the law that keeps the allocator's own
  // tables out (an armed program ending clean reports no leak). The
  // displaced registration re-enters the count before its ordinary drop,
  // undoing its compensation so the generic drop's decrement lands on a
  // counted object and the counter never drifts.
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_GLOBAL_SET).u32(GLOBAL_LIVE_OBJECTS);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_GLOBAL_SET).u32(GLOBAL_LIVE_OBJECTS);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_CALL).u32(resolve("rho_drop"));
  w.byte(OP_END);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_panic_dispatch(hook: i32, info: i32)`: the registered
 * closure's dispatch — the funcref-table slot word every closure object
 * carries at +12 read into call_indirect's stack operand, the hook object
 * passed as its environment, the `TrapInfo` pointer as its one argument.
 * The callee consumes both (the hook object stays owned by the slot; the
 * info transfers, the ordinary argument law). The dispatch lives in the
 * fixed runtime — not in the fire path's own IR — so a module whose
 * program never calls indirectly carries no funcref table for the hook's
 * sake: the gc hook family's law, one interned (i32, i32) -> () type at
 * body-build time.
 */
export function emitRhoPanicDispatchBody(hookType: () => number): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32])); // local 2 = the table slot
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12);
  w.byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_CALL_INDIRECT).u32(hookType()).byte(0x00); // table 0
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_trap_leaked() -> i32`: the trap law's leak answer — the
 * live-object count NOW minus the count the most recent crossing of an
 * export entry recorded (TRAP_ENTRY_LIVE; `main` and every `pub fn` export
 * store `g_live_objects` there in their prologues). After a trap the
 * difference is exactly what the trapped call allocated and left alive —
 * the objects its locals still owned when the `unreachable` abandoned the
 * frames — read as an upper bound by the host that decides whether to
 * re-instantiate a stateful kernel or continue a stateless one. Between
 * calls (no trap pending) the same difference reads as the previous call's
 * net allocation, which is why the host-facing readers (`trapState()`,
 * calls (no trap pending) the same difference reads as the previous call's
 * nonzero trap-record kind. Reads no memory structure and traps never: a
 * host may call it any time after a trap, before any recovery step.
 */
export function emitRhoTrapLeakedBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  w.byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS);
  w.byte(OP_I32_CONST).s32(TRAP_ENTRY_LIVE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_SUB);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_trap(ptr: i32, cap: i32) -> i32`: the trap record's read side —
 * the frozen specification name (spec/abi.md chapter 7). When the record's
 * kind word reads 0 (nothing pending) the export answers 0 and writes
 * nothing. Otherwise it answers 24 — the record's fixed byte length, the
 * six words the layout table documents — and, when `cap` holds them,
 * copies the six words to `ptr..ptr+24`: kind, index, length, offset,
 * msgPtr, msgLen, in the record's own order. A `cap` below 24 still
 * answers 24 (the length is the record's, not the copy's) and writes
 * nothing, so a sizing probe can retry with a bigger buffer. The record is
 * read, never cleared: only an export entry's prologue clears it (the
 * entry law), so a host may read through this export, then recover, then
 * let the next entry reset the record. Traps never: the buffer is checked
 * (the copy runs only when `cap` holds the whole record), and the record's
 * own address is the module's documented low region.
 */
export function emitRhoTrapReadBody(): Uint8Array {
  // locals: 0 = ptr, 1 = cap, 2 = the kind word.
  const L_KIND = 2;
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_SET).u32(L_KIND);
  w.byte(OP_LOCAL_GET).u32(L_KIND);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(0x7f); // if (kind == 0) -> result i32: nothing pending
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_ELSE);
  // The copy runs only when cap holds the whole record; the answer is the
  // record's length either way.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(24);
  w.byte(OP_I32_GE_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  for (let off = 0; off < 24; off += 4) {
    w.byte(OP_LOCAL_GET).u32(0);
    if (off !== 0) w.byte(OP_I32_CONST).s32(off).byte(OP_I32_ADD);
    w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR + off);
    w.byte(OP_I32_LOAD).u32(2).u32(0);
    w.byte(OP_I32_STORE).u32(2).u32(0);
  }
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(24);
  w.byte(OP_END);
  w.byte(OP_END); // the function body's own end (the two above close the ifs)
  return w.bytes;
}

/**
 * Emit `__rho_assert_template(s: i32, offset: i32)`: the interpolated-message
 * half of the assertion trap. The caller has already lowered the message
 * template into the heap string `s` — static parts from the pool, values
 * formatted exactly as an ordinary `"${...}"` prints them — and this helper
 * hands it to the same record the pool path writes: kind 5, zero operands,
 * the call site's offset, and msgPtr/msgLen pointed at `s`'s inline bytes
 * (data at +24, length at +12 — the string object layout). The bytes stay
 * readable after the trap because the trap abandons the object the way it
 * abandons every frame; the record contract ("absolute message address plus
 * byte length") is unchanged, so every host prints the formatted text
 * without knowing templates exist. `s` is intentionally not dropped: the
 * `unreachable` that follows `__rho_trap` ends the run.
 */
export function emitRhoAssertTemplateBody(indexOfTrap: number): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32])); // local 2 = len
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_I32_CONST).s32(TRAP_KIND_ASSERT);
  w.byte(OP_I32_CONST).s32(0); // index: the assertion family carries no operands
  w.byte(OP_I32_CONST).s32(0); // length
  w.byte(OP_LOCAL_GET).u32(1); // offset: the assert call site
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_CONST).s32(24).byte(OP_I32_ADD); // msgPtr: the inline data
  w.byte(OP_LOCAL_GET).u32(2); // msgLen
  w.byte(OP_CALL).u32(indexOfTrap);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * The bounds check every checked element access performs: load the collection
 * length (+12, the same slot every collection carries), compare the index
 * against it with `i32.ge_u` — unsigned, so a negative index wraps to a huge
 * value and traps too, and index == length is out of bounds as well — and
 * branch to the cold trap path when the index is past the end. The hot path
 * stays load-compare-branch-not-taken; the cold path calls `__rho_trap` with
 * the out-of-bounds kind, the index, the length, and the source offset, which
 * is either the call site's span start passed as a constant (`offset`) or the
 * value the caller staged in the g_trap_offset global (`"staged"` — the
 * shared runtime helpers cannot know their call site).
 *
 * `lenL` names a local already holding the length (the loop-invariant hoist
 * in hoist.ts): both the compare and the trap record read it instead of
 * re-loading +12 from the receiver. The hoist only fires where the length
 * provably cannot change across the loop, so every value the check produces
 * — including the trap record's length word — is the one the header load
 * would have read.
 */
export function emitBoundsCheck(w: ByteWriter, idxL: number, recvL: number, offset: number | "staged", lenL?: number): void {
  // The length operand: a hoisted loop-invariant local when the site has
  // one, otherwise the +12 header load through the receiver.
  const len = (): void => {
    if (lenL !== undefined) {
      w.byte(OP_LOCAL_GET).u32(lenL);
    } else {
      w.byte(OP_LOCAL_GET).u32(recvL);
      w.byte(OP_I32_LOAD).u32(2).u32(12);
    }
  };
  w.byte(OP_LOCAL_GET).u32(idxL);
  len();
  w.byte(OP_I32_GE_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(TRAP_KIND_INDEX_OOB);
  w.byte(OP_LOCAL_GET).u32(idxL);
  len();
  if (offset === "staged") {
    w.byte(OP_GLOBAL_GET).u32(GLOBAL_TRAP_OFFSET);
  } else {
    w.byte(OP_I32_CONST).s32(offset);
  }
  // An element access has no assertion message: the record's msgPtr/msgLen
  // words stay 0.
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_CONST).s32(0);
  if (offset !== "staged" && offset > 0) smSiteMark?.(offset);
  w.byte(OP_CALL).u32(rt(FN_RHO_TRAP));
  w.byte(OP_END);
}

/**
 * The WINDOW bounds check of a SIMD load/store: the access needs the whole
 * window inside the collection, so it traps unless
 * `idx + width <= len` holds — spelled as two unsigned compares to stay
 * exact at every boundary:
 * - `len < width`: the collection cannot hold one window; trap always (the
 *   subtraction below would wrap),
 * - `idx >= len - (width - 1)`: the window's tail would run past the end.
 * A scalar-style single `idx >= len` compare would let `idx = len - 1` read
 * `width - 1` elements past the last one; a `idx + width > len` spelling
 * wraps for huge indices. The trap record reports the index, the length and
 * the site's source offset exactly like the scalar check does.
 */
export function emitWindowBoundsCheck(
  w: ByteWriter,
  idxL: number,
  recvL: number,
  offset: number | "staged",
  width: number,
  lenL?: number,
): void {
  const len = (): void => {
    if (lenL !== undefined) {
      w.byte(OP_LOCAL_GET).u32(lenL);
    } else {
      w.byte(OP_LOCAL_GET).u32(recvL);
      w.byte(OP_I32_LOAD).u32(2).u32(12);
    }
  };
  const trap = (): void => {
    w.byte(OP_I32_CONST).s32(TRAP_KIND_INDEX_OOB);
    w.byte(OP_LOCAL_GET).u32(idxL);
    len();
    if (offset === "staged") {
      w.byte(OP_GLOBAL_GET).u32(GLOBAL_TRAP_OFFSET);
    } else {
      w.byte(OP_I32_CONST).s32(offset);
    }
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_I32_CONST).s32(0);
    if (offset !== "staged" && offset > 0) smSiteMark?.(offset);
    w.byte(OP_CALL).u32(rt(FN_RHO_TRAP));
  };
  // len <u width -> always trap.
  len();
  w.byte(OP_I32_CONST).s32(width);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(TRAP_KIND_INDEX_OOB);
  w.byte(OP_LOCAL_GET).u32(idxL);
  len();
  if (offset === "staged") {
    w.byte(OP_GLOBAL_GET).u32(GLOBAL_TRAP_OFFSET);
  } else {
    w.byte(OP_I32_CONST).s32(offset);
  }
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_TRAP));
  w.byte(OP_END);
  // idx >=u len - (width - 1) -> trap.
  w.byte(OP_LOCAL_GET).u32(idxL);
  len();
  w.byte(OP_I32_CONST).s32(width - 1);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_GE_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  trap();
  w.byte(OP_END);
}

/**
 * Whether the instruction is a plain integer division or remainder — the one
 * binop shape whose wasm instruction can trap. Byte division lowers as i32
 * (with the result mask) and qualifies; float `/` never traps and does not.
 */
export function isPlainIntegerDivision(instr: IrInstr): boolean {
  return (
    instr.k === "binop" &&
    // udiv/urem (the unsigned-view methods) fault on a zero divisor exactly
    // like the signed pair, so they take the same guard; their MIN/-1 corner
    // does not exist unsigned (see the overflowPossible computation below).
    (instr.op === "div" || instr.op === "rem" || instr.op === "udiv" || instr.op === "urem") &&
    (instr.wasm === "i32" || instr.wasm === "i64")
  );
}

/**
 * The division checks every plain i32/i64 `/` or `%` performs BEFORE the raw
 * wasm instruction: a zero divisor makes `div_s`/`rem_s` trap on every
 * engine, and the signed `/` has a second trap corner — `MIN / -1`, whose
 * quotient MIN does not fit the width (the remainder never overflows:
 * `MIN % -1` is 0, so `rem` sites take only the zero check). A masked (byte)
 * division skips the overflow check outright: both operands are proven
 * 0..255 by the byte masking law, so the overflow pair is unreachable there.
 *
 * Each cold path calls `__rho_trap` with kind 3, the divisor's low 32 bits
 * (an i64 divisor rides its low word — a zero divisor still reads 0), the
 * dividend's low 32 bits, the division site's source offset, and no message.
 * The hot path stays two loads and a compare (one more for the overflow
 * corner) ahead of the division.
 */
export function emitDivChecks(
  w: ByteWriter,
  lhsL: number,
  rhsL: number,
  is64: boolean,
  overflowPossible: boolean,
  offset: number,
): void {
  const trapCall = (): void => {
    w.byte(OP_I32_CONST).s32(TRAP_KIND_DIV_FAULT);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    if (is64) w.byte(OP_I32_WRAP_I64);
    w.byte(OP_LOCAL_GET).u32(lhsL);
    if (is64) w.byte(OP_I32_WRAP_I64);
    w.byte(OP_I32_CONST).s32(offset);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_I32_CONST).s32(0);
    if (offset > 0) smSiteMark?.(offset);
    w.byte(OP_CALL).u32(rt(FN_RHO_TRAP));
  };
  // divisor == 0
  w.byte(OP_LOCAL_GET).u32(rhsL);
  w.byte(is64 ? OP_I64_EQZ : OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  trapCall();
  w.byte(OP_END);
  if (!overflowPossible) return;
  // dividend == MIN && divisor == -1
  w.byte(OP_LOCAL_GET).u32(lhsL);
  if (is64) {
    w.byte(OP_I64_CONST).s64(-(1n << 63n));
    w.byte(OP_I64_EQ);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    w.byte(OP_I64_CONST).s64(-1n);
    w.byte(OP_I64_EQ);
  } else {
    w.byte(OP_I32_CONST).s32(-2147483648);
    w.byte(OP_I32_EQ);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    w.byte(OP_I32_CONST).s32(-1);
    w.byte(OP_I32_EQ);
  }
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  trapCall();
  w.byte(OP_END);
}

/**
 * The debug build's integer overflow check (trap kind 9), emitted AFTER the
 * raw add/sub/mul: wasm's `+`/`-`/`*` wrap by contract and never fault, so
 * the wrapped result is what the test reads. `resL` holds the wrapped result
 * (the binop case tees it into its destination slot first), `lhsL`/`rhsL`
 * the operands. Every scheme below is exact at the extremes — MIN/MAX
 * crossing every boundary — and the tests pin each one there.
 *
 * Per-op scheme and cost (all costs are the DEBUG build's; release never
 * runs any of this):
 * - add: `overflow = ((lhs ^ res) & (rhs ^ res)) < 0` — the result's sign
 *   differs from BOTH operands' signs. Exact: opposite-sign operands can
 *   never wrap (|sum| < 2^(w-1) in absolute value), so a wrap requires
 *   same-sign operands, and then the only way the wrapped value's sign
 *   differs from that shared sign is the true sum leaving the width.
 *   Cost: 5 instructions (two XOR, one AND, one signed compare), no branch
 *   until the trap.
 * - sub: `overflow = ((lhs ^ rhs) & (lhs ^ res)) < 0` — the operands
 *   disagree in sign AND the result flips lhs's sign. Exact by the mirror
 *   argument: same-sign operands cannot wrap, and an opposite-sign pair
 *   wraps exactly when the result leaves lhs's sign.
 *   Cost: 5 instructions.
 * - mul (i32): 64-bit widening — `t = sext64(lhs) * sext64(rhs)` is the
 *   exact product, and it fits i32 exactly when bits 31..63 of `t` are all
 *   the sign of bit 31. `u = (t >>s 31) + 1` reads 1 for a non-negative
 *   exact product (high bits 0) and 0 for a negative one (high bits all
 *   1); any other pattern means stray magnitude bits, and `(u64)u >u 1` is
 *   the whole test. No division, no branches but the trap's.
 *   Cost: one i64 multiply plus 7 cheap instructions.
 * - mul (i64): no 128-bit lane exists, so the check probes with a division:
 *   `overflow = (lhs != 0 && rhs != 0) && (rhs == -1 ? lhs == MIN : res /
 *   rhs != lhs)`. Exact: a zero operand makes the product 0 (in range); the
 *   `rhs == -1` corner answers on the MIN compare instead of dividing (that
 *   is the one pair whose quotient MIN/-1 would fault, and its product MIN
 *   IS a wrap); every other rhs makes `res / rhs` fault-free, an exact
 *   product returns lhs exactly, and a wrapped product differs from the
 *   true one by a nonzero multiple of 2^64 — with |lhs| < 2^64 no
 *   truncating division can map it back onto lhs, so the disagreement is
 *   total. Cost: ~12 wrapper instructions AND one i64 division on every
 *   non-zero debug multiply — the widest check of the four, and the reason
 *   debug builds are for debugging.
 */
export function emitOverflowCheck(
  w: ByteWriter,
  resL: number,
  lhsL: number,
  rhsL: number,
  is64: boolean,
  op: "add" | "sub" | "mul",
  offset: number,
): void {
  const trapCall = (): void => {
    // The division fault's record shape: the right operand's low 32 bits in
    // `index`, the left operand's low 32 bits in `length` (an i64 operand
    // wraps its low word — still enough to recognize the pair), and the
    // operator site the lowering stamped.
    w.byte(OP_I32_CONST).s32(TRAP_KIND_INT_OVERFLOW);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    if (is64) w.byte(OP_I32_WRAP_I64);
    w.byte(OP_LOCAL_GET).u32(lhsL);
    if (is64) w.byte(OP_I32_WRAP_I64);
    w.byte(OP_I32_CONST).s32(offset);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_I32_CONST).s32(0);
    if (offset > 0) smSiteMark?.(offset);
    w.byte(OP_CALL).u32(rt(FN_RHO_TRAP));
  };
  if (op === "mul" && !is64) {
    // i32 mul via 64-bit widening: exact product, then the high-bits check.
    w.byte(OP_LOCAL_GET).u32(lhsL);
    w.byte(OP_I64_EXTEND_I32_S);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    w.byte(OP_I64_EXTEND_I32_S);
    w.byte(OP_I64_MUL);
    w.byte(OP_I64_CONST).s64(31n);
    w.byte(OP_I64_SHR_S);
    w.byte(OP_I64_CONST).s64(1n);
    w.byte(OP_I64_ADD);
    w.byte(OP_I64_CONST).s64(1n);
    w.byte(OP_I64_GT_U);
    w.byte(OP_IF).byte(BLOCK_VOID);
    trapCall();
    w.byte(OP_END);
    return;
  }
  if (op === "mul" && is64) {
    // i64 mul: the guarded division probe. The zero-operand exit and the
    // rhs == -1 ternary keep the probe's divisor out of both wasm div trap
    // corners (zero, and MIN / -1).
    w.byte(OP_BLOCK).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(lhsL);
    w.byte(OP_I64_EQZ);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    w.byte(OP_I64_EQZ);
    w.byte(OP_I32_OR);
    w.byte(OP_BR_IF).u32(0);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    w.byte(OP_I64_CONST).s64(-1n);
    w.byte(OP_I64_EQ);
    w.byte(OP_IF).byte(0x7f); // if (result i32)
    w.byte(OP_LOCAL_GET).u32(lhsL);
    w.byte(OP_I64_CONST).s64(-(1n << 63n));
    w.byte(OP_I64_EQ);
    w.byte(OP_ELSE);
    w.byte(OP_LOCAL_GET).u32(resL);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    w.byte(OP_I64_DIV_S);
    w.byte(OP_LOCAL_GET).u32(lhsL);
    w.byte(OP_I64_NE);
    w.byte(OP_END);
    w.byte(OP_I32_EQZ);
    w.byte(OP_BR_IF).u32(0);
    trapCall();
    w.byte(OP_END);
    return;
  }
  // add / sub: the sign-change test, in the operation's own width.
  const xor = is64 ? OP_I64_XOR : OP_I32_XOR;
  const and = is64 ? OP_I64_AND : OP_I32_AND;
  const ltS = is64 ? OP_I64_LT_S : OP_I32_LT_S;
  if (op === "add") {
    w.byte(OP_LOCAL_GET).u32(lhsL);
    w.byte(OP_LOCAL_GET).u32(resL);
    w.byte(xor);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    w.byte(OP_LOCAL_GET).u32(resL);
    w.byte(xor);
  } else {
    w.byte(OP_LOCAL_GET).u32(lhsL);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    w.byte(xor);
    w.byte(OP_LOCAL_GET).u32(lhsL);
    w.byte(OP_LOCAL_GET).u32(resL);
    w.byte(xor);
  }
  w.byte(and);
  w.byte(is64 ? OP_I64_CONST : OP_I32_CONST);
  if (is64) w.s64(0n);
  else w.s32(0);
  w.byte(ltS);
  w.byte(OP_IF).byte(BLOCK_VOID);
  trapCall();
  w.byte(OP_END);
}


// ---------------------------------------------------------------------------
// The unwind build's boundary handlers. The shapes and their
// byte-level facts:
//
// A landing pad's catch clauses' LABELS resolve OUTSIDE the try_table
// itself — label 0 is the block immediately enclosing it (verified against
// V8 and wasmtime) — so the wrapper nests its landing blocks inside the
// catch's reach: `block A (void) > block B (result i32) > block C (the
// multi-value trap landing) > block D (result exnref) > try_table`, with
// the clauses naming D=0, C=1, B=2, A=3 and the normal completion `br 3`
// out of all four. A landing is the code AFTER its block's end: the
// foreign-tag landing (D's) drops the exnref and terminates; the trap
// landing (C's) writes the record from the caught payload; the exit landing
// (B's) hands the status to the same host import the source call would
// have. Every landing ends in `unreachable` — the ordinary trap path the
// host already knows.
// ---------------------------------------------------------------------------

/**
 * One record store, address constant then stack operand: the shape both
 * `__rho_trap`'s abort body and the boundary's trap landing use. The kind
 * word goes LAST (the record contract).
 */
function storeRecordWord(w: ByteWriter, offset: number): void {
  w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR + offset);
}

/**
 * The trap landing's record write, from six scratch locals (the caught
 * payload, popped deepest-first): the five non-kind words first, the kind
 * word last, so a host reading kind != 0 after the trap sees a complete
 * record. `scratchBase` names the first of the six consecutive i32 slots
 * the wrapper appended to the body's locals.
 */
export function emitRecordStoresFromScratch(w: ByteWriter, scratchBase: number): void {
  for (let i = 1; i < 6; i++) {
    storeRecordWord(w, i * 4);
    w.byte(OP_LOCAL_GET).u32(scratchBase + i);
    w.byte(OP_I32_STORE).u32(2).u32(0);
  }
  storeRecordWord(w, 0);
  w.byte(OP_LOCAL_GET).u32(scratchBase);
  w.byte(OP_I32_STORE).u32(2).u32(0);
}

/**
 * The trap landing's hook fire, the abort build's variant relocated: the
 * populated-slot and no-re-entry guards, the flag set, the fire call with
 * the record's words (the index word doubling as the Err payload string),
 * the flag cleared — all reading the scratch locals, then the caller's
 * `unreachable`. A module without a registration emits nothing.
 */
export function emitHookFireFromScratch(
  w: ByteWriter,
  resolve: (name: string) => number,
  fireName: string,
  scratchBase: number,
): void {
  if (fireName === "") return;
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(PANIC_HOOK_FN).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_EQZ);
  w.byte(OP_BR_IF).u32(0);
  w.byte(OP_I32_CONST).s32(PANIC_HOOK_IN).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_BR_IF).u32(0);
  w.byte(OP_I32_CONST).s32(PANIC_HOOK_IN).byte(OP_I32_CONST).s32(1).byte(OP_I32_STORE).u32(2).u32(0);
  // The fire call's words: kind, index, offset, msgPtr, msgLen, and the
  // index word again as the Err payload string — the abort body's order.
  w.byte(OP_LOCAL_GET).u32(scratchBase);
  w.byte(OP_LOCAL_GET).u32(scratchBase + 1);
  w.byte(OP_LOCAL_GET).u32(scratchBase + 3);
  w.byte(OP_LOCAL_GET).u32(scratchBase + 4);
  w.byte(OP_LOCAL_GET).u32(scratchBase + 5);
  w.byte(OP_LOCAL_GET).u32(scratchBase + 1);
  w.byte(OP_CALL).u32(resolve(fireName));
  w.byte(OP_I32_CONST).s32(PANIC_HOOK_IN).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_END);
}

/**
 * The instance-entry boundary's state restore lives in fe-unwind.ts
 * (`restoreEntryState`): it reads ENTRY_SAVED_STACK, the pre-entry counter
 * the entry's own prologue saved, so the surviving caller frames' exit
 * discharges stay balanced.
 */

/**
 * Wrap a FIXED RUNTIME body (the plumbing exports a host may call —
 * `rho_drop`, the boundary allocators, the table doors, the collector and
 * the reset) in the boundary pad: the body's own locals declaration is
 * re-encoded with the six scratch i32 slots appended, the try_table's
 * clauses route the trap tag to the record-writing landing and everything
 * else (a foreign tag — none of rho's own throws, but a host door sees
 * what a host hands it) to the bare terminator, and the trap landing
 * writes the record from the caught payload. No hook fire and no state
 * restore here: these boundaries are not instance entries (their callers'
 * prologues own the resets), and the panic hook's law names the instance
 * entries as the fire sites. The scratch base counts the body's PARAMETERS
 * ahead of the declared locals — wasm numbers the parameters first, so a
 * wrapped body with parameters computes its landing slots after them, never
 * over them.
 *
 * The shapes are the same blocks the FuncEmitter writes (see the header):
 * `block A (the body's result type) > block C (trap landing, the
 * multi-value blocktype) > block D (result exnref) > try_table (the body's
 * result type) { catch trapTag 1, catch_all_ref 0 }`, body, `br 2`, D's
 * landing (drop, unreachable), C's landing (record, unreachable). The
 * handler region and block A carry the body's RESULT type — unlike a
 * FuncEmitter body, a fixed runtime body ends with its result on the stack
 * (no trailing `return`), so the fallthrough hands the value to the branch
 * and a void shape would refuse it: every wrapped body that answers a
 * value (`rho_gc_collect`, `rho_abi_reset`, the boundary allocators) needs
 * the typed blocks, and a void body keeps the void bytes it always had.
 */
export function wrapRuntimeBodyWithBoundary(
  body: Uint8Array,
  parts: {
    trapTag: number;
    /** The interned type index of `() -> (6 x i32)` — block C's blocktype. */
    trapBlockType: number;
    /**
     * The wrapped body's result valtypes, straight off the defs table (a
     * void body's empty list keeps the historical void shapes). A
     * multi-result body has no wrapped spelling — the wrapper refuses.
     */
    results: number[];
    /**
     * The wrapped body's parameter count, straight off the defs table: wasm
     * numbers the parameters ahead of every declared local, so the six
     * scratch slots appended to the locals declaration live AFTER them.
     */
    params: number;
  },
): Uint8Array {
  // Re-encode the body's locals declaration with the six scratch slots
  // appended: the declaration is a vector of (count, type) groups; splice
  // one more group, coalesced with a trailing i32 run when there is one
  // (encodeLocals re-coalesces whatever shape arrives).
  let pc = 0;
  const readU = (): number => {
    let v = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = body[pc++]!;
      v |= (byte & 0x7f) << shift;
      shift += 7;
    } while (byte & 0x80);
    return v;
  };
  const groups: { count: number; type: number }[] = [];
  const groupCount = readU();
  for (let g = 0; g < groupCount; g++) {
    const count = readU();
    const type = body[pc++]!;
    groups.push({ count, type });
  }
  const instrs = body.subarray(pc, body.length - 1); // minus the final OP_END
  const lastI32 = groups[groups.length - 1];
  if (lastI32 !== undefined && lastI32.type === ValType.I32) lastI32.count += 6;
  else groups.push({ count: 6, type: ValType.I32 });
  // The scratch base sits after the parameters AND the body's own declared
  // locals — the params are locals 0..n to the engine but absent from the
  // declaration, so the declared total alone undercounts by exactly the
  // parameter count. A body whose miscomputed window covers a non-i32
  // declared local fails module validation at instantiate; one whose window
  // happens to land on i32 slots only writes the record through the body's
  // own parameter slots — the reads answer consistently (they share the
  // wrong window) while the parameters are clobbered under the record.
  const scratchBase = parts.params + groups.reduce((n, g) => n + g.count, 0) - 6;

  const aBytes = parts.results.length === 0
    ? BLOCK_VOID
    : parts.results.length === 1
      ? parts.results[0]!
      : (() => {
        throw new Error("internal: no boundary-wrapper spelling for a multi-result runtime helper");
      })();
  const w = new ByteWriter();
  w.raw(encodeLocals(flattenGroups(groups)));
  w.byte(OP_BLOCK).byte(aBytes); // A — the wrapper's outermost block: the body's result stack
  w.byte(OP_BLOCK).s32(parts.trapBlockType); // C — the trap landing (6 x i32)
  w.byte(OP_BLOCK).byte(REFTYPE_EXNREF); // D — the foreign-tag landing (exnref)
  w.byte(OP_TRY_TABLE).byte(aBytes);
  w.u32(2); // the typed trap-tag clause + the catch_all_ref
  w.byte(CATCH_CATCH).u32(parts.trapTag).u32(1); // trap -> C (clause-relative: 1 = C)
  w.byte(CATCH_CATCH_ALL_REF).u32(0); // everything else -> D (clause-relative: 0 = D)
  w.raw(instrs); // the original body's instructions (its `end` stripped)
  w.byte(OP_END); // end try_table
  w.byte(OP_BR).u32(2); // normal completion: inside D, 0=D 1=C 2=A
  w.byte(OP_END); // end D — the landing carries the exnref
  w.byte(OP_DROP);
  w.byte(OP_UNREACHABLE);
  w.byte(OP_END); // end C — the landing carries the six record words
  for (let i = 5; i >= 0; i--) w.byte(OP_LOCAL_SET).u32(scratchBase + i);
  emitRecordStoresFromScratch(w, scratchBase);
  w.byte(OP_UNREACHABLE);
  w.byte(OP_END); // end A
  w.byte(OP_END); // end the function body
  return w.bytes;
}

function flattenGroups(groups: { count: number; type: number }[]): number[] {
  const out: number[] = [];
  for (const g of groups) for (let i = 0; i < g.count; i++) out.push(g.type);
  return out;
}
