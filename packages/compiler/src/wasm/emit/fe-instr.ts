// FuncEmitter's instruction dispatcher (emitInstr) as a mixin fragment over funcemitter.ts's core; the SIMD narrowing helpers ride it as module-level functions.

import { BLOCK_VOID, CLOSURE_FN_SLOT_OFFSET, OP_BR, OP_CALL, OP_THROW, OP_CALL_INDIRECT, OP_DROP, OP_END, OP_F32_ABS, OP_F32_CEIL, OP_F32_CONST, OP_F32_CONVERT_I32_S, OP_F32_CONVERT_I32_U, OP_F32_CONVERT_I64_S, OP_F32_CONVERT_I64_U, OP_F32_DEMOTE_F64, OP_F32_FLOOR, OP_F32_NEAREST, OP_F32_NEG, OP_F32_REINTERPRET_I32, OP_F32_SQRT, OP_F32_TRUNC, OP_F64_ABS, OP_F64_CEIL, OP_F64_CONST, OP_F64_CONVERT_I32_S, OP_F64_CONVERT_I32_U, OP_F64_CONVERT_I64_S, OP_F64_CONVERT_I64_U, OP_F64_FLOOR, OP_F64_NEAREST, OP_F64_NEG, OP_F64_PROMOTE_F32, OP_F64_REINTERPRET_I64, OP_F64_SQRT, OP_F64_TRUNC, OP_GLOBAL_SET, OP_I32_AND, OP_I32_CLZ, OP_I32_CONST, OP_I32_CTZ, OP_I32_EQZ, OP_I32_GT_S, OP_I32_LOAD, OP_I32_LT_S, OP_I32_POPCNT, OP_I32_REINTERPRET_F32, OP_I32_EXTEND8_S, OP_I32_EXTEND16_S, OP_I32_SHR_U, OP_I32_STORE, OP_I32_SUB, OP_I32_WRAP_I64, OP_I64_CLZ, OP_I64_CONST, OP_I64_CTZ, OP_I64_EXTEND_I32_S, OP_I64_EXTEND_I32_U, OP_I64_LOAD, OP_I64_POPCNT, OP_I64_REINTERPRET_F64, OP_I64_SHR_U, OP_I64_STORE, OP_I64_SUB, OP_IF, OP_LOCAL_GET, OP_LOCAL_SET, OP_LOCAL_TEE, OP_PREFIX_0FC, OP_PREFIX_0FD, OP_RETURN, OP_RETURN_CALL, OP_SELECT, OP_UNREACHABLE, SUB_F32X4_NEG, SUB_I32_TRUNC_SAT_F32_S, SUB_I32_TRUNC_SAT_F32_U, SUB_I32_TRUNC_SAT_F64_S, SUB_I32_TRUNC_SAT_F64_U, SUB_I64_TRUNC_SAT_F32_S, SUB_I64_TRUNC_SAT_F32_U, SUB_I64_TRUNC_SAT_F64_S, SUB_I64_TRUNC_SAT_F64_U, SUB_I8X16_SHUFFLE, SUB_V128_BITSELECT, SUB_V128_CONST, binOpOpcode, emitMemLoad, emitMemStore, simdBinOpEnc, simdLaneOpEnc, simdSplatEnc, simdUnOpEnc } from "./ops.js";
import { ByteWriter, ValType, valTypeByte } from "../encoder.js";
import { EnumType, TYPE_TAG_LOW_MASK, TYPE_TAG_OFFSET, WasmVal, fieldAtOffset, flattenWasmResults, groupTypeMembers, inlineEnumGuardSlots, inlineEnumSlotSpan, isGuardedSpanRowType, isInlineEnum, isNicheEnum, isWeak } from "../../types.js";
import { FN_CLOSURE_REGISTER, FN_RHO_ALLOC, FN_RHO_DROP, FN_RHO_DUP, FN_RHO_TRAP, FN_RHO_WEAK_DROP, FN_RHO_WEAK_DUP } from "./ordinals.js";
import { FuncEmitterCtor } from "./funcemitter.js";
import { GLOBAL_TRAP_OFFSET } from "./layout.js";
import { INVERT_CMP } from "./plan-chain.js";
import { TRAP_STAGE_FUNCS } from "./plan.js";
import { unwindEmit, exitTagEmit, fnProcExitHost, poolBaseEmit } from "./state.js";
import { RAW_INLINE } from "./fe-access.js";
import { IrInstr, NarrowLaw, TRAP_KIND_EXTERN, isOverflowCheckedBinop } from "../../ir.js";
import { closurePoolEmit, constPoolEmit, covEmitBase, debugStepEmit, overflowChecksEmit, rt, segRefEmit, smEmit, stackEmit, tailCallEmit, traceEmit, traceNamesEmit } from "./state.js";
import { emitAllocSiteArg } from "./alloc.js";
import { emitOptionalExternGuard } from "./optionalextern.js";
import { emitDivChecks, emitOverflowCheck, isPlainIntegerDivision } from "./traps.js";
import { emitPackedLoadInto, emitPackedStoreFrom, packedOffsetAligned } from "./collections.js";
import { emitGuardedSpillSites, guardedGroupSpillSites } from "./drop.js";
import { groupMemberSlot } from "./groups.js";
import { parseFixArrayHelper, parseGroupArrayHelper, parseUnboxedArrayHelper } from "../../grouparray.js";

/**
 * Clamp the i32 sitting on the operand stack into 0..255, using `dst` as
 * scratch storage. Used by the float-to-byte cast after a saturating
 * truncation to i32.
 */
/**
 * The narrow-result reduction (the byte masking law generalized): an
 * unsigned narrow masks its low bits (byte 0xFF, u16 0xFFFF); a signed
 * narrow sign-extends from its width — `i32.extend8_s`/`i32.extend16_s`,
 * one instruction in place of the shift pair
 * (the engines decode the extend pair on every tier; the values are the
 * same two's-complement readings the shifts produced). Runs on whatever
 * the operand stack holds, leaving the reduced value there.
 */
export function emitNarrowReduction(w: ByteWriter, law: NarrowLaw): void {
  if (!law.signed) {
    w.byte(OP_I32_CONST).s32(law.bits === 8 ? 255 : 65535);
    w.byte(OP_I32_AND);
    return;
  }
  w.byte(law.bits === 8 ? OP_I32_EXTEND8_S : OP_I32_EXTEND16_S);
}

/** The 0..255 row of the general i32 clamp (the byte cast's saturation). */
function clamp0To255(w: ByteWriter, dst: number): void {
  clampI32To(w, dst, 0, 255);
}

/** Clamp the i32 local `dst` into [lo, hi] with two select pairs (the shape
 * the float->integer saturations share — see the convert switch's narrow
 * rows). The value rides in and out of the local. */
function clampI32To(w: ByteWriter, dst: number, lo: number, hi: number): void {
  w.byte(OP_LOCAL_SET).u32(dst);
  // Low clamp: dst = dst < lo ? lo : dst  (select: cond != 0 picks the first value)
  w.byte(OP_I32_CONST).s32(lo);
  w.byte(OP_LOCAL_GET).u32(dst);
  w.byte(OP_LOCAL_GET).u32(dst);
  w.byte(OP_I32_CONST).s32(lo);
  w.byte(OP_I32_LT_S);
  w.byte(OP_SELECT);
  w.byte(OP_LOCAL_SET).u32(dst);
  // High clamp: dst = dst > hi ? hi : dst
  w.byte(OP_I32_CONST).s32(hi);
  w.byte(OP_LOCAL_GET).u32(dst);
  w.byte(OP_LOCAL_GET).u32(dst);
  w.byte(OP_I32_CONST).s32(hi);
  w.byte(OP_I32_GT_S);
  w.byte(OP_SELECT);
  w.byte(OP_LOCAL_SET).u32(dst);
}

/** The narrow reduction helpers the convert switch shares with the binop law:
 * the signed pair is one `i32.extend8_s`/`i32.extend16_s` instruction. */
function reduce8Signed(w: ByteWriter): void {
  w.byte(OP_I32_EXTEND8_S);
}

function reduce16Signed(w: ByteWriter): void {
  w.byte(OP_I32_EXTEND16_S);
}

function mask8(w: ByteWriter): void {
  w.byte(OP_I32_CONST).s32(255);
  w.byte(OP_I32_AND);
}

function mask16(w: ByteWriter): void {
  w.byte(OP_I32_CONST).s32(65535);
  w.byte(OP_I32_AND);
}

