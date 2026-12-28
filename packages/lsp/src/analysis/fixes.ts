/**
 * Quick fixes: `quickFixesFor` dispatching each diagnostic to its fix
 * (redundant cast, bare constructor, missing doc, turbofish, qualified call,
 * rename and naming-lint suggestions). Every fix MATCHES ON THE DIAGNOSTIC'S
 * STRUCTURED `data` — the compiler (and the server's own lint voice) attach
 * `data.fix` naming the mechanical family and the family's values beside the
 * message, so a code action never parses message text. A diagnostic without
 * the family's data gets no fix.
 */

import { RHO_BUILTIN_FUNCTIONS, RHO_BUILTIN_TYPES } from "@play-rho/compiler/builtins-doc";
import { rangeLoopConversionEdits } from "@play-rho/compiler";
import { lintCarriedFix, lintCode, lintFixFamily, lintRuleFor, missingDocSkeleton } from "@play-rho/compiler/lint-rules";
import type { BlockExpr, Expr, LetStmt, Module, Span, Stmt } from "./compiler-types.js";
import {
  positionToOffset,
  spanToRange,
  type AnalysisDoc,
  type LspDiagnostic,
  type LspTextEdit,
} from "./doc.js";
import { findTokenAtOffset } from "./locals.js";
import { collectVisibleLocals, findEnclosingFn } from "./visibility-index.js";
import { closeAfter } from "./completion.js";
import { renameEditsAt, validateRenameName } from "./rename.js";
import { importDeclsOf } from "./imports.js";

// ---------------------------------------------------------------------------
// Quick Fixes (code actions)
// ---------------------------------------------------------------------------

/** One mechanical fix: an edit over an exact span plus its diagnostic. */
export interface QuickFix {
  title: string;
  kind: "quickfix";
  diagnostic: LspDiagnostic;
  /** The main edit: the removal, the rename, or the import line's insertion. */
  edit: LspTextEdit;
  /**
   * Additional edits of the same fix, over spans of the same document: the
   * missing-import fix qualifies the unknown name's use site
   * (`triple(n)` -> `helper.triple(n)`) beside inserting the import, since
   * an import only makes a name reachable through its module.
   */
  extraEdits?: LspTextEdit[];
}



/**
 * The mechanical fixes for a batch of diagnostics: an explicit-type-arguments
 * list the callee cannot take (`f[T](x)` on a non-generic or overloaded
 * callee — rho takes the list on a generic call, so removing the group makes
 * the call the callee can answer), the no-method refusal whose hint names a
 * qualified free function (the dot call rewrites into that qualified call
 * with the receiver first), unknown names with exactly one close
 * candidate (a rename to it), naming
 * warnings (a rename to the suggested spelling), and the handler adds
 * missing-import suggestions on top (they need the file system).
 * Every fix carries a real edit over an exact span; diagnostics that match no
 * known shape get no fix.
 */
export function quickFixesFor(doc: AnalysisDoc, diagnostics: LspDiagnostic[]): QuickFix[] {
  const fixes: QuickFix[] = [];
  for (const diagnostic of diagnostics) {
    const turbofish = turbofishFix(doc, diagnostic);
    if (turbofish !== null) {
      fixes.push(turbofish);
      continue;
    }
    const qualifiedCall = qualifiedCallFix(doc, diagnostic);
    if (qualifiedCall !== null) {
      fixes.push(qualifiedCall);
      continue;
    }
    const rename = renameSuggestionFix(doc, diagnostic);
    if (rename !== null) fixes.push(rename);
    const naming = namingLintFix(doc, diagnostic);
    if (naming !== null) fixes.push(naming);
    const missingDoc = missingDocFix(doc, diagnostic);
    if (missingDoc !== null) fixes.push(missingDoc);
    const redundantCast = redundantCastFix(doc, diagnostic);
    if (redundantCast !== null) fixes.push(redundantCast);
    const bareCtor = bareCtorFix(doc, diagnostic);
    if (bareCtor !== null) fixes.push(bareCtor);
    const collectionInfo = collectionTypeInfoFix(doc, diagnostic);
    if (collectionInfo !== null) fixes.push(collectionInfo);
    // W0210's opt-in range-loop conversion: the rule table's editor-only
    // fix under the range-loop proof, re-derived against the current
    // buffer. The lint command never applies it; a failing proof (a grown
    // sequence, an aliased mutation, a comment in a rewritten region)
    // offers no action.
    const rangeLoop = rangeLoopFix(doc, diagnostic);
    if (rangeLoop !== null) fixes.push(rangeLoop);
    // The rule table's compiler-voice carried fixes whose edits the
    // compiler built (the unwrap-or rewrite) — the code action offers the
    // SAME edits `rho lint --fix` applies, under the table's title. A
    // dedicated builder above (the cast deletion, the doc skeleton)
    // already handled its rule.
    const carried = carriedEditsFix(doc, diagnostic);
    if (carried !== null) fixes.push(carried);
    fixes.push(...exportClosureFixes(doc, diagnostic));
    const exportPub = exportAttrPubFix(doc, diagnostic);
    if (exportPub !== null) fixes.push(exportPub);
    const removePub = removePubModifierFix(doc, diagnostic);
    if (removePub !== null) fixes.push(removePub);
  }
  return fixes;
}

