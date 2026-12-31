// The lowering pass, lowerBuiltinCall: the shared argument/emit closures and the non-collection cases.

import {
  CallExpr,
  Expr,
  FieldExpr,
  IdentExpr,
  InterpStringExpr,
} from "../ast.js";
import { BuiltinCallInfo, FloatClassOp, KeyHelperSet } from "../checker.js";
import type { Span } from "../span.js";
import {
  IrArgConv,
  IrBinOp,
  IrInstr,
  IrLocal,
  IrUnOp,
  OPTION_NONE_TRAP_MESSAGE,
  TRAP_KIND_ASSERT,
  TRAP_KIND_INVARIANT,
  TRAP_KIND_OPTION_NONE,
} from "../ir.js";
import {
  ARRAY_TYPE_TAG,
  EnumType,
  RhoType,
  WasmVal,
  fieldAt,
  isHeap,
  isNicheEnum,
  wasmOf,
} from "../types.js";
import {
  F32_MIN_NORMAL,
  F64_MIN_NORMAL,
  F64_TYPE,
  I32_TYPE,
  I64_TYPE,
  STATIC_STRING_DATA_OFFSET,
  STRING_TYPE,
  isByteType,
  printDirectHelper,
} from "./shared.js";
import type { LowererCtor } from "./core.js";
import { emitHalfToF32, emitHalfFromF32 } from "./halffloat.js";
import { groupWindowLaw } from "../grouparray.js";
import { SIMD_V128_METHODS, SimdOp, scalarMemFormWidth } from "../checker/surfaces.js";

/**
 * The surface's camelCase SimdOp names and the IR's snake_case binop names
 * are one mechanical conversion — `i16x8Q15MulrSatS` lowers to the
 * `i16x8_q15mulr_sat_s` binop — so the arithmetic/compare/shift/dot/narrow/
 * swizzle ops share one mapping and the emitter's encoding table keys on the
 * same strings.
 */
function simdIrBinOp(op: SimdOp): IrBinOp {
  // The one camelCase name the mechanical conversion misspells: the wasm
  // instruction is q15mulr — no underscore between the fixed-point constant
  // and the rounding multiply — so `i16x8Q15MulrSatS` would snake to
  // `i16x8_q15_mulr_sat_s` and miss the encoding table.
  const snake = op === "i16x8Q15MulrSatS" ? "i16x8_q15mulr_sat_s" : op.replace(/([A-Z])/g, "_$1").toLowerCase();
  return snake as IrBinOp;
}

/** The SIMD unary ops lower to the family-spelled IrUnOp names (the same
 * conversion). */
function simdIrUnOp(op: SimdOp): IrUnOp {
  const snake = op.replace(/([A-Z])/g, "_$1").toLowerCase();
  return snake as IrUnOp;
}

