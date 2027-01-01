// The type checker, tuple, array, map, set and struct literal checking.

import {
  ArrayLitExpr,
  Expr,
  MapLitExpr,
  SetLitExpr,
  StructLitExpr,
  TupleExpr,
} from "../ast.js";
import {
  EnumType,
  RhoType,
  StructType,
  FIXED_ARRAY_MAX_ELEMENTS,
  fixArrayTotalMembers,
  inlineEnumGuardSlots,
  isFixArray,
  isHeap,
  isPackedView,
  structFieldIndex,
  typeName,
  typesEqual,
} from "../types.js";
import { CaptureRecorder, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";

export function WithLiterals<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * A tuple expression `(a, b, ...)`: check every element (adapting unsuffixed
   * literals to the expected tuple's element types when one is known and the
   * arity matches) and type the expression as the interned tuple type.
   */
  checkTupleExpr(expr: TupleExpr, expected: RhoType | undefined): RhoType {
    const expectedTuple =
      expected !== undefined && expected.kind === "struct" && expected.def.isTuple
        ? expected
        : undefined;
    if (expectedTuple !== undefined && expectedTuple.def.fields.length !== expr.elems.length) {
      this.error(
        `tuple literal has ${expr.elems.length} element(s), but the expected type '${typeName(expectedTuple)}' has ${expectedTuple.def.fields.length}`,
        expr.span,
      );
    }
    const elemTypes: RhoType[] = [];
    for (let i = 0; i < expr.elems.length; i++) {
      const expectedElem =
        expectedTuple !== undefined && i < expectedTuple.def.fields.length
          ? expectedTuple.def.fields[i]!.type
          : undefined;
      const elemType = this.checkExpr(expr.elems[i]!, expectedElem);
      // A slice element is a struct field of the tuple's anonymous def
      // (E0222): the tuple is a heap object no one scope protects, and the
      // view holds no reference of its own. A packed-struct view is the
      // same borrowed-address law (its two words address the Bytes's
      // region, and the tuple object outlives one scope).
      if (elemType.kind !== "error" && !this.refuseSlicePlacement(elemType, expr.elems[i]!.span, "struct field")) {
        elemTypes.push({ kind: "error" });
        continue;
      }
      if (elemType.kind !== "error" && isPackedView(elemType)) {
        this.error(
          `tuples cannot hold '${typeName(elemType)}': the view's words are a borrowed address over the Bytes it was created from, and a tuple is a heap object no one scope protects — copy the fields out ('let x = view.field;') and store those`,
          expr.elems[i]!.span,
          "E0222",
        );
        elemTypes.push({ kind: "error" });
        continue;
      }
      elemTypes.push(elemType);
    }
    if (elemTypes.some((t) => t.kind === "error")) {
      return { kind: "error" };
    }
    return this.ctx.tupleType(elemTypes);
  }

  /**
   * An array literal `[a, b, ...]`. The element type comes from the expected
   * type when one is written (`let a: Array[i32] = [1, 2];`, an argument, a
   * return position), and otherwise from the FIRST element; every remaining
   * element unifies against it. There is no heterogeneous fallback — mixed
   * element types are reported against the second mismatching element, and
   * an empty literal with no expectation refuses with the constructor's own
   * type-information error (E0224) — the two spellings answer identically,
   * and nothing defaults silently to i32.
   */
  checkArrayLitExpr(expr: ArrayLitExpr, expected: RhoType | undefined): RhoType {
    // The repeat spelling `[v; N]`: a fixed-array literal whose every slot
    // is a copy of the ONE value expression, evaluated once. The count is
    // part of the spelling (a plain positive integer literal — the parser
    // enforces the shape, the checker refuses 0 like the type law does).
    // Under a `[T; N]` expectation the count must equal N and `v` checks
    // against T; without one, `v`'s own type decides the element type and
    // the literal builds `[typeof(v); N]` — an expectation that names a
    // heap `Array[T]` simply fails the later unify, honestly. The sharing
    // law is the `Array.new(count, fill)` constructor's: a fixed array's
    // elements are non-heap by the element-type law (so a string/enum `v`
    // refuses with that law's wording), and a mutable reference type refuses
    // with the aliasing diagnostic naming the constructor as the fix.
    if (expr.repeat !== undefined) {
      // A count written as an associated-const projection (`[0.0; T.CAP]`)
      // resolves here, once per instantiation, and lands in `count` — the
      // resolved field every downstream pass (the lowerer included) reads.
      if (expr.repeat.countProj !== undefined) {
        const n = this.assocConstValue(
          expr.repeat.countProj.head,
          expr.repeat.countProj.member,
          expr.repeat.countProj.memberSpan,
          true,
        );
        this.checkExpr(expr.elems[0]!, undefined);
        if (n === undefined) return { kind: "error" };
        expr.repeat.count = n;
      } else if (expr.repeat.countExpr !== undefined) {
        // A constant-expression count (`[0.0; N]`, `[0.0; SIZE * 2]`)
        // folds per instantiation under the const-argument law and lands
        // in `count`, exactly like the projection spelling above.
        const folded = this.foldConstArgExpr(
          expr.repeat.countExpr,
          this.ctx.i32,
          expr.repeat.countExpr.span,
          "the repeat count",
        );
        this.checkExpr(expr.elems[0]!, undefined);
        if (folded === undefined) return { kind: "error" };
        expr.repeat.count = Number(folded.value);
      }
      const count = expr.repeat.count;
      // The fold law the type slot applies (the const-generic-argument
      // family's width bound): a count that folds negative names a fixed
      // array no layout can carry — the written type `[T; -1]` refuses at
      // the length slot, so the literal's own count refuses with the same
      // family's wording.
      if (count < 0) {
        this.error(
          `the repeat count folds to ${count} — a fixed array holds at least one element (E0213)`,
          expr.span,
          "E0213",
        );
        this.checkExpr(expr.elems[0]!, undefined);
        return { kind: "error" };
      }
      if (count === 0 || !Number.isSafeInteger(count)) {
        this.error(
          `'[v; 0]' is refused: a fixed array holds at least one element — a zero-length inline group has no layout and no element to copy; use 'Array[T]' (which starts empty) or repeat at least once`,
          expr.span,
          "E0220",
        );
        this.checkExpr(expr.elems[0]!, undefined);
        return { kind: "error" };
      }
      const value = expr.elems[0]!;
      if (expected !== undefined && isFixArray(expected)) {
        const fa = expected.def.fixArray!;
        if (count !== fa.n) {
          this.error(
            `a '[v; ${count}]' literal for '[${typeName(fa.elem)}; ${fa.n}]' repeats the wrong count: the element count is part of the type — write '[v; ${fa.n}]'`,
            expr.span,
          );
          this.checkExpr(value, fa.elem);
          return expected;
        }
        const t = this.checkExpr(value, fa.elem);
        if (t.kind !== "error") {
          this.unify(t, fa.elem, value.span, "fixed-array literal element", value);
        }
        return expected;
      }
      const firstType = this.checkExpr(value, undefined);
      if (firstType.kind === "error") return { kind: "error" };
      // The element-type law first (a heap-typed or value-struct element has
      // no fixed array to live in), then the sharing law for the reference
      // families the fixed-array law does not already name.
      if (isHeap(firstType)) {
        if (!this.refuseMutableFillValue(firstType, value.span)) {
          return { kind: "error" };
        }
        this.error(
          `'[${typeName(firstType)}; ${count}]' is refused: a fixed array's element type must be non-heap — i32, i64, f32, f64, bool, byte, char, a value struct, or another fixed array — because the whole array is stored inline without a heap object; use 'Array.new(${count}, v)' for heap-typed fills`,
          value.span,
          "E0220",
        );
        return { kind: "error" };
      }
      // A GUARDED inline enum element refuses the repeat carrier, exactly as
      // the `[T; N]` type-expression slot refuses it: the fixed array's
      // runtime-index families move member words raw (no guard dup on a
      // read, no guard release on an overwrite), so the handle words leave
      // the tag-guarded lifecycle this spelling cannot restore. The growable
      // array carries the whole lifecycle — use 'Array[T]'.
      if (firstType.kind === "enum" && firstType.def.inline === true && inlineEnumGuardSlots(firstType.def).length > 0) {
        this.error(
          `'[${typeName(firstType)}; ${count}]' is refused: the element's heap-handle payload slots need the guarded growable array's tag-guarded lifecycle — use 'Array[${typeName(firstType)}]'`,
          value.span,
          "E0219",
        );
        return { kind: "error" };
      }
      const lawful = this.checkArrayElemLaws(firstType, value.span);
      if (lawful.kind === "error") return { kind: "error" };
      // The width law (`FIXED_ARRAY_MAX_ELEMENTS`, judged by the laid-out
      // total, exactly like the written-type slot's law): past it the
      // array's inline group crowds the function frame the engines bound,
      // and the refusal names the heap cures instead of leaving the death
      // to the engine's own validation at instantiate. The un-annotated
      // repeat spelling is the one fixed-array form whose count lands
      // here — the annotation path refuses at the type slot, and the
      // expectation path inherits a type the slot already judged.
      const totalMembers = fixArrayTotalMembers(lawful, count);
      if (totalMembers > FIXED_ARRAY_MAX_ELEMENTS) {
        this.error(
          `'[${typeName(lawful)}; ${count}]' is refused: a fixed array holds at most ${FIXED_ARRAY_MAX_ELEMENTS} laid-out elements — the array is an inline group of wasm locals (one slot per element per copy) and the engines cap a function at 50000 declared locals; build bulk data on the heap with 'Array.new(${count}, v)' or 'Bytes', or spell smaller fixed arrays`,
          expr.span,
          "E0220",
        );
        return { kind: "error" };
      }
      return this.ctx.fixArrayType(lawful, count);
    }
    // A fixed-array EXPECTATION turns the written literal into the fixed
    // array's only construction form — the array literal's spelling is
    // unchanged, but the element count must equal N exactly and every
    // element checks against T the way array literals' elements do. Without
    // the expectation the same spelling stays the heap `Array[T]`
    // literal (rho infers nothing into a fixed array).
    if (expected !== undefined && isFixArray(expected)) {
      const fa = expected.def.fixArray!;
      const elemType = fa.elem;
      if (expr.elems.length !== fa.n) {
        this.error(
          `a fixed-array literal for '[${typeName(elemType)}; ${fa.n}]' needs exactly ${fa.n} element(s), found ${expr.elems.length} — the element count is part of the type`,
          expr.span,
        );
        for (const e of expr.elems) this.checkExpr(e, undefined);
        return expected;
      }
      for (let i = 0; i < expr.elems.length; i++) {
        const t = this.checkExpr(expr.elems[i]!, elemType);
        if (t.kind !== "error") {
          this.unify(t, elemType, expr.elems[i]!.span, "fixed-array literal element", expr.elems[i]!);
        }
      }
      return expected;
    }
    const expectedElem =
      expected !== undefined && expected.kind === "array" ? expected.elem : undefined;
    if (expr.elems.length === 0) {
      // No type information, no allocation: the empty literal needs the
      // annotation (or the constructor spellings' explicit type arguments) —
      // nothing defaults silently to i32 (E0228).
      if (expected === undefined) {
        this.error(
          "an empty array literal has no element type: collections do not default to i32 — annotate the binding ('let xs: Array[i32] = []'), or write the elements",
          expr.span,
          "E0224",
        );
        return { kind: "error" };
      }
      return { kind: "array", elem: expectedElem ?? this.ctx.i32 };
    }
    // First element decides the element type when no expectation is written;
    // with one, every element checks directly against it. The expectation
    // joins through the lossless widening too — a `byte` first element under
    // an `Array[i32]` annotation widens exactly like the same value at a
    // `push` — and the joined element type types the literal.
    let firstType = this.checkExpr(expr.elems[0]!, expectedElem);
    if (firstType.kind === "error") {
      for (let i = 1; i < expr.elems.length; i++) this.checkExpr(expr.elems[i]!, undefined);
      return { kind: "error" };
    }
    // The literal's law mirrors the Array[T] type law: a value struct (or
    // fixed array) element rides the array INLINE, and a SIMD vector element
    // rides the one-member group slot (the 16-byte stride-16 element);
    // slices and inline enums keep the collection-element refusal.
    this.refuseGroupArrayElem(firstType, expr.elems[0]!.span, "array literal of inline-group elements");
    // A GUARDED inline enum element mints its array tag here, beside the
    // gate — the same law the `Array[T]` type-expression slot applies: an
    // un-annotated literal (`let xs = [Opt.Some(s), Opt.None];`) never names
    // the type expression, so its array allocated under the plain scalar
    // tag — the disposal walk's guarded arm was dead code for it and every
    // handle leaked at the buffer's death.
    if (firstType.kind === "enum" && firstType.def.inline === true && inlineEnumGuardSlots(firstType.def).length > 0) {
      this.ctx.guardedGroupArrayTagFor(firstType.def);
    }
    if (expectedElem !== undefined) {
      const joined = this.unify(firstType, expectedElem, expr.elems[0]!.span, "array literal element", expr.elems[0]!);
      if (joined.kind === "error") return { kind: "error" };
      firstType = joined;
    }
    for (let i = 1; i < expr.elems.length; i++) {
      const t = this.checkExpr(expr.elems[i]!, firstType);
      if (t.kind !== "error") {
        this.unify(t, firstType, expr.elems[i]!.span, "array literal element", expr.elems[i]!);
      }
    }
    return { kind: "array", elem: firstType };
  }

  /**
   * A map literal `{k: v, ...}`. Key and value types follow the same rule as
   * the array literal's element type: the expectation's `Map[K, V]` when one
   * is written, otherwise the FIRST entry's key and value types; every other
   * entry unifies against those. The empty `{}` with no expectation refuses
   * with `map_new()`'s own type-information error (E0228). Entries insert in
   * written order, so a repeated key leaves the last write in the map —
   * exactly what the equivalent `set` calls produce.
   */
  checkMapLitExpr(expr: MapLitExpr, expected: RhoType | undefined): RhoType {
    const expectedKey =
      expected !== undefined && expected.kind === "map" ? expected.key : undefined;
    const expectedVal =
      expected !== undefined && expected.kind === "map" ? expected.val : undefined;
    if (expr.entries.length === 0) {
      // The empty braces are the empty map — with the annotation typing it.
      // Without one nothing names the key or value type and nothing is
      // allocated: no silent i32 default (E0228).
      if (expected === undefined) {
        this.error(
          "an empty map literal has no key or value type: collections do not default to i32 — annotate the binding ('let m: Map[string, i32] = {}'), or write the entries",
          expr.span,
          "E0224",
        );
        return { kind: "error" };
      }
      return {
        kind: "map",
        key: expectedKey ?? this.ctx.i32,
        val: expectedVal ?? this.ctx.i32,
      };
    }
    let keyType: RhoType | undefined = expectedKey;
    let valType: RhoType | undefined = expectedVal;
    for (const entry of expr.entries) {
      const ktRaw = this.checkExpr(entry.key, keyType);
      const kt =
        keyType !== undefined && ktRaw.kind !== "error" && !typesEqual(ktRaw, keyType)
          ? this.unify(ktRaw, keyType, entry.key.span, "map literal key", entry.key)
          : ktRaw;
      // A failed key does not silence the entry's value: each half of the
      // entry reports its own mismatch against the expectation.
      if (kt.kind !== "error") {
        if (keyType === undefined) {
          // The first key decides. Hashable keys only: the key-type law decides
          // — an accepted composite key boxes (an inline enum into the
          // equivalent tuple), so it skips the two placement laws; what the law
          // refuses answers through refuseHeapValue/refuseValueStructPlacement
          // or the keyRefusal walk the table instantiation runs.
          const litKeyOk = this.keyRefusal(kt, new Set<string>(), entry.key.span) === undefined;
          if (!litKeyOk) {
            this.refuseHeapValue(kt, entry.key.span, `map literal '${typeName(kt)}' key`);
            this.refuseValueStructPlacement(kt, entry.key.span, "collection element");
          }
          keyType = kt;
        } else {
          this.unify(kt, keyType, entry.key.span, "map literal key", entry.key);
        }
      }
      const vtRaw = this.checkExpr(entry.value, valType);
      const vt =
        valType !== undefined && vtRaw.kind !== "error" && !typesEqual(vtRaw, valType)
          ? this.unify(vtRaw, valType, entry.value.span, "map literal value", entry.value)
          : vtRaw;
      if (vt.kind === "error") continue;
      if (valType === undefined) {
        this.refuseHeapValue(vt, entry.value.span, `map literal '${typeName(vt)}' value`);
        this.refuseValueStructPlacement(vt, entry.value.span, "collection element");
        valType = vt;
      } else {
        this.unify(vt, valType, entry.value.span, "map literal value", entry.value);
      }
    }
    return {
      kind: "map",
      key: keyType ?? this.ctx.i32,
      val: valType ?? this.ctx.i32,
    };
  }

  /**
   * A set literal `{a, b, ...}`. The element type follows the array rule:
   * the expectation's element type when one is written, otherwise the first
   * element's, with every other element unified against it. `{}` is the
   * EMPTY MAP, not a set — the empty set is `Set.new()` (same default
   * element type as `set_new()`, Set[i32], when no expectation is written).
   */
  checkSetLitExpr(expr: SetLitExpr, expected: RhoType | undefined): RhoType {
    const expectedElem =
      expected !== undefined && expected.kind === "set" ? expected.elem : undefined;
    if (expr.elems.length === 0) {
      return { kind: "set", elem: expectedElem ?? this.ctx.i32 };
    }
    let firstType = this.checkExpr(expr.elems[0]!, expectedElem);
    if (firstType.kind === "error") {
      for (let i = 1; i < expr.elems.length; i++) this.checkExpr(expr.elems[i]!, undefined);
      return { kind: "error" };
    }
    // The element IS the key: an accepted composite element (the key-type
    // law) boxes, so it skips the two placement laws; what the law refuses
    // answers through them or the keyRefusal walk.
    const setElemOk = this.keyRefusal(firstType, new Set<string>(), expr.elems[0]!.span) === undefined;
    if (!setElemOk) {
      this.refuseHeapValue(firstType, expr.elems[0]!.span, `set literal of '${typeName(firstType)}' elements`);
      this.refuseValueStructPlacement(firstType, expr.elems[0]!.span, "collection element");
    }
    // The expectation joins through the lossless widening, exactly the
    // array literal's first-element law.
    if (expectedElem !== undefined) {
      const joined = this.unify(firstType, expectedElem, expr.elems[0]!.span, "set literal element", expr.elems[0]!);
      if (joined.kind === "error") return { kind: "error" };
      firstType = joined;
    }
    for (let i = 1; i < expr.elems.length; i++) {
      const t = this.checkExpr(expr.elems[i]!, firstType);
      if (t.kind !== "error") {
        this.unify(t, firstType, expr.elems[i]!.span, "set literal element", expr.elems[i]!);
      }
    }
    return { kind: "set", elem: firstType };
  }

  checkStructLitExpr(expr: StructLitExpr, expected: RhoType | undefined): RhoType {
    let structType: StructType | undefined;
    /** Field values whose type the inference pass already recorded. */
    let preChecked: Set<Expr> | undefined;
    // The struct update's base (`P { x: 7, ..base }`): checked like any
    // expression, then pinned to the SAME struct (nominal def identity —
    // rho has no subtype question for the update to answer). With a base
    // present the unlisted fields come from it, so the missing-field law
    // stands down; a listed field still overrides in written order.
    const checkBase = (expectedBase: RhoType | undefined): void => {
      if (expr.base === undefined) return;
      const bt = this.checkExpr(expr.base, expectedBase);
      if (
        expectedBase !== undefined &&
        bt.kind !== "error" &&
        !(bt.kind === "struct" && expectedBase.kind === "struct" && bt.def === expectedBase.def)
      ) {
        this.error(
          `struct update '..' needs a base of type '${typeName(expectedBase)}', found '${typeName(bt)}'`,
          expr.base.span,
        );
      }
    };
    // A punned field (`P { x }` for `P { x: x }`) puns the binding of the
    // same name: the parser desugared it to the longhand ident, so the pun
    // needs that name to resolve in scope. Every name the identifier could
    // resolve to counts — a local, a function value, an overload set, a
    // generic function (the pun then fails like the longhand: the value is
    // checked and the ordinary diagnostics fire). The distinction only
    // shapes the missing-field voice below, where neither field nor binding
    // is one pointed diagnostic instead of the longhand pair; everywhere
    // else the pun behaves exactly like the longhand it abbreviates.
    const punnableBinding = (name: string): boolean =>
      this.lookupLocal(name) !== undefined ||
      this.functions.has(name) ||
      this.overloadSets.has(name) ||
      this.genericFns.has(name) ||
      (name === "None" && !this.functions.has("None") && !this.hasUserVariantNamed("None"));

    if (expr.typeArgs !== undefined && expr.typeArgs.length > 0 && expr.name === "Slice") {
      // `Slice[T] { ... }` with explicit arguments names the view's
      // anonymous group: refused — a slice has no literal, its creator is
      // the slice operator.
      this.error(
        "a slice has no literal or constructor: a slice is a borrowing three-i32 view built by slicing — write 'xs[start..end]' over an Array[T]/Bytes binding",
        expr.nameSpan,
        "E0222",
      );
      for (const field of expr.fields) this.checkExpr(field.value, undefined);
      checkBase(undefined);
      return { kind: "error" };
    }
    if (expr.typeArgs !== undefined && expr.typeArgs.length > 0) {
      // Explicit type arguments: Pair[i32] { ... }.
      const genericDecl = this.genericStructs.get(expr.name);
      if (genericDecl === undefined) {
        this.error(
          `struct '${expr.name}' is not generic and takes no type arguments`,
          expr.nameSpan,
          "E0227",
        );
        for (const field of expr.fields) this.checkExpr(field.value, undefined);
        checkBase(undefined);
        return { kind: "error" };
      }
      if (expr.typeArgs.length !== genericDecl.typeParams!.length) {
        this.error(
          `type '${genericDecl.name}' expects ${genericDecl.typeParams!.length} type argument(s), found ${expr.typeArgs.length}`,
          expr.nameSpan,
          "E0227",
        );
        for (const field of expr.fields) this.checkExpr(field.value, undefined);
        checkBase(undefined);
        return { kind: "error" };
      }
      // The literal's argument list maps onto the parameters IN WRITTEN
      // ORDER: a type slot takes a type, a `const` slot a constant
      // expression (the const-argument law). Each distinct tuple — constants
      // included — is its own instance.
      const slots = this.resolveTypeArgSlots(
        genericDecl,
        expr.typeArgs,
        expr.nameSpan,
        `the type arguments of '${genericDecl.name}'`,
      );
      if (slots === undefined || slots.args.some((a) => a.kind === "error")) {
        for (const field of expr.fields) this.checkExpr(field.value, undefined);
        checkBase(undefined);
        return { kind: "error" };
      }
      const instantiated = this.instantiateUserType(genericDecl, slots.args, expr.nameSpan, slots.constArgs);
      if (instantiated.kind !== "struct") {
        for (const field of expr.fields) this.checkExpr(field.value, undefined);
        checkBase(undefined);
        return { kind: "error" };
      }
      structType = instantiated;
    } else {
      const registered = this.ctx.lookup(expr.name);
      if (registered !== undefined && registered.kind === "struct") {
        // `Slice[i32] { ... }` names the view's anonymous group: refused —
        // a slice has no literal, its creator is the slice operator.
        if (registered.def.slice !== undefined) {
          this.refuseSlicePlacement(registered, expr.nameSpan, "construction");
          for (const field of expr.fields) this.checkExpr(field.value, undefined);
          checkBase(undefined);
          return { kind: "error" };
        }
        structType = registered;
      } else if (this.genericStructs.has(expr.name)) {
        // A generic struct literal without explicit arguments takes its type
        // arguments from the expectation when one is written ...
        const expectedStruct =
          expected !== undefined &&
          expected.kind === "struct" &&
          expected.def.genericBase === expr.name
            ? expected
            : undefined;
        if (expectedStruct !== undefined) {
          structType = expectedStruct;
        } else {
          // ... and otherwise from the field value types.
          const decl = this.genericStructs.get(expr.name)!;
          const bindings = new Map<string, RhoType | undefined>(
            decl.typeParams!.map((p) => [p, undefined]),
          );
          // Declared fields by name, first occurrence winning (the duplicate
          // declaration is already a reported error): one scan instead of a
          // rescan per written field, which made wide literals O(F^2).
          const declFieldsByName = new Map<string, (typeof decl.fields)[number]>();
          for (const declField of decl.fields) {
            if (!declFieldsByName.has(declField.name)) declFieldsByName.set(declField.name, declField);
          }
          preChecked = new Set<Expr>();
          for (const field of expr.fields) {
            const declField = declFieldsByName.get(field.name);
            if (declField === undefined) {
              // Unknown-field error below — but a punned name with no
              // binding to pun stays silent here: the missing-field
              // diagnostic below names the pun in its extended voice, and
              // the desugared value's undefined-variable would only double
              // it.
              if (!(field.punned === true && !punnableBinding(field.name))) {
                this.checkExpr(field.value, undefined);
              }
              continue;
            }
            const valueType = this.checkExpr(field.value, undefined);
            preChecked.add(field.value);
            this.inferFromArg(declField.type, valueType, bindings, field.value.span, `field '${field.name}'`);
          }
          let unbound = false;
          for (const [name, bound] of bindings) {
            if (bound === undefined) {
              unbound = true;
              bindings.set(name, this.ctx.i32); // recovery default
            }
          }
          if (unbound) {
            const params = decl.typeParams!.join(", ");
            this.error(
              `cannot infer the type arguments of generic struct '${expr.name}' from its fields; add a type annotation such as 'let p: ${expr.name}[${params}]' or write '${expr.name}[${params}] { ... }'`,
              expr.nameSpan,
              "E0226",
            );
            // No recovery instantiation: the field types would re-resolve
            // against recovered arguments nothing wrote (an unpinned const
            // parameter has no value to fold, an unpinned type parameter
            // rides i32), and every diagnostic past this point — the
            // declaration's own `[T; N]` reporting its parameter nameless,
            // a field mismatch against the recovered shape — would be
            // derivative of the missing annotation. The fields were checked
            // for effect above; the literal degrades to error exactly the
            // way a failed instantiation does, and the E0226 is the one
            // diagnostic. (A declaration with a const parameter always
            // lands here: inference never binds one — a constant is not
            // derivable from the fields.)
            for (const field of expr.fields) {
              if (!preChecked.has(field.value)) this.checkExpr(field.value, undefined);
            }
            checkBase(undefined);
            return { kind: "error" };
          }
          const instantiated = this.instantiateUserType(
            decl,
            [...bindings.values()] as RhoType[],
            expr.nameSpan,
          );
          if (instantiated.kind !== "struct") {
            for (const field of expr.fields) {
              if (!preChecked.has(field.value)) this.checkExpr(field.value, undefined);
            }
            checkBase(undefined);
            return { kind: "error" };
          }
          structType = instantiated;
        }
      } else if (expr.name === "TrapInfo") {
        // The panic hook's `TrapInfo` (bare — the struct takes no type
        // arguments): the compiler-provided struct materializes on first
        // construction, the same on-demand law the type spellings follow.
        // Only the intrinsic module's fire path builds one.
        structType = this.ctx.getOrCreateTrapInfo();
      } else {
        this.error(this.notAStructNameRow(expr.name), expr.nameSpan);
        for (const field of expr.fields) this.checkExpr(field.value, undefined);
        checkBase(undefined);
        return { kind: "error" };
      }
    }

    const provided = new Map<string, number>();
    for (const field of expr.fields) {
      if (provided.has(field.name)) {
        this.error(
          `duplicate field '${field.name}' in struct literal '${expr.name}'`,
          field.nameSpan,
        );
      }
      provided.set(field.name, 1);
      const defFieldIndex = structFieldIndex(structType.def, field.name);
      if (defFieldIndex < 0) {
        if (field.punned === true && !punnableBinding(field.name)) {
          // A bare identifier that is neither a field of the struct nor a
          // binding in scope: one pointed diagnostic names both failures of
          // the pun instead of the longhand pair (no such field + an
          // undefined variable for the desugared value, which stays
          // unchecked here).
          this.error(
            `'${field.name}' is not a field of struct '${expr.name}' and there is no binding '${field.name}' to pun`,
            field.nameSpan,
          );
        } else {
          this.error(
            `struct '${expr.name}' has no field '${field.name}'${this.didYouMean(field.name, structType.def.fields.map((f) => f.name))}`,
            field.nameSpan,
          );
          this.checkExpr(field.value, undefined);
        }
      } else {
        const defField = structType.def.fields[defFieldIndex]!;
        const valueType =
          preChecked !== undefined && preChecked.has(field.value)
            ? this.typeOf.get(field.value) ?? { kind: "error" as const }
            : this.checkExpr(field.value, defField.type);
        this.unify(valueType, defField.type, field.value.span, `field '${field.name}'`, field.value);
      }
    }

    checkBase(structType);

    for (const defField of structType.def.fields) {
      if (!provided.has(defField.name) && expr.base === undefined) {
        this.error(
          `missing field '${defField.name}' in struct literal '${expr.name}'`,
          expr.nameSpan,
        );
      }
    }

    return structType;
  }

};
}
