/**
 * Hover: `hoverAt` and the context-driven hover resolution it dispatches to,
 * plus the doc-comment and struct-field helpers hover, completion and
 * rename share.
 */

import type * as Compiler from "@play-rho/compiler";
import { resolveMethodDocumentation } from "@play-rho/compiler/builtins-doc";
import type { CheckResult, ConstDecl, EnumDef, Expr, FnDecl, ProjectModuleInfo, RhoType, Span, StructDecl, StructDef, Token, TraitDecl, TypeExpr, VariantLayout } from "./compiler-types.js";
import {
  builtinFunctionOf,
  builtinTypeOf,
  CompletionItemKind,
  docMarkdown,
  formatEnumDecl,
  formatExternSignature,
  formatFnSignature,
  formatRhoType,
  formatStructDecl,
  formatTypeExpr,
  formatVariantSignature,
  positionToOffset,
  rhoMarkdown,
  spanContainsInclusive,
  spanToRange,
  type AnalysisDoc,
  type CompletionItem,
  type Hover,
  type LspPosition,
  type LspRange,
} from "./doc.js";
import {
  constDeclSignature,
  deferredAssignmentSeen,
  findConstDecl,
  findEnumDecl,
  findExternDecl,
  findFnDecl,
  findStructDecl,
  findTokenAtOffset,
  findTraitDecl,
  formatTraitDecl,
  ownGenericParamAt,
  signatureForFnDecl,
  type AstContext,
} from "./locals.js";
import {
  findAstContext,
  findEnclosingFn,
  innermostAstNode,
  lookupType,
  resolveEnumDefByName,
  resolveStructDefByName,
  visibleLocalAt,
} from "./visibility-index.js";
import { closeAfter, openBrackets, tokenCountBefore } from "./completion.js";
import {
  baseTypeName,
  cloneDefaultHover,
  eqCmpDefaultHover,
  hoverForConstructorSugar,
  hoverForFloatMethod,
  receiverOfRhoType,
  showDefaultHover,
} from "./dot-completions.js";
import { builtinMethodsOfTypeName } from "./signature-help.js";
import {
  interpIdentSpanAt,
  onModuleHead,
  plainPathSegments,
  writtenHeadOfSpan,
} from "./rename.js";
import { identBeforeBracketGroup, isStructLiteralBrace } from "./semantic-tokens.js";
import { importBindingName, importDeclsOf } from "./imports.js";

/**
 * The contiguous `//` comment run on the lines directly above a declaration
 * (the way `///` headers are written over std's items), as one string.
 * Undefined when no readable comment sits directly above: every comment of
 * the run stands on its own line (a trailing note on a code line documents
 * nothing that follows it), a blank line ends the run — `rho doc`'s law, so
 * a unit's header comment never joins the first declaration's own run — and
 * between the run and the declaration's own line there may be nothing but
 * whitespace and the declaration's keywords. Block comments stay out — they
 * annotate nothing by position the way a line above a name does.
 */
export function docCommentAbove(doc: AnalysisDoc, nameSpan: Span): string | undefined {
  const declLineStart = doc.text.lastIndexOf("\n", Math.max(0, nameSpan.start - 1)) + 1;
  const parts: string[] = [];
  let boundary = declLineStart;
  for (let i = doc.comments.length - 1; i >= 0; i--) {
    const comment = doc.comments[i]!;
    // Scanned nearest-first: a comment at or below the boundary is not a
    // candidate — look higher.
    if (comment.end > boundary) continue;
    // Code between this comment and the boundary ends the block.
    if (doc.text.slice(comment.end, boundary).trim() !== "") break;
    // A blank line ends the run, the way `rho doc` reads one: the unit
    // header a declaration follows stays the module's description and never
    // rides the declaration's hover too.
    if (/\n[^\S\n]*\n/.test(doc.text.slice(comment.end, boundary))) break;
    const ownLineStart = doc.text.lastIndexOf("\n", Math.max(0, comment.start - 1)) + 1;
    if (doc.text.slice(ownLineStart, comment.start).trim() !== "") break;
    const text = comment.text.replace(/\s+$/, "");
    if (!text.startsWith("//")) break;
    parts.unshift(text.replace(/^\/\/+/, "").trimStart());
    boundary = comment.start;
  }
  return parts.length > 0 ? parts.join("\n") : undefined;
}

/**
 * The doc comment above a declaration in an imported module's own source:
 * the same contiguous-own-line law `docCommentAbove` walks the open
 * document's scanned comments with, run as a plain line scan over the
 * module's text (its comments were never scanned into `doc.comments`, and
 * the declaration's span addresses the composite source).
 */
function moduleDocCommentAbove(module: Compiler.ProjectModuleInfo, nameSpan: Span): string | undefined {
  const local = nameSpan.start - module.base;
  const source = module.source;
  const declLineStart = source.lastIndexOf("\n", Math.max(0, local - 1)) + 1;
  // Slice off the final newline first: its split artifact is the empty
  // string, not a blank line above the declaration.
  const head = source.slice(0, declLineStart);
  const lines = head.endsWith("\n") ? head.slice(0, -1).split("\n") : head.split("\n");
  const parts: string[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i]!.trim();
    // A blank line ends the run — `rho doc`'s law, and what keeps a unit's
    // header (a /// block above a blank line) off its first declaration's
    // hover. Code ends it too.
    if (trimmed === "") break;
    if (!trimmed.startsWith("//")) break;
    parts.unshift(trimmed.replace(/^\/\/+/, "").trimStart());
  }
  return parts.length > 0 ? parts.join("\n") : undefined;
}

/**
 * The doc comment above the declaration `nameSpan` names: the open
 * document's own comment scan for a root-file span, the owning imported
 * module's source scan for a composite one (a resolved analysis's merged
 * module carries imported declarations past the root text's end).
 */
function declDocComment(doc: AnalysisDoc, nameSpan: Span): string | undefined {
  if (nameSpan.start < doc.text.length && nameSpan.end <= doc.text.length) {
    return docCommentAbove(doc, nameSpan);
  }
  const modules = doc.project?.modules;
  if (modules === undefined) return undefined;
  // The owning module: the last one whose base is at or before the span
  // (the same rule the compiler's locateDiagnostic applies to diagnostics;
  // inlined here — this file imports the compiler's types only).
  let owner: ProjectModuleInfo | undefined;
  for (const info of modules) {
    if (nameSpan.start >= info.base) owner = info;
    else break;
  }
  if (owner === undefined || owner.base === 0) return undefined;
  return moduleDocCommentAbove(owner, nameSpan);
}

/**
 * The enum's display name in a variant hover or signature. A user enum's
 * resolved name stands (a module-qualified one included); the built-in
 * Option/Result spell nothing — their variants present the bare constructor,
 * the canonical spelling (`Some(i32)`, `None`, `Ok(i32)`, `Err(e)`), so the
 * hover a bare call shows is the form the guide teaches and the qualified
 * fallback's hover agrees with it.
 */
function variantEnumLabel(def: EnumDef): string {
  if (def.name.startsWith("Option[") || def.name.startsWith("Result[")) return "";
  return def.genericBase ?? def.name;
}

/**
 * Whether `node` — the innermost call or path at the hover position — spells
 * an enum constructor's name at `word`: a call whose callee is the plain
 * identifier or a path ending in it (`Option.Some`), or a bare path value
 * (`None`). A method call's callee (a `recv.name` field access) is
 * not a constructor.
 */
function isEnumCtorName(node: Record<string, unknown>, word: string): boolean {
  if (node.kind === "CallExpr") {
    const callee = node.callee as Record<string, unknown> | undefined;
    if (callee === undefined) return false;
    if (callee.kind === "IdentExpr") return callee.name === word;
    if (callee.kind === "PathExpr") return pathEndsWith(callee, word);
    return false;
  }
  if (node.kind === "PathExpr") return pathEndsWith(node, word);
  return false;
}

/** Whether a PathExpr's last segment is `word` (`Option.Some` ends in `Some`). */
function pathEndsWith(node: Record<string, unknown>, word: string): boolean {
  const segments = node.segments as string[] | undefined;
  if (segments === undefined || segments.length === 0) return false;
  return segments[segments.length - 1] === word;
}