/**
 * The trait-visibility refusals' quick fix — the parser's two pointed
 * E0100s (`pub` inside a trait body, `pub` on a trait impl's method):
 * delete the `pub` modifier the diagnostic spans, one trailing space with
 * it so the member's keyword lands where the modifier sat. The edit always
 * yields the accepted spelling — the member without the modifier compiles —
 * and it never crosses a token boundary, so a comment between the modifier
 * and the member survives (the formatter's never-lose-a-comment law). A
 * diagnostic whose span no `pub` token anchors (a stale one) gets no fix.
 */
function removePubModifierFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  if (diagnostic.data?.fix !== "remove-pub-modifier") return null;
  const start = positionToOffset(doc.text, diagnostic.range.start);
  const token = findTokenAtOffset(doc.tokens, doc.text, start);
  if (token === undefined || token.kind !== "Pub") return null;
  let end = token.span.end;
  if (doc.text[end] === " " || doc.text[end] === "\t") end += 1;
  return {
    title:
      diagnostic.data.scope === "trait-impl"
        ? "Remove 'pub' — a trait impl's methods take no modifier"
        : "Remove 'pub' — trait methods inherit the trait's visibility",
    kind: "quickfix",
    diagnostic,
    edit: { range: spanToRange(doc.text, { start: token.span.start, end }), newText: "" },
  };
}

/**
 * The export-closure fixes' shared insertion: the offset just before the
 * declaration's keyword run (`fn` / `struct` / `value struct` / `enum`) —
 * after any attribute lines, where `pub` and `#[export]` grammatically sit.
 * The diagnostic's type or function name locates the declaration in the open
 * document; a declaration elsewhere (the message's dotted, module-qualified
 * names) or a stale one (already pub, or the tokens that do not spell the
 * name) refuses — a fix that cannot apply cleanly is no fix.
 */
function declarationInsertOffset(doc: AnalysisDoc, name: string): number | undefined {
  if (name.includes(".")) return undefined;
  const decl = doc.module.items.find(
    (item): item is Extract<typeof item, { name: string; isPub: boolean; nameSpan: Span }> =>
      (item.kind === "FnDecl" || item.kind === "StructDecl" || item.kind === "EnumDecl") &&
      item.name === name,
  );
  if (decl === undefined || decl.isPub) return undefined;
  const idx = doc.tokens.findIndex((t) => t.span.start === decl.nameSpan.start && t.kind === "Ident");
  if (idx <= 0) return undefined;
  const keyword = doc.tokens[idx - 1]!;
  if (keyword.kind !== "Fn" && keyword.kind !== "Struct" && keyword.kind !== "Enum") return undefined;
  if (keyword.kind === "Struct") {
    // `value struct`: the contextual `value` rides before the keyword, and
    // `pub` belongs before both.
    const before = doc.tokens[idx - 2];
    if (before !== undefined && before.kind === "Ident" && before.text === "value") {
      return before.span.start;
    }
  }
  return keyword.span.start;
}

