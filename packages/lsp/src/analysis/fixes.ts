/**
 * Quick fixes: `quickFixesFor` dispatching each diagnostic to its fix
 * (redundant cast, missing doc, turbofish, qualified call, rename and
 * naming-lint suggestions).
 */

import { RHO_BUILTIN_FUNCTIONS, RHO_BUILTIN_TYPES } from "@play-rho/compiler/builtins-doc";
import type { EnumDecl, ExternDecl, FnDecl, Span, StructDecl, TraitDecl } from "./compiler-types.js";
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

/** The marker the checker's targeted type-arguments hint carries. */
const TURBOFISH_MESSAGE_MARKER = "explicit type argument";
/**
 * The unknown-name diagnostics a rename suggestion can repair. The compiler
 * may append its own did-you-mean clause to the same diagnostic (the
 * checker's suggestion over its candidate pool); the fix still computes the
 * candidate over the LSP's own pool, so the clause is accepted and ignored —
 * the two laws agree closely enough that either naming the neighbor is the
 * same repair.
 */
const UNKNOWN_NAME_MESSAGE =
  /^(?:undefined variable|undefined function|unknown type) '([^']+)'(?: — did you mean '[^']+'\?)?$/;
/**
 * The naming-lint diagnostics a rename-to-the-suggested-spelling fix can
 * repair: the checker's W0201 warnings (an underscore in a function, method,
 * parameter or local name; a type, trait or enum member that is not
 * PascalCase) and the server's own camelCase lint (W0203). Every such warning
 * ends with the `(write '...')` clause — the style-guide spelling of the name
 * it warns on — and names the offending identifier in its leading quotes. A
 * warning without the clause (`__`, a keyword-shaped suggestion) has nothing
 * usable to rename to.
 */
const NAMING_LINT_MESSAGE =
  /^'([^']+)' (?:carries an underscore|is not PascalCase|is not camelCase) — .*spec\/style\.md's naming laws \(write '([^']+)'\)$/;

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
    fixes.push(...exportClosureFixes(doc, diagnostic));
    const exportPub = exportAttrPubFix(doc, diagnostic);
    if (exportPub !== null) fixes.push(exportPub);
  }
  return fixes;
}

/**
 * The export-closure fixes' shared insertion: the offset just before the
 * declaration's keyword run (`fn` / `struct` / `value struct` / `enum`) —
 * after any attribute lines, where `pub` and `#[export]` grammatically sit.
 * The diagnostic's type or function name locates the declaration in the open
 * document; a declaration elsewhere (the message's dotted, module-qualified
 * names) or a stale one (already pub, or the tokens no longer spell the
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
 * The export-closure diagnostics' two quick fixes (E0227 — a type an export
 * reaches that is not pub): "make 'T' pub" (the type joins the export
 * surface through the closure) and "add #[export] to 'T'" (the type joins
 * the annotated surface explicitly — the edit spells the `pub` the attribute
 * requires too, so the result always compiles). Both land before the type's
 * keyword run in the open document; a type declared in another file gets no
 * fix here (the message still names it and its path).
 */
function exportClosureFixes(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix[] {
  if (diagnostic.code !== "E0227") return [];
  const match = /reaches '([A-Za-z_$][A-Za-z0-9_$]*)', which is not pub/.exec(diagnostic.message);
  if (match === null) return [];
  const name = match[1]!;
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
 * The #[export]-on-a-non-pub-item fix (E0225): "make 'T' pub" — the
 * attribute then marks a pub item and compiles. The diagnostic's other
 * repair (drop the attribute) is a deletion the author spells; the pub
 * insertion is the one that keeps the export the author asked for.
 */
function exportAttrPubFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  if (diagnostic.code !== "E0225") return null;
  const match = /^'([A-Za-z_$][A-Za-z0-9_$]*)' carries #\[export\] but is not pub/.exec(diagnostic.message);
  if (match === null) return null;
  const name = match[1]!;
  const at = declarationInsertOffset(doc, name);
  if (at === undefined) return null;
  return {
    title: `Make '${name}' pub`,
    kind: "quickfix",
    diagnostic,
    edit: { range: spanToRange(doc.text, { start: at, end: at }), newText: "pub " },
  };
}

/**
 * The W0212 quick fix: the diagnostic spans exactly the removable text (the
 * ` as T` suffix of the cast), so the fix is a plain deletion of that range.
 * The edit always yields compiling code — the checker fired only where the
 * implicit widening absorbs the removal — and it carries no text rewrite a
 * comment could hide in.
 */
function redundantCastFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  if (diagnostic.code !== "W0212") return null;
  return {
    title: "Remove the redundant cast",
    kind: "quickfix",
    diagnostic,
    edit: { range: diagnostic.range, newText: "" },
  };
}

