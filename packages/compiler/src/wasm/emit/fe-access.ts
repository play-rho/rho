// FuncEmitter's inlined element access as a mixin fragment over funcemitter.ts's core.

import { BLOCK_VOID, OP_CALL, OP_ELSE, OP_END, OP_F32_LOAD, OP_F32_STORE, OP_F64_LOAD, OP_F64_STORE, OP_I32_ADD, OP_I32_CONST, OP_I32_GE_S, OP_I32_LOAD, OP_I32_LOAD16_S, OP_I32_LOAD16_U, OP_I32_LOAD8_S, OP_I32_LOAD8_U, OP_I32_MUL, OP_I32_REINTERPRET_F32, OP_I32_STORE, OP_I32_STORE16, OP_I32_STORE8, OP_IF, OP_I64_CONST, OP_I64_LOAD, OP_I64_STORE, OP_LOCAL_GET, OP_LOCAL_SET, OP_MEMORY_GROW, OP_MEMORY_SIZE, OP_PREFIX_0FD, OP_PREFIX_0FE, SUB_ATOMIC_I32_LOAD, SUB_ATOMIC_I32_LOAD16_U, SUB_ATOMIC_I32_LOAD8_U, SUB_ATOMIC_I32_RMW_ADD, SUB_ATOMIC_I32_RMW_AND, SUB_ATOMIC_I32_RMW_CMPXCHG, SUB_ATOMIC_I32_RMW_OR, SUB_ATOMIC_I32_RMW_SUB, SUB_ATOMIC_I32_RMW_XCHG, SUB_ATOMIC_I32_RMW_XOR, SUB_ATOMIC_I32_STORE, SUB_ATOMIC_I32_STORE16, SUB_ATOMIC_I32_STORE8, SUB_ATOMIC_I64_LOAD, SUB_ATOMIC_I64_RMW_ADD, SUB_ATOMIC_I64_RMW_AND, SUB_ATOMIC_I64_RMW_CMPXCHG, SUB_ATOMIC_I64_RMW_OR, SUB_ATOMIC_I64_RMW_SUB, SUB_ATOMIC_I64_RMW_XCHG, SUB_ATOMIC_I64_RMW_XOR, SUB_ATOMIC_I64_STORE, SUB_ATOMIC_NOTIFY, SUB_ATOMIC_WAIT32, SUB_ATOMIC_WAIT64, SUB_V128_LOAD, SUB_V128_LOAD16X4_S, SUB_V128_LOAD16X4_U, SUB_V128_LOAD32X2_S, SUB_V128_LOAD32X2_U, SUB_V128_LOAD8X8_S, SUB_V128_LOAD8X8_U, SUB_V128_STORE } from "./ops.js";
import { FN_RHO_DROP, FN_RHO_DUP } from "./ordinals.js";
import { FuncEmitterCtor } from "./funcemitter.js";
import { InlineAccess, SLOT_OF } from "./plan.js";
import { IrFunc, IrInstr } from "../../ir.js";
import { boundaryAbiValue } from "../../abi.js";
import { concatShapeKey, concatShapeKinds } from "./reach.js";
import { emitBoundsCheck, emitWindowBoundsCheck } from "./traps.js";
import { emitSlotLoad, emitSlotStore } from "./collections.js";
import { flattenWasmResults, groupTypeMembers } from "../../types.js";
import { ScalarMemForm, scalarMemFormWidth } from "../../checker/surfaces.js";
import { rt, sharedRegionEmit } from "./state.js";

/**
 * The typed scalar loads over byte storage: one wasm load per form, in
 * (opcode, memarg align hint) pairs — the narrow forms widen exactly as
 * their names say (i8/u8 → load8_s/load8_u, i16/u16 → load16_s/load16_u),
 * the wide forms move the word. The align field is a HINT at the form's
 * natural width, never a promise: the address is data + an arbitrary byte
 * offset, and the hint never turns a placement into a trap.
 */
const SCALAR_LOAD_OF: Record<ScalarMemForm, [number, number]> = {
  i8: [OP_I32_LOAD8_S, 0],
  u8: [OP_I32_LOAD8_U, 0],
  i16: [OP_I32_LOAD16_S, 1],
  u16: [OP_I32_LOAD16_U, 1],
  i32: [OP_I32_LOAD, 2],
  u32: [OP_I32_LOAD, 2],
  i64: [OP_I64_LOAD, 3],
  f32: [OP_F32_LOAD, 2],
  f64: [OP_F64_LOAD, 3],
};

/** The typed scalar stores: the same widths' store forms (the narrow stores
 * write exactly the value's low bits — the wrapping narrow is the store's
 * own law). */
const SCALAR_STORE_OF: Record<ScalarMemForm, [number, number]> = {
  i8: [OP_I32_STORE8, 0],
  u8: [OP_I32_STORE8, 0],
  i16: [OP_I32_STORE16, 1],
  u16: [OP_I32_STORE16, 1],
  i32: [OP_I32_STORE, 2],
  u32: [OP_I32_STORE, 2],
  i64: [OP_I64_STORE, 3],
  f32: [OP_F32_STORE, 2],
  f64: [OP_F64_STORE, 3],
};

