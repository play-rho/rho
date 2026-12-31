// The type checker, builtin calls: constructor sugar, builtin statics and the builtin function table.

import { CallExpr, ClosureExpr, Expr, IdentExpr, InterpStringExpr, PathExpr, StringLitExpr } from "../ast.js";
import { Span } from "../span.js";
import {
  EnumType,
  RhoType,
  alignOfType,
  inlineEnumGuardSlots,
  isFixArray,
  isFormattable,
  isHeap,
  packedFieldSize,
  packedScalarByteWidth,
  sizeOfType,
  typeName,
  typeName as displayTypeNameOf,
  typesEqual,
  valueStructMembers,
} from "../types.js";
import { CaptureRecorder, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { staticStringLiteral } from "./diverges.js";
import { unescapeStringLiteral } from "../lexer.js";
import { structFieldIndex, valueStructFieldSpan } from "../types.js";
import { ATOMIC_PRIMITIVES, RAW_PRIMITIVES } from "./naming-lints.js";
import { BuiltinCallInfo } from "./records.js";
import { SIMD_FAMILY_CONVERSIONS, SIMD_FAMILY_SPLATS, isSimdFamilyHead, simdFamilyHeadOf } from "./surfaces.js";

export function WithBuiltinCalls<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * The sharing law behind `Array.new(count, fill)` and the `[v; N]` repeat
   * literal: `fill` evaluates ONCE and every slot holds THAT value, so its
   * type must be value-semantic or immutable. Scalars, `byte`, `char`,
   * `bool`, `string`, tuples and enums pass (a string, an enum object or a
   * tuple is shared, and none exposes a way to mutate it in place — tuple
   * fields are immutable, "bind a new tuple instead"). Mutable reference
   * types — struct, `Array`, `Map`, `Set`, `Bytes`, `dyn` — are refused with
   * the tabulate spelling named as the fix: every slot would alias one
   * object. A fn value never reaches this law: a fn-typed second argument IS
   * the tabulate overload (called per index), so there is no fn fill to
   * refuse.
   */
  /**
   * The one voice every type-less collection construction speaks (E0224):
   * the constructor spelled, the explicit-type-arguments fix, the fill
   * overload when the collection has one, and a concrete annotation example
   * (the plain integer default, written out — nothing applies it silently).
   * The LSP's quick fix parses the annotation's type out of that clause.
   */
  collectionTypeInfoRefusal(head: string, typeArgsSpelling: string, fillSpelling?: string, annotationExample?: string, bindingName = "xs"): string {
    const fillClause = fillSpelling !== undefined ? `, '${fillSpelling}' to fill it` : "";
    const annotateClause = annotationExample !== undefined ? `, or annotate the binding ('let ${bindingName}: ${annotationExample}')` : ", or annotate the binding";
    return `${head} has no type information: collections do not default to i32 — write '${typeArgsSpelling}' with the element type${fillClause}${annotateClause}`;
  }

  refuseMutableFillValue(t: RhoType, span: Span): boolean {
    const mutableRef =
      (t.kind === "struct" && t.def.value !== true && t.def.isTuple !== true) ||
      t.kind === "array" ||
      t.kind === "map" ||
      t.kind === "set" ||
      t.kind === "bytes" ||
      t.kind === "dyn";
    if (!mutableRef) return true;
    this.error(
      `'${typeName(t)}' is a mutable reference type: every slot would alias one object; build the elements with Array.new(n, fn(i) => …)`,
      span,
      "E0220",
    );
    return false;
  }

  /**
   * The element laws a derived element type must pass before an array of it
   * can exist — the ordinary collection-element family (the value-struct
   * E0220 carrier; a SIMD vector element rides the one-member group slot).
   * Returns the element type
   * unchanged when legal, the error type when refused (the diagnostic is
   * already on the tape).
   */
  checkArrayElemLaws(elem: RhoType, span: Span): RhoType {
    if (!this.refuseGroupArrayElem(elem, span, `array of '${typeName(elem)}' elements`)) {
      return { kind: "error" };
    }
    // A GUARDED inline enum element mints its array tag here, beside the
    // gate — the same law the `Array[T]` type-expression slot applies: a
    // DERIVED element type (an un-annotated `Array.new(count, fill)`, a
    // tabulate's fn return) never names the type expression, so the choke
    // point alone left every derived spelling's array under the plain
    // scalar tag — the disposal walk's guarded arm was dead code for it and
    // the elements leaked at the buffer's death.
    if (elem.kind === "enum" && elem.def.inline === true && inlineEnumGuardSlots(elem.def).length > 0) {
      this.ctx.guardedGroupArrayTagFor(elem.def);
    }
    return elem;
  }

  /**
   * The two-argument constructor forms `Array.new(count, fill)` and
   * `Array.new(count, fn(i) => …)`. `count` unifies with i32 in both. The
   * second argument's shape picks the overload: a closure expression (either
   * spelling) or any fn-typed value is the TABULATE overload — the function
   * is called once per index `0..count`, so each slot is a fresh value and
   * the element type is the function's return; anything else is the FILL
   * overload — the value evaluates once and every slot holds it, so the
   * value's type must pass `refuseMutableFillValue` and the ordinary
   * collection-element laws. With an expected element type (the context's
   * `Array[T]`) the fill checks against it; without one the fill's own type
   * decides (the same inference the array literal's first element carries).
   * The answer names the overload so the lowerer emits the matching shape.
   */
  checkArrayNewFilled(
    expr: CallExpr,
    countArg: Expr,
    fillArg: Expr,
    elemExpected: RhoType | undefined,
  ): { elem: RhoType; tabulate: boolean } | undefined {
    const countType = this.checkExpr(countArg, this.ctx.i32);
    this.unify(countType, this.ctx.i32, countArg.span, "Array.new count", countArg);
    // A closure argument is the tabulate spelling by shape; a fn-typed value
    // (a local holding a closure or a first-class fn) tabulates the same way,
    // so both overloads share the "call it per index" reading and no fill of
    // function values exists to alias.
    if (fillArg.kind === "ClosureExpr") {
      const expected =
        fillArg.light !== undefined
          ? this.lightClosureFnExpected(fillArg, [this.ctx.i32])
          : undefined;
      const ft = this.checkExpr(fillArg, expected);
      if (ft.kind === "error") return undefined;
      if (ft.kind !== "fn") {
        this.error(
          `Array.new's closure form takes a one-parameter function '(i32) -> T', found '${typeName(ft)}'`,
          fillArg.span,
          "E0225",
        );
        return undefined;
      }
      if (ft.params.length !== 1) {
        this.error(
          `Array.new's tabulate form takes a one-parameter function '(i32) -> T', found ${ft.params.length} parameter(s)`,
          fillArg.span,
          "E0225",
        );
        return undefined;
      }
      this.unify(ft.params[0]!, this.ctx.i32, fillArg.span, "Array.new closure index");
      if (ft.ret.kind === "error") return undefined;
      const elem = this.checkArrayElemLaws(ft.ret, fillArg.span);
      if (elem.kind === "error") return undefined;
      this.builtinCalls.set(expr, { kind: "array_new_tabulate", isMethod: false, typeArgs: [elem] });
      return { elem, tabulate: true };
    }
    const fillType = this.checkExpr(fillArg, elemExpected);
    if (fillType.kind === "error") return undefined;
    if (fillType.kind === "fn") {
      // A fn-typed non-closure (a local, a parameter) tabulates like the
      // closure spelling: the expected element, when written, pins the
      // return; otherwise the fn's own return decides.
      if (fillType.params.length !== 1) {
        this.error(
          `Array.new's tabulate form takes a one-parameter function '(i32) -> T', found ${fillType.params.length} parameter(s)`,
          fillArg.span,
          "E0225",
        );
        return undefined;
      }
      this.unify(fillType.params[0]!, this.ctx.i32, fillArg.span, "Array.new closure index");
      if (elemExpected !== undefined) {
        this.unify(fillType.ret, elemExpected, fillArg.span, "Array.new tabulate element");
      }
      if (fillType.ret.kind === "error") return undefined;
      const elem = this.checkArrayElemLaws(fillType.ret, fillArg.span);
      if (elem.kind === "error") return undefined;
      this.builtinCalls.set(expr, { kind: "array_new_tabulate", isMethod: false, typeArgs: [elem] });
      return { elem, tabulate: true };
    }
    const elem = elemExpected ?? fillType;
    if (elemExpected !== undefined) {
      this.unify(fillType, elemExpected, fillArg.span, "Array.new fill", fillArg);
    }
    const lawful = this.checkArrayElemLaws(elem, fillArg.span);
    if (lawful.kind === "error") return undefined;
    if (!this.refuseMutableFillValue(fillType, fillArg.span)) return undefined;
    this.builtinCalls.set(expr, { kind: "array_new_fill", isMethod: false, typeArgs: [lawful] });
    return { elem: lawful, tabulate: false };
  }

  /**
   * The `Type.new()` constructor sugar on the builtin collection type names
   * and the weak-reference constructor `Weak.new(v)`. Returns the checked
   * type and registers the lowering exactly as the bare builtin spelling
   * does, or undefined when the receiver is not a builtin type name (the
   * ordinary method-call path reports it).
   */
  tryCheckConstructorSugar(
    expr: CallExpr,
    typeName: string,
    expected: RhoType | undefined,
  ): RhoType | undefined {
    // Explicit type arguments pin the instantiation: `Map.new[K, V]()` names
    // its key and value types at the site, so the expected type does not
    // arbitrates and the i32 defaults never apply. The list resolves through
    // the ordinary type resolver (a synthesized `Map[K, V]` type expression),
    // so every placement law and voice it carries — heap-value slots,
    // hashable keys, value-struct elements — applies unchanged. `Bytes` and
    // `Weak` take no type arguments (Bytes is not generic; Weak's T follows
    // the argument's type); any other receiver is no sugar at all and falls
    // through to the method path.
    if (expr.typeArgs !== undefined) {
      const argsSpan = this.typeArgsSpan(expr);
      if (typeName === "Bytes" || typeName === "Weak") {
        this.error(`type '${typeName}' takes no type arguments`, argsSpan, "E0227");
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      if (typeName !== "Array" && typeName !== "Map" && typeName !== "Set") {
        return undefined;
      }
      const pinned = this.resolveTypeExpr({
        kind: "NamedType",
        name: typeName,
        typeArgs: expr.typeArgs,
        span: argsSpan,
      });
      if (pinned.kind === "error") {
        for (const a of expr.args) this.checkExpr(a, undefined);
        return pinned;
      }
      // Array's two-argument forms ride the explicit-type-args spelling too:
      // `Array.new[T](count, fill)` / `Array.new[T](count, fn(i) => …)` — the
      // pinned element replaces the inference the annotation would carry.
      // Map and Set keep the 0-or-1 capacity-hint surface.
      if (pinned.kind === "array" && expr.args.length === 2) {
        const filled = this.checkArrayNewFilled(expr, expr.args[0]!, expr.args[1]!, pinned.elem);
        if (filled === undefined) return { kind: "error" };
        this.unify(filled.elem, pinned.elem, expr.span, `${typeName}.new element`);
        return pinned;
      }
      if (expr.args.length > 1) {
        this.error(`${typeName}.new expects 0, 1 or 2 argument(s), found ${expr.args.length}`, expr.span, "E0225");
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      const capArg = expr.args.length === 1 ? expr.args[0]! : undefined;
      if (capArg !== undefined) {
        const nt = this.checkExpr(capArg, this.ctx.i32);
        this.unify(nt, this.ctx.i32, capArg.span, `${typeName}.new capacity`);
      }
      switch (pinned.kind) {
        case "array": {
          if (capArg !== undefined) {
            this.builtinCalls.set(expr, { kind: "array_new_cap", isMethod: false, typeArgs: [pinned.elem] });
          } else {
            this.builtinCalls.set(expr, { kind: "array_new", isMethod: false, typeArgs: [pinned.elem] });
          }
          return pinned;
        }
        case "map": {
          if (capArg !== undefined) {
            this.builtinCalls.set(expr, {
              kind: "map_new_cap",
              isMethod: false,
              typeArgs: [pinned.key, pinned.val],
            });
          } else {
            this.builtinCalls.set(expr, { kind: "map_new", isMethod: false, typeArgs: [pinned.key, pinned.val] });
          }
          return pinned;
        }
        case "set": {
          if (capArg !== undefined) {
            this.builtinCalls.set(expr, { kind: "set_new_cap", isMethod: false, typeArgs: [pinned.elem] });
          } else {
            this.builtinCalls.set(expr, { kind: "set_new", isMethod: false, typeArgs: [pinned.elem] });
          }
          return pinned;
        }
        default:
          // The resolver guarantees Array/Map/Set resolve to their own kinds;
          // anything else is an internal inconsistency and poisons the site.
          return { kind: "error" };
      }
    }
    switch (typeName) {
      case "Array": {
        // The zero-arg form is the bare array_new(); the one-arg form is the
        // preallocating constructor — a fresh, EMPTY array (rho has no default
        // value for a generic T to fill it with) whose buffer is sized for `n`
        // appends before the next growth, exactly the `Bytes.new(n)` law. The
        // runtime clamps small and negative counts to the same 4-slot starter
        // buffer the plain form allocates (a capacity HINT clamps; the
        // two-argument forms below take a LENGTH, which traps on a negative).
        // Both need the element type from an `Array[T]` expectation — nothing
        // defaults silently to i32 (E0224).
        if (expr.args.length <= 1) {
          if (expected === undefined) {
            this.error(this.collectionTypeInfoRefusal("Array.new", "Array.new[C]()", "Array.new(count, fill)", "Array[i32] = Array.new()"), expr.span, "E0224");
            if (expr.args.length === 1) this.checkExpr(expr.args[0]!, undefined);
            return { kind: "error" };
          }
          const elem = expected.kind === "array" ? expected.elem : this.ctx.i32;
          if (expr.args.length === 0) {
            this.builtinCalls.set(expr, { kind: "array_new", isMethod: false, typeArgs: [elem] });
          } else {
            const nt = this.checkExpr(expr.args[0]!, this.ctx.i32);
            this.unify(nt, this.ctx.i32, expr.args[0]!.span, "Array.new capacity", expr.args[0]!);
            this.builtinCalls.set(expr, { kind: "array_new_cap", isMethod: false, typeArgs: [elem] });
          }
          return { kind: "array", elem };
        }
        if (expr.args.length === 2) {
          // The fill / tabulate overloads: `Array.new(count, fill)` paints
          // every slot with one value evaluated once; `Array.new(count,
          // fn(i) => …)` calls the closure per index so each slot is fresh.
          const elem = expected !== undefined && expected.kind === "array" ? expected.elem : undefined;
          const filled = this.checkArrayNewFilled(expr, expr.args[0]!, expr.args[1]!, elem);
          if (filled === undefined) return { kind: "error" };
          return { kind: "array", elem: filled.elem };
        }
        this.error(`Array.new expects 0, 1 or 2 argument(s), found ${expr.args.length}`, expr.span, "E0225");
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      case "Map": {
        // The zero-arg form is the bare map_new(); the one-arg form passes a
        // capacity HINT: the hash table pre-sizes to at least `n` slots
        // before its first growth, so building a known-size map skips the
        // doubling chain. Behavior with fewer or more entries is exactly
        // the plain form's (the growth law is untouched), and the hint itself
        // is not observable from rho code.
        if (expr.args.length <= 1) {
          if (expected === undefined) {
            this.error(this.collectionTypeInfoRefusal("Map.new", "Map.new[K, V]()", undefined, "Map[string, i32] = Map.new()", "m"), expr.span, "E0224");
            if (expr.args.length === 1) this.checkExpr(expr.args[0]!, undefined);
            return { kind: "error" };
          }
          const key = expected.kind === "map" ? expected.key : this.ctx.i32;
          const val = expected.kind === "map" ? expected.val : this.ctx.i32;
          if (expr.args.length === 0) {
            this.builtinCalls.set(expr, { kind: "map_new", isMethod: false, typeArgs: [key, val] });
          } else {
            const nt = this.checkExpr(expr.args[0]!, this.ctx.i32);
            this.unify(nt, this.ctx.i32, expr.args[0]!.span, "Map.new capacity", expr.args[0]!);
            this.builtinCalls.set(expr, { kind: "map_new_cap", isMethod: false, typeArgs: [key, val] });
          }
          return { kind: "map", key, val };
        }
        this.error(`Map.new expects 0 or 1 argument, found ${expr.args.length}`, expr.span, "E0225");
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      case "Set": {
        // The zero-arg form is the bare set_new(); the one-arg form carries
        // the same capacity hint as `Map.new(n)` — the table pre-sizes, the
        // growth and dedup laws stay the plain form's own.
        if (expr.args.length <= 1) {
          if (expected === undefined) {
            this.error(this.collectionTypeInfoRefusal("Set.new", "Set.new[T]()", undefined, "Set[i32] = Set.new()", "s"), expr.span, "E0224");
            if (expr.args.length === 1) this.checkExpr(expr.args[0]!, undefined);
            return { kind: "error" };
          }
          const elem = expected.kind === "set" ? expected.elem : this.ctx.i32;
          if (expr.args.length === 0) {
            this.builtinCalls.set(expr, { kind: "set_new", isMethod: false, typeArgs: [elem] });
          } else {
            const nt = this.checkExpr(expr.args[0]!, this.ctx.i32);
            this.unify(nt, this.ctx.i32, expr.args[0]!.span, "Set.new capacity", expr.args[0]!);
            this.builtinCalls.set(expr, { kind: "set_new_cap", isMethod: false, typeArgs: [elem] });
          }
          return { kind: "set", elem };
        }
        this.error(`Set.new expects 0 or 1 argument, found ${expr.args.length}`, expr.span, "E0225");
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      case "Weak": {
        // The user surface of the weak_new primitive: `Weak.new(v)` takes the
        // one heap value and answers the non-owning Weak[T] observer. The
        // element type is the argument's own — there is nothing to infer from
        // an expected type that a wrong argument could not say better. The
        // same heap law the bare primitive carried: a weak reference points
        // at a heap object, so a scalar argument refuses (E0225).
        if (expr.args.length !== 1) {
          this.error(`Weak.new expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        const argType = this.checkExpr(expr.args[0]!, undefined);
        if (argType.kind === "error") return argType;
        if (!isHeap(argType)) {
          this.error(
            `Weak.new requires a heap-allocated value, found '${displayTypeNameOf(argType)}'`,
            expr.args[0]!.span,
            "E0225",
          );
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "weak_new", isMethod: false, typeArgs: [argType] });
        return { kind: "weak", inner: argType };
      }
      case "Bytes": {
        // The zero-arg form is the bare bytes_new(); the one-arg form
        // preallocates capacity for `n` appends before the next growth (the
        // runtime clamps small and negative values to the same 8-byte
        // starter buffer the plain form allocates). The two-argument form is
        // the fill constructor: a length-`count` buffer whose every byte is
        // `fill` — a LENGTH, not the one-arg form's capacity hint, so a
        // negative count traps instead of clamping (the same law
        // `Array.new(count, fill)` carries).
        if (expr.args.length === 0) {
          this.builtinCalls.set(expr, { kind: "bytes_new", isMethod: false });
          return this.ctx.bytes;
        }
        if (expr.args.length === 1) {
          const nt = this.checkExpr(expr.args[0]!, this.ctx.i32);
          this.unify(nt, this.ctx.i32, expr.args[0]!.span, "Bytes.new capacity", expr.args[0]!);
          this.builtinCalls.set(expr, { kind: "bytes_new_cap", isMethod: false });
          return this.ctx.bytes;
        }
        if (expr.args.length === 2) {
          const nt = this.checkExpr(expr.args[0]!, this.ctx.i32);
          this.unify(nt, this.ctx.i32, expr.args[0]!.span, "Bytes.new count", expr.args[0]!);
          const ft = this.checkExpr(expr.args[1]!, this.ctx.byte);
          this.unify(ft, this.ctx.byte, expr.args[1]!.span, "Bytes.new fill");
          this.builtinCalls.set(expr, { kind: "bytes_new_fill", isMethod: false });
          return this.ctx.bytes;
        }
        this.error(`Bytes.new expects 0, 1 or 2 argument(s), found ${expr.args.length}`, expr.span, "E0225");
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
      default:
        return undefined;
    }
  }

  /**
   * The layout constants (`sizeOf(T)`, `alignOf(T)`, `offsetOf(T, "field")`)
   * — compile-time answers, the packed layout's user surface. One voice for
   * all three: the callee names the constant, the first argument names a
   * TYPE (a registered struct or enum, or a primitive — the argument is
   * type position, never an expression: nothing evaluates, nothing
   * internes a string for `"field"`), and the answer is one i32 constant
   * recorded in `constCalls` for the constant folds and the lowering to
   * share. The laws, per constant:
   *
   * - `sizeOf(T)`: the value's byte size. A packed struct answers the
   *   packed byte total (the item's `size = 12` law); a value struct or
   *   fixed array answers its inline span; a heap struct answers its object
   *   size (the 12-byte header included — that IS the object's size); a
   *   primitive its byte width (`u16` 2, `bool` 1, `i64` 8). A value that
   *   rides one word (a heap reference) is 4 — `alignOf` says so too.
   * - `alignOf(T)`: the placement alignment. A packed struct answers 1 (the
   *   packed law's own answer); a value struct or fixed array the
   *   word-slot alignment its members dictate; every heap-typed value is a
   *   reference — 4.
   * - `offsetOf(T, "field")`: the field's byte offset in T. A packed
   *   struct's offsets run from 0 (no header, no padding — `offsetOf(Vertex,
   *   "u") == 8` in the item's example); a heap struct's from the object
   *   base (the absolute offset its layout record spells, header included);
   *   a value struct's from the group start. An unknown field refuses
   *   naming the struct and its fields (E0214, the layout family's code).
   *
   * A user declaration named `sizeOf` shadows the constants whole (the
   * builtin front door's law — the caller checked before this answers).
   */
  tryCheckLayoutConstCall(expr: CallExpr, name: string): RhoType | undefined {
    if (name !== "sizeOf" && name !== "alignOf" && name !== "offsetOf") return undefined;
    if (this.functions.has(name) || this.genericFns.has(name)) return undefined;
    const value = this.layoutConstAnswer(expr);
    if (value === undefined) return { kind: "error" };
    // One computed answer, every reader the same number: the constant
    // folds and the lowering read `constCalls`, the lowering also the
    // builtin record.
    this.constCalls.set(expr, value);
    this.typeOf.set(expr, this.ctx.i32);
    this.builtinCalls.set(expr, { kind: "layout_const", value, isMethod: false });
    return this.ctx.i32;
  }

  /**
   * The one evaluator the layout constants share: the call's shape and type
   * arguments resolve here, the answer is the compile-time number, and a
   * refused shape reports its own E0214 and answers undefined. Called from
   * the expression path (through `tryCheckLayoutConstCall`) and from the
   * constant-argument fold directly — a fixed-array length
   * (`[f32; sizeOf(Vertex) / 4]`) never reaches the expression checker, so
   * the fold must speak the same law.
   */
  layoutConstAnswer(expr: CallExpr): number | undefined {
    const name = expr.callee.kind === "IdentExpr" ? (expr.callee as IdentExpr).name : undefined;
    if (name !== "sizeOf" && name !== "alignOf" && name !== "offsetOf") return undefined;
    const answer = (value: number): number => value;
    void answer;
    // The type argument: a bare or module-qualified type name, or a
    // primitive name. Nothing else is a type here — the refusal names the
    // shape the slot takes (E0214).
    const typeArgExpr = expr.args[0];
    const resolveTypeArg = (): RhoType | undefined => {
      if (typeArgExpr === undefined) return undefined;
      let text: string | undefined;
      if (typeArgExpr.kind === "IdentExpr") text = (typeArgExpr as IdentExpr).name;
      else if (typeArgExpr.kind === "PathExpr") text = (typeArgExpr as PathExpr).segments.join(".");
      if (text === undefined) return undefined;
      const registered = this.ctx.lookup(text);
      if (registered !== undefined) {
        if (registered.kind === "prim" || registered.kind === "struct" || registered.kind === "enum") {
          return registered;
        }
      }
      // The compiler-provided `Range` materializes on first naming (the
      // TrapInfo law) — the name is taken before any user declaration, so a
      // lookup miss here is always the builtin's spelling.
      if (text === "Range") return this.ctx.getOrCreateRange();
      return undefined;
    };
    if (name === "offsetOf") {
      const second = expr.args[1];
      if (expr.args.length !== 2 || second === undefined || second.kind !== "StringLitExpr") {
        this.error(
          `'offsetOf' takes a type and a field name in quotes — offsetOf(Vertex, "u"); the field name is a compile-time question, no string value crosses here`,
          expr.callee.span,
          "E0214",
        );
        return undefined;
      }
    } else if (expr.args.length !== 1) {
      this.error(
        `'${name}' takes exactly one argument — the type it answers (${name}(Vertex), the type written in type position)`,
        expr.callee.span,
        "E0214",
      );
      return undefined;
    }
    const t = resolveTypeArg();
    if (t === undefined) {
      this.error(
        `'${name}' answers a type's layout — write a type name in the argument (${name}(Vertex), a struct, enum or primitive name)`,
        (typeArgExpr ?? expr.callee).span,
        "E0214",
      );
      return undefined;
    }
    if (name === "sizeOf") {
      // A packed struct answers the packed byte total; a group the inline
      // span; a heap struct the object size; a primitive the byte width.
      if (t.kind === "prim") {
        return packedScalarByteWidth(t) ?? 4; // string/unit ride a reference/unit — the reference is 4
      }
      if (t.kind === "struct") {
        if (t.def.packed === true) return packedFieldSize(t);
        if (t.def.value === true) return sizeOfType(t);
        return t.def.size; // a heap struct's object size, header included
      }
      if (t.kind === "enum") return t.def.size;
      return 4; // a heap reference rides one word
    }
    if (name === "alignOf") {
      if (t.kind === "prim") {
        return packedScalarByteWidth(t) ?? 4;
      }
      if (t.kind === "struct" && t.def.packed === true) return 1;
      if (t.kind === "struct" || t.kind === "enum") return alignOfType(t);
      return 4;
    }
    // offsetOf(T, "field")
    const fieldName = unescapeStringLiteral((expr.args[1] as StringLitExpr).value);
    if (t.kind !== "struct") {
      this.error(
        `'offsetOf' answers a struct's field offset — '${typeName(t)}' has no fields to name${t.kind === "enum" ? " (an enum's payload offsets ride its variant slots, not a field name)" : ""}`,
        expr.callee.span,
        "E0214",
      );
      return undefined;
    }
    const fields = t.def.fields;
    const fieldIndex = structFieldIndex(t.def, fieldName);
    if (fieldIndex === -1) {
      const known = fields.map((f) => `'${f.name}'`).join(", ");
      this.error(
        `struct '${typeName(t)}' has no field '${fieldName}' — its fields are ${known === "" ? "(none)" : known}`,
        expr.args[1]!.span,
        "E0214",
      );
      return undefined;
    }
    // A packed (or any value) struct: the field's first member's offset,
    // from the group start (a packed def's member offsets ARE the packed
    // byte offsets — `offsetOf(Vertex, "u")` answers 8 in the item's
    // example). A heap struct: the field's absolute object offset (the
    // header included — the layout record's own number).
    if (t.def.value === true) {
      const members = valueStructMembers(t.def);
      const span = valueStructFieldSpan(t.def, fieldName);
      const member = span !== undefined ? members[span.start] : undefined;
      return member !== undefined ? member.offset : 0;
    }
    return fields[fieldIndex]!.offset;
  }

  /**
   * The static builtins a primitive type name carries: the float
   * bit-reinterpretation constructors (`f64.fromBits(b)`, `f32.fromBits(b)`
   * — the user surface of the f64_from_bits/f32_from_bits primitives) and
   * the string namespace's conversions (`string.fromBytes(b)`,
   * `string.fromBytesLossy(b)`, `string.intoBytes(s)`). Each routes to the
   * same builtin dispatch the qualified snake spelling used, under the
   * camelCase path as the shadow key. Called from the method-call path
   * before the receiver is checked (a type name names no local) and from
   * the two-segment path-call route; `undefined` here means "not a builtin
   * static" and the ordinary voices answer.
   */
  tryCheckBuiltinStatic(
    expr: CallExpr,
    head: string,
    member: string,
    expected: RhoType | undefined,
  ): RhoType | undefined {
    if (head === "f64" && member === "fromBits") {
      return this.tryCheckBuiltinFn(expr, "f64_from_bits", expected, "f64.fromBits");
    }
    if (head === "f32" && member === "fromBits") {
      return this.tryCheckBuiltinFn(expr, "f32_from_bits", expected, "f32.fromBits");
    }
    // The 16-bit float storage types' statics: `fromBits(b)`
    // moves the 16-bit pattern as an i32 word without conversion; `fromF32(x)`
    // rounds to nearest even, answers an infinity of the argument's sign on
    // overflow, reaches zero through the subnormals on underflow, and
    // answers the target width's canonical quiet NaN for a NaN input.
    if ((head === "f16" || head === "bf16") && (member === "fromBits" || member === "fromF32")) {
      const half = this.ctx.lookup(head);
      if (half !== undefined && half.kind === "prim") {
        const argType = member === "fromBits" ? this.ctx.i32 : this.ctx.f32;
        if (expr.args.length !== 1) {
          this.error(
            `${head}.${member} expects 1 argument, found ${expr.args.length}`,
            expr.span,
            "E0225",
          );
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, argType);
        this.unify(at, argType, expr.args[0]!.span, `${head}.${member} argument`);
        this.builtinCalls.set(expr, {
          kind: member === "fromBits" ? "half_from_bits" : "half_from_f32",
          isMethod: false,
          argType: half,
          halfKind: head as "f16" | "bf16",
        });
        return half;
      }
    }
    if (head === "string") {
      if (member === "fromBytes") {
        return this.tryCheckBuiltinFn(expr, "str_from_bytes", expected, "string.fromBytes");
      }
      if (member === "fromBytesLossy") {
        return this.tryCheckBuiltinFn(expr, "str_from_bytes_lossy", expected, "string.fromBytesLossy");
      }
      if (member === "intoBytes") {
        return this.tryCheckBuiltinFn(expr, "str_into_bytes", expected, "string.intoBytes");
      }
      // The snake spellings of the two decode primitives route through the
      // same dispatch, so the std-only law answers them exactly as it answers
      // the bare names: refused outside std with the camelCase spelling in
      // the message, resolved inside std where the runtime's own vocabulary
      // stays legal.
      if (member === "from_bytes") {
        return this.tryCheckBuiltinFn(expr, "str_from_bytes", expected, "string.from_bytes");
      }
      if (member === "from_bytes_lossy") {
        return this.tryCheckBuiltinFn(expr, "str_from_bytes_lossy", expected, "string.from_bytes_lossy");
      }
    }
    // The lane-typed vector primitives' associated functions. The splat is
    // the scalar-to-vector constructor of the typed surface
    // (`F32x4.splat(x)`, `I16x8.splat(x: i32)` — the narrow splats keep the
    // i32 argument and the low-bits law, exactly like the raw spellings):
    // the type name IS the whole family list the raw spelling repeated in
    // every method name. The lowering records the same simd splat op the raw
    // spelling records, so a constant argument keeps the `v128.const` fold.
    if (isSimdFamilyHead(head)) {
      const lanes = simdFamilyHeadOf(head);
      if (lanes !== undefined) {
        if (member === "splat") {
          if (this.simdGateFired(`${head}.${member}`, expr)) return { kind: "error" };
          const splat = SIMD_FAMILY_SPLATS.get(lanes)!;
          const recvCtx =
            splat.recv === "f32" ? this.ctx.f32 : splat.recv === "f64" ? this.ctx.f64 : splat.recv === "i64" ? this.ctx.i64 : this.ctx.i32;
          if (expr.args.length !== 1) {
            this.error(
              `${head}.${member} expects 1 argument, found ${expr.args.length}`,
              expr.span,
              "E0225",
            );
            for (const a of expr.args) this.checkExpr(a, undefined);
            return { kind: "error" };
          }
          const at = this.checkExpr(expr.args[0]!, recvCtx);
          this.unify(at, recvCtx, expr.args[0]!.span, `${head}.${member} argument`);
          this.builtinCalls.set(expr, { kind: "simd", isMethod: false, simdOp: splat.op, simdLanes: lanes });
          return this.ctx.simd(lanes);
        }
        // The conversions: family-named associated functions on the RESULT
        // family, the direction riding the name (the wasm ops are
        // directional). The source family is the argument's type — a
        // wrong-family argument is the ordinary type error, the mixing the
        // raw surface could not name. The narrows and the dot take two
        // same-family sources (the result's low half reads the first, the
        // high half the second — the raw spelling's own law).
        const conv = SIMD_FAMILY_CONVERSIONS.get(lanes)?.get(member);
        if (conv !== undefined) {
          if (this.simdGateFired(`${head}.${member}`, expr)) return { kind: "error" };
          const wantArgs = conv.kind === "bin" ? 2 : 1;
          if (expr.args.length !== wantArgs) {
            this.error(
              `${head}.${member} expects ${wantArgs} argument(s), found ${expr.args.length}`,
              expr.span,
              "E0225",
            );
            for (const a of expr.args) this.checkExpr(a, undefined);
            return { kind: "error" };
          }
          const srcCtx = this.ctx.simd(conv.source);
          for (const a of expr.args) {
            const at = this.checkExpr(a, srcCtx);
            this.unify(at, srcCtx, a.span, `${head}.${member} argument`);
          }
          this.builtinCalls.set(expr, { kind: "simd", isMethod: false, simdOp: conv.op, simdLanes: lanes });
          return this.ctx.simd(lanes);
        }
        this.error(
          `'${head}.${member}' is not a thing: the '${head}' type's associated function is 'splat' ('${head}.splat(x)') — the operations are the values' own methods ('v.add(w)', 'v.lane(0)') and the operators`,
          expr.callee.span,
          "E0225",
        );
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
      }
    }
    return undefined;
  }

  tryCheckBuiltinFn(
    expr: CallExpr,
    name: string,
    expected: RhoType | undefined,
    shadowKey: string = name,
  ): RhoType | undefined {
    // A declaration in the file being checked with the same name takes
    // precedence: the builtin answers only where no user function shadows
    // it (the opt-out `f64_from_bits` pioneered, now the switch's front
    // door). Generic templates live in `genericFns` rather than `functions`
    // (they are never `pub`, so the table holds current-module names only)
    // and shadow the builtin the same way. Imported files register their
    // functions under `mod.name` keys, so a bare call consults only its
    // own module's declarations — a module that never declares the name
    // still reaches the builtin — and trait methods or parameters named
    // alike live in other tables, so they never break builtin dispatch.
    // The qualified `string.from_bytes` spelling checks its full path
    // instead: the caller passes it as `shadowKey`.
    if (this.functions.has(shadowKey) || this.genericFns.has(shadowKey)) return undefined;
    // The raw vocabulary's law: the snake_case primitives are the emitter's
    // own vocabulary, and the checker resolves them ONLY inside the
    // compiler's reserved intrinsic module (core.raw — the module the
    // reserved `core/raw` import binds). No route, directory, file name or
    // package grants them anywhere else. The gate keys on the spelling the
    // site wrote: the twin-carrying names refuse bare (and in the snake
    // static spellings of the two string decoders) with the camelCase
    // surface named — the refusal is also the migration pointer — while the
    // camelCase statics (`f64.fromBits`, `string.fromBytes`, …) reach this
    // dispatch AS the twins and never gate. The raw memory, allocator, trap
    // and seam operations have no twin: they refuse everywhere outside the
    // intrinsic module's own bodies, naming the `core/raw` import as the
    // only route. A user declaration shadowing the name answered above and
    // keeps the spelling.
    const rawGated = RAW_PRIMITIVES.has(name);
    const rawTwin = RAW_PRIMITIVES.get(name);
    const writtenSnake =
      shadowKey === name || shadowKey === "string.from_bytes" || shadowKey === "string.from_bytes_lossy";
    if (rawGated && !this.isIntrinsicSite(expr.span)) {
      if (rawTwin !== undefined) {
        if (writtenSnake) {
          this.error(
            `unknown function '${shadowKey}' — the runtime primitives resolve only through the compiler's 'core/raw' intrinsic module; write '${rawTwin}'`,
            expr.callee.span,
            "E0225",
          );
          for (const arg of expr.args) this.checkExpr(arg, undefined);
          return { kind: "error" };
        }
      } else {
        this.error(
          `unknown function '${shadowKey}' — the raw implementation vocabulary resolves only through the compiler's 'core/raw' intrinsic module; import "core/raw" and call it qualified ('raw.load32', 'raw.bytesPtr', 'raw.alloc', ...)`,
          expr.callee.span,
          "E0225",
        );
        for (const arg of expr.args) this.checkExpr(arg, undefined);
        return { kind: "error" };
      }
    }
    // The atomics' threads gate: the atomic primitives are public core
    // builtins, and the one gate on them is the build's `threads` feature —
    // a build whose features list omits it refuses every direct call at its
    // site (E0318, the same voice the SIMD surface's off build answers),
    // the arguments still checked so the report keeps flowing. Nothing
    // about a route or a module name gates them: std/atomic's wrappers
    // carry the same `#[cfg(threads)]` selection as before, and a
    // threads-on build answers the bare calls directly.
    if (ATOMIC_PRIMITIVES.has(name) && !this.enabledFeatureSet().includes("threads")) {
      this.error(
        `atomic primitive '${name}' is disabled by this build (the 'threads' feature is off) — a build whose [build] 'features' list omits 'threads' rejects every direct atomic call; drop the call, or add 'threads' to the build's features`,
        expr.span,
        "E0318",
        {
          help: "the [build].features list lives in rho.toml ([build] features = [\"threads\"]), a profile's features key, or the host's EmitOptions",
        },
      );
      for (const arg of expr.args) this.checkExpr(arg, undefined);
      return { kind: "error" };
    }
    // A builtin function is never generic: an explicit type-argument list on
    // it (`parse[i32]("…")`) refuses instead of being silently ignored, and
    // an undefined name that reaches here keeps its own voice below.
    if (expr.typeArgs !== undefined) {
      this.error(
        `'${name}' is not generic and takes no explicit type arguments; write the call as '${name}(...)'`,
        this.typeArgsSpan(expr),
        "E0227",
        { data: { fix: "remove-type-args" } },
      );
      for (const arg of expr.args) this.checkExpr(arg, undefined);
      return { kind: "error" };
    }
    switch (name) {
      case "cancelled": {
        // The async face's cancellation probe: one future argument, a bool
        // answer — true while the machine is suspended (a delivery still
        // outstanding), false once the answer buffered or delivered. The
        // argument reads without consuming the future: the probe's own law
        // is a later `await` staying legal.
        if (expr.args.length !== 1) {
          this.error(`cancelled expects 1 argument (a future), found ${expr.args.length}`, expr.span, "E0225");
          for (const arg of expr.args) this.checkExpr(arg, undefined);
          return { kind: "error" };
        }
        const argType = this.checkExpr(expr.args[0]!, undefined);
        if (argType.kind === "error") return argType;
        if (!this.isFutureType(argType)) {
          this.error(
            `cancelled probes a future — an async fn call's answer ('let f = load(); cancelled(f)') — found '${typeName(argType)}'`,
            expr.args[0]!.span,
            "E0225",
          );
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "cancelled", argType, isMethod: false });
        return this.ctx.bool;
      }
      case "weak_new": {
        if (expr.args.length !== 1) {
          this.error(`weak_new expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const argType = this.checkExpr(expr.args[0]!, undefined);
        if (argType.kind === "error") return argType;
        if (!isHeap(argType)) {
          this.error(`weak_new requires a heap-allocated value, found '${typeName(argType)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "weak_new", isMethod: false, typeArgs: [argType] });
        return { kind: "weak", inner: argType };
      }
      case "weak_upgrade": {
        if (expr.args.length !== 1) {
          this.error(`weak_upgrade expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const argType = this.checkExpr(expr.args[0]!, undefined);
        if (argType.kind === "error") return argType;
        if (argType.kind !== "weak") {
          this.error(`weak_upgrade requires a weak[T] value, found '${typeName(argType)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        const optType = this.ctx.getOrCreateOption(argType.inner);
        this.builtinCalls.set(expr, {
          kind: "weak_upgrade",
          isMethod: false,
          typeArgs: [argType.inner],
          optionType: optType,
        });
        return optType;
      }
      // The threads tier's atomic primitives — public core builtins (the
      // threads gate above refused a threads-off build's direct call), one
      // raw i32 address into the shared region each, and every op lowering
      // to ONE wasm atomic instruction at the site (plan.ts's atomic
      // inlines). The rmw ops answer the OLD value; cas answers the
      // pre-swap value whether or not it swapped; poll is
      // memory.atomic.wait32 with the infinite timeout (0 = woken by a
      // notify, 1 = the value already differed); notify answers how many
      // waiting agents it woke. std/atomic's wrappers carry the same
      // #[cfg(threads)] selection as before — the feature gate, the same
      // law std/simd keeps — and any source may call the bare names
      // directly under a threads-on build.
      case "atomic_region_base": {
        if (expr.args.length !== 0) {
          this.error(`atomic_region_base expects 0 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "atomic_region_base", isMethod: false });
        return this.ctx.i32;
      }
      case "atomic_load_i8":
      case "atomic_load_i16":
      case "atomic_load_i32":
      case "atomic_load_i64":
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
      case "atomic_xchg_i64": {
        const is64 = name.endsWith("_i64");
        const expect = name.startsWith("atomic_load") ? 1 : 2;
        if (expr.args.length !== expect) {
          this.error(`${name} expects ${expect} argument${expect === 1 ? "" : "s"}, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const valType = is64 ? this.ctx.i64 : this.ctx.i32;
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, `${name} address`);
        if (expect === 2) {
          const v = this.checkExpr(expr.args[1]!, valType);
          this.unify(v, valType, expr.args[1]!.span, `${name} value`);
        }
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return valType;
      }
      case "atomic_store_i8":
      case "atomic_store_i16":
      case "atomic_store_i32":
      case "atomic_store_i64": {
        const is64 = name.endsWith("_i64");
        if (expr.args.length !== 2) {
          this.error(`${name} expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const valType = is64 ? this.ctx.i64 : this.ctx.i32;
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, `${name} address`);
        const v = this.checkExpr(expr.args[1]!, valType);
        this.unify(v, valType, expr.args[1]!.span, `${name} value`);
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.unit;
      }
      case "atomic_cas_i32":
      case "atomic_cas_i64": {
        const is64 = name.endsWith("_i64");
        if (expr.args.length !== 3) {
          this.error(`${name} expects 3 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const valType = is64 ? this.ctx.i64 : this.ctx.i32;
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, `${name} address`);
        const e = this.checkExpr(expr.args[1]!, valType);
        this.unify(e, valType, expr.args[1]!.span, `${name} expected`);
        const s = this.checkExpr(expr.args[2]!, valType);
        this.unify(s, valType, expr.args[2]!.span, `${name} swap`);
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return valType;
      }
      case "atomic_poll_i32":
      case "atomic_poll_i64":
      case "atomic_notify_i32": {
        if (expr.args.length !== 2) {
          this.error(`${name} expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, `${name} address`);
        // The wide poll's expected word is an i64 (memory.atomic.wait64);
        // the i32 poll's and the notify's count are i32.
        const secondType = name === "atomic_poll_i64" ? this.ctx.i64 : this.ctx.i32;
        const v = this.checkExpr(expr.args[1]!, secondType);
        this.unify(v, secondType, expr.args[1]!.span, name === "atomic_notify_i32" ? "atomic_notify_i32 count" : `${name} expected`);
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.i32;
      }
      // The memory statistics' primitives — public core builtins, callable
      // bare in any source with no gate (std/memory's wrappers are the
      // comfortable user surface over the same names). Each lowers to the call
      // of the fixed-runtime getter it is named for — the same
      // specification exports the host's `--mem-report` reads — so the std
      // surface and any host answer one number by construction. The reads
      // allocate nothing and touch no host group: a pure module answers
      // them from the empty import object. live_objects rides the existing
      // leak counter (the exit check's own export); pages reads
      // memory.size; the histogram's class index is unsigned, and an index
      // outside the 32-class ladder answers 0.
      case "mem_stats_live_objects":
      case "mem_stats_pages": {
        if (expr.args.length !== 0) {
          this.error(`${name} expects 0 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.i32;
      }
      case "mem_stats_allocs":
      case "mem_stats_frees":
      case "mem_stats_live_bytes":
      case "mem_stats_high_water": {
        if (expr.args.length !== 0) {
          this.error(`${name} expects 0 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.i64;
      }
      case "mem_stats_hist": {
        if (expr.args.length !== 1) {
          this.error(`mem_stats_hist expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, "mem_stats_hist class index");
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.i32;
      }
      // The intrinsic module's raw vocabulary (the gate above resolves the
      // bare spellings inside core.raw's own bodies alone): the address group lowers to one wasm memory
      // instruction each, the trap vocabulary stages the record and traps,
      // and the allocator-entry group calls the RC layer's own bodies. The
      // addresses are raw i32 — the caller's discipline, no bounds check,
      // the same law the atomic primitives state. Every name answers in its
      // own width; the stores and the trap are unit (the trap never returns,
      // but the site still types as unit the way `assert`'s arms do).
      case "raw_load32":
      case "raw_load8": {
        if (expr.args.length !== 1) {
          this.error(`${name} expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, `${name} address`);
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.i32;
      }
      case "raw_load64": {
        if (expr.args.length !== 1) {
          this.error(`raw_load64 expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, "raw_load64 address");
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.i64;
      }
      // The widened raw group: the half word zero-extends into the i32
      // answered, the float widths answer the float type itself (the bits
      // move — one f32.load/f64.load, no conversion step), and the lane
      // window answers the raw vector (one v128.load). The float and
      // window forms exist so a library over the shared memory lowers to
      // ONE plain instruction per access, the same law the integer forms
      // carry.
      case "raw_load16": {
        if (expr.args.length !== 1) {
          this.error(`raw_load16 expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, "raw_load16 address");
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.i32;
      }
      case "raw_loadf32": {
        if (expr.args.length !== 1) {
          this.error(`raw_loadf32 expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, "raw_loadf32 address");
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.f32;
      }
      case "raw_loadf64": {
        if (expr.args.length !== 1) {
          this.error(`raw_loadf64 expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, "raw_loadf64 address");
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.f64;
      }
      case "raw_loadv128": {
        if (expr.args.length !== 1) {
          this.error(`raw_loadv128 expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, "raw_loadv128 address");
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.v128;
      }
      // The WASI seam's address primitive: the payload address of a heap
      // byte buffer — how std/stream and std/fs aim the raw load/store
      // group at the scratch cells their iovecs and result cells live in.
      // Same core-or-seam resolution as the rest of the raw vocabulary.
      case "raw_bytes_ptr": {
        if (expr.args.length !== 1) {
          this.error(`raw_bytes_ptr expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const buf = this.checkExpr(expr.args[0]!, undefined);
        this.unify(buf, this.ctx.bytes, expr.args[0]!.span, "raw_bytes_ptr buffer");
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.i32;
      }
      case "raw_store32":
      case "raw_store8": {
        if (expr.args.length !== 2) {
          this.error(`${name} expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, `${name} address`);
        const v = this.checkExpr(expr.args[1]!, this.ctx.i32);
        this.unify(v, this.ctx.i32, expr.args[1]!.span, `${name} value`);
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.unit;
      }
      case "raw_store64": {
        if (expr.args.length !== 2) {
          this.error(`raw_store64 expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, "raw_store64 address");
        const v = this.checkExpr(expr.args[1]!, this.ctx.i64);
        this.unify(v, this.ctx.i64, expr.args[1]!.span, "raw_store64 value");
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.unit;
      }
      // The widened store group: the half truncates the i32 operand, the
      // float widths take the float value itself (one f32.store/f64.store,
      // the bits moved), and the lane window takes the raw vector (one
      // v128.store) — the load group's exact twins.
      case "raw_store16": {
        if (expr.args.length !== 2) {
          this.error(`raw_store16 expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, "raw_store16 address");
        const v = this.checkExpr(expr.args[1]!, this.ctx.i32);
        this.unify(v, this.ctx.i32, expr.args[1]!.span, "raw_store16 value");
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.unit;
      }
      case "raw_storef32": {
        if (expr.args.length !== 2) {
          this.error(`raw_storef32 expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, "raw_storef32 address");
        const v = this.checkExpr(expr.args[1]!, this.ctx.f32);
        this.unify(v, this.ctx.f32, expr.args[1]!.span, "raw_storef32 value");
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.unit;
      }
      case "raw_storef64": {
        if (expr.args.length !== 2) {
          this.error(`raw_storef64 expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, "raw_storef64 address");
        const v = this.checkExpr(expr.args[1]!, this.ctx.f64);
        this.unify(v, this.ctx.f64, expr.args[1]!.span, "raw_storef64 value");
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.unit;
      }
      case "raw_storev128": {
        if (expr.args.length !== 2) {
          this.error(`raw_storev128 expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(at, this.ctx.i32, expr.args[0]!.span, "raw_storev128 address");
        const v = this.checkExpr(expr.args[1]!, this.ctx.v128);
        this.unify(v, this.ctx.v128, expr.args[1]!.span, "raw_storev128 value");
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.unit;
      }
      case "raw_mem_size": {
        if (expr.args.length !== 0) {
          this.error(`raw_mem_size expects 0 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.i32;
      }
      case "raw_mem_grow": {
        if (expr.args.length !== 1) {
          this.error(`raw_mem_grow expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const pages = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(pages, this.ctx.i32, expr.args[0]!.span, "raw_mem_grow pages");
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.i32;
      }
      case "raw_trap": {
        if (expr.args.length !== 4) {
          this.error(`raw_trap expects 4 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        for (let i = 0; i < 4; i++) {
          const a = this.checkExpr(expr.args[i]!, this.ctx.i32);
          this.unify(a, this.ctx.i32, expr.args[i]!.span, `raw_trap operand ${i}`);
        }
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.unit;
      }
      // The panic hook's builder: the string object a TrapInfo field carries,
      // copied from raw record bytes (pointer, byte length). One allocation
      // through the runtime's rho_alloc_string helper, the object law's own
      // header and byte copy.
      case "raw_string_from": {
        if (expr.args.length !== 2) {
          this.error(`raw_string_from expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const src = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(src, this.ctx.i32, expr.args[0]!.span, "raw_string_from pointer");
        const len = this.checkExpr(expr.args[1]!, this.ctx.i32);
        this.unify(len, this.ctx.i32, expr.args[1]!.span, "raw_string_from length");
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.string;
      }
      // The panic hook's dispatch: call the registered closure (its table
      // slot read from the closure object) with one heap argument — the
      // TrapInfo the fire path built. The argument transfers to the hook,
      // the ordinary consumed-parameter law.
      case "raw_call_hook": {
        if (expr.args.length !== 2) {
          this.error(`raw_call_hook expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const hook = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(hook, this.ctx.i32, expr.args[0]!.span, "raw_call_hook hook");
        const info = this.checkExpr(expr.args[1]!, undefined);
        this.unify(info, this.ctx.getOrCreateTrapInfo(), expr.args[1]!.span, "raw_call_hook info");
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.unit;
      }
      // The panic hook's registration: one argument, a `(TrapInfo) -> ()`
      // function value (a closure literal or a named function). The lowering
      // hands the closure object to the runtime's set helper, which moves it
      // into the hook slot and releases the previous registration. The
      // registration resolves only where the compile carries the composite's
      // embedded modules (the fire path the trap body dispatches is the
      // intrinsic module's own rho source) — a bare single-file compile
      // carries no composite, so the registration refuses there with the
      // move-into-a-project fix, the same voice the unresolved-import law
      // speaks.
      case "setPanicHook": {
        if (this.rawRanges === undefined) {
          this.error(
            "`setPanicHook` resolves where the compile carries the compiler's 'core/raw' intrinsic module — every project build does, and a lone file that imports \"core/raw\" does too; move the sources into a project (a rho.toml naming the files), import \"core/raw\", or drop the registration",
            expr.span,
            "E0319",
          );
          for (const arg of expr.args) this.checkExpr(arg, undefined);
          return { kind: "error" };
        }
        if (expr.args.length !== 1) {
          this.error(`setPanicHook expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          for (const arg of expr.args) this.checkExpr(arg, undefined);
          return { kind: "error" };
        }
        const trapInfo = this.ctx.getOrCreateTrapInfo();
        const hookType = this.ctx.internFn([trapInfo], this.ctx.unit);
        const arg = expr.args[0]!;
        const hook = this.checkExpr(arg, hookType);
        this.unify(hook, hookType, arg.span, "setPanicHook hook");
        this.builtinCalls.set(expr, { kind: "set_panic_hook", isMethod: false });
        return this.ctx.unit;
      }
      case "rho_alloc": {
        if (expr.args.length !== 2) {
          this.error(`rho_alloc expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const size = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(size, this.ctx.i32, expr.args[0]!.span, "rho_alloc size");
        const tag = this.checkExpr(expr.args[1]!, this.ctx.i32);
        this.unify(tag, this.ctx.i32, expr.args[1]!.span, "rho_alloc tag");
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.i32;
      }
      case "rho_raw_alloc": {
        if (expr.args.length !== 1) {
          this.error(`rho_raw_alloc expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const size = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(size, this.ctx.i32, expr.args[0]!.span, "rho_raw_alloc size");
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.i32;
      }
      case "rho_dup":
      case "rho_drop": {
        if (expr.args.length !== 1) {
          this.error(`${name} expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const p = this.checkExpr(expr.args[0]!, this.ctx.i32);
        this.unify(p, this.ctx.i32, expr.args[0]!.span, `${name} pointer`);
        this.builtinCalls.set(expr, { kind: name, isMethod: false });
        return this.ctx.unit;
      }
      case "array_push": {
        if (expr.args.length !== 2) {
          this.error(`array_push expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, undefined);
        if (at.kind !== "array") {
          this.error(`array_push expects Array[T], found '${typeName(at)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        const vt = this.checkExpr(expr.args[1]!, at.elem);
        this.unify(vt, at.elem, expr.args[1]!.span, "array_push value", expr.args[1]!);
        this.builtinCalls.set(expr, { kind: "array_push", isMethod: false, typeArgs: [at.elem] });
        return this.ctx.unit;
      }
      case "array_pop": {
        if (expr.args.length !== 1) {
          this.error(`array_pop expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, undefined);
        if (at.kind !== "array") {
          this.error(`array_pop expects Array[T], found '${typeName(at)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "array_pop", isMethod: false, typeArgs: [at.elem] });
        return at.elem;
      }
      case "array_get": {
        if (expr.args.length !== 2) {
          this.error(`array_get expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, undefined);
        if (at.kind !== "array") {
          this.error(`array_get expects Array[T], found '${typeName(at)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        const it = this.checkExpr(expr.args[1]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[1]!.span, "array_get index", expr.args[1]!);
        this.builtinCalls.set(expr, { kind: "array_get", isMethod: false, typeArgs: [at.elem] });
        return at.elem;
      }
      case "array_set": {
        if (expr.args.length !== 3) {
          this.error(`array_set expects 3 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, undefined);
        if (at.kind !== "array") {
          this.error(`array_set expects Array[T], found '${typeName(at)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        const it = this.checkExpr(expr.args[1]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[1]!.span, "array_set index", expr.args[1]!);
        const vt = this.checkExpr(expr.args[2]!, at.elem);
        this.unify(vt, at.elem, expr.args[2]!.span, "array_set value", expr.args[2]!);
        this.builtinCalls.set(expr, { kind: "array_set", isMethod: false, typeArgs: [at.elem] });
        return this.ctx.unit;
      }
      case "array_len": {
        if (expr.args.length !== 1) {
          this.error(`array_len expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const at = this.checkExpr(expr.args[0]!, undefined);
        if (at.kind !== "array") {
          this.error(`array_len expects Array[T], found '${typeName(at)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "array_len", isMethod: false, typeArgs: [at.elem] });
        return this.ctx.i32;
      }
      case "bytes_push": {
        if (expr.args.length !== 2) {
          this.error(`bytes_push expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const bt = this.checkExpr(expr.args[0]!, this.ctx.bytes);
        this.unify(bt, this.ctx.bytes, expr.args[0]!.span, "bytes_push receiver");
        const vt = this.checkExpr(expr.args[1]!, this.ctx.i32);
        if (!typesEqual(vt, this.ctx.i32) && !typesEqual(vt, this.ctx.byte)) {
          this.unify(vt, this.ctx.i32, expr.args[1]!.span, "bytes_push value", expr.args[1]!);
        }
        this.builtinCalls.set(expr, { kind: "bytes_push", isMethod: false });
        return this.ctx.unit;
      }
      case "bytes_get": {
        if (expr.args.length !== 2) {
          this.error(`bytes_get expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const bt = this.checkExpr(expr.args[0]!, this.ctx.bytes);
        this.unify(bt, this.ctx.bytes, expr.args[0]!.span, "bytes_get receiver");
        const it = this.checkExpr(expr.args[1]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[1]!.span, "bytes_get index", expr.args[1]!);
        this.builtinCalls.set(expr, { kind: "bytes_get", isMethod: false });
        // The primitive answers `byte` like the method surface (element law).
        return this.ctx.byte;
      }
      case "bytes_set": {
        if (expr.args.length !== 3) {
          this.error(`bytes_set expects 3 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const bt = this.checkExpr(expr.args[0]!, this.ctx.bytes);
        this.unify(bt, this.ctx.bytes, expr.args[0]!.span, "bytes_set receiver");
        const it = this.checkExpr(expr.args[1]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[1]!.span, "bytes_set index", expr.args[1]!);
        // push's value law: i32 stores its low eight bits, byte rides masked.
        const vt = this.checkExpr(expr.args[2]!, this.ctx.i32);
        if (!typesEqual(vt, this.ctx.i32) && !typesEqual(vt, this.ctx.byte)) {
          this.unify(vt, this.ctx.i32, expr.args[2]!.span, "bytes_set value", expr.args[2]!);
        }
        this.builtinCalls.set(expr, { kind: "bytes_set", isMethod: false });
        return this.ctx.unit;
      }
      case "bytes_len": {
        if (expr.args.length !== 1) {
          this.error(`bytes_len expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const bt = this.checkExpr(expr.args[0]!, this.ctx.bytes);
        this.unify(bt, this.ctx.bytes, expr.args[0]!.span, "bytes_len receiver");
        this.builtinCalls.set(expr, { kind: "bytes_len", isMethod: false });
        return this.ctx.i32;
      }
      case "map_set": {
        if (expr.args.length !== 3) {
          this.error(`map_set expects 3 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const mt = this.checkExpr(expr.args[0]!, undefined);
        if (mt.kind !== "map") {
          this.error(`map_set expects Map[K, V], found '${typeName(mt)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        const kt = this.checkExpr(expr.args[1]!, mt.key);
        this.unify(kt, mt.key, expr.args[1]!.span, "map_set key", expr.args[1]!);
        const vt = this.checkExpr(expr.args[2]!, mt.val);
        this.unify(vt, mt.val, expr.args[2]!.span, "map_set value", expr.args[2]!);
        this.builtinCalls.set(expr, { kind: "map_set", isMethod: false, typeArgs: [mt.key, mt.val] });
        return this.ctx.unit;
      }
      case "map_get": {
        if (expr.args.length !== 2) {
          this.error(`map_get expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const mt = this.checkExpr(expr.args[0]!, undefined);
        if (mt.kind !== "map") {
          this.error(`map_get expects Map[K, V], found '${typeName(mt)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        const kt = this.checkExpr(expr.args[1]!, mt.key);
        this.unify(kt, mt.key, expr.args[1]!.span, "map_get key");
        const optType = this.ctx.getOrCreateOption(mt.val);
        this.builtinCalls.set(expr, {
          kind: "map_get",
          isMethod: false,
          typeArgs: [mt.key, mt.val],
          optionType: optType,
        });
        return optType;
      }
      case "map_get_or": {
        if (expr.args.length !== 3) {
          this.error(`map_get_or expects 3 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const mt = this.checkExpr(expr.args[0]!, undefined);
        if (mt.kind !== "map") {
          this.error(`map_get_or expects Map[K, V], found '${typeName(mt)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        const kt = this.checkExpr(expr.args[1]!, mt.key);
        this.unify(kt, mt.key, expr.args[1]!.span, "map_get_or key");
        const ft = this.checkExpr(expr.args[2]!, mt.val);
        this.unify(ft, mt.val, expr.args[2]!.span, "map_get_or fallback", expr.args[2]!);
        const optType = this.ctx.getOrCreateOption(mt.val);
        this.builtinCalls.set(expr, {
          kind: "map_get_or",
          isMethod: false,
          typeArgs: [mt.key, mt.val],
          optionType: optType,
        });
        return mt.val;
      }
      case "map_has": {
        if (expr.args.length !== 2) {
          this.error(`map_has expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const mt = this.checkExpr(expr.args[0]!, undefined);
        if (mt.kind !== "map") {
          this.error(`map_has expects Map[K, V], found '${typeName(mt)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        const kt = this.checkExpr(expr.args[1]!, mt.key);
        this.unify(kt, mt.key, expr.args[1]!.span, "map_has key");
        this.builtinCalls.set(expr, { kind: "map_has", isMethod: false, typeArgs: [mt.key, mt.val] });
        return this.ctx.bool;
      }
      case "map_len": {
        if (expr.args.length !== 1) {
          this.error(`map_len expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const mt = this.checkExpr(expr.args[0]!, undefined);
        if (mt.kind !== "map") {
          this.error(`map_len expects Map[K, V], found '${typeName(mt)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "map_len", isMethod: false, typeArgs: [mt.key, mt.val] });
        return this.ctx.i32;
      }
      case "map_remove": {
        if (expr.args.length !== 2) {
          this.error(`map_remove expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const mt = this.checkExpr(expr.args[0]!, undefined);
        if (mt.kind !== "map") {
          this.error(`map_remove expects Map[K, V], found '${typeName(mt)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        const kt = this.checkExpr(expr.args[1]!, mt.key);
        this.unify(kt, mt.key, expr.args[1]!.span, "map_remove key");
        this.builtinCalls.set(expr, { kind: "map_remove", isMethod: false, typeArgs: [mt.key, mt.val] });
        return this.ctx.bool;
      }
      case "set_add": {
        if (expr.args.length !== 2) {
          this.error(`set_add expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, undefined);
        if (st.kind !== "set") {
          this.error(`set_add expects Set[T], found '${typeName(st)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        const vt = this.checkExpr(expr.args[1]!, st.elem);
        this.unify(vt, st.elem, expr.args[1]!.span, "set_add value", expr.args[1]!);
        this.builtinCalls.set(expr, { kind: "set_add", isMethod: false, typeArgs: [st.elem] });
        return this.ctx.unit;
      }
      case "set_has": {
        if (expr.args.length !== 2) {
          this.error(`set_has expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, undefined);
        if (st.kind !== "set") {
          this.error(`set_has expects Set[T], found '${typeName(st)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        const vt = this.checkExpr(expr.args[1]!, st.elem);
        this.unify(vt, st.elem, expr.args[1]!.span, "set_has value");
        this.builtinCalls.set(expr, { kind: "set_has", isMethod: false, typeArgs: [st.elem] });
        return this.ctx.bool;
      }
      case "set_len": {
        if (expr.args.length !== 1) {
          this.error(`set_len expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, undefined);
        if (st.kind !== "set") {
          this.error(`set_len expects Set[T], found '${typeName(st)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "set_len", isMethod: false, typeArgs: [st.elem] });
        return this.ctx.i32;
      }
      case "set_remove": {
        if (expr.args.length !== 2) {
          this.error(`set_remove expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, undefined);
        if (st.kind !== "set") {
          this.error(`set_remove expects Set[T], found '${typeName(st)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        const vt = this.checkExpr(expr.args[1]!, st.elem);
        this.unify(vt, st.elem, expr.args[1]!.span, "set_remove value");
        this.builtinCalls.set(expr, { kind: "set_remove", isMethod: false, typeArgs: [st.elem] });
        return this.ctx.bool;
      }
      case "map_keys":
      case "map_values": {
        // keys()/values() return a snapshot Array[K] / Array[V] of the live
        // entries in slot order (hash-table order, deliberately unspecified).
        const wantKeys = name === "map_keys";
        if (expr.args.length !== 1) {
          this.error(`${name} expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const mt = this.checkExpr(expr.args[0]!, undefined);
        if (mt.kind !== "map") {
          this.error(`${name} expects Map[K, V], found '${typeName(mt)}'`, expr.args[0]!.span, "E0225");
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: wantKeys ? "map_keys" : "map_values", isMethod: false, typeArgs: [mt.key, mt.val] });
        return { kind: "array", elem: wantKeys ? mt.key : mt.val };
      }
      case "str_len": {
        if (expr.args.length !== 1) {
          this.error(`str_len expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, this.ctx.string);
        this.unify(st, this.ctx.string, expr.args[0]!.span, "str_len argument");
        this.builtinCalls.set(expr, { kind: "str_len", isMethod: false });
        return this.ctx.i32;
      }
      case "str_chars": {
        if (expr.args.length !== 1) {
          this.error(`str_chars expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, this.ctx.string);
        this.unify(st, this.ctx.string, expr.args[0]!.span, "str_chars argument");
        this.builtinCalls.set(expr, { kind: "str_chars", isMethod: false });
        return { kind: "array", elem: this.ctx.char };
      }
      case "str_char_at": {
        if (expr.args.length !== 2) {
          this.error(`str_char_at expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, this.ctx.string);
        this.unify(st, this.ctx.string, expr.args[0]!.span, "str_char_at argument");
        const it = this.checkExpr(expr.args[1]!, this.ctx.i32);
        this.unify(it, this.ctx.i32, expr.args[1]!.span, "str_char_at index", expr.args[1]!);
        const optType = this.ctx.getOrCreateOption(this.ctx.char);
        this.builtinCalls.set(expr, { kind: "str_char_at", isMethod: false, optionType: optType });
        return optType;
      }
      case "str_chars_count": {
        if (expr.args.length !== 1) {
          this.error(`str_chars_count expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, this.ctx.string);
        this.unify(st, this.ctx.string, expr.args[0]!.span, "str_chars_count argument");
        this.builtinCalls.set(expr, { kind: "str_chars_count", isMethod: false });
        return this.ctx.i32;
      }
      // string.from_bytes / string.from_bytes_lossy: a Bytes buffer comes
      // back as a string or None. The strict law: None unless the buffer is
      // well-formed RFC 3629 UTF-8 (no overlong forms, no surrogate halves,
      // nothing above U+10FFFF, no truncated sequence at the end); the empty
      // buffer is Some(""). The lossy law (WHATWG / Unicode-recommended): one
      // U+FFFD per MAXIMAL ill-formed subsequence — C0 80 is two, ED A0 80 is
      // three, a truncated-but-well-formed prefix at the end is one — and the
      // result is always well-formed text. Both consume the buffer. The
      // lowerer reads strict from optionType's presence. (User precedence was
      // checked at the call site.)
      case "str_from_bytes":
      case "str_from_bytes_lossy": {
        // The diagnostics carry the spelling the site wrote (shadowKey holds
        // the qualified path — `string.fromBytes(b)` or, inside std, the
        // retired snake form), so a refusal names its own callee.
        const written =
          name === "str_from_bytes"
            ? shadowKey === "string.from_bytes" || shadowKey === name
              ? "string.fromBytes"
              : shadowKey
            : shadowKey === "string.from_bytes_lossy" || shadowKey === name
              ? "string.fromBytesLossy"
              : shadowKey;
        if (expr.args.length !== 1) {
          this.error(`${written} expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const bt = this.checkExpr(expr.args[0]!, this.ctx.bytes);
        this.unify(bt, this.ctx.bytes, expr.args[0]!.span, `${written} bytes`);
        if (name === "str_from_bytes") {
          const optType = this.ctx.getOrCreateOption(this.ctx.string);
          this.builtinCalls.set(expr, { kind: "str_from_bytes", isMethod: false, optionType: optType });
          return optType;
        }
        this.builtinCalls.set(expr, { kind: "str_from_bytes", isMethod: false });
        return this.ctx.string;
      }
      // string.intoBytes(s): the qualified spelling of the s.intoBytes()
      // method — the string's UTF-8 bytes move into a fresh exact-length
      // Bytes buffer and the string is consumed. Same one-argument shape as
      // the method form's lowering (the receiver rides in as the argument);
      // user precedence was checked at the call site.
      case "str_into_bytes": {
        if (expr.args.length !== 1) {
          this.error(`string.intoBytes expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const st = this.checkExpr(expr.args[0]!, this.ctx.string);
        this.unify(st, this.ctx.string, expr.args[0]!.span, "string.intoBytes string");
        this.builtinCalls.set(expr, { kind: "str_into_bytes", isMethod: false });
        return this.ctx.bytes;
      }
      // Bit reinterpretation constructors for the f32/f64 toBits() methods:
      // the i64/i32 argument's bits come back as the float of the same width,
      // unchanged (f64_from_bits(f64.MAX.toBits()) == f64.MAX, and every
      // NaN payload survives the round trip).
      case "f64_from_bits":
      case "f32_from_bits": {
        const toF64 = name === "f64_from_bits";
        const intType = toF64 ? this.ctx.i64 : this.ctx.i32;
        const floatType = toF64 ? this.ctx.f64 : this.ctx.f32;
        if (expr.args.length !== 1) {
          this.error(`${name} expects 1 argument, found ${expr.args.length}`, expr.span, "E0225");
          return { kind: "error" };
        }
        const bt = this.checkExpr(expr.args[0]!, intType);
        this.unify(bt, intType, expr.args[0]!.span, `${name} bits`);
        this.builtinCalls.set(expr, { kind: "float_from_bits", isMethod: false, argType: floatType });
        return floatType;
      }
      case "print":
      case "println":
      case "eprint":
      case "eprintln": {
        // The host-surface gate (E0320): the whole family lowers to the
        // emitted `rho_print*` helpers over the `fd_write` import, so a
        // build whose `[host] wasi` setting withholds the streams tier
        // refuses at the call, naming the setting.
        this.refuseWasiNeed("wasi-streams", "fd_write", `'${name}'`, expr.span, "drop the call");
        // The heterogeneous builtins of any arity: each argument formats
        // through its own law — a scalar rides the direct print helper (no
        // heap string), anything else renders through its Show — and the
        // pieces reach the output buffer one by one, one space between
        // operands, `println` ending with the newline. Nothing packs: no
        // argument list is built, no joined string is allocated.
        const argTypes: RhoType[] = [];
        for (const arg of expr.args) {
          const t = this.checkExpr(arg, undefined);
          if (t.kind === "error") {
            continue;
          }
          if (!isFormattable(t)) {
            // Not a scalar: the value renders through the Show trait when
            // the type carries it (a user impl, or a default printer a site
            // materializes); the refusal names Show for every type that
            // could implement it, and keeps the plain wording where
            // implementing it is not a thing (`unit`, `V128`, `weak`,
            // function values, a foreign trait object) so the pins stay put.
            const show = this.resolveShow(t, arg.span);
            if (show !== undefined) {
              this.showCalls.set(arg, show);
            } else if (this.showableTypeName(t) !== undefined) {
              this.error(
                `cannot write a value of type '${typeName(t)}' with '${name}'; implement 'Show' (fn show(self) -> string) to print it`,
                arg.span,
                "E0225",
              );
            } else {
              this.error(
                `cannot write a value of type '${typeName(t)}' with '${name}'; only numbers, bool, char and string can be written`,
                arg.span,
                "E0225",
              );
            }
          }
          argTypes.push(t);
        }
        const info: BuiltinCallInfo = { kind: "print", isMethod: false };
        if (argTypes.length === 1) info.argType = argTypes[0]!;
        if (argTypes.length > 1) info.argTypes = argTypes;
        this.builtinCalls.set(expr, info);
        return this.ctx.unit;
      }
      case "readLine": {
        // The host-surface gate (E0320): readLine lowers to the emitted
        // reader over the `fd_read` import — the streams tier.
        this.refuseWasiNeed("wasi-streams", "fd_read", "'readLine'", expr.span, "drop the call");
        if (expr.args.length !== 0) {
          this.error(`readLine expects 0 arguments, found ${expr.args.length}`, expr.span, "E0225");
          for (const arg of expr.args) this.checkExpr(arg, undefined);
          return { kind: "error" };
        }
        // The end is an Option: None exactly at end-of-file, Some("") an
        // empty line — the two were one string before the Option shape, and
        // a caller that only ever compared against "" now matches.
        const optType = this.ctx.getOrCreateOption(this.ctx.string);
        this.builtinCalls.set(expr, { kind: "read_line", isMethod: false, optionType: optType });
        return optType;
      }
      // externBound(ns, name) -> bool: whether the module's optional extern
      // named by the (namespace, field) pair is BOUND — the loader found an
      // import object entry for it and filled the exported optional-extern
      // table's slot. A module with no optional extern refuses: the answer
      // would be a constant false, and the program should not carry a probe
      // for a group it did not declare optional. The lookup runs at run time
      // over the kept optional externs (content equality on both strings),
      // so the arguments may be computed values; a pair no declaration names
      // answers false, never traps.
      case "externBound": {
        if (expr.args.length !== 2) {
          this.error(`externBound expects 2 arguments, found ${expr.args.length}`, expr.span, "E0225");
          for (const arg of expr.args) this.checkExpr(arg, undefined);
          return { kind: "error" };
        }
        const nsArg = expr.args[0]!;
        const nameArg = expr.args[1]!;
        const nsType = this.checkExpr(nsArg, this.ctx.string);
        this.unify(nsType, this.ctx.string, nsArg.span, "externBound namespace");
        const nameType = this.checkExpr(nameArg, this.ctx.string);
        this.unify(nameType, this.ctx.string, nameArg.span, "externBound name");
        if (!this.optionalExternsDeclared) {
          this.error(
            "externBound answers whether an OPTIONAL extern is bound, and this module declares none — mark a declaration `optional` (`extern \"env\" optional fn …;`) before probing it",
            expr.span,
            "E0208",
          );
          return { kind: "error" };
        }
        this.builtinCalls.set(expr, { kind: "extern_bound", isMethod: false });
        return this.ctx.bool;
      }
      // The assertion builtins. `assert(cond, msg)` and `unreachable(msg)`
      // check unconditionally; `debug_assert` lowers to nothing unless the
      // build sets EmitOptions.debug — but its arguments are type-checked
      // here regardless, so a debug-only condition stays honest about its
      // types in every build. The message law: the message must be a string
      // TEMPLATE expression — a literal, or a literal with `${...}`
      // interpolations. A plain literal's bytes go to the static string pool
      // and the trap record carries the pool address and byte length. A
      // template's static parts go to the pool the same way and its values
      // are formatted at trap time into the message bytes the record points
      // at (see the lowering), so the host still reads one message after the
      // trap. A computed (runtime) string is refused: a message that only
      // exists as a value has no compile-time parts to place, and the trap
      // path keeps to record-shaped data the host can read without a
      // formatter on its side. Interpolations type-check like any template's
      // (the check above ran the ordinary InterpStringExpr law: every piece's
      // type, Show dispatch and format spec), so an unknown spec or an
      // unprintable piece is refused at the message's own span.
      case "assert":
      case "debug_assert":
      case "unreachable": {
        const isUnreachable = name === "unreachable";
        const wantArgs = isUnreachable ? 1 : 2;
        if (expr.args.length !== wantArgs) {
          this.error(`${name} expects ${wantArgs} argument${wantArgs === 1 ? "" : "s"}, found ${expr.args.length}`, expr.span, "E0225");
          for (const arg of expr.args) this.checkExpr(arg, undefined);
          return { kind: "error" };
        }
        if (!isUnreachable) {
          // The condition is bool in every build (evaluated or not).
          const condArg = expr.args[0]!;
          const condType = this.checkExpr(condArg, this.ctx.bool);
          this.unify(condType, this.ctx.bool, condArg.span, `${name} condition`);
        }
        const msgArg = expr.args[isUnreachable ? 0 : 1]!;
        const msgType = this.checkExpr(msgArg, this.ctx.string);
        this.unify(msgType, this.ctx.string, msgArg.span, `${name} message`);
        const literal = staticStringLiteral(msgArg);
        if (literal !== undefined) {
          this.builtinCalls.set(expr, {
            kind: isUnreachable ? "unreachable" : (name as "assert" | "debug_assert"),
            isMethod: false,
            msg: literal,
          });
        } else if (msgArg.kind === "InterpStringExpr") {
          // A template message: its interpolations were type-checked above by
          // the ordinary InterpStringExpr law; the lowering formats the pieces
          // on the trap path.
          this.builtinCalls.set(expr, {
            kind: isUnreachable ? "unreachable" : (name as "assert" | "debug_assert"),
            isMethod: false,
            msgTemplate: true,
          });
        } else {
          const fix =
            isUnreachable
              ? `write \`unreachable("n was \${n}")\``
              : `write \`${name}(cond, "\${x} out of range")\``;
          this.error(
            `${name} messages must be string templates — a literal, or a literal with \${...} interpolations whose values the trap formats into the message (${fix}); a computed string has no compile-time parts to place in the pool, so it cannot ride the trap record`,
            msgArg.span,
            "E0208",
          );
          return { kind: "error" };
        }
        // `unreachable` marks impossibility in any position: it takes the
        // expected type when one is known (a match arm of i32, an initialized
        // let), unit otherwise. The call never returns, so the lowering fills
        // the value slot with a dead zero; no other value can be observed.
        return isUnreachable ? (expected ?? this.ctx.unit) : this.ctx.unit;
      }
      default:
        return undefined;
    }
  }

};
}
