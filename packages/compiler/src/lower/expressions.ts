// The lowering pass, the evalExpr dispatcher, closure/method-value/enum allocation, value blocks and if.

import {
  BlockExpr,
  ClosureExpr,
  Expr,
  FieldExpr,
  IfExpr,
  IndexExpr,
  MatchArm,
} from "../ast.js";
import { EnumCtorInfo, MethodValueInfo } from "../checker.js";
import {
  IrClosureCapture,
  IrEnumPayload,
  IrInstr,
  IrLocal,
} from "../ir.js";
import {
  RhoType,
  WasmVal,
  fieldAt,
  groupTypeMembers,
  isGroupType,
  isHeap,
  isNicheEnum,
  isPackedView,
  isValueStruct,
  simdFamilyOf,
  valueStructFieldSpan,
  valueStructMembers,
  wasmOf,
} from "../types.js";
import { TRAP_KIND_INDEX_OOB } from "../ir.js";
import { ConstDef, ConstValue } from "../checker/records.js";
import { CLOSURE_SLOT_OFFSET, I32_TYPE, narrowLawOf, simdLaneNegOp, unboxedArrayElem } from "./shared.js";
import type { LowererCtor } from "./core.js";

export function WithExpressions<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {

  // ------------------------------------------------------------------
  // Expressions: evaluate `expr` and write its value into `dst`
  // ------------------------------------------------------------------

  /**
   * `completedReturns` marks a match whose value is returned right away (the
   * function body's tail expression or a `return match`). Its completed-arm
   * paths then end in an explicit `return` of the carrier instead of falling
   * through, so every dispatch level structurally terminates and the
   * auto-generated trailing return of the carrier is provably unreachable —
   * the RC verifier otherwise sees a heap carrier consumed before any arm
   * initialized it when every arm body returns early.
   */
  evalExpr(expr: Expr, dst: IrLocal | undefined, completedReturns = false): void {
    // A defer action's replay: a captured operand answers by loading the
    // frame local the `defer` filled — nothing re-evaluates at the exit.
    // The capture already ran the widening and upcast hooks (the capture
    // went through this same entry at the defer site), so the local holds
    // the consumer-ready value and the load is direct.
    if (this.deferReplay !== undefined) {
      const cap = this.deferReplay.get(expr);
      if (cap !== undefined) {
        if (dst !== undefined && dst.wasm !== "none" && cap.wasm !== "none") {
          this.emit({ k: "loadLocal", dst: dst.index, src: cap.index, wasm: cap.wasm });
        }
        return;
      }
    }
    // An implicit widening recorded by the checker (the lossless lattice:
    // byte→i32→i64, byte→i64, f32→f64, inserted at binary operands, call
    // arguments, stores, returns and field inits): evaluate the raw value
    // into its own temp, then convert into the wider destination — one hook,
    // so every lowering path that evaluates the node carries the conversion
    // (a discarded position skips it; the value dies where it lands). The
    // depth guard mirrors the dyn upcast's: the recursive evaluation of the
    // same node takes the raw path.
    const widening =
      dst !== undefined && dst.wasm !== "none" && this.widenDepth === 0
        ? this.check.widenings.get(expr)
        : undefined;
    if (widening !== undefined) {
      const srcTemp = this.newTemp(widening.from, "widenSrc");
      this.widenDepth++;
      // The recorded type of a widened node is the WIDER type (the checker's
      // post-hoc flip), but the node lowers at its OWN type here: a written
      // cast under the widening (`narrow as byte` feeding an i32 slot) is a
      // wrap the slot's direct widening would skip — the same flip-back the
      // dyn upcast's evaluation applies.
      //
      // This hook and the written `x as T` lower to the same instruction
      // stream — the operand into a temp, one convert into the destination —
      // so the two spellings' modules are byte-different only where the
      // emitter embeds source coordinates (the trace frames and the
      // stack-budget trap record carry their site's span start), and those
      // differ because the spellings occupy different text. No observable
      // behavior rides the difference.
      const saved = this.check.typeOf.get(expr);
      this.check.typeOf.set(expr, widening.from);
      this.evalExpr(expr, srcTemp, completedReturns);
      if (saved !== undefined) this.check.typeOf.set(expr, saved);
      this.widenDepth--;
      this.emit({ k: "convert", dst: dst!.index, src: srcTemp.index, from: widening.from, to: widening.to });
      return;
    }
    // A dyn-to-dyn upcast (`d as dyn Super` over a supertrait chain): the
    // source box evaluates whole, then the compare-and-re-box chain over the
    // source trait's impl receivers answers the fresh `dyn Super` object.
    const rebox = this.check.dynReboxes.get(expr);
    if (rebox !== undefined && expr.kind === "CastExpr") {
      const srcTemp = this.newTemp(this.typeOf(expr.expr), "reboxSrc");
      this.evalExpr(expr.expr, srcTemp, completedReturns);
      if (dst === undefined || dst.wasm === "none") {
        // Discarded position: the fresh box still needs an owner so the RC
        // pass releases it; a throwaway temp dies at frame end.
        const box = this.newTemp(this.typeOf(expr), "dynBox");
        this.emitDynRebox(rebox, box, srcTemp);
      } else {
        this.emitDynRebox(rebox, dst, srcTemp);
      }
      return;
    }
    // A trait-object upcast recorded by the checker (`expr as dyn Trait` and
    // every implicit flow into a dyn position): evaluate the concrete value
    // into its own temp, then box it — one heap object carrying the vtable
    // base and the value as a strong reference. The suppression counter keeps
    // the recursive evaluation of the same node on the concrete path, and the
    // node's recorded type flips back to the concrete one for the duration:
    // several lowering paths (struct literals, casts, match arms) dispatch on
    // the node's own type.
    const upcast = this.check.dynUpcasts.get(expr);
    if (upcast !== undefined && this.dynUpcastDepth === 0) {
      const srcTemp = this.newTemp(upcast.srcType, "dynSrc");
      this.dynUpcastDepth++;
      this.check.typeOf.set(expr, upcast.srcType);
      this.evalExpr(expr, srcTemp, completedReturns);
      this.check.typeOf.set(expr, upcast.dynType);
      this.dynUpcastDepth--;
      if (dst === undefined || dst.wasm === "none") {
        // Discarded position: the box still needs an owner so the RC pass
        // releases it; a throwaway temp dies at frame end.
        const box = this.newTemp(upcast.dynType, "dynBox");
        this.emitAllocDyn(upcast, box, srcTemp, expr.span.start);
      } else {
        this.emitAllocDyn(upcast, dst, srcTemp, expr.span.start);
      }
      return;
    }
    switch (expr.kind) {
      case "IntLitExpr": {
        if (dst === undefined) return;
        const wasm = wasmOf(this.typeOf(expr));
        if (wasm === "none") return;
        const value: number | bigint =
          wasm === "i64" ? expr.value : Number(expr.value);
        this.emit({ k: "const", dst: dst.index, wasm, value });
        return;
      }

      case "FloatLitExpr": {
        if (dst === undefined) return;
        const wasm = wasmOf(this.typeOf(expr));
        if (wasm === "none") return;
        this.emit({ k: "const", dst: dst.index, wasm, value: expr.value });
        return;
      }

      case "BoolLitExpr": {
        if (dst === undefined) return;
        this.emit({ k: "const", dst: dst.index, wasm: "i32", value: expr.value ? 1 : 0 });
        return;
      }

      case "CharLitExpr": {
        if (dst === undefined) return;
        this.emit({ k: "const", dst: dst.index, wasm: "i32", value: expr.value });
        return;
      }

      case "StringLitExpr": {
        if (dst === undefined) return;
        const entry = this.addString(expr.value);
        this.emit({ k: "loadStaticString", dst: dst.index, dataOffset: entry.offset, len: entry.len });
        return;
      }

      case "BytesLitExpr":
        this.lowerBytesLit(expr, dst);
        return;

      case "InterpStringExpr":
        this.lowerInterpString(expr, dst);
        return;

      case "UnitLitExpr":
        return;

      case "IdentExpr": {
        // A top-level constant use. The scalar-literal family keeps the
        // source-inlining law: lower the initializer literal right here —
        // the value sequence the literal would have produced, RC included
        // (a string constant allocates exactly where the written string
        // would have). Every other accepted shape is the constant's
        // compile-time value: a heap aggregate reads its static pool object
        // (an `i32.const` address, patched after the pool assembles), a
        // value-shaped group assembles from leaf constants, a folded scalar
        // is the constant instruction — all zero-allocation reads.
        const cnst = this.check.constUses.get(expr);
        if (cnst !== undefined) {
          this.emitConstMention(cnst, dst);
          return;
        }
        const ctor = this.check.enumCtors.get(expr);
        if (ctor !== undefined) {
          if (dst !== undefined) this.emitAllocEnum(ctor, dst, [], expr.span.start);
          return;
        }
        const entry = this.lookupEntry(expr.name);
        if (entry !== undefined && "capture" in entry) {
          if (dst === undefined) return;
          if (entry.boxed) {
            // Boxed capture: read the value out of the shared cell.
            this.emitBoxedCaptureRead(dst, entry);
          } else {
            this.emitCaptureRead(dst, entry);
          }
          return;
        }
        if (entry !== undefined && "cell" in entry) {
          // Boxed variable in the enclosing function: read through the cell.
          if (dst === undefined) return;
          this.emitCellRead(dst, entry);
          return;
        }
        const fnVal = this.check.fnValues.get(expr);
        if (fnVal !== undefined) {
          this.emitFnRefAlloc(fnVal, dst, expr.span.start);
          return;
        }
        if (entry === undefined || dst === undefined) return;
        const local = entry as IrLocal;
        // Any expression use other than being a call's callee kills the
        // devirtualization proof: the value may escape (argument, store,
        // return, capture) and the callee's behavior is invisible here.
        this.devirtFacts.delete(local.index);
        if (local.wasm === "none") return;
        this.emit({ k: "loadLocal", dst: dst.index, src: local.index, wasm: local.wasm });
        return;
      }

      case "PathExpr": {
        // A single-payload variant used as a fn value: allocate the
        // zero-capture closure object over the shared constructor thunk.
        const ctorVal = this.check.variantCtorValues.get(expr);
        if (ctorVal !== undefined) {
          this.emitVariantCtorAlloc(ctorVal, dst, expr.span.start);
          return;
        }
        // The expression-position associated-const read (`T.TAG`, the
        // tag-dispatch law): the node answers its folded compile-time value
        // — one constant instruction, no load, no projection remains.
        const constRead = this.check.assocConstReads.get(expr);
        if (constRead !== undefined) {
          if (dst === undefined) return;
          const wasm = wasmOf(this.typeOf(expr));
          if (wasm === "none") return;
          this.emit({
            k: "const",
            dst: dst.index,
            wasm,
            value: wasm === "i64" ? BigInt(constRead.value) : Number(constRead.value),
          });
          return;
        }
        const info = this.check.enumCtors.get(expr);
        if (info === undefined || dst === undefined) return;
        this.emitAllocEnum(info, dst, [], expr.span.start);
        return;
      }

      case "UnaryExpr": {
        // Overloaded unary minus: the checker resolved the node to a `neg`
        // impl method; the call consumes the operand reference.
        const negTarget = this.check.operatorCalls.get(expr);
        if (negTarget !== undefined) {
          const operandTemp = this.evalToTemp(expr.operand, "negOperand");
          if (operandTemp === undefined) return;
          if (dst === undefined) {
            const discarded = this.newTemp(this.typeOf(expr), "negDiscard");
            this.emit({ k: "call", dst: discarded.index, func: negTarget, args: [operandTemp.index] });
          } else {
            this.emit({ k: "call", dst: dst.index, func: negTarget, args: [operandTemp.index] });
          }
          return;
        }
        if (dst === undefined) {
          this.evalExpr(expr.operand, undefined);
          return;
        }
        const operandTemp = this.evalToTemp(expr.operand, "unop");
        const wasm = wasmOf(this.typeOf(expr));
        if (operandTemp === undefined || wasm === "none") return;
        // The typed SIMD surface's float families: the per-lane neg, the
        // family-spelled unop (the integer families refuse at the checker —
        // the wasm set has no lane neg for them).
        const negLanes = expr.op === "-" ? simdFamilyOf(this.typeOf(expr.operand)) : undefined;
        if (negLanes !== undefined) {
          this.emit({ k: "unop", dst: dst.index, op: simdLaneNegOp(negLanes), wasm: "v128", src: operandTemp.index });
          return;
        }
        // The narrow law: negating a narrow value reduces the result to its
        // width (byte masks to 8 bits; i8 sign-extends; u16 masks to 16).
        const mask = expr.op === "-" ? narrowLawOf(this.typeOf(expr.operand)) : undefined;
        this.emit({
          k: "unop",
          dst: dst.index,
          op: expr.op === "-" ? "neg" : "not",
          wasm,
          src: operandTemp.index,
          ...(mask ? { mask } : {}),
        });
        return;
      }

      case "BinaryExpr":
        this.lowerBinary(expr, dst);
        return;

      case "CallExpr":
        this.lowerCall(expr, dst);
        return;

      case "FieldExpr": {
        const methodValue = this.check.methodValues.get(expr);
        if (methodValue !== undefined) {
          this.lowerMethodValue(expr, methodValue, dst);
          return;
        }
        // An extern class getter: the read lowers to the getter
        // door — the receiver borrowed, the answer into the destination.
        const getterMangled = this.check.handlePropReads.get(expr);
        if (getterMangled !== undefined) {
          const sig = this.check.functions.get(getterMangled);
          if (sig !== undefined && dst !== undefined) {
            const recvArg = this.evalBorrowedReceiver(expr.object);
            if (recvArg !== undefined) {
              if (dst.wasm !== "none") {
                this.emit({ k: "call", dst: dst.index, func: sig.name, args: [recvArg], borrowArgs: true, span: expr.span });
              } else {
                this.emit({ k: "call", func: sig.name, args: [recvArg], borrowArgs: true, span: expr.span });
              }
            }
          }
          return;
        }
        if (dst === undefined) {
          this.evalExpr(expr.object, undefined);
          return;
        }
        // The direct unboxed-element field read (`a[i].f` over a struct-array
        // lever element): the value answers from the buffer in place — the
        // bounds check, the data word, one strided address, the field's
        // scalar member words — with NO boxed twin allocated. See the
        // method's law below for the shapes it claims; everything else
        // falls through to the ordinary paths (the twin read among them,
        // semantically identical at the boxing allocation's cost).
        if (this.tryEmitUnboxedElemFieldRead(expr, dst)) return;
        const objType = this.typeOf(expr.object);
        if (objType.kind !== "struct") return;
        // A packed-struct VIEW field read (`v.x` over View[Vertex]): the
        // view's two words give the region address (data pointer + view
        // offset, computed once per access); the field answers from the
        // elem's PACKED member walk. Every member loads through loadPacked
        // — the aligned direct form or the byte-assembly, the static
        // offset's alignment deciding — and a group-typed field fills the
        // destination member-wise from scalar temps.
        if (isPackedView(objType) && objType.def.view !== undefined) {
          const elem = objType.def.view.elem;
          if (elem.kind !== "struct") return;
          const field2 = fieldAt(elem.def, expr.field);
          if (field2 === undefined) return;
          const viewT = this.evalToTemp(expr.object, "viewVal");
          if (viewT === undefined) return;
          const ownerT = this.newTemp(I32_TYPE, "viewOwner");
          this.emit({ k: "groupGet", dst: ownerT.index, src: viewT.index, member: 0, wasm: "i32" });
          const offT = this.newTemp(I32_TYPE, "viewOff");
          this.emit({ k: "groupGet", dst: offT.index, src: viewT.index, member: 1, wasm: "i32" });
          const addrT = this.newTemp(I32_TYPE, "viewAddr");
          this.emit({ k: "binop", dst: addrT.index, op: "add", wasm: "i32", lhs: ownerT.index, rhs: offT.index });
          const members = valueStructMembers(elem.def);
          const span = valueStructFieldSpan(elem.def, field2.name);
          if (span === undefined || span.count === 0) return;
          for (let i = 0; i < span.count; i++) {
            const m = members[span.start + i]!;
            const piece = this.newTemp(m.type, "viewPiece");
            this.emit({
              k: "loadPacked",
              dst: piece.index,
              addr: addrT.index,
              offset: m.offset,
              bytes: m.size as 1 | 2 | 4 | 8,
              wasm: m.wasm as WasmVal,
              ...(m.type.kind === "prim" && (m.type.name === "i8" || m.type.name === "i16") ? { signed: true } : {}),
            });
            if (span.count === 1) {
              this.emit({ k: "loadLocal", dst: dst.index, src: piece.index, wasm: m.wasm as WasmVal });
            } else {
              this.emit({ k: "groupSet", dst: dst.index, member: i, src: piece.index, wasm: m.wasm as WasmVal });
            }
          }
          return;
        }
        // Reading through a value-struct OBJECT (`p.x`, `p.a` where p is a
        // group binding): the members are the object's own wasm locals —
        // groupGet copies them, no memory access, no RC traffic. A nested
        // group field (`p.a`) fills the destination group member slot by
        // slot, with the destination's own index in `dstMember`.
        const field = fieldAt(objType.def, expr.field);
        if (field === undefined || field.size === 0) return;
        if (isValueStruct(objType)) {
          const objTemp = this.evalToTemp(expr.object, "fieldBase");
          if (objTemp === undefined) return;
          const span = valueStructFieldSpan(objType.def, field.name);
          if (span === undefined) return;
          // A group-typed field (a value struct, or an inline enum) reads
          // member-wise: its own member list supplies each word's width.
          const fieldMembers = isGroupType(field.type) ? groupTypeMembers(field.type) : undefined;
          for (let i = 0; i < span.count; i++) {
            const member = fieldMembers !== undefined ? fieldMembers[i]! : undefined;
            this.emit({
              k: "groupGet",
              dst: dst.index,
              src: objTemp.index,
              member: span.start + i,
              wasm: (member !== undefined ? member.wasm : wasmOf(field.type)) as WasmVal,
              ...(fieldMembers !== undefined && span.count > 1 ? { dstMember: i } : {}),
            });
          }
          return;
        }
        const objTemp = this.evalToTemp(expr.object, "fieldBase");
        if (objTemp === undefined) return;
        this.emit({
          k: "loadField",
          dst: dst.index,
          local: objTemp.index,
          offset: field.offset,
          wasm: wasmOf(field.type) as WasmVal,
          heap: field.heap,
        });
        return;
      }

      case "IndexExpr":
        // A generic function named with its type arguments (`id[i32]`) is a
        // fn value: the zero-capture closure over the instantiation, exactly
        // a bare function name's value form. The checker records it in
        // fnValues keyed by this node; the index walk never sees it.
        if (this.check.fnValues.get(expr) !== undefined) {
          this.emitFnRefAlloc(this.check.fnValues.get(expr)!, dst, expr.span.start);
          return;
        }
        this.lowerIndexExpr(expr, dst);
        return;

      case "SliceExpr":
        this.lowerSliceExpr(expr, dst);
        return;

      case "RangeExpr":
        this.lowerRangeExpr(expr, dst);
        return;

      case "TryExpr":
        this.lowerTry(expr, dst);
        return;

      case "AwaitExpr":
        // The position law keeps awaits in statement shapes the async walk
        // lowers; this case exists so an error-recovery walk evaluates the
        // operand as the ordinary expression it types as.
        this.evalExpr((expr as { expr: Expr }).expr, dst);
        return;

      case "CastExpr":
        this.lowerCast(expr, dst);
        return;

      case "StructLitExpr":
        this.lowerStructLit(expr, dst);
        return;

      case "TupleExpr":
        this.lowerTupleExpr(expr, dst);
        return;

      case "ArrayLitExpr":
        this.lowerArrayLit(expr, dst);
        return;

      case "MapLitExpr":
        this.lowerMapLit(expr, dst);
        return;

      case "SetLitExpr":
        this.lowerSetLit(expr, dst);
        return;

      case "BlockExpr":
        this.lowerValueBlock(expr, dst);
        return;

      case "IfExpr":
        this.lowerIf(expr, dst, false);
        return;

      case "MatchExpr":
        this.lowerMatch(expr, dst, completedReturns);
        return;

      case "LoopExpr":
        this.lowerLoopExpr(expr, dst);
        return;

      case "ClosureExpr":
        this.lowerClosureCreation(expr, dst);
        return;

      case "ComptimeExpr":
        // The comptime prefix never lowers: a constant whose evaluation
        // succeeded carries its folded value (the mention path reads
        // `cnst.value` and never the initializer), and a refused
        // evaluation already failed the compile with E0321. This case
        // exists so an error-recovery walk (a value-less def whose
        // mentions lower defensively) evaluates the wrapped call as the
        // ordinary runtime call it types as.
        this.evalExpr((expr as { expr: Expr }).expr, dst);
        return;

      case "ErrorExpr":
        return;
    }
  }

  /**
   * Create the closure object for a closure expression: claim the site's
   * funcref slot, read/move/copy every capture into a temp, and allocate the
   * env object with the captures packed at their layout offsets.
   *
   * Boxed (mutable) captures store a strong reference to the variable's cell:
   * sourced from the function's cell local it arrives via loadLocal, which the
   * RC pass turns into a `dup` (a retain — the function keeps its own
   * reference), and from an enclosing closure's env slot as a fresh reference.
   * The cell therefore outlives whichever party drops its reference last.
   */
  lowerClosureCreation(expr: ClosureExpr, dst: IrLocal | undefined): void {
    const info = this.check.closureSites.get(expr);
    if (info === undefined) return;
    const layout = this.check.ctx.closureLayout(info.captures.map((c) => c.type));
    const { slot, name } = this.claimClosureSlot(expr, info.fnType, layout, info.captures);
    // A closure in a discarded position still needs an owner so the RC pass
    // can release it; a throwaway temp is dropped at frame end.
    const target = dst ?? this.newTemp(info.fnType, "closure");

    const captures: IrClosureCapture[] = [];
    info.captures.forEach((capture, i) => {
      const slotLayout = layout.captures[i]!;
      const wasm = wasmOf(capture.type);
      if (wasm === "none") return; // unit capture: no slot content
      const temp = this.newTemp(capture.type, `cap.${capture.name}`);
      const entry = this.lookupEntry(capture.name);
      // Capturing a local into another closure's env escapes the frame: the
      // new closure may outlive it, store it, or call it in another body —
      // so the value's identity is unprovable here.
      if (entry !== undefined && !("capture" in entry) && !("cell" in entry)) {
        this.devirtFacts.delete(entry.index);
      }
      if (capture.boxed) {
        if (entry !== undefined && "capture" in entry) {
          // Shared cell referenced by an enclosing closure's env: fresh ref.
          this.emitCaptureRead(temp, entry);
        } else if (entry !== undefined && "cell" in entry) {
          // Retain the function's own cell: loadLocal on a heap local makes
          // the RC pass insert a dup, so both sides hold strong references.
          this.emit({ k: "loadLocal", dst: temp.index, src: entry.local, wasm: wasm as WasmVal });
        }
      } else if (entry !== undefined && "capture" in entry) {
        // Sourced from an enclosing closure's env: take a fresh reference.
        this.emitCaptureRead(temp, entry);
      } else if (entry !== undefined && "cell" in entry) {
        // A boxed variable captured by value: never happens (every capture of
        // a boxed variable is boxed), but read the value out for robustness.
        this.emitCellRead(temp, entry);
      } else if (entry !== undefined && this.isAggregateType(capture.type)) {
        // Move: the checker invalidated the original; transfer its slot.
        this.emit({ k: "storeLocal", dst: temp.index, src: entry.index, wasm: wasm as WasmVal });
      } else if (entry !== undefined) {
        // Copy (value types) or RC-dup (shared heap types).
        this.emit({ k: "loadLocal", dst: temp.index, src: entry.index, wasm: wasm as WasmVal });
      }
      // A group capture (a value struct, or an inline enum) expands to one
      // entry per member word: each rides its own offset inside the capture
      // span the layout packed (offset + member offset), its own width, and
      // its member index into the source temp's consecutive slots — the
      // closure object stores the group's words exactly as a struct field
      // embeds them, no heap object, no RC word.
      const capMembers = groupTypeMembers(capture.type);
      if (capMembers !== undefined) {
        capMembers.forEach((m, k) => {
          captures.push({
            offset: slotLayout.offset + m.offset,
            src: temp.index,
            wasm: m.wasm as WasmVal,
            member: k,
          });
        });
      } else {
        captures.push({ offset: slotLayout.offset, src: temp.index, wasm: wasm as WasmVal });
      }
    });

    this.emit({
      k: "allocClosure",
      dst: target.index,
      typeId: layout.typeId,
      size: layout.size,
      fnSlot: slot,
      captures,
      site: expr.span.start,
    });
    this.closureProvenance.set(target.index, name);
  }

  /**
   * The direct unboxed-element field read: `prog[pc].inst` over an array
   * whose element rides the struct-array lever answers from the buffer in
   * place — the array's own bounds check (the `a[i]` read's law: one
   * `0 <= i < len` pair, the OOB trap carrying the indexing site's own
   * span), the data-pointer word, one strided address, then the field's
   * member words loaded straight out of the element's slot. No boxed twin
   * is allocated, so a hot loop over struct-array elements costs no
   * per-read allocation (the std regex program walk is the shape this
   * keeps at the boxed law's flat profile).
   *
   * The read is a pure copy-out, so the members this path claims are the
   * plain word-scalars and the handle words (the handle's `heap: true`
   * loadPacked flag — the loadField law's twin — hands the copy its own
   * reference without a twin); the narrow/half storage spans
   * (i8/i16/u16/byte/f16/bf16) would re-lay what the twin's loadField
   * expansion already keeps correct, and v128 has no packed span. A
   * group-typed field (an inline enum, a nested value struct) fills the
   * destination member-wise — the packed-view read's exact shape.
   * Everything else — a get-spelled receiver, a deeper chain, any excluded
   * member — answers undefined and the caller falls through to the
   * ordinary evaluation, semantically identical at the twin allocation's
   * cost.
   */
  tryEmitUnboxedElemFieldRead(expr: FieldExpr, dst: IrLocal): boolean {
    if (expr.object.kind !== "IndexExpr") return false;
    const indexExpr = expr.object as IndexExpr;
    const arrType = this.typeOf(indexExpr.object);
    if (arrType.kind !== "array" || arrType.elem.kind !== "struct") return false;
    const info = unboxedArrayElem(arrType.elem);
    if (info === undefined) return false;
    const elem = arrType.elem;
    const field = fieldAt(elem.def, expr.field);
    if (field === undefined) return false;
    const span = valueStructFieldSpan(elem.def, field.name);
    if (span === undefined || span.count === 0) return false;
    const typedMembers = valueStructMembers(elem.def);
    const members = info.layout.members;
    // The member law: every claimed member is a plain 4/8-byte scalar or a
    // handle word (the heap flag's loadField-twin law above) — no narrow or
    // half storage span (the twin's loadField expansion keeps those
    // correct), no vector (no packed span).
    for (let k = 0; k < span.count; k++) {
      const typed = typedMembers[span.start + k]!;
      if (typed.type.kind === "prim") {
        const name = typed.type.name;
        if (name === "i8" || name === "i16" || name === "u16" || name === "byte" || name === "f16" || name === "bf16") return false;
      }
      if (typed.wasm === "v128") return false;
    }
    // The borrowed-place window law: the receiver reads borrowed, the index
    // evaluates after it — code the index runs may free the array under the
    // walk. Those shapes take the ordinary owned read paths (the false
    // return falls through to them), which hold their own reference.
    if (this.placeWindowMayFree(indexExpr.object, [indexExpr.indices[0]!])) return false;
    const recv = this.evalBorrowedReceiver(indexExpr.object);
    if (recv === undefined) return false;
    const idx = this.evalToTemp(indexExpr.indices[0]!, "unboxFieldIdx");
    if (idx === undefined) return false;
    const lenT = this.newTemp(I32_TYPE, "unboxFieldLen");
    // Both header words are plain i32 scalars, so the loads ride heap:false
    // — the flag is the RC pass's "this loads an RC pointer, dup it" mark,
    // and the len/data words are raw counts and raw buffer pointers.
    this.emit({ k: "loadField", dst: lenT.index, local: recv, offset: 12, wasm: "i32", heap: false });
    const zero = this.emitConstI32(0, "unboxFieldZero");
    const neg = this.newTemp(I32_TYPE, "unboxFieldNeg");
    this.emit({ k: "binop", dst: neg.index, op: "lt", wasm: "i32", lhs: idx.index, rhs: zero.index });
    const over = this.newTemp(I32_TYPE, "unboxFieldOver");
    this.emit({ k: "binop", dst: over.index, op: "ge", wasm: "i32", lhs: idx.index, rhs: lenT.index });
    const bad = this.newTemp(I32_TYPE, "unboxFieldBad");
    this.emit({ k: "binop", dst: bad.index, op: "or", wasm: "i32", lhs: neg.index, rhs: over.index });
    const trap = (): Extract<IrInstr, { k: "call" }> => {
      const kind = this.emitConstI32(TRAP_KIND_INDEX_OOB, "unboxField.trapKind");
      return {
        k: "call",
        func: "__rho_trap",
        args: [
          kind.index,
          idx.index,
          lenT.index,
          this.emitConstI32(indexExpr.span.start, "unboxField.trapOffset").index,
          this.emitConstI32(0, "unboxField.trapNoMsg").index,
          this.emitConstI32(0, "unboxField.trapNoLen").index,
        ],
      };
    };
    this.emit({ k: "if", cond: bad.index, then: [trap()], else: [] });
    const dataT = this.newTemp(I32_TYPE, "unboxFieldData");
    this.emit({ k: "loadField", dst: dataT.index, local: recv, offset: 20, wasm: "i32", heap: false });
    const strideT = this.emitConstI32(info.layout.stride, "unboxFieldStride");
    const scaledT = this.newTemp(I32_TYPE, "unboxFieldScaled");
    this.emit({ k: "binop", dst: scaledT.index, op: "mul", wasm: "i32", lhs: idx.index, rhs: strideT.index });
    const addrT = this.newTemp(I32_TYPE, "unboxFieldAddr");
    this.emit({ k: "binop", dst: addrT.index, op: "add", wasm: "i32", lhs: dataT.index, rhs: scaledT.index });
    for (let k = 0; k < span.count; k++) {
      const m = members[span.start + k]!;
      const typed = typedMembers[span.start + k]!;
      const isHandle = isHeap(typed.type);
      // A lone handle member loads straight into the destination: the word
      // is an RC reference the copy owns (`heap: true`, the loadField law's
      // twin — rc-insert rewrites the flag to the dupReg), so an
      // intermediate piece would claim the +1 twice. Every other shape
      // loads a scalar piece first; a group destination fills member-wise,
      // the packed-view read's exact shape.
      if (span.count === 1) {
        this.emit({
          k: "loadPacked",
          dst: dst.index,
          addr: addrT.index,
          offset: m.offset,
          bytes: m.slotBytes as 1 | 2 | 4 | 8,
          wasm: m.wasm as WasmVal,
          ...(isHandle ? { heap: true } : {}),
        });
        continue;
      }
      const piece = this.newTemp(typed.type, "unboxFieldPiece");
      this.emit({
        k: "loadPacked",
        dst: piece.index,
        addr: addrT.index,
        offset: m.offset,
        bytes: m.slotBytes as 1 | 2 | 4 | 8,
        wasm: m.wasm as WasmVal,
        ...(isHandle ? { heap: true } : {}),
      });
      this.emit({ k: "groupSet", dst: dst.index, member: k, src: piece.index, wasm: m.wasm as WasmVal });
    }
    return true;
  }

  /**
   * Create a method value (`h.op` used without calling it): a closure object
   * whose only capture is the receiver, taken by value at this moment.
   *
   * Receiver sourcing, mirroring the checker's by-value law:
   * - A heap-typed local receiver (string/struct/enum/...) MOVES: the checker
   *   invalidated the original, so the variable's slot transfers.
   * - A value-typed local receiver is copied.
   * - A receiver captured by an enclosing closure reads a fresh reference from
   *   that environment (the method value's env takes it over).
   * - Any other expression is evaluated once into a temp and that temp's
   *   ownership flows into the env.
   */
  lowerMethodValue(expr: FieldExpr, info: MethodValueInfo, dst: IrLocal | undefined): void {
    // A mut method's value form captures the receiver's CELL: the thunk
    // reads the cell as a borrowed view at every call, so the mutation
    // lands in the object the binding still names (the checker rooted the
    // method value at a mutable `let mut` binding, which noteLocalUse
    // already boxed). The capture dups the cell's own pointer — the closure
    // object holds a strong reference to the same shared box the frame's
    // binding uses, and the cell dies with the last of them.
    if (info.mut === true) {
      const cellDef = this.check.ctx.cellDef(info.recvType)!;
      const cellType: RhoType = { kind: "struct", def: cellDef };
      const layout = this.check.ctx.closureLayout([cellType]);
      const { slot, name } = this.methodValueSlot(info);
      const target = dst ?? this.newTemp(info.fnType, "mval");
      const object = expr.object;
      const entry = object.kind === "IdentExpr" ? this.lookupEntry(object.name) : undefined;
      const cellTemp = this.newTemp(cellType, "mval.cell");
      let captured = false;
      if (entry !== undefined && "cell" in entry) {
        // Same-frame boxed binding: the frame local owns the cell; the
        // capture dups the cell's own pointer.
        this.emit({ k: "loadLocal", dst: cellTemp.index, src: entry.local, wasm: "i32" });
        captured = true;
      } else if (entry !== undefined && "capture" in entry && entry.boxed === true) {
        // Enclosing closure's env slot holds the cell: a fresh reference.
        this.emitCaptureRead(cellTemp, entry);
        captured = true;
      }
      if (!captured) {
        // Checker-refused shape (error recovery): build the plain value
        // form so the module stays valid.
        this.evalExpr(object, undefined);
        this.emit({ k: "allocClosure", dst: target.index, typeId: layout.typeId, size: layout.size, fnSlot: slot, captures: [], site: expr.span.start });
        this.closureProvenance.set(target.index, name);
        return;
      }
      const captureOffset = layout.captures[0]?.offset ?? CLOSURE_SLOT_OFFSET + 4;
      this.emit({
        k: "allocClosure",
        dst: target.index,
        typeId: layout.typeId,
        size: layout.size,
        fnSlot: slot,
        captures: [{ offset: captureOffset, src: cellTemp.index, wasm: "i32" as WasmVal }],
        site: expr.span.start,
      });
      this.closureProvenance.set(target.index, name);
      return;
    }
    const layout = this.check.ctx.closureLayout([info.recvType]);
    const { slot, name } = this.methodValueSlot(info);
    // A method value in a discarded position still needs an owner so the RC
    // pass can release it; a throwaway temp is dropped at frame end.
    const target = dst ?? this.newTemp(info.fnType, "mval");

    const captures: IrClosureCapture[] = [];
    const wasm = wasmOf(info.recvType);
    if (wasm !== "none") {
      const captureOffset = layout.captures[0]!.offset;
      const object = expr.object;
      const entry = object.kind === "IdentExpr" ? this.lookupEntry(object.name) : undefined;
      // Method-value creation consumes the receiver (by-value move for heap
      // receivers): whatever facts the receiver variable carried die here.
      if (entry !== undefined && !("capture" in entry) && !("cell" in entry)) {
        this.devirtFacts.delete(entry.index);
      }
      const temp = this.newTemp(info.recvType, "mval.recv");
      if (entry !== undefined && "capture" in entry) {
        // Sourced from an enclosing closure's env: take a fresh reference,
        // whose ownership transfers into the method value's env.
        this.emitCaptureRead(temp, entry);
      } else if (entry !== undefined && "cell" in entry) {
        // A mutable capture: only value receivers reach this path (the checker
        // rejects moving a heap value out of a shared cell). Copy the value out.
        this.emitCellRead(temp, entry);
      } else if (entry !== undefined) {
        if (isHeap(info.recvType)) {
          // Move: the checker invalidated the original; transfer its slot.
          this.emit({ k: "storeLocal", dst: temp.index, src: entry.index, wasm: wasm as WasmVal });
        } else {
          // Copy (value types).
          this.emit({ k: "loadLocal", dst: temp.index, src: entry.index, wasm: wasm as WasmVal });
        }
      } else {
        const evaluated = this.evalToTemp(object, "mval.recv");
        if (evaluated !== undefined) {
          this.emit({ k: "storeLocal", dst: temp.index, src: evaluated.index, wasm: wasm as WasmVal });
        }
      }
      // A group receiver (a value struct, or an inline enum) expands to one
      // entry per member word inside the capture span, exactly the closure
      // capture's shape.
      const recvMembers = groupTypeMembers(info.recvType);
      if (recvMembers !== undefined) {
        recvMembers.forEach((m, k) => {
          captures.push({ offset: captureOffset + m.offset, src: temp.index, wasm: m.wasm as WasmVal, member: k });
        });
      } else {
        captures.push({ offset: captureOffset, src: temp.index, wasm: wasm as WasmVal });
      }
    }

    this.emit({
      k: "allocClosure",
      dst: target.index,
      typeId: layout.typeId,
      size: layout.size,
      fnSlot: slot,
      captures,
      site: expr.span.start,
    });
    this.closureProvenance.set(target.index, name);
  }

  emitAllocEnum(info: EnumCtorInfo, dst: IrLocal, payloadTemps: (IrLocal | undefined)[], site?: number): void {
    const variant = info.def.variants[info.variantIndex]!;
    // The INLINE layout: no allocation at all — the group assembly writes
    // the tag word and copies each payload slot's words into the destination
    // local's member slots (a scalar slot moves its temp; a value-struct or
    // nested-inline-enum payload copies member-wise from its group temp).
    if (info.def.inline === true) {
      const inits: { src: number; wasm: WasmVal }[] = [];
      variant.slots.forEach((slot, slotIdx) => {
        const temp = payloadTemps[slotIdx];
        if (temp === undefined) return; // error recovery: slot keeps its zero
        inits.push({ src: temp.index, wasm: temp.wasm as WasmVal });
      });
      this.emit({ k: "enumInit", dst: dst.index, tag: info.variantIndex, payloads: inits });
      return;
    }
    const payloads: IrEnumPayload[] = [];
    variant.slots.forEach((slot, slotIdx) => {
      const wasm = wasmOf(slot.type);
      if (wasm === "none") return;
      const temp = payloadTemps[slotIdx];
      if (temp === undefined) return; // error recovery: slot stays zeroed
      payloads.push({
        slot: slotIdx,
        offset: slot.offset,
        src: temp.index,
        wasm: wasm as WasmVal,
      });
    });
    this.emit({
      k: "allocEnum",
      dst: dst.index,
      typeId: info.def.typeId,
      size: info.def.size,
      variantTag: info.variantIndex,
      payloads,
      ...(site !== undefined ? { site } : {}),
    });
  }

  /**
   * One mention of a top-level constant. The scalar-literal family (no
   * folded value) keeps the source-inlining law — the initializer evaluates
   * right here. Every other accepted shape is the constant's compile-time
   * value, read with zero allocations: a heap aggregate (an `Array`, a heap
   * struct or tuple, a boxed enum) names its static pool object — a
   * `constAddr` the emitter resolves against the pruned pool — a folded
   * scalar is the constant instruction, a folded string the pool pointer,
   * and a value-shaped group (a value struct, a fixed array, an inline
   * enum) assembles from leaf constants at the site.
   */
  emitConstMention(cnst: ConstDef, dst: IrLocal | undefined): void {
    const value = cnst.value;
    if (value === undefined) {
      // The scalar-literal family: the source-inlining law, unchanged.
      this.evalExpr(cnst.init, dst);
      return;
    }
    if (dst === undefined) return; // aggregates carry no effects to keep
    if (value.k === "string") {
      const entry = this.addString(value.value);
      this.emit({ k: "loadStaticString", dst: dst.index, dataOffset: entry.offset, len: entry.len });
      return;
    }
    if (isHeap(cnst.type)) {
      // A NICHE Option constant whose folded value is the nullary variant
      // (None): 0 IS the value — no object, no pool record. The folded
      // spellings never produce one today (a variant-1 initializer builds at
      // the mention site, the source-inlining law), so this is the defensive
      // case the design note requires handled; a niche Some falls through to
      // the constAddr path and the pool lays the PAYLOAD object alone.
      if (value.k === "enum" && isNicheEnum(value.type) && value.type.def.variants[value.variantIndex]!.slots.length === 0) {
        const zero = this.emitConstI32(0, "cnst.none");
        this.emit({ k: "loadLocal", dst: dst.index, src: zero.index, wasm: "i32" });
        return;
      }
      // The static pool object's address, resolved at emit time against the
      // pruned pool (an unused constant's object emits no bytes).
      this.emit({ k: "constAddr", dst: dst.index, name: cnst.name });
      this.pendingConstMentions.push({ instr: this.emitList[this.emitList.length - 1]!, name: cnst.name });
      return;
    }
    this.emitConstValueInto(value, cnst.type, dst, "cnst");
  }

  /**
   * Emit one folded constant value into `dst` under its static type: the
   * scalar leaves as constant instructions, a string as its pool pointer,
   * a value struct or fixed array as one groupInit of leaf constants, an
   * inline enum as one enumInit. Group members cannot be heap-typed (the
   * eligibility law), so the recursion terminates in scalars and strings.
   */
  emitConstValueInto(value: ConstValue, type: RhoType, dst: IrLocal, label: string): void {
    switch (value.k) {
      case "string": {
        const entry = this.addString(value.value);
        this.emit({ k: "loadStaticString", dst: dst.index, dataOffset: entry.offset, len: entry.len });
        return;
      }
      case "int":
      case "char": {
        const wasm = wasmOf(type);
        if (wasm === "none") return;
        this.emit({ k: "const", dst: dst.index, wasm, value: value.value as number | bigint });
        return;
      }
      case "float": {
        const wasm = wasmOf(type);
        if (wasm === "none") return;
        this.emit({ k: "const", dst: dst.index, wasm, value: value.value });
        return;
      }
      case "bool": {
        this.emit({ k: "const", dst: dst.index, wasm: "i32", value: value.value ? 1 : 0 });
        return;
      }
      case "enum": {
        // The inline layout: tag word, then each slot's words — the exact
        // shape `emitAllocEnum` assembles for a runtime variant value.
        const variant = value.type.def.variants[value.variantIndex]!;
        const temps: IrLocal[] = [];
        for (let i = 0; i < variant.slots.length; i++) {
          const slot = variant.slots[i]!;
          const payload = value.payloads[i];
          if (payload === undefined || wasmOf(slot.type) === "none") continue;
          const temp = this.newTemp(slot.type, `${label}.ctor${i}`);
          this.emitConstValueInto(payload, slot.type, temp, `${label}.ctor${i}`);
          temps.push(temp);
        }
        this.emit({
          k: "enumInit",
          dst: dst.index,
          tag: value.variantIndex,
          payloads: temps.map((t) => ({ src: t.index, wasm: t.wasm as WasmVal })),
        });
        return;
      }
      case "struct":
      case "array": {
        // The constant group: every member's leaf evaluates into its own
        // temp first, the member list assembles afterwards — the struct
        // literal's written-order law, all leaves constant. A nested group
        // member builds into a sub-temp and splices member-wise.
        const parts: { value: ConstValue | undefined; type: RhoType }[] = [];
        if (type.kind === "struct" && type.def.fixArray !== undefined) {
          const elems = value.k === "array" ? value.elems : [];
          for (let i = 0; i < type.def.fixArray.n; i++) {
            parts.push({ value: elems[i], type: type.def.fixArray.elem });
          }
        } else if (type.kind === "struct") {
          for (let i = 0; i < type.def.fields.length; i++) {
            parts.push({
              value: value.k === "struct" ? value.fields[i] : undefined,
              type: type.def.fields[i]!.type,
            });
          }
        } else {
          return; // error recovery: not a group shape
        }
        const members: { src: number; wasm: WasmVal }[] = [];
        for (let i = 0; i < parts.length; i++) {
          const part = parts[i]!;
          if (part.value === undefined || wasmOf(part.type) === "none") continue;
          if (isGroupType(part.type)) {
            const sub = this.newTemp(part.type, `${label}.${i}`);
            this.emitConstValueInto(part.value, part.type, sub, `${label}.${i}`);
            this.pushGroupMembers(sub, part.type, members, `${label}.${i}`);
          } else {
            const temp = this.newTemp(part.type, `${label}.${i}`);
            this.emitConstValueInto(part.value, part.type, temp, `${label}.${i}`);
            members.push({ src: temp.index, wasm: wasmOf(part.type) as WasmVal });
          }
        }
        this.emit({ k: "groupInit", dst: dst.index, fields: members });
        return;
      }
    }
  }

  /** Block in value position: tail expression goes into `dst`. */
  lowerValueBlock(block: BlockExpr, dst: IrLocal | undefined): void {
    this.pushScope();
    this.lowerStmtList(block.stmts, block.tail, (t, after) => {
      this.evalExpr(t, dst);
      after();
    });
    if (block.tail === undefined && dst !== undefined) {
      // Unit-valued block in value position (or one the checker typed as the
      // expected type while every statement diverged): write a default so the
      // destination slot is always initialized. The zero must match the
      // destination slot's own wasm type — wasm rejects an i32 store into an
      // i64/f32/f64 local even in statically dead code — and a GROUP
      // destination's `wasm` field is the "i32" placeholder, never a member's
      // declared width, so `emitDeadZero` spells the zero member by member.
      this.emitDeadZero(dst, "block.zero");
    }
    this.popScope();
  }

  lowerIf(expr: IfExpr, dst: IrLocal | undefined, dstPreDeclared: boolean): void {
    // `if let PATTERN = EXPR { ... } else { ... }` is the two-arm match
    // spelled flat: the same dispatch, the else branch playing the wildcard
    // arm (and an `else if let` chain riding it as the arm's IfExpr body).
    // The let pattern's bindings are declared by the test tree exactly like a
    // match arm's, so no new shape exists at the IR level.
    if (expr.letPattern !== undefined) {
      const elseBody: BlockExpr | IfExpr =
        expr.elseBranch ??
        { kind: "BlockExpr", stmts: [], span: expr.thenBranch.span };
      const arms: MatchArm[] = [
        { pattern: expr.letPattern, body: expr.thenBranch, span: expr.letPattern.span },
        {
          pattern: { kind: "WildcardPat", span: elseBody.span },
          body: elseBody,
          span: elseBody.span,
        },
      ];
      this.lowerMatchDispatch(expr.cond, arms, dst);
      return;
    }
    const condTemp = this.evalToTemp(expr.cond, "ifcond");
    if (condTemp === undefined) {
      // Ill-typed condition (compile already failed); lower branches best-effort.
      this.lowerBranchBlock(expr.thenBranch, dst);
      if (expr.elseBranch !== undefined) {
        this.lowerBranchValue(expr.elseBranch, dst);
      }
      return;
    }

    if (dst !== undefined && !dstPreDeclared) {
      this.emit({ k: "declareLocal", local: dst.index });
    }

    const thenList: IrInstr[] = [];
    this.intoList(thenList, () => this.lowerBranchBlock(expr.thenBranch, dst));

    const elseList: IrInstr[] = [];
    if (expr.elseBranch !== undefined) {
      this.intoList(elseList, () => this.lowerBranchValue(expr.elseBranch!, dst));
    } else if (dst !== undefined) {
      this.intoList(elseList, () => {
        // Zero of the destination slot's own type (see lowerValueBlock) —
        // a group carrier's zero goes member by member (`emitDeadZero`).
        this.emitDeadZero(dst, "if.else.zero");
      });
    }

    this.emit({ k: "if", cond: condTemp.index, then: thenList, else: elseList });
  }

  /** Lower a then-branch block, writing its value into `dst`. */
  lowerBranchBlock(block: BlockExpr, dst: IrLocal | undefined): void {
    this.pushScope();
    this.lowerStmtList(block.stmts, block.tail, (t, after) => {
      this.evalExpr(t, dst);
      after();
    });
    if (block.tail === undefined && dst !== undefined) {
      // Zero of the destination slot's own type (see lowerValueBlock) —
      // a group carrier's zero goes member by member (`emitDeadZero`).
      this.emitDeadZero(dst, "branch.zero");
    }
    this.popScope();
  }

  /** Lower an else-branch (block or chained if), writing its value into `dst`. */
  lowerBranchValue(branch: BlockExpr | IfExpr, dst: IrLocal | undefined): void {
    if (branch.kind === "BlockExpr") {
      this.lowerBranchBlock(branch, dst);
    } else {
      this.lowerIf(branch, dst, true);
    }
  }
};
}
