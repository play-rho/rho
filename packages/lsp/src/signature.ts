/**
 * The method-call layer of signature help — server side only.
 *
 * `analysis.js`'s `signatureHelpAt` answers plain and module-qualified
 * callees; this module layers method calls (`text.split(`, `p.area(`) on
 * top of it: the receiver's checker type resolved off the innermost call's
 * AST, the builtin method tables for primitive and collection receivers,
 * the impl blocks' methods for structs and enums (with `self` left out so
 * the shown parameters line up with the call's arguments).
 *
 * It lives apart from `analysis.js` on purpose: the browser playground
 * bundles that module, and this layer's reflective AST walk and method
 * tables would ride along unused. The server imports both, so an editor's
 * signature help covers every callee shape while the page keeps its bundle
 * at the base.
 */

import {
  baseTypeName,
  builtinMethodsOfTypeName,
  calleeBeforeParen,
  enclosingCallArg,
  formatTypeExpr,
  positionToOffset,
  resolveMethodDocumentation,
  signatureOf,
  signatureHelpAt,
  spanContainsInclusive,
  paramsOfLabel,
  type AnalysisDoc,
  type LspPosition,
  type SignatureHelp,
  type SignatureInformation,
} from "./analysis/index.js";
import { formatConstDefault } from "@play-rho/compiler";
import type { Expr, Module, Span } from "@play-rho/compiler";

/**
 * The receiver expression of the innermost method call whose `(` sits at
 * `parenOffset`: a reflective walk (the analysis has no call-context query)
 * that collects the CallExpr containing the offset, innermost first, and
 * hands back the object of its `recv.name(...)` callee. Undefined for a
 * plain or qualified call.
 */
function methodReceiverAt(module: Module, parenOffset: number): Expr | undefined {
  let best: { span: Span; object: Expr } | undefined;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (typeof node.kind !== "string") {
      for (const child of Object.values(node)) visit(child);
      return;
    }
    if (node.kind === "CallExpr") {
      const span = node.span as Span;
      const callee = node.callee as { kind?: string; object?: Expr; field?: string };
      if (
        spanContainsInclusive(span, parenOffset) &&
        callee?.kind === "FieldExpr" &&
        callee.object !== undefined &&
        (best === undefined || span.end - span.start <= best.span.end - best.span.start)
      ) {
        best = { span, object: callee.object };
      }
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(module.items);
  return best?.object;
}

/** The signature list of a method call callee (`text.split`, `p.area`). */
function signaturesOfMethod(
  doc: AnalysisDoc,
  methodName: string,
  parenOffset: number,
): SignatureInformation[] {
  const receiver = methodReceiverAt(doc.module, parenOffset);
  if (receiver === undefined) return [];
  const type = doc.analysis?.typeOf.get(receiver);
  if (type === undefined) return [];
  const enumBase = type.kind === "enum" ? type.def.genericBase : undefined;
  // A slice view or a fixed array is a struct-kind carrying a `slice` /
  // `fixArray` def; its table answers under the receiver kind, like every
  // other builtin receiver's.
  const viewBase =
    type.kind === "struct"
      ? type.def.slice !== undefined
        ? "slice"
        : type.def.fixArray !== undefined
          ? "fixarray"
          : // The compiler-provided Range value struct rides its own table —
            // no impl block in the document answers the walk methods.
            type.def.name === "Range" && type.def.value === true
            ? "range"
            : undefined
      : undefined;
  if (
    type.kind === "prim" ||
    type.kind === "array" ||
    type.kind === "map" ||
    type.kind === "set" ||
    type.kind === "bytes" ||
    viewBase !== undefined ||
    // The strict spellings: a user generic enum's `genericBase` is its own
    // name, so only these two mean the builtin enum surface.
    enumBase === "Option" ||
    enumBase === "Result"
  ) {
    // `builtinMethodsOfTypeName` accepts both spellings — the display names
    // (`Array`, `Option`) and the receiver kinds (`array`, `option`) — so the
    // kind itself names the table (the guarded `enumBase` is "Option"/"Result",
    // aliased cases too).
    const name = viewBase ?? enumBase ?? (type.kind === "prim" ? type.name : type.kind);
    const methods = builtinMethodsOfTypeName(name);
    const spec = methods?.find((candidate) => candidate.name === methodName);
    if (spec === undefined) return [];
    // The doc text resolves through the compiler's one law: a linked entry
    // (`charAt`, `getOr`) helps with the linked builtin's contract.
    return [signatureOf(spec.signature, paramsOfLabel(spec.signature), resolveMethodDocumentation(spec))];
  }
  if (type.kind === "struct" || type.kind === "enum") {
    // The impl blocks' method, `self` left out so the shown parameters line
    // up with the call's arguments — the active parameter counts those.
    const targetName = baseTypeName(type.def.name);
    for (const item of doc.module.items) {
      if (item.kind !== "ImplDecl") continue;
      if (item.targetType.kind !== "NamedType" || baseTypeName(item.targetType.name) !== targetName) {
        continue;
      }
      const method = item.methods.find((candidate) => candidate.name === methodName);
      if (method === undefined) continue;
      const selfFirst = method.params[0]?.name === "self" ? 1 : 0;
      const params = method.params.slice(selfFirst);
      let label = `fn ${methodName}(`;
      const spans: Array<[number, number]> = [];
      for (let i = 0; i < params.length; i++) {
        if (i > 0) label += ", ";
        const start = label.length;
        // A trailing default rides its spelled value (`step: i32 = 1`), the
        // same text the formatter would print (see formatConstDefault).
        const type = `${params[i]!.name}: ${formatTypeExpr(params[i]!.type)}`;
        label +=
          params[i]!.defaultValue !== undefined
            ? `${type} = ${formatConstDefault(params[i]!.defaultValue!)}`
            : type;
        spans.push([start, label.length]);
      }
      label += `) -> ${method.returnType !== undefined ? formatTypeExpr(method.returnType) : "unit"}`;
      return [signatureOf(label, spans)];
    }
  }
  return [];
}

/**
 * The server's signature help: the analysis base — plain and qualified
 * callees, overloads all listed — plus the method calls this module
 * resolves. Null everywhere the base is null and the callee is not a
 * method. A method's help highlights the positional argument the caret
 * sits in, the way the base highlights a plain call's: `self` stays out of
 * the shown parameters (the impl blocks' entries), so the active parameter
 * index counts the call's arguments directly, capped at the last slot.
 */
export function signatureHelpAtWithMethods(doc: AnalysisDoc, position: LspPosition): SignatureHelp | null {
  const base = signatureHelpAt(doc, position);
  if (base !== null) return base;

  const offset = positionToOffset(doc.text, position);
  const call = enclosingCallArg(doc.text, offset);
  if (call === undefined) return null;
  const callee = calleeBeforeParen(doc.text, call.paren);
  if (callee === "" || !callee.includes(".")) return null;
  const signatures = signaturesOfMethod(doc, callee.slice(callee.lastIndexOf(".") + 1), call.paren);
  if (signatures.length === 0) return null;
  const help: SignatureHelp = { signatures, activeSignature: 0 };
  const parameterCount = signatures[0]!.parameters?.length ?? 0;
  if (parameterCount > 0) {
    help.activeParameter = Math.min(call.argIndex, parameterCount - 1);
  }
  return help;
}
