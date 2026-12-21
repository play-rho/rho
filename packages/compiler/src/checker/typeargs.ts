// The type checker, explicit type arguments at call sites and the typed enum-ctor calls — Checker members moved verbatim from checker.ts.

import { CallExpr } from "../ast.js";
import { Span, mergeSpans } from "../span.js";
import { EnumDef, RhoType, typeName } from "../types.js";
import { CaptureRecorder, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { overloadSigSpelling } from "./overload-types.js";
import { EnumCtorInfo } from "./records.js";

export function WithTypeargs<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  // ------------------------------------------------------------------
  // Explicit type arguments at call sites (`f[T](x)`, `Map.new[K, V]()`,
  // `Result.Err[T, E](e)`) — the E0220 family's refusals and the nominal
  // resolution they unlock.
  // ------------------------------------------------------------------

  /** The `[T, U]` list's own span, for diagnostics that point at the valve. */
  typeArgsSpan(expr: CallExpr): Span {
    return expr.typeArgs!.map((te) => te.span).reduce((acc, s) => mergeSpans(acc, s));
  }

  /**
   * A named callee carrying explicit type arguments that no generic answered.
   * Each case names what the callee actually is and the spelling that works:
   * the bare builtin constructors resolve by the expected type and must be
   * written qualified to name an instantiation; a bare user variant must be
   * qualified anyway; a non-generic function, an overload set and a type used
   * as a callee take no type arguments; a variable whose brackets meant an
   * index gets the parenthesized index-then-call spelling back. Returns
   * undefined when the callee resolves to nothing the checker knows — a
   * builtin function or an undefined name — so the caller continues into the
   * ordinary flow (the builtin dispatcher refuses its own typed spellings;
   * an unknown name keeps its undefined-function voice).
   */
  refuseTypedCallOnNonGeneric(expr: CallExpr, name: string): RhoType | undefined {
    const span = this.typeArgsSpan(expr);
    const argsAway = (): void => {
      for (const arg of expr.args) this.checkExpr(arg, undefined);
    };
    // The bare builtin variant constructors: `Some[i32](x)` names the
    // qualified spelling that resolves nominally.
    if (
      (name === "Some" || name === "Ok" || name === "Err" || name === "None") &&
      !this.functions.has(name) &&
      !this.hasUserVariantNamed(name)
    ) {
      this.error(
        `'${name}' resolves by the expected type here; explicit type arguments go on the qualified spelling — write '${name === "Some" || name === "None" ? "Option" : "Result"}.${name}[...](...)'`,
        span,
        "E0220",
        { data: { fix: "remove-type-args" } },
      );
      argsAway();
      return { kind: "error" };
    }
    // A bare user variant: variants are written qualified. The built-in
    // generics' instantiations answer the same voice with the qualified
    // spelling that actually parses (`Option.None`, not a mangled def name).
    const candidates = this.variantIndex.get(name);
    if (candidates !== undefined && !this.functions.has(name)) {
      const visible = candidates.filter((c) => this.variantVisibleInModule(c.def));
      if (visible.length > 0) {
        const bare = visible[0]!.def;
        const enumName = bare.name.startsWith("Option[")
          ? "Option"
          : bare.name.startsWith("Result[")
            ? "Result"
            : bare.name;
        this.error(
          `a bare variant takes no type arguments; write the qualified spelling with them — '${enumName}.${name}[...](...)'`,
          span,
          "E0220",
        );
        argsAway();
        return { kind: "error" };
      }
    }
    if (this.overloadSets.has(name)) {
      // An overload set's first member keeps the plain name in `functions`,
      // so the set must answer before the not-generic voice does.
      const set = this.overloadSets.get(name)!;
      this.error(
        `function '${name}' is overloaded (${set.members
          .map((m) => overloadSigSpelling(set.name, m.sig))
          .join(", ")}); explicit type arguments cannot pick a member — call with arguments so one resolves`,
        span,
        "E0220",
        { data: { fix: "remove-type-args" } },
      );
      argsAway();
      return { kind: "error" };
    }
    if (this.functions.has(name)) {
      this.error(
        `function '${name}' is not generic and takes no explicit type arguments; its parameter types are already concrete`,
        span,
        "E0220",
        { data: { fix: "remove-type-args" } },
      );
      argsAway();
      return { kind: "error" };
    }
    const asType = this.ctx.lookup(name);
    if (this.genericStructs.has(name) || this.genericEnums.has(name) || asType !== undefined) {
      const variantHint = this.genericEnums.has(name) || asType?.kind === "enum"
        ? `, or a variant like '${name}.Variant[...](...)'`
        : "";
      this.error(
        `type '${name}' is not callable — construct a value with a struct literal '${name}[...] { ... }'${variantHint} (explicit type arguments belong to a call, not a type name)`,
        span,
        "E0220",
        { data: { fix: "remove-type-args" } },
      );
      argsAway();
      return { kind: "error" };
    }
    const local = this.lookupLocal(name);
    if (local !== undefined) {
      // The brackets read as an index to the user (`fns[i](x)` — indexing an
      // array of fn values and calling the element): the list parsed as type
      // arguments instead, so give the parenthesized spelling back.
      const indexName =
        expr.typeArgs!.length === 1 && expr.typeArgs![0]!.kind === "NamedType"
          ? (expr.typeArgs![0] as { name: string }).name
          : "i";
      this.error(
        `'${name}' is a variable of type '${typeName(local.type)}', not a generic function — to index it and call the element, write '(${name}[${indexName}])(...)'; explicit type arguments belong to a generic call like 'f[T](...)'`,
        span,
        "E0220",
        { data: { fix: "remove-type-args" } },
      );
      argsAway();
      return { kind: "error" };
    }
    // Neither a user name nor a local: a builtin function or an undefined
    // name. Let the ordinary flow answer — the builtin dispatcher refuses
    // its own typed spellings, and an unknown name keeps its voice.
    return undefined;
  }

  /**
   * A variant constructor called with explicit type arguments
   * (`Result.Err[string, NetErr](e)`, `Option.None[i32]()`,
   * `Tree.Leaf[i32]()`). The list names the instantiation nominally, so the
   * resolver builds it straight from the written types — the expected type
   * plays no part, and the payload check below runs exactly as the
   * expectation-driven form's. The ordinary resolver answers for the
   * built-in generics and a user-generic enum alike, carrying every
   * placement law and voice (bounds, payload slots); a callee that is not a
   * generic enum at all falls back to the ordinary path's voices.
   */
  checkTypedVariantCtor(expr: CallExpr, enumName: string, variantName: string): RhoType {
    const argsAway = (): void => {
      for (const arg of expr.args) this.checkExpr(arg, undefined);
    };
    const span = this.typeArgsSpan(expr);
    const concrete = this.ctx.lookup(enumName);
    if (concrete !== undefined && concrete.kind === "enum") {
      this.error(`enum '${enumName}' is not generic and takes no type arguments`, span, "E0220");
      argsAway();
      return { kind: "error" };
    }
    if (
      concrete !== undefined ||
      (this.genericEnums.get(enumName) === undefined &&
        enumName !== "Option" &&
        enumName !== "Result")
    ) {
      // Not a type that can carry type arguments here (`mod.f[...]` used as
      // a callee, a struct's name): the ordinary path's voices answer.
      const info = this.resolveEnumCtor(enumName, variantName, expr.callee.span, undefined);
      if (info === undefined) {
        argsAway();
        return { kind: "error" };
      }
      return this.checkEnumCtorCallWithInfo(expr, info);
    }
    const type = this.resolveTypeExpr({ kind: "NamedType", name: enumName, typeArgs: expr.typeArgs!, span });
    if (type.kind === "error") {
      argsAway();
      return type;
    }
    if (type.kind !== "enum") {
      argsAway();
      return { kind: "error" };
    }
    const index = type.def.variants.findIndex((v) => v.name === variantName);
    if (index === -1) {
      this.error(this.noVariantMessage(type.def.name, variantName, type.def.variants), expr.callee.span);
      argsAway();
      return { kind: "error" };
    }
    return this.checkEnumCtorCallWithInfo(expr, {
      def: type.def,
      variantIndex: index,
      payloadTypes: type.def.variants[index]!.payloads,
    });
  }

  checkEnumCtorCall(
    expr: CallExpr,
    candidates: { def: EnumDef; variantIndex: number }[],
    expected: RhoType | undefined,
  ): RhoType {
    // Prefer a candidate matching the expected type (generic instantiations
    // share variant names across argument sets), then one whose payload arity
    // matches the argument count.
    const expectedDef =
      expected !== undefined && expected.kind === "enum"
        ? candidates.find((c) => c.def === expected.def)
        : undefined;
    const matching = candidates.find(
      (c) => c.def.variants[c.variantIndex]!.payloads.length === expr.args.length,
    );
    let chosen = expectedDef ?? matching ?? candidates[0]!;
    // An unqualified variant of a user-generic enum with several same-arity
    // instantiations and no expected type is genuinely ambiguous.
    if (
      expectedDef === undefined &&
      chosen.def.genericBase !== undefined &&
      this.genericEnums.has(chosen.def.genericBase)
    ) {
      const arityMatches = candidates.filter(
        (c) => c.def.variants[c.variantIndex]!.payloads.length === expr.args.length,
      );
      const distinct = new Set(arityMatches.map((c) => c.def));
      if (distinct.size > 1) {
        const names = [...distinct].map((d) => `'${d.name}'`).join(", ");
        this.error(
          `variant '${chosen.def.variants[chosen.variantIndex]!.name}' is ambiguous between ${names}; add a type annotation to pick the instantiation`,
          expr.span,
          "E0205",
        );
        for (const arg of expr.args) this.checkExpr(arg, undefined);
        return { kind: "error" };
      }
      if (arityMatches.length > 0) chosen = arityMatches[0]!;
    }
    const info: EnumCtorInfo = {
      def: chosen.def,
      variantIndex: chosen.variantIndex,
      payloadTypes: chosen.def.variants[chosen.variantIndex]!.payloads,
    };
    return this.checkEnumCtorCallWithInfo(expr, info);
  }

  checkEnumCtorCallWithInfo(expr: CallExpr, info: EnumCtorInfo): RhoType {
    const variant = info.def.variants[info.variantIndex]!;
    const payloads = variant.payloads;

    if (payloads.length === 0) {
      if (expr.args.length !== 0) {
        this.error(
          `variant '${info.def.name}.${variant.name}' takes no payload`,
          expr.span,
          "E0205",
        );
        for (const arg of expr.args) this.checkExpr(arg, undefined);
      }
    } else {
      if (expr.args.length !== payloads.length) {
        this.error(
          `variant '${info.def.name}.${variant.name}' expects ${payloads.length} payload value(s), found ${expr.args.length}`,
          expr.span,
          "E0205",
        );
      }
      const count = Math.min(expr.args.length, payloads.length);
      for (let i = 0; i < count; i++) {
        const argType = this.checkExpr(expr.args[i]!, payloads[i]);
        this.unify(argType, payloads[i]!, expr.args[i]!.span, `payload ${i + 1} of '${info.def.name}.${variant.name}'`, expr.args[i]!);
      }
      for (let i = count; i < expr.args.length; i++) {
        this.checkExpr(expr.args[i]!, undefined);
      }
    }

    this.enumCtors.set(expr, info);
    return { kind: "enum", def: info.def };
  }

};
}
