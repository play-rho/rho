/**
 * Signature help: `signatureHelpAt` over plain, qualified and constructor
 * sugar callees, with the active-overload pick by argument types.
 */

import type * as Compiler from "@play-rho/compiler";
import {
  ARRAY_METHODS,
  builtinConstructorsOf,
  BYTES_METHODS,
  F32_METHODS,
  F64_METHODS,
  FIXARRAY_METHODS,
  hasConstructorSugar,
  I32_METHODS,
  I64_METHODS,
  MAP_METHODS,
  OPTION_METHODS,
  RESULT_METHODS,
  SET_METHODS,
  SLICE_METHODS,
  STRING_METHODS,
  WEAK_METHODS,
  type BuiltinMethodSpec,
} from "@play-rho/compiler/builtins-doc";
import type { CallExpr, Expr, FnDecl, FnSignature, RhoType, Span, TypeExpr } from "./compiler-types.js";
import {
  builtinFunctionOf,
  docMarkdown,
  formatConstDefaultText,
  formatRhoType,
  formatTypeExpr,
  isIdentCharCode,
  positionToOffset,
  type AnalysisDoc,
  type LspPosition,
  type MarkupContent,
} from "./doc.js";
import { findEnumDecl, findExternDecl, findFnDecl } from "./locals.js";
import {
  findEnclosingFn,
  innermostAstNode,
  resolveEnumDefByName,
  visibleLocalAt,
} from "./visibility-index.js";
import { docCommentAbove } from "./hover.js";

// ---------------------------------------------------------------------------
// Signature Help
// ---------------------------------------------------------------------------

/** One parameter of a signature, labeled by `[start, end)` offsets into the signature's label string. */
export interface SignatureParameter {
  label: [number, number];
}

/** One callable's signature as `textDocument/signatureHelp` shows it. */
export interface SignatureInformation {
  label: string;
  parameters?: SignatureParameter[];
  documentation?: MarkupContent;
}

/** LSP `SignatureHelp`: every overload of the call under the caret. */
export interface SignatureHelp {
  signatures: SignatureInformation[];
  activeSignature: number;
  activeParameter?: number;
}

/**
 * A signature label built piecewise, so each parameter's `[start, end)` span
 * inside the label string is exact for the client's parameter highlighting.
 */
interface LabeledSignature {
  label: string;
  params: Array<[number, number]>;
}

function labelFromCheckerSig(
  plainName: string,
  sig: Compiler.FnSignature,
  isPub: boolean,
): LabeledSignature {
  let label = `${isPub ? "pub " : ""}fn ${plainName}(`;
  const params: Array<[number, number]> = [];
  for (let i = 0; i < sig.params.length; i++) {
    if (i > 0) label += ", ";
    const start = label.length;
    // A trailing default rides its spelled value (`width: i32 = 0`) — the
    // checker wrote the text, the same the formatter would print — so the
    // help names the defaulted parameter AND shows what omission fills. A
    // variadic rest spells the element it gathers (`rest: i32...`), the
    // shape the source wrote — never the gathered array the checker builds.
    const v = sig.variadic;
    const type =
      v !== undefined && i === v.paramIndex
        ? `${sig.params[i]!.name}: ${formatRhoType(v.elem)}...`
        : `${sig.params[i]!.name}: ${formatRhoType(sig.params[i]!.type)}`;
    label +=
      sig.params[i]!.defaultText !== undefined ? `${type} = ${sig.params[i]!.defaultText}` : type;
    params.push([start, label.length]);
  }
  label += `) -> ${formatRhoType(sig.returnType)}`;
  return { label, params };
}

/** The AST half of `labelFromCheckerSig`, for programs the checker could not run on. */
function labelFromAstParams(
  spelling: string,
  params: ReadonlyArray<{ name: string; type: TypeExpr; defaultValue?: Expr; variadic?: boolean }>,
  returnType: TypeExpr | undefined,
): LabeledSignature {
  let label = spelling;
  const spans: Array<[number, number]> = [];
  for (let i = 0; i < params.length; i++) {
    if (i > 0) label += ", ";
    const start = label.length;
    // A variadic rest spells the element it gathers (`rest: T...`), the
    // shape the source wrote — the AST keeps the element type.
    const variadic = params[i]!.variadic === true ? "..." : "";
    const type = `${params[i]!.name}: ${formatTypeExpr(params[i]!.type)}${variadic}`;
    label +=
      params[i]!.defaultValue !== undefined
        ? `${type} = ${formatConstDefaultText(params[i]!.defaultValue!)}`
        : type;
    spans.push([start, label.length]);
  }
  label += `) -> ${returnType !== undefined ? formatTypeExpr(returnType) : "unit"}`;
  return { label, params: spans };
}

