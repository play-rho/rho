// The type checker, index and slice expressions, frozen field paths and their call results.

import {
  ArrayLitExpr,
  AssignStmt,
  BinaryExpr,
  CallExpr,
  Expr,
  FieldExpr,
  IdentExpr,
  IndexExpr,
  IndexTarget,
  IntLitExpr,
  PathExpr,
  RangeExpr,
  SliceExpr,
  TypeExpr,
} from "../ast.js";
import { Span, mergeSpans } from "../span.js";
import {
  EnumType,
  FIX_INDEX_SWITCH_MAX,
  FnSignature,
  PrimType,
  RhoType,
  StructType,
  fieldAt,
  isFixArray,
  isSlice,
  typeName,
} from "../types.js";
import { COMPOUND_BINARY_OP } from "./trait-decls.js";
import { CaptureRecorder, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { deepCloneAst } from "./mono-helpers.js";
import { looksLikeTypeName } from "./names.js";

/**
 * The object kinds whose index surface is the compiler's own: each takes ONE
 * expression per bracket, so a component list on any of them refuses with the
 * one-index law named (the overload surface is an `impl Index` type's own).
 */
const BUILTIN_INDEX_KINDS: ReadonlySet<string> = new Set(["array", "bytes", "slice"]);

export function WithIndexing<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * The packed-struct view creation — `Vertex.view(bytes, byteOffset)` (the
   * zero-copy view). The callee names a `#[repr(packed)]` struct
   * and its `view` static; the arguments are the Bytes the view borrows and
   * the view's byte offset. The laws, per the slice view's family (E0221,
   * the borrowing-view code):
   *
   * - The SOURCE is a named `Bytes` binding — the same owner law the slice
   *   creation runs. A call result, an index result or a literal has no
   *   owner this scope protects, and is refused naming the binding cure. A
   *   binding captured by an enclosing closure or boxed (`let mut` shared
   *   with a closure) refuses the same way, and a binding declared outside
   *   the loop body refuses inside one (the move law's iteration half).
   * - THE MOVE: the binding keeps its owned reference (rc-insert still sees
   *   an ordinary owned slot dropped once at scope end) but every later use
   *   of the name is refused — until the view's scope ends, when the
   *   slice's scope-end un-move restores it. The silence is what makes the
   *   view honest: no write, no replacement, no second root view can run
   *   under the window.
   * - The offset unifies to i32 and is checked at RUNTIME (the creation
   *   lowers a bounds compare against the bytes length — the offset may be
   *   computed), so `hdr.view(bytes, k * 12)` is an ordinary form.
   * - The ANSWER is the two-word `View[S]` group; field reads and writes on
   *   it compile to the elem's packed offsets over the borrowed region.
   */
  tryCheckPackedViewCreation(expr: CallExpr, head: string, member: string): RhoType | undefined {
    if (member !== "view") return undefined;
    const headType = this.ctx.lookup(head);
    if (headType === undefined || headType.kind !== "struct" || headType.def.packed !== true) return undefined;
    const structType = headType as StructType;
    if (expr.args.length !== 2) {
      this.error(
        `'${head}.view' takes the Bytes it borrows and the byte offset — ${head}.view(hdr, 0); the view reads and writes the struct's fields at their packed offsets over that region`,
        expr.callee.span,
        "E0221",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    // The offset first, in written order: it may read the source binding
    // (`v.view(hdr, hdr.len() - 12)`), and the move below silences the name
    // only for uses after the view is built.
    const offType = this.checkExpr(expr.args[1]!, this.ctx.i32);
    if (offType.kind !== "error") {
      this.unify(offType, this.ctx.i32, expr.args[1]!.span, "view byte offset", expr.args[1]!);
    }
    const src = expr.args[0]!;
    if (src.kind !== "IdentExpr") {
      this.error(
        `'${head}.view' borrows a named Bytes binding — the view holds no reference of its own, so the region needs an owner this scope protects; bind the bytes first ('let hdr = Bytes...;') and view the binding`,
        src.span,
        "E0221",
      );
      this.checkExpr(src, undefined);
      return { kind: "error" };
    }
    const srcType = this.checkExpr(src, undefined);
    if (srcType.kind === "error") return srcType;
    const binding = this.lookupLocal(src.name);
    if (binding === undefined || binding.type.kind !== "bytes") {
      this.error(
        `'${head}.view' borrows a Bytes binding, and '${src.name}' is ${binding === undefined ? "no local binding here" : `a '${typeName(binding.type)}'`} — a view over raw bytes takes 'Bytes'; the packed struct's fields read and write the region's bytes in place`,
        src.span,
        "E0221",
      );
      return { kind: "error" };
    }
    if (binding.moved) {
      return { kind: "error" };
    }
    if (binding.boxed) {
      this.error(
        `cannot view '${src.name}' while a closure shares it: a mutably captured binding lives in a heap cell no one scope owns — take an owning snapshot first: 'let snap = ${src.name};' and view 'snap'`,
        src.span,
        "E0221",
      );
      return { kind: "error" };
    }
    const captured = this.captureRecorders.some((r) => r.baseDepth > binding.scopeIndex);
    if (captured) {
      this.error(
        `cannot view '${src.name}' here: the view would borrow a binding a closure captures — the view needs an owner this scope protects; take an owning snapshot first: 'let snap = ${src.name};' and view 'snap'`,
        src.span,
        "E0221",
      );
      return { kind: "error" };
    }
    if (this.loopScopes.length > 0 && binding.scopeIndex < Math.max(...this.loopScopes)) {
      this.error(
        `cannot view '${src.name}' inside a loop; '${src.name}' is declared outside the loop body and would be read again after being moved — make one root view before the loop and copy it per iteration (a view is two words, freely copied)`,
        src.span,
        "E0221",
      );
      return { kind: "error" };
    }
    // The move: the slice law's own mechanism, verbatim — the silence ends
    // at the creating scope's pop, and the binding keeps its owned
    // reference so the reference count cannot reach zero under the view.
    binding.moved = true;
    binding.movedKind = "slice";
    const undoFrame = this.frozenUndo[this.frozenUndo.length - 1];
    if (undoFrame !== undefined) {
      const undo = (): void => {
        if (!binding.moved || binding.movedKind !== "slice") return;
        binding.moved = false;
        delete binding.movedKind;
        delete binding.movedBy;
        this.sliceMoveHolds.delete(binding.id);
      };
      undoFrame.push(undo);
      this.sliceMoveHolds.set(binding.id, { scope: this.scope.length - 1, undo });
    }
    const viewType = this.ctx.packedViewType(structType);
    this.viewCreations.set(expr, viewType);
    return viewType;
  }

  /**
   * The compile-time value of an index expression when it IS a plain integer
   * literal (suffix included — `a[1i32]` is still the literal 1); undefined
   * for everything else. The E0220 law keys on this: a fixed array has no
   * runtime indexing, so only a literal names an element.
   */
  literalIndexValue(expr: Expr): number | undefined {
    if (expr.kind !== "IntLitExpr") return undefined;
    const v = expr.value;
    return v >= Number.MIN_SAFE_INTEGER && v <= Number.MAX_SAFE_INTEGER ? Number(v) : undefined;
  }

  /**
   * The runtime-index path a fixed-array receiver can serve, or undefined
   * when the site refuses (E0220). Two shapes carry a runtime index:
   *
   * - `"memory"`: the receiver is a field path rooted at a binding whose
   *   every hop is a heap-struct field and whose final field is this fixed
   *   array — the members live in the heap object's own bytes, so the access
   *   addresses by arithmetic (`rho_fix_getg`/`rho_fix_setg`) at any length.
   *   `fieldPathInfo`'s walk is the law: it refuses value-struct and
   *   fixed-array hops, so the root cannot be a group value, and it demands
   *   a named binding (a call result or a literal has no place).
   * - `"switch"`: the receiver is a group of wasm locals and the length is
   *   small enough for the member dispatch to stay compact
   *   (FIX_INDEX_SWITCH_MAX) — the read or write is one index `switch` over
   *   the members, the out-of-range index taking the trap fallback. The
   *   shape needs no place at all: a call result, a literal-indexed element,
   *   a copied-out field all dispatch the same way.
   *
   * Everything else — a longer local group, above all — refuses: the check
   * names the by-index `for` loop, the heap-object route and `toArray()`.
   */
  fixArrayRuntimeIndexPath(
    object: Expr,
    fa: { elem: RhoType; n: number },
  ): "switch" | "memory" | undefined {
    if (this.fieldPathInfo(object) !== undefined) return "memory";
    if (fa.n <= FIX_INDEX_SWITCH_MAX) return "switch";
    return undefined;
  }

  /**
   * An indexed read `a[i]`: exact sugar over the receiver's element read.
   * `Array[T]` reads `a.get(i)` (bounds-checked, element type T) and `Bytes`
   * reads `b.get(i)` (bounds-checked, byte as i32) — identical shape, identical
   * diagnostics and identical out-of-bounds trap span, because the lowering
   * reuses the very same builtin call. Any other receiver is rejected with the
   * accessor to write instead.
   */
  checkIndexExpr(expr: IndexExpr): RhoType {
    // `id[i32]` with no call after the brackets: the brackets may be the
    // generic function's explicit type arguments naming the instantiation
    // to take as a value. The parser cannot tell this from an index (both
    // spell `[expr]`), so the checker decides by resolution: the object
    // names a generic function, the single bracket entry names no binding
    // but resolves as a type — the typed fn reference. Anything else falls
    // through to the ordinary index laws below. The typed reference is a
    // SINGLE-entry surface: a list is the index list, whatever the entries
    // spell.
    if (expr.indices.length === 1) {
      const typedRef = this.tryTypedFnReference(expr);
      if (typedRef !== undefined) return typedRef;
    }
    // The index read is one of the observing reads a slice view's root still
    // allows (`b[i]` on the moved-from binding): the guard wraps only the
    // object's use check, and only here — index WRITES flow through
    // `checkAssignStmt`, which refuses them under a live view like every
    // other mutation.
    const objLocal = expr.object.kind === "IdentExpr" ? this.lookupLocal(expr.object.name) : undefined;
    const readGuard = objLocal !== undefined && objLocal.moved && objLocal.movedKind === "slice";
    if (readGuard) this.sliceOwnerReadDepth++;
    // The index read is also the observing read a frozen field path keeps
    // (`img.data[i]` under a live view over the same region): the guard
    // wraps the object's use check; the parent context (this read) has
    // already decided the shape is observation.
    const objFrozen = this.frozenBlocks(expr.object);
    if (objFrozen !== undefined) this.frozenNavDepth++;
    const objectType = this.checkExpr(expr.object, undefined);
    if (objFrozen !== undefined) this.frozenNavDepth--;
    if (readGuard) this.sliceOwnerReadDepth--;
    if (objectType.kind === "error") {
      for (const idx of expr.indices) this.checkExpr(idx, undefined);
      this.maybeTypeArgsHint(expr);
      return objectType;
    }
    // The list law on the builtin surfaces: the compiler's own index surface
    // takes ONE expression per bracket — a component list is the `impl Index`
    // overload surface (the user path below), and a nested read chains the
    // brackets (`grid[i][j]`). The dense numeric array's per-axis surface is
    // the numeric design's own; nothing here answers a list for a built-in.
    if (expr.indices.length > 1 && (isFixArray(objectType) || BUILTIN_INDEX_KINDS.has(objectType.kind))) {
      const noun =
        isFixArray(objectType)
          ? "a fixed array"
          : objectType.kind === "array"
            ? "an Array"
            : objectType.kind === "bytes"
              ? "a Bytes buffer"
              : "a slice view";
      this.error(
        `${noun} takes one index per bracket — write 'a[i]'; a nested read chains the brackets ('grid[i][j]'), and a comma list is the impl-Index overload surface`,
        expr.span,
      );
      for (const idx of expr.indices) this.checkExpr(idx, undefined);
      return { kind: "error" };
    }
    const index = expr.indices[0]!;
    // Fixed-array indexing: a compile-time integer literal in 0..N reads the
    // member directly (the static path — no check, no dispatch); an
    // out-of-range literal is a TYPE error (there is nothing for a runtime
    // check to do on a constant the compiler already knows); a non-literal
    // index is the RUNTIME path — the element read dispatches on the index
    // and anything outside 0..N-1 traps (the bounds record the site names).
    // The runtime path needs the receiver's storage to serve it: a group of
    // wasm locals dispatches member-wise while the length is small enough
    // for the switch to stay compact (FIX_INDEX_SWITCH_MAX), and a
    // memory-backed receiver (a fixed-array field of a heap object) addresses
    // by arithmetic at any length. A long group-valued receiver refuses with
    // the honest workarounds.
    if (isFixArray(objectType)) {
      const fa = objectType.def.fixArray!;
      const literal = this.literalIndexValue(index);
      if (literal !== undefined) {
        if (literal < 0 || literal >= fa.n) {
          this.error(
            `fixed-array index ${literal} is out of range for '[${typeName(fa.elem)}; ${fa.n}]': valid indexes are 0..${fa.n - 1}, and the check is a compile-time law (E0220) — a literal the compiler can already judge never reaches a runtime trap`,
            index.span,
            "E0220",
          );
          this.checkExpr(index, this.ctx.i32);
          return fa.elem;
        }
        // The static member path: the index never dispatches, but it is
        // still a checked i32 expression — the record the comptime
        // evaluator reads, and the law the runtime-index branch keeps.
        const lit = this.checkExpr(index, this.ctx.i32);
        this.unify(lit, this.ctx.i32, index.span, "Fixed-array index", index);
        return fa.elem;
      }
      if (this.fixArrayRuntimeIndexPath(expr.object, fa) === undefined) {
        this.error(
          `a runtime index on '[${typeName(fa.elem)}; ${fa.n}]' needs a receiver the compiler can address: a fixed-array field of a heap object ('box.data[i]') addresses by bounds check and arithmetic at any length, and a group of locals dispatches member-wise up to ${FIX_INDEX_SWITCH_MAX} elements — this receiver is a longer local group, so iterate it with 'for v in arr', move the data under a heap object, or copy it to a heap array with 'arr.toArray()'`,
          index.span,
          "E0220",
        );
        return fa.elem;
      }
      const it = this.checkExpr(index, this.ctx.i32);
      if (this.refuseRangeIndexComponent(it, index, "a fixed array")) return { kind: "error" };
      this.unify(it, this.ctx.i32, index.span, "Fixed-array index", index);
      this.indexSites.set(expr, {
        kind: "fix_get",
        isMethod: true,
        typeArgs: [fa.elem],
        fixPath: this.fixArrayRuntimeIndexPath(expr.object, fa) as "memory" | "switch",
      });
      return fa.elem;
    }
    if (objectType.kind === "array") {
      const it = this.checkExpr(index, this.ctx.i32);
      if (this.refuseRangeIndexComponent(it, index, "an Array")) return { kind: "error" };
      this.unify(it, this.ctx.i32, index.span, "Array index", index);
      this.indexSites.set(expr, { kind: "array_get", isMethod: true, typeArgs: [objectType.elem] });
      return objectType.elem;
    }
    if (objectType.kind === "bytes") {
      const it = this.checkExpr(index, this.ctx.i32);
      if (this.refuseRangeIndexComponent(it, index, "a Bytes buffer")) return { kind: "error" };
      this.unify(it, this.ctx.i32, index.span, "Bytes index", index);
      this.indexSites.set(expr, { kind: "bytes_get", isMethod: true });
      // The index read answers `byte` like `get` and `for b in bytes` (the
      // element law — one element type across every read surface).
      return this.ctx.byte;
    }
    if (isSlice(objectType)) {
      // The view's own element check (0 <= i < s.len, the kind-1 record) is
      // the lowering's business; here the element type and the index law.
      // A `Slice[byte]` (over Bytes) yields its byte, like `for` over the
      // buffer does; a slice over Array[T] yields T (heap elements read as
      // fresh owning references through the owner, exactly like `a[i]`).
      const it = this.checkExpr(index, this.ctx.i32);
      if (this.refuseRangeIndexComponent(it, index, "a slice view")) return { kind: "error" };
      this.unify(it, this.ctx.i32, index.span, "Slice index", index);
      this.indexSites.set(expr, { kind: "slice_get", isMethod: true, typeArgs: [objectType.def.slice.elem] });
      return objectType.def.slice.elem;
    }
    // A user type's index read: the `Index` trait's `get` requirement,
    // dispatched exactly like the written `t.get(i)` call — the site lowers
    // as the same mangled method call, the associated `Item` rides the
    // materialized signature's return type, and every law (arity, the
    // observing-read context) runs through the ordinary method path. A list
    // (two or more components) carries the components as the call's
    // arguments in written order — no index array and no tuple is built —
    // and resolves over the impl's `get` overloads by the ordinary overload
    // rules, inside the same method-call check. Tuples stay out: no impl can
    // name one, so their read keeps the plain refusal.
    if (
      (objectType.kind === "struct" && objectType.def.isTuple !== true) ||
      objectType.kind === "enum" ||
      objectType.kind === "prim"
    ) {
      const getSig = this.resolveIndexMethod(objectType, "get", index.span);
      if (getSig !== undefined) {
        return this.checkUserIndexCall(expr, getSig, objectType);
      }
    }
    const listNote =
      expr.indices.length > 1
        ? "a bracket list is the impl-Index overload surface, and this type has no `Index` impl taking it; "
        : "";
    const hint =
      objectType.kind === "map"
        ? "use m.get(k), which answers Option[V]"
        : objectType.kind === "set"
          ? "sets have no positions; use s.has(v)"
          : objectType.kind === "prim" && objectType.name === "string"
            ? "use for..in to walk characters, s.charAt(i) for one character, or s.byteAt(i) for one byte"
            : (objectType.kind === "prim" ||
                (objectType.kind === "struct" && objectType.def.isTuple !== true) ||
                objectType.kind === "enum")
              ? `write 'impl Index for ${typeName(objectType)}' with 'fn get(self, i: i32) -> Item' to index it`
              : "only Array[T] and Bytes values can be indexed";
    this.error(`cannot index a value of type '${typeName(objectType)}'; ${listNote}${hint}`, expr.object.span);
    for (const idx of expr.indices) this.checkExpr(idx, undefined);
    this.maybeTypeArgsHint(expr);
    return { kind: "error" };
  }

  /**
   * The typed fn reference: `id[i32]` (or `mod.id[i32]`) where the object
   * names a generic function and the single bracket entry resolves as a
   * type. The instantiation materializes like a call's (bounds re-checked),
   * and the site records the fn value — the instance's zero-capture closure
   * object. `undefined` answers "not this shape"; the caller's index laws
   * take over unchanged.
   */
  tryTypedFnReference(expr: IndexExpr): RhoType | undefined {
    const obj = expr.object;
    let name: string | undefined;
    if (obj.kind === "IdentExpr") {
      name = obj.name;
      if (this.lookupLocal(name) !== undefined) return undefined;
    } else if (obj.kind === "PathExpr") {
      name = obj.segments.join(".");
      if (this.lookupLocal(obj.segments[0]!) !== undefined) return undefined;
    } else {
      return undefined;
    }
    if (name === undefined || !this.genericFns.has(name)) return undefined;
    const decl = this.genericFns.get(name)!;
    if (decl.typeParams === undefined || decl.typeParams.length !== 1) return undefined;
    const index = expr.indices[0]!;
    if (index.kind !== "IdentExpr" && index.kind !== "PathExpr") return undefined;
    const te: TypeExpr =
      index.kind === "IdentExpr"
        ? { kind: "NamedType", name: index.name, typeArgs: [], span: index.span }
        : { kind: "NamedType", name: index.segments.join("."), typeArgs: [], span: index.span };
    // The entry must be a real type and name no binding: probe with the
    // diagnostics rolled back, so a wrong spelling keeps the ordinary index
    // error as the one report.
    const before = this.diagnostics.length;
    const resolved = this.resolveTypeExpr(te);
    if (resolved.kind === "error" || this.diagnostics.length > before) {
      this.diagnostics.length = before;
      return undefined;
    }
    const bindings = new Map<string, RhoType>([[decl.typeParams[0]!, resolved]]);
    const beforeBounds = this.diagnostics.length;
    this.checkBoundsSatisfied(decl.typeParamBounds, bindings, expr.span, name);
    if (this.diagnostics.length > beforeBounds) return { kind: "error" };
    const sig = this.instantiateGenericFn(decl, bindings, this.instanceDepth + 1);
    const fnType = this.ctx.internFn(sig.params.map((p) => p.type), sig.returnType);
    this.fnValues.set(expr, { fnName: sig.name, fnType });
    return fnType;
  }

  /**
   * A bracket the reader may have meant as explicit type arguments: the index
   * expression names something type-shaped (`x[i32]` on a scalar). The typed
   * call surface is real now (`f[T](...)`), but it needs the call's `(` right
   * after the list — this bracket is an index, and the object is not even
   * indexable — so the hint names where type arguments actually go without
   * claiming the shape in front of us is one.
   */
  maybeTypeArgsHint(expr: IndexExpr): void {
    if (expr.indices.length !== 1) return;
    const index = expr.indices[0]!;
    if (index.kind !== "IdentExpr" || !looksLikeTypeName(index.name)) return;
    const callee = expr.object.kind === "IdentExpr" ? expr.object.name : "the call";
    this.error(
      `if '${index.name}' is meant as an explicit type argument: it belongs on a generic call — '${callee}[${index.name}](...)' — not on this index`,
      index.span,
      "E0226",
    );
  }

  /**
   * The bracket component that is a range VALUE, over a builtin index
   * carrier (the record's range law, the slice-position row): the borrowing
   * view takes the two-bound spelling alone — its bounds are the spelling's
   * own expressions, step 1 and exclusive by grammar — and a range value's
   * step and inclusivity are runtime words no builtin slice serves. The
   * component refuses naming the cures: the two-bound spelling (open ends
   * included) for the view, a `for` walk over the range for the stepped or
   * reversed visit, and the impl-Index overload surface for a bracket that
   * answers a range value. False when the component checked to anything
   * else (the ordinary index law continues) or to an error (the component's
   * own report already stands).
   */
  refuseRangeIndexComponent(it: RhoType, index: Expr, carrier: string): boolean {
    if (it.kind === "error" || !this.isRangeType(it)) return false;
    this.error(
      `a range value does not take a builtin index reading on ${carrier} — the borrowing view is the two-bound spelling ('xs[start..end]', the open ends 'xs[..end]', 'xs[start..]', 'xs[..]' included), a stepped or reversed walk spells 'for v in <the range>' over the indices, and a bracket that answers a range value is the impl-Index overload surface ('fn get(self, r: Range) -> Item')`,
      index.span,
      "E0221",
    );
    return true;
  }

  /**
   * The `Index` impl's required `get`/`set` member for a receiver,
   * materialized exactly the way `t.get(i)`/`t.set(i, v)` would resolve it:
   * the concrete impl registers its mangled methods in the type's method
   * table, and a generic trait impl template (`impl[X] Index for Grid[X]`)
   * materializes per receiver through the trait path. This is the OVERLOAD
   * SET's primary — the trait's required member, which keeps its own law
   * (`get` answers `Item`, never an `Option`, and traps out of range) — and
   * the further `get`/`set` overloads the impl declares answer beside it
   * (`indexOverloads` holds them; the method-call path resolves the set by
   * the ordinary overload rules). Answers the signature only when the method
   * carries the `Index` trait's own name — an inherent method or another
   * trait's method of the same name is that trait's surface, not the index
   * form.
   */
  resolveIndexMethod(
    recvType: StructType | EnumType | PrimType,
    methodName: "get" | "set",
    span: Span,
  ): FnSignature | undefined {
    const tName = typeName(recvType);
    let sig = this.methods.get(tName)?.get(methodName);
    if (
      sig === undefined &&
      (recvType.kind === "struct" || recvType.kind === "enum")
    ) {
      sig = this.instantiateGenericTraitMethod(recvType, methodName, span, "Index");
    }
    if (sig === undefined || sig.traitName !== "Index") return undefined;
    return sig;
  }

  /**
   * Check a user index read as the method call it IS: the site synthesizes
   * the `get` call (a cloned receiver — the original already checked here —
   * and the bracket's components as the call's arguments in written order)
   * and runs it through the ordinary method path, so every law the written
   * `t.get(...)` obeys, the index form obeys: the receiver obeys the
   * observing-read context, capability contracts and the static-dispatch
   * bound law all run, and a list resolves over the impl's `get` overloads
   * by the ordinary overload rules (an exact match beats a member reachable
   * only by widening; two widening-only members are the ambiguity) — the
   * required single-index member keeps its law where it wins. No index array
   * and no tuple is built at any arity: the components ARE the call's
   * arguments. The lowerer lowers the recorded call exactly as a written
   * call lowers (borrowed or owning receiver, value-struct group ABI — the
   * shapes the impl's own receiver spelling chooses).
   */
  checkUserIndexCall(
    expr: IndexExpr,
    sig: FnSignature,
    _recvType: StructType | EnumType | PrimType,
  ): RhoType {
    // The bracket RANGE LIST (`g[0..4, 0..3]`, `g[..4, 0..3]`,
    // `g[(0..4).step(2), 0..3]` — the parser's `rangeList` mark: every
    // component spelled a range at the bracket's own level): the
    // multi-axis spelling rides the overload's `Array[Range]` shape, the
    // components becoming the array value's elements — the same argument
    // the method spelling's literal (`get(g, [a..b, c..d])`) reaches the
    // overload through, checked once through this call. A plain index list
    // keeps the ordinary list law (the components are the call's
    // arguments), so an impl declaring arity overloads still serves bound
    // range values (`g[r1, r2]`) exactly as before.
    const args: Expr[] =
      expr.rangeList === true && expr.indices.length >= 2
        ? [{ kind: "ArrayLitExpr", elems: expr.indices, span: expr.span } as ArrayLitExpr]
        : [...expr.indices];
    const call: CallExpr = {
      kind: "CallExpr",
      callee: {
        kind: "FieldExpr",
        object: deepCloneAst(expr.object),
        field: "get",
        fieldSpan: expr.indices[0]?.span ?? expr.span,
        span: expr.indices[0]?.span ?? expr.span,
      },
      args,
      span: expr.span,
    };
    const itemType = this.checkMethodCallExpr(call, call.callee as FieldExpr, undefined);
    this.userIndexCalls.set(expr, call);
    return itemType;
  }

  /**
   * Check a user index write as the method call it IS. The synthesized `set`
   * call carries the whole statement: its receiver is a cloned copy of the
   * object expression (the original was already checked — the mut place law
   * and the frozen-region guard ran above — and the call path checks its own
   * copy exactly like the written `t.set(...)` would), its leading arguments
   * are the written index components in written order, and its last argument
   * is the written value — or, for the compound form `t[i, j] op= v`, the
   * read-compute expression the checker assembles here: the impl's own `get`
   * call over the same components on the left of the statement's binary
   * operator, the written value on its right, checked with the `Item`
   * expectation so the operator's ordinary rule (the plain operator, an
   * operator-trait impl, the shift-count freedom) decides whether the
   * computation answers the type the `set` stores. One read and one write:
   * the compound form reads the components once (the get call) and writes
   * once (the set call) — no index array and no tuple is built at any
   * arity, and a list resolves over the impl's overloads by the ordinary
   * overload rules inside the same method-call check. The lowerer lowers
   * the recorded call, nothing else.
   */
  checkUserIndexAssign(
    stmt: AssignStmt,
    setSig: FnSignature,
    recvType: StructType | EnumType | PrimType,
  ): void {
    const target = stmt.target;
    if (target.kind !== "IndexTarget") return; // the dispatcher guarantees it
    const firstSpan = target.indices[0]?.span ?? stmt.value.span;
    let valueArg: Expr = stmt.value;
    if (stmt.op !== "=") {
      const getSig = this.resolveIndexMethod(recvType, "get", firstSpan);
      if (getSig === undefined) {
        // The trait requires both methods, so a `set` with no `get` cannot
        // register; recovery keeps the statement checked for its value only.
        this.checkExpr(stmt.value, undefined);
        return;
      }
      const getCall: CallExpr = {
        kind: "CallExpr",
        callee: {
          kind: "FieldExpr",
          object: deepCloneAst(target.object),
          field: "get",
          fieldSpan: firstSpan,
          span: firstSpan,
        },
        args: target.indices.map((idx) => deepCloneAst(idx)),
        span: target.span,
      };
      valueArg = {
        kind: "BinaryExpr",
        op: COMPOUND_BINARY_OP[stmt.op],
        left: getCall,
        right: stmt.value,
        span: mergeSpans(target.span, stmt.value.span),
      };
    }
    const setCall: CallExpr = {
      kind: "CallExpr",
      callee: {
        kind: "FieldExpr",
        object: deepCloneAst(target.object),
        field: "set",
        fieldSpan: firstSpan,
        span: firstSpan,
      },
      args: [...target.indices, valueArg],
      span: stmt.span,
    };
    this.checkMethodCallExpr(setCall, setCall.callee as FieldExpr, undefined);
    this.userIndexAssignCalls.set(stmt, setCall);
  }

  /**
   * The borrowing slice's bound checks, in written order: each bound
   * unifies to `i32` under its own caption. The object's type decides the
   * reading before this runs (see checkSliceExpr), so a reinterpreted
   * bracket never checks here — its endpoints ride the RangeExpr through
   * the overload call.
   */
  checkSliceBounds(expr: SliceExpr): void {
    if (expr.start !== undefined) {
      const startType = this.checkExpr(expr.start, this.ctx.i32);
      if (startType.kind !== "error") {
        this.unify(startType, this.ctx.i32, expr.start.span, "Slice start bound", expr.start);
      }
    }
    if (expr.end !== undefined) {
      const endType = this.checkExpr(expr.end, this.ctx.i32);
      if (endType.kind !== "error") {
        this.unify(endType, this.ctx.i32, expr.end.span, "Slice end bound", expr.end);
      }
    }
  }

  /**
   * `xs[start..end]`: a borrowing view over an `Array[T]`/`Bytes` region (or
   * a re-slice of one). The laws, each enforced here:
   *
   * - **Source law.** The sliced expression must name a BINDING of
   *   `Array[T]`, `Bytes` or `Slice[T]` — or a FIELD PATH rooted at one
   *   (`img.data[a..b]`, `self.rows[i..j]`; see the field-path law below).
   *   A view holds no reference of its own — it borrows the owner's slot —
   *   so the owner must be a named binding (or a named binding's field
   *   chain) whose scope the view lives inside; a call result, an index
   *   result or a literal has no such owner (E0221). The workaround for
   *   every refused shape is the ordinary read: `let xs = f();` takes an
   *   owning reference, and the view then moves THAT binding.
   * - **Move law.** Slicing an `Array`/`Bytes` binding moves it: later
   *   MUTATING or MOVING uses (push, set, reassignment, another root view,
   *   handing the value to a call) are compile errors, while the binding
   *   keeps its owned reference until scope end, so rc-insert still sees an
   *   ordinary owned slot and drops it exactly once (the object cannot die
   *   under the view, and the balance checker and the leak check change
   *   nothing). Observing reads stay legal — `b.len()`, `b[i]`, `b.get(i)`
   *   read the header or one element through the binding's own slot and
   *   neither extend the view nor touch the reference (a read inside a
   *   closure body still refuses: the closure object may outlive the view's
   *   scope). Re-slicing a `Slice` binding moves nothing — the view is three
   *   scalar words, freely copied.
   * - **The field-path law.** Slicing a field chain of a let-bound struct
   *   (`img.data[a..b]`) roots the view at the OWNER OBJECT: the view's
   *   owner word is a borrowed read of the field's reference, and the path
   *   FREEZES while the view lives — the root binding cannot be reassigned,
   *   the viewed chain cannot be rewritten or consumed as a value, and a
   *   mutating call through the chain is refused (each could release or
   *   reallocate the region under the view). Reads through the path observe
   *   in place, exactly like the binding view's reads. The freeze is scoped:
   *   it ends when the view's scope ends, so a loop body can take a fresh
   *   per-iteration view (`for row in 0..h { let v = img.data[row * w..row * w + w]; }`)
   *   with no loop rule of its own — the binding's loop rule exists because
   *   ITS move is permanent; the field-path freeze is not. One field path
   *   yields one root view: a second live view over the SAME path refuses;
   *   sibling fields can hold views at the same time.
   * - **The loop rule** (the move law's iteration half): a fresh view of a
   *   binding declared outside the loop body is refused — the second
   *   iteration would read a moved binding. The kernel idiom is the
   *   workaround: one root slice before the loop, slice-of-slice per row.
   * - **The outlives law.** One scope comparison at creation: the source's
   *   scope must contain the slice's (for a field-path view, the CREATING
   *   scope — the freeze's honest life, recorded through `sliceOwnerScope`,
   *   never shallower than the root binding's). The source binding is
   *   visible here, so a `let` at the current scope always passes; the
   *   refusal fires where a view is bound into a LONGER life — an
   *   assignment to an outer deferred binding (`let t: Slice[i32];` then
   *   `t = xs[a..b];` in a deeper block) would dangle after `xs`'s drop,
   *   and for a field-path view it would outlive the freeze itself
   *   (E0221). Re-slices inherit the owner's scope through
   *   `sliceOwnerScope`, so the law holds through the whole view chain.
   */
  checkSliceExpr(expr: SliceExpr): RhoType {
    // The source first: the object's type decides the reading. A field
    // path source checks under the navigation guard: the path's own
    // completions must not fire the whole-value-consumption refusal while the
    // slice creation decides — the FIRST view over a path passes (nothing is
    // frozen yet), a same-path re-view reports the one-root-view law below.
    // A parsed dot chain (`img.data[0..2]`) is the same field walk: the
    // fieldPathInfo decomposition answers both shapes.
    const srcIsFieldPath =
      (expr.object.kind === "FieldExpr" || expr.object.kind === "PathExpr") &&
      this.fieldPathInfo(expr.object) !== undefined;
    if (srcIsFieldPath) this.frozenNavDepth++;
    const objectType = this.checkExpr(expr.object, undefined);
    if (srcIsFieldPath) this.frozenNavDepth--;
    if (objectType.kind === "error") {
      this.checkSliceBounds(expr);
      return objectType;
    }

    // The OVERLOAD READING (the Slice-position law's promise): a bracket
    // component that is a range value resolves through the `impl Index`
    // overloads and answers what the overload declares. A user index
    // carrier (the same gate the index read's user path takes) whose Index
    // impl registers a `get` takes the spelling as the range VALUE it
    // builds — the bounds ride the RangeExpr and check once through the
    // synthesized call, exactly the way the bound spelling (`g[r]`) reaches
    // the overload. An open form is the unset-endpoint refusal it is in
    // every value position (the same E0207 the method spelling's literal
    // element answers); `..=` never reaches here — the slice seam refuses
    // it at the grammar. The dense builtins take the borrowing reading
    // below, byte-identical: their slice law, their move law and their
    // refusals never see this branch.
    if (
      (objectType.kind === "struct" && objectType.def.isTuple !== true) ||
      objectType.kind === "enum" ||
      objectType.kind === "prim"
    ) {
      const getSig = this.resolveIndexMethod(objectType, "get", expr.object.span);
      if (getSig !== undefined) {
        const rangeValue: RangeExpr = {
          kind: "RangeExpr",
          ...(expr.start !== undefined ? { start: expr.start } : {}),
          ...(expr.end !== undefined ? { end: expr.end } : {}),
          inclusive: false,
          span: expr.span,
        };
        const call: CallExpr = {
          kind: "CallExpr",
          callee: {
            kind: "FieldExpr",
            object: deepCloneAst(expr.object),
            field: "get",
            fieldSpan: expr.span,
            span: expr.span,
          },
          args: [rangeValue],
          span: expr.span,
        };
        const itemType = this.checkMethodCallExpr(call, call.callee as FieldExpr, undefined);
        this.userSliceIndexCalls.set(expr, call);
        return itemType;
      }
    }

    // The BORROWING READING. The bounds check next, in written order: they
    // may read the source binding (`xs[xs.len() - 2..xs.len()]`), and the
    // move below silences it only for uses after the view is built. An open
    // bound (the record's open-end sugar) is absent here by design — the
    // borrowing lowering resolves it to `0` (start) or the source's length
    // (end) before the walk, at no allocation.
    this.checkSliceBounds(expr);

    const binding = expr.object.kind === "IdentExpr" ? this.lookupLocal(expr.object.name) : undefined;

    if (isSlice(objectType)) {
      // Re-slice (or a later slice of a slice-typed parameter): the view is
      // a pure value — no move, and the owner scope is inherited from the
      // source chain, so the law compares against the ROOT owner. A chained
      // source (`xs[a..b][c..d]`) reads the inner slice's recorded owner —
      // both spellings of one view chain answer the outlives law alike,
      // against the root's scope, not the re-slice's own. The law
      // rides the same inheritance: the root OWNER binding carries through
      // the chain, so a returned re-slice answers the parameter law against
      // the chain's true root.
      const info = this.sliceViewInfo(expr.object);
      const ownerScope =
        info?.scope ??
        binding?.sliceOwnerScope ??
        (expr.object.kind === "SliceExpr" ? this.sliceOwnerScopes.get(expr.object) : undefined);
      this.sliceOwnerScopes.set(expr, ownerScope ?? this.scope.length - 1);
      if (info !== undefined) {
        // The whole root set carries through the re-slice (an `if` value's
        // united arms included): the slice-return law judges the chain
        // spelling by the same facts as the two-step spelling.
        this.sliceRootOwners.set(expr, [...info.roots]);
      }
      return objectType;
    }

    if (objectType.kind !== "array" && objectType.kind !== "bytes") {
      const hint =
        objectType.kind === "prim" && objectType.name === "string"
          ? "strings have no slice view — walk chars with for..in or copy through bytes with strIntoBytes(s)"
          : "only an Array[T] or Bytes binding (or an existing slice) can be sliced";
      this.error(
        `cannot slice a value of type '${typeName(objectType)}'; ${hint}`,
        expr.object.span,
        "E0221",
      );
      return { kind: "error" };
    }

    // From here the source is an Array/Bytes binding read. The checks below
    // refuse (or, last, move) — every refusal leaves the binding untouched.
    if (binding === undefined) {
      // A field path rooted at a struct binding (`img.data[a..b]`, any depth
      // of heap-struct hops): the FIELD-PATH VIEW — the view's owner word is
      // a borrowed read of the field's reference, and the path freeze keeps
      // the chain intact while the view lives. Every other ownerless source
      // (call result, index result, literal, a path rooted at a non-binding)
      // still refuses: nothing owns the region for longer than this
      // statement, so the view would dangle at the statement's end.
      if (expr.object.kind === "FieldExpr" || expr.object.kind === "PathExpr") {
        const path = this.fieldPathInfo(expr.object);
        if (path !== undefined) {
          return this.checkFieldPathSliceExpr(expr, path, objectType);
        }
        this.error(
          `cannot slice this expression: the field path must root at a named struct binding ('root.field[a..b]') — a call result or indexed value has no owner this scope protects; bind the region to a name and slice the binding`,
          expr.object.span,
          "E0221",
        );
        return { kind: "error" };
      }
      const what =
        expr.object.kind === "CallExpr"
          ? "a call result dies at the end of the statement"
          : "only a named binding has a scope the view can live inside";
      this.error(
        `cannot slice ${expr.object.kind === "IdentExpr" ? "'the value'" : "this expression"}: ${what}; bind the region to a name and slice the binding — the view borrows the binding's scope`,
        expr.object.span,
        "E0221",
      );
      return { kind: "error" };
    }
    const name = expr.object.kind === "IdentExpr" ? expr.object.name : "?";
    // A moved binding never reaches here as an error of its own: the object
    // read above ran noteLocalUse, whose movedKind-aware message already
    // reported (and error recovery poisons nothing further).
    if (binding.moved) {
      return { kind: "error" };
    }
    if (binding.boxed) {
      this.error(
        `cannot slice '${name}' while a closure shares it: a mutably captured binding lives in a heap cell no one scope owns — take an owning snapshot first: 'let snap = ${name};' and slice 'snap[a..b]'`,
        expr.object.span,
        "E0221",
      );
      return { kind: "error" };
    }
    const captured = this.captureRecorders.some((r) => r.baseDepth > binding.scopeIndex);
    if (captured) {
      this.error(
        `cannot slice '${name}' here: the slice would borrow a binding a closure captures — the view needs an owner this scope protects; take an owning snapshot first: 'let snap = ${name};' and slice 'snap[a..b]'`,
        expr.object.span,
        "E0221",
      );
      return { kind: "error" };
    }
    if (this.loopScopes.length > 0 && binding.scopeIndex < Math.max(...this.loopScopes)) {
      this.error(
        `cannot slice '${name}' inside a loop; '${name}' is declared outside the loop body and would be read again after being moved — make one root slice before the loop and re-slice it per iteration ('s[a..b]')`,
        expr.object.span,
        "E0221",
      );
      return { kind: "error" };
    }

    // The move: the binding keeps its owned reference (rc-insert still sees
    // an ordinary owned slot dropped once at scope end), but every later use
    // of the NAME is refused — until the view's scope ends. The restore joins
    // the CURRENT scope's undo log (the field-path freeze's own mechanism):
    // the creating scope is where the last view of the chain dies by
    // construction, unless a later binding of the chain lands in an outer
    // frame — the assignment site then moves the hold shallower
    // (`holdSliceMoveUntil`), so the silence always covers every live view
    // and ends at the first scope pop no view survives. After it, the root
    // is usable again: a new root view, a push, a reassignment — the ordinary
    // binding it always was.
    binding.moved = true;
    binding.movedKind = "slice";
    // A slice resolved outside any scope frame (signature validation, error
    // recovery) keeps the permanent silence — no frame exists whose pop
    // could end it.
    const undoFrame = this.frozenUndo[this.frozenUndo.length - 1];
    if (undoFrame !== undefined) {
      const undo = (): void => {
        if (!binding.moved || binding.movedKind !== "slice") return;
        binding.moved = false;
        delete binding.movedKind;
        delete binding.movedBy;
        this.sliceMoveHolds.delete(binding.id);
      };
      const createdScope = this.scope.length - 1;
      undoFrame.push(undo);
      this.sliceMoveHolds.set(binding.id, { scope: createdScope, undo });
    }
    this.sliceOwnerScopes.set(expr, binding.scopeIndex);
    // The root owner is the moved binding itself — the slice-return law
    // reads it (a view rooted at a parameter is returnable; a local is not).
    this.sliceRootOwners.set(expr, [binding]);
    return objectType.kind === "array" ? this.ctx.sliceType(objectType.elem) : this.ctx.sliceType(this.ctx.byte);
  }

  /** The `a.b.c` spelling of a field path, for diagnostics. */
  fieldPathSpelling(expr: Expr): string {
    if (expr.kind === "PathExpr") {
      return expr.segments.join(".");
    }
    if (expr.kind === "FieldExpr") {
      return `${this.fieldPathSpelling(expr.object)}.${expr.field}`;
    }
    if (expr.kind === "IdentExpr") return expr.name;
    return "…";
  }

  /**
   * Decompose a field-path expression `root.f1.f2...fn` into its root binding
   * and the field chain, walking the types so the caller knows every hop is a
   * heap-struct field (a value struct embeds inline — no pointer hop, and its
   * non-heap fields can never hold the region — so a path through one is not
   * a viewable chain). Answers undefined for anything else: a root that is no
   * local, an intermediate hop that is not a struct field, a fixed-array
   * member hop. The FINAL field's type rides back untouched — the caller
   * decides what the path may be used for (slicing asks it to be the
   * Array/Bytes region).
   */
  fieldPathInfo(expr: Expr): { root: LocalVar; rootName: string; steps: string[]; key: string; finalType: RhoType } | undefined {
    const steps: string[] = [];
    let object = expr;
    while (object.kind === "FieldExpr") {
      steps.push(object.field);
      object = object.object;
    }
    steps.reverse();
    if (object.kind === "PathExpr") {
      // A parsed dot chain over a bare head is the same field walk: its
      // segments after the head are the hops, placed ahead of the FieldExpr
      // steps collected above (which are already in root-to-leaf order).
      const path = object as PathExpr;
      if (path.segments.length > 1) steps.unshift(...path.segments.slice(1));
      object = { kind: "IdentExpr", name: path.segments[0]!, span: path.span };
    }
    if (object.kind !== "IdentExpr" || steps.length === 0) return undefined;
    const root = this.lookupLocal(object.name);
    if (root === undefined) return undefined;
    let current = root.type;
    for (let i = 0; i < steps.length; i++) {
      if (current.kind !== "struct" || current.def.value === true || current.def.fixArray !== undefined) {
        return undefined;
      }
      const field = fieldAt(current.def, steps[i]!);
      if (field === undefined) return undefined;
      current = field.type;
    }
    return { root, rootName: object.name, steps, key: steps.join("."), finalType: current };
  }

  /**
   * The root binding of a field-path expression, resolved without building
   * the step list or key string `fieldPathInfo` produces. Both frozen-path
   * checks consult the root's `sliceFrozenPaths` first: when the root carries
   * no live view nothing can match, so the common field expression skips the
   * path walk and key allocation entirely.
   */
  frozenRootOf(expr: Expr): LocalVar | undefined {
    let object = expr;
    while (object.kind === "FieldExpr") object = object.object;
    if (object.kind === "PathExpr") {
      const head = object.segments[0];
      return head === undefined ? undefined : this.lookupLocal(head);
    }
    if (object.kind === "IdentExpr") return this.lookupLocal(object.name);
    return undefined;
  }

  /**
   * The live field-path freeze that blocks a USE of this expression as a
   * value: the binding's frozen paths (`sliceFrozenPaths`) block the path
   * itself (the region's owning reference cannot leave the field), any
   * PREFIX of a frozen path (the intermediate struct's pointer cannot be
   * copied out — writes through the copy would reach the same object), and —
   * for the bare root binding — every frozen path (the object cannot move
   * while a view borrows a field). Navigation contexts wrap the check in
   * `frozenNavDepth` (the parent decides read-vs-refusal); the value-
   * consumption sites let it fire.
   */
  frozenBlocks(expr: Expr): string | undefined {
    if (expr.kind === "IdentExpr") {
      const root = this.lookupLocal(expr.name);
      if (root === undefined || root.sliceFrozenPaths === undefined || root.sliceFrozenPaths.size === 0) return undefined;
      // Bare root: any live field-path view blocks the whole-object use.
      return root.sliceFrozenPaths.keys().next().value;
    }
    const root = this.frozenRootOf(expr);
    if (root === undefined || root.sliceFrozenPaths === undefined || root.sliceFrozenPaths.size === 0) return undefined;
    const info = this.fieldPathInfo(expr);
    if (info === undefined) return undefined;
    const frozen = info.root.sliceFrozenPaths;
    if (frozen === undefined || frozen.size === 0) return undefined;
    for (const key of frozen.keys()) {
      if (key === info.key || key.startsWith(`${info.key}.`)) return key;
    }
    return undefined;
  }

  /**
   * The field-WRITE form of `frozenBlocks`: an assignment target `p.f` (the
   * AST's FieldTarget is not an Expr) blocks when the full path — the
   * object's path plus the written field — is, or leads into, a live view's
   * chain. `img.data = other` under a view over `img.data` refuses (equal);
   * `img.inner = other` under a view over `img.inner.data` refuses (the
   * write drops the object holding the viewed slot); `img.w = 5` passes
   * (sibling slot).
   */
  frozenBlocksForTarget(object: Expr, field: string): string | undefined {
    // The root bail: a root with no live view can match nothing, so the
    // common write skips fieldPathInfo's walk and key string. A root that
    // DOES carry views keeps the exact original root-resolution law (a
    // failed path decomposition yields no root except for a bare binding).
    const candidate = this.frozenRootOf(object);
    if (candidate === undefined || candidate.sliceFrozenPaths === undefined || candidate.sliceFrozenPaths.size === 0) {
      return undefined;
    }
    const base = this.fieldPathInfo(object);
    const root = base !== undefined ? base.root : object.kind === "IdentExpr" ? this.lookupLocal(object.name) : undefined;
    if (root === undefined || root.sliceFrozenPaths === undefined || root.sliceFrozenPaths.size === 0) {
      return undefined;
    }
    const fullKey = base === undefined ? field : `${base.key}.${field}`;
    for (const key of root.sliceFrozenPaths.keys()) {
      if (key === fullKey || key.startsWith(`${fullKey}.`)) return key;
    }
    return undefined;
  }

  /**
   * Register a live field-path view: the path joins the root binding's
   * frozen set, and the restore joins the CURRENT scope's undo log, so the
   * freeze ends exactly when the view's scope ends (see `frozenUndo`).
   */
  freezeFieldPath(root: LocalVar, key: string): void {
    if (root.sliceFrozenPaths === undefined) root.sliceFrozenPaths = new Map();
    const frozen = root.sliceFrozenPaths;
    frozen.set(key, (frozen.get(key) ?? 0) + 1);
    const undo = this.frozenUndo[this.frozenUndo.length - 1];
    if (undo !== undefined) {
      undo.push(() => {
        const n = frozen.get(key) ?? 0;
        if (n <= 1) frozen.delete(key);
        else frozen.set(key, n - 1);
      });
    }
  }

  /**
   * Move a root's pending slice-move hold (`sliceMoveHolds`) to a SHALLOWER
   * scope frame: a view chain just bound into an outer binding (`t =
   * xs[a..b]` where `t` outlives the creating block, legal whenever the
   * root's own scope contains `t`'s — the outlives law) keeps the root
   * silenced until THAT binding's scope ends, not the creating block's. The
   * undo closure leaves the deeper frame for the shallower one, so it runs
   * exactly when no view over the root can remain. A hold already at or
   * below the given scope (a slice-typed root with no hold, an equal frame)
   * stays where it is: views only ever ADD silences, and the shallowest
   * live view's scope is the one that decides. Scope index 0 is the
   * module-level frame, which keeps no undo log (`frozenUndo` starts
   * empty beside the pre-seeded scope) — a hold cannot move there, and no
   * local view can root at one anyway.
   */
  holdSliceMoveUntil(root: LocalVar, scopeIndex: number): void {
    const hold = this.sliceMoveHolds.get(root.id);
    if (hold === undefined || scopeIndex >= hold.scope) return;
    const to = this.frozenUndo[scopeIndex - 1];
    if (to === undefined) return;
    const from = this.frozenUndo[hold.scope - 1];
    if (from !== undefined) {
      const at = from.indexOf(hold.undo);
      if (at >= 0) from.splice(at, 1);
    }
    to.push(hold.undo);
    hold.scope = scopeIndex;
  }

  /**
   * The field-path slice `root.f1...fn[a..b]`: the source law's rooted
   * shapes. The root binding stays UNMOVED — the view borrows the field's
   * reference through the owning object — and the path freezes until the
   * view's scope ends. The laws, each enforced here:
   *
   * - A boxed root (a `let mut` a closure captures mutably) refuses, like
   *   the binding view's own law: the heap cell has no scope that protects
   *   the chain.
   * - A capture recorder crossing the root's scope refuses: the closure
   *   object may outlive the view's scope, and a struct capture moves the
   *   object the field chain hangs off.
   * - A second view over the SAME path refuses (one field path yields one
   *   root view); sibling paths can hold views at the same time — each
   *   field slot keeps its own reference.
   * - No loop rule: the freeze is scoped (undone at scope pop), so a
   *   per-iteration view of an outer root is legal — the shape the binding
   *   view's permanent move forbids.
   *
   * The outlives law rides the shared machinery, with the field-path view's
   * owner scope being the scope of its CREATION (never shallower than the
   * root's, which name visibility guarantees): the freeze protects the chain
   * exactly while the view's own scope lives, so a view bound into a
   * SHALLOWER binding — `let t: Slice[i32];` outside a block, `t =
   * img.data[a..b];` inside it — refuses (the freeze would end at the
   * block's pop while `t` kept the view; rewriting `img.data` afterwards
   * would release the region under it). A `let` in the creating scope
   * passes; re-slices and copies inherit the creating scope through
   * `sliceOwnerScope`, so the law holds through the chain.
   */
  checkFieldPathSliceExpr(
    expr: SliceExpr,
    path: { root: LocalVar; rootName: string; steps: string[]; key: string; finalType: RhoType },
    regionType: RhoType,
  ): RhoType {
    const spelling = this.fieldPathSpelling(expr.object);
    if (path.root.boxed) {
      this.error(
        `cannot slice '${spelling}' while a closure shares the root: a mutably captured binding lives in a heap cell no one scope owns — take an owning snapshot first: 'let snap = ${spelling};' and slice 'snap[a..b]'`,
        expr.object.span,
        "E0221",
      );
      return { kind: "error" };
    }
    if (this.captureRecorders.some((r) => r.baseDepth > path.root.scopeIndex)) {
      this.error(
        `cannot slice '${spelling}' here: the slice would borrow a field of a binding a closure captures — the view needs an owner this scope protects; take an owning snapshot first: 'let snap = ${spelling};' and slice 'snap[a..b]'`,
        expr.object.span,
        "E0221",
      );
      return { kind: "error" };
    }
    const frozen = path.root.sliceFrozenPaths;
    if (frozen !== undefined && (frozen.get(path.key) ?? 0) > 0) {
      this.error(
        `cannot slice '${spelling}' while a view over it is still live — one field path yields one root view; re-slice the existing view ('v[a..b]') instead`,
        expr.object.span,
        "E0221",
      );
      return { kind: "error" };
    }
    // The freeze: the path is protected while the view lives; the restore
    // lands in this scope's undo log. The owner scope is the CREATING
    // scope — the honest life of the protection — so binding the view
    // further out refuses through the ordinary deferred-assignment
    // comparison (see this method's doc).
    this.freezeFieldPath(path.root, path.key);
    this.sliceOwnerScopes.set(expr, this.scope.length - 1);
    // The root owner is the path's ROOT binding — the slice-return law
    // reads it (a field-path view rooted at a parameter is returnable).
    this.sliceRootOwners.set(expr, [path.root]);
    return regionType.kind === "array" ? this.ctx.sliceType(regionType.elem) : this.ctx.sliceType(this.ctx.byte);
  }

};
}