/**
 * The missing-doc lint's message shape (W0208, the lint command's
 * documentation voice): the item's written name in the leading quotes, the
 * item kind in the `every pub <kind>` clause — everything the skeleton
 * insertion needs.
 */
const MISSING_DOC_MESSAGE = /^'([^']+)' carries no doc paragraph — every pub ([a-z]+) carries/;

/**
 * The W0208 quick fix: insert the doc paragraph skeleton directly above the
 * item, indented like it. The edit always yields compiling code — a comment
 * line above a declaration changes nothing the parser sees — and the lint
 * goes quiet the moment the author's own paragraph replaces the skeleton.
 */
function missingDocFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  if (diagnostic.code !== "W0208") return null;
  const match = MISSING_DOC_MESSAGE.exec(diagnostic.message);
  if (match === null) return null;
  const name = match[1]!;
  const kind = match[2]!;
  // The diagnostic spans the item's name; the declaration shares its line,
  // so that line's start and its leading whitespace are the insertion home.
  const nameOffset = positionToOffset(doc.text, diagnostic.range.start);
  const lineStart = doc.text.lastIndexOf("\n", Math.max(0, nameOffset - 1)) + 1;
  const indent = doc.text.slice(lineStart, nameOffset).match(/^[ \t]*/)?.[0] ?? "";
  const skeleton = `${indent}/// TODO: describe ${kind} \`${name}\`.\n${indent}`;
  return {
    title: `Add the /// doc paragraph for '${name}'`,
    kind: "quickfix",
    diagnostic,
    edit: { range: spanToRange(doc.text, { start: lineStart, end: lineStart }), newText: skeleton },
  };
}

/**
 * The fix for the E0220 refusals whose repair is the same edit — the callee
 * takes no list (`f[T](x)` on a non-generic function or an overload set): delete
 * the whole `[...]` group that follows the callee. The edit only happens when
 * the tokens really spell `name[...](` — a stale diagnostic or an ordinary
 * index (`arr[i]`) refuses.
 */
function turbofishFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  if (!diagnostic.message.includes(TURBOFISH_MESSAGE_MARKER)) return null;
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
 * The message shape the qualified-call rewrite repairs: the singular hint
 * (`is a free function of an imported unit`) with one qualified spelling and
 * the receiver's field-path spelling as the named first argument. The plural
 * voice (`are free functions of imported units`) names an ambiguity and never
 * matches — two candidate units are a human choice, not a mechanical edit.
 */
const QUALIFIED_CALL_HINT_MESSAGE =
  /^type '[^']+' has no method '([^']+)' — '[^']+' is a free function of an imported unit; call it qualified with the receiver first: '([A-Za-z0-9_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_][A-Za-z0-9_]*)*)\(([^()]*), \.\.\.\)'$/;

/**
 * The E0206 no-method refusal whose hint names exactly one imported unit's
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
  if (diagnostic.code !== "E0206") return null;
  const match = QUALIFIED_CALL_HINT_MESSAGE.exec(diagnostic.message);
  if (match === null) return null;
  const qualified = match[2]!;
  const methodName = match[1]!;
  const hintReceiver = match[3]!.trim();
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
  const match = UNKNOWN_NAME_MESSAGE.exec(diagnostic.message);
  if (match === null) return null;
  const name = match[1]!;
  const start = positionToOffset(doc.text, diagnostic.range.start);
  const token = findTokenAtOffset(doc.tokens, doc.text, start);
  if (token === undefined || token.kind !== "Ident" || token.text !== name) return null;
  const candidate = closestCandidate(name, candidateNamesAt(doc, token.span.start));
  if (candidate === undefined) return null;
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
 * camelCase lint (W0203): rename the declaration to the spelling the warning
 * itself suggests (`(write 'textSub')`), every reference inside the document
 * included, through the same rename machinery the interactive rename runs on
 * (`renameEditsAt` — file-local references, declaration first).
 * The rename refuses — no fix — when the suggested spelling is already taken
 * in scope (a duplicate definition is not a mechanical repair), when the
 * tokens under the diagnostic no longer spell the warned name (a stale
 * diagnostic), or when the symbol is not renamable there (an impl or trait
 * method: occurrences resolve through the receiver's type, which the scope
 * walk does not cover). The suggested spelling is the checker's own — the
 * warning carries it — so the fix and the lint can never disagree about what
 * the style guide wants.
 */
function namingLintFix(doc: AnalysisDoc, diagnostic: LspDiagnostic): QuickFix | null {
  const match = NAMING_LINT_MESSAGE.exec(diagnostic.message);
  if (match === null) return null;
  const name = match[1]!;
  const suggested = match[2]!;
  if (suggested === name) return null;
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
