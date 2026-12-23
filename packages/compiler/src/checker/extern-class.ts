// The type checker, the extern class member doors (item 80) — Checker
// members moved out of mono.ts to keep the split's line ceiling.

import type { ExternTypeDecl } from "../ast.js";
import { RhoType, typeName } from "../types.js";
import type { Checker, CheckerCtor } from "./core.js";
import { RECOVERY_NAME } from "../ast.js";
import type { Param, TypeExpr } from "../ast.js";
import type { Span } from "../span.js";
import type { TypeContext } from "../types.js";
import { externRestriction } from "./names.js";
import {
  exportClosureWalk,
  externClosureVoice,
  externSignatureDiagnostics,
  isClosureComposite,
} from "./signatures.js";
import type { ExternClassInfo, ExternClassMemberSig } from "./records.js";
import { FnSignature, HandleType } from "../types.js";
import { boundaryAbiValue } from "../abi.js";
import { ExternTypeMember } from "../ast.js";

/**
 * An opaque host handle (item 80): the nominal type registers here — every
 * mention resolves to it regardless of declaration order — and its laws
 * check at the declaration: `pub` has no meaning on an import-side type (an
 * extern is an import, never an export), the namespace is spelled, and
 * generics have nothing to instantiate (the host holds one concrete object
 * table).
 */
export function registerExternTypeDecl(checker: { lintName(name: string, span: Span, what: "type"): void; typeDecls: Map<string, { isPub: boolean; kind: "struct" | "enum" | "extern type" }>; error(message: string, span: Span, code?: string): unknown; typeNameTaken(name: string): boolean; ctx: TypeContext }, item: ExternTypeDecl): void {
    checker.lintName(item.name, item.nameSpan, "type");
    checker.typeDecls.set(item.name, { isPub: true, kind: "extern type" });
    if (item.attributes?.some((a) => a.attr === "export")) {
      checker.error(
        `'${item.name}' carries #[export] — an extern declaration imports the host surface, it never exports this module's; drop the attribute`,
        item.nameSpan,
        "E0251",
      );
    }
    if (item.ns === "") {
      checker.error(
        `extern type '${item.name}' names an empty namespace — spell the host module the handle's doors live in (for example extern "dom" type ${item.name};)`,
        item.nameSpan,
        "E0251",
      );
    }
    if (item.ns === "wasi_snapshot_preview1") {
      checker.error(
        `extern type '${item.name}' declares the 'wasi_snapshot_preview1' namespace — the preview1 vocabulary is the fixed WASI seam the host tier gate serves, not a host-object namespace; pick the host's own namespace`,
        item.nameSpan,
        "E0251",
      );
    }
    if (checker.typeNameTaken(item.name)) {
      checker.error(`type '${item.name}' is already defined`, item.nameSpan);
      return;
    }
    checker.ctx.defineHandle(item.ns, item.name, item.nameSpan);
}

