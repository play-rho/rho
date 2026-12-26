// The impl-method materialization shell the checker's instance builders
// share: the signature window of the generic-method instantiations is
// spelled in both checker/genmethods.ts (the inherent-side mixin: the
// ext-block and the trait-template materializations) and checker/mono.ts
// (the monomorphization mixin: the inherent-method and trait-template
// ones — the composed checker's mixin order in checker.ts wraps
// WithGenMethods inside WithMono, so the monomorphization spelling's
// member is the one that answers). The shared window — the parameters
// resolved against the instance, the return type, the `isImplMethod`
// signature record, and the body clone — lives here once so the four
// spellings cannot drift; each caller keeps its own orchestration (the
// mut-self receiver mark, the trait name and the requirement conformance
// report, the const-parameter lets, the context save/restore and the
// bounds activation).

import { FnDecl, TypeExpr } from "../ast.js";
import { EnumType, FnSignature, RhoType, StructType } from "../types.js";
import { deepCloneAst } from "./mono-helpers.js";

/** The materialization shell one window answers: the signature under the
 * caller's mangled key, the resolved return type (the trait windows need
 * it for the slice-return refusal before the requirement check), and the
 * body clone (the checker's per-node type maps key on node identity, so
 * each instance checks against its own nodes). */
export interface ImplMethodShell {
  sig: FnSignature;
  returnType: RhoType;
  clone: FnDecl;
}

/**
 * The shared impl-method shell: the parameters resolve against `instance`
 * (`self` binds to it, the rest resolve under the caller's active
 * bindings), the return type falls to the unit when unwritten, and the
 * signature records `isImplMethod` so the methods table's readers see the
 * impl surface. The mut-self receiver mark stays with the caller: the
 * inherent-side trait-template spelling does not set it, the one named
 * difference between the windows.
 */
export function implMethodShellOf(
  chk: { resolveTypeExpr(typeExpr: TypeExpr): RhoType; ctx: { unit: RhoType } },
  instance: StructType | EnumType,
  method: FnDecl,
  mangled: string,
): ImplMethodShell {
  const params: FnSignature["params"] = method.params.map((param) => ({
    name: param.name,
    type: param.isSelf ? instance : chk.resolveTypeExpr(param.type),
    nameSpan: param.nameSpan,
    ...(param.mutBinding === true ? { mutBinding: true } : {}),
  }));
  const returnType = method.returnType ? chk.resolveTypeExpr(method.returnType) : chk.ctx.unit;
  const sig: FnSignature = {
    name: mangled,
    nameSpan: method.nameSpan,
    params,
    returnType,
    declSpan: method.span,
    isImplMethod: true,
  };
  return { sig, returnType, clone: deepCloneAst(method) };
}
