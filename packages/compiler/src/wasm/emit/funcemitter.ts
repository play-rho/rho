// FuncEmitter's state core — fields, constructor and the shared emit helpers. The fragment contract is a type-only interface merged into the class, so any fragment calls any other through `this`.

import { BLOCK_VOID, OP_BLOCK, OP_BR, OP_BR_IF, OP_BR_TABLE, OP_CALL, OP_ELSE, OP_END, OP_F32_CONST, OP_F32_REINTERPRET_I32, OP_F64_CONST, OP_F64_REINTERPRET_I64, OP_GLOBAL_GET, OP_GLOBAL_SET, OP_I32_ADD, OP_I32_AND, OP_I32_CONST, OP_I32_EQZ, OP_I32_GE_U, OP_I32_GT_U, OP_I32_LOAD, OP_I32_NE, OP_I32_REINTERPRET_F32, OP_I32_SHL, OP_I32_SHR_U, OP_I32_STORE, OP_I32_SUB, OP_I32_WRAP_I64, OP_I64_CONST, OP_I64_EXTEND_I32_U, OP_I64_REINTERPRET_F64, OP_IF, OP_LOCAL_GET, OP_LOCAL_SET, OP_LOOP, loadOp, storeOp } from "./ops.js";
import { ByteWriter, encodeLocals, valTypeByte } from "../encoder.js";
import { DebugStepLocal, IrFunc, IrInstr, PANIC_HOOK_IN, TRACE_STACK_COUNT, TRAP_KIND_NONE, TRAP_KIND_STACK, TRAP_RECORD_ADDR } from "../../ir.js";
import { EmitStep } from "./reach.js";
import { FN_RHO_DROP, FN_RHO_DUP, FN_RHO_TRACE_PUSH, FN_RHO_TRAP } from "./ordinals.js";
import { FnPlan, InlineAccess } from "./plan.js";
import { BOUNDARY_SAVE_DEPTH, BOUNDARY_SAVE_SLOTS, BOUNDARY_SAVE_STACK, ENTRY_SAVED_STACK, GLOBAL_LIVE_OBJECTS, GLOBAL_STACK_BYTES } from "./layout.js";
import { TRAP_ENTRY_LIVE } from "../../ir.js";
import { TypeTable } from "./typetable.js";
import { EnumType, WasmVal, groupTypeMembers, guardedRowFieldSites, guardedRowGuardSites, inlineEnumGuardSlots, isGuardedInlineEnum, isGuardedSpanRowType } from "../../types.js";
import { boundaryRegionEmit, covEmitBase, debugStepEmit, hookEmit, rt, setSmSiteMark, smEmit, stackEmit, traceEmit, traceNamesEmit, unwindEmit } from "./state.js";

export class FuncEmitter {
  readonly fn: IrFunc;
  readonly funcIndices: Map<string, number>;
  /** Shared type table, for call_indirect signature indices. */
  readonly types: TypeTable;
  readonly wasmLocalOf = new Map<number, number>();
  /** The declared local slots' valtype bytes (the scan reads them). */
  readonly localTypes: number[] = [];
  /**
   * True once the body wrote a v128 local slot or any `0xFD`-prefixed
   * (SIMD) opcode — the emitter's record that the module needs the `simd`
   * wasm feature, read after the code section is built to decide whether
   * the `rho_abi` section records it (see `recordedWasmFeatures`).
   */
  usesV128 = false;
  /**
   * True once the body emitted a `return_call` / `return_call_indirect`
   * opcode — the emitter's record that the module needs the `tail-call`
   * wasm feature, read after the code section is built to decide whether
   * the `rho_abi` section records it (the per-byte tier law, like
   * `usesV128`'s simd mark; see `recordedWasmFeatures`).
   */
  usesReturnCall = false;
  /**
   * True once the body emitted inside a `try_table` wrapper (an unwind
   * build only) — the emitter's per-byte mark the `rho_abi`
   * section's feature recording reads (the `exception-handling` tier, like
   * `usesReturnCall`'s tail-call mark). The fixed runtime's wrapped bodies
   * are counted beside this in module.ts.
   */
  usesTryTable = false;
  /** The wrapper's first scratch local (an instance-entry boundary in an unwind build only). */
  padScratchBase: number | undefined = undefined;
  readonly w = new ByteWriter();
  /** Current control-block depth relative to the function body. */
  depth = 0;
  /** Stack of enclosing while-loops recording block depths for break/continue. */
  readonly loops: { breakDepth: number; continueDepth: number }[] = [];
  /** Enclosing `blockScope` regions, as block depths, for `leaveBlock`. */
  readonly scopes: number[] = [];
  /** The function's inline-access decisions and cleanup pairs. */
  readonly plan: FnPlan;
  /** True for every export entry — `main` and each root-module `pub fn`
   * export: the prologue clears any pending trap record. The entry law
   * (spec/abi.md chapter 3): a clean call after a trap clears the record at
   * its door, so the host reads the pair (trapState / rho_trap) after the
   * trap and BEFORE the recovery entry, and no stale record survives into a
   * clean call. Within a call the record is write-on-trap; the boundary
   * plumbing (`rho_abi_alloc`, `rho_abi_alloc_obj`, `rho_abi_free`,
   * `rho_abi_reset`) is not in the entry set and leaves the record alone.
   * A run shape that never re-enters an entry after a trap — the CLI's
   * worker pool, one call per instance — compiles the reset out
   * (`EmitOptions.trapRecordReset: false`): the record's cells are global
   * across the pool's shared memory, and the reset is pure erase-hazard
   * there. The panic hook's re-arm rides this same block; a pool run's
   * single call per instance never meets a disarmed hook a prior call left
   * behind, so the skip is safe in exactly the shapes the option names. */
  readonly resetTrapRecord: boolean;
  /**
   * True for the instance entries — `main` and every root-module `pub fn`
   * export, the same set resetStackBytes/resetTraceCount follow: the
   * prologue records `g_live_objects` into the TRAP_ENTRY_LIVE word, so
   * after a trap `__rho_trap_leaked()` answers the trapped call's surviving
   * allocations (the difference against the entry the host crossed). The
   * write is unconditional because a prologue cannot tell a host entry from
   * an internal call — when one exported fn calls another as ordinary code
   * the window restarts at the inner entry, which keeps the answer exact
   * for every host-initiated call and never overstates the leak.
   */
  readonly recordsEntryLive: boolean;
  /**
   * True when the stack-budget check is on and this function's prologue
   * RESETS g_stack to 0 before charging its own frame: `main` and every
   * root-module `pub fn` export (instance entries — globals persist across
   * calls, so a prior trapped call's never-discharged frames must not
   * poison re-entry). The reset is unconditional because a prologue cannot
   * tell a host entry from an internal call; see `EmitOptions.stackBudget`.
   */
  readonly resetStackBytes: boolean;
  /**
   * True in a debug build (the shadow call stack on) when this function's
   * prologue RESETS the trace entry count to 0 before its body runs: `main`
   * and every root-module `pub fn` export — the same instance entries that
   * reset g_stack, for the same reason (globals persist across calls, so a
   * prior trapped call's never-popped entries must not poison re-entry).
   * A reset function's own return paths never pop (its invocation entered
   * through no pushed entry); every other function's return paths pop the
   * innermost entry, guarded so a count already reset to 0 by an exported
   * callee cannot drive the count negative — the same restart law the
   * budget's reset documents, minus its underflow.
   */
  readonly resetTraceCount: boolean;
  /**
   * The pool address and byte length of this function's own name in a debug
   * build — the words every call site in this function pushes as the entry's
   * caller-name pair (the frame an entry describes was executing THIS
   * function). Undefined when the build carries no trace (release) or the
   * lowering left no name (none does: every FuncEmitter-emitted
   * function is lowered, and the lowering interns every lowered name).
   */
  readonly traceName: { ptr: number; len: number } | undefined;
  /**
   * The function's frame slots in 8-byte units — every parameter slot (value
   * structs flatten) plus every declared local slot, a v128 slot weighing two
   * units (16 bytes) and everything else one. Combined with the emitted
   * body's peak operand-stack depth (measured from the bytes after emission)
   * this is the `8 × (locals + peak depth)` half of the frame size the
   * budget check charges; `FRAME_FIXED_OVERHEAD_BYTES` adds the engine's
   * share. Set in the constructor; read by the code-section loop.
   */
  readonly frameSlotUnits: number;
  /**
   * The count of assigned wasm local indices (params, then declared locals;
   * a v128 local takes one index). The unwind boundary appends its payload
   * scratch AFTER these — an index-space base, not the frame's byte-unit
   * count (`frameSlotUnits`, which weighs a v128 slot as two units).
   */
  readonly wasmLocalCount: number;
  /**
   * This body's source-map sites, in byte order: `at` is the site's offset
   * RELATIVE TO THE BODY'S FIRST BYTE (the locals declaration), `src` the
   * composite source offset the site maps to. Populated while emitting —
   * every span-carrying instruction, every statement-boundary stamp
   * (`smStmt`), the function's entry, and every hand-emitted trap call the
   * checked-operation paths write (their collector is `smSiteMark`) — and
   * read by `emitWasm` after the code section's layout is known, when the
   * relative offsets become module byte offsets (the source map's generated
   * columns). Empty on every non-source-map build: nothing records into it.
   */
  readonly mapSites: { at: number; src: number }[] = [];
  /** Byte offsets of the frameBytes placeholders this emitter wrote. */
  readonly frameBytePatchOffsets: number[] = [];
  /**
   * The run-report counter context (`EmitOptions.counters`): the table's
   * base address, this function's ordinal in it, and the absolute indices
   * of the allocating runtime helpers. Undefined in a build without the
   * instrumentation, which is every build but an instrumented run.
   */
  readonly counters: { base: number; ordinal: number; allocating: ReadonlySet<number> } | undefined;