/**
 * The signature line of one resolved enum variant, from the checker's
 * layout: payloads printed when the variant carries them (`Some(i32)`,
 * `Color.Rgb(i32, i32, i32)`), the bare variant name otherwise (`None`,
 * `Maybe.None`).
 */
function variantLayoutSignature(enumLabel: string, layout: VariantLayout): string {
  const head = enumLabel === "" ? layout.name : `${enumLabel}.${layout.name}`;
  return layout.payloads.length > 0
    ? `${head}(${layout.payloads.map(formatRhoType).join(", ")})`
    : head;
}

/**
 * The signature line of one checker-resolved enum variant (`enumCtors`'s
 * answer, a pattern resolution's answer).
 */
function resolvedVariantSignature(info: {
  def: EnumDef;
  variantIndex: number;
}): string {
  const layout = info.def.variants[info.variantIndex];
  if (layout === undefined) return variantEnumLabel(info.def);
  return variantLayoutSignature(variantEnumLabel(info.def), layout);
}

/** The fields of one struct, ready for a completion list: the checker's resolved field types when the instance is known, the authored declaration's otherwise, with the field's doc comment when the declaration is this file's. */
function structFieldItems(
  doc: AnalysisDoc,
  name: string,
  skip: ReadonlySet<string>,
): CompletionItem[] {
  const ownDecl = findStructDecl(doc.module, baseTypeName(name));
  let def: StructDef | undefined;
  let decl: StructDecl | undefined;
  if (name.includes(".")) {
    // An imported struct (`fmt.Spec`, aliased as `f.Spec`): the merged
    // tables resolve the qualified name; the declaration lives in the
    // module's own AST. The head may spell either the import's local name
    // (the written text) or the module's internal name (the merged AST's
    // rewritten node) — `importedModule` answers both, and the scan keys on
    // the internal spelling either way.
    const looked = lookupType(doc, name);
    if (looked !== undefined && looked.kind === "struct") def = looked.def;
    const cut = name.indexOf(".");
    const modules = importedModuleFiles(doc, name.slice(0, cut));
    const scanKey =
      modules.length > 0 ? `${modules[0]!.name}${name.slice(cut)}` : name;
    // A directory module compiles to one entry per file — the struct can
    // sit in any of them.
    decl = modules
      .flatMap((m) => m.ast.items)
      .find((item): item is StructDecl => item.kind === "StructDecl" && item.name === scanKey);
  } else {
    const looked = lookupType(doc, name);
    if (looked !== undefined && looked.kind === "struct") def = looked.def;
    decl = ownDecl;
  }
  if (def === undefined && decl === undefined) return [];
  // The declaration drives the order and carries the doc comments; the
  // checker's layout, when it resolved the instance, drives the types.
  const authoredFields = decl?.fields ?? [];
  const defFields = def?.fields ?? [];
  const names = authoredFields.length > 0
    ? authoredFields.map((f) => f.name)
    : defFields.map((f) => f.name);
  const items: CompletionItem[] = [];
  for (const fieldName of names) {
    if (skip.has(fieldName)) continue;
    const defField = defFields.find((f) => f.name === fieldName);
    const authoredField = authoredFields.find((f) => f.name === fieldName);
    const detail =
      defField !== undefined
        ? formatRhoType(defField.type)
        : authoredField !== undefined
          ? formatTypeExpr(authoredField.type)
          : "";
    const docComment =
      decl === ownDecl && authoredField !== undefined
        ? docCommentAbove(doc, authoredField.nameSpan)
        : undefined;
    const fieldDoc = docMarkdown(docComment);
    items.push({
      label: fieldName,
      kind: CompletionItemKind.Field,
      detail,
      ...(fieldDoc !== undefined ? { documentation: { kind: "markdown" as const, value: fieldDoc } } : {}),
    });
  }
  return items;
}

/**
 * The struct-literal field completions at a field-name slot: `P { ` and
 * `P { a: 1, ` offer exactly the struct's not-yet-provided fields, each
 * with its type and doc comment. The slot is read off the tokens, so it
 * answers while the literal is unfinished (`P { w` mid-word included);
 * what the parse already produced, when it did, supplies the qualified
 * name and the explicit type arguments. Every other position answers
 * undefined: the value slot after `field:` takes an expression, the `..`
 * slot takes the base expression, another kind of brace (an array, map or
 * set literal, a block) takes no fields, and a struct PATTERN's braces
 * (`match` arm, destructuring) are not a literal.
 */
export function structLiteralFieldCompletionsAt(
  doc: AnalysisDoc,
  prefixStart: number,
  cursorOffset: number,
): CompletionItem[] | undefined {
  const tokens = doc.tokens;
  const open = openBrackets(tokens, tokenCountBefore(tokens, prefixStart));
  const inner = open[open.length - 1];
  if (inner === undefined || tokens[inner]!.kind !== "LBrace") return undefined;
  if (!isStructLiteralBrace(doc, tokens, inner)) return undefined;

  // The parse's verdict when it produced structure here: a declaration's
  // or a control construct's braces are not a literal even when the tokens
  // look like one (`struct Point {`, `impl Draw for Point {`,
  // `enum Color {`). An impl's claim defers when the position sits inside
  // one of its methods — those are function bodies, where a literal head
  // is the ordinary shape. The claim wins only as the tighter span — a
  // literal nested inside it keeps its surface.
  const claim = innermostAstNode(doc.module, cursorOffset, BRACE_BODY_OWNERS) as
    | { kind: string; span: Span }
    | undefined;
  const insideImplMethod =
    claim !== undefined &&
    claim.kind === "ImplDecl" &&
    findEnclosingFn(doc.module, cursorOffset) !== undefined;
  if (claim !== undefined && !insideImplMethod) {
    const lit = innermostAstNode(doc.module, cursorOffset, new Set(["StructLitExpr"]));
    if (lit === undefined) return undefined;
    const claimSpan = claim.span as Span;
    const litSpan = lit.span as Span;
    if (claimSpan.end - claimSpan.start <= litSpan.end - litSpan.start) return undefined;
  }

  // A struct pattern's braces close before `=>` (match arm) or `=` (let
  // destructuring); a literal never does. Mid-edit, with the close not yet
  // written, the parse's own StructPat decides.
  const close = closeAfter(tokens, inner);
  if (close !== -1) {
    const after = tokens[close + 1];
    if (after !== undefined && (after.kind === "FatArrow" || after.kind === "Eq")) {
      return undefined;
    }
  } else {
    const pat = innermostAstNode(doc.module, cursorOffset, new Set(["StructPat"]));
    if (pat !== undefined) return undefined;
  }

  // The slot walk: top-level tokens only (nested brackets skipped). A `..`
  // anywhere at the literal's own depth means the base expression's slot;
  // otherwise only the opening `{` or a `,` directly before the caret is a
  // field name. Every `name :` pair already written at this depth is a
  // provided field, and so is every punned one: a bare name that OPENS a
  // field slot (after the brace or a comma) and ends it (before a comma or
  // the brace) — `P { x, y }` provides both. A bare name after a `:` is a
  // longhand value (`P { x: y }`) and stays out.
  const count = tokenCountBefore(tokens, prefixStart);
  const provided = new Set<string>();
  let fieldSlot = true;
  // The literal's own brace opens the first field slot; every token since
  // updates the previous kind (a `,` IS a slot opener), so a bare name
  // reads as punned only when a slot opener directly precedes it.
  let prevKind: string = "LBrace";
  for (let i = inner + 1; i < count; i++) {
    const kind = tokens[i]!.kind;
    if (kind === "LBrace" || kind === "LParen" || kind === "LBracket") continue;
    if (kind === "RBrace" || kind === "RParen" || kind === "RBracket") continue;
    if (kind === "DotDot") return undefined;
    const nextKind = tokens[i + 1]?.kind;
    if (kind === "Ident" && nextKind === "Colon") {
      provided.add(tokens[i]!.text);
    } else if (
      kind === "Ident" &&
      (nextKind === "Comma" || nextKind === "RBrace") &&
      (prevKind === "LBrace" || prevKind === "Comma")
    ) {
      provided.add(tokens[i]!.text);
    }
    prevKind = kind;
    fieldSlot = kind === "Comma";
  }
  if (!fieldSlot) return undefined;

  // The parse's literal node, when it exists, is the truth about the head:
  // its name carries the qualifier and its type arguments the explicit list.
  const lit = innermostAstNode(doc.module, cursorOffset, new Set(["StructLitExpr"])) as
    | { name: string; typeArgs?: TypeExpr[] }
    | undefined;
  let name: string;
  if (lit !== undefined) {
    name = lit.typeArgs !== undefined && lit.typeArgs.length > 0
      ? `${lit.name}[${lit.typeArgs.map(formatTypeExpr).join(", ")}]`
      : lit.name;
  } else {
    // Mid-edit: the identifier before the brace (type arguments skipped).
    // A qualified head resolves below through the project tables.
    const nameToken = identBeforeBracketGroup(tokens, inner);
    if (nameToken === undefined) return undefined;
    const qualifier = qualifierBeforeStructBrace(tokens, inner);
    name = qualifier !== undefined ? `${qualifier}.${nameToken.text}` : nameToken.text;
  }
  return structFieldItems(doc, name, provided);
}