export function WithExternClass<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * Register one `extern "ns" type/class` handle declaration's member
   * surface (item 80's third piece). Each member becomes a synthesized
   * extern signature in `functions` under its mangled name — the wasm
   * import one `rho_extern_<ns>` door per declared shape — so the
   * emitter's import section, the section's import rows and the glue's
   * host bindings flow through the exact machinery a written `extern`
   * declaration rides. The member laws (E0252) check here: the member
   * shapes, the arity law (overloads at distinct arities), the receiver
   * spellings, and the boundary law over every member signature.
   */
  collectExternTypeSignature(decl: ExternTypeDecl, nextOrdinal: (mangled: string) => number): void {
    if (!decl.isClass) return;
    const handleType = this.ctx.lookup(decl.name);
    if (handleType === undefined || handleType.kind !== "handle") {
      // Pass 1 refused the declaration (a name collision, say); nothing to
      // resolve members against, and the root cause already reported.
      return;
    }
    const members: ExternClassMemberSig[] = [];
    const cls: ExternClassInfo = { name: decl.name, ns: decl.ns, type: handleType, members };
    // The member law first, over the WRITTEN declarations: a member name
    // binds one host door per shape — the same name at one arity twice
    // refuses, and a name shared across kinds would bind one host function
    // to two door signatures. The pre-scan runs before any member builds,
    // so the duplicate registers nothing (the second spelling's own
    // collection would otherwise refuse with the already-defined voice
    // beside the law's).
    const seen = new Map<string, ExternTypeMember>();
    for (const member of decl.members) {
      const mname = member.kind === "constructor" ? "new" : member.name;
      const marity =
        member.kind === "constructor"
          ? member.params.length
          : member.kind === "method"
            ? Math.max(member.params.length - 1, 0)
            : member.kind === "static"
              ? member.params.length
              : member.kind === "setter"
                ? 1
                : 0;
      const key = `${member.kind}:${mname}@${marity}`;
      const priorKind = seen.get(`door:${mname}`);
      if (seen.has(key) || (priorKind !== undefined && priorKind.kind !== member.kind && member.kind !== "setter" && member.kind !== "getter")) {
        this.error(
          `class '${decl.name}' declares '${mname}' twice${seen.has(key) ? ` at arity ${marity}` : " across kinds"} — a member name binds one host door per shape; overloads live at distinct arities of the same kind`,
          member.span,
          "E0252",
        );
        continue;
      }
      seen.set(key, member);
      if (priorKind === undefined) seen.set(`door:${mname}`, member);
    }
    for (const member of decl.members) {
      const mname = member.kind === "constructor" ? "new" : member.name;
      const marity =
        member.kind === "constructor"
          ? member.params.length
          : member.kind === "method"
            ? Math.max(member.params.length - 1, 0)
            : member.kind === "static"
              ? member.params.length
              : member.kind === "setter"
                ? 1
                : 0;
      if (!seen.has(`${member.kind}:${mname}@${marity}`) || seen.get(`${member.kind}:${mname}@${marity}`) !== member) {
        continue; // the duplicate spelling: the law's error already reported
      }
      const built = this.collectExternClassMember(decl, handleType, member, nextOrdinal);
      if (built !== undefined) members.push(built);
    }
    this.externClasses.set(decl.name, cls);
  }

  /**
   * One member of an `extern "ns" class`: the shape laws, then the
   * synthesized extern signature. The mangled fn name keys `functions`
   * (`Class__member`, the impl-method convention with kind spellings for
   * the accessor pair); the wasm import is `rho_extern_<ns>` with the
   * member's field. An overload suffix (`@arity`) rides BOTH spellings
   * when the class carries two members of the name — deterministic for
   * the host binding, which binds one function per field.
   */
  collectExternClassMember(
    decl: ExternTypeDecl,
    handleType: HandleType,
    member: ExternTypeMember,
    nextOrdinal: (mangled: string) => number,
  ): ExternClassMemberSig | undefined {
    const refuse = (message: string, span: Span): undefined => {
      this.error(message, span, "E0252");
      return undefined;
    };
    let kind: ExternClassMemberSig["kind"];
    let name: string;
    let nameSpan: Span;
    let params: Param[];
    let returnType: TypeExpr | undefined;
    let span: Span;
    let valueParamSpan: Span | undefined;
    switch (member.kind) {
      case "constructor":
        kind = "constructor";
        name = "new";
        nameSpan = member.span;
        params = member.params;
        returnType = undefined;
        span = member.span;
        break;
      case "static":
      case "method":
        kind = member.kind;
        name = member.name;
        nameSpan = member.nameSpan;
        params = member.params;
        returnType = member.returnType;
        span = member.span;
        break;
      case "getter":
        kind = "getter";
        name = member.name;
        nameSpan = member.nameSpan;
        params = [];
        returnType = member.returnType;
        span = member.span;
        break;
      case "setter":
        kind = "setter";
        name = member.name;
        nameSpan = member.nameSpan;
        valueParamSpan = member.param.nameSpan;
        params = [member.param];
        returnType = undefined;
        span = member.span;
        break;
    }
    // The shape laws.
    if (kind === "getter" && returnType === undefined) {
      return refuse(`getter '${decl.name}.${name}' declares no result type — spell the read's type ('get ${name}() -> T;')`, span);
    }
    if (kind === "setter" && params[0]!.name === RECOVERY_NAME) {
      return refuse(`setter '${decl.name}.${name}' declares no written value — spell the parameter ('set ${name}(v: T);')`, span);
    }
    if (kind === "method" || kind === "static") {
      for (const p of params) {
        if (kind === "static" && p.name === "self") {
          return refuse(`static '${decl.name}.${name}' takes no receiver — a static carries no object; spell the parameters only ('static fn ${name}(...)')`, p.nameSpan);
        }
        if (kind === "method" && p === params[0] && p.name !== "self") {
          return refuse(`method '${decl.name}.${name}' declares its receiver first — spell 'self' as the first parameter ('fn ${name}(self, ...)')`, p.nameSpan);
        }
        if (kind === "method" && p !== params[0] && p.name === "self") {
          return refuse(`method '${decl.name}.${name}' declares 'self' twice — the receiver is the first parameter only`, p.nameSpan);
        }
      }
      if (kind === "method" && params[0]?.name !== "self") {
        return refuse(`method '${decl.name}.${name}' takes no receiver — spell 'self' as the first parameter ('fn ${name}(self, ...)'), or mark it 'static fn ${name}(...)' to drop the object`, span);
      }
    }
    // The `self` parameter's type is the class's own handle — spelled bare
    // it resolves here, never through the written annotation.
    const resolvedParams: { name: string; type: RhoType; nameSpan: Span }[] = [];
    for (const p of params) {
      const type = p.name === "self" && kind === "method" ? handleType : this.resolveTypeExpr(p.type);
      resolvedParams.push({ name: p.name, type, nameSpan: p.nameSpan });
    }
    const resolvedReturn = returnType !== undefined ? this.resolveTypeExpr(returnType) : this.ctx.unit;
    if (kind === "constructor") {
      // The constructor BUILDS the handle: the host constructs the object,
      // stores it, materializes the module-side handle, and answers its
      // pointer. The declared parameters are the door's; the result is the
      // handle the class names.
      const explicit = resolvedParams.find((p) => p.name === "self");
      if (explicit !== undefined) {
        return refuse(`constructor '${decl.name}.new' takes no receiver — 'new' builds the object; drop the 'self' parameter`, explicit.nameSpan);
      }
    }
    // Overloads: the arity suffix only when the class declares another
    // member of the same name (one host door per declared shape; the
    // suffix keeps both bindings bindable).
    const arity = kind === "constructor" || kind === "static" || kind === "method"
      ? resolvedParams.length - (kind === "method" ? 1 : 0)
      : kind === "setter" ? 1 : 0;
    const overloaded = decl.members.some((m) => {
      const mname = m.kind === "constructor" ? "new" : (m as { name?: string }).name;
      if (mname !== name) return false;
      if (m.kind !== member.kind) return false;
      return m !== (member as ExternTypeMember);
    });
    const arityTag = overloaded ? `@${arity}` : "";
    const mangled =
      kind === "constructor" ? `${decl.name}__new${arityTag}`
      : kind === "static" ? `${decl.name}__${name}${arityTag}`
      : kind === "method" ? `${decl.name}__${name}${arityTag}`
      : kind === "getter" ? `${decl.name}__get_${name}`
      : `${decl.name}__set_${name}`;
    const wasmField =
      kind === "constructor" ? `${decl.name}.new${arityTag}`
      : kind === "static" ? `${decl.name}.${name}${arityTag}`
      : kind === "method" ? `${decl.name}.${name}${arityTag}`
      : kind === "getter" ? `${decl.name}.${name}`
      : `${decl.name}.set_${name}`;
    // The member's signature checks against the extern boundary law (the
    // parameters borrow, the result stays flat) — the same walk a written
    // extern declaration runs, with the member's own door named. The
    // constructor's result is the class's own handle (the law allows a
    // handle result: the host materializes the object).
    const checkParams = kind === "method" ? resolvedParams.slice(1) : resolvedParams;
    const checkReturn = kind === "constructor" ? handleType : resolvedReturn;
    const effectiveSpan = kind === "constructor" ? span : returnType?.span ?? span;
    // The member's signature checks against the extern boundary law — the
    // same walk a written extern declaration runs (the parameters borrow,
    // the result stays flat), with the member's own door named. The
    // constructor's result is the class's own handle: the host materializes
    // the module-side object, so the handle result is the door's answer.
    externSignatureDiagnostics(this, `${decl.name}.${wasmField}`, checkParams, checkReturn, effectiveSpan);
    // The door's own signature: the instance shapes carry the receiver
    // FIRST — the wasm import reads the object pointer, then the
    // arguments. A method's written `self` already resolved into
    // `resolvedParams` (typed the class); a getter/setter spell no
    // receiver, so the synthesized self rides here. A constructor or
    // static carries the declared parameters alone.
    const selfParams =
      kind === "getter"
        ? [{ name: "self", type: handleType, nameSpan }]
        : kind === "setter"
          ? [{ name: "self", type: handleType, nameSpan: valueParamSpan ?? nameSpan }]
          : [];
    const sig: FnSignature = {
      name: mangled,
      nameSpan,
      params: [...selfParams, ...resolvedParams],
      returnType: kind === "constructor" ? handleType : resolvedReturn,
      declSpan: span,
      extern: {
        module: `rho_extern_${decl.ns}`,
        name: wasmField,
        ordinal: nextOrdinal(mangled),
      },
    };
    if (this.functions.has(mangled)) {
      this.error(`function '${mangled}' is already defined`, nameSpan);
      return undefined;
    }
    this.functions.set(mangled, sig);
    this.fnOrder.push(mangled);
    return { kind, name, arity, mangled, wasmField, params: sig.params, returnType: sig.returnType, span };
  }
};
}