/**
 * The export-closure diagnostics' two quick fixes (E0240 — a type an export
 * reaches that is not pub): "make 'T' pub" (the type joins the export
 * surface through the closure) and "add #[export] to 'T'" (the type joins
 * the annotated surface explicitly — the edit spells the `pub` the attribute
 * requires too, so the result always compiles). Both land before the type's
 * keyword run in the open document; a type declared in another file gets no
 * fix here (the message still names it and its path).
 */
function exportClosureFixes(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix[] {
  if (diagnostic.data?.fix !== "make-pub" || diagnostic.code !== "E0240") return [];
  const name = diagnostic.data.name;
  if (name === undefined) return [];
  const at = declarationInsertOffset(doc, name);
  if (at === undefined) return [];
  const range = spanToRange(doc.text, { start: at, end: at });
  return [
    {
      title: `Make '${name}' pub`,
      kind: "quickfix",
      diagnostic,
      edit: { range, newText: "pub " },
    },
    {
      title: `Add #[export] to '${name}'`,
      kind: "quickfix",
      diagnostic,
      edit: { range, newText: "#[export] pub " },
    },
  ];
}

/**
 * The #[export]-on-a-non-pub-item fix (E0238): "make 'T' pub" — the
 * attribute then marks a pub item and compiles. The diagnostic's other
 * repair (drop the attribute) is a deletion the author spells; the pub
 * insertion is the one that keeps the export the author asked for.
 */
function exportAttrPubFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  if (diagnostic.data?.fix !== "make-pub" || diagnostic.code !== "E0238") return null;
  const name = diagnostic.data.name;
  if (name === undefined) return null;
  const at = declarationInsertOffset(doc, name);
  if (at === undefined) return null;
  return {
    title: `Make '${name}' pub`,
    kind: "quickfix",
    diagnostic,
    edit: { range: spanToRange(doc.text, { start: at, end: at }), newText: "pub " },
  };
}

/** The E0223 refusal's annotation clause: `('let xs: Array[i32] = Array.new()')`. */
const COLLECTION_TYPE_INFO_ANNOTATION = /'let \w+: ((?:Array|Map|Set)\[[^\]]+\]) =/;

/**
 * The `let` whose un-annotated initializer covers `offset` — the shape the
 * E0223 quick fix edits. Blocks recurse through the statement carriers the
 * language nests them in (while, for, if branches, match arms, block and
 * closure tails); the diagnostic's own offset anchors the walk.
 */
function findUntypedLetCovering(module: Module, offset: number): LetStmt | undefined {
  let found: LetStmt | undefined;
  const visitBlock = (block: BlockExpr): void => {
    for (const stmt of block.stmts) visitStmt(stmt);
    if (block.tail !== undefined) visitExpr(block.tail);
  };
  const visitStmt = (stmt: Stmt): void => {
    switch (stmt.kind) {
      case "LetStmt":
        if (
          stmt.type === undefined &&
          stmt.destructure === undefined &&
          stmt.deferred !== true &&
          stmt.init.span.start <= offset &&
          offset <= stmt.init.span.end
        ) {
          found = stmt;
        } else {
          visitExpr(stmt.init);
        }
        break;
      case "DeferStmt":
        visitStmt(stmt.stmt);
        break;
      case "ExprStmt":
        visitExpr(stmt.expr);
        break;
      case "AssignStmt":
        visitExpr(stmt.value);
        break;
      case "ReturnStmt":
        if (stmt.value !== undefined) visitExpr(stmt.value);
        break;
      case "WhileStmt":
        visitExpr(stmt.cond);
        visitBlock(stmt.body);
        break;
      case "ForStmt":
        if (stmt.iterable.kind === "range") {
          if (stmt.iterable.start !== undefined) visitExpr(stmt.iterable.start);
          if (stmt.iterable.end !== undefined) visitExpr(stmt.iterable.end);
        } else {
          visitExpr(stmt.iterable.expr);
        }
        visitBlock(stmt.body);
        break;
      case "BreakStmt":
        if (stmt.value !== undefined) visitExpr(stmt.value);
        break;
    }
  };
  const visitExpr = (expr: Expr): void => {
    switch (expr.kind) {
      case "BlockExpr":
        visitBlock(expr);
        break;
      case "IfExpr":
        visitExpr(expr.cond);
        visitBlock(expr.thenBranch);
        if (expr.elseBranch !== undefined) visitExpr(expr.elseBranch);
        break;
      case "MatchExpr":
        visitExpr(expr.scrutinee);
        for (const arm of expr.arms) {
          if (arm.guard !== undefined) visitExpr(arm.guard);
          visitExpr(arm.body);
        }
        break;
      case "LoopExpr":
        visitBlock(expr.body);
        break;
      case "ClosureExpr":
        visitBlock(expr.body);
        break;
      default:
        break;
    }
  };
  for (const item of module.items) {
    if (item.kind === "FnDecl") visitBlock(item.body);
    else if (item.kind === "ImplDecl") for (const method of item.methods) visitBlock(method.body);
  }
  return found;
}