/** The `mod.` qualifier before a struct literal's `{` (tokens already checked to be an `Ident .` pair), or undefined for a bare head. */
function qualifierBeforeStructBrace(tokens: Token[], braceIdx: number): string | undefined {
  if (braceIdx >= 3 && tokens[braceIdx - 1]!.kind === "Ident" && tokens[braceIdx - 2]!.kind === "Dot" && tokens[braceIdx - 3]!.kind === "Ident") {
    return tokens[braceIdx - 3]!.text;
  }
  return undefined;
}

/**
 * The parse nodes whose braces a struct-literal head must never claim: the
 * declarations (whose field lists look exactly like literal heads in the
 * tokens) and the control constructs whose block can follow an identifier.
 * A `match` is left out — its arms carry no braces of their own, and a
 * literal scrutinee (`match Point { }`) really is a literal, the way the
 * parser reads it.
 */
const BRACE_BODY_OWNERS = new Set([
  "StructDecl",
  "EnumDecl",
  "TraitDecl",
  "ImplDecl",
  "IfExpr",
  "WhileStmt",
  "ForStmt",
  "StructPat",
]);

// ---------------------------------------------------------------------------
// Hover
// ---------------------------------------------------------------------------

/**
 * The bounded-impl header hover: the header line of an impl block that
 * carries its own parameter list, when `offset` sits inside that header
 * (from the `impl` word through the target type). Null for unbounded
 * headers — their names answer through the ordinary type/trait hovers.
 */
function implHeaderHoverAt(doc: AnalysisDoc, offset: number, range: LspRange): Hover | null {
  for (const item of doc.module.items) {
    if (item.kind !== "ImplDecl") continue;
    if (item.typeParams === undefined || item.typeParams.length === 0) continue;
    const headerEnd = item.targetType.span.end;
    if (offset < item.span.start || offset > headerEnd) continue;
    const params = item.typeParams.map((p) => {
      const c = item.constParams?.find((cc) => cc.name === p);
      if (c !== undefined) return `const ${c.name}: ${formatTypeExpr(c.type)}`;
      const bound = item.typeParamBounds?.find((b) => b.param === p);
      if (bound === undefined) return p;
      return `${p}: ${bound.traits.map((t) => t.name).join(" + ")}`;
    });
    const target = formatTypeExpr(item.targetType);
    // The trait's written type arguments ride the header (`impl[T: Dtype]
    // Mul[f64] for NdArray[T]` — the Rhs binding is part of the identity).
    const traitArgs =
      item.traitTypeArgs !== undefined && item.traitTypeArgs.length > 0
        ? `[${item.traitTypeArgs.map(formatTypeExpr).join(", ")}]`
        : "";
    const traitPart = item.traitName !== undefined ? `${item.traitName}${traitArgs} for ` : "";
    return {
      contents: rhoMarkdown(`impl[${params.join(", ")}] ${traitPart}${target}`),
      range,
    };
  }
  return null;
}

/**
 * The operator tokens whose hover names the resolved operator-trait impl
 * (the operator token of a binary or unary expression, or a compound
 * assignment's `op=`). The content spells the impl the checker resolved —
 * header first (`impl Mul[f64] for NdArray[f64]`, the pair law's answer
 * when a type carries several `Rhs` bindings), then the method line.
 */
const OPERATOR_HOVER_TOKEN_KINDS: ReadonlySet<string> = new Set([
  "Plus", "Minus", "Star", "Slash", "Percent",
  "EqEq", "BangEq", "Lt", "LtEq", "Gt", "GtEq",
  "Amp", "Pipe", "Caret", "Shl", "Shr",
  "PlusEq", "MinusEq", "StarEq", "SlashEq", "PercentEq",
  "AmpEq", "PipeEq", "CaretEq", "ShlEq", "ShrEq",
]);

/**
 * The impl header spelling (`Mul[f64] for NdArray[f64]`) of the impl block
 * that contains `decl`'s span, or undefined when the fn sits outside one.
 */
function implHeaderOfFn(module: Compiler.Module, decl: FnDecl): string | undefined {
  for (const item of module.items) {
    if (item.kind !== "ImplDecl") continue;
    if (item.span.start > decl.span.start || item.span.end < decl.span.end) continue;
    const target = formatTypeExpr(item.targetType);
    const traitArgs =
      item.traitTypeArgs !== undefined && item.traitTypeArgs.length > 0
        ? `[${item.traitTypeArgs.map(formatTypeExpr).join(", ")}]`
        : "";
    const blockParams =
      item.typeParams !== undefined && item.typeParams.length > 0
        ? `[${item.typeParams.join(", ")}]`
        : "";
    return item.traitName !== undefined
      ? `${item.traitName}${traitArgs} for ${target}`
      : `${target}${blockParams}`;
  }
  return undefined;
}

/**
 * The operator hover: the resolved impl method behind a binary operator, a
 * unary minus, or a compound assignment, when the checker recorded one for
 * this site. Null everywhere else (primitives keep their machine ops — no
 * hover pretends an impl answered).
 */
function operatorImplHoverAt(doc: AnalysisDoc, token: Token, range: LspRange): Hover | null {
  if (doc.analysis === undefined) return null;
  if (!OPERATOR_HOVER_TOKEN_KINDS.has(token.kind)) return null;
  const compound = innermostAstNode(doc.module, token.span.start, new Set(["AssignStmt"])) as
    | (Compiler.AssignStmt & { span: Compiler.Span })
    | undefined;
  if (
    compound !== undefined &&
    compound.op !== "=" &&
    compound.value !== undefined &&
    spanContainsInclusive({ start: compound.target.span.end, end: compound.value.span.start }, token.span.start)
  ) {
    const mangled = doc.analysis.compoundAssignCalls.get(compound as unknown as Compiler.AssignStmt);
    if (mangled !== undefined) return implMethodHover(doc, mangled, range);
  }
  const binary = innermostAstNode(doc.module, token.span.start, new Set(["BinaryExpr"])) as
    | (Compiler.BinaryExpr & { left: { span: Compiler.Span }; right: { span: Compiler.Span } })
    | undefined;
  if (
    binary !== undefined &&
    spanContainsInclusive({ start: binary.left.span.end, end: binary.right.span.start }, token.span.start)
  ) {
    const mangled = doc.analysis.operatorCalls.get(binary as unknown as Compiler.Expr);
    if (mangled !== undefined) return implMethodHover(doc, mangled, range);
  }
  const unary = innermostAstNode(doc.module, token.span.start, new Set(["UnaryExpr"])) as
    | (Compiler.UnaryExpr & { operand: { span: Compiler.Span } })
    | undefined;
  if (unary !== undefined && token.span.end <= unary.operand.span.start) {
    const mangled = doc.analysis.operatorCalls.get(unary as unknown as Compiler.Expr);
    if (mangled !== undefined) return implMethodHover(doc, mangled, range);
  }
  return null;
}

/** The impl method's hover lines: the header it belongs to, then the method. */
function implMethodHover(doc: AnalysisDoc, mangled: string, range: LspRange): Hover | null {
  const decl = doc.analysis?.fnDecls.get(mangled);
  if (decl === undefined) return null;
  const header = implHeaderOfFn(doc.module, decl);
  const lines = fnHoverLines(decl.name, decl, doc.analysis);
  return {
    contents: rhoMarkdown(
      header !== undefined ? `(impl ${header})\n${lines}` : lines,
    ),
    range,
  };
}

