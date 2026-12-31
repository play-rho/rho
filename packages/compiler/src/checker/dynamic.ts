// The type checker, the builtin `dynamic` surface — a JavaScript
// value held opaque. The doors are SYNTHESIZED extern signatures (the same
// machinery an `extern "ns" class` member rides): each call site's shape
// mints or reuses one import in the `rho_extern_js` namespace, the section
// spells its boundary signature, the glue serves the door through the
// host's dynamic bridge, and the lowerer reaches it through the ordinary
// extern call path. No declaration exists to check — the surface IS this
// resolution law.

import type { CallExpr, CastExpr, FieldExpr } from "../ast.js";
import type { Span } from "../span.js";
import { RhoType, typeName, type HandleType } from "../types.js";
import type { CheckerCtor } from "./core.js";
import { externRestriction } from "./names.js";
import { externSignatureDiagnostics } from "./signatures.js";
import { FnSignature } from "../types.js";
import { boundaryAbiValue } from "../abi.js";

/** The namespace every dynamic door imports through (the dynamic bridge's). */
const DYNAMIC_NS = "js";
const DYNAMIC_MODULE = `rho_extern_${DYNAMIC_NS}`;

/** A mangle-safe spelling of one type: non-alphanumeric runs fold to `_`. */
function shapeToken(type: RhoType): string {
  return typeName(type).replace(/[^A-Za-z0-9]+/g, "_");
}

/**
 * The builtin `dynamic` surface. One door per SHAPE (a shape two
 * call sites share is one import — the map keys by the method and the
 * argument types' spellings), each a synthesized extern signature in
 * `functions` under its mangled name so the section, the glue and the
 * lowerer flow through the exact machinery a written extern rides:
 *
 *   d.get(key: string)            -> dynamic   `dynamic.get`
 *   d.has(key: string)            -> bool      `dynamic.has`
 *   d.index(i: i32)               -> dynamic   `dynamic.index`
 *   d.set(key: string, v: V)                   `dynamic.set.<V>` — any
 *                                              boundary value V
 *   d.call(m: string, a, b, ...)  -> dynamic   `dynamic.call.<V...>` — the
 *                                              method's name then any
 *                                              boundary values, at most 3
 *   d.json()                      -> string    `dynamic.json` — the JSON
 *                                              form the Show printer prints
 *   d as? T                       -> Result[T, JsError]
 *                                              `dynamic.as.<T>` — a boundary
 *                                              leaf T, the throws law
 *                                              answering the Err arm
 *   (the `for v in d` streaming walk mints `dynamic.iter`, `dynamic.next`
 *   and `dynamic.doneOf` beside the get door — see mintDynamicLoopDoors)
 */