  constructor(
    fn: IrFunc,
    funcIndices: Map<string, number>,
    types: TypeTable,
    plan: FnPlan,
    resetTrapRecord = false,
    counters?: { base: number; ordinal: number; allocating: ReadonlySet<number> },
    recordsEntryLive = false,
  ) {
    this.fn = fn;
    this.funcIndices = funcIndices;
    this.types = types;
    this.plan = plan;
    this.resetTrapRecord = resetTrapRecord;
    this.recordsEntryLive = recordsEntryLive;
    this.counters = counters;
    this.resetStackBytes = stackEmit.on && (fn.name === "main" || fn.exported === true);
    this.resetTraceCount = traceEmit && (fn.name === "main" || fn.exported === true);
    this.traceName = traceEmit ? traceNamesEmit?.get(fn.name) : undefined;

    // Assign Wasm local indices: params first (skipping unit params), then
    // non-param locals. A VALUE STRUCT local (an inline group) takes ONE
    // wasm slot per scalar member, consecutive in `valueStructMembers`
    // order — the order every group instruction, call operand and
    // parameter-ABI entry uses; `wasmLocalOf` records the member 0 slot and
    // the group instructions address member k at base + k. An empty value
    // struct (wasm "none") takes zero slots, like unit.
    let nextIdx = 0;
    let frameUnits = 0;
    for (const p of fn.params) {
      if (p.wasm === "none") continue;
      // A GROUP-typed param (a value struct, or an inline enum) rides the
      // signature flattened (the function-section builder spells one entry
      // per member) — the members occupy consecutive slots but are NOT
      // re-declared in the locals section.
      const pMembers = groupTypeMembers(p.type);
      if (pMembers !== undefined) {
        this.wasmLocalOf.set(p.index, nextIdx);
        for (const m of pMembers) {
          frameUnits += m.wasm === "v128" ? 2 : 1;
          nextIdx++;
        }
        continue;
      }
      this.wasmLocalOf.set(p.index, nextIdx++);
      frameUnits += p.wasm === "v128" ? 2 : 1;
    }
    for (const l of fn.locals) {
      if (l.isParam) continue;
      if (l.wasm === "none") continue;
      const members = groupTypeMembers(l.type);
      if (members !== undefined) {
        this.wasmLocalOf.set(l.index, nextIdx);
        for (const m of members) {
          this.localTypes.push(valTypeByte(m.wasm));
          if (m.wasm === "v128") this.usesV128 = true;
          frameUnits += m.wasm === "v128" ? 2 : 1;
          nextIdx++;
        }
        continue;
      }
      this.wasmLocalOf.set(l.index, nextIdx++);
      this.localTypes.push(valTypeByte(l.wasm));
      if (l.wasm === "v128") this.usesV128 = true;
      frameUnits += l.wasm === "v128" ? 2 : 1;
    }
    this.frameSlotUnits = frameUnits;
    // The next unassigned wasm local index: every param and declared local
    // took one index (a v128 slot weighs two frame units but ONE index).
    // The unwind boundary's scratch locals start here — an index-space
    // count, never the frame's byte-unit count (see fe-unwind.ts).
    this.wasmLocalCount = nextIdx;
  }

  wIdx(irLocalIndex: number): number | undefined {
    return this.wasmLocalOf.get(irLocalIndex);
  }

  /**
   * One width-mismatch word cast, from the slot word just pushed to the
   * consumer's own declared type: float pairs bit-reinterpret, integer
   * pairs wrap (an i32 word out of an i64-declared slot) or zero-extend
   * (an i32 word into an i64-declared slot) — both bit-preserving for the
   * word itself, the extra lane only pads. Same-width words emit nothing.
   *
   * The CROSS-SIZE pairs ride the bit route through the declared slot's
   * own width class: an i32 word into an f64-declared slot stores its bits
   * zero-extended through i64 (extend + reinterpret), an f32 word into an
   * i64 slot rides reinterpret + extend, the float float pairs pass
   * through the integer class — every route bit-preserving, so a
   * narrower-variant word stores bit-exact into the widest variant's
   * declared slot and reads back the same bits (no float convert sits on
   * the path: an engine may canonicalize a NaN through convert/demote,
   * and the copy law's round trip is a bit law). The word positions never
   * move — only the carrying width widens.
   */
  emitWidthCast(srcW: WasmVal | undefined, dstW: WasmVal): void {
    if (srcW === undefined || srcW === dstW) return;
    if (dstW === "i32" && srcW === "f32") this.w.byte(OP_I32_REINTERPRET_F32);
    else if (dstW === "f32" && srcW === "i32") this.w.byte(OP_F32_REINTERPRET_I32);
    else if (dstW === "i64" && srcW === "f64") this.w.byte(OP_I64_REINTERPRET_F64);
    else if (dstW === "f64" && srcW === "i64") this.w.byte(OP_F64_REINTERPRET_I64);
    else if (dstW === "i32" && srcW === "i64") this.w.byte(OP_I32_WRAP_I64);
    else if (dstW === "i64" && srcW === "i32") this.w.byte(OP_I64_EXTEND_I32_U);
    else if (dstW === "f64" && srcW === "i32") {
      this.w.byte(OP_I64_EXTEND_I32_U);
      this.w.byte(OP_F64_REINTERPRET_I64);
    } else if (dstW === "i32" && srcW === "f64") {
      this.w.byte(OP_I64_REINTERPRET_F64);
      this.w.byte(OP_I32_WRAP_I64);
    } else if (dstW === "i64" && srcW === "f32") {
      this.w.byte(OP_I32_REINTERPRET_F32);
      this.w.byte(OP_I64_EXTEND_I32_U);
    } else if (dstW === "f32" && srcW === "i64") {
      this.w.byte(OP_I32_WRAP_I64);
      this.w.byte(OP_F32_REINTERPRET_I32);
    } else if (dstW === "f64" && srcW === "f32") {
      this.w.byte(OP_I32_REINTERPRET_F32);
      this.w.byte(OP_I64_EXTEND_I32_U);
      this.w.byte(OP_F64_REINTERPRET_I64);
    } else if (dstW === "f32" && srcW === "f64") {
      this.w.byte(OP_I64_REINTERPRET_F64);
      this.w.byte(OP_I32_WRAP_I64);
      this.w.byte(OP_F32_REINTERPRET_I32);
    }
  }