/**
 * The signature lines a function name's hover shows: one line per overload
 * member when the name is an overload set, else the single signature. A
 * later member's own signature carries the mangled internal name, so every
 * line spells the set's plain name (`decl` is any member's declaration — it
 * supplies the `pub` prefix and the AST fallback spelling).
 */
export function fnHoverLines(
  name: string,
  decl: FnDecl,
  analysis: CheckResult | undefined,
): string {
  const set = analysis?.overloads.get(name);
  if (set !== undefined && set.length > 0) {
    return set.map((sig) => formatFnSignature(decl, { ...sig, name })).join("\n");
  }
  // The span pass finds impl methods, whose table key is the mangled name:
  // the hover always spells the plain name the source wrote.
  const sig = signatureForFnDecl(analysis, decl);
  return formatFnSignature(decl, sig !== undefined ? { ...sig, name } : undefined);
}

/**
 * The hover of the symbol at `position`, or null when the position is not on
 * a symbol (whitespace, a comment, an unknown name). Pure: works on the
 * analysis tables of `doc` only.
 */
export function hoverAt(doc: AnalysisDoc, position: LspPosition): Hover | null {
  const offset = positionToOffset(doc.text, position);
  const token = findTokenAtOffset(doc.tokens, doc.text, offset);
  if (token === undefined || token.kind === "Eof") return null;

  // An identifier use inside an interpolation `${...}` part has no token of
  // its own (the whole literal lexes as one StringLit); the part's AST names
  // it, and hover shows exactly what the same use outside a string shows.
  const interp =
    token.kind === "Ident" ? undefined : interpIdentSpanAt(doc.module, doc.text, offset);
  const word = interp !== undefined ? doc.text.slice(interp.start, interp.end) : token.text;
  const range = spanToRange(doc.text, interp ?? token.span);
  const ctx = findAstContext(doc.module, offset);

  // A bounded impl block's header (`impl[T: Dtype] NdArray[T]`): hovering
  // anywhere in the header — the `impl` word, a parameter, a bound trait or
  // the target — shows the block's header line, bounds spelled, the same
  // truth the checker collects from it. Unbounded headers keep the
  // name-based hovers (the type's or trait's own).
  const implHeader = implHeaderHoverAt(doc, offset, range);
  if (implHeader !== null) return implHeader;

  // The operator's resolved impl (`a * b`, `-x`, `x *= y` on the operator
  // token): the checker's resolution names the impl, header and method.
  const operatorHover = operatorImplHoverAt(doc, token, range);
  if (operatorHover !== null) return operatorHover;

  // A variant-as-fn-value path (`E2.A` where the expected type is the fn
  // type `(P) -> E2`): hover spells the constructor's fn type — the value the
  // site compiles to, not the enum it came from. Checked before the ordinary
  // qualified-item hover, which would answer with the variant's call shape.
  if (doc.analysis !== undefined) {
    const path = innermostAstNode(doc.module, offset, new Set(["PathExpr"]));
    const ctorValue =
      path !== undefined
        ? doc.analysis.variantCtorValues.get(path as unknown as Compiler.PathExpr)
        : undefined;
    if (ctorValue !== undefined) {
      return {
        contents: rhoMarkdown(`(constructor) ${formatRhoType(ctorValue.fnType)}`),
        range,
      };
    }
  }

  // The import line's own names: hovering the module path string or the
  // alias identifier shows the module — the module doc (the entry's leading
  // /// run, the first blank line ending it) above the binding, the surface
  // the document's qualified heads resolve through. A module that did not
  // resolve falls through to the ordinary hovers.
  if (token.kind === "StringLit" || token.kind === "Ident") {
    const at = importDeclsOf(doc).find(
      (decl) =>
        (decl.aliasSpan !== undefined && decl.aliasSpan.start === token.span.start) ||
        (token.kind === "StringLit" &&
          token.span.start >= decl.span.start &&
          token.span.end <= decl.span.end),
    );
    if (at !== undefined) {
      const binding = importBindingName(at);
      const module = importedModule(doc, binding);
      if (module !== undefined) {
        const docText = docMarkdown(importedModuleDoc(module));
        return {
          contents: rhoMarkdown(
            `(module) ${binding}`,
            docText !== undefined
              ? `imported from "${at.path}"\n\n${docText}`
              : `imported from "${at.path}"`,
          ),
          range,
        };
      }
    }
  }

  // The declaration's own generic parameters (the shadowing law): a word
  // naming the enclosing declaration's own type or `const` parameter answers
  // the parameter — before the context and module-level machinery that would
  // read a same-named module item the checker does not read here. A body
  // `let` of the same name stays the ordinary lexical winner (its own block
  // below), so the early locals check only guards this branch.
  const ownParam = ownGenericParamAt(doc.module, offset, word);
  if (ownParam !== undefined) {
    const enclosingFn = findEnclosingFn(doc.module, offset);
    const shadowingLocal =
      enclosingFn !== undefined && spanContainsInclusive(enclosingFn.body.span, offset)
        ? visibleLocalAt(enclosingFn, offset, word, doc.analysis)
        : undefined;
    if (shadowingLocal === undefined) {
      const code =
        ownParam.kind === "const"
          ? `(const parameter) ${ownParam.name}: ${formatTypeExpr(ownParam.type!)}`
          : `(type parameter) ${ownParam.name}`;
      const note =
        ownParam.kind === "const"
          ? `declared by '${ownParam.ownerName}' — every instantiation passes the constant the call site spells`
          : `declared by '${ownParam.ownerName}' — resolved to the type argument each call site spells`;
      return { contents: rhoMarkdown(code, note), range };
    }
  }

  if (ctx !== undefined) {
    const contextHover = hoverFromContext(doc, ctx, word, range);
    if (contextHover !== null) return contextHover;
  }

  // An enum constructor's name (`Some(5)`, `Option.Some`, `None`,
  // a bare user variant): the checker resolved the site, so its tables name
  // the variant, its payload types and the owning enum — hover spells
  // exactly that, for the builtin constructors as for a file's own. The
  // resolution keys the call (`Some(5)`) or the bare path value
  // (`None`); a qualified call's own callee path has no entry of
  // its own, so the call is asked first. A name the checker did not resolve
  // as a constructor (a shadowing fn, a local) never reaches here and
  // hovers as what it is.
  if (doc.analysis !== undefined) {
    const call = innermostAstNode(doc.module, offset, new Set(["CallExpr"]));
    const path = innermostAstNode(doc.module, offset, new Set(["PathExpr"]));
    const site =
      call !== undefined && isEnumCtorName(call, word) && doc.analysis.enumCtors.has(call as unknown as Expr)
        ? call
        : path !== undefined && isEnumCtorName(path, word)
          ? path
          : undefined;
    if (site !== undefined) {
      const info = doc.analysis.enumCtors.get(site as unknown as Expr);
      if (info !== undefined) {
        return { contents: rhoMarkdown(resolvedVariantSignature(info)), range };
      }
    }
  }

  // A closure expression's `fn` keyword: hover spells the closure's function
  // type — the written annotation for the typed form, the inference result
  // for the light `fn(a, b) => expr` form (where the checker's expected-type
  // flow is the only place the parameter types exist at all). A single-
  // payload variant used as a fn value hovers like the fn value it compiles
  // to, through the same typeOf entry.
  if (token.kind === "Fn" && doc.analysis !== undefined) {
    const closure = innermostAstNode(doc.module, offset, new Set(["ClosureExpr"])) as unknown as
      | (Compiler.ClosureExpr & { span: Span })
      | undefined;
    const closureType = doc.analysis.typeOf.get(closure as unknown as Expr);
    if (
      closure !== undefined &&
      closure.span.start === token.span.start &&
      closureType !== undefined &&
      closureType.kind === "fn"
    ) {
      const note =
        closure.light !== undefined
          ? "a '=>' closure takes its parameter types from the expected fn type at this site, or infers them from its body when no fn type is known — hover spells the inference result"
          : undefined;
      return {
        contents: rhoMarkdown(`(closure) ${formatRhoType(closureType)}`, note),
        range,
      };
    }
  }

  // Check lexical scope inside enclosing function for params, locals, and patterns.
  const enclosingFn = findEnclosingFn(doc.module, offset);
  if (enclosingFn !== undefined) {
    const local = visibleLocalAt(enclosingFn, offset, word, doc.analysis);
    if (local !== undefined) {
      const code =
        local.kind === "param"
          ? `(parameter) ${local.name}: ${local.typeText}`
          : local.kind === "for"
            ? `(loop variable) ${local.name}: ${local.typeText}`
            : `let ${local.isMut ? "mut " : ""}${local.name}: ${local.typeText}`;
      // A deferred binding's state: the checker's exported flow query answers
      // exactly at the positions it walked (every read, the declaration, the
      // initializing assignment's target). Where nothing was recorded — the
      // checker failed early, or the position sits in a straddled construct —
      // the syntactic hedge below keeps a sound statement.
      if (local.deferred === true) {
        // The flow records at each occurrence's own start offset; the hovered
        // occurrence's start is the canonical position even when the cursor
        // sits mid-identifier or inside an interpolation.
        const state = doc.analysis?.flow.stateAt((interp ?? token.span).start);
        const note =
          state === true
            ? "deferred initialization — assigned here: the checker's flow proves the initializing assignment ran on every path reaching this position"
            : state === false
              ? spanContainsInclusive(local.nameSpan, offset)
                ? "deferred initialization — starts unassigned: the first `x = …` initializes it, and reads before that are compile errors"
                : "deferred initialization — not assigned here: no path reaching this position carries the initializing assignment, so a read here is the checker's use-before-assignment error"
              : deferredAssignmentSeen(enclosingFn, local.name, offset)
                ? "deferred initialization — an `x = …` assignment stands earlier in the source; whether the binding is assigned here is the checker's flow question (branches, loops), and its diagnostics report every read it rejects"
                : "deferred initialization — not yet assigned: the first `x = …` initializes it, and reads before that are compile errors";
        return { contents: rhoMarkdown(code, note), range };
      }
      return { contents: rhoMarkdown(code), range };
    }
  }

  // Fallback to top-level declarations, enum variants, and primitive/builtin types.
  const fnDecl = findFnDecl(doc.module, word);
  if (fnDecl !== undefined) {
    return {
      contents: rhoMarkdown(fnHoverLines(fnDecl.name, fnDecl, doc.analysis), docMarkdown(docCommentAbove(doc, fnDecl.nameSpan))),
      range,
    };
  }

  // An extern declaration hovers like the function it is: the signature plus
  // the import module it names, and the host-provided marker saying where
  // the function comes from and how a run binds it.
  const externDecl = findExternDecl(doc.module, word);
  if (externDecl !== undefined) {
    const sig = doc.analysis?.functions.get(externDecl.name);
    return {
      contents: rhoMarkdown(
        formatExternSignature(externDecl, sig),
        `extern (host-provided): the compiled module imports \`${externDecl.module}.${externDecl.name}\` and the host supplies the function at instantiation — \`rho run app.rho --extern ${externDecl.module}=shim.mjs\`.`,
      ),
      range,
    };
  }

  // A top-level constant: the signature with the initializer as written,
  // plus the inlining note — a constant is a named literal, not a runtime
  // binding, so nothing about it exists at run time.
  const constDecl = findConstDecl(doc.module, word);
  if (constDecl !== undefined) {
    return {
      contents: rhoMarkdown(
        constDeclSignature(constDecl, doc.text),
        "top-level constant — inlined at every use site, exactly like the literal it names",
      ),
      range,
    };
  }

  // Built-in functions: declared names always win (the checker lets a user
  // function of the same name shadow them).
  const builtinFn = builtinFunctionOf(word);
  if (builtinFn !== undefined) {
    return {
      contents: rhoMarkdown(builtinFn.detail, builtinFn.documentation),
      range,
    };
  }

  const structDecl = findStructDecl(doc.module, word);
  if (structDecl !== undefined) {
    const def = resolveStructDefByName(doc, structDecl.name);
    return { contents: rhoMarkdown(formatStructDecl(structDecl, def)), range };
  }

  const enumDecl = findEnumDecl(doc.module, word);
  if (enumDecl !== undefined) {
    const def = resolveEnumDefByName(doc, enumDecl.name);
    return { contents: rhoMarkdown(formatEnumDecl(enumDecl, def)), range };
  }

  for (const item of doc.module.items) {
    if (item.kind === "EnumDecl") {
      const variant = item.variants.find((v) => v.name === word);
      if (variant !== undefined) {
        // A merged module's imported enums qualify their variants' owners; a
        // bare variant name stays a root-file answer (the qualified spelling
        // resolves through the imported-module path above).
        if (item.span.start >= doc.text.length) continue;
        const def = resolveEnumDefByName(doc, item.name);
        return {
          contents: rhoMarkdown(formatVariantSignature(item.name, variant, def)),
          range,
        };
      }
    }
  }

  // Traits: named in bounds, impl headers and `dyn Trait` type positions.
  const traitDecl = findTraitDecl(doc.module, word);
  if (traitDecl !== undefined) {
    return { contents: rhoMarkdown(formatTraitDecl(traitDecl)), range };
  }

  return hoverForBuiltinType(word, range);
}