export function WithBuiltins<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {
  /**
   * One print operand, through its own channel: the direct helper for an
   * integer, byte or char (its digits write into the runtime's print scratch
   * and reach the host through one fd_write — no heap string, no formatter
   * call, no drop; the newline rides the helper's own argument), a Show
   * dispatch for a type that carries one (the checker recorded it), and the
   * text path for everything else (floats need the bignum scratch, bools
   * print a static immortal word, strings are themselves). The write closes
   * with `rho_print(fd, text, newline)`; a show-less string consumes there.
   */
  writePrintOperand(arg: Expr, argType: RhoType | undefined, fd: IrLocal, newlineIndex: number): void {
    const show = argType !== undefined ? this.check.showCalls.get(arg) : undefined;
    if (show === undefined) {
      const direct = printDirectHelper(this.typeOf(arg));
      if (direct !== undefined) {
        const value = this.evalToTemp(arg, "print.value");
        if (value !== undefined) {
          this.emit({ k: "call", func: direct, args: [fd.index, value.index, newlineIndex] });
          return;
        }
      }
    }
    let text: IrLocal | undefined;
    if (show !== undefined) {
      const self = this.evalToTemp(arg, "print.self");
      if (self !== undefined) {
        text = this.newTemp(STRING_TYPE, "print.show");
        if (show.kind === "fn") {
          this.emit({ k: "call", dst: text.index, func: show.name, args: [self.index] });
        } else {
          // The box rides the env slot only (the thunk's first parameter is
          // the box itself), like a `.show()` call.
          this.emitCallIndirect(self, [], [], STRING_TYPE, text, show.methodIndex);
        }
      }
    } else {
      text = this.evalAsText(arg, "print");
    }
    if (text === undefined) {
      const entry = this.addString("");
      text = this.newTemp(STRING_TYPE, "print.empty");
      this.emit({ k: "loadStaticString", dst: text.index, dataOffset: entry.offset, len: entry.len });
    }
    this.emit({ k: "call", func: "rho_print", args: [fd.index, text.index, newlineIndex] });
  }

  lowerBuiltinCall(expr: CallExpr, info: BuiltinCallInfo, dst: IrLocal | undefined): void {
    // The layout constants: one i32 constant — the checker computed the
    // value at the call's check and recorded it here; no argument evaluates
    // (the arguments were a type name and a field-name literal).
    if (info.kind === "layout_const") {
      if (info.value !== undefined && dst !== undefined && dst.wasm !== "none") {
        this.emit({ k: "const", dst: dst.index, wasm: "i32", value: info.value });
      }
      return;
    }
    const evalArgs = (): IrLocal[] => {
      const out: IrLocal[] = [];
      if (info.isMethod && expr.callee.kind === "FieldExpr") {
        const recv = this.evalToTemp((expr.callee as FieldExpr).object, "recv");
        if (recv !== undefined) out.push(recv);
      }
      for (let i = 0; i < expr.args.length; i++) {
        const a = this.evalToTemp(expr.args[i]!, `barg${i}`);
        if (a !== undefined) out.push(a);
      }
      return out;
    };
    const emitCall = (
      func: string,
      args: number[],
      argConv?: (IrArgConv | undefined)[],
      resultConv?: IrArgConv,
      span?: Span,
      borrowRecv?: boolean,
    ): void => {
      const call: IrInstr =
        dst !== undefined && dst.wasm !== "none"
          ? { k: "call", dst: dst.index, func, args }
          : { k: "call", func, args };
      // Record per-argument conversions only when one is actually needed.
      if (argConv !== undefined && argConv.some((c) => c !== undefined)) {
        (call as Extract<IrInstr, { k: "call" }>).argConv = argConv;
      }
      if (resultConv !== undefined) {
        (call as Extract<IrInstr, { k: "call" }>).resultConv = resultConv;
      }
      // A borrowed receiver: the caller keeps its reference (the group get
      // family's `_b` twins' law — the scalar twins rc-insert names).
      if (borrowRecv === true) {
        (call as Extract<IrInstr, { k: "call" }>).borrowRecv = true;
      }
      // Element-access calls carry their expression span: the emitter puts it
      // in the trap record when the site's bounds check fails, so a host can
      // report file:line:col.
      if (span !== undefined) {
        (call as Extract<IrInstr, { k: "call" }>).span = span;
      }
      this.emit(call);
    };


    /**
     * Hash-table key modes: 1 = a string object (the runtime hashes and
     * compares its inline UTF-8 bytes at +20), 2 = a Bytes object (same len
     * field, but the data buffer rides a pointer at +20, so the runtime goes
     * through the indirection), 0 = any other primitive (the raw (lo, hi)
     * words). The stored slot key stays the object pointer either way, so the
     * table drops Bytes keys like any heap entry.
     */
    const keyMode = (t: RhoType | undefined): number => {
      if (t === undefined) return 0;
      if (t.kind === "prim" && t.name === "string") return 1;
      if (t.kind === "bytes") return 2;
      return 0;
    };
    const isHeapFlag = (t: RhoType | undefined): number =>
      t !== undefined && isHeap(t) ? 1 : 0;

    const compositeKeyFlag = (t: RhoType | undefined): number => this.compositeKeyTableFlag(t);
    const stagedCompositeKey = (
      keyType: RhoType | undefined,
      keyTemp: IrLocal | undefined,
      label: string,
    ): { key: IrLocal; kh: KeyHelperSet } | undefined =>
      this.stageCompositeKey(keyType, keyTemp, label);
    const stagedKeyHashEq = (
      staged: { key: IrLocal; kh: KeyHelperSet },
      label: string,
    ): { h: IrLocal; eq: IrLocal } => this.stageCompositeHashEq(staged.key, staged.kh, label);
    const stagedKeyClone = (staged: { key: IrLocal; kh: KeyHelperSet }, label: string): IrLocal =>
      this.stageCompositeClone(staged.key, staged.kh, label);

    /**
     * Key arguments for the hash-table runtime, which takes every key as two
     * i32 params (lo, hi). i64 keys are split from their i64 local by the
     * emitter ("lo32"/"hi32"); every other primitive key rides the low half
     * with a zero high half.
     */
    const emitKeyArgs = (
      keyType: RhoType | undefined,
      keyLocal: IrLocal,
    ): { args: number[]; conv: (IrArgConv | undefined)[] } => {
      if (keyType !== undefined && keyType.kind === "prim" && keyType.name === "i64") {
        return { args: [keyLocal.index, keyLocal.index], conv: ["lo32", "hi32"] };
      }
      if (keyType !== undefined && keyType.kind === "prim" && keyType.name === "f32") {
        // An f32 key or set element rides the word-typed key slot: same 4
        // bytes, reinterpreted as i32 for the call.
        const zero = this.emitConstI32(0, "keyHi");
        return { args: [keyLocal.index, zero.index], conv: ["f32bits", undefined] };
      }
      const zero = this.emitConstI32(0, "keyHi");
      return { args: [keyLocal.index, zero.index], conv: [undefined, undefined] };
    };

    switch (info.kind) {
      case "print": {
        const name = (expr.callee as IdentExpr).name;
        const fd = this.emitConstI32(name.charAt(0) === "e" ? 2 : 1, "fd");
        const newline = this.emitConstI32(name.endsWith("ln") ? 1 : 0, "newline");
        // The heterogeneous law: each argument reaches the output buffer
        // through its own channel, in written order — one write per operand,
        // a static space between operands, the newline at the end. Nothing
        // packs: no argument list materializes, no joined string is built,
        // and a scalar operand never leaves the direct helper's scratch.
        const argTypes = info.argTypes ?? (info.argType !== undefined ? [info.argType] : []);
        // The runtime's rho_print returns on a null string (it writes
        // nothing, newline included), so every write hands it a real string:
        // the static empty one for a text-less slot. `println`'s own newline
        // rides it — with no arguments at all the call is just the newline.
        const emptyString = (): number => {
          const entry = this.addString("");
          const empty = this.newTemp(STRING_TYPE, "print.empty");
          this.emit({ k: "loadStaticString", dst: empty.index, dataOffset: entry.offset, len: entry.len });
          return empty.index;
        };
        if (expr.args.length > 1) {
          const noNl = this.emitConstI32(0, "print.mid").index;
          for (let i = 0; i < expr.args.length; i++) {
            if (i > 0) {
              const entry = this.addString(" ");
              const space = this.newTemp(STRING_TYPE, "print.space");
              this.emit({ k: "loadStaticString", dst: space.index, dataOffset: entry.offset, len: entry.len });
              emitCall("rho_print", [fd.index, space.index, noNl]);
            }
            this.writePrintOperand(expr.args[i]!, argTypes[i], fd, noNl);
          }
          // println's newline is its own final write after the operands.
          if (name.endsWith("ln")) {
            emitCall("rho_print", [fd.index, emptyString(), newline.index]);
          }
          return;
        }
        if (expr.args.length === 1) {
          this.writePrintOperand(expr.args[0]!, argTypes[0], fd, newline.index);
          return;
        }
        emitCall("rho_print", [fd.index, emptyString(), newline.index]);
        return;
      }
      case "cancelled": {
        // `cancelled(f)` — the future's pending probe: the machine is
        // suspended (a delivery still outstanding) exactly when the state
        // word sits below the done mark (the await count plus one). The
        // argument's future type names the plan; the read borrows (the
        // argument temp dups the binding's reference off the ordinary read,
        // so a later `await f` stays legal).
        const argType = info.argType!;
        let stateOffset = -1;
        let done = 1;
        for (const plan of this.check.asyncFrames.values()) {
          if (plan.valueStruct.def.typeId === (argType as { def: { typeId: number } }).def.typeId) {
            const field = fieldAt(plan.valueStruct.def, "__state");
            stateOffset = field !== undefined ? field.offset : -1;
            done = plan.awaits.length + 1;
            break;
          }
        }
        if (stateOffset >= 0) {
          const futTemp = this.evalToTemp(expr.args[0]!, "probed");
          if (futTemp !== undefined) {
            const state = this.emitConstI32(0, "cancelState");
            this.emit({
              k: "loadField",
              dst: state.index,
              local: futTemp.index,
              offset: stateOffset,
              wasm: "i32",
              heap: false,
            });
            const doneT = this.emitConstI32(done, "doneMark");
            const pending = this.newTemp({ kind: "prim", name: "bool", wasm: "i32", heap: false }, "pending");
            this.emit({ k: "binop", dst: pending.index, op: "lt", wasm: "i32", lhs: state.index, rhs: doneT.index });
            if (dst !== undefined) {
              this.emit({ k: "storeLocal", dst: dst.index, src: pending.index, wasm: "i32" });
            }
          }
        }
        return;
      }
      case "read_line": {
        // The runtime helper builds the line's Option[string] — Some of a
        // fresh string, None exactly at end-of-file — over the option type
        // the checker instantiates for this call site (the same pair
        // rho_weak_upgrade and the strict from_bytes carry). At statement
        // position the emitter drops the value the callee left behind.
        const opt = info.optionType!;
        const typeId = this.emitConstI32(opt.def.typeId, "readLineOptTypeId");
        const size = this.emitConstI32(opt.def.size, "readLineOptSize");
        emitCall("rho_read_line", [typeId.index, size.index]);
        return;
      }
      case "extern_bound": {
        // The runtime helper walks the module's kept optional externs and
        // answers whether the named pair's table slot is bound. The
        // arguments evaluate like any call's (computed strings are legal —
        // the comparison is content-based); the bool result lands in `dst`
        // like any call answer, and a discarded call drops it through the
        // ordinary discarded-result path.
        const ns = this.evalToTemp(expr.args[0]!, "externBound.ns");
        const name = this.evalToTemp(expr.args[1]!, "externBound.name");
        if (ns === undefined || name === undefined) return;
        emitCall("__rho_extern_bound", [ns.index, name.index]);
        return;
      }
      case "assert":
      case "debug_assert":
      case "unreachable": {
        // debug_assert compiles to nothing in a build without EmitOptions
        // debug: the condition was type-checked but is deliberately not
        // evaluated (it must be side-effect-free — see the checker's message
        // law). assert and unreachable check in every build.
        if (info.kind === "debug_assert" && !this.debugEnabled) return;
        if (info.msgTemplate === true) {
          // A template message: the pieces format at trap time. The static
          // parts ride the pool (lowerInterpString loads them as immortals);
          // the values are evaluated lazily — only on the failure path — and
          // formatted exactly the way an ordinary `"${...}"` would print
          // them, then joined into one heap string. `__rho_assert_template`
          // fills the same record shape the pool path does (msgPtr at the
          // string's data, msgLen from its header) and traps; the object is
          // abandoned by the trap the way every trap abandons its frame.
          const template = expr.args[info.kind === "unreachable" ? 0 : 1]! as InterpStringExpr;
          const cond =
            info.kind === "unreachable" ? undefined : this.evalToTemp(expr.args[0]!, "assert.cond");
          if (info.kind !== "unreachable" && cond === undefined) return;
          const formatInstrs: IrInstr[] = [];
          this.intoList(formatInstrs, () => {
            const msg = this.newTemp(STRING_TYPE, "assert.msg");
            this.lowerInterpString(template, msg);
            const offset = this.emitConstI32(expr.span.start, "assert.offset");
            this.emit({ k: "call", func: "__rho_assert_template", args: [msg.index, offset.index] });
          });
          if (cond === undefined) {
            // unreachable(template): the trap is unconditional; fill the
            // expected value slot with a dead zero exactly like the pool path
            // (the vector's zero rides the splat the zero law spells).
            for (const instr of formatInstrs) this.emit(instr);
            this.emitDeadZero(dst, "assert.zero");
            return;
          }
          this.emit({ k: "if", cond: cond.index, then: [], else: formatInstrs });
          return;
        }
        // The message's bytes live in the static string pool forever
        // (immortal literals), so the trap record can carry the data
        // address and byte length for the host to read after the trap —
        // no allocation, nothing to free, nothing to evaluate at trap time.
        const entry = this.addString(info.msg!);
        const cond =
          info.kind === "unreachable" ? undefined : this.evalToTemp(expr.args[0]!, "assert.cond");
        if (info.kind !== "unreachable" && cond === undefined) return;
        const trap = (): Extract<IrInstr, { k: "call" }> => {
          const kind = this.emitConstI32(TRAP_KIND_ASSERT, "assert.kind");
          const zeroIndex = this.emitConstI32(0, "assert.zeroIndex");
          const zeroLength = this.emitConstI32(0, "assert.zeroLength");
          const offset = this.emitConstI32(expr.span.start, "assert.offset");
          const msgPtr = this.emitConstI32(
            this.poolBase + entry.offset + STATIC_STRING_DATA_OFFSET,
            "assert.msgPtr",
          );
          const msgLen = this.emitConstI32(entry.len, "assert.msgLen");
          return {
            k: "call",
            func: "__rho_trap",
            args: [kind.index, zeroIndex.index, zeroLength.index, offset.index, msgPtr.index, msgLen.index],
          };
        };
        if (cond === undefined) {
          // unreachable(msg): the trap is unconditional. The call never
          // returns, but the code after it must still be well-formed — fill
          // the expected value slot with a dead zero (a heap local's null is
          // the same zero, a unit slot needs nothing, and a vector slot
          // takes the splat zero — the emitter spells no vector `const`).
          this.emit(trap());
          this.emitDeadZero(dst, "assert.zero");
          return;
        }
        // assert(cond, msg): cond false takes the trap path. The condition's
        // temp is consumed by the branch exactly like any `if`.
        this.emit({ k: "if", cond: cond.index, then: [], else: [trap()] });
        return;
      }
      case "weak_new": {
        const args = evalArgs();
        emitCall("rho_weak_new", args.map((a) => a.index));
        return;
      }
      // The threads tier's atomic primitives: each lowers to the plain call
      // the emit plan expands into its ONE wasm atomic instruction
      // (plan.ts's atomic shapes, fe-access.ts's emitAtomicInline). The
      // operand order is the primitives': address first, then the value /
      // expected / swap words; the i64 twins pass their wide value as a
      // plain i64 argument. The calls carry no conversions in either
      // direction — the site's wasm signature is exactly (i32[, i32|i64])
      // -> i32|i64, which is what the expansion's stack discipline assumes.
      case "atomic_region_base":
      case "atomic_load_i8":
      case "atomic_load_i16":
      case "atomic_load_i32":
      case "atomic_load_i64":
      case "atomic_store_i8":
      case "atomic_store_i16":
      case "atomic_store_i32":
      case "atomic_store_i64":
      case "atomic_add_i32":
      case "atomic_add_i64":
      case "atomic_sub_i32":
      case "atomic_sub_i64":
      case "atomic_and_i32":
      case "atomic_and_i64":
      case "atomic_or_i32":
      case "atomic_or_i64":
      case "atomic_xor_i32":
      case "atomic_xor_i64":
      case "atomic_xchg_i32":
      case "atomic_xchg_i64":
      case "atomic_cas_i32":
      case "atomic_cas_i64":
      case "atomic_poll_i32":
      case "atomic_poll_i64":
      case "atomic_notify_i32": {
        const args = evalArgs();
        emitCall(`rho_${info.kind}`, args.map((a) => a.index), undefined, undefined, expr.span);
        return;
      }
      // The memory statistics' primitives: each lowers to the plain call of
      // its fixed-runtime getter — the very function the module exports
      // under its specification name, so the std surface, the host's
      // `--mem-report` and any embedder read one counter through one body.
      // live_objects is the leak counter's own export; the histogram's
      // out-of-range and unreserved laws live in the getter.
      case "mem_stats_live_objects": {
        const args = evalArgs();
        emitCall("__rho_live_objects", args.map((a) => a.index), undefined, undefined, expr.span);
        return;
      }
      case "mem_stats_allocs":
      case "mem_stats_frees":
      case "mem_stats_live_bytes":
      case "mem_stats_high_water":
      case "mem_stats_pages":
      case "mem_stats_hist": {
        const args = evalArgs();
        emitCall(`__rho_stats_${info.kind.slice("mem_stats_".length)}`, args.map((a) => a.index), undefined, undefined, expr.span);
        return;
      }
      // The core route's raw bootstrap vocabulary (the checker's core-only
      // law gated the spelling). The address group lowers to the plan's raw
      // inline names — each expands into its one wasm memory instruction at
      // the site, the same law the atomic shapes keep. The allocator-entry
      // group lowers to the runtime's own bodies by their registry names.
      // The trap vocabulary stages the record through `__rho_trap` with the
      // caller's four operands and zero message words; the callee ends in
      // the `unreachable`, so the call never returns and the dead-value law
      // below keeps the site well-formed when a value slot expected one.
      case "raw_load32":
      case "raw_load64":
      case "raw_load16":
      case "raw_load8":
      case "raw_loadf32":
      case "raw_loadf64":
      case "raw_loadv128":
      case "raw_store32":
      case "raw_store64":
      case "raw_store16":
      case "raw_store8":
      case "raw_storef32":
      case "raw_storef64":
      case "raw_storev128":
      case "raw_mem_size":
      case "raw_mem_grow":
      case "raw_bytes_ptr": {
        const args = evalArgs();
        emitCall(`rho_${info.kind}`, args.map((a) => a.index), undefined, undefined, expr.span);
        return;
      }
      case "raw_trap": {
        const args = evalArgs();
        const zeroIndex = this.emitConstI32(0, "trap.zeroMsgPtr");
        const zeroLength = this.emitConstI32(0, "trap.zeroMsgLen");
        emitCall("__rho_trap", [...args.map((a) => a.index), zeroIndex.index, zeroLength.index]);
        return;
      }
      // The panic hook's core-route vocabulary. `raw_string_from` lowers to
      // the runtime's own string allocator — one call, the object law's
      // header and byte copy. `raw_call_hook` dispatches the registered
      // closure: the slot word read out of the closure object (+12), then the
      // call_indirect whose static signature is (env, TrapInfo) -> (), both
      // operands consumed (the hook object stays owned by the slot; the
      // TrapInfo transfers to the callee, the ordinary argument law).
      case "raw_string_from": {
        const args = evalArgs();
        emitCall("rho_alloc_string", [args[0]!.index, args[1]!.index]);
        return;
      }
      case "raw_call_hook": {
        const args = evalArgs();
        // The dispatch is the fixed runtime's own body (the funcref table
        // stays out of modules whose program never calls indirectly), so
        // the intrinsic lowers to one call with both operands transferred.
        emitCall("__rho_panic_dispatch", [args[0]!.index, args[1]!.index]);
        return;
      }
      case "set_panic_hook": {
        const args = evalArgs();
        emitCall("__rho_panic_hook_set", [args[0]!.index]);
        return;
      }
      case "rho_alloc":
      case "rho_raw_alloc":
      case "rho_dup":
      case "rho_drop": {
        const args = evalArgs();
        // rho_alloc takes the allocation site as its third argument in every
        // build (see emitAllocSiteArg): the core route's raw vocabulary
        // spells the two-argument form, and the call itself is the
        // allocation's site.
        if (info.kind === "rho_alloc") {
          const site = this.emitConstI32(expr.span?.start ?? 0, "alloc.site");
          emitCall(info.kind, [...args.map((a) => a.index), site.index]);
          return;
        }
        emitCall(info.kind, args.map((a) => a.index));
        return;
      }
      case "weak_upgrade": {
        const args = evalArgs();
        const opt = info.optionType!;
        // The NICHE Option's twin: the repr carries the Option AS the word
        // (0 = None, the payload pointer = Some), so the upgrade is one dup
        // — no None shell to allocate, no tag to rewrite. The boxed
        // instantiation keeps the allocating body (typeId/size pack the
        // shell's tag and class).
        if (opt.def.niche === true) {
          emitCall("rho_weak_upgrade_niche", args.map((a) => a.index));
          return;
        }
        const typeId = this.emitConstI32(opt.def.typeId, "optTypeId");
        const size = this.emitConstI32(opt.def.size, "optSize");
        emitCall("rho_weak_upgrade", [...args.map((a) => a.index), typeId.index, size.index]);
        return;
      }
      case "str_len": {
        const args = evalArgs();
        emitCall("rho_str_len", args.map((a) => a.index));
        return;
      }
      case "str_chars": {
        // The runtime decodes the UTF-8 bytes into a fresh word-slot
        // Array[char] (each invalid byte yields U+FFFD) and consumes the
        // receiver, exactly like the snapshot helpers. The chars are scalars,
        // so the array needs only its type tag.
        const args = evalArgs();
        const tag = this.emitConstI32(ARRAY_TYPE_TAG, "charsTag");
        emitCall("rho_str_chars", [args[0]!.index, tag.index]);
        return;
      }
      case "str_char_at": {
        // The runtime walks CHARACTER indexes (the positions chars() yields);
        // a negative or past-the-end index builds the None variant. An
        // INLINE Option[char] answers the flat (tag, cp) pair into the
        // destination group's own locals — no allocation, no object args.
        const args = evalArgs();
        const opt = info.optionType!;
        if (opt.def.inline === true) {
          emitCall("rho_str_char_at_o", [args[0]!.index, args[1]!.index]);
          return;
        }
        const optTypeId = this.emitConstI32(opt.def.typeId, "optTypeId");
        const optSize = this.emitConstI32(opt.def.size, "optSize");
        emitCall("rho_str_char_at", [args[0]!.index, args[1]!.index, optTypeId.index, optSize.index]);
        return;
      }
      case "str_chars_count": {
        const args = evalArgs();
        emitCall("rho_str_chars_count", args.map((a) => a.index));
        return;
      }
      // s.byteAt(i): the bounds check lives in the runtime body; the call
      // carries its span, so the emitter stages the site for the located
      // kind-1 record the cold trap path fills.
      case "str_byte_at": {
        const args = evalArgs();
        emitCall("rho_str_byte_at", args.map((a) => a.index), undefined, undefined, expr.span);
        return;
      }
      // s.sliceBytes(a, b): the range validation lives in the runtime body;
      // the span stages the site exactly like byteAt's.
      case "str_slice_bytes": {
        const args = evalArgs();
        emitCall("rho_str_slice_bytes", args.map((a) => a.index), undefined, undefined, expr.span);
        return;
      }
      // s.charIndexAt(b): the inclusive bounds check lives in the runtime
      // body; same located-record law.
      case "str_char_index_at": {
        const args = evalArgs();
        emitCall("rho_str_char_index_at", args.map((a) => a.index), undefined, undefined, expr.span);
        return;
      }
      // string.from_bytes / string.from_bytes_lossy: one runtime decoder,
      // strict chosen by optionType's presence (the checker's convention).
      // The strict form carries the Option[string] type id and size for the
      // Some/None build; the lossy form passes zeros the helper never reads.
      case "str_from_bytes": {
        const args = evalArgs();
        const strictArg = this.emitConstI32(info.optionType !== undefined ? 1 : 0, "fromBytesStrict");
        const optTypeId = this.emitConstI32(info.optionType?.def.typeId ?? 0, "optTypeId");
        const optSize = this.emitConstI32(info.optionType?.def.size ?? 0, "optSize");
        emitCall("rho_str_from_bytes", [args[0]!.index, strictArg.index, optTypeId.index, optSize.index]);
        return;
      }
      // s.intoBytes(): the bytes move into a fresh Bytes buffer, the string
      // is consumed.
      case "str_into_bytes": {
        const args = evalArgs();
        emitCall("rho_str_into_bytes", [args[0]!.index]);
        return;
      }
      case "array_new":
      case "array_new_cap":
      case "array_new_fill":
      case "array_new_tabulate":
      case "array_push":
      case "array_pop":
      case "array_get":
      case "array_get_unchecked":
      case "array_set":
      case "array_set_unchecked":
      case "fixarr_toArray":
      case "array_len":
      case "array_insert":
      case "array_remove_at":
      case "array_contains":
      case "array_indexOf":
      case "array_first":
      case "array_last":
      case "array_clear":
      case "array_truncate":
      case "slice_len":
      case "slice_get_unchecked":
      case "slice_set_unchecked":
        return this.lowerBuiltinArrays(expr, info, dst, evalArgs, emitCall, isHeapFlag);
      case "bytes_new":
      case "bytes_new_cap":
      case "bytes_new_fill":
      case "bytes_push":
      case "bytes_get":
      case "bytes_get_unchecked":
      case "bytes_set":
      case "bytes_set_unchecked":
      case "bytes_len":
        return this.lowerBuiltinBytes(expr, info, dst, evalArgs, emitCall, isHeapFlag);
      case "map_new":
      case "map_new_cap":
      case "map_set":
      case "map_get":
      case "map_get_or":
      case "map_get_or_init":
      case "map_has":
      case "map_remove":
      case "map_len":
      case "map_keys":
      case "map_values":
        return this.lowerBuiltinMaps(expr, info, dst, evalArgs, emitCall, keyMode, isHeapFlag, compositeKeyFlag, stagedCompositeKey, stagedKeyHashEq, stagedKeyClone, emitKeyArgs);
      case "set_new":
      case "set_new_cap":
      case "set_add":
      case "set_has":
      case "set_remove":
      case "set_len":
        return this.lowerBuiltinSets(expr, info, dst, evalArgs, emitCall, keyMode, isHeapFlag, compositeKeyFlag, stagedCompositeKey, stagedKeyHashEq, stagedKeyClone, emitKeyArgs);
      case "float_math": {
        const mathOp = info.floatOp!;
        if (dst === undefined || dst.wasm === "none") {
          evalArgs();
          return;
        }
        const args = evalArgs();
        if (mathOp === "min" || mathOp === "max" || mathOp === "copysign") {
          this.emit({
            k: "binop",
            dst: dst.index,
            op: mathOp === "min" ? "fmin" : mathOp === "max" ? "fmax" : "copysign",
            wasm: wasmOf(info.argType ?? F64_TYPE) as WasmVal,
            lhs: args[0]!.index,
            rhs: args[1]!.index,
          });
        } else {
          this.emit({
            k: "unop",
            dst: dst.index,
            op: mathOp as IrUnOp,
            wasm: wasmOf(info.argType ?? F64_TYPE) as WasmVal,
            src: args[0]!.index,
          });
        }
        return;
      }
      // The SIMD intrinsics: each lowers to exactly one IR instruction that
      // emits exactly one wasm SIMD opcode (the 0xFD space) over v128 locals
      // — no runtime call anywhere. The arithmetic rides the ordinary
      // binop/unop with wasm "v128" (the emitter's per-type opcode table
      // picks the SIMD instruction); splat/extract/replace have their own IR
      // kinds because their shapes differ. The lane index rides the checker's
      // BuiltinCallInfo (a compile-time literal, validated there); evalArgs
      // still evaluates its expression so argument side effects keep their
      // order, and the temp is simply not read.
      case "simd": {
        const op = info.simdOp!;
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        if (op === "f32x4Splat" || op === "i32x4Splat" || op === "f64x2Splat" || op === "i64x2Splat" || op === "i16x8Splat" || op === "i8x16Splat") {
          this.emit({ k: "simdSplat", dst: dst.index, src: args[0]!.index, lanes: info.simdLanes! });
          return;
        }
        // The V128-receiver methods, keyed by their surface shape (the same
        // table the checker dispatched through). args = [receiver, ...]: the
        // lane-literal temps of extract/replace/shuffle stay unused — the
        // indices ride info.simdLane / the shuffle's sixteen immediates.
        const shape = SIMD_V128_METHODS.get(op);
        if (shape === undefined) throw new Error(`internal: no SIMD lowering for '${op}'`);
        switch (shape.kind) {
          case "bin":
            this.emit({
              k: "binop",
              dst: dst.index,
              op: simdIrBinOp(op),
              wasm: "v128",
              lhs: args[0]!.index,
              rhs: args[1]!.index,
            });
            return;
          case "shift":
            // args = [receiver, countTemp]: the count is an i32 operand; the
            // instruction wraps it modulo the lane width.
            this.emit({
              k: "binop",
              dst: dst.index,
              op: simdIrBinOp(op),
              wasm: "v128",
              lhs: args[0]!.index,
              rhs: args[1]!.index,
            });
            return;
          case "un":
            this.emit({ k: "unop", dst: dst.index, op: simdIrUnOp(op), wasm: "v128", src: args[0]!.index });
            return;
          case "extract":
            this.emit(
              shape.ext === undefined
                ? { k: "simdExtractLane", dst: dst.index, src: args[0]!.index, lane: info.simdLane ?? 0, lanes: info.simdLanes! }
                : { k: "simdExtractLane", dst: dst.index, src: args[0]!.index, lane: info.simdLane ?? 0, lanes: info.simdLanes!, ext: shape.ext },
            );
            return;
          case "replace":
            // args = [receiver, laneTemp, value]: same unused lane temp.
            this.emit({
              k: "simdReplaceLane",
              dst: dst.index,
              src: args[0]!.index,
              value: args[2]!.index,
              lane: info.simdLane ?? 0,
              lanes: info.simdLanes!,
            });
            return;
          case "select":
            this.emit({
              k: "simdBitSelect",
              dst: dst.index,
              a: args[0]!.index,
              b: args[1]!.index,
              mask: args[2]!.index,
            });
            return;
          case "shuffle":
            this.emit({
              k: "simdShuffle",
              dst: dst.index,
              a: args[0]!.index,
              b: args[1]!.index,
              lanes: info.simdShuffleLanes!,
            });
            return;
        }
      }
      // The bitcast bridges (`v.asF32x4()`, `v.bits()`): pure typing, no
      // instruction exists — the same sixteen bits under the other
      // surface's name. The move is the ordinary local move (v128 locals
      // carry no reference, so there is no RC law to keep).
      case "simd_bridge": {
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        this.emit({ k: "loadLocal", dst: dst.index, src: args[0]!.index, wasm: "v128" });
        return;
      }
      // SIMD window loads/stores: runtime helper CALLS in the IR (the same
      // shape as element access), so every downstream pass — bounds elision,
      // receiver borrowing, loop hoisting, address strength reduction — sees
      // them through the ordinary call law. The emitter expands each site in
      // place (bounds check + one v128.load/store), so no runtime body ever
      // ships and the hot path carries zero calls. Over a slice view the
      // site's own window check (`emitSliceWindowParts`, the view's length
      // and the window's width) precedes the UNCHECKED helper over (owner,
      // start + i) with a borrowed receiver — the element access's own law,
      // with the same helper names the array/Bytes surfaces share and no
      // new runtime function: a non-heap scalar receiver temp's borrowed
      // twin leaves both the view's words and the owner's refcount alone.
      case "simd_load": {
        const args = evalArgs();
        const lanes = info.simdLanes!;
        const unchecked =
          info.simdOver === "array_unchecked" || info.simdOver === "bytes_unchecked" || info.simdOver === "slice_unchecked";
        // The extended loads: an 8-byte window sign/zero-extended into the
        // wide lanes (bytes/byte-view carriers only; the window width is 8).
        // The helper names carry the `ext` infix — `rho_simd_bytes_load_ext8x8_s`
        // — the same spelling the plan/bounds/hoist/rc tables key.
        const extLoadName = info.simdExt === undefined ? undefined : `rho_simd_bytes_load_ext${info.simdExt}`;
        if (info.simdOver === "slice" || info.simdOver === "slice_unchecked") {
          const elem = info.typeArgs?.[0] ?? ({ kind: "error" } as RhoType);
          const byteView = isByteType(elem);
          // The group-element windows: the suffix rides the helper name
          // (`rho_simd_load_<lanes>_<suffix>`), the width is the window's
          // element count in the view's own units (1 at stride 16, 2 at
          // stride 8) — groupWindowLaw is the one law the checker read.
          const group = info.simdExt === undefined ? groupWindowLaw(lanes, elem) : undefined;
          const width = group !== undefined ? group.width : info.simdExt !== undefined ? 8 : byteView ? 16 : info.simdLanes === "f64x2" || info.simdLanes === "i64x2" ? 2 : 4;
          const { owner, addr } = this.emitSliceWindowParts(args[0]!, args[1]!, expr.span, width, !unchecked);
          const func =
            info.simdExt !== undefined
              ? `${extLoadName}_unchecked`
              : group !== undefined
                ? `rho_simd_load_${info.simdLanes}_${group.suffix}_unchecked`
                : byteView
                  ? `rho_simd_bytes_load_${info.simdLanes}_unchecked`
                  : `rho_simd_load_${info.simdLanes}_unchecked`;
          const call: IrInstr =
            dst !== undefined && dst.wasm !== "none"
              ? { k: "call", dst: dst.index, func, args: [owner.index, addr.index], borrowRecv: true, span: expr.span }
              : { k: "call", func, args: [owner.index, addr.index], borrowRecv: true, span: expr.span };
          this.emit(call);
          return;
        }
        const over = info.simdOver === "array" || info.simdOver === "array_unchecked" ? "array" : "bytes";
        if (over === "array" && extLoadName === undefined) {
          const group = groupWindowLaw(lanes, info.typeArgs?.[0] ?? ({ kind: "error" } as RhoType));
          if (group !== undefined) {
            emitCall(
              `rho_simd_load_${lanes}_${group.suffix}${unchecked ? "_unchecked" : ""}`,
              [args[0]!.index, args[1]!.index],
              undefined,
              undefined,
              expr.span,
            );
            return;
          }
        }
        emitCall(
          extLoadName !== undefined
            ? `${extLoadName}${unchecked ? "_unchecked" : ""}`
            : over === "bytes"
              ? `rho_simd_bytes_load_${info.simdLanes}${unchecked ? "_unchecked" : ""}`
              : `rho_simd_load_${info.simdLanes}${unchecked ? "_unchecked" : ""}`,
          [args[0]!.index, args[1]!.index],
          undefined,
          undefined,
          expr.span,
        );
        return;
      }
      case "simd_store": {
        const args = evalArgs();
        const lanes = info.simdLanes!;
        const unchecked =
          info.simdOver === "array_unchecked" || info.simdOver === "bytes_unchecked" || info.simdOver === "slice_unchecked";
        if (info.simdOver === "slice" || info.simdOver === "slice_unchecked") {
          const elem = info.typeArgs?.[0] ?? ({ kind: "error" } as RhoType);
          const byteView = isByteType(elem);
          const group = groupWindowLaw(lanes, elem);
          const { owner, addr } = this.emitSliceWindowParts(args[0]!, args[1]!, expr.span, group !== undefined ? group.width : byteView ? 16 : 4, !unchecked);
          const func =
            group !== undefined
              ? `rho_simd_store_${lanes}_${group.suffix}_unchecked`
              : byteView
                ? `rho_simd_bytes_store_${info.simdLanes}_unchecked`
                : `rho_simd_store_${info.simdLanes}_unchecked`;
          this.emit({ k: "call", func, args: [owner.index, addr.index, args[2]!.index], borrowRecv: true, span: expr.span });
          return;
        }
        const over = info.simdOver === "array" || info.simdOver === "array_unchecked" ? "array" : "bytes";
        if (over === "array") {
          const group = groupWindowLaw(lanes, info.typeArgs?.[0] ?? ({ kind: "error" } as RhoType));
          if (group !== undefined) {
            emitCall(
              `rho_simd_store_${lanes}_${group.suffix}${unchecked ? "_unchecked" : ""}`,
              [args[0]!.index, args[1]!.index, args[2]!.index],
              undefined,
              undefined,
              expr.span,
            );
            return;
          }
        }
        emitCall(
          over === "bytes"
            ? `rho_simd_bytes_store_${info.simdLanes}${unchecked ? "_unchecked" : ""}`
            : `rho_simd_store_${info.simdLanes}${unchecked ? "_unchecked" : ""}`,
          [args[0]!.index, args[1]!.index, args[2]!.index],
          undefined,
          undefined,
          expr.span,
        );
        return;
      }
      // Typed scalar loads/stores over byte storage: runtime helper CALLS in
      // the IR (the window shapes' own law), so every downstream pass —
      // bounds elision, receiver borrowing, loop hoisting, address strength
      // reduction — sees them through the ordinary call law. The emitter
      // expands each site in place (the width's check + ONE wasm load/store),
      // so no runtime body ever ships. All three carriers share the one
      // helper family — the +12 length / +20 data-pointer header law Bytes,
      // Array[byte] and a slice view's owner word all keep — and the slice
      // site's own view check (`emitSliceWindowParts`, the view's length and
      // the form's width) precedes the UNCHECKED helper over (owner,
      // start + off) with a borrowed receiver, the element access's own law.
      // Offsets stay BYTE offsets on every carrier: no stride multiplies —
      // the access is the same one instruction wherever the width lands.
      case "scalar_load": {
        const args = evalArgs();
        const form = info.scalarForm!;
        const unchecked = info.simdOver === "array_unchecked" || info.simdOver === "bytes_unchecked" || info.simdOver === "slice_unchecked";
        if (info.simdOver === "slice" || info.simdOver === "slice_unchecked") {
          const width = scalarMemFormWidth(form);
          const { owner, addr } = this.emitSliceWindowParts(args[0]!, args[1]!, expr.span, width, !unchecked);
          const call: IrInstr =
            dst !== undefined && dst.wasm !== "none"
              ? { k: "call", dst: dst.index, func: `rho_bytes_load_${form}_unchecked`, args: [owner.index, addr.index], borrowRecv: true, span: expr.span }
              : { k: "call", func: `rho_bytes_load_${form}_unchecked`, args: [owner.index, addr.index], borrowRecv: true, span: expr.span };
          this.emit(call);
          return;
        }
        emitCall(
          `rho_bytes_load_${form}${unchecked ? "_unchecked" : ""}`,
          [args[0]!.index, args[1]!.index],
          undefined,
          undefined,
          expr.span,
        );
        return;
      }
      case "scalar_store": {
        const args = evalArgs();
        const form = info.scalarForm!;
        const unchecked = info.simdOver === "array_unchecked" || info.simdOver === "bytes_unchecked" || info.simdOver === "slice_unchecked";
        if (info.simdOver === "slice" || info.simdOver === "slice_unchecked") {
          const width = scalarMemFormWidth(form);
          const { owner, addr } = this.emitSliceWindowParts(args[0]!, args[1]!, expr.span, width, !unchecked);
          this.emit({ k: "call", func: `rho_bytes_store_${form}_unchecked`, args: [owner.index, addr.index, args[2]!.index], borrowRecv: true, span: expr.span });
          return;
        }
        emitCall(
          `rho_bytes_store_${form}${unchecked ? "_unchecked" : ""}`,
          [args[0]!.index, args[1]!.index, args[2]!.index],
          undefined,
          undefined,
          expr.span,
        );
        return;
      }
      // The classification methods answer bool from the IEEE categories, with
      // the laws pinned on FLOAT_CLASS_OPS in checker.ts: `isNaN` is f != f
      // (exact for every NaN payload, false for ±0); the other three compare
      // `abs(f)` against the exact boundary constant — +inf for the
      // infinite/finite pair, the smallest normal for is_normal (NaN fails
      // every comparison, ±0 and subnormals fail the normal test, ±inf
      // passes it). Each lowers to one abs + one comparison over existing IR.
      case "float_class": {
        const classOp = info.floatOp as FloatClassOp;
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        const wasm = wasmOf(info.argType ?? F64_TYPE) as WasmVal;
        if (classOp === "isNaN") {
          this.emit({ k: "binop", dst: dst.index, op: "ne", wasm, lhs: args[0]!.index, rhs: args[0]!.index });
          return;
        }
        const absTemp = this.newTemp(info.argType ?? F64_TYPE, "classAbs");
        this.emit({ k: "unop", dst: absTemp.index, op: "abs", wasm, src: args[0]!.index });
        // +inf as a float constant: the encoder writes the true infinity
        // pattern (f32 0x7f800000 / f64 0x7ff0...); a decimal spelling like
        // 3.4e38 would round to f32.MAX, not infinity.
        const inf = Number.POSITIVE_INFINITY;
        if (classOp === "isInfinite") {
          const boundTemp = this.newTemp(info.argType ?? F64_TYPE, "classBound");
          this.emit({ k: "const", dst: boundTemp.index, wasm, value: inf });
          this.emit({ k: "binop", dst: dst.index, op: "eq", wasm, lhs: absTemp.index, rhs: boundTemp.index });
          return;
        }
        if (classOp === "is_finite") {
          const boundTemp = this.newTemp(info.argType ?? F64_TYPE, "classBound");
          this.emit({ k: "const", dst: boundTemp.index, wasm, value: inf });
          this.emit({ k: "binop", dst: dst.index, op: "lt", wasm, lhs: absTemp.index, rhs: boundTemp.index });
          return;
        }
        // is_normal: abs(f) < +inf (NaN fails the comparison, ±inf excluded)
        // AND abs(f) >= the smallest normal (±0 and subnormals fail).
        const infTemp = this.newTemp(info.argType ?? F64_TYPE, "classInf");
        this.emit({ k: "const", dst: infTemp.index, wasm, value: inf });
        const ltTemp = this.newTemp(I32_TYPE, "classLtInf");
        this.emit({ k: "binop", dst: ltTemp.index, op: "lt", wasm, lhs: absTemp.index, rhs: infTemp.index });
        const normTemp = this.newTemp(info.argType ?? F64_TYPE, "classNorm");
        this.emit({ k: "const", dst: normTemp.index, wasm, value: wasm === "f32" ? F32_MIN_NORMAL : F64_MIN_NORMAL });
        const geTemp = this.newTemp(I32_TYPE, "classGeNorm");
        this.emit({ k: "binop", dst: geTemp.index, op: "ge", wasm, lhs: absTemp.index, rhs: normTemp.index });
        this.emit({ k: "binop", dst: dst.index, op: "and", wasm: "i32", lhs: ltTemp.index, rhs: geTemp.index });
        return;
      }
      // Bit reinterpretation: the value's bits ride unchanged between the
      // float and the integer of the same width. `wasm` is the SOURCE
      // operand's type: the receiver float for toBits, the argument integer
      // for from_bits.
      case "float_to_bits":
      case "float_from_bits": {
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        const srcType = info.kind === "float_to_bits" ? info.argType ?? F64_TYPE : args[0]!.type;
        this.emit({
          k: "reinterpret",
          dst: dst.index,
          src: args[0]!.index,
          wasm: wasmOf(srcType) as WasmVal,
        });
        return;
      }
      // The 16-bit float storage types' conversions. The pattern
      // rides the i32 lane everywhere: toBits/fromBits are plain moves, and
      // the f32 conversions expand inline (lower/halffloat.ts) — software
      // bit math, no runtime helper. The one lane crossover sits in the
      // reinterprets: the f16/bf16 value's dst is already an i32 slot (the
      // types ride the i32 lane), the f32 answer's dst is an f32 slot.
      case "half_to_bits":
      case "half_from_bits": {
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        this.emit({ k: "loadLocal", dst: dst.index, src: args[0]!.index, wasm: "i32" });
        return;
      }
      case "half_to_f32": {
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        const bits = this.newTemp(I32_TYPE, "halfBits");
        emitHalfToF32(this, args[0]!, bits, info.halfKind === "bf16");
        this.emit({ k: "reinterpret", dst: dst.index, src: bits.index, wasm: "i32" });
        return;
      }
      case "half_from_f32": {
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        const wide = this.newTemp(I32_TYPE, "halfWide");
        this.emit({ k: "reinterpret", dst: wide.index, src: args[0]!.index, wasm: "f32" });
        emitHalfFromF32(this, wide, dst, info.halfKind === "bf16");
        return;
      }
      // The i32/i64 checked arithmetic methods, each building its Option[T]
      // answer right here — no runtime helper. The overflow laws are pinned
      // on CHECKED_ARITH_OPS in checker.ts; the shapes mirror the rho-written
      // std/checked.rho layer so both spellings answer identically at every
      // boundary:
      // - add/sub: the branchless two's-complement test — the result
      //   overflowed iff BOTH operands' signs differ from the result's sign,
      //   `(a^t) & (b^t) < 0` for add and `(a^b) & (a^t) < 0` for sub. The
      //   wrapped result is computed unconditionally (wrapping cannot trap)
      //   and rides into Some when the test says it fits.
      // - mul i32: widen both operands to i64, multiply exactly there, and
      //   compare the product against the i32 range — no division, no traps.
      // - mul i64: wrap first, then a guarded probe: `b == 0` never
      //   overflows; `b == -1` overflows exactly on `a == MIN`; otherwise the
      //   wrapped product divided by `b` must agree with `a`. The probe
      //   division is trap-free because its divisor is neither 0 nor -1, so
      //   the MIN / -1 corner the raw operator traps on cannot be reached.
      // - div: the branchless guard `(b == 0) | ((a == MIN) & (b == -1))`
      //   answers None; every other pair divides on the Some path — where the
      //   guard makes the division trap-free by construction.
      // - rem: None ONLY for a zero divisor; the Some path's `rem_s` answers
      //   MIN % -1 as 0, exactly the wasm instruction's (and Rust's
      //   `checked_rem`) value.
      // The Option object itself is allocated on both arms of one `if` into
      // the pre-declared destination — the same shape the if-expression
      // lowering produces for `if ovf { None } else { Some(t) }` — so the RC
      // inserter sees an ordinary merge and every dropped Some stays
      // balanced.
      case "checked_arith": {
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        const op = info.arithOp!;
        const wasm = wasmOf(info.argType ?? I32_TYPE) as WasmVal;
        const is64 = wasm === "i64";
        const a = args[0]!;
        const b = args[1]!;
        const opt = info.optionType!;
        const inner = info.argType ?? I32_TYPE;
        // The exact width constants: MIN is the one value whose negation (and
        // whose division by -1) leaves the width, spelled as a const of the
        // receiver's own type so the comparisons are exact in both widths.
        const minConst = is64
          ? this.emitConstI64(-(2n ** 63n), "chkMin")
          : this.emitConstI32(-2147483648, "chkMin");
        const negOneConst = is64 ? this.emitConstI64(-1n, "chkNeg1") : this.emitConstI32(-1, "chkNeg1");
        const zeroConst = is64 ? this.emitConstI64(0n, "chkZero") : this.emitConstI32(0, "chkZero");

        // Some(res) on the no-overflow path, None on the overflow path. The
        // res thunk runs INSIDE the Some branch so a guarded division is
        // emitted only where its divisor is known trap-free.
        const emitCheckedResult = (ovf: IrLocal, resThunk?: () => IrLocal): void => {
          this.emit({ k: "declareLocal", local: dst.index });
          const thenList: IrInstr[] = [];
          this.intoList(thenList, () => {
            this.emitAllocEnum({ def: opt.def, variantIndex: 1, payloadTypes: [] }, dst, []);
          });
          const elseList: IrInstr[] = [];
          this.intoList(elseList, () => {
            const res = resThunk !== undefined ? resThunk() : undefined;
            this.emitAllocEnum(
              { def: opt.def, variantIndex: 0, payloadTypes: [inner] },
              dst,
              res !== undefined ? [res] : [],
            );
          });
          this.emit({ k: "if", cond: ovf.index, then: thenList, else: elseList });
        };
        // A comparison against a constant (or plain pair) answering bool.
        const emitCmp = (
          dstLocal: IrLocal,
          cmp: "eq" | "ne" | "lt" | "gt",
          lhs: IrLocal,
          rhs: IrLocal,
        ): void => {
          this.emit({ k: "binop", dst: dstLocal.index, op: cmp, wasm, lhs: lhs.index, rhs: rhs.index });
        };

        if (op === "add" || op === "sub") {
          const t = this.newTemp(inner, "chkRes");
          this.emit({ k: "binop", dst: t.index, op, wasm, lhs: a.index, rhs: b.index });
          // (a^t) & (b^t) for add; (a^b) & (a^t) for sub — negative iff the
          // mathematical result left the width (both sign bits flipped).
          const xorA = this.newTemp(inner, "chkXorA");
          this.emit({
            k: "binop",
            dst: xorA.index,
            op: "xor",
            wasm,
            lhs: a.index,
            rhs: op === "add" ? t.index : b.index,
          });
          const xorB = this.newTemp(inner, "chkXorB");
          this.emit({
            k: "binop",
            dst: xorB.index,
            op: "xor",
            wasm,
            lhs: op === "add" ? b.index : a.index,
            rhs: t.index,
          });
          const signBits = this.newTemp(inner, "chkSign");
          this.emit({ k: "binop", dst: signBits.index, op: "and", wasm, lhs: xorA.index, rhs: xorB.index });
          const ovf = this.newTemp(I32_TYPE, "chkOvf");
          emitCmp(ovf, "lt", signBits, zeroConst);
          emitCheckedResult(ovf, () => t);
          return;
        }

        if (op === "mul" && !is64) {
          // Widen to i64, multiply exactly, compare against the i32 range.
          // The widening rides the cast instruction (i64.extend_i32_s), NOT
          // convertInt — the latter is the shift-count helper and zero-fills,
          // which would turn a negative operand into a huge positive one.
          const a64 = this.newTemp(I64_TYPE, "chkWideA");
          this.emit({ k: "convert", dst: a64.index, src: a.index, from: a.type, to: I64_TYPE });
          const b64 = this.newTemp(I64_TYPE, "chkWideB");
          this.emit({ k: "convert", dst: b64.index, src: b.index, from: b.type, to: I64_TYPE });
          const p64 = this.newTemp(I64_TYPE, "chkProd");
          this.emit({ k: "binop", dst: p64.index, op: "mul", wasm: "i64", lhs: a64.index, rhs: b64.index });
          const lo64 = this.emitConstI64(-2147483648n, "chkI32Min");
          const hi64 = this.emitConstI64(2147483647n, "chkI32Max");
          const tooLow = this.newTemp(I32_TYPE, "chkLow");
          this.emit({ k: "binop", dst: tooLow.index, op: "lt", wasm: "i64", lhs: p64.index, rhs: lo64.index });
          const tooHigh = this.newTemp(I32_TYPE, "chkHigh");
          this.emit({ k: "binop", dst: tooHigh.index, op: "gt", wasm: "i64", lhs: p64.index, rhs: hi64.index });
          const ovf = this.newTemp(I32_TYPE, "chkOvf");
          this.emit({ k: "binop", dst: ovf.index, op: "or", wasm: "i32", lhs: tooLow.index, rhs: tooHigh.index });
          // The wrapped result: the low 32 bits of the exact product, the
          // value Some carries when the range test passed.
          const res = this.newTemp(I32_TYPE, "chkRes");
          this.emit({ k: "convert", dst: res.index, src: p64.index, from: I64_TYPE, to: I32_TYPE });
          emitCheckedResult(ovf, () => res);
          return;
        }

        if (op === "mul" && is64) {
          const t = this.newTemp(I64_TYPE, "chkRes");
          this.emit({ k: "binop", dst: t.index, op: "mul", wasm, lhs: a.index, rhs: b.index });
          // The guarded probe: ovf starts false, stays false for a zero
          // multiplier, and otherwise comes from the b == -1 corner test or
          // the (trap-free) wrapped-product division.
          const ovf = this.newTemp(I32_TYPE, "chkOvf");
          this.emit({ k: "declareLocal", local: ovf.index });
          this.emit({ k: "const", dst: ovf.index, wasm: "i32", value: 0 });
          const bIsZero = this.newTemp(I32_TYPE, "chkMulZero");
          emitCmp(bIsZero, "eq", b, zeroConst);
          const nonzeroList: IrInstr[] = [];
          this.intoList(nonzeroList, () => {
            const bIsNeg1 = this.newTemp(I32_TYPE, "chkMulNeg1");
            emitCmp(bIsNeg1, "eq", b, negOneConst);
            const neg1List: IrInstr[] = [];
            this.intoList(neg1List, () => {
              emitCmp(ovf, "eq", a, minConst); // ovf := (a == MIN64)
            });
            const generalList: IrInstr[] = [];
            this.intoList(generalList, () => {
              const q = this.newTemp(I64_TYPE, "chkProbe");
              this.emit({ k: "binop", dst: q.index, op: "div", wasm, lhs: t.index, rhs: b.index });
              emitCmp(ovf, "ne", q, a); // ovf := (t / b != a)
            });
            this.emit({ k: "if", cond: bIsNeg1.index, then: neg1List, else: generalList });
          });
          this.emit({ k: "if", cond: bIsZero.index, then: [], else: nonzeroList });
          emitCheckedResult(ovf, () => t);
          return;
        }

        // div and rem: an overflow bool first, then the guarded operation on
        // the Some path only — a zero divisor (and div's MIN / -1 corner)
        // never reaches the raw instruction.
        const bIsZero = this.newTemp(I32_TYPE, "chkDivZero");
        emitCmp(bIsZero, "eq", b, zeroConst);
        let ovf: IrLocal;
        if (op === "div") {
          const bIsNeg1 = this.newTemp(I32_TYPE, "chkDivNeg1");
          emitCmp(bIsNeg1, "eq", b, negOneConst);
          const aIsMin = this.newTemp(I32_TYPE, "chkDivMin");
          emitCmp(aIsMin, "eq", a, minConst);
          const corner = this.newTemp(I32_TYPE, "chkCorner");
          this.emit({ k: "binop", dst: corner.index, op: "and", wasm: "i32", lhs: aIsMin.index, rhs: bIsNeg1.index });
          ovf = this.newTemp(I32_TYPE, "chkOvf");
          this.emit({ k: "binop", dst: ovf.index, op: "or", wasm: "i32", lhs: bIsZero.index, rhs: corner.index });
        } else {
          // rem: MIN % -1 is NOT an overflow — wasm's rem_s answers 0 there
          // and this surface adopts that answer.
          ovf = bIsZero;
        }
        emitCheckedResult(ovf, () => {
          const res = this.newTemp(inner, "chkRes");
          this.emit({ k: "binop", dst: res.index, op, wasm, lhs: a.index, rhs: b.index });
          return res;
        });
        return;
      }

      // The Option/Result builtin methods. The receiver rides evalArgs' first
      // slot exactly like a collection receiver; the laws the lowering keeps:
      // - the tag read (`enumTag`) borrows, so isSome/isNone/isOk/isErr leave
      //   the receiver's reference untouched — the RC pass drops the receiver
      //   temp at scope end and a named binding keeps its value;
      // - the payload read (`loadPayload`) copies the payload (a heap payload
      //   dups its reference), and a receiver that was already a temporary —
      //   `m.get(k).unwrapOr(0)`, the common shape — is a dead temp container
      //   the RC pass drops right after, which is the same move `?`'s Ok arm
      //   performs; a named binding keeps its payload intact;
      // - the result enum (map/mapErr's Some/Ok rebuild, andThen's absent
      //   arm, okOr's both arms, unwrapOr has none) is built with
      //   `emitAllocEnum`, the exact shape `?` emits, so allocation consumes
      //   its payload and the RC discipline needs no new IR.
      // The range value's `len()` (the record's len law): the walk-entry
      // invariants first — both endpoints set (flags bits 0 and 1), the step
      // not zero and not i32's minimum — raising the library invariant trap
      // (kind 14, the std/trap entry's closed set) at the call, the record
      // carrying the range's flags word and step word. Then the visit count,
      // computed in i64 end to end so no span arithmetic overflows: the
      // exclusive span answers max(0, ceil((end-start)/|step|)), the
      // inclusive one max(0, trunc((end-start)/|step|) + 1) — a negatively
      // stepped range answers its positive twin's count (the record's
      // negative-step law) — and a count past i32's range is the invariant
      // trap too (the visit count does not fit the answer's words). The
      // branchless forms keep every compare exact; the call allocates
      // nothing.
      case "range_len": {
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        const recv = args[0]!;
        const member = (index: number, name: string): IrLocal => {
          const t = this.newTemp(I32_TYPE, name);
          this.emit({ k: "groupGet", dst: t.index, src: recv.index, member: index, wasm: "i32" });
          return t;
        };
        const startT = member(0, "rangeLenStart");
        const endT = member(1, "rangeLenEnd");
        const stepT = member(2, "rangeLenStep");
        const flagsT = member(3, "rangeLenFlags");

        // The invariant row: unset endpoints, step zero, step i32 minimum.
        const maskT = this.newTemp(I32_TYPE, "rangeLenMask");
        this.emit({ k: "binop", dst: maskT.index, op: "and", wasm: "i32", lhs: flagsT.index, rhs: this.emitConstI32(3, "rangeLenBits").index });
        const unsetT = this.newTemp(I32_TYPE, "rangeLenUnset");
        this.emit({ k: "binop", dst: unsetT.index, op: "ne", wasm: "i32", lhs: maskT.index, rhs: this.emitConstI32(3, "rangeLenSet").index });
        const zeroT = this.newTemp(I32_TYPE, "rangeLenZero");
        this.emit({ k: "binop", dst: zeroT.index, op: "eq", wasm: "i32", lhs: stepT.index, rhs: this.emitConstI32(0, "rangeLenZero2").index });
        const minT = this.newTemp(I32_TYPE, "rangeLenMin");
        this.emit({ k: "binop", dst: minT.index, op: "eq", wasm: "i32", lhs: stepT.index, rhs: this.emitConstI32(-2147483648, "rangeLenMinC").index });
        const badLow = this.newTemp(I32_TYPE, "rangeLenBad1");
        this.emit({ k: "binop", dst: badLow.index, op: "or", wasm: "i32", lhs: unsetT.index, rhs: zeroT.index });
        const badT = this.newTemp(I32_TYPE, "rangeLenBad");
        this.emit({ k: "binop", dst: badT.index, op: "or", wasm: "i32", lhs: badLow.index, rhs: minT.index });
        this.emit({
          k: "if",
          cond: badT.index,
          then: [
            {
              k: "call",
              func: "__rho_trap",
              args: [
                this.emitConstI32(TRAP_KIND_INVARIANT, "rangeLen.kind").index,
                flagsT.index,
                stepT.index,
                this.emitConstI32(0, "rangeLen.noC").index,
                this.emitConstI32(expr.span.start, "rangeLen.site").index,
                this.emitConstI32(0, "rangeLen.noMsg").index,
              ],
            },
          ],
          else: [],
        });

        // The i64 math: |step| branchless (safe past the invariant row),
        // the span, the two counts, the inclusive/exclusive select, the
        // overflow row, the conversion.
        const i32T: RhoType = { kind: "prim", name: "i32", wasm: "i32", heap: false };
        const i64T: RhoType = { kind: "prim", name: "i64", wasm: "i64", heap: false };
        const widen = (dst: IrLocal, src: IrLocal): void => {
          this.emit({ k: "convert", dst: dst.index, src: src.index, from: i32T, to: i64T });
        };
        const narrow = (dst: IrLocal, src: IrLocal): void => {
          this.emit({ k: "convert", dst: dst.index, src: src.index, from: i64T, to: i32T });
        };
        const step64 = this.newTemp(I64_TYPE, "rangeLenStep64");
        widen(step64, stepT);
        const signT = this.newTemp(I64_TYPE, "rangeLenSign");
        this.emit({ k: "binop", dst: signT.index, op: "shr_s", wasm: "i64", lhs: step64.index, rhs: this.emitConstI64(63n, "rangeLenSh63").index });
        const absX = this.newTemp(I64_TYPE, "rangeLenAbsX");
        this.emit({ k: "binop", dst: absX.index, op: "xor", wasm: "i64", lhs: step64.index, rhs: signT.index });
        const s64 = this.newTemp(I64_TYPE, "rangeLenS");
        this.emit({ k: "binop", dst: s64.index, op: "sub", wasm: "i64", lhs: absX.index, rhs: signT.index });
        const start64 = this.newTemp(I64_TYPE, "rangeLenStart64");
        widen(start64, startT);
        const end64 = this.newTemp(I64_TYPE, "rangeLenEnd64");
        widen(end64, endT);
        const span64 = this.newTemp(I64_TYPE, "rangeLenSpan");
        this.emit({ k: "binop", dst: span64.index, op: "sub", wasm: "i64", lhs: end64.index, rhs: start64.index });

        // Inclusive: trunc(span / s) + 1, clamped at 0.
        const inclDiv = this.newTemp(I64_TYPE, "rangeLenInclDiv");
        this.emit({ k: "binop", dst: inclDiv.index, op: "div", wasm: "i64", lhs: span64.index, rhs: s64.index });
        const inclRaw = this.newTemp(I64_TYPE, "rangeLenInclRaw");
        this.emit({ k: "binop", dst: inclRaw.index, op: "add", wasm: "i64", lhs: inclDiv.index, rhs: this.emitConstI64(1n, "rangeLenOne").index });
        const inclPos = this.newTemp(I32_TYPE, "rangeLenInclPos");
        this.emit({ k: "binop", dst: inclPos.index, op: "gt", wasm: "i64", lhs: inclRaw.index, rhs: this.emitConstI64(0n, "rangeLenZero64").index });
        const inclKeep64 = this.newTemp(I64_TYPE, "rangeLenInclKeep");
        widen(inclKeep64, inclPos);
        const inclMask = this.newTemp(I64_TYPE, "rangeLenInclMask");
        this.emit({ k: "binop", dst: inclMask.index, op: "sub", wasm: "i64", lhs: this.emitConstI64(0n, "rangeLenZero64b").index, rhs: inclKeep64.index });
        const cIncl = this.newTemp(I64_TYPE, "rangeLenIncl");
        this.emit({ k: "binop", dst: cIncl.index, op: "and", wasm: "i64", lhs: inclRaw.index, rhs: inclMask.index });

        // Exclusive: span > 0 ? (span + s - 1) / s : 0.
        const spanPos = this.newTemp(I32_TYPE, "rangeLenSpanPos");
        this.emit({ k: "binop", dst: spanPos.index, op: "gt", wasm: "i64", lhs: span64.index, rhs: this.emitConstI64(0n, "rangeLenZero64c").index });
        const spanKeep64 = this.newTemp(I64_TYPE, "rangeLenSpanKeep");
        widen(spanKeep64, spanPos);
        const spanMask = this.newTemp(I64_TYPE, "rangeLenSpanMask");
        this.emit({ k: "binop", dst: spanMask.index, op: "sub", wasm: "i64", lhs: this.emitConstI64(0n, "rangeLenZero64d").index, rhs: spanKeep64.index });
        const spanMinus = this.newTemp(I64_TYPE, "rangeLenSpanMinus");
        this.emit({ k: "binop", dst: spanMinus.index, op: "add", wasm: "i64", lhs: span64.index, rhs: this.emitConstI64(-1n, "rangeLenNeg1").index });
        const exclNum = this.newTemp(I64_TYPE, "rangeLenExclNum");
        this.emit({ k: "binop", dst: exclNum.index, op: "add", wasm: "i64", lhs: spanMinus.index, rhs: s64.index });
        const exclDiv = this.newTemp(I64_TYPE, "rangeLenExclDiv");
        this.emit({ k: "binop", dst: exclDiv.index, op: "div", wasm: "i64", lhs: exclNum.index, rhs: s64.index });
        const cExcl = this.newTemp(I64_TYPE, "rangeLenExcl");
        this.emit({ k: "binop", dst: cExcl.index, op: "and", wasm: "i64", lhs: exclDiv.index, rhs: spanMask.index });

        // The inclusive/exclusive select (flags bit 2).
        const inclBit = this.newTemp(I32_TYPE, "rangeLenInclBit");
        this.emit({ k: "binop", dst: inclBit.index, op: "shr_s", wasm: "i32", lhs: flagsT.index, rhs: this.emitConstI32(2, "rangeLenSh2").index });
        this.emit({ k: "binop", dst: inclBit.index, op: "and", wasm: "i32", lhs: inclBit.index, rhs: this.emitConstI32(1, "rangeLenOne32").index });
        const inclSel64 = this.newTemp(I64_TYPE, "rangeLenInclSel");
        widen(inclSel64, inclBit);
        const inclSelMask = this.newTemp(I64_TYPE, "rangeLenInclSelMask");
        this.emit({ k: "binop", dst: inclSelMask.index, op: "sub", wasm: "i64", lhs: this.emitConstI64(0n, "rangeLenZero64e").index, rhs: inclSel64.index });
        // The select: the all-ones mask keeps the INCLUSIVE count when bit 2
        // is set, its complement keeps the exclusive one.
        const notInclMask = this.newTemp(I64_TYPE, "rangeLenNotInclMask");
        this.emit({ k: "binop", dst: notInclMask.index, op: "xor", wasm: "i64", lhs: inclSelMask.index, rhs: this.emitConstI64(-1n, "rangeLenAllOnes").index });
        const exclSel = this.newTemp(I64_TYPE, "rangeLenExclSel");
        this.emit({ k: "binop", dst: exclSel.index, op: "and", wasm: "i64", lhs: cExcl.index, rhs: notInclMask.index });
        const posPart = this.newTemp(I64_TYPE, "rangeLenPosPart");
        this.emit({ k: "binop", dst: posPart.index, op: "and", wasm: "i64", lhs: cIncl.index, rhs: inclSelMask.index });
        const count64 = this.newTemp(I64_TYPE, "rangeLenCount");
        this.emit({ k: "binop", dst: count64.index, op: "or", wasm: "i64", lhs: exclSel.index, rhs: posPart.index });

        // The overflow row: a visit count past i32's range is the invariant
        // trap (the same record, the same pair).
        const overT = this.newTemp(I32_TYPE, "rangeLenOver");
        this.emit({ k: "binop", dst: overT.index, op: "gt", wasm: "i64", lhs: count64.index, rhs: this.emitConstI64(2147483647n, "rangeLenMax32").index });
        this.emit({
          k: "if",
          cond: overT.index,
          then: [
            {
              k: "call",
              func: "__rho_trap",
              args: [
                this.emitConstI32(TRAP_KIND_INVARIANT, "rangeLen.kindB").index,
                flagsT.index,
                stepT.index,
                this.emitConstI32(0, "rangeLen.noCB").index,
                this.emitConstI32(expr.span.start, "rangeLen.siteB").index,
                this.emitConstI32(0, "rangeLen.noMsgB").index,
              ],
            },
          ],
          else: [],
        });
        narrow(dst, count64);
        return;
      }

      case "enum_method": {
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        const recvType = this.typeOf((expr.callee as FieldExpr).object) as EnumType;
        const method = info.enumMethod!;
        const fnType = info.enumFnType;
        const resultEnum = info.enumResultType;

        // The variant tag compare: variant 0 carries the payload on Option
        // (Some) and Result (Ok); mapErr is the one method whose payload
        // variant is tag 1 (Result's Err).
        const payloadTag = method === "mapErr" ? 1 : 0;
        const tag = this.newTemp(I32_TYPE, "enumTag");
        this.emit({ k: "enumTag", dst: tag.index, local: args[0]!.index });
        const want = this.emitConstI32(payloadTag, "wantTag");
        const carrying = this.newTemp(I32_TYPE, "isCarrying");
        this.emit({ k: "binop", dst: carrying.index, op: "eq", wasm: "i32", lhs: tag.index, rhs: want.index });

        // isPresent/isAbsent answer the compare (negated) directly.
        if (method === "isPresent" || method === "isAbsent") {
          if (method === "isPresent") {
            this.emit({ k: "loadLocal", dst: dst.index, src: carrying.index, wasm: "i32" });
          } else {
            const zero = this.emitConstI32(0, "absentZero");
            this.emit({ k: "binop", dst: dst.index, op: "eq", wasm: "i32", lhs: carrying.index, rhs: zero.index });
          }
          return;
        }

        // The payload slot the carrying variant holds.
        const carryingVariant = recvType.def.variants[payloadTag]!;
        const carryingSlot = carryingVariant.slots[0]!;
        const hasPayload = fnType !== undefined && wasmOf(fnType.params[0]!) !== "none";

        // Declare the destination before the branch (the `?` law): a heap
        // result written only on one arm homes to the arm's frame otherwise,
        // and the RC inserter would drop it at branch end.
        this.emit({ k: "declareLocal", local: dst.index });

        const carryingList: IrInstr[] = [];
        this.intoList(carryingList, () => {
          if (method === "unwrapOr" || method === "unwrap") {
            // The payload itself is the answer: the copy leaves the receiver
            // container to the RC pass (dead temp = dropped, binding = kept).
            this.emit({
              k: "loadPayload",
              dst: dst.index,
              local: args[0]!.index,
              slot: 0,
              offset: carryingSlot.offset,
              wasm: wasmOf(carryingSlot.type) as WasmVal,
              heap: carryingSlot.heap,
            });
            return;
          }
          if (method === "okOr") {
            // Ok(v): the receiver's payload becomes the answer's Ok payload.
            // The copy leaves the receiver container to the RC pass (dead
            // temp = dropped, binding = kept) and the enum build consumes
            // it — the exact shape `?`'s carrying arm emits.
            if (wasmOf(carryingSlot.type) === "none") {
              this.emitAllocEnum({ def: resultEnum!.def, variantIndex: payloadTag, payloadTypes: [] }, dst, []);
              return;
            }
            const payload = this.newTemp(carryingSlot.type, "okOrPay");
            this.emit({
              k: "loadPayload",
              dst: payload.index,
              local: args[0]!.index,
              slot: 0,
              offset: carryingSlot.offset,
              wasm: wasmOf(carryingSlot.type) as WasmVal,
              heap: carryingSlot.heap,
            });
            this.emitAllocEnum(
              { def: resultEnum!.def, variantIndex: payloadTag, payloadTypes: [carryingSlot.type] },
              dst,
              [payload],
            );
            return;
          }
          // map / mapErr / andThen: extract the payload (when the width is
          // real), call the function value through the env's table slot, and
          // build the answer.
          let payloadArg: IrLocal | undefined;
          if (hasPayload) {
            payloadArg = this.newTemp(fnType!.params[0]!, "enumPay");
            this.emit({
              k: "loadPayload",
              dst: payloadArg.index,
              local: args[0]!.index,
              slot: 0,
              offset: carryingSlot.offset,
              wasm: wasmOf(carryingSlot.type) as WasmVal,
              heap: carryingSlot.heap,
            });
          }
          // Borrowed-env convention: the closure argument is read borrowed —
          // the arg temp keeps its reference (released at frame end), the
          // call neither dups nor releases.
          const envArg = this.borrowedRead(args[1]!, "fnenv");
          if (envArg === undefined) return; // ill-typed callee (compile already failed)
          const callArgs = payloadArg !== undefined ? [payloadArg.index] : [];
          if (method === "andThen") {
            // The function's return IS the answer enum.
            this.emitCallIndirect(envArg, callArgs, fnType!.params, fnType!.ret, dst, 0, undefined, true);
            return;
          }
          const retUnit = wasmOf(fnType!.ret) === "none";
          const retTemp = retUnit ? undefined : this.newTemp(fnType!.ret, "mapRes");
          this.emitCallIndirect(envArg, callArgs, fnType!.params, fnType!.ret, retTemp, 0, undefined, true);
          this.emitAllocEnum(
            { def: resultEnum!.def, variantIndex: payloadTag, payloadTypes: [fnType!.ret] },
            dst,
            retTemp !== undefined ? [retTemp] : [],
          );
        });

        const absentList: IrInstr[] = [];
        this.intoList(absentList, () => {
          if (method === "unwrapOr") {
            // The fallback keeps its own reference (evalArgs moved it into a
            // temp); the copy into dst leaves that temp to the RC pass.
            this.emit({ k: "loadLocal", dst: dst.index, src: args[1]!.index, wasm: args[1]!.wasm as WasmVal });
            return;
          }
          if (method === "unwrap") {
            // None under `unwrap()`: the trapping law ends the run right
            // here, with the assertion family's record shape — the fixed
            // pool message names the operation (no value interpolation; the
            // trap has nothing honest to say about an arbitrary payload),
            // and the record's offset names the call site. The message's
            // bytes live in the static string pool forever (immortal
            // literals), so the host reads them after the trap with no
            // allocation on the trap path. The call never returns, but the
            // code after it must still be well-formed — the pre-declared dst
            // takes a dead zero (a heap local's null is the same zero), the
            // same law `unreachable` lowers with (the vector's zero rides the
            // splat that law spells).
            const entry = this.addString(OPTION_NONE_TRAP_MESSAGE);
            const kind = this.emitConstI32(TRAP_KIND_OPTION_NONE, "unwrap.kind");
            const zeroIndex = this.emitConstI32(0, "unwrap.zeroIndex");
            const zeroLength = this.emitConstI32(0, "unwrap.zeroLength");
            const offset = this.emitConstI32(expr.span.start, "unwrap.offset");
            const msgPtr = this.emitConstI32(
              this.poolBase + entry.offset + STATIC_STRING_DATA_OFFSET,
              "unwrap.msgPtr",
            );
            const msgLen = this.emitConstI32(entry.len, "unwrap.msgLen");
            this.emit({
              k: "call",
              func: "__rho_trap",
              args: [kind.index, zeroIndex.index, zeroLength.index, offset.index, msgPtr.index, msgLen.index],
            });
            this.emitDeadZero(dst, "unwrap.zero");
            return;
          }
          if (method === "okOr") {
            // Err(err): the argument — evalArgs moved it into its temp, the
            // same law unwrapOr's fallback keeps — becomes the answer's Err
            // payload instead of being copied bare into dst.
            const errVariant = resultEnum!.def.variants[1 - payloadTag]!;
            const errSlot = errVariant.slots[0]!;
            if (errSlot === undefined || wasmOf(errSlot.type) === "none") {
              this.emitAllocEnum({ def: resultEnum!.def, variantIndex: 1 - payloadTag, payloadTypes: [] }, dst, []);
              return;
            }
            this.emitAllocEnum(
              { def: resultEnum!.def, variantIndex: 1 - payloadTag, payloadTypes: [errSlot.type] },
              dst,
              [args[1]!],
            );
            return;
          }
          // The absent variant of the answer enum. Option's None is
          // payload-less; Result's other arm carries a payload — map keeps
          // the receiver's Err, andThen propagates it, mapErr's Ok arm keeps
          // the receiver's Ok value — so the slot copies off the receiver
          // exactly like the carrying arm's does.
          const absentVariant = recvType.def.variants[1 - payloadTag]!;
          const absentSlot = absentVariant.slots[0]!;
          if (absentSlot === undefined || wasmOf(absentSlot.type) === "none") {
            this.emitAllocEnum({ def: resultEnum!.def, variantIndex: 1 - payloadTag, payloadTypes: [] }, dst, []);
            return;
          }
          const absentPayload = this.newTemp(absentSlot.type, "absentPay");
          this.emit({
            k: "loadPayload",
            dst: absentPayload.index,
            local: args[0]!.index,
            slot: 0,
            offset: absentSlot.offset,
            wasm: wasmOf(absentSlot.type) as WasmVal,
            heap: absentSlot.heap,
          });
          this.emitAllocEnum(
            { def: resultEnum!.def, variantIndex: 1 - payloadTag, payloadTypes: [absentSlot.type] },
            dst,
            [absentPayload],
          );
        });

        this.emit({ k: "if", cond: carrying.index, then: carryingList, else: absentList });
        return;
      }
      // The integer bit intrinsics (INT_BIT_METHODS in checker.ts pins the
      // law each name carries). Every member is ONE IR instruction over the
      // receiver's own width — which emits exactly one wasm instruction —
      // except `byteswap`, which NO wasm instruction computes: its expansion
      // is the standard rotate-and-mask pair (six instructions, five
      // constants, no branches, no traps), built from the same IR ops the
      // ordinary operators use, so the RC and balance passes see nothing new.
      // The unsigned views (udiv/urem/shr_u and the ordering family) retired
      // with the unsigned types: their spellings are the operators on u32/u64.
      case "int_bits": {
        const bitOp = info.intOp!;
        const args = evalArgs();
        if (dst === undefined || dst.wasm === "none") return;
        const wasm = wasmOf(info.argType ?? I32_TYPE) as WasmVal;
        if (bitOp === "rotl" || bitOp === "rotr") {
          this.emit({
            k: "binop",
            dst: dst.index,
            op: bitOp,
            wasm,
            lhs: args[0]!.index,
            rhs: args[1]!.index,
          });
          return;
        }
        if (bitOp === "byteswap") {
          // byteswap32(x) = rotl((x & 0xFF00FF00) >>u 8 | (x & 0x00FF00FF) << 8, 16):
          // the odd-position bytes move down one byte, the even ones up one,
          // and the rotate then trades the two halfwords — every byte ends up
          // in its mirrored position. The `>>u 8` is LOGICAL (shr_u): the
          // byte's value rides, the sign bit does not propagate.
          // 0x12345678 -> 0x78563412. Pure bit shuffling: no traps, and the
          // RC pass sees only scalar temps.
          const bswap32 = (srcLocal: number): IrLocal => {
            const hiMask = this.emitConstI32(0xff00ff00 | 0, "bswapHiC");
            const loMask = this.emitConstI32(0x00ff00ff, "bswapLoC");
            const eight = this.emitConstI32(8, "bswap8");
            const half = this.emitConstI32(16, "bswapRot");
            const odd = this.newTemp(I32_TYPE, "bswapOdd");
            this.emit({ k: "binop", dst: odd.index, op: "and", wasm: "i32", lhs: srcLocal, rhs: hiMask.index });
            const oddShr = this.newTemp(I32_TYPE, "bswapOddShr");
            this.emit({ k: "binop", dst: oddShr.index, op: "shr_u", wasm: "i32", lhs: odd.index, rhs: eight.index });
            const even = this.newTemp(I32_TYPE, "bswapEven");
            this.emit({ k: "binop", dst: even.index, op: "and", wasm: "i32", lhs: srcLocal, rhs: loMask.index });
            const evenShl = this.newTemp(I32_TYPE, "bswapEvenShl");
            this.emit({ k: "binop", dst: evenShl.index, op: "shl", wasm: "i32", lhs: even.index, rhs: eight.index });
            const merged = this.newTemp(I32_TYPE, "bswapMerge");
            this.emit({ k: "binop", dst: merged.index, op: "or", wasm: "i32", lhs: oddShr.index, rhs: evenShl.index });
            const out = this.newTemp(I32_TYPE, "bswapRot");
            this.emit({ k: "binop", dst: out.index, op: "rotl", wasm: "i32", lhs: merged.index, rhs: half.index });
            return out;
          };
          const x = args[0]!.index;
          if (wasm !== "i64") {
            const out = bswap32(x);
            this.emit({ k: "storeLocal", dst: dst.index, src: out.index, wasm: "i32" });
            return;
          }
          // byteswap64: swap the two 32-bit words (each through the i32
          // expansion above) and recombine — the NEW low half is the old
          // HIGH half byteswapped. Every byte lands in its mirrored
          // position: byte 0 rides lo32's byte 0 into bswap32's byte 3 and
          // the shift puts it at byte 7. No single wasm instruction computes
          // a 64-bit byteswap either; this is the honest expansion.
          const hiWord64 = this.newTemp(I64_TYPE, "bswapHi64");
          this.emit({ k: "binop", dst: hiWord64.index, op: "shr_u", wasm: "i64", lhs: x, rhs: this.emitConstI64(32n, "bswap32").index });
          const hiWord = this.newTemp(I32_TYPE, "bswapHiW");
          this.emit({ k: "convertInt", dst: hiWord.index, src: hiWord64.index, to: "i32" });
          const loWord = this.newTemp(I32_TYPE, "bswapLoW");
          this.emit({ k: "convertInt", dst: loWord.index, src: x, to: "i32" });
          const newLo = bswap32(hiWord.index);
          const newHi = bswap32(loWord.index);
          const newLo64 = this.newTemp(I64_TYPE, "bswapNewLo");
          this.emit({ k: "convertInt", dst: newLo64.index, src: newLo.index, to: "i64" });
          const newHi64 = this.newTemp(I64_TYPE, "bswapNewHi");
          this.emit({ k: "convertInt", dst: newHi64.index, src: newHi.index, to: "i64" });
          const shifted = this.newTemp(I64_TYPE, "bswapShift");
          this.emit({ k: "binop", dst: shifted.index, op: "shl", wasm: "i64", lhs: newHi64.index, rhs: this.emitConstI64(32n, "bswapHiSh").index });
          this.emit({ k: "binop", dst: dst.index, op: "or", wasm: "i64", lhs: newLo64.index, rhs: shifted.index });
          return;
        }
        // clz / ctz / popcount: one integer unop (the wasm count-low trio).
        this.emit({
          k: "unop",
          dst: dst.index,
          op: bitOp === "popcount" ? "popcnt" : (bitOp as "clz" | "ctz"),
          wasm,
          src: args[0]!.index,
        });
        return;
      }
    }
  }
};
}
