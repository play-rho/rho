// The trait-method shape conformance the impl collectors share: a trait
// requirement method may declare its own type parameters, and the impl
// method serving it declares the same count of its own — names local to the
// method, bounds at least the requirement's, and a signature that matches
// the requirement's shape under the positional renaming. The structural
// comparison lives here once so the concrete collector (checker/impls.ts)
// and the generic-template collector cannot drift; each caller keeps its
// own diagnostics voice around the structured answers.

import { FnDecl, TraitMethodSig, TypeExpr } from "../ast.js";

/** One structured conformance refusal: the diagnostic's code and message. */
export interface TraitMethodShapeRefusal {
  code: string;
  message: string;
}

/** The conformance answer: `ok` or one structured refusal. */
export type TraitMethodShapeVerdict =
  | { kind: "ok" }
  | { kind: "refusal"; refusal: TraitMethodShapeRefusal };

/** The bound traits one positional parameter carries, by parameter name. */
function boundsOf(bounds: { param: string; traits: { name: string }[] }[] | undefined, param: string): string[] {
  return bounds?.find((b) => b.param === param)?.traits.map((t) => t.name) ?? [];
}

/**
 * Whether the trait-side type expression `req` and the impl-side `impl`
 * spell the same shape. Every bare trait-side name in `rename` reads the
 * impl method's corresponding own parameter; every name in `assocBindings`
 * (the impl's associated-type bindings, under their bare and `Self.`-prefixed
 * spellings) reads the bound type. Everything else compares structurally:
 * names, type-argument counts, element lists. Fixed-array lengths compare by
 * written text (a signature length is a literal or an associated-const
 * projection; the projection resolves per impl).
 */
function shapesConform(
  req: TypeExpr,
  impl: TypeExpr,
  rename: Map<string, string>,
  assocBindings: Map<string, TypeExpr>,
): boolean {
  if (req.kind === "NamedType" && req.typeArgs.length === 0) {
    const bound = assocBindings.get(req.name);
    if (bound !== undefined) return shapesConform(bound, impl, rename, assocBindings);
  }
  if (req.kind !== impl.kind) return false;
  switch (req.kind) {
    case "NamedType": {
      const other = impl as TypeExpr & { name: string; typeArgs: TypeExpr[] };
      const renamed = rename.get(req.name);
      if (renamed !== undefined) {
        // A requirement parameter is a bare name: the impl side answers the
        // corresponding bare parameter, no arguments on either.
        return other.name === renamed && other.typeArgs.length === 0 && req.typeArgs.length === 0;
      }
      return (
        req.name === other.name &&
        req.typeArgs.length === other.typeArgs.length &&
        req.typeArgs.every((arg, i) => shapesConform(arg, other.typeArgs[i]!, rename, assocBindings))
      );
    }
    case "FnTypeExpr": {
      const other = impl as TypeExpr & { params: TypeExpr[]; ret: TypeExpr };
      return (
        req.params.length === other.params.length &&
        req.params.every((p, i) => shapesConform(p, other.params[i]!, rename, assocBindings)) &&
        shapesConform(req.ret, other.ret, rename, assocBindings)
      );
    }
    case "TupleTypeExpr": {
      const other = impl as TypeExpr & { elems: TypeExpr[] };
      return (
        req.elems.length === other.elems.length &&
        req.elems.every((e, i) => shapesConform(e, other.elems[i]!, rename, assocBindings))
      );
    }
    case "ArrayTypeExpr": {
      const other = impl as TypeExpr & { elem: TypeExpr; lengthText: string };
      return req.lengthText === other.lengthText && shapesConform(req.elem, other.elem, rename, assocBindings);
    }
    case "DynTypeExpr": {
      return (req as TypeExpr & { name: string }).name === (impl as TypeExpr & { name: string }).name;
    }
    default:
      // Unit, error and const-argument spellings match by kind alone.
      return true;
  }
}

/**
 * The impl method's conformance to a generic requirement's signature shape:
 * the impl declares the same parameter count, every positional parameter
 * and the return type match under the renaming (trait parameter i reads the
 * impl's parameter i), the receiver mutability agrees, and the impl's
 * bounds include every trait bound the requirement declares (a stricter
 * impl parameter is legal — its calls then re-check the stronger bound — a
 * looser one is not: the impl body would see less than the trait promises).
 * Answers `ok`, or one structured refusal carrying the code and message.
 */
