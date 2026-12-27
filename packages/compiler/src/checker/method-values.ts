// The type checker, field expressions, method values and their receiver consumption.

import { Expr, FieldExpr, IdentExpr, RECOVERY_NAME } from "../ast.js";
import { Span } from "../span.js";
import { FnSignature, RhoType, isHeap, isInlineEnum, isSlice, isValueStruct, isVecValue, typeName } from "../types.js";
import { CaptureRecorder, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { BUILTIN_METHOD_NAMES, SLICE_METHOD_NAMES } from "./surfaces.js";

export function WithMethodValues<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  checkFieldExpr(expr: FieldExpr): RhoType {
    // Navigation into a frozen field chain runs under the guard: reading
    // `img.w` while a view over `img.data` lives is an observing read of the
    // same object, and the walk toward `img.data.len()` passes through
    // completions the parent context will judge.
    const objBlocked = this.frozenBlocks(expr.object);
    if (objBlocked !== undefined) this.frozenNavDepth++;
    const objectType = this.checkExpr(expr.object, undefined);
    if (objBlocked !== undefined) this.frozenNavDepth--;
    if (objectType.kind === "error") return objectType;
    // The parser's recovery placeholder for a missing field name: the
    // expectation's diagnostic already named the spot, so the resolution
    // stays silent — one report per root cause, and no user-facing message
    // ever quotes '<error>'.
    if (expr.field === RECOVERY_NAME) return { kind: "error" };
    // The whole-value law for a frozen path: outside navigation, completing
    // a path that is (or leads above) a live view's chain hands the region's
    // owning reference out of the field — `let xs = img.data;`, `f(img.data)`,
    // a comparison operand — and each could later rewrite or reallocate the
    // region under the view. The observing reads wrap themselves in the
    // guard (method receiver, index object, slice source), so this fires
    // exactly at the consumption shapes.
    if (this.frozenNavDepth === 0) {
      const blocked = this.frozenBlocks(expr);
      if (blocked !== undefined) {
        this.error(
          `cannot use '${this.fieldPathSpelling(expr)}': a slice view is live over this region — the owning reference cannot leave the field while the view lives; read it in place ('.len()', 'p[i]') or slice it ('p[a..b]')`,
          expr.span,
          "E0221",
        );
        return { kind: "error" };
      }
    }
    // A slice exposes no fields: its three words are the view's own
    // representation, not surface. The method spellings the view does carry
    // (`len`, `getUnchecked`, `setUnchecked`) report through the builtin
    // method-value error, exactly like `arr.push` alone does; everything
    // else names the actual surface.
    if (isSlice(objectType)) {
      if (SLICE_METHOD_NAMES.has(expr.field)) {
        this.error(
          `method values are not supported for built-in methods: '${expr.field}' must be called, not referenced; wrap it in a closure if you need a function value`,
          expr.fieldSpan,
          "E0230",
        );
      } else {
        this.error(
          `a slice exposes no fields: the view's surface is 's.len()', the element spellings 's[i]' / 's[i] = v', a re-slice 's[a..b]', and 'for v in s'`,
          expr.fieldSpan,
          "E0207",
        );
      }
      return { kind: "error" };
    }
    // A packed-struct view (`View[Vertex]`): the elem's fields ARE the
    // surface — a read compiles to a memory load at the field's packed
    // offset over the borrowed region. The view's own two words (the region
    // pointer, the offset) are the representation, not surface: a field
    // name outside the elem refuses with the view's own voice.
    if (objectType.kind === "struct" && objectType.def.view !== undefined) {
      const elem = objectType.def.view.elem;
      if (elem.kind !== "struct") return { kind: "error" };
      const field = elem.def.fields.find((f) => f.name === expr.field);
      if (field === undefined) {
        this.error(
          `a '${typeName(objectType)}' view exposes the '${typeName(elem)}' fields only${elem.def.fields.length > 0 ? ` (its fields are ${elem.def.fields.map((f) => `'${f.name}'`).join(", ")})` : ""} — the view's own words are the representation, never surface`,
          expr.fieldSpan,
          "E0221",
        );
        return { kind: "error" };
      }
      return field.type;
    }
    // Tuple element access: `t.0`, `t.1`. The parser only produces digit
    // field names here when the source wrote an integer literal, so a
    // non-numeric name on a tuple is always a user error.
    if (objectType.kind === "struct" && objectType.def.isTuple) {
      const def = objectType.def;
      const field = def.fields.find((f) => f.name === expr.field);
      if (field === undefined) {
        if (/^\d+$/.test(expr.field)) {
          this.error(
            `tuple '${typeName(objectType)}' has ${def.fields.length} field(s); index ${expr.field} is out of bounds`,
            expr.fieldSpan,
          );
        } else {
          this.error(
            `tuple '${typeName(objectType)}' has no field '${expr.field}' (fields are 't.0', 't.1', ...)`,
            expr.fieldSpan,
          );
        }
        return { kind: "error" };
      }
      return field.type;
    }
    // An extern handle's property read: the class's declared
    // getters — resolved and recorded for the lowerer's extern path.
    if (objectType.kind === "handle") {
      return this.checkHandleGetter(expr, objectType);
    }
    if (objectType.kind !== "struct") {
      // The SIMD vectors' builtin methods are not first-class either — same
      // law as the collections, keyed by the RECEIVER's type (the typed
      // surface's method names are bare words like `add`/`lane`, which must
      // never hijack a user method value of the same name).
      if (isVecValue(objectType) && this.isSimdMethodOfType(objectType, expr.field)) {
        this.error(
          `method values are not supported for built-in methods: '${expr.field}' must be called, not referenced; wrap it in a closure if you need a function value`,
          expr.fieldSpan,
          "E0230",
        );
        return { kind: "error" };
      }
      // A user impl method (inherent or trait) on a primitive, enum, array,
      // ... receiver becomes a method value over a by-value receiver copy.
      let sig = this.methods.get(typeName(objectType))?.get(expr.field);
      // A not-yet-materialized generic/ext method of an enum receiver takes
      // the value when the receiver's type binds it whole (no own
      // parameters); an own-parameter method refuses naming the call.
      if (sig === undefined && objectType.kind === "enum") {
        const materialized = this.materializeValueMethod(objectType, expr.field, expr.fieldSpan);
        if (materialized === null) return { kind: "error" };
        sig = materialized ?? undefined;
      }
      if (sig !== undefined) {
        return this.makeMethodValue(expr, objectType, sig);
      }
      // Builtin collection methods are not first-class: `arr.push` alone is an
      // error (they mutate their receiver in place, which a by-value capture
      // cannot express).
      if (BUILTIN_METHOD_NAMES.has(expr.field)) {
        this.error(
          `method values are not supported for built-in methods: '${expr.field}' must be called, not referenced; wrap it in a closure if you need a function value`,
          expr.fieldSpan,
          "E0230",
        );
        return { kind: "error" };
      }
      this.error(
        `cannot access field '${expr.field}' on non-struct type '${typeName(objectType)}'`,
        expr.fieldSpan,
      );
      return { kind: "error" };
    }
    // A future exposes no fields: the frame's words (`__state`, `__parent`,
    // `__result`) are the state machine's own representation, never surface.
    // The async value's surface is the await and the `cancelled(f)` read.
    if (objectType.def.future !== undefined) {
      this.error(
        `a future exposes no fields — the frame's words are the state machine's own: await it ('await f', or 'await f?' across a Result answer), or read its state with 'cancelled(f)'`,
        expr.fieldSpan,
        "E0207",
      );
      return { kind: "error" };
    }
    const field = objectType.def.fields.find((f) => f.name === expr.field);
    if (field === undefined) {
      let sig = this.methods.get(typeName(objectType))?.get(expr.field);
      if (sig === undefined) {
        const materialized = this.materializeValueMethod(objectType, expr.field, expr.fieldSpan);
        if (materialized === null) return { kind: "error" };
        sig = materialized ?? undefined;
      }
      if (sig !== undefined) {
        return this.makeMethodValue(expr, objectType, sig);
      }
      this.error(
        `struct '${objectType.def.name}' has no field '${expr.field}'${this.didYouMean(expr.field, objectType.def.fields.map((f) => f.name))}`,
        expr.fieldSpan,
      );
      return { kind: "error" };
    }
    return field.type;
  }

  /**
   * A method accessed as a value (`h.op` without calling it): a closure object
   * whose only capture is a BY-VALUE copy of the receiver, taken at the moment
   * the method value is created. A method value is a closure over a copy of
   * the receiver — rho has no references, so a method that mutates `self`
   * mutates only the copy inside the method value's environment.
   *
   * Heap receivers (string, struct, enum, array, ...) transfer ownership into
   * the environment: the original binding is moved and any later use of it is
   * the usual "moved into a closure" error. Value receivers are copied and the
   * original stays usable.
   */
  makeMethodValue(expr: FieldExpr, recvType: RhoType, sig: FnSignature): RhoType {
    // A mut method's value form is a closure over the PLACE: the receiver
    // root must be a mutable `let mut` binding, whose capture is the shared
    // cell (the ordinary let-mut capture law — noteLocalUse boxed it when
    // the object expression checked). Calling the value later reads the
    // cell as a borrowed view and dispatches the mut method through it, so
    // every mutation lands in the cell the binding still names — the same
    // rooting law a mut call lives by. Every other receiver shape refuses:
    // a place whose root is not a binding (the fresh value dies), an
    // immutable root, and a value-struct receiver (the group has no cell to
    // capture — the closure over its members' copy would lose the write).
    if (sig.mutSelf === true) {
      if (isValueStruct(recvType) || isInlineEnum(recvType)) {
        this.error(
          `a method value of a mut method needs a heap receiver: '${expr.field}' mutates 'mut self', and a group receiver's members have no cell to capture — a closure over the members' copy would lose the write — call '${expr.field}' directly on the 'let mut' binding instead`,
          expr.fieldSpan,
          "E0216",
        );
        return { kind: "error" };
      }
      const rootName = expr.object.kind === "IdentExpr" ? (expr.object as IdentExpr).name : undefined;
      const root = rootName !== undefined ? this.lookupLocal(rootName) : undefined;
      if (root === undefined || root.moved) {
        this.error(
          `receiver of a mut method value must be a mutable place: the receiver's root is not a binding, so the mutation would be silently lost — bind it first: 'let mut c = <receiver>;' and take '${expr.field}' from the binding`,
          expr.fieldSpan,
          "E0216",
        );
        return { kind: "error" };
      }
      if (!root.mutable) {
        this.error(
          `receiver of a mut method value must be a mutable place: '${rootName}' is immutable, and '${expr.field}' writes through the receiver — ${this.mutableBindingHint(rootName!, root)}`,
          expr.fieldSpan,
          "E0216",
        );
        return { kind: "error" };
      }
      if (root.letStmt === undefined) {
        this.error(
          `receiver of a mut method value must be a mutable place: '${rootName}' is a parameter, and a closure cannot hold a parameter's cell — bind it first: 'let mut c = ${rootName};' and take '${expr.field}' from the binding`,
          expr.fieldSpan,
          "E0216",
        );
        return { kind: "error" };
      }
      // Root the value at the shared cell: boxing the binding converts it
      // to the `let mut` capture form (idempotent — a method value created
      // inside a closure body was already boxed by the capture), so the
      // lowerer stores the binding in a cell and the method value's env
      // holds that cell. Nothing moves, and the binding stays fully usable.
      this.boxBinding(root);
      const fnType = this.ctx.internFn(
        sig.params.slice(1).map((p) => p.type),
        sig.returnType,
      );
      // Taking a method as a value is a use of it (the stated #[requires]
      // contract, E0300 — the same law a call lives by).
      this.requireCapabilities(sig.name, sig.name, expr.span, sig, "use of method");
      this.methodValues.set(expr, { fnName: sig.name, fnType, recvType, mut: true });
      return fnType;
    }
    this.consumeMethodValueReceiver(expr.object, recvType);
    // The method value's function type is the method's signature without the
    // receiver; calling it dispatches to a hoisted body that reads the receiver
    // from the env and forwards to the mangled impl method.
    const fnType = this.ctx.internFn(
      sig.params.slice(1).map((p) => p.type),
      sig.returnType,
    );
    // Taking a method as a value is a use of it (the stated #[requires]
    // contract, E0300 — the same law a call lives by).
    this.requireCapabilities(sig.name, sig.name, expr.span, sig, "use of method");
    this.methodValues.set(expr, { fnName: sig.name, fnType, recvType });
    return fnType;
  }

  /**
   * Materialize a not-yet-instantiated generic or ext method for a method
   * VALUE site (`v.first` without a call). The receiver's type must bind
   * the whole signature: a method with type parameters of its own has
   * nothing to infer them from here, and refuses naming the call spelling
   * (a null answer — the diagnostic already reported). A plain miss answers
   * undefined and the field walk's own error stands.
   */
  materializeValueMethod(
    recvType: RhoType,
    methodName: string,
    span: Span,
  ): FnSignature | null | undefined {
    if (recvType.kind !== "struct" && recvType.kind !== "enum") return undefined;
    const template = this.findMethodTemplate(recvType, methodName, span);
    if (template !== undefined) {
      this.error(
        `method '${methodName}' declares its own type parameters, so it has no value form until they are named — call it ('recv.${methodName}[${template.ownParams.join(", ")}](...)') or bind it at a call site`,
        span,
        "E0226",
      );
      return null;
    }
    return (
      this.instantiateGenericMethod(recvType, methodName, span) ??
      this.instantiateExtMethod(recvType, methodName, span)
    );
  }

  /**
   * Apply the by-value receiver law to the object expression of a method
   * value: heap-typed local receivers are moved (with the same diagnostics as
   * closure captures), value receivers are copied, and a receiver that an
   * enclosing closure already captured sources from that environment.
   */
  consumeMethodValueReceiver(object: Expr, recvType: RhoType): void {
    if (object.kind !== "IdentExpr") return; // evaluated at creation; nothing to invalidate
    const name = object.name;
    const binding = this.lookupLocal(name);
    if (binding === undefined) return; // a function/type name or an error already reported
    // A slice view never rides a method value's env (E0221): the closure
    // object may outlive the owner's scope, so the captured view would
    // dangle. An INLINE GROUP receiver (a value struct, or an inline enum)
    // rides the env — the group-capture layout packs
    // the member words into the capture span, and a non-heap receiver
    // copies member-wise below (the value-receiver law, no move, no RC).
    if (isSlice(recvType)) {
      this.refuseSlicePlacement(recvType, object.span, "closure capture");
      return;
    }

    // checkExpr(expr.object) already ran noteLocalUse: captures are recorded,
    // aggregates captured by an enclosing closure are already marked moved,
    // and `let mut` bindings are boxed. What remains is the same-frame law.
    const capturedByChain = this.captureRecorders.some((r) => r.baseDepth > binding.scopeIndex);
    if (capturedByChain) {
      // An enclosing closure already holds the value; the method value's env
      // takes a fresh reference from that environment, so nothing moves.
      if (binding.boxed && isHeap(recvType)) {
        this.error(
          `cannot move '${name}' into a method value: '${name}' is a mutable capture held in a shared cell`,
          object.span,
          "E0229",
        );
      }
      return;
    }

    if (binding.moved) {
      this.error(
        `cannot use '${name}': it was moved into a closure and is no longer usable here`,
        object.span,
        "E0229",
      );
      return;
    }

    if (binding.boxed) {
      if (isHeap(recvType)) {
        this.error(
          `cannot move '${name}' into a method value: '${name}' is a mutable capture held in a shared cell`,
          object.span,
          "E0229",
        );
        return;
      }
      // A value-typed receiver reads a copy out of the cell; nothing moves.
      return;
    }

    if (isHeap(recvType)) {
      binding.moved = true;
      if (this.loopScopes.length > 0 && binding.scopeIndex < Math.max(...this.loopScopes)) {
        this.error(
          `cannot move '${name}' into a method value inside a loop; '${name}' is declared outside the loop body and would be read again after being moved`,
          object.span,
          "E0229",
        );
      }
    }
  }

};
}