  isHeap(irLocalIndex: number): boolean {
    return this.fn.locals[irLocalIndex]?.heap === true;
  }

  /**
   * One run-report counter increment (`EmitOptions.counters`): a balanced
   * load-add-store over this function's word for `kind` — 0 allocations,
   * 1 dups, 2 drops — leaving the operand stack exactly as it found it, so
   * a bump can sit directly after any call site (a result the call left on
   * the stack stays put underneath). No-op in a build without the
   * instrumentation; the sites are the function's own RC traffic and
   * allocations — the IR-level dup/drop instructions, the object
   * constructions, the inlined element-access sites, and the calls to
   * allocating runtime helpers (`allocatingHelpers`).
   */
  bumpCounters(kind: 0 | 1 | 2): void {
    if (this.counters === undefined) return;
    const w = this.w;
    const addr = this.counters.base + this.counters.ordinal * 12 + kind * 4;
    // Address twice: the load consumes one copy, the store pops the other
    // under the incremented value — net zero on the operand stack.
    w.byte(OP_I32_CONST).s32(addr);
    w.byte(OP_I32_CONST).s32(addr);
    w.byte(OP_I32_LOAD).u32(2).u32(0);
    w.byte(OP_I32_CONST).s32(1);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_STORE).u32(2).u32(0);
  }

  /**
   * The tag-GUARDED word op (dupGuarded/dropGuarded): expand `rho_dup`/
   * `rho_drop` of a guarded inline enum's handle word under the element
   * tag's variant guard — `(mask >> tag) & 1` picks the variants whose
   * payload slot carries a heap pointer; the other variants' word is raw
   * scalar bits the RC pair must never touch.
   *
   * The WHOLE-GROUP form (drop, or a dup with `src` absent) walks every
   * guard slot of the group local's own layout: the tag word is member 0
   * (the local's base slot), each guarded word rides its member slot. The
   * word's valtype is the MEMBER's declared width — the slot's first fill's
   * own type (`groupTypeMembers`, the one member-width source) — so an
   * f64-filled slot's local is an f64 local even when the guarded variant
   * stores a handle, and the read bit-routes through `emitWidthCast`.
   * (`g.wide` names the MEMORY slot's 8-byte class, never the local's
   * valtype — the memory walkers spell their own i64 loads.) The drop
   * zeroes the word after the release, so a later variant's scalar write
   * never looks like a stale pointer.
   *
   * The MEMBER form (a dup with `src` and `member` present — the groupGet
   * twin) reads the tag from the SOURCE group's base slot and bumps the
   * freshly loaded word sitting in `reg` at that local's own declared
   * valtype (the member read reinterprets to the destination slot's width).
   *
   * The ROW form names a VALUE STRUCT local whose layout reaches a guarded
   * enum (`guardedRowGuardSites` — the sites in row-member space): the
   * whole-slot forms walk every embedded site (tag at the embedding's span
   * start, word at the guard's member offset), and the drop's `member`
   * field narrows the walk to the ONE field span it names (the member
   * overwrite's pre-release — the row's other members' words stay
   * untouched).
   */
  emitGuardedWordOp(
    w: ByteWriter,
    instr: Extract<IrInstr, { k: "dupGuarded" }> | Extract<IrInstr, { k: "dropGuarded" }>,
    dup: boolean,
  ): void {
    const member = instr.k === "dupGuarded" ? instr.member : (instr.k === "dropGuarded" ? instr.member : undefined);
    const srcIndex = instr.k === "dupGuarded" ? instr.src : undefined;
    const groupLocal = instr.k === "dropGuarded" ? instr.local : (srcIndex === undefined ? instr.reg : srcIndex);
    const l = this.fn.locals[groupLocal];
    if (l === undefined) return;
    const base = this.wIdx(groupLocal);
    if (base === undefined) return;
    const bump = dup ? 1 : 2;

    // The ROW form: a value struct local whose words embed guarded handles.
    if (l.type.kind === "struct") {
      if (!isGuardedSpanRowType(l.type)) return;
      const members = groupTypeMembers(l.type);
      // The member field narrows to one field's span (the overwrite's
      // pre-release); the whole form walks every embedded site.
      const sites =
        instr.k === "dropGuarded" && member !== undefined
          ? guardedRowFieldSites(l.type, member)
          : guardedRowGuardSites(l.type);
      for (const site of sites) {
        const tagSlot = base + site.tagIdx;
        const wordSlot = base + site.wordIdx;
        const wordW = members?.[site.wordIdx]?.wasm ?? "i32";
        // (if ((mask >> tag) & 1) ... end) — the drop walk's own guard.
        w.byte(OP_I32_CONST).s32(site.mask);
        w.byte(OP_LOCAL_GET).u32(tagSlot);
        w.byte(OP_I32_SHR_U);
        w.byte(OP_I32_CONST).s32(1);
        w.byte(OP_I32_AND);
        w.byte(OP_IF).byte(BLOCK_VOID);
        if (dup) {
          w.byte(OP_LOCAL_GET).u32(wordSlot);
          this.emitWidthCast(wordW, "i32");
          w.byte(OP_CALL).u32(rt(FN_RHO_DUP));
        } else {
          w.byte(OP_LOCAL_GET).u32(wordSlot);
          this.emitWidthCast(wordW, "i32");
          w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
          // Zero the word in its own valtype so the released pointer cannot
          // survive as a stale handle the next variant misreads.
          switch (wordW) {
            case "i64":
              w.byte(OP_I64_CONST).s64(0n);
              w.byte(OP_LOCAL_SET).u32(wordSlot);
              break;
            case "f64":
              w.byte(OP_F64_CONST).f64(0);
              w.byte(OP_LOCAL_SET).u32(wordSlot);
              break;
            case "f32":
              w.byte(OP_F32_CONST).f32(0);
              w.byte(OP_LOCAL_SET).u32(wordSlot);
              break;
            default:
              w.byte(OP_I32_CONST).s32(0);
              w.byte(OP_LOCAL_SET).u32(wordSlot);
              break;
          }
        }
        w.byte(OP_END);
        this.bumpCounters(bump as 0 | 1 | 2);
      }
      return;
    }

    if (!isGuardedInlineEnum(l.type)) return;
    const guards = inlineEnumGuardSlots((l.type as EnumType).def);
    const members = groupTypeMembers(l.type);
    const tagSlot = base; // member 0: the variant tag word
    for (const g of guards) {
      if (member !== undefined && g.member !== member) continue;
      // (if ((mask >> tag) & 1) ... end) — mask is the def's variant set.
      // The mask pushes FIRST: i32.shr_u's shift count is the stack top, so
      // the operand order is mask, then the tag word (the drop walk's own
      // guarded arms push the same order — funcemitter and the walk must
      // spell one guard).
      w.byte(OP_I32_CONST).s32(g.mask);
      w.byte(OP_LOCAL_GET).u32(tagSlot);
      w.byte(OP_I32_SHR_U);
      w.byte(OP_I32_CONST).s32(1);
      w.byte(OP_I32_AND);
      w.byte(OP_IF).byte(BLOCK_VOID);
      if (dup) {
        if (srcIndex === undefined) {
          // Whole-group form: bump the copy's own member word.
          const wordSlot = base + g.member;
          const wordW = members?.[g.member]?.wasm ?? "i32";
          w.byte(OP_LOCAL_GET).u32(wordSlot);
          this.emitWidthCast(wordW, "i32");
          w.byte(OP_CALL).u32(rt(FN_RHO_DUP));
        } else {
          // Member form: bump the freshly loaded word in `reg`.
          const dupInstr = instr.k === "dupGuarded" ? instr : undefined;
          const regIdx = dupInstr !== undefined ? this.wIdx(dupInstr.reg) : undefined;
          const regW0 = dupInstr !== undefined ? this.fn.locals[dupInstr.reg]?.wasm : undefined;
          const regW = regW0 === "none" || regW0 === undefined ? "i32" : regW0;
          if (regIdx !== undefined) {
            w.byte(OP_LOCAL_GET).u32(regIdx);
            this.emitWidthCast(regW, "i32");
            w.byte(OP_CALL).u32(rt(FN_RHO_DUP));
          }
        }
      } else {
        const wordSlot = base + g.member;
        const wordW = members?.[g.member]?.wasm ?? "i32";
        w.byte(OP_LOCAL_GET).u32(wordSlot);
        this.emitWidthCast(wordW, "i32");
        w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
        // Zero the word in its own valtype so the released pointer cannot
        // survive as a stale handle the next variant misreads.
        switch (wordW) {
          case "i64":
            w.byte(OP_I64_CONST).s64(0n);
            w.byte(OP_LOCAL_SET).u32(wordSlot);
            break;
          case "f64":
            w.byte(OP_F64_CONST).f64(0);
            w.byte(OP_LOCAL_SET).u32(wordSlot);
            break;
          case "f32":
            w.byte(OP_F32_CONST).f32(0);
            w.byte(OP_LOCAL_SET).u32(wordSlot);
            break;
          default:
            w.byte(OP_I32_CONST).s32(0);
            w.byte(OP_LOCAL_SET).u32(wordSlot);
            break;
        }
      }
      w.byte(OP_END);
      this.bumpCounters(bump as 0 | 1 | 2);
    }
  }

  /**
   * One coverage counter increment (`EmitOptions.coverage`, the `covSlot`
   * stamp the lowering left at a statement boundary): the same balanced
   * load-add-store `bumpCounters` uses, against the statement slot's word
   * in the counter region — leaving the operand stack exactly as it found
   * it, so the bump sits directly at the boundary whatever the statement's
   * own code does around it. No import and no host callback ride the bump:
   * the whole per-statement cost is these three instructions. No-op in a
   * build without the instrumentation.
   */
  bumpCoverage(slot: number): void {
    if (covEmitBase < 0) return;
    const w = this.w;
    const addr = covEmitBase + slot * 4;
    w.byte(OP_I32_CONST).s32(addr);
    w.byte(OP_I32_CONST).s32(addr);
    w.byte(OP_I32_LOAD).u32(2).u32(0);
    w.byte(OP_I32_CONST).s32(1);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_STORE).u32(2).u32(0);
  }

  /**
   * The scalar members of a value-struct IR local (its group): wasm width
   * plus the group-relative byte offset each member occupies when the group
   * is embedded in a heap object. Undefined for anything that is not a
   * group. This is the ONLY source of member widths in this emitter — the
   * placeholder `wasmOf(group) === "i32"` is never trusted. NOTE the two
   * indexings: as LOCAL SLOTS a group's member k lives at `base + k` (the
   * constructor assigns consecutive slots); as MEMORY a member k lives at
   * `offset + m.offset` (alignment may skip bytes, e.g. an i64 member).
   */
  groupMembers(irLocalIndex: number): { wasm: WasmVal; offset: number; size: number }[] | undefined {
    const l = this.fn.locals[irLocalIndex];
    if (l === undefined) return undefined;
    // A group is a value struct (its member list), or an inline enum (its
    // tag word followed by the payload words) — one member order for both.
    return groupTypeMembers(l.type);
  }

  /**
   * The instruction's result store, skipped when the cleanup plan defers it:
   * the value stays on the operand stack for the paired consumer instead of
   * round-tripping through the local.
   */
  endDst(instr: IrInstr, dst: number | undefined): void {
    if (dst !== undefined && !this.plan.deferSet.has(instr)) {
      this.w.byte(OP_LOCAL_SET).u32(dst);
    }
  }

  /**
   * The wasm locals whose pushes this instruction skips: a folded operand's
   * value already sits on the operand stack (its producer skipped the
   * `local.set`). The planner only pairs operands whose slots exist and whose
   * cases always emit, so a skipped push is always exactly compensated by the
   * producer's un-set.
   */
  folds(instr: IrInstr): { first: number; second: number } {
    const out = { first: -1, second: -1 };
    const entries = this.plan.skipGet.get(instr);
    if (entries !== undefined) {
      for (const entry of entries) {
        const idx = this.wIdx(entry.local) ?? -1;
        if (entry.second) out.second = idx;
        else out.first = idx;
      }
    }
    return out;
  }

  /**
   * The const-at-use entry for one operand local of `instr`, if the plan
   * inlined a constant there (its bytes emit at the operand site instead of
   * the `local.get`).
   */
  constAt(instr: IrInstr, irLocal: number): { second: boolean; constInstr: Extract<IrInstr, { k: "const" }> } | undefined {
    const entries = this.plan.constUse.get(instr);
    if (entries === undefined) return undefined;
    return entries.find((entry) => entry.local === irLocal);
  }

  /** Emit a constant instruction's value bytes (no `local.set` tail). */
  emitConstBytes(instr: Extract<IrInstr, { k: "const" }>): void {
    switch (instr.wasm) {
      case "i32":
        this.w.byte(OP_I32_CONST).s32(Number(instr.value));
        break;
      case "i64":
        this.w.byte(OP_I64_CONST).s64(typeof instr.value === "bigint" ? instr.value : BigInt(instr.value));
        break;
      case "f32":
        this.w.byte(OP_F32_CONST).f32(Number(instr.value));
        break;
      case "f64":
        this.w.byte(OP_F64_CONST).f64(Number(instr.value));
        break;
    }
  }

  /**
   * One scalar operand push, in the plan's order of precedence: an inlined
   * const-at-use entry emits the constant's bytes; a folded pair's operand is
   * already on the operand stack (nothing pushes); anything else is the
   * plain `local.get`. The slot map routes the IR local to its wasm slot, so
   * a value struct's members read through their own slots as always.
   */
  pushOperand(instr: IrInstr, irLocal: number, second: boolean): void {
    const slot = this.wIdx(irLocal);
    if (slot === undefined) return;
    const use = this.constAt(instr, irLocal);
    if (use !== undefined) {
      this.emitConstBytes(use.constInstr);
      return;
    }
    if (this.folds(instr)[second ? "second" : "first"] !== slot) this.g(slot);
  }

  zeroIfHeap(irLocalIndex: number): void {
    if (!this.isHeap(irLocalIndex)) return;
    const idx = this.wIdx(irLocalIndex);
    if (idx === undefined) return;
    this.w.byte(OP_I32_CONST).s32(0);
    this.w.byte(OP_LOCAL_SET).u32(idx);
  }

  /**
   * One source-map mapping: `src` (the composite source offset the site
   * carries) at this body's CURRENT byte offset. Records only in a
   * source-map build; the offsets stay body-relative until `emitWasm` adds
   * each kept body's module start. Consecutive marks at one offset are the
   * builder's dedupe problem, not this method's — the sites arrive in byte
   * order because bytes only ever grow.
   */
  markSource(src: number): void {
    if (!smEmit) return;
    this.mapSites.push({ at: this.w.length, src });
  }

  emit(): Uint8Array {
    // The body's source-map collector: the hand-emitted checked-operation
    // paths (traps.ts's bounds/window/division/overflow writes, the optional
    // extern's guard) call `smSiteMark` right before their `__rho_trap` call
    // byte with the site offset the record carries — the map pins the
    // trapping line at the exact call site. Installed only in a source-map
    // build, and only for the body's own emission (the runtime helpers and
    // the `_start` wrapper emit outside this class and keep `undefined`).
    if (smEmit) {
      setSmSiteMark((src) => this.markSource(src));
    }
    this.w.raw(encodeLocals(this.localTypes));
    if (smEmit && this.fn.declSpan !== undefined) {
      // The function's entry: the first body byte after the locals
      // declaration — the instruction a debugger steps into — maps to the
      // declaration's own line. A closure body (no declaration span) maps
      // only its statements and call sites.
      this.markSource(this.fn.declSpan.start);
    }
    if (this.resetTrapRecord) {
      // The entry law (see resetTrapRecord): this export entry clears any
      // trap record a previous call left pending — a host that re-runs main
      // or makes its recovery pub-fn call after a trap never reports a
      // stale one, and the pair it read before this entry stays what the
      // trap wrote.
      this.w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR).byte(OP_I32_CONST).s32(TRAP_KIND_NONE).byte(OP_I32_STORE).u32(2).u32(0);
      if (hookEmit) {
        // The panic hook's re-entry flag rides the same reset: a trap inside
        // a hook left it set when its run ended, and this entry re-arms the
        // hook — the next trap fires it again. One store, hook modules only
        // (every other build's bytes are unchanged).
        this.w.byte(OP_I32_CONST).s32(PANIC_HOOK_IN).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
      }
    }
    if (this.recordsEntryLive) {
      // The trap law's entry recording (see recordsEntryLive): the export
      // boundary snapshots g_live_objects into the fixed entry word, and
      // `__rho_trap_leaked()` answers the difference after a trap. One
      // store, straight-line, ahead of every allocating instruction.
      this.w.byte(OP_I32_CONST).s32(TRAP_ENTRY_LIVE).byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS).byte(OP_I32_STORE).u32(2).u32(0);
    }
    if (this.resetTraceCount) {
      // The instance-entry reset (see resetTraceCount): a prior trapped
      // call's entries were never popped — the trap unwound without running
      // any return path — so the count starts this entry from 0. The
      // reservation (base and capacity cells) is kept; only the count
      // restarts.
      this.w.byte(OP_I32_CONST).s32(TRACE_STACK_COUNT).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
    }
    if (stackEmit.on) {
      if (this.resetStackBytes && boundaryRegionEmit >= 0) {
        // The entry-context save (the nested-entry law, spec/abi.md chapter
        // 3): an entry that finds live outer frames saves the running
        // context — `g_stack` and, in the same pairs layout, the trap law's
        // entry-live baseline — on the boundary region's save stack, then
        // restarts the counter at 0 for its own frame. The outer frame's
        // charge survives the nested entry; every return path of THIS
        // function restores what it saved (`popStackBytes`'s tail). The
        // trap helper zeroes both the counter and the depth before the
        // engine unwinds, so a post-trap entry never saves a stale pair —
        // the state it finds is 0, exactly the pre-slice law's assumption.
        // A 65th nested entry (recursion through host callbacks) has no
        // slot to save into and traps with the kind-4 record naming the
        // depth (index) against the bound (length) — the re-entrancy bound
        // is part of the entry law, not a silent wrap.
        this.w.byte(OP_I32_CONST).s32(boundaryRegionEmit + BOUNDARY_SAVE_DEPTH).byte(OP_I32_LOAD).u32(2).u32(0);
        this.w.byte(OP_I32_CONST).s32(BOUNDARY_SAVE_SLOTS);
        this.w.byte(OP_I32_GE_U);
        this.w.byte(OP_IF).byte(BLOCK_VOID);
        this.w.byte(OP_I32_CONST).s32(TRAP_KIND_STACK);
        this.w.byte(OP_I32_CONST).s32(boundaryRegionEmit + BOUNDARY_SAVE_DEPTH).byte(OP_I32_LOAD).u32(2).u32(0);
        this.w.byte(OP_I32_CONST).s32(BOUNDARY_SAVE_SLOTS);
        this.w.byte(OP_I32_CONST).s32(this.fn.declSpan?.start ?? 0);
        this.w.byte(OP_I32_CONST).s32(0);
        this.w.byte(OP_I32_CONST).s32(0);
        this.w.byte(OP_CALL).u32(rt(FN_RHO_TRAP));
        this.w.byte(OP_END);
        // save g_stack at entry depth*8
        this.w.byte(OP_I32_CONST).s32(boundaryRegionEmit + BOUNDARY_SAVE_STACK);
        this.w.byte(OP_I32_CONST).s32(boundaryRegionEmit + BOUNDARY_SAVE_DEPTH).byte(OP_I32_LOAD).u32(2).u32(0);
        this.w.byte(OP_I32_CONST).s32(3);
        this.w.byte(OP_I32_SHL);
        this.w.byte(OP_I32_ADD);
        this.w.byte(OP_GLOBAL_GET).u32(GLOBAL_STACK_BYTES);
        this.w.byte(OP_I32_STORE).u32(2).u32(0);
        if (this.recordsEntryLive) {
          // save TRAP_ENTRY_LIVE at depth*8+4 (the pairs layout)
          this.w.byte(OP_I32_CONST).s32(boundaryRegionEmit + BOUNDARY_SAVE_STACK);
          this.w.byte(OP_I32_CONST).s32(boundaryRegionEmit + BOUNDARY_SAVE_DEPTH).byte(OP_I32_LOAD).u32(2).u32(0);
          this.w.byte(OP_I32_CONST).s32(3);
          this.w.byte(OP_I32_SHL);
          this.w.byte(OP_I32_ADD);
          this.w.byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS);
          this.w.byte(OP_I32_STORE).u32(2).u32(4);
        }
        // depth += 1
        this.w.byte(OP_I32_CONST).s32(boundaryRegionEmit + BOUNDARY_SAVE_DEPTH);
        this.w.byte(OP_I32_CONST).s32(boundaryRegionEmit + BOUNDARY_SAVE_DEPTH).byte(OP_I32_LOAD).u32(2).u32(0);
        this.w.byte(OP_I32_CONST).s32(1);
        this.w.byte(OP_I32_ADD);
        this.w.byte(OP_I32_STORE).u32(2).u32(0);
        this.w.byte(OP_I32_CONST).s32(0).byte(OP_GLOBAL_SET).u32(GLOBAL_STACK_BYTES);
      } else if (this.resetStackBytes) {
        // The instance-entry reset (see resetStackBytes): a trap unwinds the
        // whole wasm stack without running any return path, so the counter
        // would stay wherever the trap found it. A module whose surface
        // carries no fn value has no save stack (nothing can ever re-enter
        // through rho_invoke), so the plain reset stands — byte-identical
        // to the pre-slice law. The unwind build saves the counter FIRST
        // first: the entry's boundary restores THIS value when its
        // unwinding terminates — the pre-entry counter, whose surviving
        // callers' exit discharges still count on their own charges — not 0
        // (see ENTRY_SAVED_STACK). One straight-line store, unwind builds
        // only; abort builds keep the plain bytes.
        if (unwindEmit) {
          this.w.byte(OP_I32_CONST).s32(ENTRY_SAVED_STACK).byte(OP_GLOBAL_GET).u32(GLOBAL_STACK_BYTES).byte(OP_I32_STORE).u32(2).u32(0);
        }
        this.w.byte(OP_I32_CONST).s32(0).byte(OP_GLOBAL_SET).u32(GLOBAL_STACK_BYTES);
      }
      // Prologue: charge this frame, then trap (kind 4) when the charge would
      // pass the budget. The record names the budget, the bytes charged so
      // far (the running total BEFORE this frame — the example shape "used
      // 520192 of 524288" leaves the failing frame's size implicit), and this
      // function's declaration — the entry whose prologue discovered the
      // overflow, which for runaway recursion is the recursive function.
      // frameBytes is only known after the body exists (its peak operand-
      // stack depth is measured from the emitted bytes), so both sites carry
      // a placeholder the code-section loop patches; the fixed-width form
      // keeps every byte after it in place.
      this.w.byte(OP_GLOBAL_GET).u32(GLOBAL_STACK_BYTES);
      this.frameBytesConst();
      this.w.byte(OP_I32_ADD);
      this.w.byte(OP_I32_CONST).s32(stackEmit.budget);
      this.w.byte(OP_I32_GT_U);
      this.w.byte(OP_IF).byte(BLOCK_VOID);
      this.w.byte(OP_I32_CONST).s32(TRAP_KIND_STACK);
      this.w.byte(OP_I32_CONST).s32(stackEmit.budget);
      this.w.byte(OP_GLOBAL_GET).u32(GLOBAL_STACK_BYTES);
      this.w.byte(OP_I32_CONST).s32(this.fn.declSpan?.start ?? 0);
      this.w.byte(OP_I32_CONST).s32(0);
      this.w.byte(OP_I32_CONST).s32(0);
      this.w.byte(OP_CALL).u32(rt(FN_RHO_TRAP));
      this.w.byte(OP_END);
      // The charge itself: g_stack += frameBytes (the frame that fits).
      this.w.byte(OP_GLOBAL_GET).u32(GLOBAL_STACK_BYTES);
      this.frameBytesConst();
      this.w.byte(OP_I32_ADD);
      this.w.byte(OP_GLOBAL_SET).u32(GLOBAL_STACK_BYTES);
    }
    // The unwind build's landing pads: an instance entry always
    // carries the boundary wrapper (its landings terminate the unwinding —
    // record write + the ordinary `unreachable`, the exit's host handoff);
    // every other function wraps only when its pad exists (it carries
    // cleanup: registered defers or RC frame slots). Every other build —
    // and every unwind function without either — emits the body bare,
    // byte for byte.
    const unwindPad = unwindEmit ? this.fn.pad : undefined;
    const unwindBoundary = unwindEmit && (this.fn.name === "main" || this.fn.exported === true);
    if (unwindPad !== undefined || unwindBoundary) {
      this.usesTryTable = true;
      this.emitUnwindWrapper(unwindPad, unwindBoundary);
    } else {
      this.emitList(this.fn.body);
      if (stackEmit.on) {
        // The implicit return path (a unit body with no tail falls off the
        // end): discharge this frame. Explicit `return`s discharge in their own
        // lowering.
        this.popStackBytes();
      }
      if (traceEmit) {
        // The implicit return path's shadow entry: the call this function
        // answered pushed one entry, which its return pops (guardedly — see
        // popTraceEntry). A reset function (main, an export) pushed nothing
        // and pops nothing.
        this.popTraceEntry();
      }
    }
    // (A wrapped body's discharge runs inside the wrapper's normal path —
    // the wrapper's outermost block carries the function's results, so the
    // fall-off-end bytes must sit inside it, ahead of the branch out.)
    this.w.byte(OP_END);
    if (smEmit) {
      setSmSiteMark(undefined);
    }
    return this.w.bytes;
  }

  /**
   * `i32.const <frameBytes>` — the immediate as a fixed-width placeholder,
   * its byte offset recorded for `patchFrameBytes` (the value is only known
   * after the body exists). The +1 skips the opcode byte.
   */
  frameBytesConst(): void {
    this.frameBytePatchOffsets.push(this.w.length + 1);
    this.w.byte(OP_I32_CONST).constPlaceholder();
  }

  /** Discharge one frame off the stack counter (every return path emits this). */
  popStackBytes(): void {
    this.w.byte(OP_GLOBAL_GET).u32(GLOBAL_STACK_BYTES);
    this.frameBytesConst();
    this.w.byte(OP_I32_SUB);
    this.w.byte(OP_GLOBAL_SET).u32(GLOBAL_STACK_BYTES);
    if (stackEmit.on && this.resetStackBytes && boundaryRegionEmit >= 0) {
      // The entry context's restore (the nested-entry law's other half): a
      // depth-carrying entry — one whose prologue saved the outer frames'
      // charge — puts it back before returning to the host. A top-level
      // entry (depth 0) lands here at exactly 0, the pre-slice law's own
      // answer, so the branch guards nothing but the nested case.
      // depth -= 1
      this.w.byte(OP_I32_CONST).s32(boundaryRegionEmit + BOUNDARY_SAVE_DEPTH);
      this.w.byte(OP_I32_CONST).s32(boundaryRegionEmit + BOUNDARY_SAVE_DEPTH).byte(OP_I32_LOAD).u32(2).u32(0);
      this.w.byte(OP_I32_CONST).s32(1);
      this.w.byte(OP_I32_SUB);
      this.w.byte(OP_I32_STORE).u32(2).u32(0);
      // g_stack = SAVE[depth*8]
      this.w.byte(OP_I32_CONST).s32(boundaryRegionEmit + BOUNDARY_SAVE_STACK);
      this.w.byte(OP_I32_CONST).s32(boundaryRegionEmit + BOUNDARY_SAVE_DEPTH).byte(OP_I32_LOAD).u32(2).u32(0);
      this.w.byte(OP_I32_CONST).s32(3);
      this.w.byte(OP_I32_SHL);
      this.w.byte(OP_I32_ADD);
      this.w.byte(OP_I32_LOAD).u32(2).u32(0);
      this.w.byte(OP_GLOBAL_SET).u32(GLOBAL_STACK_BYTES);
      if (this.recordsEntryLive) {
        // TRAP_ENTRY_LIVE = SAVE[depth*8+4]: the trapped-call window's
        // baseline returns to the OUTER entry's, so a trap after the inner
        // call answers the outer call's own survivors.
        this.w.byte(OP_I32_CONST).s32(TRAP_ENTRY_LIVE);
        this.w.byte(OP_I32_CONST).s32(boundaryRegionEmit + BOUNDARY_SAVE_STACK);
        this.w.byte(OP_I32_CONST).s32(boundaryRegionEmit + BOUNDARY_SAVE_DEPTH).byte(OP_I32_LOAD).u32(2).u32(0);
        this.w.byte(OP_I32_CONST).s32(3);
        this.w.byte(OP_I32_SHL);
        this.w.byte(OP_I32_ADD);
        this.w.byte(OP_I32_LOAD).u32(2).u32(4);
        this.w.byte(OP_I32_STORE).u32(2).u32(0);
      }
    }
  }

  /**
   * Push this frame's shadow entry (debug builds only): the enclosing
   * function's pool-interned name plus the call site's source offset, handed
   * to `__rho_trace_push` BEFORE the arguments are evaluated, so a trap
   * anywhere in the call's own evaluation — an argument's bounds check, the
   * callee's depth-checked prologue, the callee's body — leaves the entry
   * describing the call in flight. Emitted ahead of the argument pushes, so
   * it never interleaves with them (any folded operand already on the
   * operand stack stays untouched: the helper consumes its own three words).
   */
  pushTraceEntry(siteOffset: number): void {
    const name = this.traceName;
    this.pushTraceEntryWords(name?.ptr ?? 0, name?.len ?? 0, siteOffset);
  }

  /**
   * The shadow entry push with an explicit name pair — the tail-call sites'
   * spelling: the frame a tail call enters executes the CALLEE, so its
   * entry names the callee (this function's own name would go stale the
   * moment the return_call fires), and an indirect tail dispatches to a
   * name unknown until run time, which pushes the unnamed pair. Pairs with
   * the site's `popTraceEntry` — the entry this invocation's caller pushed
   * describes this function, which the tail call is about to stop being.
   */
  pushTraceEntryWords(namePtr: number, nameLen: number, siteOffset: number): void {
    this.w.byte(OP_I32_CONST).s32(namePtr);
    this.w.byte(OP_I32_CONST).s32(nameLen);
    this.w.byte(OP_I32_CONST).s32(siteOffset);
    this.w.byte(OP_CALL).u32(rt(FN_RHO_TRACE_PUSH));
  }

  /**
   * Pop the innermost shadow entry (debug builds only, every return path of
   * a non-reset function): the branchless law `count -= (count != 0)` — the
   * guard keeps a prologue reset an exported callee performed mid-chain from
   * driving the count negative (its law mirrors the budget's: a chain that
   * passes through an exported function restarts the count, and the frames
   * above that boundary are gone by design). Two loads against one branch:
   * the plain paths stay straight-line code.
   */
  popTraceEntry(): void {
    if (this.resetTraceCount) return;
    this.w.byte(OP_I32_CONST).s32(TRACE_STACK_COUNT);
    this.w.byte(OP_I32_CONST).s32(TRACE_STACK_COUNT).byte(OP_I32_LOAD).u32(2).u32(0);
    this.w.byte(OP_I32_CONST).s32(TRACE_STACK_COUNT).byte(OP_I32_LOAD).u32(2).u32(0);
    this.w.byte(OP_I32_CONST).s32(0).byte(OP_I32_NE);
    this.w.byte(OP_I32_SUB);
    this.w.byte(OP_I32_STORE).u32(2).u32(0);
  }

  /**
   * The instrumented build's step hook (debugStepEmit set): the
   * `debugStep`-stamped call the lowering left at a statement boundary.
   * Emits, in order:
   *   1. one spill store per local the site names — the local's current
   *      value (a boxed cell's value loads out of the cell pointer first)
   *      into its 8-byte slot in the frame's shadow block;
   *   2. the two id operands the import signature carries — this frame's
   *      id, then the statement's id;
   *   3. the import call itself, a plain `call` of the `rho_debug.step`
   *      extern the reachability walk kept;
   *   4. one reload per local the site names — the shadow slot's value
   *      written back into the wasm local (a boxed cell's field) — the
   *      write a debugger's setVariable lands while the import has the
   *      debuggee parked. Without the reload the shadow block would be a
   *      one-way mirror: the panel would show the written value while the
   *      program computed with the old one. Every binding owns a distinct
   *      wasm local for the function's whole body (the lowerer allocates
   *      by append, never reuse), so a reload of a local that is dead at
   *      this site cannot clobber a live neighbor.
   * The host import names the stop from the two ids alone and reads the
   * slots (typed by the `rho_debug` section) to render the locals. A local
   * whose wasm slot the emitter never assigned (its value provably dead)
   * skips its store; the section still describes it, the slot reading as
   * whatever an earlier site last wrote.
   */
  emitDebugStep(instr: Extract<IrInstr, { k: "call" }>, calleeIdx: number): void {
    const stmtId = instr.debugStep;
    if (stmtId === undefined) return; // unreachable: the call path checks the stamp first
    const ctx = debugStepEmit!;
    const frame = ctx.frames.get(this.fn.name);
    const site = frame?.steps.find((s) => s.stmt === stmtId);
    if (frame !== undefined && site !== undefined) {
      // The row each binding's value lives in at this point: the
      // conversion's slot-to-row snapshot when the structured-SSA form
      // spelled this body (the row spread moves carried bindings across
      // block-argument rows — the metadata's lowering-era slots name the
      // stale home rows there), the metadata's own rows otherwise (the
      // bodies the conversion never spelled, where they are live).
      const rows = instr.debugStepRows;
      const rowOf = (slot: number): number => {
        if (rows !== undefined) {
          for (let i = 0; i + 1 < rows.length; i += 2) {
            if (rows[i] === slot) return rows[i + 1]!;
          }
        }
        return slot;
      };
      for (const local of site.locals) {
        this.emitStepSpill(rowOf(local.local), local, ctx.base + frame.base + local.slot);
      }
      // The ids the import signature carries, in order. A stamped call's
      // function always has a frame (the sites mint it), so the fallback id
      // below is defensive only.
      this.w.byte(OP_I32_CONST).s32(frame.id);
      this.w.byte(OP_I32_CONST).s32(stmtId);
      this.w.byte(OP_CALL).u32(calleeIdx);
      for (const local of site.locals) {
        this.emitStepReload(rowOf(local.local), local, ctx.base + frame.base + local.slot);
      }
      return;
    }
    // The ids the import signature carries, in order. A stamped call's
    // function always has a frame (the sites mint it), so the fallback id
    // below is defensive only.
    this.w.byte(OP_I32_CONST).s32(frame?.id ?? 0);
    this.w.byte(OP_I32_CONST).s32(stmtId);
    this.w.byte(OP_CALL).u32(calleeIdx);
  }

  /** One shadow-slot reload: the value loaded out of the slot (at the
   * local's own width) written back into the wasm local — or, for a boxed
   * `let mut`, into the cell's field the spill read it from. The pointer
   * local itself never reloads: the box the binding owns does not change
   * across a stop, and a debugger writing the pointer's slot is the
   * corrupt-the-header lie the section refuses. */
  emitStepReload(row: number, local: DebugStepLocal, addr: number): void {
    const idx = this.wIdx(row);
    if (idx === undefined) return;
    if (local.cellOffset !== undefined) {
      // Stack for the store: the cell pointer (the address), then the
      // value — loaded out of the shadow slot at the value's width.
      this.w.byte(OP_LOCAL_GET).u32(idx);
      this.w.byte(OP_I32_CONST).s32(addr);
      const ld = loadOp(local.wasm);
      this.w.byte(ld.op).u32(ld.align).u32(0);
      const st = storeOp(local.wasm);
      this.w.byte(st.op).u32(st.align).u32(local.cellOffset);
      return;
    }
    // Stack for the set: the value loaded out of the shadow slot.
    this.w.byte(OP_I32_CONST).s32(addr);
    const ld = loadOp(local.wasm);
    this.w.byte(ld.op).u32(ld.align).u32(0);
    this.w.byte(OP_LOCAL_SET).u32(idx);
  }

  /** One shadow-slot spill: the value (directly from the local's slot, or
   * loaded out of a boxed cell's field) stored to the absolute shadow
   * address. The slot is 8 bytes wide; a 4-byte value fills its low half
   * and the section's `wasm` width tells the host how many bytes to read.
   * A boxed cell's value loads at the VALUE's own width — the pointer local
   * feeds a `local.wasm` load at the cell's field offset, so an i64 or f64
   * box spills whole, never truncated to the pointer's i32. */
  emitStepSpill(row: number, local: DebugStepLocal, addr: number): void {
    const idx = this.wIdx(row);
    if (idx === undefined) return;
    this.w.byte(OP_I32_CONST).s32(addr);
    this.w.byte(OP_LOCAL_GET).u32(idx);
    if (local.cellOffset !== undefined) {
      const ld = loadOp(local.wasm);
      this.w.byte(ld.op).u32(ld.align).u32(local.cellOffset);
    }
    const st = storeOp(local.wasm);
    this.w.byte(st.op).u32(st.align).u32(0);
  }

  /**
   * Patch every frameBytes placeholder this emitter wrote to `frameBytes` —
   * the code-section loop calls it after measuring the body's peak
   * operand-stack depth from the emitted bytes. The fixed-width placeholders
   * keep the layout stable, and the count is asserted consumed so a prologue
   * site that forgot to record its offset cannot ship with a stale 0.
   */
  patchFrameBytes(frameBytes: number): void {
    if (this.frameBytePatchOffsets.length === 0) {
      throw new Error(`internal: function '${this.fn.name}' has no frameBytes placeholders to patch`);
    }
    for (const offset of this.frameBytePatchOffsets) {
      this.w.patchS32(offset, frameBytes);
    }
    this.frameBytePatchOffsets.length = 0;
  }

  /**
   * Emit `instrs` as wasm bytes. Driven by an explicit work stack: lowered
   * match arms nest one `if` per arm, so a recursive walk would overflow the
   * compiler stack on very large matches. `if`/`while` instructions push
   * their branch lists plus the marker steps that emit the surrounding
   * `else`/`end` bytes, producing exactly the byte sequence the recursive
   * form produced — `depth` and `loops` are read at marker time, so relative
   * branch offsets stay identical.
   */
  emitList(instrs: IrInstr[]): void {
    const stack: EmitStep[] = [{ kind: "list", instrs, i: 0 }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      if (top.kind === "list") {
        if (top.i >= top.instrs.length) {
          stack.pop();
          continue;
        }
        const instr = top.instrs[top.i++]!;
        switch (instr.k) {
          case "if": {
            // A sign-fix-folded `if` is not emitted at all (its whole branch
            // structure goes with it — see the zeroExt plan entries).
            if (this.plan.skipInstr.has(instr)) break;
            const cond = this.wIdx(instr.cond);
            if (cond === undefined) break;
            // The temp-IR diet's fold: the adjacent condition producer rides
            // the operand stack (its trailing `local.set` planned away), so
            // the `local.get` disappears and `if` pops the producer's value
            // directly — the same suppression `pushOperand` applies to the
            // store/return shapes (see the plan's skipGet pairing).
            if (this.folds(instr).first !== cond) this.w.byte(OP_LOCAL_GET).u32(cond);
            this.w.byte(OP_IF).byte(BLOCK_VOID);
            this.depth++;
            // Top of stack runs first: then-list, else marker, else list, end.
            stack.push({ kind: "endIf" });
            if (instr.else.length > 0) {
              stack.push({ kind: "list", instrs: instr.else, i: 0 });
              stack.push({ kind: "elseMark" });
            }
            stack.push({ kind: "list", instrs: instr.then, i: 0 });
            break;
          }
          case "while": {
            const cond = this.wIdx(instr.cond);
            if (cond === undefined) break;
            this.w.byte(OP_BLOCK).byte(BLOCK_VOID);
            this.depth++;
            const breakDepth = this.depth;
            this.w.byte(OP_LOOP).byte(BLOCK_VOID);
            this.depth++;
            const continueDepth = this.depth;
            this.loops.push({ breakDepth, continueDepth });
            // Execution order: condition list, condition test, body list,
            // back-edge, loop/block ends.
            stack.push({ kind: "endWhile" });
            stack.push({ kind: "brCont" });
            stack.push({ kind: "list", instrs: instr.body, i: 0 });
            // The condition producer's fold: its value is already on the
            // operand stack (its trailing local.set was planned away), so the
            // test emits only the eqz — or nothing at all when the producer
            // comparison was planned inverted (invertCmp: br_if consumes the
            // negated compare directly).
            const condProd = instr.condInstrs[instr.condInstrs.length - 1];
            stack.push({
              kind: "condTest",
              cond: this.plan.condFold.has(instr) ? -1 : cond,
              eqz: !(condProd !== undefined && this.plan.invertCmp.has(condProd)),
            });
            stack.push({ kind: "list", instrs: instr.condInstrs, i: 0 });
            break;
          }
          case "blockScope": {
            // The inliner's early-return region: a plain void block that the
            // rewritten `leaveBlock`s branch out of (see ir.ts). The call's
            // value rides a local, so the block type is void.
            this.w.byte(OP_BLOCK).byte(BLOCK_VOID);
            this.depth++;
            this.scopes.push(this.depth);
            stack.push({ kind: "endScope" });
            stack.push({ kind: "list", instrs: instr.body, i: 0 });
            break;
          }
          case "switch": {
            // The enum-match dispatch (see ir.ts): one void block per target
            // — the shared exit, the fallback, then the cases innermost-first
            // — with the tag push and one `br_table` at the bottom. From the
            // dispatch point the case blocks sit at depths 0..K-1 (case 0
            // innermost), the fallback at K, the exit at K+1; the table maps
            // every tag below `base` and every out-of-range tag to the
            // fallback, so no bounds check exists on either side. Each arm's
            // body lands after its own block's `end`, followed by a branch to
            // the exit block (dead after a diverging body, and always valid);
            // the fallback body falls through the exit's end, no branch.
            const cond = this.wIdx(instr.cond);
            if (cond === undefined) break;
            const w = this.w;
            const K = instr.cases.length;
            for (let b = 0; b < K + 2; b++) {
              w.byte(OP_BLOCK).byte(BLOCK_VOID);
            }
            this.depth += K + 2;
            w.byte(OP_LOCAL_GET).u32(cond);
            w.byte(OP_BR_TABLE).u32(instr.base + K);
            for (let e = 0; e < instr.base; e++) w.u32(K); // below the base: the fallback
            for (let i = 0; i < K; i++) w.u32(i); // tag base+i branches to case i
            w.u32(K); // the out-of-range default: the fallback block
            // Push in REVERSE emit order: the exit end, the fallback arm, then
            // each case's [end, body, br] triple from the outermost case down,
            // so the stack pops case 0's end first.
            stack.push({ kind: "switchEnd" });
            stack.push({ kind: "switchArm", body: instr.fallback, brDepth: undefined });
            for (let ci = K - 1; ci >= 0; ci--) {
              // From inside case ci+1's region (where case ci's body runs),
              // the exit block sits K-ci blocks out.
              stack.push({ kind: "switchArm", body: instr.cases[ci]!.body, brDepth: K - ci });
            }
            break;
          }
          default:
            if (!this.plan.skipInstr.has(instr)) {
              // The tail-call tier's shape: `call`/`callIndirect` feeding the
              // immediately following `return` of its own result local emits
              // the proposal's return_call form, consuming the paired return
              // with it (tryEmitTailCall — the true says list[top.i] is used).
              if (this.tryEmitTailCall(top.instrs, top.i, instr)) {
                top.i++;
                continue;
              }
              this.emitInstr(instr);
            }
        }
        continue;
      }
      stack.pop();
      switch (top.kind) {
        case "elseMark":
          this.w.byte(OP_ELSE);
          break;
        case "endIf":
          this.depth--;
          this.w.byte(OP_END);
          break;
        case "condTest":
          // cond -1: the condition producer folded — its value is on the
          // operand stack already (see the while case). eqz false: the
          // producer comparison was emitted inverted, so br_if consumes it
          // directly.
          if (top.cond >= 0) this.w.byte(OP_LOCAL_GET).u32(top.cond);
          if (top.eqz) this.w.byte(OP_I32_EQZ);
          this.w.byte(OP_BR_IF).u32(1); // break out of outer block
          break;
        case "brCont":
          this.w.byte(OP_BR).u32(0); // continue loop
          break;
        case "endWhile":
          this.loops.pop();
          this.depth--;
          this.w.byte(OP_END); // end loop
          this.depth--;
          this.w.byte(OP_END); // end block
          break;
        case "switchArm":
          // Close the arm's own block, then run its body followed by the
          // branch to the dispatch's exit — the branch step goes under the
          // body list (LIFO), so the body emits first. The fallback arm
          // carries no branch: it falls through the exit block's end.
          this.depth--;
          this.w.byte(OP_END);
          if (top.brDepth !== undefined) {
            stack.push({ kind: "brExit", depth: top.brDepth });
          }
          stack.push({ kind: "list", instrs: top.body, i: 0 });
          break;
        case "brExit":
          this.w.byte(OP_BR).u32(top.depth);
          break;
        case "switchEnd":
          this.depth--;
          this.w.byte(OP_END);
          break;
        case "endScope":
          this.scopes.pop();
          this.depth--;
          this.w.byte(OP_END); // end block
          break;
      }
    }
  }

}