/**
 * The raw memory inline (the intrinsic module's address group,
 * `packages/core/no_core` spelled over `core/raw`): one plain memory
 * instruction replacing the call. No runtime body exists for any of these
 * names, so the plan never sees the site — the call case looks the lowered
 * name up in `RAW_INLINE` and expands it here. The checker pins the names
 * and their arities (the intrinsic module's own law); this type carries
 * only the emission.
 */
type RawInlineOp =
  | { op: "load" | "store"; width: "i32" | "i64" | "short" | "byte" | "f32" | "f64" | "v128"; offset?: number }
  | { op: "size" | "grow" };

/**
 * The raw group's lowered names and their one instruction, in emit order.
 * `rho_raw_bytes_ptr` — the WASI seam's address primitive — is the load of
 * the object's own data pointer at +20 (the heap chapter's byte-kind
 * layout), spelled as the load shape's fixed offset.
 */
export const RAW_INLINE: ReadonlyMap<string, RawInlineOp> = new Map([
  ["rho_raw_load32", { op: "load", width: "i32" }],
  ["rho_raw_load64", { op: "load", width: "i64" }],
  ["rho_raw_load16", { op: "load", width: "short" }],
  ["rho_raw_load8", { op: "load", width: "byte" }],
  ["rho_raw_loadf32", { op: "load", width: "f32" }],
  ["rho_raw_loadf64", { op: "load", width: "f64" }],
  ["rho_raw_loadv128", { op: "load", width: "v128" }],
  ["rho_raw_store32", { op: "store", width: "i32" }],
  ["rho_raw_store64", { op: "store", width: "i64" }],
  ["rho_raw_store16", { op: "store", width: "short" }],
  ["rho_raw_store8", { op: "store", width: "byte" }],
  ["rho_raw_storef32", { op: "store", width: "f32" }],
  ["rho_raw_storef64", { op: "store", width: "f64" }],
  ["rho_raw_storev128", { op: "store", width: "v128" }],
  ["rho_raw_mem_size", { op: "size", width: "i32" }],
  ["rho_raw_mem_grow", { op: "grow", width: "i32" }],
  ["rho_raw_bytes_ptr", { op: "load", width: "i32", offset: 20 }],
  // The borrowed twin the RC receiver law rewrites the call to — the same
  // one load (the primitive never owned the buffer).
  ["rho_raw_bytes_ptr_b", { op: "load", width: "i32", offset: 20 }],
]);

