// The type checker, the compiler-provided operator-trait impls for the primitive types.

import {
  BinaryExpr,
  BlockExpr,
  Expr,
  FnDecl,
  Param,
  TypeExpr,
  UnaryExpr,
} from "../ast.js";
import { Span } from "../span.js";
import { FnSignature, PrimType, RhoType, typeName } from "../types.js";
import { Checker } from "./core.js";
import type { CheckerCtor } from "./core.js";
import {
  OPERATOR_TRAIT_SPECS,
  primOperatorTraitSupport,
} from "./trait-decls.js";
import { jBlock, jIf, jInt, showZeroSpan } from "./synth.js";

/**
 * The operator traits' primitive half: the compiler itself is the impl.
 * A `T: Add` bound admits `i32` because the builtin `+` answers it — the
 * bound-satisfaction law reads `primOperatorTraitSupport` (trait-decls.ts,
 * the same tables the operator spelling is judged by), so writing the bound
 * emits no code (the size law the Show printers state). The METHOD spelling
 * (`x.add(y)` on an i32) is the one surface that needs a real function:
 * `ensurePrimOperatorImpl` synthesizes `i32__add` on demand — a body of one
 * ordinary operator expression, so it lowers to exactly the machine op the
 * operator spelling emits (string's `add` is the concat helper's call) —
 * and registers it everywhere a user impl registers. The function exists
 * only when a call site asks for it, and an operator expression never
 * routes through it: `a + b` on a primitive keeps its machine op, so the
 * impl adds no cost to the arithmetic the language already answers.
 */
export function WithPrimOperatorTraits<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {

  /**
   * The compiler-provided operator-trait impl for the primitive receiver,
   * synthesized on demand exactly where a `.add()`/`.cmp()`/... call asks
   * for one. The support table decides first: a method the trait carries
   * but the primitive's operators do not answer (`f32.rem()`) stays on the
   * no-method refusal, naming the operator. Returns undefined for every
   * non-prim receiver (the callers only route prims here) and past the
   * runaway name guard.
   */
  ensurePrimOperatorImpl(recvType: RhoType, methodName: string, span: Span): FnSignature | undefined {
    if (recvType.kind !== "prim") return undefined;
    const spec = OPERATOR_TRAIT_SPECS.find((s) => s.method === methodName);
    if (spec === undefined) return undefined;
    if (!primOperatorTraitSupport(spec.trait, recvType.name)) return undefined;
    const tName = typeName(recvType);
    const mangled = `${tName}__${spec.method}`;
    const existing = this.functions.get(mangled);
    if (existing !== undefined) return existing;
    if (mangled.length > Checker.MAX_MANGLED_NAME_LENGTH) return undefined;
    const decl = buildPrimOpDecl(mangled, spec.trait, spec.method, tName);
    const prim = this.primByName(tName);
    const sig: FnSignature = {
      name: mangled,
      nameSpan: decl.nameSpan,
      params:
        spec.method === "neg"
          ? [{ name: "self", type: prim, nameSpan: decl.nameSpan }]
          : [
              { name: "self", type: prim, nameSpan: decl.nameSpan },
              { name: "other", type: prim, nameSpan: decl.nameSpan },
            ],
      returnType:
        spec.ret === "Self" ? prim : spec.ret === "bool" ? this.ctx.bool : this.ctx.i32,
      declSpan: decl.span,
    };
    sig.traitName = spec.trait;
    // Register everywhere a user impl registers — the method table (the
    // call resolves here on every later site), the trait-impl registry (so
    // a `T: Trait` bound materialized elsewhere sees it), the function
    // order (the lowerer lowers it like any user fn), and the instance
    // queue (the body is ordinary checked rho).
    this.functions.set(mangled, sig);
    this.fnDecls.set(mangled, decl);
    this.fnOrder.push(mangled);
    const typeMethods = this.methods.get(tName) ?? new Map<string, FnSignature>();
    typeMethods.set(spec.method, sig);
    this.methods.set(tName, typeMethods);
    const byType = this.traitImpls.get(spec.trait) ?? new Map<string, Span>();
    if (!byType.has(tName)) byType.set(tName, span);
    this.traitImpls.set(spec.trait, byType);
    this.pendingInstances.push({
      mangled,
      decl,
      bindings: new Map<string, RhoType>(),
      selfType: undefined,
      paramBounds: undefined,
      depth: this.instanceDepth + 1,
    });
    return sig;
  }

  /**
   * The no-method refusal's operator note: when the name is an operator
   * trait's method on a primitive, the refusal says what the trait means
   * here — the operator is the spelling, and the trait holds only where
   * the operator is defined (`f32.rem()` names the integer widths' `%`).
   * Undefined for every other miss, so the plain wording stands.
   */
  primOperatorMethodNote(recvType: RhoType, methodName: string): string | undefined {
    if (recvType.kind !== "prim") return undefined;
    const spec = OPERATOR_TRAIT_SPECS.find((s) => s.method === methodName);
    if (spec === undefined) return undefined;
    const op = OPERATOR_OP_SPELLING[spec.trait];
    if (!primOperatorTraitSupport(spec.trait, recvType.name)) {
      return ` — the operator '${op}' is not defined for '${typeName(recvType)}', so the trait does not hold here`;
    }
    return ` — on a primitive the trait rides the operator: spell 'a ${op} b'`;
  }

};
}