function hoverFromContext(
  doc: AnalysisDoc,
  ctx: AstContext,
  word: string,
  range: LspRange,
): Hover | null {
  switch (ctx.kind) {
    case "assocMemberDecl": {
      // The member's own declaration: the member's spelling, the trait that
      // requires it, and the law the projection reads it by.
      const family = ctx.family === "type" ? "associated type" : "associated const";
      const spelling =
        ctx.family === "type" ? `type ${ctx.memberName};` : `const ${ctx.memberName}: <integer type>;`;
      const lines = [
        "```rho",
        spelling,
        "```",
        "",
        `The ${family} of trait \`${ctx.trait.name}\` — every impl of the trait binds it, and the projection reads the binding the impl makes.`,
      ];
      return { contents: rhoMarkdown(lines.join("\n")), range };
    }
    case "assocProjection": {
      // The checker's own answer for this site: the (trait, member) the use
      // resolved to. A member segment that resolved to nothing keeps the
      // qualified-type hover the whole-name context carried.
      const use = doc.analysis?.assocUses.find((u) => u.span.start === ctx.memberSpan.start);
      if (use === undefined) {
        return hoverFromContext(doc, { kind: "type", name: `${ctx.head}.${ctx.member}`, span: ctx.memberSpan }, word, range);
      }
      const trait = findTraitDecl(doc.module, use.traitName);
      if (trait === undefined) return null;
      const isConst = (trait.assocConsts ?? []).some((m) => m.name === use.member);
      const lines = [
        "```rho",
        isConst ? `const ${use.member}: <integer type>;` : `type ${use.member};`,
        "```",
        "",
        `The ${isConst ? "associated const" : "associated type"} \`${use.member}\` of trait \`${use.traitName}\` — this projection reads the binding the impl of \`${use.traitName}\` for the head's concrete type makes.`,
      ];
      return { contents: rhoMarkdown(lines.join("\n")), range };
    }
    case "type": {
      // Qualified type (`vector.Point`, `j.Point`): the module segment and
      // the item resolve through the merged project tables; both spell the
      // head the document writes (an alias included).
      if (ctx.name.includes(".")) {
        const parts = ctx.name.split(".");
        if (parts.length === 2) {
          const displayHead = writtenHeadOfSpan(doc, ctx.span) ?? parts[0]!;
          if (onModuleHead(doc, word, parts[0]!, parts[1])) {
            const moduleHover = hoverForImportedModule(doc, displayHead, range);
            if (moduleHover !== null) return moduleHover;
          }
          const itemHover = hoverForQualifiedItem(
            doc,
            displayHead,
            parts[1]!,
            undefined,
            range,
          );
          if (itemHover !== null) return itemHover;
        }
      }
      const structDecl = findStructDecl(doc.module, word);
      if (structDecl !== undefined) {
        const def = resolveStructDefByName(doc, structDecl.name);
        return { contents: rhoMarkdown(formatStructDecl(structDecl, def)), range };
      }
      const enumDecl = findEnumDecl(doc.module, word);
      if (enumDecl !== undefined) {
        const def = resolveEnumDefByName(doc, enumDecl.name);
        return { contents: rhoMarkdown(formatEnumDecl(enumDecl, def)), range };
      }
      const ctxTraitDecl = findTraitDecl(doc.module, word);
      if (ctxTraitDecl !== undefined) {
        return { contents: rhoMarkdown(formatTraitDecl(ctxTraitDecl)), range };
      }
      return hoverForBuiltinType(word, range);
    }
    case "fnDecl": {
      // The declaration's own doc comment joins the signature, the same
      // hover a use site's fallback answers with — a declaration is where
      // the contract is written and where the panel should show it.
      return {
        contents: rhoMarkdown(
          fnHoverLines(ctx.decl.name, ctx.decl, doc.analysis),
          docMarkdown(docCommentAbove(doc, ctx.decl.nameSpan)),
        ),
        range,
      };
    }
    case "structDecl": {
      const def = resolveStructDefByName(doc, ctx.decl.name);
      return { contents: rhoMarkdown(formatStructDecl(ctx.decl, def)), range };
    }
    case "structFieldDecl": {
      const def = resolveStructDefByName(doc, ctx.structDecl.name);
      const layout = def?.fields.find((f) => f.name === ctx.field.name);
      const fieldType =
        layout !== undefined
          ? formatRhoType(layout.type)
          : formatTypeExpr(ctx.field.type);
      return {
        contents: rhoMarkdown(
          `(field) ${ctx.structDecl.name}.${ctx.field.name}: ${fieldType}`,
        ),
        range,
      };
    }
    case "enumDecl": {
      const def = resolveEnumDefByName(doc, ctx.decl.name);
      return { contents: rhoMarkdown(formatEnumDecl(ctx.decl, def)), range };
    }
    case "enumVariantDecl": {
      const def = resolveEnumDefByName(doc, ctx.enumDecl.name);
      return {
        contents: rhoMarkdown(
          formatVariantSignature(ctx.enumDecl.name, ctx.variant, def),
        ),
        range,
      };
    }
    case "fieldAccess": {
      const objType = doc.analysis?.typeOf.get(ctx.object);
      // The compiler-provided Range's walk methods dominate its same-named
      // fields: `r.step(2)` is the walk method's site (the record's method
      // surface), while `r.step` without a call still reads the field. Every
      // other receiver keeps the field-first law (the slice view's `len`
      // reads as a plain group member — no runtime call — and hovers as the
      // field even at a call site).
      if (
        objType !== undefined &&
        objType.kind === "struct" &&
        objType.def.name === "Range" &&
        objType.def.value === true
      ) {
        const methodHover = methodHoverOf(doc, objType, ctx.field, range);
        if (methodHover !== null) return methodHover;
      }
      if (objType !== undefined && objType.kind === "struct") {
        const field = objType.def.fields.find((f) => f.name === ctx.field);
        if (field !== undefined) {
          return {
            contents: rhoMarkdown(
              `(field) ${objType.def.name}.${field.name}: ${formatRhoType(field.type)}`,
            ),
            range,
          };
        }
      }
      // The constructor sugar's `new` (`Map.new`): the checker short-circuits
      // the call and never types the object expression, so the object's name
      // is what decides — with the same local-shadow guard the completions use.
      if (objType === undefined && ctx.object.kind === "IdentExpr") {
        const sugarHover = hoverForConstructorSugar(
          doc,
          ctx.object.name,
          ctx.field,
          ctx.object.span.start,
          range,
        );
        if (sugarHover !== null) return sugarHover;
      }
      const floatHover = hoverForFloatMethod(objType, ctx.field, range);
      if (floatHover !== null) return floatHover;
      const methodHover = methodHoverOf(doc, objType, ctx.field, range);
      if (methodHover !== null) return methodHover;
      return null;
    }
    case "structLitName": {
      // Qualified struct literal (`vec.Vec3 { ... }`, `j.Vec3 { ... }`):
      // the module segment and the type resolve through the merged project
      // tables; both spell the head the document writes.
      if (ctx.structName.includes(".")) {
        const parts = ctx.structName.split(".");
        if (parts.length === 2) {
          const displayHead = writtenHeadOfSpan(doc, ctx.span) ?? parts[0]!;
          if (onModuleHead(doc, word, parts[0]!, parts[1])) {
            const moduleHover = hoverForImportedModule(doc, displayHead, range);
            if (moduleHover !== null) return moduleHover;
          }
          const itemHover = hoverForQualifiedItem(
            doc,
            displayHead,
            parts[1]!,
            undefined,
            range,
          );
          if (itemHover !== null) return itemHover;
        }
        return null;
      }
      const structDecl = findStructDecl(doc.module, ctx.structName);
      if (structDecl !== undefined) {
        const def = resolveStructDefByName(doc, structDecl.name);
        return { contents: rhoMarkdown(formatStructDecl(structDecl, def)), range };
      }
      return null;
    }
    case "structLitField": {
      const structDecl = findStructDecl(doc.module, ctx.structName);
      const def = resolveStructDefByName(doc, ctx.structName);
      const layout = def?.fields.find((f) => f.name === ctx.field);
      if (layout !== undefined) {
        return {
          contents: rhoMarkdown(
            `(field) ${ctx.structName}.${layout.name}: ${formatRhoType(layout.type)}`,
          ),
          range,
        };
      }
      const astField = structDecl?.fields.find((f) => f.name === ctx.field);
      if (astField !== undefined) {
        return {
          contents: rhoMarkdown(
            `(field) ${ctx.structName}.${astField.name}: ${formatTypeExpr(astField.type)}`,
          ),
          range,
        };
      }
      return null;
    }
    case "path": {
      // Module-qualified references: `vector.helper`, `vector.Point`,
      // `vector.Color.Red`, `j.parse` — the module segment, the item, or
      // the variant. The head hovers as the name the document writes (an
      // alias included), the item through the merged tables.
      const qualifiedSegs = plainPathSegments(ctx.expr);
      const qualifiedHead = qualifiedSegs[0];
      if (
        qualifiedHead !== undefined &&
        qualifiedSegs.length >= 2 &&
        qualifiedSegs.length <= 3 &&
        importedModule(doc, qualifiedHead) !== undefined
      ) {
        if (onModuleHead(doc, word, qualifiedHead, qualifiedSegs.length === 3 ? qualifiedSegs[1] : undefined)) {
          return hoverForImportedModule(doc, writtenHeadOfSpan(doc, ctx.expr.span) ?? word, range);
        }
        // The route the written source took: the checker's rewrite keeps the
        // written callee's last segment's span (`lens.sum` resolves to the
        // ident `iter.sum` spanning `sum` alone), so the written head reads
        // backward over the dot from the segment's start. A head the
        // document spells as the module (stem or alias) is a
        // module-qualified reference; any other head is a receiver the
        // checker resolved through its ext block — the sugar callee's
        // instantiated route below.
        const dottedHead = ((): string | undefined => {
          if (!(ctx.expr.span.start > 0 && doc.text[ctx.expr.span.start - 1] === ".")) return undefined;
          let end = ctx.expr.span.start - 1;
          while (end > 0 && /[A-Za-z0-9_]/.test(doc.text[end - 1]!)) end -= 1;
          const head = doc.text.slice(end, ctx.expr.span.start - 1);
          return head.length > 0 ? head : undefined;
        })();
        const sugarResolved = dottedHead !== undefined && importedModule(doc, dottedHead) === undefined;
        const itemHover = hoverForQualifiedItem(
          doc,
          qualifiedHead,
          qualifiedSegs[1]!,
          qualifiedSegs.length === 3 ? qualifiedSegs[2] : undefined,
          range,
          sugarResolved,
        );
        if (itemHover !== null) return itemHover;
        return null;
      }
      const plainSegs = plainPathSegments(ctx.expr);
      const seg0 = plainSegs[0];
      const seg1 = plainSegs[1];
      if (seg0 !== undefined && word === seg0) {
        const enumDecl = findEnumDecl(doc.module, seg0);
        if (enumDecl !== undefined) {
          const def = resolveEnumDefByName(doc, enumDecl.name);
          return { contents: rhoMarkdown(formatEnumDecl(enumDecl, def)), range };
        }
      }
      if (seg0 !== undefined && seg1 !== undefined && word === seg1) {
        const enumDecl = findEnumDecl(doc.module, seg0);
        const variant = enumDecl?.variants.find((v) => v.name === seg1);
        if (enumDecl !== undefined && variant !== undefined) {
          const def = resolveEnumDefByName(doc, enumDecl.name);
          return {
            contents: rhoMarkdown(
              formatVariantSignature(enumDecl.name, variant, def),
            ),
            range,
          };
        }
      }
      return null;
    }
    case "variantPat": {
      // Qualified pattern (`vector.Color.Red`, `j.Color.Red`): the
      // enumName arrives pre-joined; hover names the module, the enum, or
      // the variant, spelling the head the document writes.
      if (ctx.pat.enumName !== undefined && ctx.pat.enumName.includes(".")) {
        const parts = ctx.pat.enumName.split(".");
        if (parts.length === 2) {
          const displayHead = writtenHeadOfSpan(doc, ctx.pat.span) ?? parts[0]!;
          if (onModuleHead(doc, word, parts[0]!, parts[1])) {
            return hoverForImportedModule(doc, displayHead, range);
          }
          const itemHover = hoverForQualifiedItem(
            doc,
            displayHead,
            parts[1]!,
            ctx.pat.variantName,
            range,
          );
          if (itemHover !== null) return itemHover;
        }
        return null;
      }
      if (ctx.pat.enumName !== undefined && word === ctx.pat.enumName) {
        const enumDecl = findEnumDecl(doc.module, ctx.pat.enumName);
        if (enumDecl !== undefined) {
          const def = resolveEnumDefByName(doc, enumDecl.name);
          return { contents: rhoMarkdown(formatEnumDecl(enumDecl, def)), range };
        }
      }
      if (word === ctx.pat.variantName) {
        if (ctx.pat.enumName !== undefined) {
          const enumDecl = findEnumDecl(doc.module, ctx.pat.enumName);
          const variant = enumDecl?.variants.find(
            (v) => v.name === ctx.pat.variantName,
          );
          if (enumDecl !== undefined && variant !== undefined) {
            const def = resolveEnumDefByName(doc, enumDecl.name);
            return {
              contents: rhoMarkdown(
                formatVariantSignature(enumDecl.name, variant, def),
              ),
              range,
            };
          }
        }
      }
      // No file table named it — the builtin Option/Result variants the
      // checker resolved (`Some(x) => ...`): its pattern resolution is the
      // same truth the ctor-call hover reads.
      const patInfo = doc.analysis?.patternInfo.get(ctx.pat);
      if (patInfo !== undefined && patInfo.kind === "variant") {
        return {
          contents: rhoMarkdown(resolvedVariantSignature(patInfo)),
          range,
        };
      }
      return null;
    }
  }
}