export function WithAccess<TBase extends FuncEmitterCtor>(Base: TBase) {
return class extends Base {
  /** `local.get` — every inline sequence leans on it. */
  g(i: number): void {
    this.w.byte(OP_LOCAL_GET).u32(i);
  }

  /**
   * The threads tier's atomic inline (std/atomic's primitives): the call
   * becomes its one 0xFE instruction — or, for the region base, the
   * reserved region's address as an `i32.const`. Operands push in argument
   * order (the plan's folds and const-at-use apply to each exactly as they
   * do to a call's arguments), the memarg carries the natural alignment
   * (2 for i32 forms, 3 for i64), and a result local stores or defers
   * exactly like a call's. Nothing else exists at the site: no bounds
   * check (the address is the program's discipline), no RC traffic (the
   * operands are raw scalars — the threads design law), no trap path (an
   * atomic instruction cannot trap inside the shared region's model).
   */
  emitAtomicInline(
    instr: Extract<IrInstr, { k: "call" }>,
    inline: InlineAccess,
    fail: (what: string) => never,
  ): void {
    const w = this.w;
    const shape = inline.shape;
    const dst = instr.dst === undefined ? undefined : this.wIdx(instr.dst) ?? fail("result");
    const defer = instr.dst !== undefined && this.plan.deferSet.has(instr);
    // One argument push: a planned fold's slot is already on the operand
    // stack (the value rides — skip), a const-at-use emits its constant's
    // bytes, anything else is the plain local.get.
    const pushArg = (i: number): void => {
      const idx = this.wIdx(instr.args[i]!) ?? fail("argument");
      if (this.folds(instr)[i === 0 ? "first" : "second"] === idx) return;
      const use = this.constAt(instr, instr.args[i]!);
      if (use !== undefined) {
        this.emitConstBytes(use.constInstr);
        return;
      }
      this.g(idx);
    };
    const deferOrSet = (): void => {
      if (dst !== undefined && !defer) w.byte(OP_LOCAL_SET).u32(dst);
    };
    // The alignment immediate is the width's own natural alignment: 0 for
    // the byte atomics, 1 for the 16-bit forms, 2 for i32, 3 for i64 — the
    // log2 of the byte width, the proposal's memarg law.
    const memarg = (width: "i8" | "i16" | "i32" | "i64"): void => {
      w.u32(width === "i64" ? 3 : width === "i32" ? 2 : width === "i16" ? 1 : 0).u32(0);
    };
    switch (shape.kind) {
      case "atomicRegionBase": {
        if (sharedRegionEmit < 0) {
          throw new Error("internal: atomic region-base inline in a build with no shared region");
        }
        w.byte(OP_I32_CONST).s32(sharedRegionEmit);
        deferOrSet();
        return;
      }
      case "atomicLoad": {
        // The narrow widths are i32 words: load8_u / load16_u zero-extend
        // the byte or half into the i32 the site answers.
        pushArg(0);
        w.byte(OP_PREFIX_0FE).u32(
          shape.width === "i64" ? SUB_ATOMIC_I64_LOAD
          : shape.width === "i32" ? SUB_ATOMIC_I32_LOAD
          : shape.width === "i16" ? SUB_ATOMIC_I32_LOAD16_U
          : SUB_ATOMIC_I32_LOAD8_U,
        );
        memarg(shape.width);
        deferOrSet();
        return;
      }
      case "atomicStore": {
        // The narrow widths truncate the i32 operand to the byte or half.
        pushArg(0);
        pushArg(1);
        w.byte(OP_PREFIX_0FE).u32(
          shape.width === "i64" ? SUB_ATOMIC_I64_STORE
          : shape.width === "i32" ? SUB_ATOMIC_I32_STORE
          : shape.width === "i16" ? SUB_ATOMIC_I32_STORE16
          : SUB_ATOMIC_I32_STORE8,
        );
        memarg(shape.width);
        return;
      }
      case "atomicRmw": {
        // The read-modify-write family: every operator pops (address,
        // value) and answers the OLD value, so the whole family shares this
        // one shape — the (width, op) pair picks the 0xFE sub-opcode.
        const rmwSub: Record<typeof shape.op, { i32: number; i64: number }> = {
          add: { i32: SUB_ATOMIC_I32_RMW_ADD, i64: SUB_ATOMIC_I64_RMW_ADD },
          sub: { i32: SUB_ATOMIC_I32_RMW_SUB, i64: SUB_ATOMIC_I64_RMW_SUB },
          and: { i32: SUB_ATOMIC_I32_RMW_AND, i64: SUB_ATOMIC_I64_RMW_AND },
          or: { i32: SUB_ATOMIC_I32_RMW_OR, i64: SUB_ATOMIC_I64_RMW_OR },
          xor: { i32: SUB_ATOMIC_I32_RMW_XOR, i64: SUB_ATOMIC_I64_RMW_XOR },
          xchg: { i32: SUB_ATOMIC_I32_RMW_XCHG, i64: SUB_ATOMIC_I64_RMW_XCHG },
        };
        pushArg(0);
        pushArg(1);
        w.byte(OP_PREFIX_0FE).u32(shape.width === "i64" ? rmwSub[shape.op].i64 : rmwSub[shape.op].i32);
        memarg(shape.width);
        deferOrSet();
        return;
      }
      case "atomicCas": {
        pushArg(0);
        pushArg(1);
        pushArg(2);
        w.byte(OP_PREFIX_0FE).u32(shape.width === "i64" ? SUB_ATOMIC_I64_RMW_CMPXCHG : SUB_ATOMIC_I32_RMW_CMPXCHG);
        memarg(shape.width);
        deferOrSet();
        return;
      }
      case "atomicWait":
      case "atomicWait64": {
        // memory.atomic.wait32/wait64 with the infinite timeout: the wait
        // answers 0 (woken by a notify) or 1 (the value already differed —
        // the cell's plain loads since never pause, so a satisfied poll is
        // the caller's fast path); the timed-out answer is unreachable. The
        // wide form's expected word is an i64 (the memarg stays the i32
        // address's).
        pushArg(0);
        pushArg(1);
        w.byte(OP_I64_CONST).s64(-1n);
        w.byte(OP_PREFIX_0FE).u32(shape.kind === "atomicWait64" ? SUB_ATOMIC_WAIT64 : SUB_ATOMIC_WAIT32);
        memarg(shape.kind === "atomicWait64" ? "i64" : "i32");
        deferOrSet();
        return;
      }
      case "atomicNotify": {
        // Operand order is (address bottom, count top).
        pushArg(0);
        pushArg(1);
        w.byte(OP_PREFIX_0FE).u32(SUB_ATOMIC_NOTIFY);
        memarg("i32");
        deferOrSet();
        return;
      }
      default:
        throw new Error(`internal: emitAtomicInline met the non-atomic shape '${(shape as { kind: string }).kind}'`);
    }
  }

  /**
   * The core route's raw memory inline (the bootstrap vocabulary's address
   * group): the call becomes its one plain memory instruction — a load or
   * store at the raw address, or memory.size / memory.grow. Operands push in
   * argument order (the plan's folds and const-at-use apply to each exactly
   * as they do to a call's arguments), the memarg carries the natural
   * alignment (2 for the i32 forms, 3 for i64, byte 0), and a result local
   * stores or defers exactly like a call's. Nothing else exists at the site:
   * no bounds check (the address is the caller's discipline), no RC traffic
   * (the operands are raw scalar words), no trap path (a plain load or store
   * cannot trap inside linear memory's model; a refused grow answers -1 and
   * the caller — the bootstrap allocator — owns the OOM law).
   */
  emitRawInline(
    instr: Extract<IrInstr, { k: "call" }>,
    op: RawInlineOp,
    fail: (what: string) => never,
  ): void {
    const w = this.w;
    const dst = instr.dst === undefined ? undefined : this.wIdx(instr.dst) ?? fail("result");
    const defer = instr.dst !== undefined && this.plan.deferSet.has(instr);
    // One argument push: a planned fold's slot is already on the operand
    // stack (the value rides — skip), a const-at-use emits its constant's
    // bytes, anything else is the plain local.get.
    const pushArg = (i: number): void => {
      const idx = this.wIdx(instr.args[i]!) ?? fail("argument");
      if (this.folds(instr)[i === 0 ? "first" : "second"] === idx) return;
      const use = this.constAt(instr, instr.args[i]!);
      if (use !== undefined) {
        this.emitConstBytes(use.constInstr);
        return;
      }
      this.g(idx);
    };
    const deferOrSet = (): void => {
      if (dst !== undefined && !defer) w.byte(OP_LOCAL_SET).u32(dst);
    };
    switch (op.op) {
      case "load": {
        pushArg(0);
        const at = op.offset ?? 0;
        if (op.width === "byte") {
          w.byte(OP_I32_LOAD8_U).u32(0).u32(at);
        } else if (op.width === "short") {
          w.byte(OP_I32_LOAD16_U).u32(1).u32(at);
        } else if (op.width === "i64") {
          w.byte(OP_I64_LOAD).u32(3).u32(at);
        } else if (op.width === "f32") {
          w.byte(OP_F32_LOAD).u32(2).u32(at);
        } else if (op.width === "f64") {
          w.byte(OP_F64_LOAD).u32(3).u32(at);
        } else if (op.width === "v128") {
          // The 16-byte lane window's load: one v128.load whose memarg
          // takes the natural 16-byte alignment hint (log2 = 4) — the
          // arena's 16-aligned spans make a window at a span start
          // aligned, and a plain load never traps on the hint.
          this.usesV128 = true;
          w.byte(OP_PREFIX_0FD).u32(SUB_V128_LOAD).u32(4).u32(at);
        } else {
          w.byte(OP_I32_LOAD).u32(2).u32(at);
        }
        deferOrSet();
        return;
      }
      case "store": {
        pushArg(0);
        pushArg(1);
        if (op.width === "byte") {
          w.byte(OP_I32_STORE8).u32(0).u32(0);
        } else if (op.width === "short") {
          w.byte(OP_I32_STORE16).u32(1).u32(0);
        } else if (op.width === "i64") {
          w.byte(OP_I64_STORE).u32(3).u32(0);
        } else if (op.width === "f32") {
          w.byte(OP_F32_STORE).u32(2).u32(0);
        } else if (op.width === "f64") {
          w.byte(OP_F64_STORE).u32(3).u32(0);
        } else if (op.width === "v128") {
          // The 16-byte lane window's store: one v128.store, the same
          // natural alignment hint as the load half.
          this.usesV128 = true;
          w.byte(OP_PREFIX_0FD).u32(SUB_V128_STORE).u32(4).u32(0);
        } else {
          w.byte(OP_I32_STORE).u32(2).u32(0);
        }
        return;
      }
      case "size": {
        w.byte(OP_MEMORY_SIZE).byte(0x00);
        deferOrSet();
        return;
      }
      case "grow": {
        pushArg(0);
        w.byte(OP_MEMORY_GROW).byte(0x00);
        deferOrSet();
        return;
      }
    }
  }

  /**
   * Emit an element-access call site in place. Every path mirrors the runtime
   * body it replaces instruction for instruction (address arithmetic, load or
   * store width, dup and drop order); only the function call disappears. The
   * deferred-set form leaves the loaded value on the operand stack for the
   * next instruction, per the cleanup plan. The index is read first, so a
   * deferred index local lands at the bottom of the sequence's operand frame,
   * where `i32.mul` / `i32.add` pop it as their left side — both commutative,
   * so the order stays bit-exact.
   */
  emitElementAccess(instr: Extract<IrInstr, { k: "call" }>, inline: InlineAccess): void {
    const w = this.w;
    const shape = inline.shape;
    const slot =
      shape.kind === "get" || shape.kind === "set" || shape.kind === "push"
        ? SLOT_OF[shape.slot]
        : undefined;
    const fail = (what: string): never => {
      throw new Error(`internal: element-access call '${instr.func}' has no wasm ${what} local`);
    };
    // The threads tier's atomic shapes go their own way before the scalar
    // prologue: no receiver, no bounds check, no RC tail — raw scalar
    // operands and one 0xFE instruction (or the region base's i32.const).
    if (
      shape.kind === "atomicRegionBase" ||
      shape.kind === "atomicLoad" ||
      shape.kind === "atomicStore" ||
      shape.kind === "atomicRmw" ||
      shape.kind === "atomicCas" ||
      shape.kind === "atomicWait" ||
      shape.kind === "atomicWait64" ||
      shape.kind === "atomicNotify"
    ) {
      this.emitAtomicInline(instr, inline, fail);
      return;
    }
    const recv = this.wIdx(instr.args[0]!) ?? fail("receiver");
    const idx = shape.kind === "len" ? 0 : this.wIdx(instr.args[1]!) ?? fail("index");
    // Hoisted loop-invariant operands when the enclosing loop qualified: the
    // length local feeds the check (and the trap record), the pointer local
    // replaces the per-access header load in the address. Falling back to
    // the receiver-header reads is semantically identical, only slower.
    const lenL = inline.hoistedLen !== undefined ? this.wIdx(inline.hoistedLen) : undefined;
    const ptrL = inline.hoistedPtr !== undefined ? this.wIdx(inline.hoistedPtr) : undefined;
    const addrL = inline.addrLocal !== undefined ? this.wIdx(inline.addrLocal) : undefined;
    if (inline.checked) {
      // The bounds check runs before anything else the site does: the cold
      // path reports the index, the length, and this site's source offset
      // (span start in the source the compiler was given; 0 when the lowerer
      // had no span) through __rho_trap, then traps. A strength-reduced site
      // keeps this check (and its index operand) unchanged — only the address
      // arithmetic below is replaced by the register.
      emitBoundsCheck(w, idx, recv, instr.span?.start ?? 0, lenL);
    }
    const dst = instr.dst === undefined ? undefined : this.wIdx(instr.dst) ?? fail("result");
    const owned = instr.borrowRecv !== true;
    const defer = instr.dst !== undefined && this.plan.deferSet.has(instr);
    const skipIdx = addrL !== undefined && !inline.checked ? false : this.folds(instr).first === idx;
    const tail = (): void => {
      if (owned) {
        this.g(recv);
        w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
        this.bumpCounters(2);
        this.zeroIfHeap(instr.args[0]!);
      }
    };
    const deferOrSet = (): void => {
      if (dst !== undefined && !defer) w.byte(OP_LOCAL_SET).u32(dst);
    };
    // SIMD window shapes share the scalar prologue (receiver, index, hoisted
    // operands, check) and carry their own window-width check and move.
    if (shape.kind === "loadV" || shape.kind === "storeV") {
      if (inline.checked) {
        emitWindowBoundsCheck(w, idx, recv, instr.span?.start ?? 0, shape.window, lenL);
      }
      // Address: data + idx * stride — arrays scale by the element slot's
      // own width (4 for f32/i32, 8 for f64/i64), bytes by 1. A
      // strength-reduced register replaces the arithmetic; the static
      // constant-index fold (addrNoIdx) does the same, with the memarg
      // offset carrying the element.
      const simdAddr = (): void => {
        if (addrL !== undefined) {
          this.g(addrL);
          return;
        }
        if (inline.addrNoIdx === true) {
          if (ptrL !== undefined) {
            this.g(ptrL);
          } else {
            this.g(recv);
            w.byte(OP_I32_LOAD).u32(2).u32(20);
          }
          return;
        }
        if (!skipIdx) {
          const idxUse = this.constAt(instr, instr.args[1]!);
          if (idxUse !== undefined) this.emitConstBytes(idxUse.constInstr);
          else this.g(idx);
        }
        if (shape.over === "array") {
          w.byte(OP_I32_CONST).s32(shape.stride);
          w.byte(OP_I32_MUL);
        }
        if (ptrL !== undefined) {
          this.g(ptrL);
        } else {
          this.g(recv);
          w.byte(OP_I32_LOAD).u32(2).u32(20);
        }
        w.byte(OP_I32_ADD);
      };
      // memarg align: arrays hint their element stride's alignment (8-byte
      // slots hint 3, 4-byte slots 2 — and the 16-byte group-element
      // windows hint 3 as well: their element offsets are 16-aligned
      // relative to the data pointer, but the allocator guarantees the
      // buffer start itself only eight, so 3 stays the strongest honest
      // hint), bytes hint 0 (the byte index is arbitrary); the offset
      // field stays 0.
      const align = shape.over === "array" ? (shape.stride >= 8 ? 3 : 2) : 0;
      if (shape.kind === "loadV") {
        simdAddr();
        this.usesV128 = true;
        w.byte(OP_PREFIX_0FD).u32(SUB_V128_LOAD).u32(align).u32((instr.addrOffset ?? 0) >>> 0);
        if (dst !== undefined && !defer) w.byte(OP_LOCAL_SET).u32(dst);
      } else {
        const value = this.wIdx(instr.args[2]!) ?? fail("value");
        simdAddr();
        this.g(value);
        this.usesV128 = true;
        w.byte(OP_PREFIX_0FD).u32(SUB_V128_STORE).u32(align).u32((instr.addrOffset ?? 0) >>> 0);
        // The v128 value is a pure local write: no slot zeroing, no element
        // drop (scalar window), only the receiver's owned-tail law below.
      }
      if (owned) {
        this.g(recv);
        w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
        this.bumpCounters(2);
        this.zeroIfHeap(instr.args[0]!);
      }
      return;
    }
    // The extended loads: an 8-byte window sign/zero-extended into the wide
    // lanes. The address is data + idx (a byte index, stride 1); the check
    // bounds the 8-byte window; the memarg hints no alignment.
    if (shape.kind === "loadVext") {
      if (inline.checked) {
        emitWindowBoundsCheck(w, idx, recv, instr.span?.start ?? 0, shape.window, lenL);
      }
      const extSub =
        shape.ext === "8x8_s" ? SUB_V128_LOAD8X8_S
          : shape.ext === "8x8_u" ? SUB_V128_LOAD8X8_U
            : shape.ext === "16x4_s" ? SUB_V128_LOAD16X4_S
              : shape.ext === "16x4_u" ? SUB_V128_LOAD16X4_U
                : shape.ext === "32x2_s" ? SUB_V128_LOAD32X2_S
                  : SUB_V128_LOAD32X2_U;
      // Address: data + idx (a byte index, no scaling) — the same push law
      // as the window address above (hoisted register, constant-index fold,
      // or the plain index-and-add).
      const extAddr = (): void => {
        if (addrL !== undefined) {
          this.g(addrL);
          return;
        }
        if (inline.addrNoIdx === true) {
          if (ptrL !== undefined) {
            this.g(ptrL);
          } else {
            this.g(recv);
            w.byte(OP_I32_LOAD).u32(2).u32(20);
          }
          return;
        }
        if (!skipIdx) {
          const idxUse = this.constAt(instr, instr.args[1]!);
          if (idxUse !== undefined) this.emitConstBytes(idxUse.constInstr);
          else this.g(idx);
        }
        if (ptrL !== undefined) {
          this.g(ptrL);
        } else {
          this.g(recv);
          w.byte(OP_I32_LOAD).u32(2).u32(20);
        }
        w.byte(OP_I32_ADD);
      };
      extAddr();
      this.usesV128 = true;
      w.byte(OP_PREFIX_0FD).u32(extSub).u32(0).u32((instr.addrOffset ?? 0) >>> 0);
      if (dst !== undefined && !defer) w.byte(OP_LOCAL_SET).u32(dst);
      if (owned) {
        this.g(recv);
        w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
        this.bumpCounters(2);
        this.zeroIfHeap(instr.args[0]!);
      }
      return;
    }

    // The typed scalar loads/stores over byte storage: the form's width
    // check, then data + off (a BYTE offset, stride 1 — the same push law
    // as the extended loads' address), then exactly ONE wasm load or store
    // instruction, sign- or zero-extending as the form's name says. The
    // memarg alignment hints the form's natural width — a hint, never a
    // promise: any byte offset is legal and lowers to this same one
    // instruction wherever it lands.
    if (shape.kind === "loadS" || shape.kind === "storeS") {
      if (inline.checked) {
        emitWindowBoundsCheck(w, idx, recv, instr.span?.start ?? 0, scalarMemFormWidth(shape.form), lenL);
      }
      const scalarAddr = (): void => {
        if (addrL !== undefined) {
          this.g(addrL);
          return;
        }
        if (inline.addrNoIdx === true) {
          if (ptrL !== undefined) {
            this.g(ptrL);
          } else {
            this.g(recv);
            w.byte(OP_I32_LOAD).u32(2).u32(20);
          }
          return;
        }
        if (!skipIdx) {
          const idxUse = this.constAt(instr, instr.args[1]!);
          if (idxUse !== undefined) this.emitConstBytes(idxUse.constInstr);
          else this.g(idx);
        }
        if (ptrL !== undefined) {
          this.g(ptrL);
        } else {
          this.g(recv);
          w.byte(OP_I32_LOAD).u32(2).u32(20);
        }
        w.byte(OP_I32_ADD);
      };
      if (shape.kind === "loadS") {
        scalarAddr();
        const [op, align] = SCALAR_LOAD_OF[shape.form];
        w.byte(op).u32(align).u32((instr.addrOffset ?? 0) >>> 0);
        if (dst !== undefined && !defer) w.byte(OP_LOCAL_SET).u32(dst);
      } else {
        const value = this.wIdx(instr.args[2]!) ?? fail("value");
        scalarAddr();
        const byteValUse = this.constAt(instr, instr.args[2]!);
        if (byteValUse !== undefined) this.emitConstBytes(byteValUse.constInstr);
        else if (this.plan.rideValue.has(instr)) for (const member of this.plan.rideValue.get(instr)!) this.emitInstr(member);
        else this.g(value);
        const [op, align] = SCALAR_STORE_OF[shape.form];
        w.byte(op).u32(align).u32((instr.addrOffset ?? 0) >>> 0);
      }
      if (owned) {
        this.g(recv);
        w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
        this.bumpCounters(2);
        this.zeroIfHeap(instr.args[0]!);
      }
      return;
    }

    const addr = (): void => {
      // The strength-reduced register: one read replaces the whole chain.
      if (addrL !== undefined) {
        this.g(addrL);
        return;
      }
      // The static constant-index fold (strength.ts addrNoIdx): the pointer
      // word plus the memarg offset is the whole address, so the index operand
      // and the stride multiply drop out; the load's offset field carries the
      // element (a checked site already read the index for its check above).
      if (inline.addrNoIdx === true) {
        if (ptrL !== undefined) {
          this.g(ptrL);
        } else {
          this.g(recv);
          w.byte(OP_I32_LOAD).u32(2).u32(20);
        }
        return;
      }
      if (!skipIdx) {
        const idxUse = this.constAt(instr, instr.args[1]!);
        if (idxUse !== undefined) this.emitConstBytes(idxUse.constInstr);
        else this.g(idx);
      }
      // Byte slots are one byte wide: the index IS the offset, no scaling.
      if (slot !== undefined && slot.size !== 1) {
        w.byte(OP_I32_CONST).s32(slot.size);
        w.byte(OP_I32_MUL);
      }
      if (ptrL !== undefined) {
        this.g(ptrL);
      } else {
        this.g(recv);
        w.byte(OP_I32_LOAD).u32(2).u32(20);
      }
      w.byte(OP_I32_ADD);
    };
    switch (shape.kind) {
      case "len":
        if (lenL !== undefined) {
          this.g(lenL);
        } else {
          this.g(recv);
          w.byte(OP_I32_LOAD).u32(2).u32(12);
        }
        deferOrSet();
        tail();
        return;
      case "getBytes":
        addr();
        w.byte(OP_I32_LOAD8_U).u32(0).u32((instr.addrOffset ?? 0) >>> 0);
        deferOrSet();
        tail();
        return;
      case "setBytes": {
        // Byte slots are one byte wide and the value is an i32: `i32.store8`
        // keeps exactly its low eight bits, which is the whole write law.
        const value = this.wIdx(instr.args[2]!) ?? fail("value");
        addr();
        const byteValUse = this.constAt(instr, instr.args[2]!);
        if (byteValUse !== undefined) this.emitConstBytes(byteValUse.constInstr);
        // A repositioned value chain (plan.rideValue) re-emits here, after
        // the address push: the store pops [address, value] with the value
        // on top, which is exactly where the chain's tip lands.
        else if (this.plan.rideValue.has(instr)) for (const member of this.plan.rideValue.get(instr)!) this.emitInstr(member);
        else this.g(value);
        w.byte(OP_I32_STORE8).u32(0).u32((instr.addrOffset ?? 0) >>> 0);
        tail();
        return;
      }
      case "get": {
        addr();
        // A shared address register (strength.ts addrOffset): the static
        // delta to this site's own element rides the load's memarg offset.
        // An f32 element lives as its raw bits in the word slot: one f32.load
        // reads the same four bytes the i32.load + reinterpret pair produces,
        // with the same address, alignment and trap boundary.
        if (instr.resultConv === "bitsf32") {
          w.byte(OP_F32_LOAD).u32(2).u32((instr.addrOffset ?? 0) >>> 0);
        } else {
          emitSlotLoad(w, slot!, instr.addrOffset ?? 0);
        }
        if (inline.dup) {
          // Heap element: bump its refcount; the array keeps its own reference.
          w.byte(OP_LOCAL_SET).u32(dst!);
          this.g(dst!);
          w.byte(OP_CALL).u32(rt(FN_RHO_DUP));
          this.bumpCounters(1);
        } else {
          deferOrSet();
        }
        tail();
        return;
      }
      case "set": {
        const value = this.wIdx(instr.args[2]!) ?? fail("value");
        if (inline.flag === 1) {
          // The overwritten heap element dies before the new one lands.
          addr();
          w.byte(OP_I32_LOAD).u32(2).u32((instr.addrOffset ?? 0) >>> 0);
          w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
          this.bumpCounters(2);
        }
        addr();
        const valUse = this.constAt(instr, instr.args[2]!);
        if (valUse !== undefined) this.emitConstBytes(valUse.constInstr);
        // A repositioned value chain (plan.rideValue) re-emits here, after
        // the address push: the store pops [address, value] with the value
        // on top, which is exactly where the chain's tip lands.
        else if (this.plan.rideValue.has(instr)) for (const member of this.plan.rideValue.get(instr)!) this.emitInstr(member);
        else this.g(value);
        if (instr.argConv?.[2] === "f32bits") {
          // An f32 value riding a word slot: one f32.store writes the same
          // four bytes the reinterpret + i32.store pair writes.
          w.byte(OP_F32_STORE).u32(2).u32((instr.addrOffset ?? 0) >>> 0);
        } else {
          emitSlotStore(w, slot!, instr.addrOffset ?? 0);
        }
        this.zeroIfHeap(instr.args[2]!);
        tail();
        return;
      }
      case "push": {
        // The push fast path (see PUSH_INLINE): the capacity check, the store
        // and the length bump happen here; only a FULL array pays the call
        // (the callee keeps the whole grow path). The compare mirrors
        // emitRhoArrayPushBody's `len >= cap` so the slow path fires exactly
        // when the callee would have grown. Both branches load their own
        // header words — a wasm `if` block starts with an EMPTY operand
        // frame, so nothing can be parked across it (and the value must stay
        // in its slot for either branch to read).
        const value = this.wIdx(instr.args[1]!) ?? fail("value");
        this.g(recv);
        w.byte(OP_I32_LOAD).u32(2).u32(12);
        this.g(recv);
        w.byte(OP_I32_LOAD).u32(2).u32(16);
        w.byte(OP_I32_GE_S);
        w.byte(OP_IF).byte(BLOCK_VOID);
        this.depth++;
        this.g(recv);
        this.g(value);
        if (instr.argConv?.[1] === "f32bits") {
          w.byte(OP_I32_REINTERPRET_F32);
        }
        w.byte(OP_CALL).u32(this.funcIndices.get(instr.func) ?? fail("callee"));
        // The slow path is rho_array_push: a growth allocation may happen in
        // there, and the site is where this function caused it.
        this.bumpCounters(0);
        w.byte(OP_ELSE);
        this.g(recv);
        w.byte(OP_I32_LOAD).u32(2).u32(20);
        this.g(recv);
        w.byte(OP_I32_LOAD).u32(2).u32(12);
        if (slot!.size !== 1) {
          w.byte(OP_I32_CONST).s32(slot!.size);
          w.byte(OP_I32_MUL);
        }
        w.byte(OP_I32_ADD);
        this.g(value);
        if (instr.argConv?.[1] === "f32bits") {
          // f32 element on the push fast path: one f32.store writes the same
          // four bits the reinterpret + word store pair writes. (The slow
          // path above keeps its reinterpret: the runtime callee reads the
          // value as an i32 argument.)
          w.byte(OP_F32_STORE).u32(2).u32(0);
        } else {
          emitSlotStore(w, slot!);
        }
        // The length bump: recv pushed twice — once for the load, once parked
        // under it as the store's address operand (straight-line, no control
        // flow between, so the parking validates).
        this.g(recv);
        this.g(recv);
        w.byte(OP_I32_LOAD).u32(2).u32(12);
        w.byte(OP_I32_CONST).s32(1);
        w.byte(OP_I32_ADD);
        w.byte(OP_I32_STORE).u32(2).u32(12);
        w.byte(OP_END);
        this.depth--;
        return;
      }
    }
  }

  /**
   * How many wasm values a call to `name` pushes (the flattened result
   * count): 1 or 0 for every runtime helper, extern and scalar callee, the
   * member count for a value-struct callee. The discarded-result path drops
   * exactly this many operands.
   */
  calleeResultSlots(name: string): number {
    if (this.runtimeWithResult?.has(name)) return 1;
    // The inline-enum lookup flavors answer their real flattened count (the
    // (tag, value) pair — they are deliberately not in `runtimeWithResult`).
    const inlineDef = this.runtimeInlineEnumResults?.get(name);
    if (inlineDef !== undefined) return inlineDef;
    // The group-array helpers answer one wasm value per member (get/pop).
    const groupCount = this.runtimeGroupResults?.get(name);
    if (groupCount !== undefined) return groupCount;
    const fn = this.allFuncs?.get(name);
    if (fn === undefined) return 0;
    if (fn.extern !== undefined) return fn.wasmRet === "none" ? 0 : 1;
    // A value-struct `mut self` method's writeback channel: the extra
    // results (the final self members) ride every answer, a discarded one
    // included — the dropped-operand count must cover them.
    let extra = 0;
    if (fn.extraResult !== undefined) {
      const p = fn.locals[fn.extraResult];
      const members = p !== undefined ? groupTypeMembers(p.type) : undefined;
      if (members !== undefined) extra = members.length;
    }
    return flattenWasmResults(fn.retType).length + extra;
  }

  /**
   * Whether `name` is an extern declaration whose result is a rich boundary
   * value (string, Bytes, Array[byte]): the call sites of such an import
   * check the returned pointer for 0 — the host's allocation-failure report
   * (TRAP_KIND_EXTERN, ir.ts) — and every other extern result crosses
   * unchecked, because a scalar 0 is an ordinary value. The lowerer gives
   * even a discarded rich result a throwaway slot, so the zero-check's tee
   * always has its local.
   */
  isRichExternResult(name: string): boolean {
    const fn = this.allFuncs?.get(name);
    if (fn === undefined || fn.extern === undefined) return false;
    const value =
      fn.retType.kind === "prim" && fn.retType.name === "unit" ? undefined : boundaryAbiValue(fn.retType);
    return value !== undefined && value.kind !== "scalar";
  }

  allFuncs: Map<string, IrFunc> | undefined;
  runtimeWithResult: ReadonlySet<string> | undefined;
  /** The inline-enum lookup helpers' flattened result counts, by name. */
  runtimeInlineEnumResults: ReadonlyMap<string, number> | undefined;
  /** The group-array helpers' flattened result counts (one per member), by name. */
  runtimeGroupResults: ReadonlyMap<string, number> | undefined;
  /** Shape key -> function index of the emitted rho_str_concat_n variants. */
  concatNArities: Map<string, number> | undefined;
  /**
   * Old funcref-table slot -> compacted slot. Set when dead code took table
   * slots with it; `allocClosure` constants rewrite through it so the surviving
   * bodies name the same hoisted bodies at their new slots.
   */
  slotRemap: Map<number, number> | undefined;

  concatNArity(instr: Extract<IrInstr, { k: "concatN" }>): number {
    const idx = this.concatNArities?.get(concatShapeKey(concatShapeKinds(instr)));
    if (idx === undefined) {
      throw new Error(`internal: no rho_str_concat_n body for ${instr.pieces.length} pieces`);
    }
    return idx;
  }
};
}
