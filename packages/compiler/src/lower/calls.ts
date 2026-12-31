// The lowering pass, user function and method calls.

import { CallExpr, Expr, FieldExpr, IdentExpr, IndexExpr, SpreadExpr } from "../ast.js";
import { IrInstr, IrLocal, TRAP_KIND_INDEX_OOB, TRAP_KIND_INVARIANT } from "../ir.js";
import { groupArrayLayout } from "../grouparray.js";
import {
  FnSignature,
  RhoType,
  WasmVal,
  fieldAt,
  groupTypeMembers,
  isHeap,
  isInlineEnum,
  isSlice,
  isValueStruct,
  sizeOfType,
  wasmOf,
} from "../types.js";
import {
  unboxedArrayElem,
  unboxedHelperName,
  BOOL_TYPE,
  I32_TYPE,
  arrayElemSuffix,
  arrayElemTag,
  boundaryReachesUnboxedArray,
  guardedGroupElemMask,
  isByteType,
  richExternResult,
} from "./shared.js";
import type { VariadicCallInfo } from "../checker/records.js";
import type { LowererCtor } from "./core.js";

export function WithCalls<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {

  lowerCall(expr: CallExpr, dst: IrLocal | undefined): void {
    // A variadic call: the fixed prefix lowers like a plain call's, the rest
    // parameter's array builds from the gathered tail — or, under the
    // callee's zero-alloc refinement, the spread source's borrowing view
    // passes through with nothing built at all.
    const variadic = this.check.variadicCalls?.get(expr);
    if (variadic !== undefined) {
      this.lowerVariadicCall(expr, variadic, dst);
      return;
    }

    // The packed-struct view creation (`Vertex.view(bytes, off)`): the
    // checker recorded the answer; the lowering reads the borrowed bytes'
    // data pointer, checks the offset against the region (runtime — the
    // offset may be computed), and answers the two-word View group.
    const viewCreated = this.check.viewCreations.get(expr);
    if (viewCreated !== undefined) {
      this.lowerPackedViewCreation(expr, viewCreated, dst);
      return;
    }

    // Built-in function or method call
    const builtin = this.check.builtinCalls.get(expr);
    if (builtin !== undefined) {
      this.lowerBuiltinCall(expr, builtin, dst);
      return;
    }

    // An extern class member call: constructor/static (no
    // receiver) or method (receiver borrowed first), lowered exactly like
    // the extern call path — the arguments borrow for the call, an fn
    // parameter keeps its two-word crossing, and the checker's resolution
    // names the synthesized import.
    const handleMangled = this.check.handleCalls.get(expr);
    if (handleMangled !== undefined) {
      const sig = this.check.functions.get(handleMangled);
      if (sig !== undefined) {
        this.lowerHandleMemberCall(expr, sig, dst);
        return;
      }
    }

    // User-defined method call: receiver.method(args...)
    const methodMangled = this.check.methodCalls.get(expr);
    if (methodMangled !== undefined && expr.callee.kind === "FieldExpr") {
      const sig = this.check.functions.get(methodMangled);
      if (sig !== undefined) {
        const recvExpr = (expr.callee as FieldExpr).object;
        // An unboxed-struct ELEMENT receiver (`items[0].mut()`): the element
        // boxes into a fresh twin (the bounds-checked `s` get), the call
        // borrows the twin (the mutation lands in the twin's own words), and
        // the `s` set decomposes the twin back into the element after the
        // call — the round-trip the field-write place keeps. Neither
        // receiver law can stand in here: the inline element has no pointer
        // to borrow, and the owned fallback would mutate a twin whose death
        // loses the write.
        if (this.check.mutMethodCalls.has(expr)) {
          // The window law at the round-trip arm: the twin's get/set pair
          // addresses the array through a borrowed chain, and code the
          // arguments (or a chain index step) run may free that array
          // between the walk and the set — the write would land in freed
          // memory. The hazardous shapes evaluate the chain's prefix OWNED
          // (the resolver answers `owned`) and the site drops it after the
          // set; every other site keeps the borrowed walk byte for byte.
          const recvWindowHazard = this.placeWindowMayFree(recvExpr, expr.args);
          const ubRecv = this.resolveUnboxedElemMutReceiver(recvExpr, recvWindowHazard);
          if (ubRecv !== undefined) {
            const ub = unboxedArrayElem(ubRecv.elem)!;
            const twin = this.newTemp(ubRecv.elem, "mutRecvTwin");
            const tagT = this.emitConstI32(ub.structTypeId, "mutRecvTag");
            this.emit({
              k: "call",
              dst: twin.index,
              func: unboxedHelperName("get", ub.layout, false),
              args: [ubRecv.recv, ubRecv.idx.index, tagT.index],
              borrowRecv: true,
              span: expr.span,
            });
            const args: number[] = [twin.index];
            const fills = this.check.defaultArgs.get(expr) ?? [];
            const argCount = expr.args.length + fills.length;
            const count = Math.min(argCount, sig.params.length - 1);
            for (let i = 0; i < count; i++) {
              const paramType = sig.params[i + 1]!.type;
              const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
              const argTemp = this.newTemp(paramType, `arg${i}`);
              this.evalExpr(arg, argTemp);
              args.push(argTemp.index);
            }
            for (let i = count; i < argCount; i++) {
              const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
              this.evalExpr(arg, undefined);
            }
            const borrowedArgs = this.sliceReturnBorrowedArgs(sig, true);
            if (dst !== undefined && dst.wasm !== "none") {
              this.emit({
                k: "call",
                dst: dst.index,
                func: sig.name,
                args,
                borrowRecv: true,
                ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
                span: expr.span,
              });
            } else {
              this.emit({
                k: "call",
                func: sig.name,
                args,
                borrowRecv: true,
                ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
                span: expr.span,
              });
            }
            this.emit({
              k: "call",
              func: unboxedHelperName("set", ub.layout, false),
              args: [ubRecv.recv, ubRecv.idx.index, twin.index],
              borrowRecv: true,
              span: expr.span,
            });
            if (ubRecv.owned !== undefined) this.emit({ k: "drop", local: ubRecv.owned.index });
            return;
          }
        }
        // A mut call on a VALUE-STRUCT receiver rides the group ABI
        // field-wise: the members copy in as the flattened first parameter,
        // the call's extra results (`dst2`) carry the method's final `self`
        // members back, and the write lands member-wise through the
        // receiver place. No RC traffic anywhere — group members are
        // untracked scalars.
        if (
          this.check.mutMethodCalls.has(expr) &&
          (isValueStruct(this.typeOf(recvExpr)) || isInlineEnum(this.typeOf(recvExpr)))
        ) {
          this.lowerValueStructMutCall(expr, sig, recvExpr, dst);
          return;
        }
        // A mut call (`sig.mutSelf`, receiver approved by the place law) or
        // a handle face's method (`sig.boundarySelf` — the module's
        // live-handle side holds the strong reference, so every call site
        // borrows): the receiver rides the borrowed ABI — read as a borrowed
        // place (one plain load per step, no dup), the call flagged
        // `borrowRecv`, so the site performs zero RC operations and the
        // callee never drops the receiver. The caller's binding stays fully
        // usable.
        //
        // THE WINDOW LAW: the borrowed reference is the owner chain's own,
        // and the arguments evaluate AFTER the read — code they run may
        // release that chain (a captured root reassigned through its cell,
        // an argument handed the root itself, a chain index step that calls)
        // and the call would write through a dangling pointer (deterministic
        // RC frees the object under the site). Those shapes take the owned
        // read instead: one dup at the walk, the call borrows the temp, one
        // drop after the call — the same evaluation order, the object
        // provably alive under the callee's hands. Every other site keeps
        // the borrowed lowering byte for byte.
        const recvWindowHazard =
          this.check.mutMethodCalls.has(expr) || sig.boundarySelf === true
            ? this.placeWindowMayFree(recvExpr, expr.args)
            : false;
        const recvArg =
          this.check.mutMethodCalls.has(expr) || sig.boundarySelf === true
            ? recvWindowHazard
              ? this.evalOwnedReceiver(recvExpr, sig.params[0]!.type)
              : this.evalBorrowedReceiver(recvExpr)
            : undefined;
        if (recvArg !== undefined) {
          const args: number[] = [recvArg];
          // Trailing defaults lower like a plain call's (see the regular-call
          // path): the checker's clones evaluate at the call site, after the
          // written arguments. The receiver slot is never defaulted.
          const fills = this.check.defaultArgs.get(expr) ?? [];
          const argCount = expr.args.length + fills.length;
          const count = Math.min(argCount, sig.params.length - 1);
          for (let i = 0; i < count; i++) {
            const paramType = sig.params[i + 1]!.type;
            const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
            const argTemp = this.newTemp(paramType, `arg${i}`);
            this.evalExpr(arg, argTemp);
            args.push(argTemp.index);
          }
          for (let i = count; i < argCount; i++) {
            const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
            this.evalExpr(arg, undefined);
          }
          // A mut-self method's returned view roots at the borrowed receiver
          // (never moved) or at an ordinary parameter — only the latter
          // carries the borrow marks.
          const borrowedArgs = this.sliceReturnBorrowedArgs(sig, true);
          if (dst !== undefined && dst.wasm !== "none") {
            this.emit({
              k: "call",
              dst: dst.index,
              func: sig.name,
              args,
              borrowRecv: true,
              ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
              span: expr.span,
            });
          } else {
            this.emit({
              k: "call",
              func: sig.name,
              args,
              borrowRecv: true,
              ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
              span: expr.span,
            });
          }
          // The window cure's release: the owned receiver temp dies here,
          // not at the frame's end (a loop's every iteration must release
          // its own dup).
          if (recvWindowHazard) this.emit({ k: "drop", local: recvArg });
          return;
        }
        const args: number[] = [];
        const recvTemp = this.newTemp(sig.params[0]!.type, "selfArg");
        this.evalExpr((expr.callee as FieldExpr).object, recvTemp);
        args.push(recvTemp.index);
        // Trailing defaults, same as the plain-call path: the checker's
        // clones evaluate at the call site, after the written arguments.
        const fills = this.check.defaultArgs.get(expr) ?? [];
        const argCount = expr.args.length + fills.length;
        const count = Math.min(argCount, sig.params.length - 1);
        for (let i = 0; i < count; i++) {
          const paramType = sig.params[i + 1]!.type;
          const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
          const argTemp = this.newTemp(paramType, `arg${i}`);
          this.evalExpr(arg, argTemp);
          args.push(argTemp.index);
        }
        for (let i = count; i < argCount; i++) {
          const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
          this.evalExpr(arg, undefined);
        }
        // The owning receiver is parameter 0: a returned view rooted at it
        // borrows the receiver argument like any other owner argument. A
        // handle face's method whose receiver was no borrowable place (a
        // temporary — `mk().decode(x)`) keeps its owned temp and flags the
        // call `borrowRecv` anyway: the callee reads the receiver without
        // dropping it, and the temp's own release stays with the caller (its
        // last mention) — the transfer would leak the reference the callee
        // does not own.
        const borrowedArgs = this.sliceReturnBorrowedArgs(sig, false);
        const handleRecv = sig.boundarySelf === true;
        if (dst !== undefined && dst.wasm !== "none") {
          this.emit({
            k: "call",
            dst: dst.index,
            func: sig.name,
            args,
            ...(handleRecv ? { borrowRecv: true as const } : {}),
            ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
            span: expr.span,
          });
        } else {
          this.emit({
            k: "call",
            func: sig.name,
            args,
            ...(handleRecv ? { borrowRecv: true as const } : {}),
            ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
            span: expr.span,
          });
        }
        return;
      }
    }

    // Trait-object method call: receiver.method(args...) on a `dyn Trait`.
    // The receiver is the box; the call loads the vtable base from box+12,
    // adds the method's declaration index, and dispatches through call_indirect.
    // A mut requirement's borrowed dispatch passes the box as a READ
    // (`borrowRecv`): the box keeps its value and its binding, and the
    // vtable thunk hands the impl method a borrowed view of the payload —
    // the mutation lands in the shared object, visible through the box
    // afterwards. The plain requirement keeps the consumed-box law: the box
    // itself is the (consumed) first argument and the thunk forwards the
    // payload's ownership out of it.
    const dynCall = this.check.dynMethodCalls.get(expr);
    if (dynCall !== undefined && expr.callee.kind === "FieldExpr") {
      const object = (expr.callee as FieldExpr).object;
      let recvTemp: IrLocal | undefined;
      let borrowed = false;
      let ownedRecvDrop: number | undefined;
      if (dynCall.mutDispatch === true) {
        // The same window law the mut-call receiver keeps: arguments and
        // chain index steps may run code that releases the box's owner, so
        // those shapes dispatch over an owned read of the box (the dup the
        // window cannot release), dropped right after the dispatch.
        const hazard = this.placeWindowMayFree(object, expr.args);
        const borrowedIdx = hazard ? undefined : this.evalBorrowedReceiver(object);
        if (borrowedIdx !== undefined) {
          recvTemp = this.locals[borrowedIdx]!;
          borrowed = true;
        } else {
          // The owned fallback: the refused-walk shape (the frame-end
          // release, the standing law) or the window-hazard shape (the dup
          // fill, dropped HERE — a loop's every iteration must release its
          // own dup).
          if (hazard) {
            recvTemp = this.fillOwnedPlace(object, this.typeOf(object), "dynRecv");
          } else {
            recvTemp = this.newTemp(this.typeOf(object), "dynRecv");
            this.evalExpr(object, recvTemp);
          }
          if (dynCall.mutDispatch === true) {
            borrowed = true;
            if (hazard && recvTemp !== undefined) ownedRecvDrop = recvTemp.index;
          }
        }
      }
      if (recvTemp === undefined) {
        recvTemp = this.newTemp(this.typeOf(object), "dynRecv");
        this.evalExpr(object, recvTemp);
        // A mut dispatch is ALWAYS the borrowed shape, even when the receiver
        // is not a borrowable place (a closure-env capture read, a field hop
        // the borrowed walk refuses): the mut thunk's `$box` is built
        // borrowedRecv — it never releases the box — so a consumed dispatch
        // here would hand the thunk a reference nobody drops, and the box
        // (with its payload chain) would outlive every owner. The temp this
        // fallback materialized is the caller's own reference (the dup/drop
        // pair evalBorrowedReceiver's doc promises): the call reads it, and
        // the frame-end drop releases it after the thunk has finished.
        if (dynCall.mutDispatch === true) {
          borrowed = true;
        }
      }
      const args: number[] = [];
      const count = Math.min(expr.args.length, dynCall.paramTypes.length);
      for (let i = 0; i < count; i++) {
        const argTemp = this.newTemp(dynCall.paramTypes[i]!, `arg${i}`);
        this.evalExpr(expr.args[i]!, argTemp);
        args.push(argTemp.index);
      }
      for (let i = count; i < expr.args.length; i++) {
        this.evalExpr(expr.args[i]!, undefined);
      }
      this.emitCallIndirect(recvTemp, args, dynCall.paramTypes, dynCall.returnType, dst, dynCall.methodIndex, expr.span, borrowed);
      if (ownedRecvDrop !== undefined) this.emit({ k: "drop", local: ownedRecvDrop });
      return;
    }

    // Enum constructor call: Some(x) / Option.Some(x) / E.Two(a, b)
    const ctor = this.check.enumCtors.get(expr);
    if (ctor !== undefined) {
      const payloads = ctor.def.variants[ctor.variantIndex]!.payloads;
      if (payloads.length === 0) {
        for (const arg of expr.args) this.evalExpr(arg, undefined);
        if (dst !== undefined) this.emitAllocEnum(ctor, dst, [], expr.span.start);
        return;
      }
      const temps: (IrLocal | undefined)[] = [];
      for (let i = 0; i < payloads.length; i++) {
        const arg = expr.args[i];
        const payloadType = payloads[i]!;
        if (arg === undefined || wasmOf(payloadType) === "none") {
          if (arg !== undefined) this.evalExpr(arg, undefined);
          temps.push(undefined);
          continue;
        }
        temps.push(this.evalToTemp(arg, `payload${i}`));
      }
      for (let i = payloads.length; i < expr.args.length; i++) {
        this.evalExpr(expr.args[i]!, undefined);
      }
      if (dst !== undefined) this.emitAllocEnum(ctor, dst, temps, expr.span.start);
      return;
    }

    // Monomorphized generic function call: the checker resolved the call site
    // to the mangled instance name (for example `id__i32`).
    const genericTarget = this.check.genericCalls.get(expr);
    if (genericTarget !== undefined) {
      const sig = this.check.functions.get(genericTarget);
      if (sig !== undefined) {
        const args: number[] = [];
        // Trailing defaults lower like a plain call's (see the regular-call
        // path below): the checker's clones evaluate at the call site, right
        // after the written arguments.
        const fills = this.check.defaultArgs.get(expr) ?? [];
        const argCount = expr.args.length + fills.length;
        const count = Math.min(argCount, sig.params.length);
        for (let i = 0; i < count; i++) {
          const paramType = sig.params[i]!.type;
          const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
          const argTemp = this.newTemp(paramType, `arg${i}`);
          this.evalExpr(arg, argTemp);
          args.push(argTemp.index);
        }
        for (let i = count; i < argCount; i++) {
          const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
          this.evalExpr(arg, undefined);
        }
        const borrowedArgs = this.sliceReturnBorrowedArgs(sig, false);
        // The site's span rides the call like a plain call's: the debug
        // build's shadow-stack entry reads it (`pushTraceEntry(instr.span?.
        // start ?? 0)`), and without it every generic call site's trace
        // frame was locationless (offset 0, line 1) — found by the audit's
        // instrumented-build row over a const-generic call.
        if (dst !== undefined && dst.wasm !== "none") {
          this.emit({
            k: "call",
            dst: dst.index,
            func: sig.name,
            args,
            span: expr.span,
            ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
          });
        } else {
          this.emit({
            k: "call",
            func: sig.name,
            args,
            span: expr.span,
            ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
          });
        }
        return;
      }
    }

    // Call through a function-typed value: dispatch via the env object's
    // table slot (call_indirect) under the BORROWED-ENV convention — the
    // callee object is passed as a read (`borrowRecv`), so the site performs
    // zero RC operations: no dup of the callee, no release of `$env` in the
    // hoisted body. The object's lifetime is the fn value's own references'.
    const fnCall = this.check.fnCalls.get(expr);
    if (fnCall !== undefined) {
      // The callee window law: the env reference is taken before the
      // arguments evaluate, and code they run may reassign the callee
      // binding (through its cell) and free the closure object under the
      // borrowed read. Those shapes read the callee OWNED (one dup),
      // dispatch over a borrowed view of the temp, and drop the temp after
      // the call. Devirtualization skips: its fast path reads the frame
      // local directly — the same borrowed shape the window forbids.
      const calleeHazard = this.placeWindowMayFree(expr.callee, expr.args);
      // Devirtualization fast path: when the callee value is provably a
      // closure object allocated in this frame whose funcref slot never
      // changes (see devirtFacts), call the hoisted body directly with the
      // env object as first argument — skipping the env+12 slot load and the
      // signature-checked call_indirect. Arguments are evaluated after the
      // env reference is taken, matching the indirect path's order:
      // argument evaluation may move or kill the callee variable, but the
      // call already holds its own borrowed read.
      const direct = !calleeHazard && expr.callee.kind === "IdentExpr" ? this.devirtTarget(expr.callee.name) : undefined;
      if (direct !== undefined) {
        const envArg = this.borrowedRead(direct.local, "fnenv");
        if (envArg !== undefined) {
          const args: number[] = [envArg.index];
          const count = Math.min(expr.args.length, fnCall.paramTypes.length);
          for (let i = 0; i < count; i++) {
            const paramType = fnCall.paramTypes[i]!;
            const argTemp = this.newTemp(paramType, `farg${i}`);
            this.evalExpr(expr.args[i]!, argTemp);
            if (wasmOf(paramType) !== "none") args.push(argTemp.index);
          }
          for (let i = count; i < expr.args.length; i++) {
            this.evalExpr(expr.args[i]!, undefined);
          }
          if (dst !== undefined && dst.wasm !== "none") {
            this.emit({ k: "call", dst: dst.index, func: direct.hoisted, args, borrowRecv: true });
          } else {
            this.emit({ k: "call", func: direct.hoisted, args, borrowRecv: true });
          }
          return;
        }
      }
      let envArg: IrLocal | undefined;
      let ownedCalleeDrop: number | undefined;
      if (calleeHazard) {
        const owned = this.fillOwnedPlace(expr.callee, this.typeOf(expr.callee), "fncalleeOwn");
        if (owned !== undefined) {
          envArg = this.borrowedRead(owned, "fncalleeOwn");
          if (envArg !== undefined) ownedCalleeDrop = owned.index;
        }
      } else {
        envArg = this.evalBorrowedFnCallee(expr.callee);
      }
      if (envArg !== undefined) {
        const args: number[] = [];
        const count = Math.min(expr.args.length, fnCall.paramTypes.length);
        for (let i = 0; i < count; i++) {
          const paramType = fnCall.paramTypes[i]!;
          const argTemp = this.newTemp(paramType, `farg${i}`);
          this.evalExpr(expr.args[i]!, argTemp);
          if (wasmOf(paramType) !== "none") args.push(argTemp.index);
        }
        for (let i = count; i < expr.args.length; i++) {
          this.evalExpr(expr.args[i]!, undefined);
        }
        this.emitCallIndirect(envArg, args, fnCall.paramTypes, fnCall.retType, dst, 0, expr.span, true);
        if (ownedCalleeDrop !== undefined) this.emit({ k: "drop", local: ownedCalleeDrop });
        return;
      }
      // Ill-typed callee (compile already failed): evaluate for completeness.
      for (const arg of expr.args) this.evalExpr(arg, undefined);
      return;
    }

    // Regular function call
    if (expr.callee.kind !== "IdentExpr") {
      for (const arg of expr.args) this.evalExpr(arg, undefined);
      return;
    }
    // An overload-set call resolves to one member: the checker recorded the
    // winner's mangled name. Without it, the callee's plain name would name
    // the set's first member for every call.
    const resolvedOverload = this.check.overloadCalls.get(expr);
    const sig = this.check.functions.get(
      resolvedOverload ?? (expr.callee as IdentExpr).name,
    );
    if (sig === undefined) {
      for (const arg of expr.args) this.evalExpr(arg, undefined);
      return;
    }
    // A trap entry's call (the std trap entry's law): the checker recorded
    // the site after the ordinary call law ran, and the lowering here is the
    // record fill itself — the kind word, the three operand words, the call
    // site in the record's site word, no message. The call never emits: the
    // entry function's body exists for the checking alone.
    if (this.check.trapRaises.has(expr)) {
      this.lowerTrapEntryRaise(expr, dst);
      return;
    }
    // The async extern's call shape (the explicit completion) has its own
    // lowering — the ticket claim over the completion closure and the
    // import's trailing parameter — and it must run BEFORE the shared
    // argument walk, whose arity law reads only the declared parameters.
    if (sig.extern?.async === true) {
      this.lowerCallMaybeAsync(expr, dst);
      return;
    }

    const args: number[] = [];
    // Trailing defaults: the checker recorded this call's omitted slots (see
    // `defaultArgs`) as fresh clones of the declaration's default
    // expressions. They lower right after the written arguments, in
    // parameter order — the default evaluates AT the call site with the same
    // copy/move law a written argument carries (a defaulted string literal
    // allocates a fresh object per omitting call, exactly like the written
    // literal it stands for), so the RC discipline sees nothing new.
    const fills = this.check.defaultArgs.get(expr) ?? [];
    const argCount = expr.args.length + fills.length;
    const count = Math.min(argCount, sig.params.length);
    for (let i = 0; i < count; i++) {
      const paramType = sig.params[i]!.type;
      const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
      const argTemp = this.newTemp(paramType, `arg${i}`);
      this.evalExpr(arg, argTemp);
      args.push(argTemp.index);
    }
    for (let i = count; i < argCount; i++) {
      const arg = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
      this.evalExpr(arg, undefined);
    }

    // An extern call only READS its heap arguments: the host borrows the
    // objects for the duration of the call, and the module's own reference
    // counting releases them afterwards — so the RC pass must keep the
    // argument slots' ownership exactly as it found it (`borrowArgs`, the
    // same law the borrowed string/bytes runtime twins carry). The call
    // site's span rides along for the cold path where a rich result came
    // back 0: the trap record names this offset (see wasm/emit.ts) — and,
    // in a debug build, every user call's shadow entry names this offset (a
    // release build's emitter never reads it). A rich result in a discarded
    // position still gets a throwaway temp — the host-allocated object needs
    // an owner so the RC pass releases it, and the call site's zero-check
    // needs a slot to test (the closure path does the same for the same
    // reason).
    const isExtern = sig.extern !== undefined;
    // The closures-out crossing: an fn-typed parameter of
    // an extern crosses as TWO i32 words — the boundary thunk's table slot
    // (a constant for the signature) and the closure object pointer. The
    // keep-alive runs first: one strong reference into the module-side
    // registration table per crossing, so the host may hold the callable
    // past the call; the caller's own reference dies by its ordinary law.
    let fnSlots: (number | undefined)[] | undefined;
    if (isExtern) {
      for (let i = 0; i < args.length; i++) {
        const paramType = sig.params[i]!.type;
        if (paramType.kind !== "fn") continue;
        this.emit({ k: "closureKeepAlive", src: args[i]! });
        (fnSlots ??= new Array(args.length))[i] = this.boundaryThunkSlot(paramType).slot;
      }
    }
    // A slice return's owner arguments carry the borrow marks (an extern can
    // never return a slice — the boundary refuses — so the two flags below
    // never combine).
    const borrowedArgs = this.sliceReturnBorrowedArgs(sig, false);
    // The crossing's OUT conversion: an extern's parameters cross in the
    // shapes the ABI rows spell — the host's walk reads every unboxed-array
    // edge as the boxed word-slot twin — while the module's own values ride
    // the s-family storage. Each argument whose shape reaches such an edge
    // converts into the boxed form (the mirror of an export's answer
    // conversion; see `liftBoundaryAnswerLocal` in lower/returns.ts); the
    // twin rides the call as the borrowed object it is (the host reads it
    // for the call's duration, the frame releases it afterwards) and the
    // module's own value stays put.
    if (isExtern) {
      for (let i = 0; i < args.length; i++) {
        const paramType = sig.params[i]!.type;
        if (!boundaryReachesUnboxedArray(paramType)) continue;
        const argLocal = this.locals[args[i]!];
        if (argLocal === undefined) continue;
        const twin = this.liftBoundaryAnswerLocal(argLocal, paramType, `externArg${i}`);
        args[i] = twin.index;
      }
    }
    const target =
      isExtern && dst === undefined && richExternResult(sig.returnType)
        ? this.newTemp(sig.returnType, "externDiscard")
        : dst;
    if (target !== undefined && target.wasm !== "none") {
      this.emit({
        k: "call",
        dst: target.index,
        func: sig.name,
        args,
        ...(isExtern ? { borrowArgs: true } : {}),
        ...(fnSlots !== undefined ? { fnSlots } : {}),
        ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
        span: expr.span,
      });
    } else {
      this.emit({
        k: "call",
        func: sig.name,
        args,
        ...(isExtern ? { borrowArgs: true } : {}),
        ...(fnSlots !== undefined ? { fnSlots } : {}),
        ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
        span: expr.span,
      });
    }
    // The crossing's IN conversion: the extern's result arrived host-built —
    // the word-slot twins the rows spell — and the body reads the module's
    // own s-family storage, so a shape that reaches an unboxed-array edge
    // unboxes into it (the mirror of an export's parameter conversion). The
    // host-built source releases explicitly; the twin lands in the call's
    // own destination.
    if (isExtern && target !== undefined && boundaryReachesUnboxedArray(sig.returnType)) {
      const twin = this.unboxBoundaryParamLocal(target, sig.returnType, "externRes");
      const into = dst ?? target;
      if (into.index !== twin.index) {
        this.emit({ k: "storeLocal", dst: into.index, src: twin.index, wasm: "i32" });
      }
    }
  }

  /**
   * The packed-struct view creation (`Vertex.view(bytes, off)`): the words
   * are the borrowed region's data pointer (the bytes object's +20 word,
   * loaded plain — a raw pointer, no RC traffic) and the view's byte
   * offset. The bounds check runs HERE, at creation, per the item's law:
   * `off` must name a full `sizeOf(S)` window inside the region — the
   * unsigned pair of compares stays exact at every boundary (`len < size`
   * traps always; otherwise `off >u len - size` traps). The failure stages
   * the index-ob trap record (the offset as the index, the region's length
   * as the length, the site's span), the same record an element access
   * stages. The answer is the two-word View group in `dst`'s own members.
   */
  lowerPackedViewCreation(expr: CallExpr, viewType: RhoType, dst: IrLocal | undefined): void {
    const elem = viewType.kind === "struct" && viewType.def.view !== undefined ? viewType.def.view.elem : undefined;
    if (elem === undefined || elem.kind !== "struct") {
      // Checker refused; evaluate for effect.
      this.evalExpr(expr.args[0]!, undefined);
      this.evalExpr(expr.args[1]!, undefined);
      return;
    }
    const size = sizeOfType(elem);
    const src = expr.args[0]!;
    const bytesPtr = this.newTemp(I32_TYPE, "viewBytesPtr");
    const len = this.newTemp(I32_TYPE, "viewLen");
    if (src.kind === "IdentExpr") {
      const srcLocal = this.lookupLocal(src.name);
      if (srcLocal === undefined) {
        this.evalExpr(src, undefined);
        this.evalExpr(expr.args[1]!, undefined);
        return;
      }
      // The object word: the binding's reference borrowed (no dup — the
      // view rides the binding's own ownership to its scope end; the
      // checker's move keeps the name silent while the view lives). The
      // object gives both words the creation needs: the length at +12 for
      // the bounds check, the data pointer at +20 for the view.
      const objT = this.newTemp(I32_TYPE, "viewBytesObj");
      this.emit({ k: "loadLocal", dst: objT.index, src: srcLocal.index, wasm: "i32", borrow: true });
      this.emit({ k: "loadField", dst: len.index, local: objT.index, offset: 12, wasm: "i32", heap: false });
      this.emit({ k: "loadField", dst: bytesPtr.index, local: objT.index, offset: 20, wasm: "i32", heap: false });
    } else {
      // Unreachable (the checker refuses every non-binding source);
      // evaluate for effect and stop.
      this.evalExpr(src, undefined);
      this.evalExpr(expr.args[1]!, undefined);
      return;
    }
    const off = this.evalToTemp(expr.args[1]!, "viewOff");
    if (off === undefined) return;
    // The window bounds: `len < size` (no full window fits) OR
    // `off >u len - size` (the window's tail would run past the end) —
    // the same unsigned pair the SIMD window checks spell.
    const tooShort = this.newTemp(I32_TYPE, "viewShort");
    this.emit({ k: "binop", dst: tooShort.index, op: "lt", wasm: "i32", lhs: len.index, rhs: this.emitConstI32(size, "viewSize").index });
    const room = this.newTemp(I32_TYPE, "viewRoom");
    this.emit({ k: "binop", dst: room.index, op: "sub", wasm: "i32", lhs: len.index, rhs: this.emitConstI32(size, "viewSize2").index });
    // `off >u room` — the unsigned compare the window law speaks
    // (a negative off wraps huge and traps here too, so the signed
    // shortness leg only guards the no-window case).
    const over = this.newTemp(I32_TYPE, "viewOver");
    this.emit({ k: "binop", dst: over.index, op: "lt_u", wasm: "i32", lhs: room.index, rhs: off.index });
    const failed = this.newTemp(I32_TYPE, "viewFail");
    this.emit({ k: "binop", dst: failed.index, op: "or", wasm: "i32", lhs: tooShort.index, rhs: over.index });
    const thenList: IrInstr[] = [];
    this.intoList(thenList, () => {
      const kind = this.emitConstI32(TRAP_KIND_INDEX_OOB, "viewTrapKind");
      const spanOff = this.emitConstI32(expr.span.start, "viewTrapSpan");
      const zero = this.emitConstI32(0, "viewTrapZero");
      this.emit({
        k: "call",
        func: "__rho_trap",
        args: [kind.index, off.index, len.index, spanOff.index, zero.index, zero.index],
      });
    });
    this.emit({ k: "if", cond: failed.index, then: thenList, else: [] });
    if (dst === undefined || dst.wasm === "none") return;
    // The answer: data pointer in member 0, offset in member 1.
    this.emit({ k: "groupSet", dst: dst.index, member: 0, src: bytesPtr.index, wasm: "i32" });
    this.emit({ k: "groupSet", dst: dst.index, member: 1, src: off.index, wasm: "i32" });
  }

  /**
   * One extern class member call: a method's receiver evaluates
   * as a BORROWED place (the host reads the handle for the call; the
   * caller's binding stays owned and usable), every argument borrows
   * exactly like a free extern call's (`borrowArgs` — the RC pass keeps
   * the slots' ownership as it found it), and an fn-typed parameter keeps
   * its two-word crossing with the keep-alive first. A constructor or
   * static carries no receiver. The checker resolved the member; the
   * synthesized import's name is the call's target.
   */
  /**
   * The unboxed-struct element mut receiver (`items[0].mut()`'s receiver):
   * the chain's TERMINAL step is an index step over an unboxed-element array
   * — spelled as `items[0]` or as the array's own `items.get(0)` — rooted at
   * a borrowed place, with any number of steps above it (field hops over the
   * intermediate twins' shared words, and index steps over arrays whose own
   * elements also unbox: each of those boxes an OWNED snapshot twin whose
   * array-field words still name the shared arrays, so the terminal
   * round-trip lands in the one true element). Answers the terminal
   * receiver, its evaluated index temp and the element type — the facts the
   * get/set round-trip spells. Undefined for every other shape (the caller
   * keeps its own receiver laws).
   *
   * `wantOwned` is the window cure's shape: the chain's whole prefix
   * (`terminalArray`) evaluates ONCE through the ordinary expression walk —
   * a strong reference the argument window cannot release — the upper steps
   * ride inside that walk, and the caller drops the temp after the set (the
   * `owned` field). The evaluation order is the borrowed walk's own; only
   * the RC story differs.
   */
  resolveUnboxedElemMutReceiver(expr: Expr, wantOwned = false): { recv: number; idx: IrLocal; elem: RhoType; owned?: IrLocal } | undefined {
    // Collect the chain steps down to the root, the borrowed walk's order.
    const steps: Expr[] = [];
    let object: Expr = expr;
    let depth = 0;
    while (depth++ < 64) {
      if (object.kind === "FieldExpr") {
        steps.unshift(object);
        object = (object as FieldExpr).object;
        continue;
      }
      if (object.kind === "IndexExpr") {
        steps.unshift(object);
        object = (object as IndexExpr).object;
        continue;
      }
      if (object.kind === "CallExpr" && this.getStepIndexOf(object as CallExpr) !== undefined) {
        steps.unshift(object);
        object = ((object as CallExpr).callee as FieldExpr).object;
        continue;
      }
      break;
    }
    if (steps.length === 0) return undefined;
    // The terminal step: an index step whose element type unboxes.
    const terminal = steps[steps.length - 1]!;
    if (terminal.kind === "FieldExpr") return undefined;
    let terminalArray: Expr;
    let terminalIndex: Expr;
    if (terminal.kind === "IndexExpr") {
      terminalArray = (terminal as IndexExpr).object;
      terminalIndex = (terminal as IndexExpr).indices[0]!;
    } else {
      terminalArray = ((terminal as CallExpr).callee as FieldExpr).object;
      terminalIndex = (terminal as CallExpr).args[0]!;
    }
    const objType = this.typeOf(terminalArray);
    if (objType.kind !== "array") return undefined;
    if (unboxedArrayElem(objType.elem) === undefined) return undefined;
    // The window cure: the prefix evaluates owned, the terminal index
    // follows it (the same user-code order the borrowed walk keeps — the
    // index runs after the chain's hops), and the round-trip's get/set
    // borrow the temp.
    if (wantOwned) {
      const ownedArr = this.fillOwnedPlace(terminalArray, objType, "mutRecvOwned");
      if (ownedArr === undefined) return undefined;
      const idx = this.evalToTemp(terminalIndex, "mutRecvIdx");
      if (idx === undefined) return undefined;
      return { recv: ownedArr.index, idx, elem: objType.elem, owned: ownedArr };
    }
    // The root: a borrowed place with no index step of its own.
    const root = this.evalBorrowedReceiver(object);
    if (root === undefined) return undefined;
    // Walk the steps above the terminal. A heap-field hop reads the shared
    // word borrowed; an intermediate unboxed index step boxes an owned
    // snapshot twin (the s get borrows its receiver); an intermediate
    // pointer-array step keeps the borrowed read.
    let current = root;
    for (let si = 0; si < steps.length - 1; si++) {
      const step = steps[si]!;
      if (step.kind === "FieldExpr") {
        const objType2 = this.typeOf((step as FieldExpr).object);
        if (objType2.kind !== "struct" || objType2.def.value === true) return undefined;
        const field = fieldAt(objType2.def, (step as FieldExpr).field);
        if (field === undefined || field.size === 0 || !field.heap) return undefined;
        const temp = this.newTemp(field.type, "mutRecvStep");
        this.emit({
          k: "loadField",
          dst: temp.index,
          local: current,
          offset: field.offset,
          wasm: wasmOf(field.type) as WasmVal,
          heap: field.heap,
          borrowed: true,
        });
        current = temp.index;
        continue;
      }
      const stepIsGet = step.kind === "CallExpr";
      const stepArray = stepIsGet
        ? ((step as CallExpr).callee as FieldExpr).object
        : (step as IndexExpr).object;
      const stepIndex = stepIsGet ? (step as CallExpr).args[0]! : (step as IndexExpr).indices[0]!;
      const elemType = this.typeOf(stepArray).kind === "array" ? (this.typeOf(stepArray) as { elem: RhoType }).elem : undefined;
      if (elemType === undefined || !isHeap(elemType)) return undefined;
      const ubStep = unboxedArrayElem(elemType);
      const stepIdx = this.evalToTemp(stepIndex, "mutRecvStepIdx");
      if (stepIdx === undefined) return undefined;
      if (ubStep !== undefined) {
        const twin = this.newTemp(elemType, "mutRecvTwin");
        const tag = this.emitConstI32(ubStep.structTypeId, "mutRecvStepTag");
        this.emit({
          k: "call",
          dst: twin.index,
          func: unboxedHelperName("get", ubStep.layout, false),
          args: [current, stepIdx.index, tag.index],
          borrowRecv: true,
          span: step.span,
        });
        current = twin.index;
      } else {
        const next = this.emitBorrowedElementRead(current, stepIndex, elemType, step.span);
        if (next === undefined) return undefined;
        current = next.index;
      }
    }
    const idx = this.evalToTemp(terminalIndex, "mutRecvIdx");
    if (idx === undefined) return undefined;
    return { recv: current, idx, elem: objType.elem };
  }

  /**
   * The trap entry's record fill (the std trap entry's law):
   * `__rho_trap(kind, index, length, offset, msgPtr, msgLen)` with the kind
   * word = the TrapKind tag plus the ABI's library base (14, ir.ts's
   * TRAP_KIND_INVARIANT), the three operand words the caller wrote, the
   * call's own span start in the record's site word, and a zero message
   * length — a message is not part of the record; the trap hook and the
   * rendered operands speak. The lowering never calls the entry function:
   * its body exists for the type checking alone, and the reach walk drops
   * it whole. The library kinds spend all three operand words, so the site
   * moves to the message-pointer word (the record's own law — the host
   * resolves it the way every other kind's offset resolves).
   */
  lowerTrapEntryRaise(expr: CallExpr, dst: IrLocal | undefined): void {
    // The entry answers unit — a discarded position has nothing to lower
    // past the trap itself (the checker refuses any other answer shape).
    void dst;
    const args: number[] = [];
    for (let i = 0; i < 4; i++) {
      const arg = expr.args[i]!;
      const argTemp = this.newTemp(I32_TYPE, i === 0 ? "trapKind" : `trapArg${i}`);
      this.evalExpr(arg, argTemp);
      args.push(argTemp.index);
    }
    // The kind word: the closed set's tag (0-3) plus the ABI's library
    // base — one add, the whole conversion the tag needs.
    const base = this.emitConstI32(TRAP_KIND_INVARIANT, "trap.kindBase");
    const kind = this.newTemp(I32_TYPE, "trapKindWord");
    this.emit({ k: "binop", dst: kind.index, op: "add", wasm: "i32", lhs: args[0]!, rhs: base.index });
    const site = this.emitConstI32(expr.span?.start ?? 0, "trap.site");
    const noMsgLen = this.emitConstI32(0, "trap.noMsgLen");
    this.emit({
      k: "call",
      func: "__rho_trap",
      args: [kind.index, args[1]!, args[2]!, args[3]!, site.index, noMsgLen.index],
      span: expr.span,
    });
  }

  lowerHandleMemberCall(expr: CallExpr, sig: FnSignature, dst: IrLocal | undefined): void {
    const isMethod = sig.params[0]?.name === "self";
    const argOffset = isMethod ? 1 : 0;
    // The arguments evaluate first (each into its parameter-typed temp) —
    // the keep-alive then reads the ALREADY-evaluated temps, the same
    // order the free extern path keeps: one strong reference into the
    // registration table per fn crossing, before any frame law can drop
    // the value.
    const argTemps: number[] = [];
    for (let i = 0; i < expr.args.length; i++) {
      const paramType = sig.params[i + argOffset]!.type;
      const argTemp = this.newTemp(paramType, `arg${i}`);
      this.evalExpr(expr.args[i]!, argTemp);
      argTemps.push(argTemp.index);
    }
    let fnSlots: (number | undefined)[] | undefined;
    if (sig.extern !== undefined) {
      // The slots align with instr.args — the FULL argument list, the
      // receiver first — the same index space the emitter's argument walk
      // reads (an explicit-arg index would hang the fn pair on the
      // receiver's position: the door read the slot word as the object and
      // the object as the slot, and the host table answered the mismatch).
      for (let i = 0; i < expr.args.length; i++) {
        const paramType = sig.params[i + argOffset]!.type;
        if (paramType.kind !== "fn") continue;
        this.emit({ k: "closureKeepAlive", src: argTemps[i]! });
        (fnSlots ??= new Array(expr.args.length + argOffset))[i + argOffset] = this.boundaryThunkSlot(paramType).slot;
      }
    }
    const args: number[] = [];
    if (isMethod) {
      const recvExpr = (expr.callee as FieldExpr).object;
      const recvArg = this.evalBorrowedReceiver(recvExpr);
      if (recvArg !== undefined) {
        args.push(recvArg);
      } else {
        // Unreachable for every place the checker admits (a handle
        // receiver is always a borrowable place); the owned read keeps the
        // module valid should recovery ever land here.
        const recvTemp = this.newTemp(sig.params[0]!.type, "selfArg");
        this.evalExpr(recvExpr, recvTemp);
        args.push(recvTemp.index);
      }
    }
    args.push(...argTemps);
    // The crossing's OUT conversion — the same law the free extern path
    // keeps: a parameter whose shape reaches an unboxed-array edge crosses
    // as the boxed form the rows spell, the twin riding the call borrowed.
    if (sig.extern !== undefined) {
      for (let i = argOffset; i < args.length; i++) {
        const paramType = sig.params[i]!.type;
        if (!boundaryReachesUnboxedArray(paramType)) continue;
        const argLocal = this.locals[args[i]!];
        if (argLocal === undefined) continue;
        const twin = this.liftBoundaryAnswerLocal(argLocal, paramType, `externArg${i}`);
        args[i] = twin.index;
      }
    }
    if (dst !== undefined && dst.wasm !== "none") {
      this.emit({
        k: "call",
        dst: dst.index,
        func: sig.name,
        args,
        ...(sig.extern !== undefined ? { borrowArgs: true } : {}),
        ...(fnSlots !== undefined ? { fnSlots } : {}),
        span: expr.span,
      });
    } else {
      this.emit({
        k: "call",
        func: sig.name,
        args,
        ...(sig.extern !== undefined ? { borrowArgs: true } : {}),
        ...(fnSlots !== undefined ? { fnSlots } : {}),
        span: expr.span,
      });
    }
    // The crossing's IN conversion on the answer — the same law the free
    // extern path keeps: a result whose shape reaches an unboxed-array edge
    // unboxes into the module's own storage, the host-built source
    // releasing explicitly.
    if (sig.extern !== undefined && dst !== undefined && dst.wasm !== "none" && boundaryReachesUnboxedArray(sig.returnType)) {
      const twin = this.unboxBoundaryParamLocal(dst, sig.returnType, "externRes");
      if (twin.index !== dst.index) {
        this.emit({ k: "storeLocal", dst: dst.index, src: twin.index, wasm: "i32" });
      }
    }
  }

  /**
   * A mut call on a VALUE-STRUCT receiver (`v.bump()` over `value struct V`):
   * the receiver rides the group ABI field-wise, with no pointer anywhere —
   *
   * 1. the place's CURRENT members copy into the first argument (the whole
   *    binding itself when the place is the binding, a member-span temp
   *    when the place is a field/index step of one, a member-assembled temp
   *    when the place sits in a heap object's inline words);
   * 2. the call's extra results (`dst2`) collect the method's FINAL self
   *    members (IrFunc.extraResult pushes them after the declared result on
   *    every return path);
   * 3. the write lands member-wise back through the place (a whole-binding
   *    storeLocal's group copy, member groupSets at the accumulated member
   *    start, or one storeField's member-wise expansion at the heap base).
   *
   * Group members are untracked scalars, so the site performs zero RC
   * operations and the balance verifier sees an ordinary call.
   */
  lowerValueStructMutCall(expr: CallExpr, sig: FnSignature, recvExpr: Expr, dst: IrLocal | undefined): void {
    const selfType = this.typeOf(recvExpr);
    const members = groupTypeMembers(selfType);
    const arg = this.newTemp(selfType, "vsRecv");
    let argLocal = arg;
    let argReady = false;
    // A defer action's replay: the captured receiver IS the place — the copy
    // the `defer` took reads its argument, and the writeback lands in the
    // copy (a value struct's captured state is the defer-time scalars, so a
    // mutation the exits replay writes the captured group, never the
    // original binding).
    const capRecv = this.deferReplay?.get(recvExpr);
    const binding =
      capRecv !== undefined
        ? { local: capRecv, start: 0 }
        : this.resolveGroupBindingPlace(recvExpr);
    const memory = binding === undefined ? this.resolveGroupMemoryPlace(recvExpr) : undefined;
    const isPlaceRoot = capRecv !== undefined || recvExpr.kind === "IdentExpr";
    if (binding !== undefined && binding.start === 0 && isPlaceRoot) {
      // The place IS the binding (its own type is the receiver's): its own
      // locals are the argument — no read, and the writeback is one
      // whole-group storeLocal.
      argLocal = binding.local;
      argReady = true;
    } else if (binding !== undefined) {
      // A member span of the binding: copy the span into the argument temp.
      for (let k = 0; k < (members?.length ?? 0); k++) {
        const member = members![k]!;
        this.emit({
          k: "groupGet",
          dst: arg.index,
          dstMember: k,
          src: binding.local.index,
          member: binding.start + k,
          wasm: member.wasm as WasmVal,
        });
      }
      argReady = true;
    } else if (memory !== undefined) {
      // A heap object's inline words: read each member at its absolute
      // offset, then assemble the argument group.
      const temps: number[] = [];
      for (let k = 0; k < (members?.length ?? 0); k++) {
        const member = members![k]!;
        const temp = this.newTemp(member.type, "vsRecvMember");
        this.emit({
          k: "loadField",
          dst: temp.index,
          local: memory.base.index,
          offset: memory.byteOffset + (members?.[k]?.offset ?? 0),
          wasm: wasmOf(member.type) as WasmVal,
          heap: false,
        });
        temps.push(temp.index);
      }
      this.emit({
        k: "groupInit",
        dst: arg.index,
        fields: temps.map((src, k) => ({ src, wasm: members![k]!.wasm as WasmVal })),
      });
      argReady = true;
    }
    if (!argReady) {
      // A shape the resolvers cannot name (compile already failed): evaluate
      // for completeness, no writeback anywhere.
      this.evalExpr(recvExpr, arg);
      for (const a of expr.args) this.evalExpr(a, undefined);
      return;
    }

    // The range walk's direct pull (`r.next()`, the record's iterator shape
    // over the compiler-provided `Range`): the walk-entry invariants check
    // at the call's own spelling before the walk advances — each call
    // checks, so a step the caller wrote between pulls is caught at the
    // next pull (the trap rows the loop site shares).
    if (this.check.rangeWalkFns.has(sig.name)) {
      this.emitRangeWalkInvariantCheck(argLocal, expr.span);
    }

    const args: number[] = [argLocal.index];
    // Trailing defaults lower like every other call path's: the checker's
    // clones evaluate at the call site, after the written arguments.
    const fills = this.check.defaultArgs.get(expr) ?? [];
    const argCount = expr.args.length + fills.length;
    const count = Math.min(argCount, sig.params.length - 1);
    for (let i = 0; i < count; i++) {
      const paramType = sig.params[i + 1]!.type;
      const argI = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
      const argTemp = this.newTemp(paramType, `arg${i}`);
      this.evalExpr(argI, argTemp);
      args.push(argTemp.index);
    }
    for (let i = count; i < argCount; i++) {
      const argI = i < expr.args.length ? expr.args[i]! : fills[i - expr.args.length]!;
      this.evalExpr(argI, undefined);
    }

    // The writeback channel: a group temp of the receiver's own type
    // collecting the extra results. The declared result rides `dst` first
    // (the emitter collects the extras off the TOP of the operand stack,
    // then the declared result underneath).
    const writeback = this.newTemp(selfType, "vsWriteback");
    if (dst !== undefined && dst.wasm !== "none") {
      this.emit({ k: "call", dst: dst.index, dst2: writeback.index, func: sig.name, args, span: expr.span });
    } else {
      this.emit({ k: "call", dst2: writeback.index, func: sig.name, args, span: expr.span });
    }

    // The write lands member-wise through the place — the mirror of the read.
    if (binding !== undefined && binding.start === 0 && isPlaceRoot) {
      this.emit({ k: "storeLocal", dst: binding.local.index, src: writeback.index, wasm: "i32" });
      return;
    }
    if (binding !== undefined) {
      for (let k = 0; k < (members?.length ?? 0); k++) {
        const member = members![k]!;
        const temp = this.newTemp(member.type, "vsWriteMember");
        this.emit({ k: "groupGet", dst: temp.index, src: writeback.index, member: k, wasm: member.wasm as WasmVal });
        this.emit({
          k: "groupSet",
          dst: binding.local.index,
          member: binding.start + k,
          src: temp.index,
          wasm: member.wasm as WasmVal,
        });
      }
      return;
    }
    if (memory !== undefined) {
      this.emit({
        k: "storeField",
        local: memory.base.index,
        offset: memory.byteOffset,
        src: writeback.index,
        wasm: "i32",
      });
    }
  }

  /**
   * The fn-value call's callee object under the borrowed-env convention:
   * ALWAYS a "borrowed"-state temp — the reference belongs to the callee
   * expression's own holder, and the site neither dups nor releases. The
   * emitter zeroes an indirect call's callee slot when it takes the operand
   * (the consumed law's move), so the temp the call names must be one no
   * drop is expected of; an owned result (`adder(5)(3)`'s call temp) parks
   * in its own temp — the frame-end release stays there — and the call
   * borrows off it through one more borrowed read. The shapes:
   * - a plain-local binding: one borrowed load;
   * - a place (`h.cmp`, a boxed cell, a boxed capture): the borrowed-place
   *   hops (the mut-receiver discipline);
   * - anything else: evaluate into an owned temp, then one borrowed read
   *   off it — the owner temp's frame-end drop is the object's one release.
   * The read runs BEFORE the arguments evaluate, so an argument that moves
   * the callee binding consumes its slot while this read already holds the
   * word.
   */
  evalBorrowedFnCallee(expr: Expr): IrLocal | undefined {
    if (expr.kind === "IdentExpr") {
      const entry = this.lookupEntry(expr.name);
      if (entry !== undefined && !("capture" in entry) && !("cell" in entry)) {
        return this.borrowedRead(entry, "fncallee");
      }
    }
    if (expr.kind === "IdentExpr" || expr.kind === "FieldExpr") {
      // A place root (boxed cell, boxed capture) or a field chain: the
      // borrowed-place read, when the shape admits one.
      const index = this.evalBorrowedReceiver(expr);
      if (index !== undefined) return this.locals[index]!;
    }
    const owned = this.evalToTemp(expr, "fncallee");
    if (owned === undefined) return undefined;
    return this.borrowedRead(owned, "fncalleeOwn");
  }

  // ------------------------------------------------------------------
  // Variadic calls
  // ------------------------------------------------------------------

  /**
   * A call to a variadic function. The fixed prefix evaluates into its
   * parameter temps exactly as a plain call's; the tail gathers into the
   * rest parameter. Under the ordinary (owning) form the site builds one
   * `Array[elem]` — `rho_array_new_cap(total)` presized, then one push per
   * element in written order (the literal elements first, then the spread
   * source's, read one and pushed one) — and the callee owns it. Under the
   * zero-alloc refinement (the callee never stores `rest`) the site passes a
   * `Slice[elem]` view instead: a spread-only tail views the source directly
   * (nothing built, nothing copied — the three view words ride the source's
   * own region), any other tail builds the caller temp array and views it,
   * the temp staying owned by THIS frame and dropped at its scope's end.
   */
  lowerVariadicCall(expr: CallExpr, info: VariadicCallInfo, dst: IrLocal | undefined): void {
    const sig = this.check.functions.get(info.target);
    if (sig === undefined || sig.variadic === undefined) {
      // Ill-typed site (compile already failed): evaluate for completeness.
      for (const arg of expr.args) this.evalExpr(arg, undefined);
      return;
    }
    const elem = sig.variadic.elem;
    const refined = sig.variadic.refined === true;
    const fixed = info.fixedCount;
    const args: number[] = [];
    for (let i = 0; i < fixed; i++) {
      const paramType = sig.params[i]!.type;
      const argTemp = this.newTemp(paramType, `arg${i}`);
      this.evalExpr(expr.args[i]!, argTemp);
      args.push(argTemp.index);
    }

    const tail = expr.args.slice(fixed);
    const spreadPos = info.spreadArg !== undefined ? info.spreadArg - fixed : -1;
    if (refined) {
      let view: IrLocal | undefined;
      if (spreadPos >= 0 && tail.length === 1) {
        view = this.emitRestViewOfSource((tail[0] as SpreadExpr).expr, elem);
      }
      if (view === undefined) {
        const arr = this.emitRestArrayBuild(tail, spreadPos, elem, expr.span);
        view = this.emitViewOverArray(arr, elem);
      }
      args.push(view.index);
    } else {
      const arr = this.emitRestArrayBuild(tail, spreadPos, elem, expr.span);
      args.push(arr.index);
    }

    const borrowedArgs = this.sliceReturnBorrowedArgs(sig, false);
    if (dst !== undefined && dst.wasm !== "none") {
      this.emit({
        k: "call",
        dst: dst.index,
        func: sig.name,
        args,
        ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
        span: expr.span,
      });
    } else {
      this.emit({
        k: "call",
        func: sig.name,
        args,
        ...(borrowedArgs !== undefined ? { resultBorrowsArg: borrowedArgs } : {}),
        span: expr.span,
      });
    }
  }

  /**
   * The rest array one call site gathers: presized `rho_array_new_cap`, then
   * the literal tail elements pushed in written order, then the spread
   * source's elements read one and pushed one. The source evaluates ONCE, at
   * its written position (after the literal elements); its elements append in
   * source order — the array the callee sees reads exactly in the argument
   * order the source wrote.
   */
  emitRestArrayBuild(tail: Expr[], spreadPos: number, elem: RhoType, span: { start: number; end: number }): IrLocal {
    const arrType: RhoType = { kind: "array", elem };
    const tag = this.emitConstI32(
      arrayElemTag(elem, isHeap(elem)),
      "restTag",
    );
    let countT: IrLocal;
    let src: IrLocal | undefined;
    let srcLen: IrLocal | undefined;
    let srcIsSlice = false;
    if (spreadPos >= 0) {
      const srcExpr = (tail[spreadPos] as SpreadExpr).expr;
      const st = this.typeOf(srcExpr);
      srcIsSlice = isSlice(st);
      src = this.evalToTemp(srcExpr, "restSrc");
      srcLen = this.newTemp(I32_TYPE, "restSrcLen");
      if (src !== undefined) {
        if (srcIsSlice) {
          this.emit({ k: "groupGet", dst: srcLen.index, src: src.index, member: 2, wasm: "i32" });
        } else {
          // The array header's count at +12, the word every len reads.
          this.emit({ k: "loadField", dst: srcLen.index, local: src.index, offset: 12, wasm: "i32", heap: false });
        }
      }
      const lit = this.emitConstI32(tail.length - 1, "restLitCount");
      countT = this.newTemp(I32_TYPE, "restCount");
      this.emit({ k: "binop", dst: countT.index, op: "add", wasm: "i32", lhs: lit.index, rhs: srcLen.index });
    } else {
      countT = this.emitConstI32(tail.length, "restCount");
    }
    const arr = this.newTemp(arrType, "restArr");
    this.emitLiteralCall(arr, `rho_array_new_cap${arrayElemSuffix(elem)}`, [tag.index, countT.index]);

    const pushInto = (value: IrLocal, at: { start: number; end: number }): void => {
      // The receiver read rides the same loadLocal shape an `a.push(v)` call
      // produces, so rc-insert folds the append exactly as it folds a
      // literal's.
      const recv = this.newTemp(arrType, "restRecv");
      this.emit({ k: "loadLocal", dst: recv.index, src: arr.index, wasm: "i32" });
      const ubRest = unboxedArrayElem(elem);
      this.emitLiteralCall(
        undefined,
        ubRest !== undefined ? unboxedHelperName("push", ubRest.layout, false) : `rho_array_push${arrayElemSuffix(elem)}`,
        [recv.index, value.index],
        ubRest !== undefined ? [undefined, undefined] : [undefined, this.f32ArgConv(elem)],
      );
      void at;
    };

    for (let i = 0; i < tail.length; i++) {
      if (i === spreadPos) continue;
      const value = this.evalToTemp(tail[i]!, "restElem");
      if (value === undefined) continue;
      pushInto(value, tail[i]!.span);
    }

    if (src !== undefined && srcLen !== undefined) {
      const spreadSpan = (tail[spreadPos] as SpreadExpr).span;
      const cursor = this.newTemp(I32_TYPE, "restCopyIdx");
      this.emit({ k: "const", dst: cursor.index, wasm: "i32", value: 0 });
      const cond = this.newTemp(BOOL_TYPE, "restCopyCond");
      const condInstrs: IrInstr[] = [];
      this.intoList(condInstrs, () => {
        const l = this.newTemp(I32_TYPE, "restCopyL");
        this.emit({ k: "loadLocal", dst: l.index, src: cursor.index, wasm: "i32" });
        this.emit({ k: "binop", dst: cond.index, op: "lt", wasm: "i32", lhs: l.index, rhs: srcLen.index });
      });
      const bodyInstrs: IrInstr[] = [];
      this.intoList(bodyInstrs, () => {
        // src[cursor] — the checked read for an array source, the view's own
        // check over (owner, start + i) for a slice source — then push.
        const idxArg = this.newTemp(I32_TYPE, "restCopyIdxArg");
        this.emit({ k: "loadLocal", dst: idxArg.index, src: cursor.index, wasm: "i32" });
        const elemT = this.newTemp(elem, "restCopyElem");
        if (!srcIsSlice) {
          const recv = this.newTemp(this.typeOf((tail[spreadPos] as SpreadExpr).expr), "restCopyRecv");
          this.emit({ k: "loadLocal", dst: recv.index, src: src.index, wasm: "i32" });
          // The g-family get's trailing word is the guarded element's variant
          // mask (the same law builtins-collections' array_get spells): the
          // heap flag's 0 for a guarded element skipped the body's dup and
          // the copied word released unowned.
          const heapFlag = this.emitConstI32(guardedGroupElemMask(elem) ?? (isHeap(elem) ? 1 : 0), "restCopyHeap");
          // An unboxed element boxes per read (the `s` get): the copy's
          // element local owns a fresh struct; the receiver word rides
          // borrowed (the body never drops it — the dup releases at the
          // temp's end).
          const ubRest2 = unboxedArrayElem(elem);
          if (ubRest2 !== undefined) {
            const tagR = this.emitConstI32(ubRest2.structTypeId, "restCopyTag");
            this.emit({
              k: "call",
              dst: elemT.index,
              func: unboxedHelperName("get", ubRest2.layout, false),
              args: [recv.index, idxArg.index, tagR.index],
              borrowRecv: true,
              resultConv: this.f32ResultConv(elem),
              span: spreadSpan,
            });
          } else {
            this.emit({
              k: "call",
              dst: elemT.index,
              func: `rho_array_get${arrayElemSuffix(elem)}`,
              args: [recv.index, idxArg.index, heapFlag.index],
              resultConv: this.f32ResultConv(elem),
              span: spreadSpan,
            });
          }
        } else {
          const { owner, addr } = this.emitSliceAccessParts(src, idxArg, spreadSpan, true);
          if (isByteType(elem)) {
            this.emit({
              k: "call",
              dst: elemT.index,
              func: "rho_bytes_get_unchecked",
              args: [owner.index, addr.index],
              borrowRecv: true,
              span: spreadSpan,
            });
          } else {
            // The same guarded mask law (the slice-view read spells it at
            // binary.ts's own unchecked get).
            const heapFlag = this.emitConstI32(guardedGroupElemMask(elem) ?? (isHeap(elem) ? 1 : 0), "restCopyHeap");
            this.emit({
              k: "call",
              dst: elemT.index,
              func: `rho_array_get${arrayElemSuffix(elem)}_unchecked`,
              args: [owner.index, addr.index, heapFlag.index],
              ...(groupArrayLayout(elem) !== undefined ? {} : { borrowRecv: true as const }),
              resultConv: this.f32ResultConv(elem),
              span: spreadSpan,
            });
          }
        }
        pushInto(elemT, spreadSpan);
        const one = this.emitConstI32(1, "restCopyOne");
        const next = this.newTemp(I32_TYPE, "restCopyNext");
        this.emit({ k: "binop", dst: next.index, op: "add", wasm: "i32", lhs: cursor.index, rhs: one.index });
        this.emit({ k: "storeLocal", dst: cursor.index, src: next.index, wasm: "i32" });
      });
      this.emit({ k: "while", condInstrs, cond: cond.index, body: bodyInstrs });
    }
    void span;
    return arr;
  }

  /**
   * The `Slice[elem]` view over a spread source: a slice source copies its
   * own three window words (the view rides the same region, same window); an
   * array source evaluates into an owned temp and the view borrows it — the
   * temp keeps the array alive through the call, dropped at this frame's
   * scope end.
   */
  emitRestViewOfSource(srcExpr: Expr, elem: RhoType): IrLocal | undefined {
    const srcType = this.typeOf(srcExpr);
    if (!srcType.kind || (srcType.kind !== "array" && !isSlice(srcType))) return undefined;
    const src = this.evalToTemp(srcExpr, "restSrc");
    if (src === undefined) return undefined;
    if (isSlice(srcType)) {
      const view = this.newTemp(this.check.ctx.sliceType(elem), "restView");
      this.emit({ k: "storeLocal", dst: view.index, src: src.index, wasm: "i32" });
      return view;
    }
    return this.emitViewOverArray(src, elem);
  }

  /**
   * The view words over an owned array temp: (borrowed owner, 0, len at +12).
   * The borrow leaves the array's reference in the temp — the frame drops it
   * at its scope end, after the call has read what it needed.
   */
  emitViewOverArray(arr: IrLocal, elem: RhoType): IrLocal {
    const view = this.newTemp(this.check.ctx.sliceType(elem), "restView");
    const owner = this.newTemp(I32_TYPE, "restOwner");
    this.emit({ k: "loadLocal", dst: owner.index, src: arr.index, wasm: "i32", borrow: true });
    const len = this.newTemp(I32_TYPE, "restLen");
    // The length read rides the BORROWED shape: the array temp stays this
    // frame's owned reference until the scope's frame drop releases it. A
    // plain read here would be the temp's last mention, and the RC pass
    // drops a dead temp container the moment it reads it — freeing the
    // array under the very view it just handed out.
    this.emit({ k: "loadField", dst: len.index, local: arr.index, offset: 12, wasm: "i32", heap: false, borrowed: true });
    const zero = this.emitConstI32(0, "restStart");
    this.emit({
      k: "groupInit",
      dst: view.index,
      fields: [
        { src: owner.index, wasm: "i32" },
        { src: zero.index, wasm: "i32" },
        { src: len.index, wasm: "i32" },
      ],
    });
    return view;
  }
};
}