/**
 * Parameter spans read back out of a finished signature string (a builtin's
 * `detail`): the first `(`..the matching `)` split on top-level commas.
 * Undefined when the label does not spell a call shape.
 */
export function paramsOfLabel(label: string): Array<[number, number]> | undefined {
  const open = label.indexOf("(");
  if (open === -1) return undefined;
  let depth = 0;
  const spans: Array<[number, number]> = [];
  let start = open + 1;
  for (let i = open; i < label.length; i++) {
    const ch = label[i];
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) {
        const text = label.slice(start, i).trim();
        if (text !== "") spans.push([start, start + text.length]);
        return spans;
      }
    } else if (ch === "," && depth === 1) {
      const text = label.slice(start, i).trim();
      if (text !== "") spans.push([start, start + text.length]);
      start = i + 1;
    }
  }
  return undefined;
}

/** Build a `SignatureInformation` from a label and optional spans/doc. */
export function signatureOf(
  label: string,
  spans?: Array<[number, number]>,
  documentation?: string,
): SignatureInformation {
  const info: SignatureInformation = { label };
  if (spans !== undefined && spans.length > 0) {
    info.parameters = spans.map((label_) => ({ label: label_ }));
  }
  if (documentation !== undefined) info.documentation = { kind: "markdown", value: documentation };
  return info;
}

/** The signature list of a plain (unqualified) callee name. */
function signaturesOfName(doc: AnalysisDoc, name: string): SignatureInformation[] {
  const overloadSet = doc.analysis?.overloads.get(name);
  if (overloadSet !== undefined && overloadSet.length > 0) {
    const decl = findFnDecl(doc.module, name);
    const isPub = decl?.isPub ?? false;
    const setDoc = decl !== undefined ? docMarkdown(docCommentAbove(doc, decl.nameSpan)) : undefined;
    return overloadSet.map((sig) => {
      const built = labelFromCheckerSig(name, { ...sig, name }, isPub);
      return signatureOf(built.label, built.params, setDoc);
    });
  }
  const resolved = doc.analysis?.functions.get(name);
  const decl = findFnDecl(doc.module, name);
  if (decl !== undefined) {
    const built =
      resolved !== undefined
        ? labelFromCheckerSig(name, { ...resolved, name }, decl.isPub)
        : labelFromAstParams(`${decl.isPub ? "pub " : ""}fn ${name}(`, decl.params, decl.returnType);
    return [signatureOf(built.label, built.params, docMarkdown(docCommentAbove(doc, decl.nameSpan)))];
  }
  const extern = findExternDecl(doc.module, name);
  if (extern !== undefined) {
    const sig = resolved !== undefined ? { ...resolved, name } : undefined;
    const built = sig !== undefined
      ? labelFromCheckerSig(name, sig, false)
      : labelFromAstParams(`extern "${extern.module}" fn ${name}(`, extern.params, extern.returnType);
    return [signatureOf(built.label, built.params)];
  }
  const builtin = builtinFunctionOf(name);
  if (builtin !== undefined) {
    return [signatureOf(builtin.detail, paramsOfLabel(builtin.detail), builtin.documentation)];
  }
  return [];
}