/** The operator each trait's method carries, as the source spells it. */
const OPERATOR_OP_SPELLING: Record<string, string> = {
  Add: "+",
  Sub: "-",
  Mul: "*",
  Div: "/",
  Rem: "%",
  Neg: "-",
  BitAnd: "&",
  BitOr: "|",
  BitXor: "^",
  Shl: "<<",
  Shr: ">>",
  Eq: "==",
  Cmp: "<",
};

/** The binary operator each (non-unary) trait's body spells. */
const TRAIT_BODY_OP: Record<string, BinaryExpr["op"]> = {
  Add: "+",
  Sub: "-",
  Mul: "*",
  Div: "/",
  Rem: "%",
  BitAnd: "&",
  BitOr: "|",
  BitXor: "^",
  Shl: "<<",
  Shr: ">>",
};

function primTypeExpr(name: string): TypeExpr {
  return { kind: "NamedType", name, typeArgs: [], span: showZeroSpan() };
}

function declParam(primName: string, name: string): Param {
  return { name, nameSpan: showZeroSpan(), type: primTypeExpr(primName), isSelf: name === "self", span: showZeroSpan() };
}

/**
 * The impl body: one ordinary operator expression per trait — `self OP
 * other`, `-self`, `self == other`, and Cmp's sign chain `if self < other
 * { -1 } else if other < self { 1 } else { 0 }` (the `<` the primitive
 * ordering operators run, so the method answers the machine compare's
 * sign). Every shape is the program a user would have written.
 */
function buildPrimOpDecl(mangled: string, trait: string, method: string, primName: string): FnDecl {
  const z = showZeroSpan();
  const self: Expr = { kind: "IdentExpr", name: "self", span: z };
  const other: Expr = { kind: "IdentExpr", name: "other", span: z };
  const params =
    method === "neg"
      ? [declParam(primName, "self")]
      : [declParam(primName, "self"), declParam(primName, "other")];
  const retName = trait === "Eq" ? "bool" : trait === "Cmp" ? "i32" : primName;
  let body: BlockExpr;
  if (trait === "Eq") {
    body = jBlock([], { kind: "BinaryExpr", op: "==", left: self, right: other, span: z });
  } else if (trait === "Cmp") {
    const neg1: Expr = { kind: "IntLitExpr", raw: "-1", value: -1n, span: z };
    body = jBlock(
      [],
      jIf(
        { kind: "BinaryExpr", op: "<", left: self, right: other, span: z },
        jBlock([], neg1),
        jBlock([], jIf({ kind: "BinaryExpr", op: "<", left: other, right: self, span: z }, jBlock([], jInt(1)), jBlock([], jInt(0)))),
      ),
    );
  } else if (method === "neg") {
    body = jBlock([], { kind: "UnaryExpr", op: "-", operand: self, span: z } as UnaryExpr);
  } else {
    body = jBlock([], { kind: "BinaryExpr", op: TRAIT_BODY_OP[trait]!, left: self, right: other, span: z });
  }
  return {
    kind: "FnDecl",
    isPub: false,
    name: mangled,
    nameSpan: z,
    params,
    returnType: primTypeExpr(retName),
    body,
    span: z,
  };
}
