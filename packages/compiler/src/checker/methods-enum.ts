// The type checker, the builtin Option/Result method surface: the enum method
// vocabulary resolved on the method-call path, from the tag reads through the
// function-valued map/mapErr/andThen.

import { CallExpr, FieldExpr } from "../ast.js";
import { EnumType, RhoType, typeName } from "../types.js";
import type { CheckerCtor } from "./core.js";

export function WithEnumMethods<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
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
          "E0231",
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
          "E0231",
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
        this.error(`type '${typeName(recvEnum)}' has no method 'unwrap'`, fieldSpan, "E0231");
        return argError();
      }
      if (expr.args.length !== 0) {
        this.error(
          `method 'unwrap' expects 0 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0231",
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
        this.error(`type '${typeName(recvEnum)}' has no method 'okOr'`, fieldSpan, "E0231");
        return argError();
      }
      if (expr.args.length !== 1) {
        this.error(
          `method 'okOr' expects 1 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0231",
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
        this.error(`type '${typeName(recvEnum)}' has no method 'mapErr'`, fieldSpan, "E0231");
        return argError();
      }
      if (expr.args.length !== 1) {
        this.error(
          `method '${methodName}' expects 1 argument(s), found ${expr.args.length}`,
          expr.span,
          "E0231",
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
          "E0231",
        );
        return { kind: "error" };
      }
      if (ft.params.length !== 1) {
        this.error(
          `method '${methodName}' takes a one-parameter function, found ${ft.params.length} parameter(s)`,
          expr.args[0]!.span,
          "E0231",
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
          "E0231",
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
          "E0231",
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
          "E0231",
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

};
}