/**
 * The E0223 quick fix: the type-less collection constructor or empty literal
 * under a `let` takes the annotation the diagnostic's own example spells
 * (`let xs: Array[i32] = Array.new()`), inserted at the binding name's end.
 * The edit always compiles — the annotation is exactly the expectation the
 * checker asked for — and nothing is chosen silently: the inserted type is
 * visible text the author edits. A diagnostic whose expression no un-annotated
 * `let` covers (a call argument, a return) gets no fix: the other named
 * repairs (explicit type arguments, a fill value) are hand spellings.
 */
function collectionTypeInfoFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  if (diagnostic.code !== "E0223") return null;
  const match = COLLECTION_TYPE_INFO_ANNOTATION.exec(diagnostic.message);
  if (match === null) return null;
  const annotation = match[1]!;
  const at = positionToOffset(doc.text, diagnostic.range.start);
  const stmt = findUntypedLetCovering(doc.module, at);
  if (stmt === undefined) return null;
  return {
    title: `Annotate the binding as '${annotation}'`,
    kind: "quickfix",
    diagnostic,
    edit: {
      range: spanToRange(doc.text, { start: stmt.nameSpan.end, end: stmt.nameSpan.end }),
      newText: `: ${annotation}`,
    },
  };
}

/**
 * The W0203 quick fix: the diagnostic spans exactly the removable text (the
 * ` as T` suffix of the cast), so the fix is a plain deletion of that range.
 * The edit always yields compiling code — the checker fired only where the
 * implicit widening absorbs the removal — and it carries no text rewrite a
 * comment could hide in.
 */
function redundantCastFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  if (diagnostic.code !== lintCode("redundant-widening-cast")) return null;
  return {
    title: lintCarriedFix(diagnostic.code)!.title,
    kind: "quickfix",
    diagnostic,
    edit: { range: diagnostic.range, newText: "" },
  };
}

/**
 * A compiler-voice rule's carried edits: the diagnostic transports the
 * compiler's own mechanical fix (the table's carried fix, computed once in
 * the shared lint pass), and this builds the code action from it — the
 * editor's edit IS `rho lint --fix`'s edit, byte for byte. Only a fix the
 * table declares `carried` qualifies; an editor-only fix (W0210's
 * conversion) and a rule whose dedicated builder answered first get
 * nothing here.
 */
function carriedEditsFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  if (diagnostic.fixEdits === undefined || diagnostic.fixEdits.length === 0) return null;
  const code = typeof diagnostic.code === "string" ? diagnostic.code : undefined;
  const carried = code !== undefined ? lintCarriedFix(code) : undefined;
  if (carried === undefined) return null;
  // The dedicated builders (the cast deletion, the doc skeleton) answer for
  // their rules first; the carried branch serves the rest (W0211).
  if (code === lintCode("redundant-widening-cast") || code === lintCode("missing-doc")) {
    return null;
  }
  return {
    title: carried.title,
    kind: "quickfix",
    diagnostic,
    edit: diagnostic.fixEdits[0]!,
    extraEdits: diagnostic.fixEdits.slice(1),
  };
}