/** The signature list of a qualified callee (`vec.make`, `vec.Color.Red`). */
function signaturesOfQualified(doc: AnalysisDoc, callee: string): SignatureInformation[] {
  const parts = callee.split(".");
  if (parts.length === 2) {
    // An in-file enum's variant call (`Color.Rgb(1, 2)`): the payloads are
    // the parameters.
    const enumDecl = findEnumDecl(doc.module, parts[0]!);
    const variant = enumDecl?.variants.find((v) => v.name === parts[1]);
    if (enumDecl !== undefined && variant !== undefined) {
      const def = resolveEnumDefByName(doc, enumDecl.name);
      const layout = def?.variants.find((v) => v.name === variant.name);
      let label = `${enumDecl.name}.${variant.name}(`;
      const spans: Array<[number, number]> = [];
      const appendPayload = (text: string): void => {
        if (spans.length > 0) label += ", ";
        const start = label.length;
        label += text;
        spans.push([start, label.length]);
      };
      if (layout !== undefined) {
        const payloads = layout.payloads ?? (layout.payload !== undefined ? [layout.payload] : []);
        for (const payload of payloads) appendPayload(formatRhoType(payload));
      } else if (variant.payload !== undefined && variant.payload.length > 0) {
        for (const payload of variant.payload) appendPayload(formatTypeExpr(payload));
      }
      return [signatureOf(`${label})`, spans)];
    }
  }
  // A project module's item: the merged tables key it `mod.name`.
  const overloads = doc.project?.overloads.get(callee);
  if (overloads !== undefined && overloads.length > 0) {
    const module = doc.project?.modules.find((m) => callee.startsWith(`${m.name}.`));
    const plainName = parts[parts.length - 1]!;
    const isPub = module?.ast.items.some(
      (item) => item.kind === "FnDecl" && item.name === callee && item.isPub,
    );
    return overloads.map((sig) => {
      const built = labelFromCheckerSig(plainName, { ...sig, name: plainName }, isPub ?? false);
      return signatureOf(built.label, built.params);
    });
  }
  const single = doc.project?.functions.get(callee);
  if (single !== undefined) {
    const module = doc.project?.modules.find((m) => callee.startsWith(`${m.name}.`));
    const plainName = parts[parts.length - 1]!;
    const isPub = module?.ast.items.some(
      (item) => item.kind === "FnDecl" && item.name === callee && item.isPub,
    );
    const built = labelFromCheckerSig(plainName, { ...single, name: plainName }, isPub ?? false);
    return [signatureOf(built.label, built.params)];
  }
  return [];
}

/**
 * The builtin method table of a receiver type name, if any. Both spellings
 * each receiver carries are accepted: the display name (`Array`, `Slice` —
 * what completion's receiver text spells) and the checker's receiver kind
 * (`array`, `slice`, `fixarray` — what the hover path's `receiverOfRhoType`
 * yields), so a hover or a signature help cannot miss a table by passing the
 * kind where the display name was expected.
 */
export function builtinMethodsOfTypeName(name: string): readonly BuiltinMethodSpec[] | undefined {
  switch (name) {
    case "string":
      return STRING_METHODS;
    case "Array":
    case "array":
      return ARRAY_METHODS;
    case "Slice":
    case "slice":
      return SLICE_METHODS;
    case "fixarray":
      return FIXARRAY_METHODS;
    case "Bytes":
    case "bytes":
      return BYTES_METHODS;
    case "Map":
    case "map":
      return MAP_METHODS;
    case "Set":
    case "set":
      return SET_METHODS;
    case "Option":
    case "option":
      return OPTION_METHODS;
    case "Result":
    case "result":
      return RESULT_METHODS;
    case "Weak":
    case "weak":
      return WEAK_METHODS;
    case "f64":
      return F64_METHODS;
    case "f32":
      return F32_METHODS;
    case "i64":
      return I64_METHODS;
    case "i32":
      return I32_METHODS;
    default:
      return undefined;
  }
}

/**
 * The innermost unmatched call paren at or before the caret, with the
 * 0-based index of the argument the caret sits in. A forward scan keeps the
 * law exact: strings (escapes included), line comments and block comments
 * never count, brackets nest, and only commas at the paren's own depth
 * count as argument separators.
 */
export function enclosingCallArg(text: string, offset: number): { paren: number; argIndex: number } | undefined {
  const stack: number[] = [];
  const brackets: string[] = [];
  let i = 0;
  const end = Math.min(offset, text.length);
  while (i < end) {
    const ch = text[i]!;
    const next = i + 1 < text.length ? text[i + 1]! : "";
    if (ch === "/" && next === "/") {
      const nl = text.indexOf("\n", i);
      i = nl === -1 ? end : nl + 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      const close = text.indexOf("*/", i + 2);
      i = close === -1 ? end : close + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i++;
      while (i < end) {
        const c = text[i]!;
        if (c === "\\") {
          i += 2;
          continue;
        }
        i++;
        if (c === ch) break;
      }
      continue;
    }
    if (ch === "(") stack.push(i);
    else if (ch === ")") stack.pop();
    else if (ch === "{" || ch === "[") brackets.push(ch);
    else if (ch === "}" || ch === "]") brackets.pop();
    i++;
  }
  const paren = stack[stack.length - 1];
  if (paren === undefined) return undefined;
  let argIndex = 0;
  let depth = 0;
  for (let j = paren + 1; j < end; j++) {
    const c = text[j];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) argIndex++;
  }
  return { paren, argIndex };
}