export function genericTraitMethodConformance(
  traitName: string,
  req: TraitMethodSig,
  impl: FnDecl,
  implTargetSpelling: string,
  assocBindings?: { name: string; type: TypeExpr }[],
): TraitMethodShapeVerdict {
  const reqParams = req.typeParams ?? [];
  const implParams = impl.typeParams ?? [];
  if (reqParams.length > 0 && implParams.length === 0) {
    return {
      kind: "refusal",
      refusal: {
        code: "E0231",
        message: `method '${impl.name}' must declare its own type parameters: trait '${traitName}' spells the generic requirement 'fn ${req.name}[${reqParams.join(", ")}](...)' — the impl's method declares one parameter per requirement parameter (its own local names), and the call infers them from its arguments`,
      },
    };
  }
  if (reqParams.length !== implParams.length) {
    return {
      kind: "refusal",
      refusal: {
        code: "E0231",
        message: `method '${impl.name}' declares ${implParams.length} own type parameter(s), but trait '${traitName}' spells ${reqParams.length} on its requirement 'fn ${req.name}[${reqParams.join(", ")}](...)' — the impl's list maps onto the requirement's positionally`,
      },
    };
  }
  const rename = new Map<string, string>();
  reqParams.forEach((p, i) => rename.set(p, implParams[i]!));
  // The trait's abstract members read through the impl's bindings: a bare
  // `Item` and the `Self.Item` spelling both compare as the impl bound the
  // member (`type Item = i32;`), exactly the resolution the concrete
  // signatures' collector gets from the assoc context. The binding's own
  // spelling names the impl's owner parameters, which pass through by name.
  const assoc = new Map<string, TypeExpr>();
  for (const b of assocBindings ?? []) {
    assoc.set(b.name, b.type);
    assoc.set(`Self.${b.name}`, b.type);
  }

  // The receiver-mutability agreement: the requirement's spelling is the
  // contract (the same law the concrete signatures' collector enforces).
  const implMut = impl.params[0]?.mutSelf === true;
  const reqMut = req.params[0]?.mutSelf === true;
  if (implMut !== reqMut) {
    return {
      kind: "refusal",
      refusal: {
        code: "E0217",
        message: reqMut
          ? `method '${impl.name}' must declare 'mut self': trait '${traitName}' spells the mutating receiver, and every dispatch through the bound hands the impl the borrowed place — write 'fn ${impl.name}[${implParams.join(", ")}](mut self)'`
          : `method '${impl.name}' cannot declare 'mut self': trait '${traitName}' spells the plain by-value 'self', so the dispatcher hands an owned copy whose mutation would be lost — write 'fn ${impl.name}[${implParams.join(", ")}](self)'`,
      },
    };
  }
  if (req.params.length !== impl.params.length) {
    return {
      kind: "refusal",
      refusal: {
        code: "E0231",
        message: `method '${impl.name}' has ${impl.params.length} parameter(s), but trait '${traitName}' expects ${req.params.length}`,
      },
    };
  }
  for (let i = 0; i < req.params.length; i++) {
    const reqParam = req.params[i]!;
    const implParam = impl.params[i]!;
    if (reqParam.isSelf) continue; // the receiver's type is `Self` on both sides
    if (!shapesConform(reqParam.type, implParam.type, rename, assoc)) {
      return {
        kind: "refusal",
        refusal: {
          code: "E0231",
          message: `method '${impl.name}' parameter '${implParam.name}' does not match the requirement's shape: trait '${traitName}' spells 'fn ${req.name}[${reqParams.join(", ")}]' with parameter '${reqParam.name}', and the impl's signature must match it (each requirement parameter reads the impl method's corresponding own parameter) — align the signature of '${impl.name}' on '${implTargetSpelling}' with the trait's`,
        },
      };
    }
  }
  if ((req.returnType === undefined) !== (impl.returnType === undefined)) {
    return {
      kind: "refusal",
      refusal: {
        code: "E0231",
        message: `method '${impl.name}' disagrees with the requirement on the return type: trait '${traitName}' spells 'fn ${req.name}' ${req.returnType !== undefined ? "with" : "without"} a '->' — the impl spells it ${impl.returnType !== undefined ? "with" : "without"} one`,
      },
    };
  }
  if (req.returnType !== undefined && impl.returnType !== undefined && !shapesConform(req.returnType, impl.returnType, rename, assoc)) {
    return {
      kind: "refusal",
      refusal: {
        code: "E0231",
        message: `method '${impl.name}' return type does not match the requirement's shape: trait '${traitName}' spells 'fn ${req.name}[${reqParams.join(", ")}]' answering under its own parameters, and the impl's answer must read the same with its own parameters in the requirement's positions`,
      },
    };
  }
  // The bounds law, at the impl site: every trait bound the requirement
  // declares on parameter i must appear on the impl's parameter i. A
  // stricter impl parameter is legal (its stronger bound re-checks at every
  // call); a looser one would let the impl body see less than the trait's
  // callers were made to prove.
  for (let i = 0; i < reqParams.length; i++) {
    const required = boundsOf(req.typeParamBounds, reqParams[i]!);
    if (required.length === 0) continue;
    const carried = new Set(boundsOf(impl.typeParamBounds, implParams[i]!));
    const missing = required.filter((t) => !carried.has(t));
    if (missing.length > 0) {
      return {
        kind: "refusal",
        refusal: {
          code: "E0231",
          message: `method '${impl.name}' declares parameter '${implParams[i]}' without the bound${missing.length > 1 ? "s" : ""} '${missing.join("', '")}' the requirement spells: trait '${traitName}' bounds '${reqParams[i]}' with ${required.map((t) => `'${t}'`).join(" + ")}, and the impl must satisfy the requirement's bounds at the impl site — write 'fn ${impl.name}[${implParams.map((p, j) => (j === i ? `${p}: ${required.join(" + ")}` : p)).join(", ")}](...)'`,
        },
      };
    }
  }
  return { kind: "ok" };
}