/**
 * The hover of a method name at a member access (`r.area`, `hit.unwrapOr`):
 * an impl block's method shows the checker's signature — the same lines the
 * method's own declaration hovers with — plus its doc comment; a builtin
 * method shows the table's signature and documentation; a `show` call on a
 * type whose Show impl is the compiler-provided default printer shows the
 * trait's law signature off the checker's materialized set. Null when the
 * receiver type names no such method.
 */
function methodHoverOf(
  doc: AnalysisDoc,
  objType: RhoType | undefined,
  methodName: string,
  range: LspRange,
): Hover | null {
  if (objType === undefined) return null;
  const receiver = receiverOfRhoType(objType);
  if (receiver === undefined) return null;
  if (receiver.kind === "struct" || receiver.kind === "enum") {
    // An impl block's method: the checker's signature — the same lines the
    // method's own declaration hovers with — plus its doc comment.
    const targetName = baseTypeName(receiver.name);
    for (const item of doc.module.items) {
      if (item.kind !== "ImplDecl") continue;
      if (item.targetType.kind !== "NamedType" || baseTypeName(item.targetType.name) !== targetName) {
        continue;
      }
      const method = item.methods.find((candidate) => candidate.name === methodName);
      if (method === undefined) continue;
      return {
        contents: rhoMarkdown(fnHoverLines(method.name, method, doc.analysis), docMarkdown(declDocComment(doc, method.nameSpan))),
        range,
      };
    }
    // The structural walk the checker materialized for this type (a compare
    // site, a `T: Eq`/`T: Cmp` bound) is the impl the editor shows for
    // `eq`/`cmp` — the same truth the completions read.
    const eqCmp = eqCmpDefaultHover(doc, receiver, methodName, range);
    if (eqCmp !== null) return eqCmp;
    // The deep copy the checker materialized for this type (a `.clone()`
    // site, a `T: Clone` bound) is the impl the editor shows for `clone` —
    // the same truth the completions read.
    const clone = cloneDefaultHover(doc, receiver, methodName, range);
    if (clone !== null) return clone;
    // No source impl answered: the printer the checker materialized for
    // this type (a print site, a `T: Show` bound, a dyn cast) is the impl
    // the editor shows — the same truth the `show` completion reads.
    return showDefaultHover(doc, receiver, range);
  }
  if (receiver.kind === "tupleShape") return null;
  // A builtin receiver: the method tables are the surface (`unwrapOr` on an
  // Option, `push` on an Array, `abs` on an f64). The receiver kind itself
  // names the table — `builtinMethodsOfTypeName` accepts the kind spellings
  // (`slice`, `fixarray` included), so the view's three methods and the
  // fixed array's `toArray` hover like every other builtin method. The doc
  // text resolves through the compiler's one law: a linked entry (`charAt`,
  // `getOr`) shows the linked builtin's contract.
  const spec = builtinMethodsOfTypeName(receiver.kind)?.find((candidate) => candidate.name === methodName);
  if (spec === undefined) {
    // The deep copy the checker materialized for a builtin collection (a
    // `.clone()` site on the Array/Map/Set spelling) is the impl the editor
    // shows — the same truth the completions read.
    const clone = cloneDefaultHover(doc, receiver, methodName, range);
    if (clone !== null) return clone;
    return showDefaultHover(doc, receiver, range);
  }
  return { contents: rhoMarkdown(spec.signature, resolveMethodDocumentation(spec)), range };
}