export function WithDynamic<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /** The dynamic doors minted so far, keyed by the shape's mangle key. */
  dynamicDoors = new Map<string, { mangled: string; ordinal: number }>();
  /** The ordinal counter the doors draw from (deterministic call order). */
  dynamicDoorOrdinal = 0;

  /**
   * A method call on a `dynamic` receiver: the surface resolves by NAME
   * here, the value arguments' own types pick the door shapes (a `set`
   * value of i32 and one of string are two doors), and the resolution
   * records the mangled name for the lowerer's extern call path (the
   * receiver borrows, the arguments exactly like a free extern's).
   */
  checkDynamicMethodCall(expr: CallExpr, callee: FieldExpr, recvType: HandleType, expected: RhoType | undefined): RhoType {
    void expected;
    // `.clone()` refuses with the capability law's own code (E0322) before
    // the surface walk — the Clone mixin owns the wording, the handle law
    // owns the code, and a dynamic is one host value as much as a declared
    // handle is one host object.
    if (callee.field === "clone" && expr.args.length === 0) {
      this.error(
        `cannot clone a value of type 'dynamic' — a dynamic is a capability (E0322): the value names ONE host value (the host table releases its id when the last reference drops), so a copy would name it twice; pass the value as-is, or read what you need through the dynamic surface`,
        callee.fieldSpan,
        "E0322",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    switch (callee.field) {
      case "get":
        return this.dynamicDoorCall(expr, callee, recvType, "get", "get", [
          { name: "key", type: this.ctx.string, nameSpan: expr.args[0]?.span ?? callee.fieldSpan },
        ], this.ctx.dynamicHandle(), false, "get(key: string) -> dynamic");
      case "has":
        return this.dynamicDoorCall(expr, callee, recvType, "has", "has", [
          { name: "key", type: this.ctx.string, nameSpan: expr.args[0]?.span ?? callee.fieldSpan },
        ], this.ctx.bool, false, "has(key: string) -> bool");
      case "index":
        return this.dynamicDoorCall(expr, callee, recvType, "index", "index", [
          { name: "i", type: this.ctx.i32, nameSpan: expr.args[0]?.span ?? callee.fieldSpan },
        ], this.ctx.dynamicHandle(), false, "index(i: i32) -> dynamic");
      case "set": {
        // The value argument's OWN type picks the door: checked first (the
        // spelling carries no type to resolve against), then held against
        // the boundary set — a value that cannot cross the host boundary
        // cannot ride the bridge, and the refusal names the set.
        if (expr.args.length !== 2) {
          this.error(
            `'dynamic.set' takes 2 arguments (key: string, value), found ${expr.args.length} — spell 'd.set("key", value)'`,
            expr.span,
            "E0231",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        const argType = this.checkExpr(expr.args[0]!, this.ctx.string);
        this.unify(argType, this.ctx.string, expr.args[0]!.span, "argument 1 of 'dynamic.set'");
        const valueType = this.checkExpr(expr.args[1]!, undefined);
        if (valueType.kind === "error") return { kind: "error" };
        const value = boundaryAbiValue(valueType);
        if (value === undefined) {
          this.error(
            externRestriction(
              "dynamic.set",
              `takes a '${typeName(valueType)}' value — the bridge serves the boundary set only (the scalars, string, Bytes, the arrays, structs, tuples, enums, Option, Map, Set and dynamic itself); convert the value into a boundary type first, or spell a host function that takes it`,
            ),
            expr.args[1]!.span,
            "E0301",
          );
          return { kind: "error" };
        }
        const token = shapeToken(valueType);
        return this.dynamicDoorCall(
          expr,
          callee,
          recvType,
          `set:${token}`,
          `set.${token}`,
          [
            { name: "key", type: this.ctx.string, nameSpan: expr.args[0]!.span },
            { name: "value", type: valueType, nameSpan: expr.args[1]!.span },
          ],
          this.ctx.unit,
          false,
          `set(key: string, value: ${typeName(valueType)})`,
        );
      }
      case "call": {
        // The method name is the first argument (a string); the rest cross
        // as the boundary values they already are, each argument's own type
        // picking the shared door. At most 3 — the arity cap keeps the
        // door table bounded and the bridge signature plain.
        if (expr.args.length < 1 || expr.args.length > 4) {
          this.error(
            `'dynamic.call' takes the method name plus 0..3 arguments, found ${expr.args.length === 0 ? 0 : expr.args.length - 1} — spell 'd.call("method")' or 'd.call("method", a, b)'`,
            expr.span,
            "E0231",
          );
          for (const a of expr.args) this.checkExpr(a, undefined);
          return { kind: "error" };
        }
        const nameType = this.checkExpr(expr.args[0]!, this.ctx.string);
        this.unify(nameType, this.ctx.string, expr.args[0]!.span, "the method name of 'dynamic.call'");
        const argTypes: RhoType[] = [];
        for (let i = 1; i < expr.args.length; i++) {
          const t = this.checkExpr(expr.args[i]!, undefined);
          if (t.kind === "error") return { kind: "error" };
          const value = boundaryAbiValue(t);
          if (value === undefined) {
            this.error(
              externRestriction(
                "dynamic.call",
                `takes argument ${i} of type '${typeName(t)}' — the bridge serves the boundary set only (the scalars, string, Bytes, the arrays, structs, tuples, enums, Option, Map, Set and dynamic itself); convert the value into a boundary type first`,
              ),
              expr.args[i]!.span,
              "E0301",
            );
            return { kind: "error" };
          }
          argTypes.push(t);
        }
        const token = argTypes.map(shapeToken).join("_") || "void";
        return this.dynamicDoorCall(
          expr,
          callee,
          recvType,
          `call:${argTypes.map(typeName).join(",")}`,
          `call.${token}`,
          [
            { name: "method", type: this.ctx.string, nameSpan: expr.args[0]!.span },
            ...argTypes.map((t, i) => ({ name: `a${i}`, type: t, nameSpan: expr.args[i + 1]!.span })),
          ],
          this.ctx.dynamicHandle(),
          false,
          `call(method: string${argTypes.length > 0 ? `, ${argTypes.map(typeName).join(", ")}` : ""}) -> dynamic`,
        );
      }
      case "json":
        // The JSON form: the door the Show printer prints through (and a
        // direct call takes). The spelling law lives host-side — the
        // bridge answers stringify's own face with the pinned edges (the
        // declined values' bounded typeof form, the cycle's TypeError
        // propagating uncaptured) — the module sees one string.
        return this.dynamicDoorCall(
          expr,
          callee,
          recvType,
          "json",
          "json",
          [],
          this.ctx.string,
          false,
          "json() -> string",
        );
      default:
        this.error(
          `type 'dynamic' has no method '${callee.field}' — the dynamic surface is: get(key: string) -> dynamic, has(key: string) -> bool, index(i: i32) -> dynamic, set(key: string, value), call(method: string, ...) -> dynamic, json() -> string, and the 'as?' cast to a boundary leaf answers Result[T, JsError]`,
          callee.fieldSpan,
          "E0231",
        );
        for (const a of expr.args) this.checkExpr(a, undefined);
        return { kind: "error" };
    }
  }

  /**
   * Mint (or reuse) one door WITHOUT a call site: the registration half of
   * `dynamicDoorCall`, shared with the streaming walk's doors (the `for v
   * in d` lowering calls `dynamic__iter`/`dynamic__next`/`dynamic__doneOf`
   * with no written call site to record). Keyed by the same shape map, so
   * a loop's get door and a written `d.get(...)` share one import.
   */
  ensureDynamicDoor(
    shapeKey: string,
    doorName: string,
    params: { name: string; type: RhoType; nameSpan: Span }[],
    recvType: HandleType,
    returnType: RhoType,
    throws: boolean,
    span: Span,
    diagnosticReturn?: RhoType,
  ): string {
    const mangled = `dynamic__${doorName.replace(/\./g, "_")}`;
    let door = this.dynamicDoors.get(shapeKey);
    if (door === undefined) {
      door = { mangled, ordinal: this.dynamicDoorOrdinal++ };
      this.dynamicDoors.set(shapeKey, door);
    }
    if (!this.functions.has(door.mangled)) {
      // The door's own signature checks against the extern boundary law —
      // the same walk a written extern declaration runs, with the door's
      // own name on the diagnostics. A throws door checks its DECLARED
      // (unwrapped) return, exactly like a written `throws` extern does;
      // the unit-returning set door skips the result walk (a unit result
      // is the section's own omission, the law every extern keeps).
      const checkReturn = diagnosticReturn ?? (returnType.kind === "prim" && returnType.name === "unit" ? undefined : returnType);
      if (checkReturn !== undefined) {
        externSignatureDiagnostics(this, `dynamic.${doorName}`, params, checkReturn, span);
      }
      const sig: FnSignature = {
        name: door.mangled,
        nameSpan: span,
        params: [{ name: "self", type: recvType, nameSpan: span }, ...params],
        returnType,
        declSpan: span,
        extern: {
          module: DYNAMIC_MODULE,
          name: `dynamic.${doorName}`,
          ordinal: door.ordinal,
          ...(throws ? { throws: true } : {}),
        },
      };
      this.functions.set(door.mangled, sig);
      this.fnOrder.push(door.mangled);
    }
    return door.mangled;
  }

  /**
   * The streaming walk's doors (the `for v in d` lowering's imports):
   * minted once per module the first time a dynamic iterable is checked —
   * the loop binds the iterator once, pulls one { value, done } wrapper
   * per step, ends on the wrapper's done flag, and reads the element
   * through the get door a written call shares.
   */
  mintDynamicLoopDoors(span: Span): void {
    const dynamic = this.ctx.dynamicHandle();
    this.ensureDynamicDoor("get", "get", [
      { name: "key", type: this.ctx.string, nameSpan: span },
    ], dynamic, dynamic, false, span);
    this.ensureDynamicDoor("iter", "iter", [], dynamic, dynamic, false, span);
    this.ensureDynamicDoor("next", "next", [], dynamic, dynamic, false, span);
    this.ensureDynamicDoor("doneOf", "doneOf", [], dynamic, this.ctx.bool, false, span);
  }

  /**
   * The boundary LEAF the leaf conversion accepts: the scalars the extern
   * results carry (i32, i64, f32, f64, byte, bool, char), string and
   * Bytes. Anything else answers undefined — a composite comes off the
   * host tree through the element walk's own doors (an extern's declared
   * composite parameter), never off an opaque value.
   */
  dynamicAsLeaf(targetType: RhoType): RhoType | undefined {
    if (targetType.kind === "prim") {
      switch (targetType.name) {
        case "i32":
        case "i64":
        case "f32":
        case "f64":
        case "byte":
        case "bool":
        case "char":
        case "string":
          return targetType;
      }
      return undefined;
    }
    if (targetType.kind === "bytes") return targetType;
    return undefined;
  }

  /**
   * The leaf conversion's cast arm (`d as? T`): one door per leaf SHAPE
   * (`dynamic.as.<T>`), the section row spelling the auto
   * `Result[T, JsError]` composite whole and the throws cell set — the
   * bridge catches the host's mismatch and builds the Err arm through the
   * composite walk's check/build, the same law the `throws`-marked rows
   * keep. The boundary diagnostics run on the leaf (the declared Ok arm),
   * the throws rows' own law; the cast records the door's mangled name for
   * the lowerer's cast path.
   */
  checkDynamicAsDoor(expr: CastExpr, recvType: HandleType, targetType: RhoType): RhoType {
    const leaf = this.dynamicAsLeaf(targetType)!;
    const resultType = this.ctx.getOrCreateResult(leaf, this.ctx.getOrCreateJsError());
    const token = shapeToken(leaf);
    const mangled = this.ensureDynamicDoor(
      `as:${token}`,
      `as.${token}`,
      [],
      recvType,
      resultType,
      true,
      expr.span,
      leaf,
    );
    this.dynamicAsCasts.set(expr, mangled);
    return resultType;
  }

  /**
   * Mint (or reuse) one door and record the call: the synthesized
   * signature lands in `functions` under its mangled name exactly once per
   * shape, the call records the name for the lowerer's extern path, and
   * the arguments check against the door's parameters (the receiver is
   * params[0], never an argument).
   */
  dynamicDoorCall(
    expr: CallExpr,
    callee: FieldExpr,
    recvType: HandleType,
    shapeKey: string,
    doorName: string,
    params: { name: string; type: RhoType; nameSpan: Span }[],
    returnType: RhoType,
    throws: boolean,
    surface: string,
    diagnosticReturn?: RhoType,
  ): RhoType {
    if (expr.args.length !== params.length) {
      this.error(
        `'dynamic.${callee.field}' takes ${params.length} argument(s) — ${surface} — found ${expr.args.length}`,
        expr.span,
        "E0231",
      );
      for (const a of expr.args) this.checkExpr(a, undefined);
      return { kind: "error" };
    }
    const mangled = this.ensureDynamicDoor(shapeKey, doorName, params, recvType, returnType, throws, callee.fieldSpan, diagnosticReturn);
    for (let i = 0; i < expr.args.length; i++) {
      const param = params[i]!;
      const argType = this.checkExpr(expr.args[i]!, param.type);
      this.unify(argType, param.type, expr.args[i]!.span, `argument ${i + 1} of 'dynamic.${callee.field}'`);
    }
    this.handleCalls.set(expr, mangled);
    return returnType;
  }

};
}