/** The callee spelled before a call paren: identifiers, `.` and `.` segments, no whitespace gaps. */
export function calleeBeforeParen(text: string, paren: number): string {
  let end = paren;
  while (end > 0 && (text[end - 1] === " " || text[end - 1] === "\t")) end--;
  let start = end;
  while (start > 0) {
    const c = text[start - 1]!;
    if (isIdentCharCode(c.charCodeAt(0)) || c === "." || c === ":") start--;
    else break;
  }
  const callee = text.slice(start, end);
  // A lone `.` or `.` prefix (mid-typing) names nothing yet.
  return /^[A-Za-z_][A-Za-z0-9_]*(?:\.\w+)*$/.test(callee) ? callee : "";
}

/**
 * The signature help of the call whose argument list the caret sits in: the
 * callee resolved plain or module-qualified — overloads all listed — with
 * `activeParameter` from the commas before the caret and `activeSignature`
 * set to the overload the argument count fits, when one does. Null
 * everywhere else (no open paren, an unresolvable callee). Method calls
 * (`text.split(`) resolve through `signatureHelpAtWithMethods` in the
 * server's `./signature.js`, layered on top of this base.
 */
/**
 * The signature list of the constructor sugar (`Array.new(`, `Bytes.new(`):
 * one entry per arity form of the builtin type — the capacity form's
 * parameter is named `capacity`, the two-argument forms' `count`. Undefined
 * when the callee is not `Type.new` over a sugar-bearing type name, or when
 * a local binding shadows the type name (then `x.new` is that value's own
 * field access and the method layer answers).
 */
function signaturesOfConstructorSugar(
  doc: AnalysisDoc,
  callee: string,
  offset: number,
): SignatureInformation[] | undefined {
  if (!callee.includes(".")) return undefined;
  const dot = callee.lastIndexOf(".");
  const objectName = callee.slice(0, dot);
  if (callee.slice(dot + 1) !== "new") return undefined;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(objectName)) return undefined;
  if (!hasConstructorSugar(objectName)) return undefined;
  const enclosingFn = findEnclosingFn(doc.module, offset);
  if (
    enclosingFn !== undefined &&
    visibleLocalAt(enclosingFn, offset, objectName, doc.analysis) !== undefined
  ) {
    return undefined;
  }
  // The detail's signature is everything before the " — " note; the
  // parameter spans read back out of it, so the editor can highlight the
  // slot the caret sits in.
  return builtinConstructorsOf(objectName).map((spec) => {
    const signature = spec.detail.split(" — ")[0] ?? spec.detail;
    return signatureOf(signature, paramsOfLabel(signature), spec.documentation);
  });
}

/**
 * The help for a listed signature set with no checker-resolved overload
 * table to consult (the constructor sugar's forms): the arity heuristics
 * alone — the form whose parameter count fits the caret's argument slot,
 * then the smallest form that reaches the slot, then the widest, then the
 * first — with `activeParameter` capped at the chosen form's last slot.
 */
function helpWithActiveOverload(signatures: SignatureInformation[], argIndex: number): SignatureHelp | null {
  if (signatures.length === 0) return null;
  const arityOf = (info: SignatureInformation): number => info.parameters?.length ?? 0;
  const argCount = argIndex + 1;
  let activeSignature = signatures.findIndex((info) => arityOf(info) === argCount);
  if (activeSignature === -1) {
    for (let i = 0; i < signatures.length; i++) {
      const arity = arityOf(signatures[i]!);
      if (arity > argIndex && (activeSignature === -1 || arity < arityOf(signatures[activeSignature]!))) {
        activeSignature = i;
      }
    }
  }
  if (activeSignature === -1) {
    let widest = -1;
    for (const info of signatures) {
      if (arityOf(info) > widest) widest = arityOf(info);
    }
    activeSignature = signatures.findIndex((info) => arityOf(info) === widest);
  }
  if (activeSignature === -1) activeSignature = 0;
  const help: SignatureHelp = { signatures, activeSignature };
  const parameterCount = arityOf(signatures[activeSignature]!);
  if (parameterCount > 0) {
    help.activeParameter = Math.min(argIndex, parameterCount - 1);
  }
  return help;
}