function hoverForBuiltinType(name: string, range: LspRange): Hover | null {
  const info = builtinTypeOf(name);
  if (info === undefined) return null;
  const prefix = info.category === "primitive" ? "(primitive type)" : "(builtin type)";
  return {
    contents: rhoMarkdown(`${prefix} ${info.name}`, info.documentation),
    range,
  };
}

/**
 * The import of module `name` in the open document, when resolved. `name` is
 * matched in BOTH spellings a caller can hold: the name the document WRITES
 * (the import's alias or stem — the head of a qualified reference), and the
 * loaded module's internal name (the merged AST's rewritten nodes carry it).
 * Only an import of this document makes a module nameable either way.
 */
export function importedModule(doc: AnalysisDoc, name: string): ProjectModuleInfo | undefined {
  return importedModuleFiles(doc, name)[0];
}

/**
 * Every ProjectModuleInfo entry the document's import of `name` loads, the
 * entry file first. A directory module compiles to one entry per file — all
 * sharing the module's internal name, each carrying its own file's items
 * and composite base — so an item scan must run over them all. Matched in
 * BOTH spellings a caller can hold: the name the document writes (the
 * import's alias or stem), and the loaded module's internal name (the
 * merged AST's rewritten nodes carry it). Only an import of this document
 * makes a module nameable either way.
 */
export function importedModuleFiles(doc: AnalysisDoc, name: string): ProjectModuleInfo[] {
  const project = doc.project;
  if (project === undefined) return [];
  const root = project.modules[0];
  if (root === undefined) return [];
  const bound = root.imports.find((imp) => imp.name === name);
  const internal =
    bound !== undefined
      ? bound.module
      : root.imports.some((imp) => imp.module === name)
        ? name
        : undefined;
  if (internal === undefined) return [];
  return project.modules.filter((m) => m.name === internal);
}

/**
 * The imported module's module doc: the entry file's leading `///` run, the
 * first blank line ending it — a run that touches the first item is that
 * item's doc, not the module's (the same law `rho doc`'s header walk and the
 * item hovers' comment scans apply; the entry's source is what
 * `ProjectModuleInfo` carries for the module's first file).
 */
function importedModuleDoc(module: Compiler.ProjectModuleInfo): string | undefined {
  const lines = module.source.split("\n");
  const parts: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "") {
      // The first blank line ends the run — a run followed by a blank line
      // IS the module doc. A run that runs straight into an item documents
      // that item.
      return parts.length > 0 ? parts.join("\n") : undefined;
    }
    if (!trimmed.startsWith("///")) {
      // Code, a plain `//` comment or an attribute ended the leading run
      // with no blank line: no module doc.
      return undefined;
    }
    parts.push(trimmed.replace(/^\/\/+/, "").trimStart());
  }
  return undefined;
}