// The fragment contract: every member implemented in a successor fragment
// is declared on the class through interface merging (type-level only), so
// any fragment may call any other fragment's methods through `this`.
export interface FuncEmitter {
  allFuncs: Map<string, IrFunc> | undefined;
  runtimeWithResult: ReadonlySet<string> | undefined;
  /** The inline-enum lookup helpers' flattened result counts, by name. */
  runtimeInlineEnumResults: ReadonlyMap<string, number> | undefined;
  /** The group-array helpers' flattened result counts (one per member), by name. */
  runtimeGroupResults: ReadonlyMap<string, number> | undefined;
  /** Shape key -> function index of the emitted rho_str_concat_n variants. */
  concatNArities: Map<string, number> | undefined;
  slotRemap: Map<number, number> | undefined;
  emitInstr(instr: IrInstr): void;
  tryEmitTailCall(list: IrInstr[], retIndex: number, instr: IrInstr): boolean;
  g(i: number): void;
  emitUnwindWrapper(pad: IrInstr[] | undefined, boundary: boolean): void;
  emitElementAccess(instr: Extract<IrInstr, { k: "call" }>, inline: InlineAccess): void;
  emitRawInline(
    instr: Extract<IrInstr, { k: "call" }>,
    op: { op: "load" | "store"; width: "i32" | "i64" | "short" | "byte" | "f32" | "f64" | "v128" } | { op: "size" | "grow" },
    fail: (what: string) => never,
  ): void;
  calleeResultSlots(name: string): number;
  isRichExternResult(name: string): boolean;
  concatNArity(instr: Extract<IrInstr, { k: "concatN" }>): number;
}

export type FuncEmitterCtor = new (...args: any[]) => FuncEmitter;