/**
 * W0210's opt-in range-loop conversion, the rule table's editor-only fix
 * under the `range-loop` proof: the compiler's
 * `rangeLoopConversionEdits` re-derives the strict proof over the CURRENT
 * buffer (a stale diagnostic over an edited loop finds no hit) and hands
 * back the three edits — the counter's line gone, the header rewritten to
 * `for i in 0..seq.len()`, the step's line gone — refusing when a comment
 * sits in any rewritten region. The lint command never applies this fix;
 * the proof's own law (recompile, and the program still answers the same
 * value) is pinned by the parity test over real fixtures.
 */
function rangeLoopFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  const code = typeof diagnostic.code === "string" ? diagnostic.code : undefined;
  const rule = code !== undefined ? lintRuleFor(code) : undefined;
  const declared = rule?.fixes.find((fix) => fix.proof === "range-loop");
  if (declared === undefined) return null;
  const anchor = positionToOffset(doc.text, diagnostic.range.start);
  const conversion = rangeLoopConversionEdits(
    doc.text,
    doc.module,
    0,
    doc.analysis?.typeOf,
    anchor,
  );
  if (conversion === undefined) return null;
  return {
    title: `${declared.title} '${conversion.spelling}'`,
    kind: "quickfix",
    diagnostic,
    edit: {
      range: spanToRange(doc.text, { start: conversion.edits[0]!.start, end: conversion.edits[0]!.end }),
      newText: conversion.edits[0]!.text,
    },
    extraEdits: conversion.edits.slice(1).map((edit) => ({
      range: spanToRange(doc.text, { start: edit.start, end: edit.end }),
      newText: edit.text,
    })),
  };
}

/**
 * The W0207 quick fix: the diagnostic spans exactly the qualified path
 * (`Option.Some`, `Result.Err`), so the fix rewrites the path only — the
 * `Base.` head is deleted and the bare variant name stays untouched, together
 * with every argument, payload field and surrounding expression. The edit
 * always yields compiling code — the checker fired only where its own bare
 * resolution law proves the bare spelling resolves to the same constructor —
 * and the bare form it spells is formatter-clean by construction (the
 * formatter prints a bare variant path exactly as the rewrite leaves it).
 * The tokens under the range must really spell `Base.Variant` — a stale
 * diagnostic or a three-segment path refuses.
 */
function bareCtorFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  if (diagnostic.code !== "W0207") return null;
  const base = diagnostic.data?.base;
  const variant = diagnostic.data?.variant;
  if (base === undefined || variant === undefined) return null;
  const start = positionToOffset(doc.text, diagnostic.range.start);
  const token = findTokenAtOffset(doc.tokens, doc.text, start);
  if (token === undefined || token.kind !== "Ident" || token.text !== base) return null;
  const idx = doc.tokens.findIndex((t) => t.span.start === token.span.start && t.kind === "Ident");
  const dot = doc.tokens[idx + 1];
  const variantToken = doc.tokens[idx + 2];
  if (
    idx <= 0 ||
    dot === undefined ||
    dot.kind !== "Dot" ||
    variantToken === undefined ||
    variantToken.kind !== "Ident" ||
    variantToken.text !== variant
  ) {
    return null;
  }
  return {
    title: `Write the bare constructor '${variant}'`,
    kind: "quickfix",
    diagnostic,
    edit: {
      range: spanToRange(doc.text, { start: token.span.start, end: variantToken.span.start }),
      newText: "",
    },
  };
}

/**
 * The W0208 quick fix: insert the doc paragraph skeleton directly above the
 * item, indented like it. The edit always yields compiling code — a comment
 * line above a declaration changes nothing the parser sees — and the lint
 * goes quiet the moment the author's own paragraph replaces the skeleton.
 */
function missingDocFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  const data = diagnostic.data;
  if (data === undefined || data.fix !== lintFixFamily(lintCode("missing-doc"))) return null;
  const name = data.name;
  const kind = data.kind;
  if (name === undefined || kind === undefined) return null;
  // The diagnostic spans the item's name; the declaration shares its line,
  // so that line's start and its leading whitespace are the insertion home.
  // The skeleton is the rule table's own — the same text `rho lint --fix`
  // inserts.
  const nameOffset = positionToOffset(doc.text, diagnostic.range.start);
  const lineStart = doc.text.lastIndexOf("\n", Math.max(0, nameOffset - 1)) + 1;
  const indent = doc.text.slice(lineStart, nameOffset).match(/^[ \t]*/)?.[0] ?? "";
  const skeleton = missingDocSkeleton(kind, name, indent);
  return {
    title: `${lintCarriedFix(lintCode("missing-doc"))!.title} for '${name}'`,
    kind: "quickfix",
    diagnostic,
    edit: { range: spanToRange(doc.text, { start: lineStart, end: lineStart }), newText: skeleton },
  };
}

/**
 * The fix for the E0226 refusals whose repair is the same edit — the callee
 * takes no list (`f[T](x)` on a non-generic function or an overload set): delete
 * the whole `[...]` group that follows the callee. The edit only happens when
 * the tokens really spell `name[...](` — a stale diagnostic or an ordinary
 * index (`arr[i]`) refuses.
 */
function turbofishFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  if (diagnostic.data?.fix !== "remove-type-args") return null;
  const start = positionToOffset(doc.text, diagnostic.range.start);
  const token = findTokenAtOffset(doc.tokens, doc.text, start);
  if (token === undefined || token.kind !== "Ident") return null;
  const idx = doc.tokens.findIndex((t) => t.span.start === token.span.start && t.kind === "Ident");
  if (idx <= 0) return null;
  const lbracket = doc.tokens[idx - 1]!;
  if (lbracket.kind !== "LBracket") return null;
  const rbracketIdx = closeAfter(doc.tokens, idx - 1);
  if (rbracketIdx === -1) return null;
  const rbracket = doc.tokens[rbracketIdx]!;
  const after = doc.tokens[rbracketIdx + 1];
  const callee = doc.tokens[idx - 2];
  if (after === undefined || after.kind !== "LParen") return null;
  if (callee === undefined || callee.kind !== "Ident") return null;
  const span: Span = { start: lbracket.span.start, end: rbracket.span.end };
  return {
    title: "Remove explicit type arguments — this callee takes none",
    kind: "quickfix",
    diagnostic,
    edit: { range: spanToRange(doc.text, span), newText: "" },
  };
}

/**
 * The E0230 no-method refusal whose hint names exactly one imported unit's
 * free function (`'text.split' is a free function of an imported unit; call
 * it qualified with the receiver first: 'text.split(b, ...)'`): the dot call
 * rewrites into that qualified call — the receiver becomes argument 1, the
 * written arguments follow. The refusal fires exactly when the receiver's own
 * surface cannot answer (nothing took the receiver, or the receiver is not
 * one the sugar replays safely), and the hint's law is that the qualified
 * call reports the real argument mismatch itself when one exists — so the
 * edit moves the site to the spelling that can say something pointed even
 * when it is not yet clean. The plural hint (several units ship the name) is
 * an ambiguity, not a mechanical fix, and gets none; the edit only happens
 * when the tokens really spell `receiver.method(` with a plain
 * name-chain receiver (`b.split(`, `self.items.split(`) — a stale diagnostic
 * or a computed receiver refuses.
 */
function qualifiedCallFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  if (diagnostic.data?.fix !== "qualified-call") return null;
  const qualified = diagnostic.data.callee;
  const methodName = diagnostic.data.method;
  const hintReceiver = diagnostic.data.receiver;
  if (qualified === undefined || methodName === undefined || hintReceiver === undefined) return null;
  const start = positionToOffset(doc.text, diagnostic.range.start);
  const token = findTokenAtOffset(doc.tokens, doc.text, start);
  if (token === undefined || token.kind !== "Ident" || token.text !== methodName) return null;
  const idx = doc.tokens.findIndex((t) => t.span.start === token.span.start && t.kind === "Ident");
  if (idx <= 0) return null;
  const dot = doc.tokens[idx - 1]!;
  if (dot.kind !== "Dot") return null;
  // The receiver must be a plain name chain (`b`, `self.items`) — the shape
  // the hint's receiver spelling can name and the rewrite can move verbatim.
  let at = idx - 2;
  if (at < 0 || doc.tokens[at]!.kind !== "Ident") return null;
  while (at >= 2) {
    const sep = doc.tokens[at - 1]!;
    if (sep.kind === "Dot" && doc.tokens[at - 2]!.kind === "Ident") {
      at -= 2;
    } else {
      break;
    }
  }
  const receiverStart = doc.tokens[at]!.span.start;
  const receiverText = doc.text.slice(receiverStart, dot.span.start).trim();
  if (receiverText.length === 0 || receiverText !== hintReceiver) return null;
  const lparen = doc.tokens[idx + 1];
  if (lparen === undefined || lparen.kind !== "LParen") return null;
  const rparenIdx = closeAfter(doc.tokens, idx + 1);
  if (rparenIdx === -1) return null;
  const rparen = doc.tokens[rparenIdx]!;
  const args = doc.text.slice(lparen.span.end, rparen.span.start).trim();
  const span: Span = { start: receiverStart, end: rparen.span.end };
  const replacement = `${qualified}(${receiverText}${args.length > 0 ? `, ${args}` : ""})`;
  return {
    title: `Rewrite as the qualified call '${qualified}(${receiverText}${args.length > 0 ? ", ..." : ""})'`,
    kind: "quickfix",
    diagnostic,
    edit: { range: spanToRange(doc.text, span), newText: replacement },
  };
}

/** The closest name above the similarity bar, or undefined. */
export function closestCandidate(name: string, candidates: Iterable<string>): string | undefined {
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  let ties = 0;
  const SIMILARITY_BAR = 2;
  for (const candidate of candidates) {
    if (candidate === name) continue;
    const distance = levenshtein(name, candidate);
    if (distance > SIMILARITY_BAR) continue;
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
      ties = 1;
    } else if (distance === bestDistance) {
      ties++;
    }
  }
  return ties === 1 ? best : undefined;
}

/** Plain edit-distance DP over the two names. */
function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let previous: number[] = [];
  for (let j = 0; j <= b.length; j++) previous.push(j);
  for (let i = 1; i <= a.length; i++) {
    const current: number[] = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      current.push(Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost));
    }
    previous = current;
  }
  return previous[b.length]!;
}

/** Every name a rename suggestion may propose, locals and declarations included. */
function candidateNamesAt(doc: AnalysisDoc, offset: number): string[] {
  const names = new Set<string>();
  const enclosingFn = findEnclosingFn(doc.module, offset);
  if (enclosingFn !== undefined) {
    for (const name of collectVisibleLocals(enclosingFn, offset, doc.analysis).keys()) names.add(name);
  }
  for (const item of doc.module.items) {
    switch (item.kind) {
      case "FnDecl":
      case "ExternDecl":
      case "StructDecl":
      case "EnumDecl":
      case "TraitDecl":
        names.add(item.name);
        break;
      default:
        break;
    }
    if (item.kind === "EnumDecl") {
      for (const variant of item.variants) names.add(variant.name);
    }
  }
  for (const builtin of RHO_BUILTIN_TYPES) names.add(builtin.name);
  for (const builtin of RHO_BUILTIN_FUNCTIONS) names.add(builtin.name);
  return [...names];
}

/**
 * The fix for an unknown name with exactly one closest candidate: replace the
 * misspelled identifier with it. Two equally close candidates, or none within
 * the similarity bar, produce no fix — a wrong guess is worse than silence.
 */
function renameSuggestionFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  if (diagnostic.data?.fix !== "rename") return null;
  const name = diagnostic.data.name;
  if (name === undefined) return null;
  const start = positionToOffset(doc.text, diagnostic.range.start);
  const token = findTokenAtOffset(doc.tokens, doc.text, start);
  if (token === undefined || token.kind !== "Ident" || token.text !== name) return null;
  // The suggested spelling is the compiler's own (its `suggestion` field,
  // proven close by its distance law) — consumed straight from `data`. When
  // an older producer names no spelling, the pool here decides as before.
  const candidate = diagnostic.data.suggested ?? closestCandidate(name, candidateNamesAt(doc, token.span.start));
  if (candidate === undefined || candidate === name) return null;
  if (!candidateNamesAt(doc, token.span.start).includes(candidate)) return null;
  return {
    title: `Did you mean '${candidate}'?`,
    kind: "quickfix",
    diagnostic,
    edit: { range: spanToRange(doc.text, token.span), newText: candidate },
  };
}

/**
 * Whether `suggested` already names something the renamed symbol's new
 * spelling could reach, at the declaration's site: a visible local, a
 * module-level declaration, an enum variant, a builtin, a module an import
 * binds (its file's stem) or one of the project's loaded modules. On top of
 * the scope-level names, every identifier the enclosing function — its header
 * included — already spells counts: a same- or nested-scope binding of the
 * suggestion would be shadowed or re-bound from the renamed declaration on,
 * silently changing what its neighbors mean. Conservative by design — a legal
 * shadowing in a sibling scope refuses too — because a wrong mechanical
 * rename is worse than silence.
 */
function suggestedNameTaken(doc: AnalysisDoc, offset: number, suggested: string): boolean {
  if (candidateNamesAt(doc, offset).includes(suggested)) return true;
  const enclosingFn = findEnclosingFn(doc.module, offset);
  if (enclosingFn !== undefined) {
    for (const token of doc.tokens) {
      if (
        token.kind === "Ident" &&
        token.text === suggested &&
        token.span.start >= enclosingFn.span.start &&
        token.span.end <= enclosingFn.span.end
      ) {
        return true;
      }
    }
  }
  // The names this file's imports bind — the alias when one is spelled, the
  // stem otherwise — are taken too. Read off the token stream: the merged
  // module folds the declarations out of its items.
  for (const decl of importDeclsOf(doc)) {
    const stem = decl.path.slice(
      Math.max(decl.path.lastIndexOf("/"), decl.path.lastIndexOf("\\")) + 1,
    );
    const module = stem.endsWith(".rho") ? stem.slice(0, -".rho".length) : stem;
    if (module === suggested) return true;
    if (decl.alias !== undefined && decl.alias === suggested) return true;
  }
  return doc.project?.modules.some((m) => m.name === suggested) ?? false;
}

/**
 * The fix for a naming warning — the checker's W0201 and the server's own
 * camelCase lint (W0212): rename the declaration to the spelling the warning
 * itself suggests (`(write 'textSub')`), every reference inside the document
 * included, through the same rename machinery the interactive rename runs on
 * (`renameEditsAt` — file-local references, declaration first).
 * The rename refuses — no fix — when the suggested spelling is already taken
 * in scope (a duplicate definition is not a mechanical repair), when the
 * tokens under the diagnostic do not spell the warned name (a stale
 * diagnostic), or when the symbol is not renamable there (an impl or trait
 * method: occurrences resolve through the receiver's type, which the scope
 * walk does not cover). The suggested spelling is the checker's own — the
 * warning carries it — so the fix and the lint can never disagree about what
 * the style guide wants.
 */
function namingLintFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  const data = diagnostic.data;
  if (data === undefined || data.fix !== lintFixFamily(lintCode("camelcase-law"))) return null;
  const name = data.name;
  const suggested = data.suggested;
  if (name === undefined || suggested === undefined || suggested === name) return null;
  if (validateRenameName(suggested) !== undefined) return null;
  const start = positionToOffset(doc.text, diagnostic.range.start);
  const token = findTokenAtOffset(doc.tokens, doc.text, start);
  if (token === undefined || token.kind !== "Ident" || token.text !== name) return null;
  if (suggestedNameTaken(doc, token.span.start, suggested)) return null;
  const edits = renameEditsAt(doc, spanToRange(doc.text, token.span).start, suggested);
  if (edits.length === 0) return null;
  return {
    title: `Rename to '${suggested}'`,
    kind: "quickfix",
    diagnostic,
    edit: edits[0]!,
    extraEdits: edits.slice(1),
  };
}
