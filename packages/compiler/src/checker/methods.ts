// The type checker, method-call resolution: the receiver/arity/mutability law over user, enum and dyn methods.

import {
  ArrayLitExpr,
  BinaryExpr,
  BoolLitExpr,
  CallExpr,
  CastExpr,
  CharLitExpr,
  ClosureExpr,
  Expr,
  FieldExpr,
  FloatLitExpr,
  FnDecl,
  IdentExpr,
  IndexExpr,
  IntLitExpr,
  InterpStringExpr,
  MapLitExpr,
  PathExpr,
  SetLitExpr,
  StringLitExpr,
  TupleExpr,
  UnaryExpr, AssignStmt, FieldTarget } from "../ast.js";
import {
  DynType,
  EnumType,
  FnSignature,
  RhoType,
  SimdLanes,
  isFixArray,
  isHalfFloat,
  isHeap,
  isInlineEnum,
  isIntLike,
  isSlice,
  isValueStruct,
  simdFamilyOf,
  typeName,
  typesEqual,
} from "../types.js";
import { Span } from "../span.js";
import { CaptureRecorder, Checker, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { firstUnsupportedEqElem } from "./int-literals.js";
import { deepCloneAst, typeExprMentionsAny } from "./mono-helpers.js";
import { SugarCandidate, sugarCandidateSpelling, sugarCandidatesOnSurface } from "./overload-types.js";
import { BuiltinCallInfo, ExternClassInfo } from "./records.js";
import {
  BRIDGE_FAMILY_METHODS,
  CHECKED_ARITH_OPS,
  CheckedArithOp,
  FLOAT_CLASS_OPS,
  FLOAT_MATH_OPS,
  FloatMathOp,
  INT_BIT_METHODS,
  MUTATING_BUILTIN_METHODS,
  RETIRED_UNSIGNED_METHODS,
  SIMD_ARRAY_METHODS,
  SIMD_BYTES_METHODS,
  SIMD_FAMILY_METHODS,
  SIMD_SLICE_METHODS,
  SIMD_SPLAT_METHODS,
  SIMD_V128_METHODS,
  laneIndexOf,
  shuffleLanesOf,
  simdArrayElemOf,
  simdHalfElemOf,
  simdScalarTypeOf,
  simdWindowOf,
} from "./surfaces.js";
import { simdLaneCount } from "../types.js";

export function WithMethods<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * The extern classes indexed by their handle type's def — the
   * `externClassOfType` answer map. Built lazily over `externClasses` and
   * rebuilt only when the declaration side has registered more rows (the
   * registrations are append-only: a class registers once, under its own
   * name, and rows are never removed or replaced), so a handle-typed field
   * read or method call answers with one Map lookup instead of spreading
   * the whole declaration table per query. The build keeps each def's
   * FIRST row in insertion order — the scan's `find` answered the same way.
   */
  externClassByDef: Map<ExternClassInfo["type"]["def"], ExternClassInfo> | undefined;
  externClassByDefStamp = -1;

  /** The def-keyed extern class index, built or refreshed on demand. */
  externClassIndex(): Map<ExternClassInfo["type"]["def"], ExternClassInfo> {
    const stamp = this.externClasses.size;
    if (this.externClassByDef === undefined || this.externClassByDefStamp !== stamp) {
      const index = new Map<ExternClassInfo["type"]["def"], ExternClassInfo>();
      for (const cls of this.externClasses.values()) {
        if (!index.has(cls.type.def)) index.set(cls.type.def, cls);
      }
      this.externClassByDef = index;
      this.externClassByDefStamp = stamp;
    }
    return this.externClassByDef;
  }

  /**
   * Whether a method call on a frozen-path value is an OBSERVING READ — the
   * one use a live view allows through the path. On an `Array`/`Bytes`
   * receiver the read surface is `len()` / `get` / `getUnchecked` (the same
   * observing surface the binding view's root keeps); on a struct receiver
   * (the bare root) a user method without `mut self` reads only. Everything
   * else — push, set, any `mut self` method — could reallocate or release
   * the region under the view and refuses.
   */
  isObservingReadCall(recvType: RhoType, methodName: string): boolean {
    if (recvType.kind === "array" || recvType.kind === "bytes") {
      return this.isObservingReadMethod(recvType.kind, methodName);
    }
    if (recvType.kind === "struct") {
      const sig = this.methods.get(typeName(recvType))?.get(methodName);
      return sig !== undefined && sig.mutSelf !== true;
    }
    return false;
  }

  /**
   * The observing-read method names of one collection family: the read
   * surface a live slice view's root (or field path) may serve — reads
   * extend nothing, move nothing, and write nothing. The SIMD window LOADS
   * are reads of sixteen bytes through the binding's own slot, exactly
   * `get`'s law at window width; the window STORES are writes and stay out.
   */
  isObservingReadMethod(family: "array" | "bytes" | "slice", methodName: string): boolean {
    void family;
    return (
      methodName === "len" ||
      methodName === "get" ||
      methodName === "getUnchecked" ||
      methodName === "loadF32x4" ||
      methodName === "loadI32x4" ||
      methodName === "loadF32x4Unchecked" ||
      methodName === "loadI32x4Unchecked"
    );
  }

  /**
   * Whether `methodName` is one of the builtin SIMD methods of this vector
   * receiver's own surface: the raw `V128` table for `V128`, the family's
   * own table for the lane-typed primitives. Keyed by the receiver TYPE (not
   * by a global name set — the typed surface's bare names must never collide
   * with user methods), so the method-value gate names the right law.
   */
  isSimdMethodOfType(recvType: RhoType, methodName: string): boolean {
    if (recvType.kind === "prim" && recvType.name === "v128") {
      return SIMD_V128_METHODS.has(methodName) || SIMD_SPLAT_METHODS.has(methodName);
    }
    const lanes = simdFamilyOf(recvType);
    return lanes !== undefined && (SIMD_FAMILY_METHODS.get(lanes)?.has(methodName) === true || methodName === "splat");
  }

  /**
   * The typed SIMD method call, resolved: the receiver is one of the six
   * lane-typed primitives and the name is on its family's table. The same
   * operand laws the raw surface runs — the family-bit-every-operand
   * difference is that each argument unifies against the RECEIVER's own
   * family type, so a cross-family argument is the ordinary type error
   * naming both families, never a silent reinterpret. Its own method (not an
   * inline branch of `checkMethodCallExpr`): the postfix chains recurse
   * through that walk, and this branch's locals must not widen every frame
   * on the chain.
   */
  checkSimdFamilyMethodCall(
    expr: CallExpr,
    methodName: string,
    recvType: RhoType,
    lanes: SimdLanes,
    shape: { op: import("../checker/surfaces.js").SimdOp; kind: "bin" | "un" | "shift" | "extract" | "replace" | "select" | "shuffle"; ext?: "s" | "u" },
  ): RhoType {
    if (this.simdGateFired(methodName, expr)) return { kind: "error" };
    const { op, kind } = shape;
    const famType = this.ctx.simd(lanes);
    const famName = typeName(recvType);
    const scalar = simdScalarTypeOf(lanes);
    const scalarCtx =
      scalar === "f32" ? this.ctx.f32 : scalar === "f64" ? this.ctx.f64 : scalar === "i64" ? this.ctx.i64 : this.ctx.i32;
    const wantArgs =
      kind === "replace" ? 2
        : kind === "select" ? 2
          : kind === "shuffle" ? 17
            : kind === "bin" || kind === "shift" ? 1
              : kind === "extract" ? 1
                : 0;
    if (expr.args.length !== wantArgs) {
      this.error(
        `SIMD method '${methodName}' on '${famName}' expects ${wantArgs} argument(s), found ${expr.args.length}`,
        expr.span,
        "E0225",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    let lane: number | undefined = undefined;
    let shuffleLanes: number[] | undefined = undefined;
    if (kind === "bin") {
      const at = this.checkExpr(expr.args[0]!, famType);
      this.unify(at, famType, expr.args[0]!.span, `SIMD method '${methodName}' on '${famName}' argument`);
    } else if (kind === "shift") {
      // The count is an i32 operand: the instruction wraps it modulo the
      // lane width exactly like the scalar shifts.
      const ct = this.checkExpr(expr.args[0]!, this.ctx.i32);
      this.unify(ct, this.ctx.i32, expr.args[0]!.span, `SIMD method '${methodName}' count`);
    } else if (kind === "select") {
      // bitselect: (a, b, mask) — receiver a, then b, then the mask. All
      // three one family: the mask is the family's own compare-mask value,
      // so the raw surface's cross-family blend cannot be spelled.
      for (const argIndex of [0, 1]) {
        const at = this.checkExpr(expr.args[argIndex]!, famType);
        this.unify(at, famType, expr.args[argIndex]!.span, `SIMD method '${methodName}' on '${famName}' argument`);
      }
    } else if (kind === "shuffle") {
      // The second operand comes first (the receiver is the first source),
      // then the sixteen indices: compile-time literals 0..31 (0..15 read
      // the receiver's bytes, 16..31 the argument's); the wasm instruction
      // carries them as sixteen immediate bytes.
      shuffleLanes = shuffleLanesOf(expr.args);
      if (shuffleLanes === undefined) {
        this.error(
          `SIMD method '${methodName}' on '${famName}' needs a '${famName}' argument and then sixteen compile-time integer literals in 0..31`,
          expr.span,
          "E0225",
        );
      }
      const bt = this.checkExpr(expr.args[0]!, famType);
      this.unify(bt, famType, expr.args[0]!.span, `SIMD method '${methodName}' on '${famName}' argument`);
      for (let ai = 1; ai < expr.args.length; ai++) {
        const a = expr.args[ai]!;
        const it = this.checkExpr(a, this.ctx.i32);
        this.unify(it, this.ctx.i32, a.span, "SIMD shuffle lane index");
      }
    } else if (kind === "extract") {
      // The lane comes first (it reads as the selector); the read answers
      // the family's scalar — signed or zero-extended on i8x16/i16x8.
      lane = laneIndexOf(expr.args[0]!, lanes);
      if (lane === undefined) {
        const bound = simdLaneCount(lanes) - 1;
        this.error(
          `SIMD method '${methodName}' on '${famName}' needs a compile-time lane index literal in 0..${bound} as its first argument`,
          expr.args[0]!.span,
          "E0225",
        );
      }
      const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
      this.unify(it, this.ctx.i32, expr.args[0]!.span, "SIMD lane index");
    } else if (kind === "replace") {
      lane = laneIndexOf(expr.args[0]!, lanes);
      if (lane === undefined) {
        const bound = simdLaneCount(lanes) - 1;
        this.error(
          `SIMD method '${methodName}' on '${famName}' needs a compile-time lane index literal in 0..${bound} as its first argument`,
          expr.args[0]!.span,
          "E0225",
        );
      }
      const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
      this.unify(it, this.ctx.i32, expr.args[0]!.span, "SIMD lane index");
      const vt = this.checkExpr(expr.args[1]!, scalarCtx);
      this.unify(vt, scalarCtx, expr.args[1]!.span, "SIMD lane value");
    }
    const call: BuiltinCallInfo = { kind: "simd", isMethod: true, simdOp: op, simdLanes: lanes };
    if ((kind === "extract" || kind === "replace") && lane !== undefined) call.simdLane = lane;
    if (shuffleLanes !== undefined) call.simdShuffleLanes = shuffleLanes;
    this.builtinCalls.set(expr, call);
    if (kind === "extract") return scalarCtx;
    return famType;
  }

  checkMethodCallExpr(
    expr: CallExpr,
    callee: FieldExpr,
    expected: RhoType | undefined,
  ): RhoType {
    // Static builtins on the builtin type names: the constructor sugar
    // (`Array.new()`, `Map.new()`, `Set.new()`, `Bytes.new()`, `Weak.new(v)`)
    // and the primitive types' static functions (`f64.fromBits(b)`,
    // `f32.fromBits(b)`, `string.fromBytes(b)`, `string.fromBytesLossy(b)`,
    // `string.intoBytes(s)`). The constructor sugar resolves to the same
    // zero-arg builtins the bare spellings (`array_new()`, `map_new()`, ...)
    // name; those bare names resolve only inside std now (the std-only law,
    // E0218 elsewhere), so the sugar IS the user surface. A local binding
    // shadowing the type name keeps its meaning — the static route applies
    // only when the receiver names no variable (parameters first, like every
    // identifier). User declarations cannot shadow these type names
    // (typeNameTaken rejects them), so no user-type guard is needed. The
    // element/key/value types come from the context's expected type, with
    // the same i32 defaults the bare builtins fall back to — or the site
    // pins them with an explicit type-argument list (`Map.new[K, V]()`,
    // handled inside the sugar; the zero-sample spelling when no expectation
    // exists).
    if (
      callee.object.kind === "IdentExpr" &&
      this.lookupLocal((callee.object as IdentExpr).name) === undefined
    ) {
      const head = (callee.object as IdentExpr).name;
      // An extern class's companion calls: `Element.new(...)`
      // builds the host object, `Element.create(...)` names a static —
      // the class's own doors, checked before the builtin sugar (a class
      // name never collides with the builtin vocabulary; the resolution
      // order just keeps the extern surface first).
      const cls = this.externClasses.get(head);
      if (cls !== undefined) {
        return this.checkHandleCompanionCall(expr, callee, cls, expected);
      }
      if (callee.field === "new") {
        const sugar = this.tryCheckConstructorSugar(expr, head, expected);
        if (sugar !== undefined) return sugar;
      }
      const stat = this.tryCheckBuiltinStatic(expr, head, callee.field, expected);
      if (stat !== undefined) return stat;
    }

    const methodName = callee.field;
    // An observing read of a slice view's root (`b.len()`, `b.get(i)`,
    // `b.getUnchecked(i)`, the SIMD window loads on the moved-from
    // binding): the guard lets the receiver's use pass `noteLocalUse` as a
    // read. Every other method on the moved-from binding (push, pop, set,
    // setUnchecked, the window stores, ...) still refuses there — the view
    // forbids mutation, not observation.
    const recvLocal = callee.object.kind === "IdentExpr" ? this.lookupLocal(callee.object.name) : undefined;
    const readGuard =
      recvLocal !== undefined &&
      recvLocal.moved &&
      recvLocal.movedKind === "slice" &&
      this.isObservingReadMethod("slice", methodName);
    if (readGuard) this.sliceOwnerReadDepth++;
    // A call on a frozen field path runs the receiver under the navigation
    // guard, then judges: an observing read (`len`/`get`/`getUnchecked`, or
    // a user method without `mut self`) passes; anything that could write —
    // and so release or reallocate the region under the view — refuses.
    const recvFrozen = this.frozenBlocks(callee.object);
    if (recvFrozen !== undefined) this.frozenNavDepth++;
    const recvType = this.checkExpr(callee.object, undefined);
    if (recvFrozen !== undefined) this.frozenNavDepth--;
    if (readGuard) this.sliceOwnerReadDepth--;
    if (recvType.kind === "error") {
      for (const a of expr.args) this.checkExpr(a, undefined);
      return recvType;
    }

    // An extern handle's method: the class's declared doors —
    // resolved by name and arity here, recorded for the lowerer's extern
    // call path. The receiver rides borrowed (the host reads it for the
    // call), the arguments exactly like a free extern's.
    if (recvType.kind === "handle") {
      const cls = this.externClassIndex().get(recvType.def);
      if (cls !== undefined) {
        return this.checkHandleMethodCall(expr, callee, cls, recvType, expected);
      }
      // The builtin `dynamic`: no class stands behind the
      // receiver — the surface is the language's own door set, resolved by
      // name and shape here (the same extern-call lowering the class
      // members ride). `.show()` resolves BEFORE the surface walk: the
      // JSON form's printer is the compiler-provided Show impl the print
      // gates materialize, registered exactly where a user impl registers,
      // so the method syntax and the print gates share one printer.
      if (recvType.def.dynamic === true) {
        if (methodName === "show" && expr.args.length === 0 && expr.typeArgs === undefined) {
          const sig = this.ensureShowDefault(recvType, callee.fieldSpan);
          if (sig !== undefined) {
            this.methodCalls.set(expr, sig.name);
            return this.ctx.string;
          }
        }
        return this.checkDynamicMethodCall(expr, callee, recvType, expected);
      }
    }

    if (recvFrozen !== undefined && !this.isObservingReadCall(recvType, methodName)) {
      this.error(
        `cannot call '${methodName}' on '${this.fieldPathSpelling(callee.object)}': a slice view is live over this region — the call may rewrite or reallocate what the view borrows; read in place or wait for the view's scope to end`,
        expr.span,
        "E0216",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    // Explicit type arguments on a method call are legal exactly when the
    // resolved method declares type parameters of its own — the one place
    // the receiver's type does not fix every parameter (`v.map[V](...)`).
    // The probe runs before the builtin dispatch, so a list on a builtin
    // surface (`arr.push[T](x)`) still refuses; everywhere else the law is
    // the one the early gate carried: the receiver's type fixes every
    // parameter, and the list misfits (E0220).
    if (expr.typeArgs !== undefined && (recvType.kind === "struct" || recvType.kind === "enum")) {
      const template = this.findMethodTemplate(recvType, methodName, this.typeArgsSpan(expr));
      if (template !== undefined) {
        return this.materializeGenericMethodCall(expr, callee, recvType, template, expected);
      }
    }
    if (expr.typeArgs !== undefined) {
      this.error(
        `method calls take no explicit type arguments — the receiver's type fixes them; write '${this.fieldPathSpelling(callee)}(...)'`,
        this.typeArgsSpan(expr),
        "E0220",
        { data: { fix: "remove-type-args" } },
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }

    // The one mutability law: a builtin mutator is a WRITE through the
    // binding — the same law a `mut self` call already obeys, extended to
    // the methods that ignore the `mut` marker. A receiver whose root binding is
    // a `let` (or a non-binding temporary the write would be lost in)
    // refuses with the mut-self voice, the method named; readers of the same
    // surfaces never reach this gate.
    const mutatorKey = isSlice(recvType) ? "slice" : recvType.kind;
    const mutators = MUTATING_BUILTIN_METHODS.get(mutatorKey);
    if (mutators !== undefined && mutators.has(methodName)) {
      const placeError = this.mutatorReceiverError(callee.object, methodName);
      if (placeError !== undefined) {
        this.error(placeError.message, placeError.span ?? callee.fieldSpan, "E0212");
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
    }

    // Fixed-array surface: exactly one method, `toArray()` — the explicit,
    // copying escape hatch to a heap `Array[T]` (one allocation, N
    // bounds-proven unchecked stores). Everything else is refused with the
    // array's own voice (a `.clone()` gets the Clone law's wording — the
    // Clone mixin owns it), so a stray `push` names the law instead of the
    // generic no-method error.
    if (isFixArray(recvType)) {
      const fa = recvType.def.fixArray!;
      if (methodName === "toArray" && expr.args.length === 0) {
        // The heap copy mirrors the element law of Array[T] itself: a value
        // struct (or nested fixed array) element rides the heap array INLINE
        // since the arrays went group-aware, so the copy works for every
        // non-heap element the fixed array can hold. Heap-typed elements
        // (impossible here — the eligibility law refuses them) would ride the
        // pointer family's dup law.
        this.builtinCalls.set(expr, { kind: "fixarr_toArray", isMethod: true, typeArgs: [fa.elem] });
        return { kind: "array", elem: fa.elem };
      }
      if (methodName === "show" && expr.args.length === 0) {
        // The Show mixin owns the resolution; register like a method call.
        return this.fixArrayShowCall(recvType, expr, callee);
      }
      if (methodName === "clone" && expr.args.length === 0) {
        if (this.refuseFixArrayClone(typeName(recvType), typeName(fa.elem), callee.fieldSpan, expr.args)) {
          return { kind: "error" };
        }
      }
      // A miscounted call to one of the surface's own methods (both take
      // none): the method exists, the count refuses — the arity voice,
      // not the no-method line below.
      if ((methodName === "toArray" || methodName === "show") && expr.args.length > 0) {
        this.error(
          `method '${typeName(recvType)}.${methodName}' expects 0 argument(s), found ${expr.args.length}`,
          callee.fieldSpan,
          "E0225",
        );
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      this.error(
        `type '${typeName(recvType)}' has no method '${methodName}' — a fixed array's methods are 'toArray()' (the copying escape hatch to a heap 'Array[${typeName(fa.elem)}]') and 'show()' (the '[a, b, c]' printer); index elements with compile-time literal indexes and iterate with 'for v in arr'`,
        callee.fieldSpan,
        "E0225",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }

    // Built-in collection / string methods
    if (recvType.kind === "array") {
      if (methodName === "push" && expr.args.length === 1) {
        const vt = this.checkExpr(expr.args[0]!, recvType.elem);
        this.unify(vt, recvType.elem, expr.args[0]!.span, "Array.push value", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "array_push", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.unit;
      }
      if (methodName === "pop" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "array_pop", isMethod: true, typeArgs: [recvType.elem] });
        return recvType.elem;
      }
      if (methodName === "get" && expr.args.length === 1) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Array.get index", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "array_get", isMethod: true, typeArgs: [recvType.elem] });
        return recvType.elem;
      }
      if (methodName === "getUnchecked" && expr.args.length === 1) {
        // The explicit escape hatch from bounds checking: same shape as get,
        // but out-of-range access is undefined within the sandbox (the
        // documentation holds the contract; the checker only pins the shape).
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Array.getUnchecked index", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "array_get_unchecked", isMethod: true, typeArgs: [recvType.elem] });
        return recvType.elem;
      }
      if (methodName === "set" && expr.args.length === 2) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Array.set index", expr.args[0]!);
        const vt = this.checkExpr(expr.args[1]!, recvType.elem);
        this.unify(vt, recvType.elem, expr.args[1]!.span, "Array.set value", expr.args[1]!);
        this.builtinCalls.set(expr, { kind: "array_set", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.unit;
      }
      if (methodName === "setUnchecked" && expr.args.length === 2) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Array.setUnchecked index", expr.args[0]!);
        const vt = this.checkExpr(expr.args[1]!, recvType.elem);
        this.unify(vt, recvType.elem, expr.args[1]!.span, "Array.setUnchecked value", expr.args[1]!);
        this.builtinCalls.set(expr, { kind: "array_set_unchecked", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.unit;
      }
      if (methodName === "len" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "array_len", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.i32;
      }
      // `insert(at, value)`: the value slides into the index, elements at or
      // after `at` shift up, the array grows by one. `at == len` appends; an
      // index outside 0..len traps at run time with the element access
      // bounds-record family (the shared helpers read the trap site the
      // lowerer stages).
      if (methodName === "insert" && expr.args.length === 2) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Array.insert index", expr.args[0]!);
        const vt = this.checkExpr(expr.args[1]!, recvType.elem);
        this.unify(vt, recvType.elem, expr.args[1]!.span, "Array.insert value", expr.args[1]!);
        this.builtinCalls.set(expr, { kind: "array_insert", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.unit;
      }
      // `removeAt(at) -> T`: the element at `at` comes out and the tail
      // slides down; the array shrinks by one. An empty array (or any index
      // outside 0..len-1) traps with the same bounds-record family — pop's
      // own empty law, generalized to the index spelled.
      if (methodName === "removeAt" && expr.args.length === 1) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Array.removeAt index", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "array_remove_at", isMethod: true, typeArgs: [recvType.elem] });
        return recvType.elem;
      }
      // `contains(v)` / `indexOf(v)`: the search builtins. The element law
      // is the builtin equality law (`==` on `Array[T]`'s own): every
      // element type must itself support equality, recursively — the same
      // refusal names the offending element type.
      if ((methodName === "contains" || methodName === "indexOf") && expr.args.length === 1) {
        const vt = this.checkExpr(expr.args[0]!, recvType.elem);
        this.unify(vt, recvType.elem, expr.args[0]!.span, `Array.${methodName} value`);
        const unsupported = firstUnsupportedEqElem(recvType);
        if (unsupported !== undefined) {
          this.error(
            `cannot search '${typeName(recvType)}' with '${methodName}': element type '${typeName(unsupported)}' does not support equality`,
            expr.span,
          );
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, {
          kind: methodName === "contains" ? "array_contains" : "array_indexOf",
          isMethod: true,
          typeArgs: [recvType.elem],
        });
        return methodName === "contains" ? this.ctx.bool : this.ctx.i32;
      }
      // `first()` / `last()`: the end elements as `Option[T]` — `None` for an
      // empty array, `Some(element)` otherwise, the element read with the
      // ordinary `a.get(i)` ownership.
      if ((methodName === "first" || methodName === "last") && expr.args.length === 0) {
        const optType = this.ctx.getOrCreateOption(recvType.elem);
        this.builtinCalls.set(expr, {
          kind: methodName === "first" ? "array_first" : "array_last",
          isMethod: true,
          typeArgs: [recvType.elem],
          optionType: optType,
        });
        return optType;
      }
      // `clear()`: every element dropped, the length zero, the capacity
      // (and the array value itself) kept.
      if (methodName === "clear" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "array_clear", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.unit;
      }
      // `truncate(n)`: keep the first n elements, drop the rest — n clamped
      // into 0..len (the std clamp law: fill/retain/slice), so it never
      // traps and never grows.
      if (methodName === "truncate" && expr.args.length === 1) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Array.truncate length", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "array_truncate", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.unit;
      }
      // SIMD window load/store over the array families: the element index
      // selects the family's own window (4 elements = 16 bytes for f32x4/
      // i32x4, 2 elements = 16 bytes for f64x2/i64x2). Bounds-checked like
      // element access with the window's width (`i + 4 <= len` or
      // `i + 2 <= len`), and the ordinary range analysis elides the check
      // where a loop proves it.
      if (SIMD_ARRAY_METHODS.has(methodName)) {
        if (this.simdGateFired(methodName, expr)) return { kind: "error" };
        const shape = SIMD_ARRAY_METHODS.get(methodName)!;
        const elem = recvType.elem;
        // The element law: the width families' own prim names, the i16x8
        // window both half-storage types (pattern-blind 2-byte slots, item
        // 130 — the proposal has no f16x8).
        const wantElem = simdArrayElemOf(shape.lanes);
        const elemOk =
          wantElem !== undefined
            ? elem.kind === "prim" && elem.name === wantElem
            : simdHalfElemOf(shape.lanes) && elem.kind === "prim" && isHalfFloat(elem);
        if (!elemOk) {
          const want = wantElem ?? "f16, bf16";
          this.error(
            `SIMD method '${methodName}' is only defined on Array[${want}], found '${typeName(recvType)}'`,
            expr.span,
            "E0225",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        // Arity before indexing: parser recovery can hand over a call with
        // fewer arguments than the shape wants (an unterminated argument
        // list), and the same E0225 voice the v128 methods use keeps the
        // report graceful instead of reading past the array's end.
        const wantArgs = shape.store ? 2 : 1;
        if (expr.args.length !== wantArgs) {
          this.error(
            `SIMD method '${methodName}' expects ${wantArgs} argument(s), found ${expr.args.length}`,
            expr.span,
            "E0225",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        const idx = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(idx, this.ctx.i32, expr.args[0]!.span, `Array.${methodName} index`, expr.args[0]!);
        if (shape.store) {
          const vt = this.checkExpr(expr.args[1]!, this.ctx.simd(shape.lanes));
          this.unify(vt, this.ctx.simd(shape.lanes), expr.args[1]!.span, `Array.${methodName} value`);
          this.builtinCalls.set(expr, { kind: "simd_store", isMethod: true, simdLanes: shape.lanes, simdOver: shape.unchecked ? "array_unchecked" : "array", typeArgs: [elem] });
          return this.ctx.unit;
        }
        this.builtinCalls.set(expr, { kind: "simd_load", isMethod: true, simdLanes: shape.lanes, simdOver: shape.unchecked ? "array_unchecked" : "array", typeArgs: [elem] });
        // The typed window: the answer is the family's own value (the
        // family rides the type, so no per-operation prefix is needed at
        // the kernel's call sites).
        return this.ctx.simd(shape.lanes);
      }
    }
    if (recvType.kind === "bytes") {
      if (methodName === "push" && expr.args.length === 1) {
        const vt = this.checkExpr(expr.args[0]!, this.ctx.i32);
        if (!typesEqual(vt, this.ctx.i32) && !typesEqual(vt, this.ctx.byte)) {
          this.unify(vt, this.ctx.i32, expr.args[0]!.span, "Bytes.push value", expr.args[0]!);
        }
        this.builtinCalls.set(expr, { kind: "bytes_push", isMethod: true });
        return this.ctx.unit;
      }
      if (methodName === "get" && expr.args.length === 1) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Bytes.get index", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "bytes_get", isMethod: true });
        // The read answers the buffer's ELEMENT type, `byte` — the same
        // value `for b in bytes` binds — not a bare i32. Widening carries
        // the value into any wider integer slot untouched.
        return this.ctx.byte;
      }
      if (methodName === "getUnchecked" && expr.args.length === 1) {
        // The explicit escape hatch from bounds checking: same shape as get,
        // but out-of-range access is undefined within the sandbox (the
        // documentation holds the contract; the checker only pins the shape).
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Bytes.getUnchecked index", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "bytes_get_unchecked", isMethod: true });
        // The unchecked read answers `byte` like `get` (the element law).
        return this.ctx.byte;
      }
      if (methodName === "set" && expr.args.length === 2) {
        // The write law is push's own: an i32 stores its low eight bits, a
        // `byte` rides as the already-masked word, anything else is reported
        // against i32.
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Bytes.set index", expr.args[0]!);
        const vt = this.checkExpr(expr.args[1]!, this.ctx.i32);
        if (!typesEqual(vt, this.ctx.i32) && !typesEqual(vt, this.ctx.byte)) {
          this.unify(vt, this.ctx.i32, expr.args[1]!.span, "Bytes.set value", expr.args[1]!);
        }
        this.builtinCalls.set(expr, { kind: "bytes_set", isMethod: true });
        return this.ctx.unit;
      }
      if (methodName === "setUnchecked" && expr.args.length === 2) {
        // The explicit escape hatch from bounds checking: same shape as set,
        // but out-of-range access is undefined within the sandbox (the
        // documentation holds the contract; the checker only pins the shape).
        // The value law is set's own: an i32 stores its low eight bits, a
        // `byte` rides as the already-masked word.
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Bytes.setUnchecked index", expr.args[0]!);
        const vt = this.checkExpr(expr.args[1]!, this.ctx.i32);
        if (!typesEqual(vt, this.ctx.i32) && !typesEqual(vt, this.ctx.byte)) {
          this.unify(vt, this.ctx.i32, expr.args[1]!.span, "Bytes.setUnchecked value", expr.args[1]!);
        }
        this.builtinCalls.set(expr, { kind: "bytes_set_unchecked", isMethod: true });
        return this.ctx.unit;
      }
      if (methodName === "len" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "bytes_len", isMethod: true });
        return this.ctx.i32;
      }
      // SIMD window load/store over Bytes: the BYTE index selects a 16-byte
      // window (the sixteen bytes reinterpret as any lane family's lanes —
      // four f32, four i32, two f64, two i64, eight i16, sixteen i8), and
      // the extended loads read an 8-byte window sign/zero-extended into
      // the wide lanes. Bounds-checked like byte access with the window's
      // width (`b + 16 <= len`, or `b + 8 <= len` for the extended loads).
      if (SIMD_BYTES_METHODS.has(methodName)) {
        if (this.simdGateFired(methodName, expr)) return { kind: "error" };
        const shape = SIMD_BYTES_METHODS.get(methodName)!;
        // Arity before indexing, the Array window's own guard: parser
        // recovery can produce a call with fewer arguments than the shape
        // wants, and the v128 methods' E0225 voice keeps the report graceful.
        const wantArgs = shape.store ? 2 : 1;
        if (expr.args.length !== wantArgs) {
          this.error(
            `SIMD method '${methodName}' expects ${wantArgs} argument(s), found ${expr.args.length}`,
            expr.span,
            "E0225",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        const idx = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(idx, this.ctx.i32, expr.args[0]!.span, `Bytes.${methodName} byte index`, expr.args[0]!);
        if (shape.store) {
          const vt = this.checkExpr(expr.args[1]!, this.ctx.simd(shape.lanes));
          this.unify(vt, this.ctx.simd(shape.lanes), expr.args[1]!.span, `Bytes.${methodName} value`);
          this.builtinCalls.set(expr, { kind: "simd_store", isMethod: true, simdLanes: shape.lanes, simdOver: shape.unchecked ? "bytes_unchecked" : "bytes" });
          return this.ctx.unit;
        }
        const loadCall: BuiltinCallInfo = {
          kind: "simd_load",
          isMethod: true,
          simdLanes: shape.lanes,
          simdOver: shape.unchecked ? "bytes_unchecked" : "bytes",
        };
        if (shape.ext !== undefined) loadCall.simdExt = shape.ext;
        this.builtinCalls.set(expr, loadCall);
        // The typed reinterpret window: the family in the name is the
        // reinterpret's TARGET (the bytes are the operation's meaning), and
        // the answer is that family's own value.
        return this.ctx.simd(shape.lanes);
      }
    }
    if (isSlice(recvType)) {
      // The view's minimum surface: `len()` (the slice's own length), the
      // unchecked element hatch (`getUnchecked`/`setUnchecked`, skipping the
      // slice's own check and nothing else), and nothing else — element
      // access is the `s[i]` sugar and extension is a re-slice (`s[a..b]`).
      // A `Slice[byte]` read yields its byte; over Array[T] it yields T with
      // the ordinary element ownership (`a.get(i)`'s law).
      const elem = recvType.def.slice.elem;
      if (methodName === "len" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "slice_len", isMethod: true });
        return this.ctx.i32;
      }
      if (methodName === "getUnchecked" && expr.args.length === 1) {
        // The explicit escape hatch from the slice's own bounds checking:
        // same shape as `s[i]` without the view's check — the OWNER array's
        // header stays the truth about the region's life (documented
        // contract; the checker pins only the shape).
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Slice.getUnchecked index", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "slice_get_unchecked", isMethod: true, typeArgs: [elem] });
        return elem;
      }
      if (methodName === "setUnchecked" && expr.args.length === 2) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "Slice.setUnchecked index", expr.args[0]!);
        if (elem.kind === "prim" && elem.name === "byte") {
          // The write law is Bytes.set's own: an i32 stores its low eight
          // bits, a `byte` rides as the already-masked word.
          const vt = this.checkExpr(expr.args[1]!, this.ctx.i32);
          if (!typesEqual(vt, this.ctx.i32) && !typesEqual(vt, this.ctx.byte)) {
            this.unify(vt, this.ctx.i32, expr.args[1]!.span, "Slice.setUnchecked value", expr.args[1]!);
          }
        } else {
          const vt = this.checkExpr(expr.args[1]!, elem);
          this.unify(vt, elem, expr.args[1]!.span, "Slice.setUnchecked value");
        }
        this.builtinCalls.set(expr, { kind: "slice_set_unchecked", isMethod: true, typeArgs: [elem] });
        return this.ctx.unit;
      }
      // SIMD window load/store over a slice view: the ELEMENT index of an
      // element view selects the family's own window (4 elements for
      // f32x4/i32x4, 2 for f64x2/i64x2), the byte index of a `Slice[byte]`
      // a 16-byte window — every family's reinterprets included, the Bytes
      // twin's law — plus the byte view's extended loads. Bounds-checked
      // like element access with the window's width, against the view's own
      // length; the explicit Unchecked spellings skip the view's check and
      // nothing else (the owner array's header stays the truth about the
      // region's life).
      if (SIMD_SLICE_METHODS.has(methodName)) {
        if (this.simdGateFired(methodName, expr)) return { kind: "error" };
        const shape = SIMD_SLICE_METHODS.get(methodName)!;
        // The carrier law: an element view answers only its own element's
        // lane family (the extended loads are byte-view-only — they
        // reinterpret an 8-byte window, not the element's own window); a
        // byte view carries every family (the Bytes window's law — the 16
        // bytes reinterpret as any family's lanes).
        const wantElem = simdArrayElemOf(shape.lanes);
        const byteView = elem.kind === "prim" && elem.name === "byte";
        if (!byteView && (wantElem === undefined || !(elem.kind === "prim" && elem.name === wantElem))) {
          // The extended loads have no element family of their own — their
          // carrier is the byte view alone — so the message names just that
          // instead of spelling "Slice[byte] (and on Slice[byte], ...)".
          const carrierVoice =
            wantElem === undefined
              ? `SIMD method '${methodName}' is only defined on Slice[byte] (the byte view reinterprets every lane family), found '${typeName(recvType)}'`
              : `SIMD method '${methodName}' is only defined on Slice[${wantElem}] (and on Slice[byte], which reinterprets every lane family), found '${typeName(recvType)}'`;
          this.error(carrierVoice, expr.span, "E0225");
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        if (shape.ext !== undefined && !byteView) {
          this.error(
            `SIMD method '${methodName}' is only defined on Slice[byte] (the extended loads reinterpret an 8-byte window), found '${typeName(recvType)}'`,
            expr.span,
            "E0225",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        // Arity before indexing: parser recovery can hand over a call with
        // fewer arguments than the shape wants, and the window methods'
        // E0225 voice keeps the report graceful.
        const wantArgs = shape.store ? 2 : 1;
        if (expr.args.length !== wantArgs) {
          this.error(
            `SIMD method '${methodName}' expects ${wantArgs} argument(s), found ${expr.args.length}`,
            expr.span,
            "E0225",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        const idx = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(idx, this.ctx.i32, expr.args[0]!.span, `Slice.${methodName} index`, expr.args[0]!);
        if (shape.store) {
          const vt = this.checkExpr(expr.args[1]!, this.ctx.simd(shape.lanes));
          this.unify(vt, this.ctx.simd(shape.lanes), expr.args[1]!.span, `Slice.${methodName} value`);
          this.builtinCalls.set(expr, { kind: "simd_store", isMethod: true, simdLanes: shape.lanes, simdOver: shape.unchecked ? "slice_unchecked" : "slice", typeArgs: [elem] });
          return this.ctx.unit;
        }
        const sliceLoad: BuiltinCallInfo = {
          kind: "simd_load",
          isMethod: true,
          simdLanes: shape.lanes,
          simdOver: shape.unchecked ? "slice_unchecked" : "slice",
          typeArgs: [elem],
        };
        if (shape.ext !== undefined) sliceLoad.simdExt = shape.ext;
        this.builtinCalls.set(expr, sliceLoad);
        // The view's windows answer the family's own value, the array and
        // Bytes windows' law.
        return this.ctx.simd(shape.lanes);
      }
    }
    if (recvType.kind === "map") {
      if (methodName === "set" && expr.args.length === 2) {
        const kt = this.checkExpr(expr.args[0]!, recvType.key);
        this.unify(kt, recvType.key, expr.args[0]!.span, "Map.set key", expr.args[0]!);
        const vt = this.checkExpr(expr.args[1]!, recvType.val);
        this.unify(vt, recvType.val, expr.args[1]!.span, "Map.set value", expr.args[1]!);
        this.builtinCalls.set(expr, { kind: "map_set", isMethod: true, typeArgs: [recvType.key, recvType.val] });
        return this.ctx.unit;
      }
      if (methodName === "get" && expr.args.length === 1) {
        const kt = this.checkExpr(expr.args[0]!, recvType.key);
        this.unify(kt, recvType.key, expr.args[0]!.span, "Map.get key");
        const optType = this.ctx.getOrCreateOption(recvType.val);
        this.builtinCalls.set(expr, {
          kind: "map_get",
          isMethod: true,
          typeArgs: [recvType.key, recvType.val],
          optionType: optType,
        });
        return optType;
      }
      // getOr collapses the hand-rolled `m.get(k).unwrapOr(fb)` shape into
      // one call: the value at `key` when present, `fallback` otherwise. The
      // name rides Option/Result's `unwrapOr` voice — the `...Or` suffix is
      // this language's "or the fallback" law. The fallback is an ordinary
      // argument, so it is ALWAYS evaluated (rho has no lazy arguments; the
      // doc says so). The lowering is map_get's call plus unwrapOr's branch,
      // so the receiver keeps its value exactly like `get` does.
      if (methodName === "getOr" && expr.args.length === 2) {
        const kt = this.checkExpr(expr.args[0]!, recvType.key);
        this.unify(kt, recvType.key, expr.args[0]!.span, "Map.getOr key");
        const ft = this.checkExpr(expr.args[1]!, recvType.val);
        this.unify(ft, recvType.val, expr.args[1]!.span, "getOr fallback", expr.args[1]!);
        const optType = this.ctx.getOrCreateOption(recvType.val);
        this.builtinCalls.set(expr, {
          kind: "map_get_or",
          isMethod: true,
          typeArgs: [recvType.key, recvType.val],
          optionType: optType,
        });
        return recvType.val;
      }
      // getOrInit is the LAZY twin: the second argument is a `fn() -> V`
      // evaluated only on a miss. On a hit the stored value answers and the
      // closure never runs (a print or a counter inside it stays invisible);
      // on a miss its value is STORED under the key and answered, so the
      // next read — and every later one — sees it. The eager spelling
      // (`m.getOrInit(k, expensive())`) refuses at the argument: a value
      // that already exists is not a build step. The insertion makes the
      // call a mutator: the receiver must be a mutable place (E0212, the
      // same law `set` carries — the mutator table answers before this
      // dispatch).
      if (methodName === "getOrInit" && expr.args.length === 2) {
        const kt = this.checkExpr(expr.args[0]!, recvType.key);
        this.unify(kt, recvType.key, expr.args[0]!.span, "Map.getOrInit key");
        const buildExpected: RhoType = { kind: "fn", params: [], ret: recvType.val };
        const ft = this.checkExpr(expr.args[1]!, buildExpected);
        if (ft.kind !== "error") {
          if (ft.kind !== "fn" || ft.params.length !== 0) {
            this.error(
              `Map.getOrInit's second argument is a 'fn() -> ${typeName(recvType.val)}' evaluated only on a miss, found '${typeName(ft)}' — write the closure spelling ('fn() => …' or 'fn() -> V { … }'); the eager fallback is getOr's`,
              expr.args[1]!.span,
              "E0218",
            );
          } else {
            this.unify(ft.ret, recvType.val, expr.args[1]!.span, "getOrInit build", expr.args[1]!);
          }
        }
        this.builtinCalls.set(expr, {
          kind: "map_get_or_init",
          isMethod: true,
          typeArgs: [recvType.key, recvType.val],
          optionType: this.ctx.getOrCreateOption(recvType.val),
        });
        return recvType.val;
      }
      if (methodName === "has" && expr.args.length === 1) {
        const kt = this.checkExpr(expr.args[0]!, recvType.key);
        this.unify(kt, recvType.key, expr.args[0]!.span, "Map.has key");
        this.builtinCalls.set(expr, { kind: "map_has", isMethod: true, typeArgs: [recvType.key, recvType.val] });
        return this.ctx.bool;
      }
      if (methodName === "remove" && expr.args.length === 1) {
        const kt = this.checkExpr(expr.args[0]!, recvType.key);
        this.unify(kt, recvType.key, expr.args[0]!.span, "Map.remove key");
        this.builtinCalls.set(expr, { kind: "map_remove", isMethod: true, typeArgs: [recvType.key, recvType.val] });
        return this.ctx.bool;
      }
      if (methodName === "len" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "map_len", isMethod: true, typeArgs: [recvType.key, recvType.val] });
        return this.ctx.i32;
      }
      // keys()/values() materialize a snapshot array of the table's live
      // entries (slot order, i.e. hash-table order): iterating one is safe
      // even when the body mutates the map. A value-struct key has no
      // snapshot: the array's slots would have to hold the group, and the
      // collection-element law refuses that placement — iterate the table
      // itself instead (`for k in m` unboxes each entry's stored copy).
      if (methodName === "keys" && expr.args.length === 0) {
        if (isValueStruct(recvType.key)) {
          this.refuseValueStructPlacement(recvType.key, expr.span, "collection element");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "map_keys", isMethod: true, typeArgs: [recvType.key, recvType.val] });
        return { kind: "array", elem: recvType.key };
      }
      if (methodName === "values" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "map_values", isMethod: true, typeArgs: [recvType.key, recvType.val] });
        return { kind: "array", elem: recvType.val };
      }
    }
    if (recvType.kind === "set") {
      if (methodName === "add" && expr.args.length === 1) {
        const vt = this.checkExpr(expr.args[0]!, recvType.elem);
        this.unify(vt, recvType.elem, expr.args[0]!.span, "Set.add value", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "set_add", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.unit;
      }
      if (methodName === "has" && expr.args.length === 1) {
        const vt = this.checkExpr(expr.args[0]!, recvType.elem);
        this.unify(vt, recvType.elem, expr.args[0]!.span, "Set.has value");
        this.builtinCalls.set(expr, { kind: "set_has", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.bool;
      }
      if (methodName === "remove" && expr.args.length === 1) {
        const vt = this.checkExpr(expr.args[0]!, recvType.elem);
        this.unify(vt, recvType.elem, expr.args[0]!.span, "Set.remove value");
        this.builtinCalls.set(expr, { kind: "set_remove", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.bool;
      }
      if (methodName === "len" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "set_len", isMethod: true, typeArgs: [recvType.elem] });
        return this.ctx.i32;
      }
    }
    if (recvType.kind === "weak") {
      // The weak observer's whole method surface: upgrade() answers
      // Option[T] — Some of the object while its strong count is positive,
      // None once the last strong reference dropped (the observer itself
      // keeps its value: the read consumes nothing).
      if (methodName === "upgrade" && expr.args.length === 0) {
        const optType = this.ctx.getOrCreateOption(recvType.inner);
        this.builtinCalls.set(expr, {
          kind: "weak_upgrade",
          isMethod: true,
          typeArgs: [recvType.inner],
          optionType: optType,
        });
        return optType;
      }
    }
      if (recvType.kind === "prim" && recvType.name === "string") {
      if (methodName === "len" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "str_len", isMethod: true });
        return this.ctx.i32;
      }
      // byteLen() is len()'s own byte count under the byte-level spelling —
      // the pair the byte surface (byteAt / sliceBytes / charIndexAt) reads
      // its bounds against.
      if (methodName === "byteLen" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "str_len", isMethod: true });
        return this.ctx.i32;
      }
      // chars() materializes a snapshot Array[char] of the string's Unicode
      // scalar values (see `lowerFor` for the same law at loop entry).
      if (methodName === "chars" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "str_chars", isMethod: true });
        return { kind: "array", elem: this.ctx.char };
      }
      // charAt(i) takes a CHARACTER index (the positions chars() yields), not
      // a byte offset; out of range — negative or past the last character — is
      // None, never a trap.
      if (methodName === "charAt" && expr.args.length === 1) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "String.charAt index", expr.args[0]!);
        const optType = this.ctx.getOrCreateOption(this.ctx.char);
        this.builtinCalls.set(expr, { kind: "str_char_at", isMethod: true, optionType: optType });
        return optType;
      }
      if (methodName === "charsCount" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "str_chars_count", isMethod: true });
        return this.ctx.i32;
      }
      // byteAt(i) reads the ONE UTF-8 byte at the byte offset `i`; out of
      // range is a trap with the located kind-1 record (the element-access
      // law, not charAt's None).
      if (methodName === "byteAt" && expr.args.length === 1) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "String.byteAt index", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "str_byte_at", isMethod: true });
        return this.ctx.byte;
      }
      // sliceBytes(a, b) copies the byte window [a, b) verbatim into a fresh
      // string, validated at creation with the slice sugar's own law (the
      // all-signed bounds trap).
      if (methodName === "sliceBytes" && expr.args.length === 2) {
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, "String.sliceBytes start", expr.args[0]!);
        const bt = this.checkExpr(expr.args[1]!, this.ctx.i32);
        this.unify(bt, this.ctx.i32, expr.args[1]!.span, "String.sliceBytes end", expr.args[1]!);
        this.builtinCalls.set(expr, { kind: "str_slice_bytes", isMethod: true });
        return this.ctx.string;
      }
      // charIndexAt(b) maps a byte offset back to a character index; the
      // offset is bounds-checked inclusive (b == byteLen answers
      // charsCount()), and an offset inside a multi-byte scalar names the
      // scalar containing it.
      if (methodName === "charIndexAt" && expr.args.length === 1) {
        const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[0]!.span, "String.charIndexAt offset", expr.args[0]!);
        this.builtinCalls.set(expr, { kind: "str_char_index_at", isMethod: true });
        return this.ctx.i32;
      }
      // intoBytes() moves the string's UTF-8 bytes into a fresh exact-length
      // Bytes buffer and consumes the receiver (Rust's spelling: the string
      // is gone afterwards; the bytes were always well-formed UTF-8, so the
      // move is the whole story).
      if (methodName === "intoBytes" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "str_into_bytes", isMethod: true });
        return this.ctx.bytes;
      }
    }
    // The f32/f64 math intrinsics and bit casts. Each `float_math` method is
    // exactly one wasm instruction, so the checked semantics ARE the wasm
    // spec's: `sqrt` is correctly rounded IEEE square root; `abs` clears the
    // sign bit; `floor`/`ceil`/`trunc` round toward -inf/+inf/0 keeping
    // signed zeros; `nearest` rounds half-to-even (2.5 to 2, -0.5 to -0);
    // `min`/`max` propagate NaN when either side is NaN and order the zeros
    // by sign (min(+0,-0) = -0, max(+0,-0) = +0); `copysign(y)` is
    // |self|'s magnitude carrying y's sign bit. `toBits` reinterprets the
    // receiver's bits without conversion (f64 -> i64, f32 -> i32).
    // The 16-bit float storage types' conversion surface: no
    // arithmetic, no ordering — storage and conversion only. `toF32()` is
    // exact (a binary16 value is a binary32 value); `fromF32` is the
    // static twin rounding to nearest even; `toBits()`/`fromBits()` move
    // the 16-bit pattern as an i32/u16 word without conversion.
    if (recvType.kind === "prim" && (recvType.name === "f16" || recvType.name === "bf16")) {
      const bitsType = this.ctx.i32;
      if (methodName === "toF32" && expr.args.length === 0) {
        this.builtinCalls.set(expr, {
          kind: "half_to_f32",
          isMethod: true,
          argType: recvType,
          halfKind: recvType.name,
        });
        return this.ctx.f32;
      }
      if (methodName === "toBits" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "half_to_bits", isMethod: true, argType: recvType });
        return bitsType;
      }
    }

    if (recvType.kind === "prim" && (recvType.name === "f64" || recvType.name === "f32")) {
      const classOp = FLOAT_CLASS_OPS.get(methodName);
      if (classOp !== undefined) {
        if (expr.args.length !== 0) {
          this.error(
            `float method '${methodName}' expects 0 argument(s), found ${expr.args.length}`,
            expr.span,
            "E0225",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "float_class", isMethod: true, floatOp: classOp, argType: recvType });
        return this.ctx.bool;
      }
      if (FLOAT_MATH_OPS.has(methodName)) {
        const mathOp = methodName as FloatMathOp;
        const binary = mathOp === "min" || mathOp === "max" || mathOp === "copysign";
        if (expr.args.length !== (binary ? 1 : 0)) {
          this.error(
            `float method '${methodName}' expects ${binary ? 1 : 0} argument(s), found ${expr.args.length}`,
            expr.span,
            "E0225",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        if (binary) {
          const argType = this.checkExpr(expr.args[0]!, recvType);
          this.unify(argType, recvType, expr.args[0]!.span, `float method '${methodName}' argument`);
        }
        this.builtinCalls.set(expr, { kind: "float_math", isMethod: true, floatOp: mathOp, argType: recvType });
        return recvType;
      }
      if (methodName === "toBits" && expr.args.length === 0) {
        this.builtinCalls.set(expr, { kind: "float_to_bits", isMethod: true, argType: recvType });
        return recvType.name === "f64" ? this.ctx.i64 : this.ctx.i32;
      }
    }

    // The wide-integer method surface: checked arithmetic stays i32/i64 (its
    // branchless overflow tests read two's-complement signs; the unsigned
    // words' overflow law is the silent wrap, so a u32/u64 receiver carries
    // no checked_* row), while the bit intrinsics below it answer on the
    // unsigned words too — a u32/u64 receiver keeps its own type on both the
    // argument and the answer.
    if (
      recvType.kind === "prim" &&
      (recvType.name === "i32" || recvType.name === "i64" || recvType.name === "u32" || recvType.name === "u64")
    ) {
      if (recvType.name !== "u32" && recvType.name !== "u64" && CHECKED_ARITH_OPS.has(methodName)) {
        if (expr.args.length !== 1) {
          this.error(
            `checked method '${methodName}' expects 1 argument(s), found ${expr.args.length}`,
            expr.span,
            "E0225",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, recvType);
        this.unify(at, recvType, expr.args[0]!.span, `checked method '${methodName}' argument`);
        const optType = this.ctx.getOrCreateOption(recvType);
        this.builtinCalls.set(expr, {
          kind: "checked_arith",
          isMethod: true,
          arithOp: methodName.slice("checked_".length) as CheckedArithOp,
          argType: recvType,
          optionType: optType,
        });
        return optType;
      }
      // The bit intrinsics (INT_BIT_METHODS for the laws): same shape as
      // checked_arith — the receiver's width types the argument AND the
      // result, so a cross-width call is a type error, never a silent
      // widening. Every member is a pure bit computation that cannot fault.
      const bitShape = INT_BIT_METHODS.get(methodName);
      if (bitShape !== undefined) {
        if (expr.args.length !== bitShape.args) {
          this.error(
            `int method '${methodName}' expects ${bitShape.args} argument(s), found ${expr.args.length}`,
            expr.span,
            "E0225",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        if (bitShape.args === 1) {
          const at = this.checkExpr(expr.args[0]!, recvType);
          this.unify(at, recvType, expr.args[0]!.span, `int method '${methodName}' argument`);
        }
        this.builtinCalls.set(expr, { kind: "int_bits", isMethod: true, intOp: bitShape.op, argType: recvType });
        return recvType;
      }
    }

    // The SIMD surface (see SimdOp for the laws each name pins). Every method
    // is a compile-to-one-instruction intrinsic over v128 locals; the lane
    // index of an extract/replace must be a compile-time literal within the
    // family's lane count because the wasm instruction carries it as an
    // immediate, and the shuffle's sixteen indices must be literals 0..31.
    if (recvType.kind === "prim" && recvType.name === "v128") {
      // The bitcast bridges: `v.asF32x4()` and its five twins re-type the
      // raw value as a family value — no instruction, the same bits under
      // the typed surface's name. They are what lets the raw and typed SIMD
      // surfaces compose: a raw value feeds a typed call through the `as*()`
      // twins, and a family value answers the raw V128 back via `bits()` —
      // the raw surface's bit-level read of a family value. No instruction
      // exists for either: the lowering moves the value's local.
      const bridgeTo = BRIDGE_FAMILY_METHODS.get(methodName);
      if (bridgeTo !== undefined) {
        // The refusal names the op and the family together (the direction
        // the bridge re-types), not just the method spelling.
        if (this.simdGateFired(methodName, expr, `V128→${typeName(this.ctx.simd(bridgeTo))} bitcast bridge`)) {
          return { kind: "error" };
        }
        if (expr.args.length !== 0) {
          this.error(
            `SIMD bridge '${methodName}' expects 0 argument(s), found ${expr.args.length}`,
            expr.span,
            "E0225",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "simd_bridge", isMethod: true, simdBridge: bridgeTo });
        return this.ctx.simd(bridgeTo);
      }
      const shape = SIMD_V128_METHODS.get(methodName);
      if (shape !== undefined) {
        if (this.simdGateFired(methodName, expr)) return { kind: "error" };
        const { op, lanes, kind } = shape;
        const scalar = simdScalarTypeOf(lanes);
        const scalarCtx =
          scalar === "f32" ? this.ctx.f32 : scalar === "f64" ? this.ctx.f64 : scalar === "i64" ? this.ctx.i64 : this.ctx.i32;
        const wantArgs =
          kind === "replace" ? 2
            : kind === "select" ? 2
              : kind === "shuffle" ? 17
                : kind === "bin" || kind === "shift" ? 1
                  : kind === "extract" ? 1
                    : 0;
        if (expr.args.length !== wantArgs) {
          this.error(
            `SIMD method '${methodName}' expects ${wantArgs} argument(s), found ${expr.args.length}`,
            expr.span,
            "E0225",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        let lane: number | undefined = undefined;
        let shuffleLanes: number[] | undefined = undefined;
        if (kind === "bin") {
          const at = this.checkExpr(expr.args[0]!, this.ctx.v128);
          this.unify(at, this.ctx.v128, expr.args[0]!.span, `SIMD method '${methodName}' argument`);
        } else if (kind === "shift") {
          // The count is an i32 operand: the instruction wraps it modulo the
          // lane width exactly like the scalar shifts.
          const ct = this.checkExpr(expr.args[0]!, this.ctx.i32);
          this.unify(ct, this.ctx.i32, expr.args[0]!.span, `SIMD method '${methodName}' count`);
        } else if (kind === "select") {
          // bitselect: (a, b, mask) — receiver a, then b, then the mask.
          for (const argIndex of [0, 1]) {
            const at = this.checkExpr(expr.args[argIndex]!, this.ctx.v128);
            this.unify(at, this.ctx.v128, expr.args[argIndex]!.span, `SIMD method '${methodName}' argument`);
          }
        } else if (kind === "shuffle") {
          // The second operand comes first (the receiver is the first
          // source), then the sixteen indices: compile-time literals 0..31
          // (0..15 read the receiver's bytes, 16..31 the argument's); the
          // wasm instruction carries them as sixteen immediate bytes.
          shuffleLanes = shuffleLanesOf(expr.args);
          if (shuffleLanes === undefined) {
            this.error(
              `SIMD method '${methodName}' needs a V128 argument and then sixteen compile-time integer literals in 0..31`,
              expr.span,
              "E0225",
            );
          }
          const bt = this.checkExpr(expr.args[0]!, this.ctx.v128);
          this.unify(bt, this.ctx.v128, expr.args[0]!.span, `SIMD method '${methodName}' argument`);
          for (let ai = 1; ai < expr.args.length; ai++) {
            const a = expr.args[ai]!;
            const it = this.checkExpr(a, this.ctx.i32);
            this.unify(it, this.ctx.i32, a.span, "SIMD shuffle lane index");
          }
        } else if (kind === "extract") {
          // The lane comes first (it reads as the selector); the read
          // answers the family's scalar — signed or zero-extended on
          // i8x16/i16x8.
          lane = laneIndexOf(expr.args[0]!, lanes);
          if (lane === undefined) {
            const bound = simdLaneCount(lanes) - 1;
            this.error(
              `SIMD method '${methodName}' needs a compile-time lane index literal in 0..${bound} as its first argument`,
              expr.args[0]!.span,
              "E0225",
            );
          }
          const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
          this.unify(it, this.ctx.i32, expr.args[0]!.span, "SIMD lane index");
        } else if (kind === "replace") {
          lane = laneIndexOf(expr.args[0]!, lanes);
          if (lane === undefined) {
            const bound = simdLaneCount(lanes) - 1;
            this.error(
              `SIMD method '${methodName}' needs a compile-time lane index literal in 0..${bound} as its first argument`,
              expr.args[0]!.span,
              "E0225",
            );
          }
          const it = this.checkExpr(expr.args[0]!, this.ctx.i32);
          this.unify(it, this.ctx.i32, expr.args[0]!.span, "SIMD lane index");
          const vt = this.checkExpr(expr.args[1]!, scalarCtx);
          this.unify(vt, scalarCtx, expr.args[1]!.span, "SIMD lane value");
        }
        const call: BuiltinCallInfo = { kind: "simd", isMethod: true, simdOp: op, simdLanes: lanes };
        if ((kind === "extract" || kind === "replace") && lane !== undefined) call.simdLane = lane;
        if (shuffleLanes !== undefined) call.simdShuffleLanes = shuffleLanes;
        this.builtinCalls.set(expr, call);
        if (kind === "extract") return scalarCtx;
        return this.ctx.v128;
      }
    }

    // The typed SIMD surface: the same intrinsic shapes over the six
    // lane-typed primitives (F32x4, I32x4, ...). The receiver's TYPE carries
    // the family, so the methods lose the raw surface's family prefix
    // (`a.add(b)`, `a.lt(b)`, `a.lane(0)`) and every operand unifies against
    // the receiver's own family — the cross-family call the raw surface
    // silently reinterprets is here the ordinary type error, naming both
    // families. The lowering records the same `simdOp`/`simdLanes` pair the
    // raw spelling records: byte-identical instructions underneath. The
    // dispatch lives in its own method: this walk is the checker's deepest
    // recursion (the postfix chains), and the branch's locals must not widen
    // every frame on the chain.
    {
      const lanes = simdFamilyOf(recvType);
      if (lanes !== undefined) {
        // The bridge back: `v.bits()` answers the raw `V128` — pure typing,
        // the composition law's other direction. The refusal names the op
        // and the receiver's family together, the same voice the as* twins
        // carry.
        if (methodName === "bits") {
          if (this.simdGateFired(methodName, expr, `${typeName(recvType)}→V128 bitcast bridge`)) {
            return { kind: "error" };
          }
          if (expr.args.length !== 0) {
            this.error(
              `SIMD bridge 'bits' expects 0 argument(s), found ${expr.args.length}`,
              expr.span,
              "E0225",
            );
            for (const a of expr.args) this.checkExpr(a, undefined);
            return { kind: "error" };
          }
          this.builtinCalls.set(expr, { kind: "simd_bridge", isMethod: true });
          return this.ctx.v128;
        }
        const shape = SIMD_FAMILY_METHODS.get(lanes)?.get(methodName);
        if (shape !== undefined) {
          return this.checkSimdFamilyMethodCall(expr, methodName, recvType, lanes, shape);
        }
      }
    }

    // The splats: `(x).f32x4Splat()` on f32, `(x).i32x4Splat()` on i32, the
    // f64x2/i64x2 twins on f64/i64, and the narrow splats i16x8Splat()/
    // i8x16Splat() on i32 (the lane takes the scalar's low 16 / 8 bits) —
    // the scalar-to-vector constructors. There are no V128 literals or
    // patterns.
    if (
      recvType.kind === "prim" &&
      (recvType.name === "f32" || recvType.name === "i32" || recvType.name === "f64" || recvType.name === "i64") &&
      SIMD_SPLAT_METHODS.has(methodName)
    ) {
      if (this.simdGateFired(methodName, expr)) return { kind: "error" };
      const splat = SIMD_SPLAT_METHODS.get(methodName)!;
      if (splat.recv !== recvType.name) {
        this.error(
          `SIMD method '${methodName}' is not defined on '${typeName(recvType)}'; the ${splat.lanes} splat takes an ${splat.recv} receiver`,
          expr.span,
          "E0225",
        );
        return { kind: "error" };
      }
      if (expr.args.length !== 0) {
        this.error(
          `SIMD method '${methodName}' expects 0 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0225",
        );
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      this.builtinCalls.set(expr, { kind: "simd", isMethod: true, simdOp: splat.op, simdLanes: splat.lanes });
      return this.ctx.v128;
    }

    // A `dyn Trait` receiver: dispatch through the trait's method set. The
    // method must be declared by the trait itself; the static signature is
    // the trait's requirement signature (concrete by construction), and the
    // lowering loads the vtable slot and goes through call_indirect. A
    // `.clone()` on a trait object is refused before that dispatch with the
    // Clone law's own wording (the Clone mixin owns it) — unless the trait
    // itself declares a method of the name, which stays the ordinary
    // vtable surface.
    if (recvType.kind === "dyn" && methodName === "clone") {
      if (this.refuseDynClone(recvType, typeName(recvType), callee.fieldSpan, expr.args)) {
        return { kind: "error" };
      }
    }
    if (recvType.kind === "dyn") {
      return this.checkDynMethodCall(expr, callee, recvType);
    }

    // The builtin enums' own method surface: `o.isSome()`, `r.unwrapOr(fb)`,
    // `o.map(f)`, ... — the same vocabulary the two-arm match spelled, at the
    // call sites where a match was the only word. The receiver's def is the
    // interned Option[T] / Result[T, E]; the methods are resolved HERE (the
    // collection methods' path), so user impls cannot shadow them. `show` is
    // not part of that surface — the one name that falls through to the
    // impl path, because printing an Option/Result goes through its Show
    // impl (a user impl, or the compiler-provided printer).
    if (recvType.kind === "enum" && methodName !== "show") {
      const base = recvType.def.genericBase;
      const tArgs = recvType.def.typeArgs;
      if (base === "Option" && tArgs?.length === 1) {
        const handled = this.checkEnumMethodCall(expr, methodName, "Option", recvType, tArgs[0]!, undefined);
        if (handled !== undefined) return handled;
      }
      if (base === "Result" && tArgs?.length === 2) {
        const handled = this.checkEnumMethodCall(expr, methodName, "Result", recvType, tArgs[0]!, tArgs[1]!);
        if (handled !== undefined) return handled;
      }
      // A vocabulary miss falls on: the user impl surface below, then the
      // imported-unit sugar, then the plain no-method error.
    }

    // User-defined impl / trait method. A method with type parameters of
    // its own probes FIRST — the eager table caches the LAST
    // materialization of the name (one methods-table row per type), and a
    // second call binding different type arguments must resolve a fresh
    // instance, not the cached one.
    const tName = typeName(recvType);
    if (recvType.kind === "struct" || recvType.kind === "enum") {
      const template = this.findMethodTemplate(recvType, methodName, callee.fieldSpan);
      if (template !== undefined) {
        return this.materializeGenericMethodCall(expr, callee, recvType, template, expected);
      }
    }
    let sig = this.methods.get(tName)?.get(methodName);
    if (
      sig === undefined &&
      (recvType.kind === "struct" || recvType.kind === "enum")
    ) {
      // Methods of generic inherent impls materialize lazily per call site;
      // a generic trait impl method (`impl Shape for Box[T]`) materializes
      // the same way when no inherent method of the name exists.
      sig = this.instantiateGenericMethod(recvType, methodName, callee.fieldSpan);
      if (sig === undefined) {
        sig = this.instantiateGenericTraitMethod(recvType, methodName, callee.fieldSpan);
      }
      // The ext blocks last: an ext method joins the type's surface only
      // where the type's own misses (the ordinary method lookup's order).
      if (sig === undefined) {
        sig = this.instantiateExtMethod(recvType, methodName, callee.fieldSpan);
      }
    }
    if (sig === undefined) {
      // `v.show()` on a type with no user impl materializes the
      // compiler-provided printer on demand (the reachability set a print
      // site belongs to). Only struct/enum shapes carry one; every other
      // receiver stays on the no-method diagnostic below.
      if (
        methodName === "show" &&
        (recvType.kind === "struct" ||
          recvType.kind === "enum" ||
          recvType.kind === "array" ||
          recvType.kind === "map" ||
          recvType.kind === "set" ||
          recvType.kind === "bytes")
      ) {
        sig = this.ensureShowDefault(recvType, callee.fieldSpan);
      }
      // The same reachability law for the json tree: a `.toJson()` call on
      // a convertible shape materializes the compiler-provided impl of the
      // declared ToJson trait on demand. A user impl (or an inherent method
      // of the name) answered above; a shape the impl cannot exist for
      // (a Map/Set member whose order is the table's history, a weak, a
      // function value, a fixed array) is refused with the contract named.
      if (
        methodName === "toJson" &&
        (recvType.kind === "struct" ||
          recvType.kind === "enum" ||
          recvType.kind === "array" ||
          recvType.kind === "bytes")
      ) {
        sig = this.ensureToJsonDefault(recvType, callee.fieldSpan);
        if (sig === undefined) {
          const blocker = this.jsonBlocker(recvType, new Set());
          const prop = blocker !== undefined ? this.toJsonTraitInfo() : undefined;
          if (prop !== undefined) {
            this.error(
              `type '${tName}' has no compiler-provided ToJson impl: ${blocker} — write 'impl ${prop.name} for ${tName}' to spell the tree yourself`,
              callee.fieldSpan,
              "E0225",
            );
            for (const a of expr.args) this.checkExpr(a, undefined);
            return { kind: "error" };
          }
        }
      }
    }
    if (
      sig === undefined &&
      methodName === "clone"
      // `v.clone()` on a type with no user impl materializes the
      // compiler-provided deep copy on demand — the reachability law `show`
      // and `toJson` follow (the Clone mixin owns the resolution and the
      // refusals). `dyn` receivers never reach here: the dispatch above
      // answered.
    ) {
      const cloneSig = this.resolveCloneCall(recvType, tName, callee.fieldSpan, expr.args);
      if (cloneSig === undefined) return { kind: "error" };
      sig = cloneSig;
    }
    if (sig === undefined) {
      // A struct field holding a function value is callable through the
      // receiver: `record.handler(5)`.
      if (recvType.kind === "struct") {
        const field = recvType.def.fields.find((f) => f.name === methodName);
        if (field !== undefined && field.type.kind === "fn") {
          return this.checkFnValueCall(expr, field.type);
        }
      }
      // Last surface: an imported unit's free function of the name whose
      // first parameter takes the receiver (`s.contains(n)` as
      // `text.contains(s, n)`). Everything above had its chance; the sugar
      // is what a no-method call falls to, never what it loses to.
      const sugared = this.tryImportedUnitMethodSugar(expr, callee, recvType, tName, expected);
      if (sugared !== undefined) return sugared;
      // A miscounted call to a method the builtin surface DOES carry: the
      // no-method line below would lie — the method exists, the count is
      // what refuses — so the registry answers with the arity family's
      // own message first (the count reads builtins-doc's signatures).
      const arityRefusal = this.builtinArityRefusal(recvType, tName, methodName, expr.args.length);
      if (arityRefusal !== undefined) {
        this.error(arityRefusal, callee.fieldSpan, "E0225");
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      // The retired unsigned method family gets a pointed refusal, never the
      // bare no-method line: the view the call asks for IS expressible — as
      // the operator on the unsigned word type — and the error names that
      // spelling (u32 for the i32/byte-width words, u64 for the i64 ones).
      if (recvType.kind === "prim" && isIntLike(recvType)) {
        const retired = RETIRED_UNSIGNED_METHODS.get(methodName);
        if (retired !== undefined) {
          this.error(
            `type '${tName}' has no method '${methodName}' — the unsigned method family retired with the unsigned types: ${retired}`,
            callee.fieldSpan,
            "E0225",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
      }
      const droppedNote = this.cfgClause(`${tName}.${methodName}`);
      this.error(
        `type '${tName}' has no method '${methodName}'${droppedNote}${this.suggestMethodName(recvType, tName, methodName)}`,
        callee.fieldSpan,
        "E0225",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    // The stated #[requires] contract on the resolved method (E0300, the
    // same law a direct call lives by).
    this.requireCapabilities(sig.name, `${tName}.${methodName}`, callee.fieldSpan, sig);

    // Static-dispatch law for type parameters: inside a generic body, a method
    // call on a parameter declared with a bare type parameter (`s: T`) must be
    // provided by one of that parameter's trait bounds. The requirement has to
    // be written on the parameter list, not guessed from one instantiation.
    if (callee.object.kind === "IdentExpr") {
      const recvName = (callee.object as IdentExpr).name;
      const recvLocal = this.lookupLocal(recvName);
      const bounds = recvLocal !== undefined ? this.bareParamBoundsById.get(recvLocal.id) : undefined;
      if (bounds !== undefined) {
        const satisfied = sig.traitName !== undefined && bounds.traits.includes(sig.traitName);
        if (!satisfied) {
          if (sig.traitName !== undefined) {
            this.error(
              `type parameter '${bounds.typeParam}' has no bound requiring '${methodName}'; add ': ${sig.traitName}'`,
              callee.fieldSpan,
              "E0225",
            );
          } else {
            this.error(
              `type parameter '${bounds.typeParam}' has no bound providing '${methodName}'; a method on a type parameter must come from one of its trait bounds`,
              callee.fieldSpan,
              "E0225",
            );
          }
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        // A mut method through a bound: the bound's requirement must SPELL
        // the mutating receiver (the impl agreement law pins the pair), and
        // the receiver must be a mutable place — the same law every mut call
        // lives by, checked here in the bound's own voice. The per-site
        // record lands below with the other mut calls (the instance bodies
        // re-check and re-record against the concrete impl method).
        if (sig.mutSelf === true) {
          const placeError = this.mutReceiverPlaceError(callee.object, methodName);
          if (placeError !== undefined) {
            this.error(placeError.message, placeError.span ?? callee.fieldSpan, "E0212");
            return sig.returnType;
          }
        }
      }
    }

    // A method signature always carries `self` as params[0]; a signature with
    // no parameters at all can only come from a recovery-parsed declaration
    // (e.g. `fn area}self)`), so treat it as "expects nothing" rather than
    // letting -1 drive the loop bounds below.
    const expectedArgCount = Math.max(0, sig.params.length - 1);
    // Trailing defaults, the same call-site law a plain call lives by: the
    // omitted slots take fresh clones of the method declaration's default
    // expressions (the receiver already lowered as argument 0 — a default
    // never rides `self`), checked here as the call's own arguments and
    // recorded for the lowerer. Inherent methods only: trait requirements
    // and trait impls refuse defaults, so a bound call or a dyn receiver
    // never reads one.
    const methodDecl = this.fnDecls.get(sig.name);
    const methodRequired =
      methodDecl !== undefined && methodDecl.params.length === sig.params.length
        ? Math.max(0, Checker.requiredArgCount(methodDecl.params) - 1)
        : expectedArgCount;
    if (expr.args.length < methodRequired || expr.args.length > expectedArgCount) {
      this.error(
        sig.params.length === 0
          ? `method '${tName}.${methodName}' must take 'self' (its declaration carries no parameters)`
          : this.methodArityMessage(tName, methodName, sig, expectedArgCount, expr.args.length),
        expr.span,
        "E0225",
      );
    }
    const methodFillable =
      methodDecl !== undefined &&
      methodDecl.params.length === sig.params.length &&
      expr.args.length < expectedArgCount &&
      expr.args.length >= methodRequired;
    let methodFills: Expr[] | undefined;
    if (methodFillable) {
      methodFills = Checker.trailingDefaultFills(methodDecl.params, expr.args.length + 1);
      if (methodFills !== undefined) this.defaultArgs.set(expr, methodFills);
    }
    const allArgs = methodFills !== undefined ? [...expr.args, ...methodFills] : expr.args;
    const count = Math.min(allArgs.length, expectedArgCount);
    for (let i = 0; i < count; i++) {
      const param = sig.params[i + 1]!;
      const argType = this.checkExpr(allArgs[i]!, param.type);
      this.unify(argType, param.type, allArgs[i]!.span, `argument ${i + 1} of '${methodName}'`, allArgs[i]!);
    }
    for (let i = count; i < allArgs.length; i++) {
      this.checkExpr(allArgs[i]!, undefined);
    }

    // The mut call's place law: the receiver must be a mutable place — a
    // `let mut` binding or a field chain over one — because the callee writes
    // through the caller's object. Every other shape is refused with its own
    // carrier (E0211), and the mut-ness is recorded only when the place
    // holds, so the lowerer never borrows a receiver the checker refused.
    if (sig.mutSelf === true) {
      // The receiver's own carrier picks the place law: a value struct's or
      // inline enum's receiver rides the group ABI (the members are copied
      // in and the final members ride the extra results back out through
      // the place), every other receiver the borrowed pointer.
      const placeError = isValueStruct(recvType) || isInlineEnum(recvType)
        ? this.mutValueReceiverPlaceError(callee.object, methodName)
        : this.mutReceiverPlaceError(callee.object, methodName);
      if (placeError !== undefined) {
        this.error(placeError.message, placeError.span ?? callee.fieldSpan, "E0212");
        return sig.returnType;
      }
      this.mutMethodCalls.add(expr);
    }
    this.methodCalls.set(expr, sig.name);
    // The caller's half of the slice-return law: the receiver is
    // argument 0 (parameter 0 is always `self`), so the owner law reads it
    // exactly like a plain call's arguments.
    this.recordSliceCallResult(expr, sig, [callee.object, ...allArgs]);
    return sig.returnType;
  }

  /**
   * The method call's arity message. A method with trailing defaults accepts
   * a range of argument counts, so the message names the range and the
   * omission law instead of one expected count.
   */
  methodArityMessage(
    tName: string,
    methodName: string,
    sig: FnSignature,
    expectedArgCount: number,
    found: number,
  ): string {
    const decl = this.fnDecls.get(sig.name);
    const firstDefault =
      decl !== undefined && decl.params.length === sig.params.length
        ? decl.params.findIndex((p) => p.defaultValue !== undefined)
        : -1;
    if (firstDefault <= 0) {
      return `method '${tName}.${methodName}' expects ${expectedArgCount} argument(s), found ${found}`;
    }
    return `method '${tName}.${methodName}' expects between ${firstDefault - 1} and ${expectedArgCount} argument(s), found ${found} — the trailing parameters with '= expr' defaults may be omitted`;
  }

  /**
   * Method-call sugar over imported units: a call `recv.name(args)` the
   * receiver's own surface cannot answer resolves to an imported unit's free
   * function `name` whose first parameter takes the receiver —
   * `import "std/text"; s.contains(needle)` calls `text.contains(s,
   * needle)`. std is an ordinary dependency (`import "std/text";` routes
   * like any import), so every imported unit participates — there is no
   * `std/*` special case — and a root-file free fn never does (its bare name
   * is not reachable qualified, and a same-named root fn must never give a
   * receiver's dot-call a surprise meaning).
   *
   * Selection over the candidates:
   * - exactly one candidate takes the receiver plus the written arguments
   *   (its first parameter accepts the receiver under the same
   *   argument-acceptance law the overload machinery uses — equality, or a
   *   literal form that re-infers under the parameter): the call site is
   *   rewritten into the plain qualified call — the callee becomes the unit
   *   fn's mangled name and the receiver joins the argument list as argument
   *   1 — and the ordinary call machinery checks it. Plain, overload-set and
   *   generic calls all resolve through their existing paths, so literal
   *   adaptation, light-closure inference and per-instantiation bound
   *   re-checking are the qualified call's own; the sugar never forks that
   *   machinery. Only the module's surface names resolve (the import
   *   visibility law — see sugarCandidatesOnSurface).
   * - several candidates take the receiver: E0218 naming every candidate's
   *   signature — the qualified spelling is the disambiguator. The name
   *   existing on some unit but nothing taking the receiver keeps the
   *   no-method wording with the qualified-call hint; no unit offering the
   *   name answers undefined, the caller's own diagnostic standing. The
   *   call's type comes back when the site resolved (or an error type after
   *   a sugar diagnostic); undefined sends the caller to its own.
   */
  tryImportedUnitMethodSugar(
    expr: CallExpr,
    callee: FieldExpr,
    recvType: RhoType,
    tName: string,
    expected: RhoType | undefined,
  ): RhoType | undefined {
    const methodName = callee.field;
    // Imported-unit free functions of the name. A module's top-level names
    // reach the checker mangled (`unit.name`); the root file's stay bare,
    // so the `.` gate is the imported-unit law. The tables' other keys
    // never collide with it: generic instances (`unit.map__i32__...`),
    // impl methods (`Type__name`) and From bridges spell a `__`-suffixed
    // form, and any type spelling after a later `.` ends in brackets —
    // neither can equal a bare method name.
    const candidates: SugarCandidate[] = [];
    for (const [key, sig] of this.functions) {
      // An overload set's FIRST member keeps the set's plain name in this
      // table; the set entry below is that name's one candidate (member
      // choice is the set resolution's own law), so the plain arm skips it.
      if (
        !this.overloadSets.has(key) &&
        key.includes(".") &&
        key.slice(key.lastIndexOf(".") + 1) === methodName
      ) {
        candidates.push({ spelling: key, plain: sig });
      }
    }
    for (const [key, decl] of this.genericFns) {
      if (key.includes(".") && key.slice(key.lastIndexOf(".") + 1) === methodName) {
        candidates.push({ spelling: key, generic: decl });
      }
    }
    for (const [key, set] of this.overloadSets) {
      if (key.includes(".") && key.slice(key.lastIndexOf(".") + 1) === methodName) {
        candidates.push({ spelling: key, set });
      }
    }
    if (candidates.length === 0) return undefined;
    // The import boundary (E0251): only the module's surface names resolve —
    // the declaring module's own code exempt (its files read every name, the
    // same clause the qualified head's refusal carries).
    const surface = sugarCandidatesOnSurface(candidates, this.fnCtx?.modulePrefix ?? "");
    if (surface === undefined) return undefined;
    candidates.length = 0;
    candidates.push(...surface);

    // Participation. The receiver was checked once above; the delegated
    // call checks it again as argument 1, which must replay it exactly —
    // the replay-safe shapes only (the winner's first parameter is the type
    // the first check concluded, so every expectation-driven choice replays
    // identically; the per-node records are identity-keyed and idempotent).
    const arity = expr.args.length + 1;
    const sigAccepts = (sig: FnSignature): boolean =>
      sig.params.length === arity && this.overloadArgAccepts(callee.object, recvType, sig.params[0]!.type);
    const participating = this.replaySafeReceiver(callee.object)
      ? candidates.filter((c) =>
          c.plain !== undefined
            ? sigAccepts(c.plain)
            : c.set !== undefined
              ? c.set.members.some((m) => sigAccepts(m.sig))
              : this.genericFirstParamMayAccept(c.generic!, recvType, arity),
        )
      : [];

    if (participating.length === 1) {
      const win = participating[0]!;
      // The rewrite is the whole story downstream: the IR, the RC pass and
      // the emitter see the plain qualified call every hand-written one is.
      expr.callee = { kind: "IdentExpr", name: win.spelling, span: callee.fieldSpan };
      expr.args = [callee.object, ...expr.args];
      return this.checkCallExpr(expr, expected);
    }

    if (participating.length > 1) {
      const spellings = participating.map((c) => sugarCandidateSpelling(c)).join(" and ");
      this.error(
        `call to '${methodName}' is ambiguous between ${spellings}; the receiver's type has no method of the name and several imported units provide it — call one qualified: '${participating[0]!.spelling}(...)'`,
        callee.fieldSpan,
        "E0218",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }

    // The name lives on an imported unit but nothing took the receiver.
    // The no-method error keeps its wording and gains the qualified-call
    // hint — the fix the boundary implies (the qualified call reports the
    // real argument mismatch itself when one exists).
    const list = candidates.map((c) => `'${c.spelling}'`).join(", ");
    const recvSpelling = this.fieldPathSpelling(callee.object);
    const first = candidates[0]!.spelling;
    this.error(
      `type '${tName}' has no method '${methodName}' — ${list} ${
        candidates.length === 1 ? "is a free function of an imported unit" : "are free functions of imported units"
      }; call it qualified with the receiver first: '${first}(${recvSpelling}, ...)'`,
      callee.fieldSpan,
      "E0225",
      // The singular hint is the quick fix's shape: the rewrite reads the
      // qualified callee from `data` instead of parsing the message (the
      // plural hint stays data-free — an ambiguity is not a mechanical edit).
      candidates.length === 1
        ? { data: { fix: "qualified-call", callee: first, receiver: recvSpelling, method: methodName } }
        : undefined,
    );
    for (const a of expr.args) this.checkExpr(a, undefined);
    return { kind: "error" };
  }

  /**
   * Whether a generic unit fn can take the receiver as its first argument:
   * the arity must fit, and the first parameter must accept the type. The
   * acceptance probe runs the machinery's own binding rule — one
   * `inferFromArg` descent into a fresh bindings map — with any mismatch
   * report withdrawn: selection decides, it does not diagnose. The
   * delegated call re-runs the same descent with reporting, so the probe
   * cannot accept what the call would refuse. A first parameter the probe
   * cannot settle against the receiver (a fn-of-the-parameters shape, say)
   * leaves the candidate in, and the call's own inference — or its E0219 —
   * answers honestly.
   */
  genericFirstParamMayAccept(decl: FnDecl, recvType: RhoType, arity: number): boolean {
    if (decl.params.length !== arity) return false;
    const te = decl.params[0]!.type;
    if (te === undefined) return false;
    const names = decl.typeParams ?? [];
    if (!typeExprMentionsAny(te, names)) {
      const concrete = this.resolveTypeExpr(te);
      return concrete.kind !== "error" && typesEqual(concrete, recvType);
    }
    const before = this.diagnostics.length;
    const bindings = new Map<string, RhoType | undefined>(names.map((p) => [p, undefined]));
    this.inferFromArg(te, recvType, bindings, te.span, `receiver of '${decl.name}'`);
    const clean = this.diagnostics.length === before;
    this.diagnostics.length = before;
    return clean;
  }

  /**
   * Whether checking `recv` a second time replays it exactly: the shapes a
   * sugar receiver may take. Sugar resolution checks the receiver once for
   * selection (in `checkMethodCallExpr`) and the delegated call checks it
   * again as argument 1; the machinery's per-node records are identity-keyed
   * and idempotent on replay (`typeOf`, the call maps, capture recording —
   * `recordInto` dedups by binding), and the winner's first parameter is the
   * type the first check concluded, so every expectation-driven choice
   * replays identically. The replay hazards are the nodes whose check
   * MUTATES state it then reports against: a slice view's creation moves its
   * source binding (a replay would report the move against the sugar call's
   * own receiver), a method-value field read moves its receiver, `?` carries
   * early-return state, and the statement-shaped nodes (blocks, if/match,
   * struct literals) keep their effects out of the sugar by the same
   * conservatism. A call RESULT still sugars — its replay is the argument
   * checks' own idempotent replay — including when an argument is a closure
   * literal whose own check added no error (the closure's replay re-records
   * its captures; see the `ClosureExpr` case) — while a slice creation does
   * not (spell the qualified call; the hint names it).
   */
  replaySafeReceiver(recv: Expr): boolean {
    switch (recv.kind) {
      case "IdentExpr":
      case "PathExpr":
      case "IntLitExpr":
      case "FloatLitExpr":
      case "BoolLitExpr":
      case "CharLitExpr":
      case "StringLitExpr":
      case "UnitLitExpr":
        return true;
      case "FieldExpr":
        // A field read is pure; a METHOD VALUE read moved its receiver at
        // the first check and would report the move on the replay.
        return !this.methodValues.has(recv) && this.replaySafeReceiver(recv.object);
      case "IndexExpr":
        return this.replaySafeReceiver(recv.object) && this.replaySafeReceiver(recv.index);
      case "UnaryExpr":
        return this.replaySafeReceiver(recv.operand);
      case "BinaryExpr":
        return this.replaySafeReceiver(recv.left) && this.replaySafeReceiver(recv.right);
      case "CastExpr":
        return this.replaySafeReceiver(recv.expr);
      case "ClosureExpr":
        // A closure argument (light or typed) re-checks idempotently when its
        // own check added no ERROR — errors push unconditionally and a replay
        // would fire any of them a second time. Warnings never block the
        // replay: every warning a body can emit is one-per-site (the naming
        // and deprecation lints keyed their sites all along; the
        // discarded-if-value and unreachable-arm lints key theirs the same
        // way), so a body whose only mark is a style lint replays silently.
        // The other replay hazard, a capture MOVE of an outer binding, is
        // attributed to the closure itself (`LocalVar.movedBy`), so the
        // replayed capture takes the same-check path: no second error, and
        // the capture re-records into the replay's environment instead of
        // wiping the site's capture list. A dirty check keeps the qualified
        // spelling; the hint names it.
        {
          const site = this.closureSites.get(recv);
          return site !== undefined && site.errorDelta === 0;
        }
      case "InterpStringExpr":
        return recv.parts.every((p) => p.kind !== "expr" || this.replaySafeReceiver(p.expr));
      case "TupleExpr":
        return recv.elems.every((e) => this.replaySafeReceiver(e));
      case "ArrayLitExpr":
      case "SetLitExpr":
        return recv.elems.every((e) => this.replaySafeReceiver(e));
      case "MapLitExpr":
        return recv.entries.every(
          (e) => this.replaySafeReceiver(e.key) && this.replaySafeReceiver(e.value),
        );
      case "CallExpr":
        return this.replaySafeReceiver(recv.callee) && recv.args.every((a) => this.replaySafeReceiver(a));
      default:
        // SliceExpr, TryExpr, BlockExpr, IfExpr, MatchExpr,
        // StructLitExpr, ErrorExpr.
        return false;
    }
  }

  /**
   * The mut call's receiver check: the receiver must resolve to a PLACE —
   * a mutable root binding plus a path whose every step routes the write
   * back to the one heap slot the chain names. The legal steps: a field
   * step (a pointer hop into the same allocation), an index step over a
   * heap `Array` whose element is itself a heap object (the slot holds the
   * element's own pointer, so a write through it lands in the element), and
   * the array's bounds-checked element read spelled as a method call
   * (`items.get(i)` — the same read `items[i]` is, admitted under the same
   * element law). Everything else classifies into one of the refusal
   * carriers. Returns the diagnostic message with its span, or undefined
   * when the receiver is a legal mut place. The span is the DECLARATION
   * when the root is an immutable `let` binding — the message's fix
   * ("change its declaration") lives there, so the diagnostic points where
   * the edit goes; every other carrier keeps the call site. Shapes whose
   * own error already fired at the receiver read (`moved`, unassigned
   * deferred bindings) return undefined so the site keeps its one
   * diagnostic.
   */
  mutReceiverPlaceError(recv: Expr, methodName: string): { message: string; span?: Span } | undefined {
    const tempMessage = (what: string): string =>
      `receiver of a mut call must be a mutable place: ${what} is a fresh value whose only reference dies at the end of the statement, so the mutation would be silently lost — bind it first: 'let mut c = <receiver>; c.${methodName}();'`;
    const stepMessage = (what: string): string =>
      `receiver path of a mut call cannot go through ${what}: it hands the method a fresh owned copy, so the mutation would be silently lost — bind the step first ('let mut it = ...; it.${methodName}();'); the write lands in the object the collection still references`;

    // Walk the path to its root, judging each step's carrier on the way.
    let object: Expr = recv;
    while (true) {
      if (object.kind === "FieldExpr") {
        object = (object as FieldExpr).object;
        continue;
      }
      if (object.kind === "IndexExpr") {
        const index = object as IndexExpr;
        const objType = this.chainTypeOf(index.object);
        if (objType !== undefined && isSlice(objType)) {
          // A slice view's element read comes back by value (the view's
          // words are the region's coordinates, not a slot to route
          // through): the step has no place to borrow.
          return { message: stepMessage(`a slice view's element read ('s[i]')`) };
        }
        if (objType !== undefined && objType.kind === "array" && !isHeap(objType.elem)) {
          // A scalar or string element read is a fresh value: no heap slot
          // for the write to land in.
          return { message: stepMessage(`a scalar element read ('a[i]')`) };
        }
        object = index.object;
        continue;
      }
      if (object.kind === "CallExpr" && this.isArrayGetStep(object as CallExpr)) {
        object = ((object as CallExpr).callee as FieldExpr).object;
        continue;
      }
      break;
    }

    if (object.kind === "IdentExpr") {
      const name = (object as IdentExpr).name;
      const local = this.lookupLocal(name);
      if (local === undefined) {
        // A constant receiver: the read answers its static value, but the
        // mut method would write through the shared object the constant
        // names — the const law refuses the write.
        if (this.consts.has(name)) {
          return {
            message: `receiver of a mut call must be a mutable place: '${name}' is a constant — constants are not addressable for writing, and the method writes through the caller's object — bind it first ('let mut c = ${name}; c.${methodName}();')`,
          };
        }
        return undefined; // a type sugar or an already-reported name
      }
      if (local.moved) return undefined; // E0223 fired at the receiver read
      if (local.deferred && !this.assignedFlow.has(local.id)) return undefined; // E0209 fired at the read
      if (!local.mutable) {
        return {
          message: `receiver of a mut call must be a mutable place: '${name}' is immutable, and the method writes through the caller's object — ${this.mutableBindingHint(name, local)}`,
          ...(local.letStmt !== undefined ? { span: local.letStmt.nameSpan } : {}),
        };
      }
      return undefined;
    }
    if (object.kind === "CallExpr") {
      const call = object as CallExpr;
      // `arr.get(0).grow()` — a method-call STEP that is not the array's
      // element read is the element-read carrier; `make().grow()` — a plain
      // call result — is the temporary carrier. Both refuse; the wording
      // names each one.
      if (call.callee.kind === "FieldExpr") {
        return { message: stepMessage(`a receiver read through a method call`) };
      }
      return { message: tempMessage("a call result") };
    }
    // Every index step the walk met was already classified inside the loop
    // (slice and scalar-element carriers refuse there; the place-shaped ones
    // descended), so the remaining roots are literals and the like.
    return { message: tempMessage("the receiver expression") };
  }

  /**
   * Whether a call expression is the array's element read spelled as a
   * method — `items.get(i)` on a heap-`Array` receiver whose element is a
   * heap object: the one call step whose result is a place (the slot's own
   * pointer). The receiver type decides: the builtin surface is keyed on
   * the `Array` receiver kind, and a user method of the same name on
   * another type never rides this walk (its receiver would have to be an
   * array, and arrays expose no user-method surface).
   */
  isArrayGetStep(call: CallExpr): boolean {
    if (call.callee.kind !== "FieldExpr") return false;
    if ((call.callee as FieldExpr).field !== "get") return false;
    if (call.args.length !== 1) return false;
    const objType = this.chainTypeOf((call.callee as FieldExpr).object);
    return objType !== undefined && objType.kind === "array" && isHeap(objType.elem);
  }

  /**
   * The mut call's receiver check for a VALUE-STRUCT receiver: the group has
   * no pointer, so the write-back routes member-wise through the place. The
   * legal shapes: a mutable root binding of the value-struct type (or of a
   * fixed array of them), field steps over group bindings, literal-index
   * steps over fixed arrays, and — once the chain's head is a heap object —
   * any field path over that object's inline words. Everything else refuses
   * with the same voices the pointer-ABI law uses (the root laws identical —
   * the immutable-`let` refusal with its declaration span and the constant
   * root's no-place refusal with them; a step whose carrier hands back a
   * fresh value names the bind-first fix).
   */
  mutValueReceiverPlaceError(recv: Expr, methodName: string): { message: string; span?: Span } | undefined {
    const tempMessage = (what: string): string =>
      `receiver of a mut call must be a mutable place: ${what} is a fresh value whose only reference dies at the end of the statement, so the mutation would be silently lost — bind it first: 'let mut c = <receiver>; c.${methodName}();'`;
    const stepMessage = (what: string): string =>
      `receiver path of a mut call cannot go through ${what}: it hands the method a fresh copy of the members, so the mutation would be silently lost — bind the step first ('let mut it = ...; it.${methodName}();'); the write lands back in the place the binding still names`;

    let object: Expr = recv;
    while (true) {
      if (object.kind === "FieldExpr") {
        object = (object as FieldExpr).object;
        continue;
      }
      if (object.kind === "IndexExpr") {
        const index = object as IndexExpr;
        const objType = this.chainTypeOf(index.object);
        if (objType === undefined || !isFixArray(objType)) {
          return {
            message: stepMessage(
              objType !== undefined && isSlice(objType)
                ? `a slice view's element read ('s[i]')`
                : `an element read ('a[i]')`,
            ),
          };
        }
        object = index.object;
        continue;
      }
      break;
    }
    if (object.kind === "IdentExpr") {
      const name = (object as IdentExpr).name;
      const local = this.lookupLocal(name);
      if (local === undefined) {
        // A constant receiver rides the pointer-ABI law's root voice: the
        // read answers the constant's static value, and the write-back has
        // no place to land in — the const law refuses the write.
        if (this.consts.has(name)) {
          return {
            message: `receiver of a mut call must be a mutable place: '${name}' is a constant — constants are not addressable for writing, and the method writes through the caller's object — bind it first ('let mut c = ${name}; c.${methodName}();')`,
          };
        }
        return undefined; // a type sugar or an already-reported name
      }
      if (local.moved) return undefined; // E0223 fired at the receiver read
      if (local.deferred && !this.assignedFlow.has(local.id)) return undefined; // E0209 fired at the read
      if (!local.mutable) {
        return {
          message: `receiver of a mut call must be a mutable place: '${name}' is immutable, and the method writes through the caller's object — ${this.mutableBindingHint(name, local)}`,
          ...(local.letStmt !== undefined ? { span: local.letStmt.nameSpan } : {}),
        };
      }
      return undefined;
    }
    if (object.kind === "CallExpr") {
      return { message: tempMessage("a call result") };
    }
    return { message: tempMessage("the receiver expression") };
  }

  /**
   * The one mutability law's receiver check for builtin mutators: the write
   * goes through the binding, so the receiver's ROOT binding decides — a
   * `let` root refuses with the mut-self voice naming the method, a root
   * that is not a binding refuses as the lost-write temporary. Field and
   * index steps descend to the root (a builtin mutator takes the receiver
   * by value and writes through the shared object, so `grid[i].push(v)` is
   * a real write wherever the object lives — unlike the borrowed mut-self
   * receiver, which cannot ride an index step at all). The immutable-`let`
   * refusal's span is the DECLARATION (the message's fix lives there); the
   * lost-write temporary keeps the call site. Shapes whose own error already
   * fired at the receiver read (`moved`, unassigned deferred bindings)
   * return undefined so the site keeps its one diagnostic.
   */
  mutatorReceiverError(recv: Expr, methodName: string): { message: string; span?: Span } | undefined {
    let object: Expr = recv;
    while (object.kind === "FieldExpr" || object.kind === "IndexExpr") {
      object =
        object.kind === "FieldExpr"
          ? (object as FieldExpr).object
          : (object as IndexExpr).object;
    }
    if (object.kind !== "IdentExpr") {
      return {
        message: `receiver of a mut call must be a mutable place: the receiver is a fresh value whose only reference dies at the end of the statement, so '${methodName}' would write into a value nobody observes — bind it first: 'let mut c = <receiver>; c.${methodName}(...);'`,
      };
    }
    const name = (object as IdentExpr).name;
    const local = this.lookupLocal(name);
    if (local === undefined) {
      // A constant root: the mutator would write through the shared object
      // the constant names — the const law refuses the write.
      if (this.consts.has(name)) {
        return {
          message: `receiver of a mut call must be a mutable place: '${name}' is a constant — constants are not addressable for writing, and '${methodName}' writes through the caller's object — bind it first ('let mut c = ${name}; c.${methodName}();')`,
        };
      }
      return undefined; // a type sugar or an already-reported name
    }
    if (local.moved) return undefined; // E0223 fired at the receiver read
    if (local.deferred && !this.assignedFlow.has(local.id)) return undefined; // E0209 fired at the read
    if (!local.mutable) {
      return {
        message: `receiver of a mut call must be a mutable place: '${name}' is immutable, and '${methodName}' writes through the caller's object — ${this.mutableBindingHint(name, local)}`,
        ...(local.letStmt !== undefined ? { span: local.letStmt.nameSpan } : {}),
      };
    }
    return undefined;
  }

  /**
   * The fix clause for an immutable root binding, by binding kind: a `let`
   * changes its own declaration, a parameter declares `mut` on the header,
   * a `for` variable declares the loop binding `for mut`. The same voice
   * `immutableAssignHint` speaks for the whole-binding assignment law.
   */
  mutableBindingHint(name: string, local: LocalVar): string {
    if (local.letStmt !== undefined) return `change its declaration to 'let mut ${name}'`;
    if (local.isParameter === true) return `declare the parameter 'mut ${name}: ...' keeping its type`;
    return `declare the loop binding 'for mut ${name}'`;
  }

  /**
   * A method call on a `dyn Trait` receiver. The method must be part of the
   * trait's declared method set; arguments are checked against the trait's
   * requirement signature. Every `dyn Trait` type passed `resolveDynType`'s
   * object-safety guard (`canBeTraitObject`), so the signatures here are
   * concrete by construction — declarations cannot declare type parameters,
   * and a signature naming `Self` can never intern a DynType. The receiver
   * is consumed by the call exactly like a monomorphized method call's
   * receiver.
   */
  checkDynMethodCall(expr: CallExpr, callee: FieldExpr, recvType: DynType): RhoType {
    const traitDecl = this.traits.get(recvType.traitName);
    if (traitDecl === undefined) {
      this.error(`unknown trait '${recvType.traitName}'`, callee.fieldSpan, "E0225");
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    const methodIndex = traitDecl.methods.findIndex((m) => m.name === callee.field);
    const req = traitDecl.methods[methodIndex];
    if (req === undefined) {
      this.error(
        `trait '${recvType.traitName}' has no method '${callee.field}'`,
        callee.fieldSpan,
        "E0225",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    // Same recovery law as the static path above: a parameter-less
    // requirement signature means a recovery-parsed declaration, not a real
    // -1 argument expectation.
    const expectedArgCount = Math.max(0, req.params.length - 1);
    if (expr.args.length !== expectedArgCount) {
      this.error(
        req.params.length === 0
          ? `method '${recvType.traitName}.${req.name}' must take 'self' (its declaration carries no parameters)`
          : `method '${recvType.traitName}.${req.name}' expects ${expectedArgCount} argument(s), found ${expr.args.length}`,
        expr.span,
        "E0225",
      );
    }
    const paramTypes: RhoType[] = [];
    const count = Math.min(expr.args.length, expectedArgCount);
    for (let i = 0; i < count; i++) {
      const paramType = this.resolveTypeExpr(req.params[i + 1]!.type);
      paramTypes.push(paramType);
      const argType = this.checkExpr(expr.args[i]!, paramType);
      this.unify(argType, paramType, expr.args[i]!.span, `argument ${i + 1} of '${req.name}'`, expr.args[i]!);
    }
    for (let i = count; i < expr.args.length; i++) {
      this.checkExpr(expr.args[i]!, undefined);
    }
    // A mut requirement's borrowed dispatch keeps the box alive: the
    // receiver must be a mutable place (the same law every mut call lives
    // by — the mutation lands in the payload object the box still holds, so
    // a fresh temporary's box would die at the statement's end and the
    // mutation with it).
    // The boxed-result object form: a requirement answering the plain
    // `Self` gives the call the trait's own object type — the vtable entry's
    // thunk calls the impl method (which answers the concrete type) and
    // boxes the answer into a fresh `dyn Trait`.
    const boxesSelf = req.returnType?.kind === "NamedType" && req.returnType.name === "Self";
    const returnType = boxesSelf
      ? this.ctx.internDyn(recvType.traitName)
      : req.returnType
        ? this.resolveTypeExpr(req.returnType)
        : this.ctx.unit;
    let mutDispatch: boolean | undefined;
    if (req.params[0]?.mutSelf === true) {
      const placeError = this.mutReceiverPlaceError(callee.object, req.name);
      if (placeError !== undefined) {
        this.error(placeError.message, placeError.span ?? callee.fieldSpan, "E0212");
        return returnType;
      }
      mutDispatch = true;
    }
    this.dynMethodCalls.set(expr, {
      traitName: recvType.traitName,
      methodIndex,
      paramTypes,
      returnType,
      ...(mutDispatch !== undefined ? { mutDispatch } : {}),
      ...(boxesSelf ? { boxesSelf: true as const } : {}),
    });
    return returnType;
  }

  /**
   * One builtin method on an `Option[T]` / `Result[T, E]` receiver, resolved
   * on the same path the collection methods ride. The laws:
   * - `isSome`/`isNone`/`isOk`/`isErr` read the variant tag and answer bool;
   *   the receiver keeps its value.
   * - `unwrapOr(fallback)` answers the payload on the carrying variant and
   *   the fallback on the other — the fallback is checked against the
   *   payload's type, so a mismatch is a plain type error at the argument.
   * - `unwrap()` (Option only) answers the Some payload or traps: None ends
   *   the run with the kind-8 record — the fixed pool message "unwrap on
   *   None" and the call site as the reported position. The trapping law is
   *   the assert family's, not unwrapOr's: no Default exists for a heap
   *   payload, so the absent arm has nothing honest to answer and stops the
   *   program instead.
   * - `okOr(err)` (Option only) answers `Ok(v)` on the carrying variant and
   *   `Err(err)` on `None` — the Option-to-Result bridge that hands an
   *   absence to `?` in a Result-returning function. The argument becomes
   *   the error payload, so its own type is the answer's error type F, and
   *   the answer is `Result[T, F]`. Result has no okOr: its error payload
   *   is already there (mapErr re-renders it).
   * - `map(f)` / `mapErr(f)` / `andThen(f)` take ONE function value (a
   *   closure or a first-class fn) whose parameter is the payload (or, for
   *   mapErr, the error) type; the answer is the same enum shape over the
   *   function's return. andThen's return is itself the same builtin enum,
   *   so the function's return pins the answer's type exactly.
   * `unwrapOrDefault` is deliberately absent: rho has no `Default` law for
   * heap payloads (no null a heap slot may legally hold), so an honest
   * default does not exist for every T.
   *
   * Returns undefined for a vocabulary miss — `methodName` is none of the
   * builtin enum methods — so the caller's surfaces continue (user impl
   * methods, the imported-unit sugar, the plain no-method error). Every
   * diagnostic inside this function answers for itself and returns an error
   * type.
   */
  checkEnumMethodCall(
    expr: CallExpr,
    methodName: string,
    base: "Option" | "Result",
    recvEnum: EnumType,
    payloadType: RhoType,
    errType: RhoType | undefined,
  ): RhoType | undefined {
    const argError = (): { kind: "error" } => {
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    };
    const fieldSpan = expr.callee.kind === "FieldExpr" ? (expr.callee as FieldExpr).fieldSpan : expr.span;
    // Normalize the names that mean the same law on both enums.
    const presentTest = methodName === "isSome" || methodName === "isOk";
    const absentTest = methodName === "isNone" || methodName === "isErr";
    if (presentTest || absentTest) {
      if (expr.args.length !== 0) {
        this.error(
          `method '${methodName}' expects 0 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0225",
        );
        return argError();
      }
      this.builtinCalls.set(expr, {
        kind: "enum_method",
        isMethod: true,
        enumMethod: presentTest ? "isPresent" : "isAbsent",
      });
      return this.ctx.bool;
    }
    if (methodName === "unwrapOr") {
      if (expr.args.length !== 1) {
        this.error(
          `method 'unwrapOr' expects 1 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0225",
        );
        return argError();
      }
      const ft = this.checkExpr(expr.args[0]!, payloadType);
      this.unify(ft, payloadType, expr.args[0]!.span, `unwrapOr fallback (${base} payload)`, expr.args[0]!);
      this.builtinCalls.set(expr, { kind: "enum_method", isMethod: true, enumMethod: "unwrapOr" });
      return payloadType;
    }
    if (methodName === "unwrap") {
      // Option's trapping unwrap: Some(v) answers v, None traps with the
      // kind-8 record (the assertion family's shape — fixed pool message
      // "unwrap on None", the call site as the reported position). Method
      // form only — there is no bare fn overload — and Result has no unwrap:
      // its Err payload is arbitrary, so the trap could not name what it
      // abandons; unwrapOr/mapErr/isErr are Result's vocabulary.
      if (base !== "Option") {
        this.error(`type '${typeName(recvEnum)}' has no method 'unwrap'`, fieldSpan, "E0225");
        return argError();
      }
      if (expr.args.length !== 0) {
        this.error(
          `method 'unwrap' expects 0 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0225",
        );
        return argError();
      }
      this.builtinCalls.set(expr, { kind: "enum_method", isMethod: true, enumMethod: "unwrap" });
      return payloadType;
    }
    if (methodName === "okOr") {
      // Option's Option-to-Result bridge: Some(v) answers Ok(v), None
      // answers Err(err). The argument is an ordinary value evaluated
      // before the call (the same law unwrapOr's fallback keeps), and its
      // own type IS the answer's error type F — checked with no expected
      // type, so the inference pins F at the argument and the answer is
      // Result[T, F]. Method form only, Option only.
      if (base !== "Option") {
        this.error(`type '${typeName(recvEnum)}' has no method 'okOr'`, fieldSpan, "E0225");
        return argError();
      }
      if (expr.args.length !== 1) {
        this.error(
          `method 'okOr' expects 1 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0225",
        );
        return argError();
      }
      const et = this.checkExpr(expr.args[0]!, undefined);
      if (et.kind === "error") {
        // The argument already reported its own error; stop without a
        // second diagnosis.
        return { kind: "error" };
      }
      const resType = this.ctx.getOrCreateResult(payloadType, et);
      this.builtinCalls.set(expr, {
        kind: "enum_method",
        isMethod: true,
        enumMethod: "okOr",
        enumResultType: resType,
      });
      return resType;
    }
    if (methodName === "map" || methodName === "mapErr") {
      const isMapErr = methodName === "mapErr";
      if (isMapErr && base === "Option") {
        this.error(`type '${typeName(recvEnum)}' has no method 'mapErr'`, fieldSpan, "E0225");
        return argError();
      }
      if (expr.args.length !== 1) {
        this.error(
          `method '${methodName}' expects 1 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0225",
        );
        return argError();
      }
      const fromType = isMapErr ? errType! : payloadType;
      const ft = this.checkExpr(expr.args[0]!, this.lightClosureFnExpected(expr.args[0]!, [fromType]));
      if (ft.kind === "error") {
        // The function argument already reported (an error answer always
        // rides a diagnostic on the tape); the shape complaints below would
        // only re-report it against '<error>'.
        return { kind: "error" };
      }
      if (ft.kind !== "fn") {
        this.error(
          `method '${methodName}' takes a function '${typeName(fromType)} -> R' (a closure or a first-class fn), found '${typeName(ft)}'`,
          expr.args[0]!.span,
          "E0225",
        );
        return { kind: "error" };
      }
      if (ft.params.length !== 1) {
        this.error(
          `method '${methodName}' takes a one-parameter function, found ${ft.params.length} parameter(s)`,
          expr.args[0]!.span,
          "E0225",
        );
        return { kind: "error" };
      }
      this.unify(ft.params[0]!, fromType, expr.args[0]!.span, `${methodName}'s function parameter`);
      if (ft.ret.kind === "error") {
        // The function argument already reported its own error (an untyped
        // closure body that refused); the answer enum has no payload type to
        // name, so stop the call here without a second diagnosis.
        return { kind: "error" };
      }
      const resType = isMapErr
        ? this.ctx.getOrCreateResult(payloadType, ft.ret)
        : base === "Option"
          ? this.ctx.getOrCreateOption(ft.ret)
          : this.ctx.getOrCreateResult(ft.ret, errType!);
      this.builtinCalls.set(expr, {
        kind: "enum_method",
        isMethod: true,
        enumMethod: isMapErr ? "mapErr" : "map",
        enumFnType: ft,
        enumResultType: resType,
      });
      return resType;
    }
    if (methodName === "andThen") {
      if (expr.args.length !== 1) {
        this.error(
          `method 'andThen' expects 1 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0225",
        );
        return argError();
      }
      const ft = this.checkExpr(expr.args[0]!, this.lightClosureFnExpected(expr.args[0]!, [payloadType]));
      const wantRet = `${base}[U${base === "Result" ? ", E" : ""}]`;
      if (ft.kind === "error") {
        // The function argument already reported; stop without a re-report.
        return { kind: "error" };
      }
      if (ft.kind !== "fn" || ft.params.length !== 1) {
        this.error(
          `method 'andThen' takes a one-parameter function '${typeName(payloadType)} -> ${wantRet}', found '${typeName(ft)}'`,
          expr.args[0]!.span,
          "E0225",
        );
        return { kind: "error" };
      }
      this.unify(ft.params[0]!, payloadType, expr.args[0]!.span, "andThen's function parameter");
      if (ft.ret.kind === "error") {
        // The function argument already reported its own error; the answer
        // enum shape has no payload to name, so stop without a second one.
        return { kind: "error" };
      }
      if (
        ft.ret.kind !== "enum" ||
        ft.ret.def.genericBase !== base ||
        ft.ret.def.typeArgs?.length !== (base === "Option" ? 1 : 2)
      ) {
        this.error(
          `method 'andThen' takes a function returning ${wantRet}, found a function returning '${typeName(ft.ret)}'`,
          expr.args[0]!.span,
          "E0225",
        );
        return { kind: "error" };
      }
      this.builtinCalls.set(expr, {
        kind: "enum_method",
        isMethod: true,
        enumMethod: "andThen",
        enumFnType: ft,
        enumResultType: ft.ret,
      });
      return ft.ret;
    }
    // Vocabulary miss: not one of the builtin enum methods. Undefined sends
    // the caller on — the user impl surface, then the imported-unit sugar,
    // then the plain no-method error — the same order every other receiver
    // type walks, so a name an imported unit takes the receiver for still
    // resolves on an Option/Result.
    return undefined;
  }

  // -------------------------------------------------------------- //
  // The extern class doors. The resolution law is the language's
  // own: a member name may carry overloads at distinct arities, the call's
  // argument count picks the member, and a miss names the surface.

  /** The class whose handle type `type` is, or undefined. */
  externClassOfType(type: RhoType): ExternClassInfo | undefined {
    if (type.kind !== "handle") return undefined;
    return this.externClassIndex().get(type.def);
  }

  /**
   * The companion calls: `Element.new(args)` (the constructor — the host
   * builds the object and hands the module its handle) and
   * `Element.name(args)` (a static — no receiver). The arity law picks
   * among overloads; a miss names the class's own member list.
   */
  checkHandleCompanionCall(expr: CallExpr, callee: FieldExpr, cls: ExternClassInfo, expected: RhoType | undefined): RhoType {
    const wantConstructor = callee.field === "new";
    const candidates = cls.members.filter((m) =>
      wantConstructor ? m.kind === "constructor" : m.kind === "static" && m.name === callee.field,
    );
    if (candidates.length === 0) {
      const surface = cls.members
        .filter((m) => m.kind === "constructor" || m.kind === "static")
        .map((m) => (m.kind === "constructor" ? `new(${m.arity} arg${m.arity === 1 ? "" : "s"})` : `${m.name}(${m.arity})`))
        .join(", ");
      this.error(
        wantConstructor
          ? `class '${cls.name}' declares no constructor — its companion surface is: ${surface || "(none)"}`
          : `class '${cls.name}' has no static '${callee.field}' — its companion surface is: ${surface || "(none)"}`,
        callee.fieldSpan,
        "E0225",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    const member = candidates.find((m) => m.arity === expr.args.length);
    if (member === undefined) {
      const arities = [...new Set(candidates.map((m) => m.arity))].sort((a, b) => a - b).join(", ");
      this.error(
        `class '${cls.name}' member '${callee.field}' takes ${arities} argument(s), found ${expr.args.length} — overloads resolve by arity`,
        expr.span,
        "E0225",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    for (let i = 0; i < expr.args.length; i++) {
      const param = member.params[i]!;
      const argType = this.checkExpr(expr.args[i]!, param.type);
      this.unify(argType, param.type, expr.args[i]!.span, `argument ${i + 1} of '${cls.name}.${member.name}'`);
    }
    this.handleCalls.set(expr, member.mangled);
    if (expected !== undefined && expected.kind !== "error") {
      void expected;
    }
    return member.returnType;
  }

  /**
   * A method call on a handle receiver: the class's declared methods,
   * resolved by name and arity (the receiver is the first parameter, never
   * an argument). Recorded for the lowerer's extern path — the receiver
   * borrows, the arguments follow the free extern's law.
   */
  checkHandleMethodCall(expr: CallExpr, callee: FieldExpr, cls: ExternClassInfo, recvType: RhoType, expected: RhoType | undefined): RhoType {
    void recvType;
    void expected;
    // `.clone()` on a handle refuses with the capability law's own code
    // (E0304) before the surface walk — the Clone mixin owns the wording,
    // the handle law owns the code.
    if (callee.field === "clone" && expr.args.length === 0) {
      this.error(
        `cannot clone a value of type '${typeName(recvType)}' — an extern handle is a capability (E0304): the value names ONE host object (the host table releases its id when the last reference drops), so a copy would name it twice; pass the handle as-is, or copy the fields you need through the class's declared members`,
        callee.fieldSpan,
        "E0304",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    const candidates = cls.members.filter((m) => m.kind === "method" && m.name === callee.field);
    if (candidates.length === 0) {
      // A getter's name spelled as a call is the closest miss: name the
      // surface.
      const getter = cls.members.find((m) => m.kind === "getter" && m.name === callee.field);
      if (getter !== undefined) {
        this.error(
          `'${cls.name}.${callee.field}' is a getter — read it as a property ('el.${callee.field}'), not a call`,
          callee.fieldSpan,
          "E0225",
        );
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      const surface = cls.members
        .filter((m) => m.kind === "method" || m.kind === "getter" || m.kind === "setter")
        .map((m) => (m.kind === "getter" ? `${m.name} (get)` : m.kind === "setter" ? `${m.name} (set)` : `${m.name}(${m.arity})`))
        .join(", ");
      this.error(
        `type '${typeName(recvType)}' has no method '${callee.field}' — the declared surface is: ${surface || "(none)"}`,
        callee.fieldSpan,
        "E0225",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    const member = candidates.find((m) => m.arity === expr.args.length);
    if (member === undefined) {
      const arities = [...new Set(candidates.map((m) => m.arity))].sort((a, b) => a - b).join(", ");
      this.error(
        `class '${cls.name}' method '${callee.field}' takes ${arities} argument(s) beside the receiver, found ${expr.args.length} — overloads resolve by arity`,
        expr.span,
        "E0225",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    // The arguments check against the member's parameters (the receiver is
    // params[0], never an argument); a static's name here is the surface
    // miss above, so every candidate carries self first by construction.
    for (let i = 0; i < expr.args.length; i++) {
      const param = member.params[i + 1]!;
      const argType = this.checkExpr(expr.args[i]!, param.type);
      this.unify(argType, param.type, expr.args[i]!.span, `argument ${i + 1} of '${cls.name}.${member.name}'`);
    }
    this.handleCalls.set(expr, member.mangled);
    return member.returnType;
  }

  /**
   * A getter read on a handle receiver (`el.text`): the class's declared
   * getter, resolved by name, recorded for the lowerer's extern path (the
   * read lowers to the getter door with the receiver borrowed). A method
   * of the name reads its method-value refusal (the builtin voice); any
   * other name names the surface.
   */
  checkHandleGetter(expr: FieldExpr, recvType: RhoType): RhoType {
    // The builtin `dynamic` carries no property surface — every
    // read goes through `get`, and the refusal names it.
    if (recvType.kind === "handle" && recvType.def.dynamic === true) {
      this.error(
        `type 'dynamic' has no property '${expr.field}' — the value is held opaque; read through the surface ('d.get("${expr.field}")')`,
        expr.fieldSpan,
        "E0205",
      );
      return { kind: "error" };
    }
    const cls = this.externClassOfType(recvType);
    if (cls === undefined) return { kind: "error" };
    const getter = cls.members.find((m) => m.kind === "getter" && m.name === expr.field);
    if (getter !== undefined) {
      this.handlePropReads.set(expr, getter.mangled);
      return getter.returnType;
    }
    const method = cls.members.find((m) => m.kind === "method" && m.name === expr.field);
    if (method !== undefined) {
      this.error(
        `method values are not supported for extern class members: '${expr.field}' must be called, not referenced`,
        expr.fieldSpan,
        "E0225",
      );
      return { kind: "error" };
    }
    const surface = cls.members
      .filter((m) => m.kind !== "constructor" && m.kind !== "static")
      .map((m) => (m.kind === "getter" ? `${m.name} (get)` : m.kind === "setter" ? `${m.name} (set)` : `${m.name}(${m.arity})`))
      .join(", ");
    this.error(
      `type '${typeName(recvType)}' has no property '${expr.field}' — the declared surface is: ${surface || "(none)"}`,
      expr.fieldSpan,
      "E0205",
    );
    return { kind: "error" };
  }

  /**
   * A setter write (`el.text = v`): the class's declared setter for the
   * name, resolved and recorded for the lowerer (the write lowers to the
   * setter door — receiver borrowed, value moved). Only the plain `=`
   * writes: a compound form would read the property back, and a getter
   * door's answer is not a place.
   */
  checkHandleSetter(stmt: AssignStmt, recvType: RhoType): RhoType {
    const fieldTarget = stmt.target as FieldTarget;
    const cls = this.externClassOfType(recvType);
    if (cls === undefined) return this.ctx.unit;
    const setter = cls.members.find((m) => m.kind === "setter" && m.name === fieldTarget.field);
    if (setter === undefined) {
      const getter = cls.members.find((m) => m.kind === "getter" && m.name === fieldTarget.field);
      if (getter !== undefined) {
        this.error(
          `'${cls.name}.${fieldTarget.field}' declares no setter — the property is read-only (the getter '${getter.mangled}' answers reads only)`,
          fieldTarget.fieldSpan,
          "E0249",
        );
        this.checkExpr(stmt.value, undefined);
        return this.ctx.unit;
      }
      const surface = cls.members
        .filter((m) => m.kind !== "constructor" && m.kind !== "static")
        .map((m) => (m.kind === "getter" ? `${m.name} (get)` : m.kind === "setter" ? `${m.name} (set)` : `${m.name}(${m.arity})`))
        .join(", ");
      this.error(
        `type '${typeName(recvType)}' has no property '${fieldTarget.field}' to write — the declared surface is: ${surface || "(none)"}`,
        fieldTarget.fieldSpan,
        "E0205",
      );
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }
    if (stmt.op !== "=") {
      this.error(
        `cannot '${stmt.op}' a property of '${cls.name}': the setter door writes whole values — read the property into a local first, then write it back`,
        fieldTarget.fieldSpan,
        "E0249",
      );
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }
    // The written value is the setter door's second parameter (the
    // receiver rides first in the door's own signature).
    const param = setter.params[1]!;
    const valueType = this.checkExpr(stmt.value, param.type);
    this.unify(valueType, param.type, stmt.value.span, `assigning to property '${cls.name}.${fieldTarget.field}'`, stmt.value);
    this.handlePropWrites.set(stmt, setter.mangled);
    return this.ctx.unit;
  }

};
}