export function WithInstr<TBase extends FuncEmitterCtor>(Base: TBase) {
return class extends Base {
  /**
   * The tail-call tier's emit shape (`tailCallEmit` on): a `call` whose
   * result feeds the IMMEDIATELY following `return` of that same local —
   * the lowered form of `return f(...)`, a trailing call expression, or an
   * `if`/match arm's explicit tail return — emits the tail-call proposal's
   * `return_call` instead of call-then-return, so this frame does not
   * survive the call. These are the shapes the tail-recursion pass leaves
   * plain: a tail edge into a function that does not close a cycle back
   * (today it burns one frame per link), a cycle the pass disqualified
   * (a non-tail cross edge, a captured parameter, a body past the size
   * bound), and the trampoline's own entry wrappers.
   *
   * Why the shape is exactly safe here:
   *
   * - OWNERSHIP is untouched. The IR `call` already transfers its heap
   *   arguments into the callee and the IR `return` already transfers its
   *   source out of the function; the adjacent pair is the tail call's
   *   contract stated twice. The result never round-trips through a local
   *   at all — it rides the operand stack from callee to the original
   *   caller — so the RC discipline sees strictly fewer moves than the
   *   plain form and `__rho_live_objects` answers identically.
   * - ADJACENCY is the conservative filter. rc-insert emits nothing
   *   between a `call` and a `return` except the frame-end drops it puts
   *   in front of every return — and a live reference at the tail (a heap
   *   parameter or local still owned) puts exactly those drops between the
   *   pair, breaking the match. A site that fires therefore owns nothing
   *   but the value it is handing on; a site that does not keeps the
   *   plain bytes. That filter is also the landing's honest wall for the
   *   INDIRECT forms: every lowered fn-value and trait-object dispatch
   *   keeps at least one owned reference alive at the tail — the let-bound
   *   value's own release, or the method receiver's — so its release
   *   always sits between the dispatch and the return, and the plain form
   *   keeps every such site (return_call_indirect's machinery stays in
   *   the proposal's space, scanner included, until a lowered shape can
   *   reach it — lifting the wall needs an rc-insert-level tail law).
   * - TYPES must match exactly: wasm validates `return_call` only against
   *   the caller's own result types, so the callee's flattened result
   *   widths are checked element-wise against this function's (and a
   *   site whose widths differ cannot fire — the plain form keeps it).
   * - THE ACCOUNTING moves with the frame: the stack-budget discharge
   *   and the shadow-stack pop run here, before the opcode — the callee's
   *   prologue charges its own frame and its return paths pop the entry
   *   pushed at this site — so both debug views stay exact through any
   *   length of tail chain.
   *
   * Everything else bails to the plain emission: an extern or runtime
   * helper target (a rich extern result's zero-check trap path cannot
   * ride a tail call), an argument conversion, an inlined element access,
   * a coverage or step stamp, a group result (this landing keeps scalar
   * and unit results), or any intervening instruction between the call
   * and the return. The emission-plan fold composes rather than bails: a
   * deferred call set (its result left on the operand stack for the
   * paired return's skipped push) is exactly the tail form's own stack
   * discipline — the value rides from callee to the original caller with
   * no local round-trip either way — and a folded argument push skips
   * just like the plain path skips it. Returns whether the tail form
   * fired; when it did, the caller MUST skip the paired `return` (the
   * returned `true` says `list[retIndex]` is consumed).
   */
  tryEmitTailCall(list: IrInstr[], retIndex: number, instr: IrInstr): boolean {
    const w = this.w;
    if (!tailCallEmit) return false;
    if (instr.k !== "call") return false;
    const ret = list[retIndex];
    if (ret === undefined || ret.k !== "return") return false;
    if (this.plan.skipInstr.has(ret)) return false;
    if (ret.src !== instr.dst) return false;
    // The plan's stack carry composes with the tail form (see above), but
    // only in the shapes the planner itself produces: an arg-fold's
    // producer law keys the skipped push to the deferred set, so a folded
    // arg without the deferred producer — or a second fold on an
    // instruction that reads one — is a shape the plain path cannot even
    // emit; bail rather than guess.
    if (this.folds(instr).second !== -1) return false;
    // A value-struct `mut self` call carries the writeback channel: its
    // extra results land in `dst2`'s slots at the site, so the tail form's
    // stack discipline (which keeps only the declared result riding) cannot
    // express it.
    if (instr.dst2 !== undefined) return false;
    // The enclosing function's own writeback channel: a tail call would skip
    // the extra results every plain return path pushes.
    if (this.fn.extraResult !== undefined) return false;
    const deferred = this.plan.deferSet.has(instr);
    // Every expansion the plain call path can take instead of the bare
    // call is out of scope here.
    if (this.plan.elementInline.has(instr)) return false;
    if (instr.covSlot !== undefined && covEmitBase >= 0) return false;
    if (instr.smStmt !== undefined) return false;
    if (instr.debugStep !== undefined && debugStepEmit !== undefined) return false;
    if (instr.borrowArgs === true) return false;
    if (instr.argConv !== undefined && instr.argConv.some((c) => c !== undefined)) return false;
    if (instr.resultConv !== undefined) return false;
    const calleeIdx = this.funcIndices.get(instr.func);
    if (calleeIdx === undefined) return false;
    // The target must be a defined rho function: an extern's import index
    // has no rho frame to account (and a rich extern result carries a
    // zero-check this form cannot run), a runtime helper is not in the
    // module's own function table at all.
    const callee = this.allFuncs?.get(instr.func);
    if (callee === undefined || callee.extern !== undefined) return false;
    const fnResults = flattenWasmResults(this.fn.retType);
    const calleeResults = flattenWasmResults(callee.retType);
    if (
      calleeResults.length !== fnResults.length ||
      !calleeResults.every((x, i) => x === fnResults[i])
    ) {
      return false;
    }
    if (fnResults.length > 0) {
      // A scalar result only (this landing): the destination must be a
      // plain non-group local with a slot.
      if (instr.dst === undefined || this.wIdx(instr.dst) === undefined) return false;
      if (this.groupMembers(instr.dst) !== undefined) return false;
    } else if (instr.dst !== undefined) {
      return false;
    }
    const retFold = this.folds(ret).first;
    const dstSlot = instr.dst !== undefined ? this.wIdx(instr.dst) : undefined;
    if (retFold !== -1 && !(deferred && retFold === dstSlot)) return false;
    if (ret.src !== undefined && this.constAt(ret, ret.src) !== undefined) return false;
    const foldArg = this.folds(instr).first;

    if (stackEmit.on) this.popStackBytes();
    if (traceEmit) {
      // The frame this invocation entered stops being this function: its
      // entry pops, and the tail frame's entry names the callee at this
      // site — the entry the callee's return paths pop.
      this.popTraceEntry();
      const name = traceNamesEmit?.get(instr.func);
      this.pushTraceEntryWords(name?.ptr ?? 0, name?.len ?? 0, instr.span?.start ?? 0);
    }
    for (let i = 0; i < instr.args.length; i++) {
      const idx = this.wIdx(instr.args[i]!);
      // The plan's folded arg ride: its producer left the value on the
      // operand stack (the same pairing the plain path skips the push
      // for) — the tail call consumes it exactly where the plain call
      // would.
      if (idx === undefined || idx === foldArg) continue;
      const argUse = this.constAt(instr, instr.args[i]!);
      if (argUse !== undefined) {
        this.emitConstBytes(argUse.constInstr);
        continue;
      }
      w.byte(OP_LOCAL_GET).u32(idx);
    }
    // Borrowed args bailed above; a borrowed receiver stays with the
    // caller exactly as the plain path's skip says.
    for (let i = instr.borrowRecv === true ? 1 : 0; i < instr.args.length; i++) {
      this.zeroIfHeap(instr.args[i]!);
    }
    w.byte(OP_RETURN_CALL).u32(calleeIdx);
    this.usesReturnCall = true;
    return true;
  }

  emitInstr(instr: IrInstr): void {
    const w = this.w;
    if (smEmit) {
      // The source map's span-carrying instruction sites (the item's "every
      // instruction that carries a span"): the call expressions' sites, the
      // division/overflow operators' spans, the fn-value dispatches' sites
      // and the allocations' sites — one mapping at the instruction's own
      // first byte. The statement-boundary stamps (`smStmt`) answer inside
      // the call case below; the hand-emitted trap calls mark through the
      // `smSiteMark` collector inside their writers.
      const site =
        instr.k === "call" || instr.k === "callIndirect"
          ? instr.span?.start
          : instr.k === "binop"
            ? instr.span?.start
            : instr.k === "allocStruct" || instr.k === "allocEnum" || instr.k === "allocClosure" || instr.k === "allocDyn"
              ? instr.site
              : undefined;
      if (site !== undefined) this.markSource(site);
    }
    switch (instr.k) {
      case "const": {
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        // A slot-carrying const (a vtable-compare arm) reads the table's
        // final numbering — the same remap the allocDyn boxes stored through.
        const value =
          instr.wasm === "i32" && instr.slotRef !== undefined
            ? (this.slotRemap?.get(instr.slotRef) ?? instr.slotRef)
            : instr.value;
        switch (instr.wasm) {
          case "i32":
            w.byte(OP_I32_CONST).s32(Number(value));
            break;
          case "i64":
            w.byte(OP_I64_CONST).s64(
              typeof instr.value === "bigint" ? instr.value : BigInt(instr.value),
            );
            break;
          case "f32":
            w.byte(OP_F32_CONST).f32(Number(instr.value));
            break;
          case "f64":
            w.byte(OP_F64_CONST).f64(Number(instr.value));
            break;
        }
        this.endDst(instr, dst);
        return;
      }

      case "loadStaticString": {
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        // A plain pointer to the immortal pool object: no call, no allocation.
        w.byte(OP_I32_CONST).s32(poolBaseEmit + instr.dataOffset);
        segRefEmit?.(poolBaseEmit + instr.dataOffset);
        this.endDst(instr, dst);
        return;
      }

      case "constAddr": {
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        // A plain pointer to the constant's immortal pool object: no call,
        // no allocation, and the RC twins range-check the address out. The
        // map carries only the constants the kept functions mention — a
        // missing entry is an internal error (every mention lives in a
        // kept body, so its object is live by construction).
        const addr = constPoolEmit?.get(instr.name);
        if (addr === undefined) {
          throw new Error(`internal: constAddr '${instr.name}' names no live pool object`);
        }
        w.byte(OP_I32_CONST).s32(addr);
        segRefEmit?.(addr);
        this.endDst(instr, dst);
        return;
      }

      case "concatN": {
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        for (const piece of instr.pieces) {
          // Through the slot map like every other operand read: IR local
          // indices and wasm slots diverge once a value struct's group
          // takes more than one slot.
          const slot = this.wIdx(piece);
          if (slot === undefined) continue;
          w.byte(OP_LOCAL_GET).u32(slot);
        }
        w.byte(OP_CALL).u32(this.concatNArity(instr));
        // The concat helper allocates its result string — an allocation this
        // function's code caused (its counter word records it).
        this.bumpCounters(0);
        this.endDst(instr, dst);
        return;
      }

      case "allocStruct": {
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        w.byte(OP_I32_CONST).s32(instr.size);
        w.byte(OP_I32_CONST).s32(instr.typeId);
        emitAllocSiteArg(w, instr.site ?? 0);
        w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
        this.bumpCounters(0);
        w.byte(OP_LOCAL_SET).u32(dst);

        for (const field of instr.fields) {
          // A value-struct FIELD of a heap struct stores member-wise at the
          // field's own offsets (the layout laid the members inline there).
          const srcMembers = this.groupMembers(field.src);
          if (srcMembers !== undefined) {
            for (let k = 0; k < srcMembers.length; k++) {
              const src = this.wIdx(field.src);
              if (src === undefined) continue;
              const m = srcMembers[k]!;
              w.byte(OP_LOCAL_GET).u32(dst);
              w.byte(OP_LOCAL_GET).u32(src + k);
              emitMemStore(w, m.wasm, field.offset + m.offset);
            }
            continue;
          }
          const src = this.wIdx(field.src);
          if (src === undefined) continue;
          w.byte(OP_LOCAL_GET).u32(dst);
          w.byte(OP_LOCAL_GET).u32(src);
          emitMemStore(w, field.wasm, field.offset);
          this.zeroIfHeap(field.src);
        }
        return;
      }

      case "allocEnum": {
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        // A NICHE enum destination (`EnumDef.niche`) allocates nothing: the
        // dst word IS the value. The carrying variant (Some) moves the
        // payload temp's pointer in — the same consume-then-zero move the
        // boxed path spells after its allocation ("allocation consumes every
        // payload value it stores", the rc pass's law; zeroIfHeap zeroes the
        // consumed source). The nullary variant (None) is the constant 0 —
        // strictly cheaper than the boxed None, which allocated a 16 B shell
        // here. No FN_RHO_ALLOC call, no counter bump: nothing was created.
        const dstType = this.fn.locals[instr.dst]?.type;
        if (dstType !== undefined && isNicheEnum(dstType)) {
          const variant = dstType.def.variants[instr.variantTag];
          const payload = instr.payloads[0];
          const src = payload !== undefined ? this.wIdx(payload.src) : undefined;
          if (variant !== undefined && variant.slots.length === 1 && payload !== undefined && src !== undefined) {
            w.byte(OP_LOCAL_GET).u32(src);
            w.byte(OP_LOCAL_SET).u32(dst);
            this.zeroIfHeap(payload.src);
          } else {
            // The nullary variant — or a carrying arm whose payload temp the
            // plan folded away (unreachable for a niche def, whose slot is
            // heap and never zero-width): 0, which is None's repr.
            w.byte(OP_I32_CONST).s32(0);
            w.byte(OP_LOCAL_SET).u32(dst);
          }
          return;
        }
        // The variant rides the type-tag word's high half (`typeId | (variant
        // << 16)`, see ENUM_VARIANT_SHIFT in types.ts) — one store lays the
        // whole discriminant down and payload slots start at +12, so an
        // enum object is `align8(12 + payload)` (16 B for any scalar or
        // pointer payload) instead of 12 + tag + payload.
        w.byte(OP_I32_CONST).s32(instr.size);
        w.byte(OP_I32_CONST).s32((instr.typeId & TYPE_TAG_LOW_MASK) | (instr.variantTag << 16));
        emitAllocSiteArg(w, instr.site ?? 0);
        w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
        this.bumpCounters(0);
        w.byte(OP_LOCAL_SET).u32(dst);

        for (const payload of instr.payloads) {
          const src = this.wIdx(payload.src);
          if (src === undefined) continue;
          // A GROUP payload (a value struct, or an inline enum riding a
          // boxed enum's slot) stores member-wise at the slot's own offsets —
          // the layout embedded the group's members there, the same rule a
          // heap struct's value-struct field follows.
          const srcMembers = this.groupMembers(payload.src);
          if (srcMembers !== undefined) {
            for (let k = 0; k < srcMembers.length; k++) {
              const m = srcMembers[k]!;
              w.byte(OP_LOCAL_GET).u32(dst);
              w.byte(OP_LOCAL_GET).u32(src + k);
              emitMemStore(w, m.wasm, payload.offset + m.offset);
            }
            continue;
          }
          w.byte(OP_LOCAL_GET).u32(dst);
          w.byte(OP_LOCAL_GET).u32(src);
          emitMemStore(w, payload.wasm, payload.offset);
          this.zeroIfHeap(payload.src);
        }
        return;
      }

      case "loadLocal": {
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        // A value-struct copy is the group's plain member copies: one
        // local.get/local.set pair per scalar member, in member order.
        const members = this.groupMembers(instr.dst);
        if (members !== undefined) {
          for (let k = 0; k < members.length; k++) {
            w.byte(OP_LOCAL_GET).u32(src + k);
            w.byte(OP_LOCAL_SET).u32(dst + k);
          }
          return;
        }
        this.pushOperand(instr, instr.src, false);
        this.endDst(instr, dst);
        return;
      }

      case "dup": {
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        const weak = isWeak(this.fn.locals[instr.src]!.type);
        w.byte(OP_LOCAL_GET).u32(src);
        w.byte(OP_LOCAL_TEE).u32(dst);
        w.byte(OP_CALL).u32(rt(weak ? FN_RHO_WEAK_DUP : FN_RHO_DUP));
        this.bumpCounters(1);
        return;
      }

      case "dupReg": {
        const reg = this.wIdx(instr.reg);
        if (reg === undefined) return;
        const weak = isWeak(this.fn.locals[instr.reg]!.type);
        w.byte(OP_LOCAL_GET).u32(reg);
        w.byte(OP_CALL).u32(rt(weak ? FN_RHO_WEAK_DUP : FN_RHO_DUP));
        this.bumpCounters(1);
        return;
      }

      case "dupGuarded": {
        // The tag-guarded word bump: expand under the element tag's variant
        // guard (the member form bumps the freshly loaded word, the
        // whole-group form the group slot's own word).
        this.emitGuardedWordOp(w, instr, true);
        return;
      }

      case "storeLocal": {
        // An accumulator-chain store is not emitted: the running value stays
        // on the operand stack (see the skipStore plan entries).
        if (this.plan.skipStore.has(instr)) return;
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        // A value-struct assignment is the group's plain member copies (the
        // group value never moves as a unit — there is no unit to move).
        const members = this.groupMembers(instr.dst);
        if (members !== undefined) {
          for (let k = 0; k < members.length; k++) {
            w.byte(OP_LOCAL_GET).u32(src + k);
            w.byte(OP_LOCAL_SET).u32(dst + k);
          }
          return;
        }
        this.pushOperand(instr, instr.src, false);
        w.byte(OP_LOCAL_SET).u32(dst);
        if (instr.dst !== instr.src) {
          this.zeroIfHeap(instr.src);
        }
        return;
      }

      // ------------------------------------------------------------------
      // Value structs: the group shapes. All three touch non-heap locals
      // only, and lower to plain local.get/local.set pairs — the zero-heap,
      // zero-RC performance law of the value lane.
      // ------------------------------------------------------------------

      case "groupInit": {
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        for (let k = 0; k < instr.fields.length; k++) {
          const field = instr.fields[k]!;
          const src = this.wIdx(field.src);
          if (src === undefined) continue;
          // The destination member slot's declared width is the member
          // list's own; a source temp typed at the member's rho type (a
          // literal decomposition's payload temp) reinterprets — the
          // guarded slot's i64 word and the f32 temp beside it ride the
          // bit-exact width cast, the same route every copy law spells.
          const srcW0 = this.fn.locals[field.src]?.wasm;
          const srcW = srcW0 === "none" || srcW0 === undefined ? field.wasm : srcW0;
          const dstW = this.groupMembers(instr.dst)?.[k]?.wasm ?? field.wasm;
          w.byte(OP_LOCAL_GET).u32(src);
          this.emitWidthCast(srcW, dstW);
          w.byte(OP_LOCAL_SET).u32(dst + k);
          this.zeroIfHeap(field.src);
        }
        return;
      }

      case "enumInit": {
        // The inline enum's group assembly: the tag word lands in member 0,
        // then each payload slot's words copy into the member span the
        // def's member layout names (a scalar slot is one word; a group
        // payload copies member-wise from its own consecutive slots).
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        w.byte(OP_I32_CONST).s32(instr.tag);
        w.byte(OP_LOCAL_SET).u32(dst);
        const dstType = this.fn.locals[instr.dst]?.type;
        if (dstType === undefined || dstType.kind !== "enum") return;
        instr.payloads.forEach((payload, slot) => {
          const src = this.wIdx(payload.src);
          if (src === undefined) return;
          const span = inlineEnumSlotSpan(dstType.def, slot);
          const srcMembers = this.groupMembers(payload.src);
          const words = srcMembers !== undefined ? srcMembers.length : 1;
          for (let k = 0; k < words; k++) {
            w.byte(OP_LOCAL_GET).u32(src + k);
            // The destination member slot is declared at the widest
            // variant's member width; a narrower variant's word reinterprets
            // to that declared type (the Err payload's tag word sits where
            // the Ok payload's f32 was laid out).
            const dstW = groupTypeMembers(dstType)?.[span.start + k]?.wasm;
            const srcW = srcMembers !== undefined ? srcMembers[k]?.wasm : payload.wasm;
            if (dstW !== undefined && srcW !== undefined) this.emitWidthCast(srcW, dstW);
            w.byte(OP_LOCAL_SET).u32(dst + span.start + k);
          }
          if (srcMembers === undefined) this.zeroIfHeap(payload.src);
        });
        return;
      }

      case "groupGet": {
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        // When the destination is itself a group (a whole nested group
        // field read), `dstMember` names its own slot; otherwise the scalar
        // destination takes the value whole.
        const dstMember = instr.dstMember ?? undefined;
        const dstSlot = dstMember !== undefined ? dst + dstMember : dst;
        // The guarded slot's word spells i64 (`inlineEnumMembers`' width
        // law) while a member temp typed at the rho type spells its own
        // width (a literal decomposition's f32 payload temp) — the copy
        // reinterprets between the source member's declared width and the
        // destination slot's own, bit-exact both ways, the same route every
        // narrower union word rides. Same-width copies emit no cast. The
        // widths read off the IR LOCALS' entries (the IR index, never the
        // wasm slot this wIdx mapping hands the operand — the two number
        // differently).
        const srcW = this.groupMembers(instr.src)?.[instr.member]?.wasm ?? instr.wasm;
        const dstW0 =
          dstMember !== undefined ? this.groupMembers(instr.dst)?.[dstMember]?.wasm : this.fn.locals[instr.dst]?.wasm;
        const dstW = dstW0 === "none" || dstW0 === undefined ? srcW : dstW0;
        w.byte(OP_LOCAL_GET).u32(src + instr.member);
        this.emitWidthCast(srcW, dstW);
        w.byte(OP_LOCAL_SET).u32(dstSlot);
        return;
      }

      case "groupSet": {
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        // The write twin of groupGet's cast law: the source local's own
        // width reinterprets to the destination member's declared width
        // (the IR entries again — the wasm slot the wIdx mapping hands the
        // operand numbers differently).
        const srcW0 = this.fn.locals[instr.src]?.wasm;
        const srcW = srcW0 === "none" || srcW0 === undefined ? instr.wasm : srcW0;
        const dstW = this.groupMembers(instr.dst)?.[instr.member]?.wasm ?? instr.wasm;
        w.byte(OP_LOCAL_GET).u32(src);
        this.emitWidthCast(srcW, dstW);
        w.byte(OP_LOCAL_SET).u32(dst + instr.member);
        this.zeroIfHeap(instr.src);
        return;
      }

      case "declareLocal": {
        const local = this.wIdx(instr.local);
        if (local === undefined) return;
        if (instr.init !== undefined) {
          // A value-struct binding takes its initializer member-wise (the
          // init temp is a group of the same shape).
          const members = this.groupMembers(instr.local);
          if (members !== undefined) {
            const init = this.wIdx(instr.init);
            if (init !== undefined) {
              for (let k = 0; k < members.length; k++) {
                w.byte(OP_LOCAL_GET).u32(init + k);
                w.byte(OP_LOCAL_SET).u32(local + k);
              }
            }
            return;
          }
          const init = this.wIdx(instr.init);
          if (init !== undefined && instr.init !== undefined) {
            this.pushOperand(instr, instr.init, false);
            w.byte(OP_LOCAL_SET).u32(local);
            if (instr.local !== instr.init) {
              this.zeroIfHeap(instr.init);
            }
          }
        } else if (this.isHeap(instr.local)) {
          w.byte(OP_I32_CONST).s32(0);
          w.byte(OP_LOCAL_SET).u32(local);
        }
        return;
      }

      case "binop": {
        const dst = this.wIdx(instr.dst);
        const lhs = this.wIdx(instr.lhs);
        const rhs = this.wIdx(instr.rhs);
        if (dst === undefined || lhs === undefined || rhs === undefined) return;
        if (isPlainIntegerDivision(instr)) {
          // The plain div/rem instruction would trap on a zero divisor (and,
          // for `/`, on the MIN/-1 overflow — never for a masked byte
          // division, whose operands are proven 0..255). Check first; the
          // record names the operands and the division site. The planner
          // never folds operands into these binops, so both locals are set.
          emitDivChecks(w, lhs, rhs, instr.wasm === "i64", instr.op === "div" && instr.mask === undefined, instr.span?.start ?? 0);
        }
        this.pushOperand(instr, instr.lhs, false);
        this.pushOperand(instr, instr.rhs, true);
        if (instr.wasm === "v128") {
          // SIMD: prefix byte + u32 sub-opcode, one instruction per operator.
          const enc = simdBinOpEnc(instr.op);
          if (enc === undefined) throw new Error(`internal: no SIMD opcode for binop '${instr.op}'`);
          this.usesV128 = true;
          w.byte(enc.prefix).u32(enc.sub);
        } else {
          // A while-condition comparison planned inverted (invertCmp): the
          // negated op feeds br_if directly and the test's `i32.eqz` is gone.
          w.byte(
            this.plan.invertCmp.has(instr)
              ? binOpOpcode(INVERT_CMP.get(instr.op)!, instr.wasm)
              : binOpOpcode(instr.op, instr.wasm),
          );
        }
        if (instr.mask) {
          // The narrow law: keep only the result's own width (byte/u16 mask,
          // i8/i16 sign-extend — see emitNarrowReduction).
          emitNarrowReduction(w, instr.mask);
        }
        if (overflowChecksEmit && isOverflowCheckedBinop(instr)) {
          // The debug build's overflow check runs on the wrapped result: tee
          // it into the destination slot (the raw shape's `endDst` store
          // below stays, harmlessly restocking the same value — and when the
          // planner deferred this set, the tee's copy keeps the value on the
          // operand stack for the paired consumer exactly as it was), run
          // the per-op test, and leave the stack as the raw shape had it.
          w.byte(OP_LOCAL_TEE).u32(dst);
          emitOverflowCheck(w, dst, lhs, rhs, instr.wasm === "i64", instr.op as "add" | "sub" | "mul", instr.span!.start);
        }
        this.endDst(instr, dst);
        return;
      }

      case "unop": {
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        const skipSrc = this.folds(instr).first === src;
        // One operand push shared by every unop arm: the plan's const-at-use
        // entry emits the constant's bytes; a folded pair's operand is already
        // on the stack; anything else is the plain local.get.
        const use = this.constAt(instr, instr.src);
        const pushSrc = (): void => {
          if (use !== undefined) {
            this.emitConstBytes(use.constInstr);
            return;
          }
          if (!skipSrc) w.byte(OP_LOCAL_GET).u32(src);
        };
        if (instr.op === "not") {
          pushSrc();
          w.byte(OP_I32_EQZ);
          this.endDst(instr, dst);
        } else if (instr.op === "neg") {
          // numeric negation
          switch (instr.wasm) {
            case "i32":
              w.byte(OP_I32_CONST).s32(0);
              pushSrc();
              w.byte(OP_I32_SUB);
              break;
            case "i64":
              w.byte(OP_I64_CONST).s64(0n);
              pushSrc();
              w.byte(OP_I64_SUB);
              break;
            case "f32":
              pushSrc();
              w.byte(OP_F32_NEG);
              break;
            case "f64":
              pushSrc();
              w.byte(OP_F64_NEG);
              break;
            case "v128":
              // f32x4.neg: per-lane sign flip, one SIMD instruction.
              pushSrc();
              this.usesV128 = true;
              w.byte(OP_PREFIX_0FD).u32(SUB_F32X4_NEG);
              break;
          }
          if (instr.mask) {
            // The narrow law: keep only the result's own width.
            emitNarrowReduction(w, instr.mask);
          }
          this.endDst(instr, dst);
        } else if (instr.wasm === "v128") {
          // The v128 unops: the family-spelled abs/neg/sqrt/rounding, the
          // trunc_sat/convert pairs, the extends and popcnt — the float
          // intrinsics' lane twins, each exactly one SIMD instruction. The
          // plain abs/sqrt spellings (the pre-family names) stay f32x4.
          const enc = simdUnOpEnc(instr.op);
          if (enc === undefined) throw new Error(`internal: no SIMD opcode for unop '${instr.op}'`);
          pushSrc();
          this.usesV128 = true;
          w.byte(enc.prefix).u32(enc.sub);
          this.endDst(instr, dst);
        } else if (instr.wasm === "i32" || instr.wasm === "i64") {
          // The integer bit-count intrinsics (clz/ctz/popcnt): exactly one
          // wasm instruction over the receiver's own width — i32.clz 0x67 /
          // i32.ctz 0x68 / i32.popcnt 0x69 and their i64 twins 0x79/0x7a/0x7b.
          // An all-zero operand answers the width (32 / 64); the result is the
          // receiver's own type, never a trap. (`not` and `neg` above are the
          // other two integer unops; sqrt/abs/... below are float-only.)
          const op: Record<string, number> =
            instr.wasm === "i32"
              ? { clz: OP_I32_CLZ, ctz: OP_I32_CTZ, popcnt: OP_I32_POPCNT }
              : { clz: OP_I64_CLZ, ctz: OP_I64_CTZ, popcnt: OP_I64_POPCNT };
          pushSrc();
          w.byte(op[instr.op] ?? OP_UNREACHABLE);
          this.endDst(instr, dst);
        } else {
          // Float intrinsic (sqrt/abs/floor/ceil/trunc/nearest): exactly one
          // wasm instruction, pinned to the wasm spec's semantics — f64.sqrt
          // is correctly rounded; abs flips only the sign bit (abs(-0) = +0);
          // floor/ceil/trunc keep signed zeros; nearest is round-half-to-even
          // (2.5 -> 2, -0.5 -> -0), never JavaScript's Math.round.
          const op: Record<string, number> =
            instr.wasm === "f32"
              ? { sqrt: OP_F32_SQRT, abs: OP_F32_ABS, floor: OP_F32_FLOOR, ceil: OP_F32_CEIL, trunc: OP_F32_TRUNC, nearest: OP_F32_NEAREST }
              : { sqrt: OP_F64_SQRT, abs: OP_F64_ABS, floor: OP_F64_FLOOR, ceil: OP_F64_CEIL, trunc: OP_F64_TRUNC, nearest: OP_F64_NEAREST };
          pushSrc();
          w.byte(op[instr.op] ?? OP_UNREACHABLE);
          this.endDst(instr, dst);
        }
        return;
      }

      case "convertInt": {
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        this.pushOperand(instr, instr.src, false);
        // i32 count widened for an i64 shift, or i64 count wrapped for an
        // i32/byte shift; both keep the low bits the shift count uses.
        w.byte(instr.to === "i64" ? OP_I64_EXTEND_I32_U : OP_I32_WRAP_I64);
        this.endDst(instr, dst);
        return;
      }

      case "simdSplat": {
        // One scalar broadcast into every lane (0xFD 15..20 per family) —
        // or, when the plan serves a constant at the operand, the whole
        // vector as one `v128.const` literal: the lane value replicated
        // (little-endian) across the sixteen payload bytes. The two
        // spellings answer the same vector; the literal is one instruction
        // instead of two and every consumer reads it as data (the engines
        // constant-fold through it on every tier).
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        const use = this.constAt(instr, instr.src);
        const scalarWasm =
          instr.lanes === "f32x4" ? "f32" : instr.lanes === "f64x2" ? "f64" : instr.lanes === "i64x2" ? "i64" : "i32";
        if (use !== undefined && use.constInstr.wasm === scalarWasm) {
          const value = use.constInstr.value;
          this.usesV128 = true;
          w.byte(OP_PREFIX_0FD).u32(SUB_V128_CONST);
          switch (instr.lanes) {
            case "f32x4": {
              const f = Number(value);
              w.f32(f).f32(f).f32(f).f32(f);
              break;
            }
            case "f64x2": {
              const f = Number(value);
              w.f64(f).f64(f);
              break;
            }
            case "i64x2": {
              const bits = BigInt(value) & 0xffffffffffffffffn;
              w.u64(bits).u64(bits);
              break;
            }
            case "i16x8": {
              const v = Number(value) & 0xffff;
              for (let i = 0; i < 8; i++) w.byte(v & 0xff).byte((v >>> 8) & 0xff);
              break;
            }
            case "i8x16": {
              const v = Number(value) & 0xff;
              for (let i = 0; i < 16; i++) w.byte(v);
              break;
            }
            default: {
              const bits = Number(value) >>> 0;
              w.rawU32(bits).rawU32(bits).rawU32(bits).rawU32(bits);
            }
          }
          this.endDst(instr, dst);
          return;
        }
        this.pushOperand(instr, instr.src, false);
        this.usesV128 = true;
        const splat = simdSplatEnc(instr.lanes);
        w.byte(splat.prefix).u32(splat.sub);
        this.endDst(instr, dst);
        return;
      }

      case "simdExtractLane": {
        // One lane read as a scalar; the lane index rides the instruction
        // (0xFD 21..34 + lane byte per family). The checker pinned the index
        // to the family's lane count.
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        this.pushOperand(instr, instr.src, false);
        this.usesV128 = true;
        const enc = simdLaneOpEnc(instr.lanes, false, instr.ext);
        w.byte(enc.prefix).u32(enc.sub).u32(instr.lane);
        this.endDst(instr, dst);
        return;
      }

      case "simdReplaceLane": {
        // dst = src with one lane overwritten by a scalar (0xFD + the
        // family's replace opcode + lane byte).
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        const value = this.wIdx(instr.value);
        if (dst === undefined || src === undefined || value === undefined) return;
        this.pushOperand(instr, instr.src, false);
        this.pushOperand(instr, instr.value, true);
        this.usesV128 = true;
        const enc = simdLaneOpEnc(instr.lanes, true);
        w.byte(enc.prefix).u32(enc.sub).u32(instr.lane);
        this.endDst(instr, dst);
        return;
      }

      case "simdBitSelect": {
        // v128.bitselect (0xFD 82): (a & mask) | (b & ~mask), the lane-blind
        // blend. The stack order is a, b, mask — the instruction pops mask
        // first.
        const dst = this.wIdx(instr.dst);
        const a = this.wIdx(instr.a);
        const b = this.wIdx(instr.b);
        const mask = this.wIdx(instr.mask);
        if (dst === undefined || a === undefined || b === undefined || mask === undefined) return;
        this.pushOperand(instr, instr.a, false);
        this.pushOperand(instr, instr.b, false);
        this.pushOperand(instr, instr.mask, false);
        this.usesV128 = true;
        w.byte(OP_PREFIX_0FD).u32(SUB_V128_BITSELECT);
        this.endDst(instr, dst);
        return;
      }

      case "simdShuffle": {
        // i8x16.shuffle (0xFD 13): the sixteen source bytes picked by the
        // sixteen compile-time lane immediates (the checker pinned each to
        // 0..31).
        const dst = this.wIdx(instr.dst);
        const a = this.wIdx(instr.a);
        const b = this.wIdx(instr.b);
        if (dst === undefined || a === undefined || b === undefined) return;
        this.pushOperand(instr, instr.a, false);
        this.pushOperand(instr, instr.b, false);
        this.usesV128 = true;
        w.byte(OP_PREFIX_0FD).u32(SUB_I8X16_SHUFFLE);
        for (const lane of instr.lanes) w.byte(lane);
        this.endDst(instr, dst);
        return;
      }

      case "convert": {
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        // An identity-pair consumer (`(a as i64) as i32` and its family)
        // reads the pair's ORIGINAL source and converts from the original
        // type — the widen's extend was dead (see FnPlan.pairFold).
        const pf = this.plan.pairFold.get(instr);
        const from = pf !== undefined ? pf.from : instr.from.kind === "prim" ? instr.from.name : undefined;
        const to = instr.to.kind === "prim" ? instr.to.name : undefined;
        if (pf !== undefined) {
          const pfSlot = this.wIdx(pf.src);
          if (pfSlot === undefined) return;
          w.byte(OP_LOCAL_GET).u32(pfSlot);
        } else {
          this.pushOperand(instr, instr.src, false);
        }
        // `saturated` paths write `dst` themselves (the float->narrow clamp
        // needs it as scratch) and leave nothing on the operand stack — the
        // plan's stack-shape folds refuse these rows as producers through
        // isSaturatedNarrowCast, so the flag and that guard stay in lockstep;
        // every other path falls through to the final store.
        let saturated = false;
        switch (from) {
          case "i32":
            if (to === "i64") {
              // The sign-fix fold (zeroExt): sext + conditional 2^32 add IS
              // the zero extension — the branchless spelling.
              w.byte(this.plan.zeroExt.has(instr) ? OP_I64_EXTEND_I32_U : OP_I64_EXTEND_I32_S);
            } else if (to === "f32") {
              w.byte(OP_F32_CONVERT_I32_S); // f32.convert_i32_s
            } else if (to === "f64") {
              w.byte(OP_F64_CONVERT_I32_S); // f64.convert_i32_s
            } else if (to === "byte") {
              // The low 8 bits are already exact when the operand is a plain
              // `x & 255` (plan.maskFold): the second mask is the identity.
              if (!this.plan.maskFold.has(instr)) {
                mask8(w);
              }
            } else if (to === "i8") {
              // Wrap into the signed 8-bit reading: the low byte's bit
              // pattern, sign-extended.
              reduce8Signed(w);
            } else if (to === "i16") {
              reduce16Signed(w);
            } else if (to === "u16") {
              mask16(w);
            } else if (to === "u64") {
              // The 32-bit sign-extended into the 64-bit word: i32 -1 as u64
              // is all ones (the value's two's-complement pattern IS the u64
              // value); the explicit crossing the widening lattice refuses
              // implicitly.
              w.byte(OP_I64_EXTEND_I32_S);
            }
            // i32 -> u32 needs no opcode: the cast is the bit-pattern wrap the
            // word already carries, and the type row says to read it unsigned.
            break;
          case "i64":
            if (to === "i32") {
              w.byte(OP_I32_WRAP_I64); // i32.wrap_i64
            } else if (to === "f32") {
              w.byte(OP_F32_CONVERT_I64_S); // f32.convert_i64_s
            } else if (to === "f64") {
              w.byte(OP_F64_CONVERT_I64_S); // f64.convert_i64_s
            } else if (to === "byte") {
              // Wrap to i32 first, then mask: the value is an integer, so the
              // low 8 bits of the wrapped value are exactly the byte value.
              w.byte(OP_I32_WRAP_I64);
              mask8(w);
            } else if (to === "i8") {
              w.byte(OP_I32_WRAP_I64);
              reduce8Signed(w);
            } else if (to === "i16") {
              w.byte(OP_I32_WRAP_I64);
              reduce16Signed(w);
            } else if (to === "u16") {
              w.byte(OP_I32_WRAP_I64);
              mask16(w);
            } else if (to === "u32") {
              // Same wrap: the low 32 bits ARE the u32 value.
              w.byte(OP_I32_WRAP_I64);
            }
            // i64 -> u64 needs no opcode: the same bits, read unsigned — the
            // explicit crossing the widening lattice refuses implicitly.
            break;
          case "f32":
            if (to === "f64") {
              w.byte(OP_F64_PROMOTE_F32); // f64.promote_f32
            } else if (to === "i32") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F32_S);
            } else if (to === "i64") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I64_TRUNC_SAT_F32_S);
            } else if (to === "u32") {
              // The UNSIGNED saturating truncation: 0..4294967295, NaN -> 0.
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F32_U);
            } else if (to === "u64") {
              // The UNSIGNED saturating truncation into the 64-bit word:
              // 0..2^64-1, NaN -> 0.
              w.byte(OP_PREFIX_0FC).u32(SUB_I64_TRUNC_SAT_F32_U);
            } else if (to === "i8") {
              // Saturate FIRST into -128..127 (the byte clamp law, one row
              // per narrow domain); wrap-then-extend would alias the wrapped
              // bits: 300.9 would become 44, not 127.
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F32_S);
              clampI32To(w, dst, -128, 127);
              saturated = true;
            } else if (to === "i16") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F32_S);
              clampI32To(w, dst, -32768, 32767);
              saturated = true;
            } else if (to === "u16") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F32_S);
              clampI32To(w, dst, 0, 65535);
              saturated = true;
            } else if (to === "byte") {
              // Saturate FIRST into 0..255: trunc_sat to i32 (NaN -> 0, values
              // clamped at the i32 bounds), then clamp to 0..255. Masking after
              // a plain wrap instead would alias the wrapped bits: 300.9 would
              // become 44, not 255. The clamp must see the untruncated value.
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F32_S);
              clamp0To255(w, dst);
              saturated = true;
            }
            break;
          case "f64":
            if (to === "f32") {
              w.byte(OP_F32_DEMOTE_F64); // f32.demote_f64
            } else if (to === "i32") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F64_S);
            } else if (to === "i64") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I64_TRUNC_SAT_F64_S);
            } else if (to === "u32") {
              // The UNSIGNED saturating truncation: 0..4294967295, NaN -> 0.
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F64_U);
            } else if (to === "u64") {
              // The UNSIGNED saturating truncation into the 64-bit word:
              // 0..2^64-1, NaN -> 0.
              w.byte(OP_PREFIX_0FC).u32(SUB_I64_TRUNC_SAT_F64_U);
            } else if (to === "i8") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F64_S);
              clampI32To(w, dst, -128, 127);
              saturated = true;
            } else if (to === "i16") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F64_S);
              clampI32To(w, dst, -32768, 32767);
              saturated = true;
            } else if (to === "u16") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F64_S);
              clampI32To(w, dst, 0, 65535);
              saturated = true;
            } else if (to === "byte") {
              // Same saturation-first rule as f32 -> byte: wrap-then-mask would
              // turn 300.9 into 44 instead of 255.
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F64_S);
              clamp0To255(w, dst);
              saturated = true;
            }
            break;
          case "byte":
            if (to === "i64" || to === "u64") {
              // byte is unsigned 0..255, so zero-extend (into i64, or into
              // the u64 word typed for the unsigned reading).
              w.byte(OP_I64_EXTEND_I32_U); // i64.extend_i32_u
            } else if (to === "f32") {
              // The UNSIGNED conversion: byte 255 is 255.0, never -1.0.
              w.byte(OP_F32_CONVERT_I32_U); // f32.convert_i32_u
            } else if (to === "f64") {
              w.byte(OP_F64_CONVERT_I32_U); // f64.convert_i32_u
            }
            // byte -> i32 and byte -> char need no opcode: the i32 already
            // holds the zero-extended value / the Latin-1 code point.
            // byte -> u32/u16/i16 are the same identities: the word already
            // holds the zero-extended value, now typed for the target's law.
            else if (to === "i8") {
              // byte 255 as i8 wraps to -1: the low byte read signed.
              reduce8Signed(w);
            }
            break;
          case "u32":
            if (to === "i64" || to === "u64") {
              // u32 is unsigned 0..2^32-1, so ZERO-extend into i64 (or into
              // the u64 word): the value 4294967295 widens to 4294967295,
              // never the signed -1. (The same extend_u instruction
              // byte -> i64 rides.)
              w.byte(OP_I64_EXTEND_I32_U); // i64.extend_i32_u
            } else if (to === "f32") {
              // The UNSIGNED conversion: an all-ones word is 4294967295.0.
              w.byte(OP_F32_CONVERT_I32_U); // f32.convert_i32_u
            } else if (to === "f64") {
              w.byte(OP_F64_CONVERT_I32_U); // f64.convert_i32_u
            }
            // u32 -> i32 needs no opcode: the same bits, read signed — the
            // explicit crossing the widening lattice refuses implicitly.
            // u32 -> u16/i8/i16 reduce the word to the narrow's width.
            else if (to === "byte") {
              mask8(w);
            } else if (to === "u16") {
              mask16(w);
            } else if (to === "i8") {
              reduce8Signed(w);
            } else if (to === "i16") {
              reduce16Signed(w);
            }
            break;
          case "u16":
            if (to === "i64" || to === "u64") {
              // u16 is unsigned 0..65535: zero-extend into i64 (or the u64
              // word).
              w.byte(OP_I64_EXTEND_I32_U);
            } else if (to === "f32") {
              w.byte(OP_F32_CONVERT_I32_U); // the unsigned read
            } else if (to === "f64") {
              w.byte(OP_F64_CONVERT_I32_U);
            } else if (to === "byte") {
              mask8(w);
            } else if (to === "i8") {
              reduce8Signed(w);
            } else if (to === "i16") {
              // u16 40000 as i16 wraps to -25536: the low 16 bits read signed.
              reduce16Signed(w);
            }
            // u16 -> i32/u32 are identities: the word already holds the value.
            break;
          case "i8":
          case "i16": {
            const narrowBits = from === "i8" ? 8 : 16;
            if (to === "i64" || to === "u64") {
              // The signed narrow SIGN-extends into i64 (i8 -1 is i64 -1) —
              // and into the u64 word, whose unsigned reading of the same
              // bits is the two's-complement value (i8 -1 as u64 is 2^64-1).
              w.byte(OP_I64_EXTEND_I32_S);
            } else if (to === "f32") {
              // The SIGNED read: i8 -1 is -1.0, never 255.0.
              w.byte(OP_F32_CONVERT_I32_S);
            } else if (to === "f64") {
              w.byte(OP_F64_CONVERT_I32_S);
            } else if (to === "byte" || to === "u16" || to === "u32") {
              // The unsigned target reads the low bits' pattern: i8 -1 as
              // byte is 255, as u16 is 65535, as u32 the identity (the word
              // already carries the two's-complement pattern).
              if (to === "byte") mask8(w);
              else if (to === "u16" && narrowBits === 8) mask16(w);
              // i8 -> u32 and i16 -> u32 are identities (the bit pattern IS
              // the u32 value); i16 -> u16 masks to 16 bits.
              else if (to === "u16" && narrowBits === 16) mask16(w);
            } else if (to === "i8" && narrowBits === 16) {
              reduce8Signed(w);
            } else if (to === "i16" && narrowBits === 8) {
              reduce16Signed(w);
            }
            // i8 -> i16/i32 and i16 -> i32 are identities: the canonical
            // sign-extended word already holds the value.
            break;
          }
          case "u64":
            if (to === "i32" || to === "u32") {
              // The wrap: the low 32 bits ARE the i32/u32 value.
              w.byte(OP_I32_WRAP_I64);
            } else if (to === "f32") {
              // The UNSIGNED read: an all-ones u64 is 18446744073709551615.0,
              // never -1.0.
              w.byte(OP_F32_CONVERT_I64_U); // f32.convert_i64_u
            } else if (to === "f64") {
              w.byte(OP_F64_CONVERT_I64_U); // f64.convert_i64_u
            } else if (to === "byte") {
              w.byte(OP_I32_WRAP_I64);
              mask8(w);
            } else if (to === "u16") {
              w.byte(OP_I32_WRAP_I64);
              mask16(w);
            } else if (to === "i8") {
              w.byte(OP_I32_WRAP_I64);
              reduce8Signed(w);
            } else if (to === "i16") {
              w.byte(OP_I32_WRAP_I64);
              reduce16Signed(w);
            }
            // u64 -> i64 needs no opcode: the same bits, read signed — the
            // explicit crossing the widening lattice refuses implicitly.
            break;
          case "char":
            if (to === "byte") {
              mask8(w); // low 8 bits of the scalar value
            }
            // char -> i32 is the identity: the i32 holds the scalar value.
            break;
        }
        // Identity casts (i32 as i32, byte as i32, char as i32, ...) move the
        // value unchanged; rejected pairs never reach the emitter.
        if (!saturated) {
          this.endDst(instr, dst);
        }
        return;
      }

      case "reinterpret": {
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        this.pushOperand(instr, instr.src, false);
        // `instr.wasm` is the SOURCE type; the result is its reinterpretation
        // twin: f64 <-> i64 and f32 <-> i32, no bits touched.
        switch (instr.wasm) {
          case "f64":
            w.byte(OP_I64_REINTERPRET_F64); // i64.reinterpret_f64
            break;
          case "i64":
            w.byte(OP_F64_REINTERPRET_I64); // f64.reinterpret_i64
            break;
          case "f32":
            w.byte(OP_I32_REINTERPRET_F32); // i32.reinterpret_f32
            break;
          case "i32":
            w.byte(OP_F32_REINTERPRET_I32); // f32.reinterpret_i32
            break;
        }
        this.endDst(instr, dst);
        return;
      }

      case "enumTag": {
        const dst = this.wIdx(instr.dst);
        const loc = this.wIdx(instr.local);
        if (dst === undefined || loc === undefined) return;
        // An INLINE enum local keeps its variant in member 0 (the group's
        // tag word): the read is one local.get — no memory, no shift.
        const localType = this.fn.locals[instr.local]?.type;
        if (localType !== undefined && isInlineEnum(localType)) {
          w.byte(OP_LOCAL_GET).u32(loc);
          this.endDst(instr, dst);
          return;
        }
        // A NICHE enum local: the word IS the value — 0 is the nullary
        // variant (None), the payload pointer the carrying one (Some). Two
        // instructions replace the boxed load+shift: `local.get; i32.eqz`
        // answers exactly None's index (1) when null and Some's index (0)
        // when not — getOrCreateOption declares Some first, so the niche
        // def's nullary variant sits at index 1. The defensive general form
        // (a select mapping the null test onto the def's actual indices)
        // covers a future producer that declares the nullary variant first;
        // no niche def today takes it.
        if (localType !== undefined && isNicheEnum(localType)) {
          const def = (localType as EnumType).def;
          const nullaryIdx = def.variants.findIndex((v) => v.slots.length === 0);
          const carryingIdx = def.variants.findIndex((v) => v.slots.length === 1);
          w.byte(OP_LOCAL_GET).u32(loc);
          if (nullaryIdx !== 1 || carryingIdx !== 0) {
            w.byte(OP_I32_CONST).s32(nullaryIdx);
            w.byte(OP_I32_CONST).s32(carryingIdx);
            w.byte(OP_I32_EQZ);
            w.byte(OP_SELECT);
          } else {
            w.byte(OP_I32_EQZ);
          }
          this.endDst(instr, dst);
          return;
        }
        // The boxed layout: the variant rides the type-tag word's high half
        // (packed by allocEnum) — an unsigned shift peels it back off the +8
        // word.
        w.byte(OP_LOCAL_GET).u32(loc);
        w.byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET);
        w.byte(OP_I32_CONST).s32(16);
        w.byte(OP_I32_SHR_U);
        this.endDst(instr, dst);
        return;
      }
      case "loadField":
      case "loadPayload": {
        const dst = this.wIdx(instr.dst);
        const loc = this.wIdx(instr.local);
        if (dst === undefined || loc === undefined) return;
        // A loadPayload whose SOURCE local is an INLINE enum copies the
        // payload words out of the group's own member slots (no memory): the
        // slot's member span comes from the def's member layout, and a group
        // destination (a value-struct or nested-enum payload) receives the
        // words member-wise.
        const srcMembers = this.groupMembers(instr.local);
        if (srcMembers !== undefined && instr.k === "loadPayload") {          const srcType = this.fn.locals[instr.local]!.type;
          const span = inlineEnumSlotSpan((srcType as EnumType).def, instr.slot);
          const dstMembers = this.groupMembers(instr.dst);
          if (dstMembers !== undefined) {
            // A whole-group payload copies member-wise; the plan never
            // defers a group destination, so the sets always run. A member
            // whose source slot was declared at the widest variant's width
            // reinterprets to its own type, the same law the scalar read
            // keeps below.
            for (let k = 0; k < dstMembers.length; k++) {
              w.byte(OP_LOCAL_GET).u32(loc + span.start + k);
              this.emitWidthCast(srcMembers[span.start + k]?.wasm ?? dstMembers[k]!.wasm, dstMembers[k]!.wasm);
              w.byte(OP_LOCAL_SET).u32(dst + k);
            }
            return;
          }
          // A scalar payload: the word pushes (or rides the plan's deferred
          // set into the consumer, the same shape the boxed load keeps).
          // The slot's declared width is the WIDEST variant's member; a
          // narrower variant's read of a differently-typed word reinterprets
          // (the Err payload's tag word sits where the Ok payload's f32 was
          // laid out — same bytes, this read's own type).
          const srcWasm = srcMembers[span.start]?.wasm ?? instr.wasm;
          w.byte(OP_LOCAL_GET).u32(loc + span.start);
          this.emitWidthCast(srcWasm, instr.wasm);
          this.endDst(instr, dst);
          return;
        }
        // A loadPayload whose SOURCE local is a NICHE enum: the payload IS
        // the local — the word moves with one local.get (no memory, no
        // offset). The RC plumbing around it is repr-blind: the rc pass
        // spelled the dup (heap slot) or the borrow rewrite, and the
        // container's own reference releases through the same null-safe
        // `rho_drop` a boxed container's word took — for the niche word that
        // call releases the pointee directly, which is exactly the value's
        // one object.
        if (instr.k === "loadPayload" && isNicheEnum(this.fn.locals[instr.local]?.type ?? { kind: "error" })) {
          w.byte(OP_LOCAL_GET).u32(loc);
          this.endDst(instr, dst);
          return;
        }
        // A value-struct FIELD of a heap object loads member-wise: member k
        // reads memory at (offset + m.offset) into the destination group's
        // own slot k. No RC traffic — the members are scalars. An inline
        // ENUM field of a heap object rides the same branch (its group
        // destination spans the tag word plus the payload words). A PACKED
        // def's member list carries byte offsets and byte widths — the
        // member read picks the direct form when the static address stays
        // natural-aligned, the byte-assembly when it does not (a `u16` at
        // an odd byte loads two bytes and shifts).
        const dstMembers = this.groupMembers(instr.dst);
        if (dstMembers !== undefined) {
          for (let k = 0; k < dstMembers.length; k++) {
            const m = dstMembers[k]!;
            const slot = groupMemberSlot(m);
            emitPackedLoadInto(w, () => {
              w.byte(OP_LOCAL_GET).u32(loc);
            }, slot, packedOffsetAligned(instr.offset + m.offset, slot.size), instr.offset + m.offset);
            w.byte(OP_LOCAL_SET).u32(dst + k);
          }
          return;
        }
        w.byte(OP_LOCAL_GET).u32(loc);
        emitMemLoad(w, instr.wasm, instr.offset);
        this.endDst(instr, dst);
        return;
      }

      case "loadPacked": {
        // A packed member load through a dynamic address (a view field's
        // read): the address local re-materializes per assembled byte; the
        // static offset's alignment picks the direct form or the
        // byte-assembly, the same law the packed group families speak.
        const addr = this.wIdx(instr.addr);
        const dstIdx = this.wIdx(instr.dst);
        if (addr === undefined || dstIdx === undefined) return;
        emitPackedLoadInto(
          w,
          () => {
            w.byte(OP_LOCAL_GET).u32(addr);
          },
          instr.bytes === 1
            ? { size: 1, wasm: "i32", byte: true, ...(instr.signed === true ? { signed: true } : {}) }
            : instr.bytes === 2
              ? { size: 2, wasm: "i32", half: true, ...(instr.signed === true ? { signed: true } : {}) }
              : { size: instr.bytes, wasm: instr.wasm },
          packedOffsetAligned(instr.offset, instr.bytes),
          instr.offset,
        );
        w.byte(OP_LOCAL_SET).u32(dstIdx);
        return;
      }
      case "storePacked": {
        // A packed member store through a dynamic address (a view field's
        // write): the address and the value re-materialize per assembled
        // byte — both are locals the site still holds.
        const addr = this.wIdx(instr.addr);
        const src = this.wIdx(instr.src);
        if (addr === undefined || src === undefined) return;
        emitPackedStoreFrom(
          w,
          () => {
            w.byte(OP_LOCAL_GET).u32(addr);
          },
          () => {
            w.byte(OP_LOCAL_GET).u32(src);
          },
          instr.bytes === 1
            ? { size: 1, wasm: "i32", byte: true }
            : instr.bytes === 2
              ? { size: 2, wasm: "i32", half: true }
              : { size: instr.bytes, wasm: instr.wasm },
          packedOffsetAligned(instr.offset, instr.bytes),
          instr.offset,
        );
        return;
      }
      case "storeField": {
        const loc = this.wIdx(instr.local);
        const src = this.wIdx(instr.src);
        if (loc === undefined || src === undefined) return;
        // A value-struct FIELD stores member-wise: the source group's slot k
        // writes memory at (offset + m.offset) — the same offsets the
        // layout laid the members inline at, the packed byte widths and the
        // alignment form the load side speaks.
        const srcMembers = this.groupMembers(instr.src);
        if (srcMembers !== undefined) {
          for (let k = 0; k < srcMembers.length; k++) {
            const m = srcMembers[k]!;
            const slot = groupMemberSlot(m);
            emitPackedStoreFrom(w, () => {
              w.byte(OP_LOCAL_GET).u32(loc);
            }, () => {
              w.byte(OP_LOCAL_GET).u32(src + k);
            }, slot, packedOffsetAligned(instr.offset + m.offset, slot.size), instr.offset + m.offset);
          }
          return;
        }
        w.byte(OP_LOCAL_GET).u32(loc);
        w.byte(OP_LOCAL_GET).u32(src);
        emitMemStore(w, instr.wasm, instr.offset);
        this.zeroIfHeap(instr.src);
        return;
      }

      case "dropField": {
        const loc = this.wIdx(instr.local);
        if (loc === undefined) return;
        w.byte(OP_LOCAL_GET).u32(loc);
        w.byte(OP_I32_LOAD).u32(2).u32(instr.offset);
        w.byte(OP_CALL).u32(rt(instr.weak ? FN_RHO_WEAK_DROP : FN_RHO_DROP));
        this.bumpCounters(2);
        return;
      }

      case "dropFieldGuarded": {
        // The field's embedded guarded group releases under the field's own
        // tag word ((mask >> tag) & 1 — the tag sits at the field's start,
        // each handle word at the field's start plus the guard's member
        // offset), then the released word zeroes. The drop walk's
        // struct-field law, spelled at an overwrite site. A field whose
        // VALUE STRUCT layout reaches a guarded enum releases depth-first
        // under each embedding's tag (the memory-space site walk the drop
        // runtime's struct arm spells).
        const loc = this.wIdx(instr.local);
        if (loc === undefined) return;
        const baseType = this.fn.locals[instr.local]?.type;
        if (baseType === undefined || baseType.kind !== "struct") return;
        const field = fieldAtOffset(baseType.def, instr.offset);
        if (field === undefined) return;
        if (field.type.kind === "enum" && field.type.def.inline === true) {
          const guards = inlineEnumGuardSlots((field.type as EnumType).def);
          for (const g of guards) {
            w.byte(OP_I32_CONST).s32(g.mask);
            w.byte(OP_LOCAL_GET).u32(loc);
            w.byte(OP_I32_LOAD).u32(2).u32(instr.offset >>> 0);
            w.byte(OP_I32_SHR_U);
            w.byte(OP_I32_CONST).s32(1);
            w.byte(OP_I32_AND);
            w.byte(OP_IF).byte(BLOCK_VOID);
            w.byte(OP_LOCAL_GET).u32(loc);
            if (g.wide) {
              w.byte(OP_I64_LOAD).u32(3).u32((instr.offset + g.offset) >>> 0);
              w.byte(OP_I32_WRAP_I64);
            } else {
              w.byte(OP_I32_LOAD).u32(2).u32((instr.offset + g.offset) >>> 0);
            }
            w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
            w.byte(OP_LOCAL_GET).u32(loc);
            if (g.wide) {
              w.byte(OP_I64_CONST).s32(0);
              w.byte(OP_I64_STORE).u32(3).u32((instr.offset + g.offset) >>> 0);
            } else {
              w.byte(OP_I32_CONST).s32(0);
              w.byte(OP_I32_STORE).u32(2).u32((instr.offset + g.offset) >>> 0);
            }
            w.byte(OP_END);
            this.bumpCounters(2);
          }
          return;
        }
        if (field.type.kind === "struct" && isGuardedSpanRowType(field.type)) {
          const sites = guardedGroupSpillSites(field.type, instr.offset, new Set());
          emitGuardedSpillSites(w, loc, sites);
          for (const site of sites) this.bumpCounters(2);
        }
        return;
      }

      case "closureKeepAlive": {
        // The closures-out crossing's keep-alive: one registration of the
        // closure object into the module-side table (the helper dups inside
        // its own body — the RC passes see a borrowed read, no traffic
        // here). `rho_js_release` drops the row when the host is done.
        const loc = this.wIdx(instr.src);
        if (loc === undefined) return;
        w.byte(OP_LOCAL_GET).u32(loc);
        w.byte(OP_CALL).u32(rt(FN_CLOSURE_REGISTER));
        return;
      }

      case "drop": {
        const loc = this.wIdx(instr.local);
        if (loc === undefined) return;
        const weak = isWeak(this.fn.locals[instr.local]!.type);
        w.byte(OP_LOCAL_GET).u32(loc);
        w.byte(OP_CALL).u32(rt(weak ? FN_RHO_WEAK_DROP : FN_RHO_DROP));
        this.bumpCounters(2);
        w.byte(OP_I32_CONST).s32(0);
        w.byte(OP_LOCAL_SET).u32(loc);
        return;
      }

      case "dropGuarded": {
        // The tag-guarded word release: expand under the element tag's
        // variant guard, zeroing the word after (the next variant's scalar
        // write never meets a stale pointer).
        this.emitGuardedWordOp(w, instr, false);
        return;
      }

      case "call": {
        const inline = this.plan.elementInline.get(instr);
        if (inline !== undefined) {
          this.emitElementAccess(instr, inline);
          return;
        }
        // The coverage build's statement boundary (`covSlot` stamp): the
        // slot's counter increment, emitted BEFORE any callee resolution —
        // a coverage-only build declares no `rho_debug.step` extern at all,
        // so the stamped call's name has no index to find and the stamp is
        // the whole instruction. When the step hook rides the same build
        // (`debugStep` stamp too), the increment lands first and the
        // spill-and-call expansion below follows it. The source map's
        // boundary marker (`smStmt` stamp) answers the same way: one mapping
        // recorded, no code emitted — a source-map build declares no step
        // extern either, so the stamp is the whole instruction.
        if (instr.covSlot !== undefined && covEmitBase >= 0) {
          this.bumpCoverage(instr.covSlot);
        }
        if (instr.smStmt !== undefined) {
          this.markSource(instr.smStmt);
        }
        if (
          (instr.covSlot !== undefined && covEmitBase >= 0) ||
          instr.smStmt !== undefined
        ) {
          if (instr.debugStep === undefined || debugStepEmit === undefined) return;
        }
        // The core route's raw memory inlines (the bootstrap vocabulary's
        // address group, fe-access's RAW_INLINE): no runtime body exists, so
        // the plan never sees the site — the lowered name expands here to its
        // one plain memory instruction over the call's own argument pushes.
        // The checker pins the names and their arities; no dup/drop/flag or
        // bounds planning rides (raw scalar words, the caller's addresses).
        const raw = RAW_INLINE.get(instr.func);
        if (raw !== undefined) {
          this.emitRawInline(instr, raw, (what) => {
            throw new Error(`internal: raw memory call '${instr.func}' has no wasm ${what} local`);
          });
          return;
        }
        const calleeDef = this.allFuncs?.get(instr.func);
        const optionalExt = calleeDef?.extern?.optional;
        const calleeIdx = this.funcIndices.get(instr.func);
        if (calleeIdx === undefined && optionalExt === undefined) {
          // Every user function the reachability walk kept and every runtime
          // helper `collectCalled` saw has an index; a call that names neither
          // is an internal bug (a misnamed helper would emit nothing here and
          // corrupt the operand stack silently). An OPTIONAL extern is the one
          // legal miss: it contributes no import, so `funcIndices` holds no
          // index and the dispatch below goes through its table slot instead.
          throw new Error(`internal: call to '${instr.func}' has no function index`);
        }
        // The instrumented build's step hook (debugStepEmit set, the call
        // stamped with its site id): spill the site's visible locals into
        // the frame's shadow block, push the (frame, stmt) ids and make the
        // import call. The step extern carries no rho frame, so it never
        // rides the shadow-stack push below. (A debugStep stamp never rides
        // an optional-extern call — the step sites are compiler-generated,
        // and no generated callee is optional.)
        if (instr.debugStep !== undefined && debugStepEmit !== undefined) {
          this.emitDebugStep(instr, calleeIdx!);
          return;
        }
        // The debug build's shadow entry goes on BEFORE the arguments, and
        // only when the callee has a rho frame to pop it: a user function or
        // hoisted closure body pops on its own return paths. A runtime
        // helper reached as an IR call (a constructor, a push's grow path) or
        // an extern import has no rho return path, so it neither pushes nor
        // pops — the shadow stack holds exactly the rho frames.
        const callee = this.allFuncs?.get(instr.func);
        const calleeHasRhoFrame = callee !== undefined && callee.extern === undefined;
        // The unwind build's exit handoff: `std/process`'s
        // procExitHost import never runs at the call site — its host shim
        // throws a JS exception, which no try_table can catch, so calling it
        // here would abandon every frame without cleanup. The call throws
        // the module's exit tag (the status word is the tag's parameter);
        // the unwinding runs every pad down to the export boundary, and the
        // boundary's exit landing makes the SAME host call. No shadow entry
        // either: the call leaves this frame through the unwinding, and the
        // boundary's restore resets the count.
        if (unwindEmit && fnProcExitHost >= 0 && calleeIdx === fnProcExitHost) {
          for (const arg of instr.args) {
            const idx = this.wIdx(arg);
            if (idx !== undefined) w.byte(OP_LOCAL_GET).u32(idx);
          }
          w.byte(OP_THROW).u32(exitTagEmit);
          return;
        }
        if (traceEmit && calleeHasRhoFrame) {
          this.pushTraceEntry(instr.span?.start ?? 0);
        }
        // A checked access helper stages its call site's source offset for the
        // cold trap path inside the helper (which cannot know the site). Zero
        // when the lowerer carried no span, so a location is never stale.
        // The group-array helpers trap from inside their bodies exactly like
        // the checked scalar runtime family: a checked get/set/pop stages its
        // call site's source offset (an unchecked twin stages nothing).
        const groupHelper = parseGroupArrayHelper(instr.func);
        const groupTrapStaged =
          groupHelper !== undefined &&
          !groupHelper.unchecked &&
          (groupHelper.kind === "get" || groupHelper.kind === "set" || groupHelper.kind === "pop");
        const fixTrapStaged = parseFixArrayHelper(instr.func) !== undefined;
        // The struct-array lever's checked s get/set/pop stage the same way
        // (their bodies carry the staged bounds check; an unchecked twin
        // stages nothing).
        const unboxedHelper = parseUnboxedArrayHelper(instr.func);
        const unboxedTrapStaged =
          unboxedHelper !== undefined &&
          !unboxedHelper.unchecked;
        if (TRAP_STAGE_FUNCS.has(instr.func) || groupTrapStaged || fixTrapStaged || unboxedTrapStaged) {
          w.byte(OP_I32_CONST).s32(instr.span?.start ?? 0);
          w.byte(OP_GLOBAL_SET).u32(GLOBAL_TRAP_OFFSET);
        }
        const foldArg = this.folds(instr).first;
        // An OPTIONAL extern's call site guards its table slot BEFORE the
        // arguments emit: the operand stack stays empty at the `if`, and an
        // unbound slot traps here with the kind-12 record naming the extern —
        // the compile knew this trap was possible, so the record is the
        // located one (the site stages into the trap-offset global first).
        // A bound slot falls through to the dispatch, which pushes the
        // arguments and goes through `call_indirect` on table 1.
        if (optionalExt !== undefined) {
          emitOptionalExternGuard(w, optionalExt, instr.span?.start ?? 0, rt(FN_RHO_TRAP));
        }
        for (let i = 0; i < instr.args.length; i++) {
          const idx = this.wIdx(instr.args[i]!);
          if (idx === undefined || idx === foldArg) continue;
          // An fn-typed parameter of an extern crosses as TWO words: the
          // boundary thunk's table slot (a constant, remapped through the
          // table compaction like every stored slot) and the closure object
          // pointer. The keep-alive instruction the lowering emitted just
          // before this call already registered the object; the import's
          // flattened signature reads (slot, env) in this order.
          const fnSlot = instr.fnSlots?.[i];
          if (fnSlot !== undefined) {
            w.byte(OP_I32_CONST).s32(this.slotRemap?.get(fnSlot) ?? fnSlot);
            w.byte(OP_LOCAL_GET).u32(idx);
            continue;
          }
          // A const-at-use argument emits its constant's bytes (the planner
          // only pairs arguments whose case emits them verbatim — no
          // argConv conversion rides).
          const argUse = this.constAt(instr, instr.args[i]!);
          if (argUse !== undefined) {
            this.emitConstBytes(argUse.constInstr);
            continue;
          }
          // A value-struct argument expands to one operand per member, in
          // the member order the callee's flattened signature reads.
          const groupMembers = this.groupMembers(instr.args[i]!);
          if (groupMembers !== undefined) {
            for (let k = 0; k < groupMembers.length; k++) {
              w.byte(OP_LOCAL_GET).u32(idx + k);
            }
            continue;
          }
          w.byte(OP_LOCAL_GET).u32(idx);
          // Split or widen an i64 key local to match the callee parameter.
          switch (instr.argConv?.[i]) {
            case "lo32":
              w.byte(OP_I32_WRAP_I64);
              break;
            case "hi32":
              w.byte(OP_I64_CONST).s64(32n);
              w.byte(OP_I64_SHR_U);
              w.byte(OP_I32_WRAP_I64);
              break;
            case "ext64":
              w.byte(OP_I64_EXTEND_I32_U);
              break;
            case "f32bits":
              // An f32 value riding a word-typed runtime helper: same 4
              // bytes, reinterpreted as i32 for the call.
              w.byte(OP_I32_REINTERPRET_F32);
              break;
          }
        }
        // Ownership of heap args transfers to callee: clear caller temp slots.
        // A borrowed receiver stays with the caller — clearing it would sever
        // the local's own reference, so it is skipped. A fully borrowed call
        // (`borrowArgs`) reads every operand without taking any, so none of
        // its slots clears either.
        if (instr.borrowArgs !== true) {
          for (let i = instr.borrowRecv === true ? 1 : 0; i < instr.args.length; i++) {
            this.zeroIfHeap(instr.args[i]!);
          }
        }
        // The dispatch: an OPTIONAL extern goes through its table slot
        // (guarded above), every other callee through its direct index.
        if (optionalExt !== undefined) {
          // The dispatch's own signature — the flat (params) -> (result)
          // shape the import would have carried — interned with the slot
          // assignment; interning is a table lookup, so this reads the same
          // index back.
          const typeIdx = this.types.intern(
            calleeDef!.params.filter((p) => p.wasm !== "none").map((p) => valTypeByte(p.wasm as WasmVal)),
            calleeDef!.wasmRet === "none" ? [] : [valTypeByte(calleeDef!.wasmRet)],
          );
          w.byte(OP_I32_CONST).s32(optionalExt.slot);
          w.byte(OP_CALL_INDIRECT).u32(typeIdx).byte(0x01); // table 1: the optional externs
        } else {
          w.byte(OP_CALL).u32(calleeIdx!);
          // A call to an allocating runtime helper (rho_array_push's growth,
          // a map insert's slot, a constructor) is an allocation this
          // function's code caused: the counter records it at the call site.
          // A user callee's internal allocations count in the callee's own
          // row, never twice.
          if (this.counters !== undefined && this.counters.allocating.has(calleeIdx!)) {
            this.bumpCounters(0);
          }
        }
        // The value-struct `mut self` call's writeback: the extra results —
        // the method's final `self` members — sit on TOP of the operand
        // stack (the callee pushed them after the declared ones), so they
        // collect FIRST, one local.set per member, last member first. The
        // writeback destination's member slots then hold the fresh group;
        // the lowerer's store sequence writes it through the receiver place.
        const dst2Members = instr.dst2 !== undefined ? this.groupMembers(instr.dst2) : undefined;
        if (dst2Members !== undefined) {
          const dst2 = this.wIdx(instr.dst2!);
          if (dst2 !== undefined) {
            for (let k = dst2Members.length - 1; k >= 0; k--) {
              w.byte(OP_LOCAL_SET).u32(dst2 + k);
            }
          } else if (dst2Members.length > 0) {
            for (let k = 0; k < dst2Members.length; k++) {
              w.byte(OP_DROP);
            }
          }
        }
        // A value-struct result collects member-wise: the call answers N wasm
        // values laid on the operand stack FIRST member at the BOTTOM (the
        // flattened order the callee's signature spelled), so the sets pop
        // from the top — the LAST member's slot first, member 0's last. The
        // zero-RC collect, the mirror of the return path that pushed member
        // 0 first. The plan never defers a group destination, so the sets
        // always run.
        const dstMembers = instr.dst !== undefined ? this.groupMembers(instr.dst) : undefined;
        if (dstMembers !== undefined) {
          const dst = this.wIdx(instr.dst!);
          if (dst !== undefined) {
            for (let k = dstMembers.length - 1; k >= 0; k--) {
              // The call's resultConv reinterprets the LAST result before it
              // lands (an f32 value riding a word-typed runtime answer — the
              // inline Option flavors' bitsf32 collect).
              if (instr.resultConv === "bitsf32" && k === dstMembers.length - 1) {
                w.byte(OP_F32_REINTERPRET_I32);
              }
              w.byte(OP_LOCAL_SET).u32(dst + k);
            }
          } else if (dstMembers.length > 0) {
            for (let k = 0; k < dstMembers.length; k++) {
              w.byte(OP_DROP);
            }
          }
          return;
        }
        if (instr.dst !== undefined) {
          const dst = this.wIdx(instr.dst);
          if (dst !== undefined) {
            if (instr.resultConv === "bitsf32") {
              // A word-typed runtime helper handing back f32 bits: the value
              // reinterprets to f32 before it lands in the f32-typed temp.
              w.byte(OP_F32_REINTERPRET_I32);
            }
            if (this.isRichExternResult(instr.func)) {
              // A rich extern result enters the module OWNED (the host
              // allocated it through rho_abi_alloc at strong RC 1 — see
              // wasm/abiwrappers.ts), and 0 is the one value no object can
              // occupy: the host's allocation-failure report. Store the
              // pointer (a tee when the planner folded this set into a
              // consuming push — the stack keeps the value either way),
              // re-read it, and branch to the cold path on zero; the cold
              // path fills the trap record with kind 6 and the call site's
              // own offset (the lowerer carried the span). A scalar result
              // of 0 is an ordinary value and never checked.
              if (this.plan.deferSet.has(instr)) {
                w.byte(OP_LOCAL_TEE).u32(dst);
              } else {
                w.byte(OP_LOCAL_SET).u32(dst);
              }
              w.byte(OP_LOCAL_GET).u32(dst);
              w.byte(OP_I32_EQZ);
              w.byte(OP_IF).byte(BLOCK_VOID);
              w.byte(OP_I32_CONST).s32(TRAP_KIND_EXTERN);
              w.byte(OP_I32_CONST).s32(0);
              w.byte(OP_I32_CONST).s32(0);
              w.byte(OP_I32_CONST).s32(instr.span?.start ?? 0);
              w.byte(OP_I32_CONST).s32(0);
              w.byte(OP_I32_CONST).s32(0);
              if (instr.span !== undefined) this.markSource(instr.span.start);
              w.byte(OP_CALL).u32(rt(FN_RHO_TRAP));
              w.byte(OP_END);
            } else {
              this.endDst(instr, dst);
            }
          }
        } else {
          // If callee returned values that caller ignored, drop them from
          // the stack — one per flattened result (1 or 0 for every runtime
          // helper, extern and scalar callee; N only for a discarded
          // value-struct result). The extra self members a `dst2` site
          // already collected above do not drop again.
          let slots = this.calleeResultSlots(instr.func);
          if (dst2Members !== undefined) slots -= dst2Members.length;
          for (let k = 0; k < slots; k++) {
            w.byte(OP_DROP);
          }
        }
        return;
      }

      case "allocClosure": {
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        // The static-closures fold: a NON-CAPTURING site's value is its
        // immortal pool block's address — one `i32.const`, no allocation, no
        // slot store (the block carries the remapped slot at +12) and no RC
        // traffic (`rho_dup`/`rho_drop`/the weak twins range-check the
        // address out below the heap start, the string-literal pool's law).
        // The map exists only on a `staticClosures` build; capturing sites
        // and every off-build site fall through to the heap shape.
        const poolAddr = closurePoolEmit?.get(instr);
        if (poolAddr !== undefined) {
          w.byte(OP_I32_CONST).s32(poolAddr);
          segRefEmit?.(poolAddr);
          w.byte(OP_LOCAL_SET).u32(dst);
          return;
        }
        w.byte(OP_I32_CONST).s32(instr.size);
        w.byte(OP_I32_CONST).s32(instr.typeId);
        emitAllocSiteArg(w, instr.site ?? 0);
        w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
        this.bumpCounters(0);
        w.byte(OP_LOCAL_SET).u32(dst);
        // Funcref-table slot of the hoisted body at +12 (renumbered when the
        // reachability pass compacted the table).
        w.byte(OP_LOCAL_GET).u32(dst);
        w.byte(OP_I32_CONST).s32(this.slotRemap?.get(instr.fnSlot) ?? instr.fnSlot);
        w.byte(OP_I32_STORE).u32(2).u32(CLOSURE_FN_SLOT_OFFSET);
        for (const capture of instr.captures) {
          const src = this.wIdx(capture.src);
          if (src === undefined) continue;
          w.byte(OP_LOCAL_GET).u32(dst);
          // A group capture's member entry adds its member index to the
          // source's base slot — the consecutive-slot law the group copy
          // shapes (loadLocal/storeLocal) already speak.
          w.byte(OP_LOCAL_GET).u32(src + (capture.member ?? 0));
          emitMemStore(w, capture.wasm, capture.offset);
          this.zeroIfHeap(capture.src);
        }
        return;
      }

      case "allocDyn": {
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        // rho_alloc(size, typeId): the same closure-object shape; the type tag
        // routes rho_drop at the payload (a single capture slot at +16).
        w.byte(OP_I32_CONST).s32(instr.size);
        w.byte(OP_I32_CONST).s32(instr.typeId);
        emitAllocSiteArg(w, instr.site ?? 0);
        w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
        this.bumpCounters(0);
        w.byte(OP_LOCAL_SET).u32(dst);
        // Vtable base at +12 (renumbered when the reachability pass compacted
        // the table): the first of vtableCount consecutive trait-method slots.
        w.byte(OP_LOCAL_GET).u32(dst);
        w.byte(OP_I32_CONST).s32(this.slotRemap?.get(instr.vtableSlot) ?? instr.vtableSlot);
        w.byte(OP_I32_STORE).u32(2).u32(CLOSURE_FN_SLOT_OFFSET);
        // Payload at +16: a strong reference consumed here, or an inline
        // enum's group stored member-wise — the capture-span law the method
        // value env and the closure captures already speak. The box IS the
        // identity the vtable carrier needs: no heap reference from the
        // value, the whole group lives in the span, and the thunk reads it
        // back member-wise (the loadField group path) with the guarded
        // handle's own count bump (the rc pass's dupGuarded). A group row is
        // never zeroed on the move — the row's words stay bit-valid, the rc
        // state machine carries the ownership claim to the box's drop.
        const src = this.wIdx(instr.payload);
        if (src !== undefined) {
          const members = this.groupMembers(instr.payload);
          if (members !== undefined) {
            members.forEach((m, k) => {
              w.byte(OP_LOCAL_GET).u32(dst);
              w.byte(OP_LOCAL_GET).u32(src + k);
              emitMemStore(w, m.wasm, (instr.payloadOffset + m.offset) >>> 0);
            });
          } else {
            w.byte(OP_LOCAL_GET).u32(dst);
            w.byte(OP_LOCAL_GET).u32(src);
            emitMemStore(w, instr.payloadWasm, instr.payloadOffset);
            this.zeroIfHeap(instr.payload);
          }
        }
        return;
      }

      case "callIndirect": {
        const callee = this.wIdx(instr.callee);
        const slot = this.wIdx(instr.slot);
        if (callee === undefined || slot === undefined) return;
        // The debug build's shadow entry rides an indirect call too: the
        // dispatch target is only known at run time, but the frame the entry
        // describes (this function, at this call site) is not. The callee —
        // always a rho function (a hoisted closure body or a fn-reference
        // thunk) — pops the entry on its own return paths.
        if (traceEmit) {
          this.pushTraceEntry(instr.span?.start ?? 0);
        }
        // The static signature (env first) selects the type index; it was
        // interned during the pre-pass before the type section was written.
        // A value-struct result's flattened member widths ride `retWasmList`
        // (the lowerer recorded them); every scalar result keeps the
        // single-width shape.
        const params = [ValType.I32, ...instr.paramWasm.map((t) => valTypeByte(t))];
        const results = instr.retWasmList !== undefined
          ? instr.retWasmList.map((t) => valTypeByte(t))
          : instr.retWasm === "none"
            ? []
            : [valTypeByte(instr.retWasm)];
        const typeIdx = this.types.intern(params, results);
        // Stack shape: [env, args..., tableSlot]. call_indirect pops the
        // element index on top, then the arguments, then the env parameter.
        w.byte(OP_LOCAL_GET).u32(callee);
        // A borrowed callee (the mut dyn dispatch, the fn-value call) stays
        // with the caller — clearing the slot would sever the local's own
        // reference, whose frame-end drop balances the dup the capture read
        // took. The consumed law clears it exactly as the plain call's arg
        // walk does.
        if (instr.borrowRecv !== true) {
          this.zeroIfHeap(instr.callee);
        }
        for (const arg of instr.args) {
          const idx = this.wIdx(arg);
          if (idx === undefined) continue;
          // Value-struct arguments expand member-wise, matching the
          // flattened `paramWasm` the lowerer recorded for the signature.
          const members = this.groupMembers(arg);
          if (members !== undefined) {
            for (let k = 0; k < members.length; k++) {
              w.byte(OP_LOCAL_GET).u32(idx + k);
            }
            continue;
          }
          w.byte(OP_LOCAL_GET).u32(idx);
        }
        for (const arg of instr.args) {
          this.zeroIfHeap(arg);
        }
        w.byte(OP_LOCAL_GET).u32(slot);
        w.byte(OP_CALL_INDIRECT).u32(typeIdx).byte(0x00); // table 0
        // The answers collect member-wise into a value-struct destination —
        // popping from the operand-stack top, so the LAST member's slot
        // writes first (the mirror of the return path that pushed member 0
        // first, which put it at the stack bottom). A scalar destination
        // takes its one value; a discarded result drops exactly as many
        // operands as the signature answered.
        if (instr.dst !== undefined) {
          const dstMembers = this.groupMembers(instr.dst);
          const dst = this.wIdx(instr.dst);
          if (dst !== undefined && dstMembers !== undefined) {
            for (let k = dstMembers.length - 1; k >= 0; k--) {
              w.byte(OP_LOCAL_SET).u32(dst + k);
            }
          } else if (dst !== undefined) {
            w.byte(OP_LOCAL_SET).u32(dst);
          } else if (results.length > 0) {
            for (let k = 0; k < results.length; k++) {
              w.byte(OP_DROP);
            }
          }
        } else if (results.length > 0) {
          for (let k = 0; k < results.length; k++) {
            w.byte(OP_DROP);
          }
        }
        return;
      }

      // `if` and `while` are emitted by emitList's work stack (see there).

      case "return": {
        if (this.fn.wasmRet !== "none" && instr.src !== undefined) {
          const src = this.wIdx(instr.src);
          if (src !== undefined) {
            // A value-struct return pushes one operand per group member, in
            // the flattened order the signature's result list spells — the
            // multi-value return path, zero RC ops (the group is unboxed
            // locals; nothing here touches a heap slot). The plan never
            // folds a group operand, so the plain gets is the whole story.
            const members = this.groupMembers(instr.src);
            if (members !== undefined) {
              for (let k = 0; k < members.length; k++) {
                w.byte(OP_LOCAL_GET).u32(src + k);
              }
            } else {
              this.pushOperand(instr, instr.src, false);
              this.zeroIfHeap(instr.src);
            }
          }
        }
        // The value-struct `mut self` method's writeback channel: the self
        // parameter's final member values push after the declared results —
        // the extra results the signature spelled and every call site's
        // `dst2` collects member-wise. A discarded call (no dst2) drops them
        // at the site like any unused result.
        if (this.fn.extraResult !== undefined) {
          const extra = this.wIdx(this.fn.extraResult);
          const members = extra !== undefined ? this.groupMembers(this.fn.extraResult) : undefined;
          if (extra !== undefined && members !== undefined) {
            for (let k = 0; k < members.length; k++) {
              w.byte(OP_LOCAL_GET).u32(extra + k);
            }
          }
        }
        if (stackEmit.on) {
          // Every return path discharges the frame its prologue charged. (The
          // inliner's rewritten early returns — storeLocal + leaveBlock —
          // never reach here: an inlined body runs inside the caller's one
          // frame, which is exactly the frame the counter charged for.)
          this.popStackBytes();
        }
        if (traceEmit) {
          // Every return path pops the shadow entry this invocation's call
          // pushed — the same pairing law the discharge above follows, and
          // the same inliner note: an inlined body never returns here, so
          // its frame's entry belongs to the outer call that inlined past.
          this.popTraceEntry();
        }
        w.byte(OP_RETURN);
        return;
      }

      case "brk": {
        const top = this.loops[this.loops.length - 1];
        if (top !== undefined) {
          w.byte(OP_BR).u32(this.depth - top.breakDepth);
        }
        return;
      }

      case "continue": {
        const top = this.loops[this.loops.length - 1];
        if (top !== undefined) {
          w.byte(OP_BR).u32(this.depth - top.continueDepth);
        }
        return;
      }

      case "leaveBlock": {
        // The inlined callee's early return: branch to the nearest enclosing
        // `blockScope` region (always present — only the inliner pairs these).
        const top = this.scopes[this.scopes.length - 1];
        if (top !== undefined) {
          w.byte(OP_BR).u32(this.depth - top);
        }
        return;
      }

      case "unreachable": {
        w.byte(OP_UNREACHABLE);
        return;
      }
    }
  }
};
}