export function signatureHelpAt(doc: AnalysisDoc, position: LspPosition): SignatureHelp | null {
  const offset = positionToOffset(doc.text, position);
  const call = enclosingCallArg(doc.text, offset);
  if (call === undefined) return null;
  const argIndex = call.argIndex;
  const callee = calleeBeforeParen(doc.text, call.paren);
  if (callee === "") return null;

  // The constructor sugar's own help (`Array.new(`, `Bytes.new(`): the
  // builtin type's arity forms, every one listed — `capacity` names the
  // one-argument form's parameter, `count` the two-argument forms'. A local
  // binding shadowing the type name keeps its meaning (no sugar help), the
  // same guard the completions and the hover carry.
  const sugarSignatures = signaturesOfConstructorSugar(doc, callee, offset);
  if (sugarSignatures !== undefined) {
    return helpWithActiveOverload(sugarSignatures, argIndex);
  }

  const signatures = callee.includes(".")
    ? signaturesOfQualified(doc, callee)
    : signaturesOfName(doc, callee);
  if (signatures.length === 0) return null;

  // The overload the caret's argument list fits, in order of preference:
  // the checker's own answer — the call's resolved argument types against
  // each member's parameter types, exact interned-type equality (the law
  // `5` lands on the i32 member and `5i64` on the i64 one); failing that,
  // an exact arity match; failing that, the smallest overload that reaches
  // the caret's argument slot (a caret right after a comma sits in the next
  // slot, which only the longer overloads have); failing that, the largest
  // — the call may simply over-fill its overload set, and the widest
  // signature is the honest host for the capped parameter below.
  const arityOf = (info: SignatureInformation): number => info.parameters?.length ?? 0;
  const argCount = argIndex + 1;
  let activeSignature = overloadByArgTypes(doc, callee, call.paren, signatures);
  if (activeSignature === -1) {
    activeSignature = signatures.findIndex((info) => arityOf(info) === argCount);
  }
  if (activeSignature === -1) {
    let widest = -1;
    for (let i = 0; i < signatures.length; i++) {
      const arity = arityOf(signatures[i]!);
      if (arity > argIndex && (activeSignature === -1 || arity < arityOf(signatures[activeSignature]!))) {
        activeSignature = i;
      }
      if (arity > widest) widest = arity;
    }
    if (activeSignature === -1) {
      activeSignature = signatures.findIndex((info) => arityOf(info) === widest);
    }
  }
  if (activeSignature === -1) activeSignature = 0;
  const help: SignatureHelp = { signatures, activeSignature };
  // The active parameter is capped at the chosen signature's last slot: a
  // call that over-fills its arguments keeps the help honest about where the
  // caret is without pointing past the parameter list.
  const shown = signatures[activeSignature]!;
  const parameterCount = shown.parameters?.length ?? 0;
  if (parameterCount > 0) {
    help.activeParameter = Math.min(argIndex, parameterCount - 1);
  }
  return help;
}

/**
 * The overload member the call's written arguments pick, by exact type
 * identity against the checker's tables: the innermost CallExpr containing
 * `paren`, each argument's resolved RhoType, and the callee's overload set
 * (`overloads` — the same table the signature list was built from). The
 * member whose parameter types all equal the argument types wins; types are
 * interned, so identity is the checker's own equality. -1 when the call's
 * arguments are not all typed yet (mid-edit), when the callee names no
 * overload set, or when no member matches exactly — the arity heuristics
 * answer then.
 */
function overloadByArgTypes(
  doc: AnalysisDoc,
  callee: string,
  paren: number,
  signatures: SignatureInformation[],
): number {
  const analysis = doc.analysis;
  if (analysis === undefined || signatures.length < 2) return -1;
  const plain = callee.includes(".") ? callee.split(".").pop()! : callee;
  // The plain callee's set lives in the document's own tables; a qualified
  // callee's in the merged project tables, under the qualified name.
  const set = analysis.overloads.get(plain) ?? doc.project?.overloads.get(callee);
  if (set === undefined || set.length !== signatures.length) return -1;
  const callNode = innermostAstNode(doc.module, Math.max(0, paren - 1), new Set(["CallExpr"])) as unknown as
    | (Compiler.CallExpr & { span: Span })
    | undefined;
  if (callNode === undefined) return -1;
  const argTypes: RhoType[] = [];
  for (const arg of callNode.args) {
    const type = analysis.typeOf.get(arg as unknown as Expr);
    if (type === undefined) return -1;
    argTypes.push(type);
  }
  if (argTypes.length === 0) return -1;
  for (let i = 0; i < set.length; i++) {
    const member = set[i]!;
    if (member.params.length !== argTypes.length) continue;
    let all = true;
    for (let p = 0; p < member.params.length; p++) {
      if (member.params[p]!.type !== argTypes[p]) {
        all = false;
        break;
      }
    }
    if (all) return i;
  }
  return -1;
}