/** Hover for the module segment of a qualified reference (`vector.helper`). */
function hoverForImportedModule(
  doc: AnalysisDoc,
  name: string,
  range: LspRange,
): Hover | null {
  const module = importedModule(doc, name);
  if (module === undefined) return null;
  const docText = docMarkdown(importedModuleDoc(module));
  return {
    contents: rhoMarkdown(
      `(module) ${name}`,
      docText !== undefined
        ? `imported from "${module.path}"\n\n${docText}`
        : `imported from "${module.path}"`,
    ),
    range,
  };
}

/**
 * Hover for a module-qualified item through the merged project tables:
 * `vector.helper` (a function), `vector.Point` (a type),
 * `vector.Color.Red` (a variant). Returns null outside project mode.
 *
 * `sugarResolved` names the route the written source took: the checker
 * rewrites BOTH a module-qualified use (`sort.byCmp`) and a method-sugar
 * use resolved through the receiver's ext block (`lens.sum`) into the same
 * qualified identifier, but the written head tells them apart — a module
 * stem (or its alias) hovers the generic as WRITTEN (the fn's own
 * contract), while a receiver-headed sugar callee hovers the INSTANTIATED
 * instances the call materialized.
 */
function hoverForQualifiedItem(
  doc: AnalysisDoc,
  moduleName: string,
  itemName: string,
  variantName: string | undefined,
  range: LspRange,
  sugarResolved = false,
): Hover | null {
  const project = doc.project;
  if (project === undefined) return null;
  const entries = importedModuleFiles(doc, moduleName);
  if (entries.length === 0) return null;
  // The merged tables key the item under the module's INTERNAL name; the
  // hover TEXT spells the name as the document writes it (alias included).
  // A directory module compiles to one entry per file — the item can sit in
  // any of them, so the declaration scans run over every entry, each with
  // its own file's source and composite base.
  const owner = entries[0]!;
  const qualified = `${owner.name}.${itemName}`;
  const display = `${moduleName}.${itemName}`;
  const findAcrossEntries = (
    scan: (ast: Compiler.Module) => unknown,
  ): { found: unknown; owner: Compiler.ProjectModuleInfo } | undefined => {
    for (const entry of entries) {
      const hit = scan(entry.ast);
      if (hit !== undefined && hit !== null) return { found: hit, owner: entry };
    }
    return undefined;
  };

  if (variantName === undefined) {
    // A module constant: the checker's table answers by the merged name.
    const cnst = project.consts?.get(qualified);
    if (cnst !== undefined) {
      // The declaration lives in the MODULE's source, not the importing
      // file's: the module AST's spans are composite offsets, so the
      // initializer slices from the module's own text minus its base.
      const hit = findAcrossEntries((ast) => findConstDecl(ast, qualified));
      const decl = hit?.found as ConstDecl | undefined;
      const ownerEntry = hit?.owner ?? owner;
      const head =
        decl !== undefined
          ? constDeclSignature(decl, ownerEntry.source, ownerEntry.base)
          : `(constant) ${display}: ${formatRhoType(cnst.type)}`;
      return {
        contents: rhoMarkdown(
          head,
          "top-level constant — inlined at every use site, exactly like the literal it names",
        ),
        range,
      };
    }
    const paramSpell = (p: { name: string; type: RhoType }, i: number, v?: { paramIndex: number; elem: RhoType }): string =>
      v !== undefined && i === v.paramIndex
        ? `${p.name}: ${formatRhoType(v.elem)}...`
        : `${p.name}: ${formatRhoType(p.type)}`;
    const sig = project.functions.get(qualified);
    if (sig !== undefined) {
      // An overload set lists every member, one line each, the qualified
      // plain name spelled on every line (a later member's own signature
      // carries the mangled internal name). A variadic rest spells the
      // element it gathers (`rest: i32...`), the shape the source wrote.
      const set = project.overloads.get(qualified);
      const lines =
        set !== undefined && set.length > 0
          ? set.map((member) => `(function) fn ${display}(${member.params.map((p, i) => paramSpell(p as { name: string; type: RhoType }, i, member.variadic)).join(", ")}) -> ${formatRhoType(member.returnType)}`)
          : [`(function) fn ${display}(${sig.params.map((p, i) => paramSpell(p, i, sig.variadic)).join(", ")}) -> ${formatRhoType(sig.returnType)}`];
      // The declaration's doc comment (a std unit's `///` block, a project
      // module's `//` run): the same module-source scan the generic path
      // answers with, read off the imported module's own AST.
      const hit = findAcrossEntries((ast) => findFnDecl(ast, qualified));
      const decl = hit?.found as FnDecl | undefined;
      const ownerEntry = hit?.owner ?? owner;
      const docText = decl !== undefined ? moduleDocCommentAbove(ownerEntry, decl.nameSpan) : undefined;
      return { contents: rhoMarkdown(lines.join("\n"), docMarkdown(docText)), range };
    }
    // A generic fn's monomorphized instances: the checker's tables key each
    // instance the project's calls materialized under the mangled name
    // (`iter.sum__i32`), so the plain name answers nothing and the raw
    // declaration below would spell the type parameters as written. The
    // sugar route spells the instances — the same substituted shapes the
    // dot completions' details read — one line each (the overload set's
    // shape); the module-qualified route keeps the written signature.
    const instanceSigs: { params: { name: string; type: RhoType }[]; returnType: RhoType; variadic?: { paramIndex: number; elem: RhoType } }[] = [];
    if (sugarResolved) {
      for (const [key, instance] of project.functions) {
        if (key.startsWith(`${qualified}__`)) instanceSigs.push(instance as { params: { name: string; type: RhoType }[]; returnType: RhoType; variadic?: { paramIndex: number; elem: RhoType } });
      }
    }
    if (instanceSigs.length > 0) {
      const lines = instanceSigs.map(
        (instance) => `(function) fn ${display}(${instance.params.map((p, i) => paramSpell(p, i, instance.variadic)).join(", ")}) -> ${formatRhoType(instance.returnType)}`,
      );
      const hit = findAcrossEntries((ast) => findFnDecl(ast, qualified));
      const decl = hit?.found as FnDecl | undefined;
      const ownerEntry = hit?.owner ?? owner;
      const docText = decl !== undefined ? moduleDocCommentAbove(ownerEntry, decl.nameSpan) : undefined;
      return { contents: rhoMarkdown(lines.join("\n"), docMarkdown(docText)), range };
    }
    // A generic's own signature: the checker's tables key monomorphized
    // instances (`sort.byCmp__i32`), so the declaration answers from the
    // merged module's AST — the type parameters spelled as written, the
    // merged (qualified) name on the line.
    const decl = findFnDecl(doc.module, qualified);
    if (decl !== undefined) {
      return {
        contents: rhoMarkdown(
          `(function) ${formatFnSignature(decl, undefined)}`,
          declDocComment(doc, decl.nameSpan),
        ),
        range,
      };
    }
  }

  const type = project.ctx.lookup(qualified);
  if (type?.kind === "struct") {
    const fields = type.def.fields
      .map((f) => `${f.name}: ${formatRhoType(f.type)}`)
      .join(", ");
    return { contents: rhoMarkdown(`(struct) ${display} { ${fields} }`), range };
  }
  if (type?.kind === "enum") {
    const def = type.def;
    if (variantName !== undefined) {
      const variant = def.variants.find((v) => v.name === variantName);
      if (variant !== undefined) {
        const text =
          variant.payloads.length > 0
            ? `${display}.${variant.name}(${variant.payloads.map(formatRhoType).join(", ")})`
            : `${display}.${variant.name}`;
        return { contents: rhoMarkdown(`(variant) ${text}`), range };
      }
      return null;
    }
    const variants = def.variants.map((v) => v.name).join(", ");
    return { contents: rhoMarkdown(`(enum) ${display} { ${variants} }`), range };
  }

  // A trait has no entry in the constructor tables: `dyn vec.Shape` answers
  // from the imported module's own (shifted) AST, mangled name included.
  if (variantName === undefined) {
    const hit = findAcrossEntries((ast) => findTraitDecl(ast, qualified));
    const trait = hit?.found as TraitDecl | undefined;
    if (trait !== undefined) {
      return { contents: rhoMarkdown(`(trait) ${formatTraitDecl(trait)}`), range };
    }
  }
  return null;
}
