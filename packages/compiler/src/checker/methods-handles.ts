// The type checker, method-call resolution over extern class members: the
// companion and method doors resolved by name and arity, the getter read and
// the setter write.

import { AssignStmt, CallExpr, FieldExpr, FieldTarget } from "../ast.js";
import { RhoType, typeName } from "../types.js";
import { ExternClassInfo } from "./records.js";
import type { CheckerCtor } from "./core.js";

export function WithHandleMethods<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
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
        "E0230",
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
        "E0230",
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
          "E0230",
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
        "E0230",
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
        "E0230",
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
        "E0207",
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
        "E0230",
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
      "E0207",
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
          "E0251",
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
        "E0207",
      );
      this.checkExpr(stmt.value, undefined);
      return this.ctx.unit;
    }
    if (stmt.op !== "=") {
      this.error(
        `cannot '${stmt.op}' a property of '${cls.name}': the setter door writes whole values — read the property into a local first, then write it back`,
        fieldTarget.fieldSpan,
        "E0251",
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
