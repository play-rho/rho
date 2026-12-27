// The type checker, default parameter values: validation and constant folding.

import {
  BoolLitExpr,
  CallExpr,
  CharLitExpr,
  Expr,
  ExternDecl,
  FloatLitExpr,
  FnDecl,
  IdentExpr,
  ImplDecl,
  IntLitExpr,
  Module,
  Param,
  PathExpr,
  StringLitExpr,
  TraitDecl,
  UnaryExpr,
} from "../ast.js";
import { formatConstDefault } from "../format.js";
import { ParamDefault, RhoType } from "../types.js";
import { CaptureRecorder, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { typeExprMentionsAny, walkDefaultCtorTypeArgs } from "./mono-helpers.js";
import { moduleOfName } from "./records.js";

export function WithDefaults<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  // ------------------------------------------------------------------
  // Default parameter values (`fn pad(s: string, width: i32 = 0)`)
  //
  // A trailing parameter may carry `= expr`; a call may omit the argument,
  // and the CALL SITE fills the slot by evaluating the default expression
  // there (the checker clones the expression per omitting call into
  // `defaultArgs`; the lowerer lowers it right after the written arguments).
  // The declaration-time laws live in `checkParamDefaults` below:
  //
  // - the constant law (E0207): the default is one of the forms that name a
  //   compile-time value — a literal (int, float, bool, char, string, or a
  //   leading `-` on a numeric literal), a `const` item, or an enum
  //   constructor (a unit variant, or a payload variant over constant
  //   arguments). Anything with a side effect or a runtime-only name is
  //   refused: the default is inlined into every omitting call site, so it
  //   must have one fixed value to inline.
  // - the type law: the default type-checks against its parameter's type
  //   (literals adapt, exactly like a written argument). On a GENERIC
  //   function the default is checked only for constant shape at the
  //   declaration — the type check runs per call site against the
  //   INSTANTIATED parameter type (`id[i32]()` accepts `= 0`,
  //   `id[string]()` refuses it), because a template has no concrete
  //   parameter type yet. A default that mentions a type parameter is
  //   refused outright: it is one fixed constant shared by every
  //   instantiation.
  // - the surface law: defaults are a function's own call-site surface.
  //   Trait requirements, trait impl methods and externs refuse them (a
  //   call through the trait or across the host boundary reads a fixed
  //   signature that carries no default), closures cannot even spell them
  //   (the closure parameter grammar has no `=`), and an overload set
  //   refuses a defaulted member (resolution reads only the written
  //   arguments, so a default inside a set could never fill — one function
  //   with trailing defaults serves both arities).
  // ------------------------------------------------------------------

  /** The declaration-time default laws, run after the constants register. */
  checkParamDefaults(module: Module): void {
    for (const item of module.items) {
      if (item.kind === "FnDecl") {
        this.checkDeclParamDefaults(item);
      } else if (item.kind === "ImplDecl") {
        // A trait impl's methods must match the trait's requirement exactly
        // (the existing arity law already refuses a count change); the
        // refusal here keeps a same-arity default from splitting the surface
        // a bound call or a dyn receiver reads.
        const traitImpl = item.traitName !== undefined;
        for (const method of item.methods) {
          if (traitImpl) {
            this.refuseParamDefaults(
              method.params,
              "a trait impl's method signature must match the trait's requirement — a call through the trait (a bound or a dyn receiver) reads the requirement, which carries no default",
            );
          } else {
            this.checkDeclParamDefaults(method);
          }
        }
      } else if (item.kind === "ExtDecl") {
        // An ext method carries defaults like an inherent method's (the call
        // site fills them; the receiver never takes one). The block's own
        // type parameters join the method's for the offender walk: a default
        // is one fixed constant across every instantiation, and the target's
        // parameter is exactly as un-concrete at the declaration as the
        // method's own.
        const blockParams = item.typeParams ?? [];
        for (const method of item.methods) {
          const decl =
            blockParams.length === 0
              ? method
              : { ...method, typeParams: [...blockParams, ...(method.typeParams ?? [])] };
          this.checkDeclParamDefaults(decl);
        }
      } else if (item.kind === "TraitDecl") {
        for (const method of item.methods) {
          this.refuseParamDefaults(
            method.params,
            "a trait requirement's signature is the surface every impl and every bound call must match — defaults are one function's own call-site law, so they have no meaning here",
          );
        }
      } else if (item.kind === "ExternDecl") {
        this.refuseParamDefaults(
          item.params,
          "an extern imports one fixed host function — the wasm import takes every parameter, so an omitted argument has no default to fill",
        );
      }
    }
  }

  /** One declaration's default laws: shape, type, display text, export fold. */
  checkDeclParamDefaults(decl: FnDecl): void {
    const isGeneric = this.isGenericDecl(decl.typeParams);
    // The registered signature (a generic template has none — instances
    // build their rows at instantiation, copying `defaultText` through).
    const sig = isGeneric ? undefined : this.functions.get(decl.name);
    // Duplicate names already reported: the signature may hold fewer rows
    // than the declaration, so index-aligned fills only run when the two
    // line up.
    const aligned = sig !== undefined && sig.params.length === decl.params.length;
    const prevModule = this.currentModule;
    this.currentModule = moduleOfName(decl.name);
    for (let i = 0; i < decl.params.length; i++) {
      const param = decl.params[i]!;
      const dflt = param.defaultValue;
      if (dflt === undefined) continue;
      if (param.isSelf) {
        this.error(
          "the receiver cannot take a default value — 'self' is written by every call's receiver, never omitted",
          dflt.span,
        );
        continue;
      }
      const what = `the default of parameter '${param.name}' of '${decl.name}'`;
      if (!this.constDefaultShape(dflt, what)) continue;
      if (isGeneric) {
        // A default that names a type parameter has no fixed value across
        // instantiations; the constant forms can only carry one through an
        // explicit type-argument list on a constructor call.
        let offender: string | undefined;
        walkDefaultCtorTypeArgs(dflt, (te) => {
          for (const tp of decl.typeParams!) {
            if (typeExprMentionsAny(te, [tp])) offender = tp;
          }
        });
        if (offender !== undefined) {
          this.error(
            `${what} cannot mention type parameter '${offender}' — a default is one fixed constant shared by every instantiation, so its type must not depend on the call's type arguments`,
            dflt.span,
          );
        }
        continue;
      }
      // Type law: checked against the declared parameter type, the same
      // expectation-literal-adaptation a written argument lives by.
      this.pushScope();
      const paramType = aligned ? sig!.params[i]!.type : this.resolveTypeExpr(param.type);
      const initType = this.checkExpr(dflt, paramType);
      if (initType.kind !== "error" && paramType.kind !== "error") {
        this.unify(initType, paramType, dflt.span, what);
      }
      this.popScope();
      if (!aligned) continue;
      sig!.params[i]!.defaultText = formatConstDefault(dflt);
      // The export fold: the value the `rho_abi` section spells so the
      // generated glue fills an omitted JS argument with the same constant.
      if (sig!.isExport === true) {
        const folded = this.foldConstDefault(dflt, paramType, decl.name, what);
        if (folded !== undefined) sig!.params[i]!.defaultValue = folded;
      }
    }
    this.currentModule = prevModule;
  }

  /**
   * The constant law for a default expression (E0207): literals (int, float,
   * bool, char, string, or a leading `-` on a numeric literal), a `const`
   * item (bare or module-qualified), or an enum constructor — a `Enum.Variant`
   * path, or a call to one whose every payload argument is itself constant.
   * These are exactly the forms that name one compile-time value, which is
   * what inlining into every omitting call site needs. The enum-constructor
   * arms accept the SHAPE (any `X.Y` path or call to one); resolving the
   * enum is the type law's business (`checkExpr` against the parameter type
   * reports an unknown enum or variant there, and at a generic function the
   * per-call-site clones do).
   */
  constDefaultShape(expr: Expr, what: string): boolean {
    switch (expr.kind) {
      case "IntLitExpr":
      case "FloatLitExpr":
      case "BoolLitExpr":
      case "CharLitExpr":
      case "StringLitExpr":
        return true;
      case "UnaryExpr":
        if (expr.op === "-" && (expr.operand.kind === "IntLitExpr" || expr.operand.kind === "FloatLitExpr")) {
          return true;
        }
        break;
      case "IdentExpr":
        if (this.consts.has(expr.name)) return true;
        // The bare builtin `None` value: the canonical spelling of the
        // zero-payload variant, as constant as the qualified path (the type
        // law resolves it against the parameter's expected type; a shadowing
        // name is a constant or a function there, and this shape answer is
        // the same over-approximation the qualified path's arm makes).
        if (expr.name === "None") return true;
        this.error(
          `${what} must be a constant expression — a literal, a 'const' item or an enum constructor; '${expr.name}' names no constant (E0207)`,
          expr.span,
        );
        return false;
      case "PathExpr": {
        if (this.consts.has(expr.segments.join("."))) return true;
        if (expr.segments.length >= 2) return true;
        this.error(
          `${what} must be a constant expression — a literal, a 'const' item or an enum constructor; '${expr.segments.join(".")}' names no constant (E0207)`,
          expr.span,
        );
        return false;
      }
      case "CallExpr":
        if (expr.callee.kind === "PathExpr" && expr.callee.segments.length >= 2) {
          for (const arg of expr.args) {
            if (!this.constDefaultShape(arg, what)) return false;
          }
          return true;
        }
        // The bare builtin constructors (`Some(0)`, `Ok(n)`, `Err(e)`): the
        // canonical spellings ride the same shape law as the qualified
        // two-segment path. A bare name a user fn shadows is a call with
        // side effects, and the gate keeps the shape law honest about it
        // (the signatures all register before any default validates).
        if (
          expr.callee.kind === "IdentExpr" &&
          (expr.callee.name === "Some" || expr.callee.name === "Ok" || expr.callee.name === "Err") &&
          !this.functions.has(expr.callee.name)
        ) {
          for (const arg of expr.args) {
            if (!this.constDefaultShape(arg, what)) return false;
          }
          return true;
        }
        break;
    }
    this.error(
      `${what} must be a constant expression — a literal, a 'const' item or an enum constructor (E0207): a default is inlined into every call site that omits the argument, so a form with a side effect or a runtime value has nothing to inline`,
      expr.span,
    );
    return false;
  }

  /**
   * The export fold (E0236): a `pub fn`'s default must fold to a scalar or a
   * string — the `rho_abi` section spells each default's exact value so the
   * generated glue can fill an omitted JS argument, and only these two rows
   * have a boundary spelling. An enum-constructor default stays legal on
   * non-exported functions (the rho-side clones inline it); on an export it
   * is refused with the boundary's own voice.
   */
  foldConstDefault(
    expr: Expr,
    paramType: RhoType,
    exportName: string,
    what: string,
  ): ParamDefault | undefined {
    switch (expr.kind) {
      case "IntLitExpr":
      case "FloatLitExpr":
      case "BoolLitExpr":
      case "CharLitExpr":
        return { kind: "scalar", name: this.defaultScalarName(paramType), value: this.literalScalarValue(expr) };
      case "StringLitExpr":
        return { kind: "string", value: expr.value };
      case "UnaryExpr":
        if (expr.op === "-") {
          const inner = this.foldConstDefault(expr.operand, paramType, exportName, what);
          if (inner !== undefined && inner.kind === "scalar" && typeof inner.value !== "boolean") {
            return { kind: "scalar", name: inner.name, value: -inner.value };
          }
        }
        return undefined;
      case "IdentExpr": {
        const cnst = this.consts.get(expr.name);
        return cnst !== undefined ? this.foldConstDefault(cnst.init, paramType, exportName, what) : undefined;
      }
      case "PathExpr": {
        const cnst = this.consts.get(expr.segments.join("."));
        if (cnst !== undefined) return this.foldConstDefault(cnst.init, paramType, exportName, what);
        // An enum-constructor path: no boundary spelling (the error below).
        break;
      }
    }
    this.error(
      `exported '${exportName}' takes a parameter whose default is an enum constructor — an export's default must be a scalar or string constant (E0236): the rho_abi section spells each default's value so hosts fill an omitted argument, and a constructor has no value spelling; drop the default from the export or give it a constant one`,
      expr.span,
      "E0236",
    );
    return undefined;
  }

  /** The boundary scalar row a folded default rides: the parameter's own prim name. */
  defaultScalarName(paramType: RhoType): string {
    return paramType.kind === "prim" && paramType.name !== "unit" ? paramType.name : "i32";
  }

  /** The JS-side value of one literal node (the fold's leaf rows). */
  literalScalarValue(expr: Expr): number | bigint | boolean {
    switch (expr.kind) {
      case "IntLitExpr":
        return expr.value;
      case "FloatLitExpr":
        return expr.value;
      case "BoolLitExpr":
        return expr.value;
      case "CharLitExpr":
        return expr.value;
      default:
        return 0;
    }
  }

  /** Refuse every default in a signature that cannot carry them. */
  refuseParamDefaults(params: Param[], why: string): void {
    for (const param of params) {
      if (param.defaultValue !== undefined) {
        this.error(`a parameter default has no meaning here: ${why}`, param.defaultValue.span);
      }
    }
  }

};
}
