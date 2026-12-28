/**
 * The lint voice: the documentation-coverage lints (W0208 missing-doc,
 * W0209 missing-module-example) and the manual-index-loop lint (W0210),
 * with the mechanical edits `rho lint --fix` and the language server's
 * quick fixes apply.
 *
 * The lints ride a dedicated pass over each module's own source and AST,
 * NOT the checker: their shapes live in comments (which the parser drops)
 * and in statement lists (which no type rule needs), so the pass reads the
 * comments back — the caller's threaded parse stream when one rides the
 * info (`ParseOptions.onComment`; the records are exactly `scanComments`'),
 * a `scanComments` pass otherwise — and pattern-matches the AST the parser
 * already built. The pass runs only where a voice asks for it —
 * `ProjectOptions.lints` names the modules under the lint command's or the
 * language server's eye — so `rho check` and `rho build` keep
 * reporting exactly the warnings they always did and the lints never flood
 * a program that merely compiles.
 *
 * Fix edits are source spans plus replacement text, attached to the
 * diagnostic's `fix` field (see `DiagnosticFix` in span.ts) — only for the
 * fixes the rule table declares `carried` (the cast deletion, the doc
 * skeleton, the unwrapOr rewrite); `rho lint --fix` and the language
 * server apply the same edits. Every edit is checked against the module's
 * comments first: a fix whose deleted or replaced region would take a
 * comment with it is refused (the diagnostic still reports, without a
 * fix) — the formatter's never-lose-a-comment law, applied to mechanical
 * edits. A fix that cannot be proven semantics-preserving is refused the
 * same way: a lint without a safe mechanical fix reports but does not fix.
 * W0210 never carries one (see `matchIndexLoop`); its range-loop
 * conversion is the rule table's editor-only fix, offered under the
 * stricter `rangeLoopConversionEdits` proof and never applied in batch.
 *
 * The module is pure TypeScript with zero Node-only dependencies,
 * browser-safe like the rest of the compiler.
 */

import type { BlockExpr, DestructurePattern, Expr, Item, Module, Pattern, Stmt } from "./ast.js";
import type { RedundantCast, UnwrapOrMatch } from "./checker.js";
import type { RhoType } from "./types.js";
import { scanComments, type CommentToken } from "./lexer.js";
import { docExampleBlocks, isRhoDocBlock, parseDocSections } from "./doc-text.js";
import { makeError, makeHint, makeWarning, type Diagnostic, type Span } from "./span.js";
import { lintCode, lintFixFamily, lintSeverity, missingDocSkeleton } from "./lint-rules.js";

// The lint rule ids derive from the rule table (the one source of truth the
// CLI and the language server read beside this pass): the code, the quick
// fix's structured family and the edits' consumer all read one row.
/** The missing-doc lint: a `pub` item with no `///` paragraph above it. */
export const MISSING_DOC_LINT_CODE = lintCode("missing-doc");

/** The missing-module-example lint: a std-profile unit with no fenced rho example. */
export const MISSING_MODULE_EXAMPLE_LINT_CODE = lintCode("missing-module-example");

/** The manual-index-loop lint: the `let mut i = 0; while i < xs.len()` shape. */
export const MANUAL_INDEX_LOOP_LINT_CODE = lintCode("manual-index-loop");

/** The redundant-widening-cast lint: a scalar cast the implicit widening absorbs. */
export const REDUNDANT_CAST_LINT_CODE = lintCode("redundant-widening-cast");

/** The manual-unwrap-or lint: the `match o { Some(x) => x, None => d }` shape. */
export const UNWRAP_OR_LINT_CODE = lintCode("manual-unwrap-or");

/** The missing-doc fix's structured family (the quick-fix payload's key). */
const MISSING_DOC_FIX_FAMILY = lintFixFamily(MISSING_DOC_LINT_CODE);

/** The lint options a compile carries: which modules the lint voice runs over. */
export interface LintOptions {
  /**
   * Lint the root and every project-local module — the whole-compile voice.
   * Dependency modules (the `std` tree included) never lint: their pub
   * surface is their authors' contract, not this compile's business.
   */
  all?: boolean;
  /**
   * Restrict the lints to exactly these display paths — `rho lint`'s
   * per-file voice, where the synthetic module root a file is imported
   * through must stay silent and only the linted file speaks. Takes
   * precedence over `all`.
   */
  targets?: readonly string[];
  /**
   * The std profile's display-path roots — the units whose module-example
   * law (W0209) this run judges. Set ONLY by the lint command's explicit
   * `--std-profile` flag (std's CI and release tooling passes it); no
   * directory or route name selects the profile by itself, and a compile
   * without it never runs W0209. W0208 and the style lints stay general:
   * they follow the eye the caller asked for, profile or not.
   */
  stdProfile?: readonly string[];
}

/** Which of the lint voices run over one module of a compile. */
export interface LintVoice {
  /**
   * The missing-doc lint (W0208, the pub item's `///` paragraph). General:
   * any module in the lint eye carries it, whatever its path or route.
   */
  doc: boolean;
  /** The style lints (W0210) — strictly the lint voice, never a plain compile. */
  indexLoop: boolean;
  /** The manual-unwrap-or style lint (W0211) — the same lint-only voice. */
  unwrapOr: boolean;
}

/**
 * The voices for one module of a compile, under `options`: exactly the eye
 * the caller asked for. No path, route or directory name turns a voice on
 * by itself — the std profile's module-example lint rides the explicit
 * profile roots (the W0209 input's `isProfiledUnit`), never the voice.
 */
export function lintVoiceFor(
  options: LintOptions | undefined,
  mod: { path: string; isRoot: boolean; isDependency: boolean },
): LintVoice {
  let inEye = false;
  if (options !== undefined) {
    if (options.targets !== undefined) inEye = options.targets.includes(mod.path);
    else if (options.all === true) inEye = mod.isRoot || !mod.isDependency;
  }
  const doc = inEye;
  const indexLoop = options !== undefined && inEye;
  return { doc, indexLoop, unwrapOr: indexLoop };
}

/** One module the lint pass runs over: its own source, AST and context. */
export interface LintModuleInput {
  /** The module's own source text (file coordinates). */
  source: string;
  /** The module's AST, in composite coordinates (the driver's span shift). */
  module: Module;
  /** The composite offset of this file's first character (0 for the root). */
  base: number;
  /** The module's display path (the W0209 message names its stem). */
  path: string;
  /** True when the module sits under a std-profile root (see LintOptions.stdProfile). */
  isProfiledUnit: boolean;
  /**
   * True when the module is one of the profiled tree's own documented
   * units — a file directly inside a profile root (`<root>/<unit>.rho`).
   * The tree's nested drivers (`<root>/tests/*.rho`) are programs, not
   * documentation surface, so the module-example law (W0209) is theirs
   * alone to satisfy.
   */
  isTopLevelProfiledUnit: boolean;
  /** The voices the caller resolved for this module (see `lintVoiceFor`). */
  voice: LintVoice;
  /**
   * The checker's resolved expression types. W0210 reads the sequence's type
   * to report only built-in indexable sequences; a user-defined `len` or
   * `Index` implementation is code, not a walk the lint may prescribe over.
   */
  types?: ReadonlyMap<Expr, RhoType>;
}

/** Run the voices over one module; each returns the diagnostics it finds. */
export function lintModule(input: LintModuleInput): Diagnostic[] {
  const out: Diagnostic[] = [];
  if (input.voice.doc) out.push(...missingDocLints(input));
  if (input.voice.indexLoop) out.push(...manualIndexLoopLints(input));
  return out;
}

// ---------------------------------------------------------------------------
// The redundant-widening-cast lint (W0203)
// ---------------------------------------------------------------------------

/**
 * The W0203 diagnostics for one module: the checker recorded the scalar
 * casts whose removal the implicit widening absorbs (see
 * `CheckResult.redundantCasts`); this pass attaches the file's coordinates,
 * the message, and the mechanical fix — delete the ` as T` text. A fix whose
 * deleted region would take a comment with it is refused (the diagnostic
 * still reports, without a fix), the same never-lose-a-comment law the other
 * mechanical edits obey. Casts outside this module's span are not its
 * business.
 */
export function redundantCastLints(
  casts: ReadonlyArray<RedundantCast>,
  info: { source: string; base: number; comments?: readonly CommentToken[] },
): Diagnostic[] {
  const out: Diagnostic[] = [];
  if (casts.length === 0) return out;
  // The parse's own comment stream when the caller threaded one (the records
  // are byte-identical to the scan — the same lexer emits them file-locally
  // in source order); a caller without one falls back to the scanComments
  // pass, exactly as before.
  const comments = info.comments ?? scanComments(info.source);
  const moduleEnd = info.base + info.source.length;
  for (const { cast, from, to } of casts) {
    // The removable region: the ` as T` text between the operand and the
    // cast's end, in composite offsets; the diagnostic reports there. The
    // region does NOT simply start at the operand's recorded span end — a
    // parenthesized operand spans like its inner expression (the parser
    // returns the grouping's content, `(x)` spans like `x`), so its closing
    // parens sit after the span and are the operand's own text the fix must
    // keep. castRegionStart walks them in the source.
    const end = cast.span.end;
    const operandEnd = cast.expr.span.end;
    if (operandEnd < info.base || operandEnd >= moduleEnd) continue;
    const verb = from === to ? "already carries that type" : `widens to '${to}' implicitly`;
    const message =
      `cast to '${to}' is redundant: '${from}' ${verb}` +
      ` (remove ' as ${to}'; the language inserts the widening where the value flows)`;
    const localStart = castRegionStart(
      info.source,
      operandEnd - info.base,
      cast.targetType.span.start - info.base,
    );
    // A region the source does not spell (a synthetic span, an exotic
    // operand) keeps the warning but drops the fix, like any other shape
    // the mechanical edit cannot prove.
    if (localStart === undefined) {
      out.push(
        withData(lintDiagnostic(REDUNDANT_CAST_LINT_CODE, message, { start: operandEnd, end }), {
          fix: "remove-cast",
        }),
      );
      continue;
    }
    const start = localStart + info.base;
    const diagnostic = withData(
      lintDiagnostic(REDUNDANT_CAST_LINT_CODE, message, { start, end }),
      { fix: "remove-cast" },
    );
    // The fix deletes the region only when no comment sits inside it —
    // a comment there would be lost text. A comment between the operand's
    // parens is kept text and does not refuse the fix.
    const localEnd = end - info.base;
    const commentInside = comments.some((c) => c.start < localEnd && c.end > localStart);
    if (!commentInside) {
      diagnostic.fix = { edits: [{ start, end, text: "" }] };
    }
    out.push(diagnostic);
  }
  return out;
}

/**
 * The file offset a cast's removable ` as T` region starts at: the operand's
 * true textual end. A parenthesized operand's recorded span stops INSIDE the
 * grouping, so the walk consumes the closing parens between the span end and
 * the target type — the last one ends the kept text — and any comment inside
 * the kept parens is walked over too (it survives the fix). Undefined when
 * the text does not spell the paren-tail-plus-`as` shape the deletion
 * assumes: the diagnostic then reports without a fix.
 */
function castRegionStart(source: string, operandEnd: number, typeStart: number): number | undefined {
  let i = operandEnd;
  let tailEnd: number | undefined = undefined;
  while (i < typeStart) {
    const ch = source[i]!;
    if (ch === ")") {
      i += 1;
      tailEnd = i;
      continue;
    }
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (source.startsWith("//", i)) {
      const nl = source.indexOf("\n", i);
      if (nl === -1) return undefined;
      i = nl + 1;
      continue;
    }
    if (source.startsWith("/*", i)) {
      const close = source.indexOf("*/", i + 2);
      if (close === -1) return undefined;
      i = close + 2;
      continue;
    }
    break; // the walk reached the `as` keyword (validated below) or junk
  }
  const start = tailEnd ?? operandEnd;
  if (!/^\s*as\b/.test(source.slice(start, typeStart))) return undefined;
  return start;
}

// ---------------------------------------------------------------------------
// The manual-unwrap-or lint (W0211)
// ---------------------------------------------------------------------------

/**
 * The W0211 diagnostics for one module: the checker recorded the matches it
 * resolved over the builtin Option/Result in the exact `unwrapOr` shape (see
 * `CheckResult.unwrapOrMatches`); this pass attaches the file's coordinates,
 * the message, and — where the rewrite is provably behavior-identical — the
 * mechanical fix that spells the match as `scrutinee.unwrapOr(fallback)`.
 *
 * The rewrite's one semantic law: the method evaluates the fallback EAGERLY
 * (the argument evaluates on every call, then dies unused when the carrying
 * variant wins), while the match evaluates it only on the absent arm. The
 * lint therefore speaks only when the fallback is a plain value — a literal,
 * a bare name read, a field read, a tuple or array of those — whose eager
 * evaluation cannot trap, call, return early or allocate observably; a
 * computed fallback (a call, an index, arithmetic, a block with a `return`)
 * is not the shape and stays silent. The fix also refuses a comment outside
 * the two kept regions (the scrutinee's and the fallback's text survive
 * verbatim; any other comment inside the match would be deleted text), the
 * same never-lose-a-comment law every mechanical edit obeys.
 *
 * Casts outside this module's span are not its business; records outside the
 * module's span are skipped the same way.
 */
export function unwrapOrLints(
  matches: ReadonlyArray<UnwrapOrMatch>,
  info: { source: string; base: number; comments?: readonly CommentToken[] },
): Diagnostic[] {
  const out: Diagnostic[] = [];
  if (matches.length === 0) return out;
  // The parse's own comment stream when the caller threaded one; otherwise
  // the scanComments fallback, exactly as before (see redundantCastLints).
  const comments = info.comments ?? scanComments(info.source);
  const moduleEnd = info.base + info.source.length;
  for (const { match, scrutinee, binding, fallback, base } of matches) {
    if (match.span.start < info.base || match.span.start >= moduleEnd) continue;
    if (!fallbackIsPlainValue(fallback)) continue;
    const carrying = base === "Option" ? "Some" : "Ok";
    const absent = base === "Option" ? "None" : "Err(_)";
    const shape =
      `match o { ${carrying}(${binding}) => ${binding}, ${absent} => d }` +
      ` spells the builtin 'unwrapOr' by hand`;
    // The receiver's spelling: the scrutinee's own text, parenthesized when
    // its top level binds looser than the method call (`a + b.unwrapOr(d)`
    // would read the method off `b`). The parens are additive, so any
    // scrutinee shape can still take the fix.
    const scrutStart = scrutinee.span.start - info.base;
    const scrutEnd = scrutinee.span.end - info.base;
    const fallbackStart = fallback.span.start - info.base;
    const fallbackEnd = fallback.span.end - info.base;
    const scrutText = info.source.slice(scrutStart, scrutEnd);
    const receiver = needsGrouping(scrutinee) ? `(${scrutText})` : scrutText;
    const replacement = `${receiver}.unwrapOr(${info.source.slice(fallbackStart, fallbackEnd)})`;
    // The fix replaces the whole match. Every comment inside the match must
    // sit inside one of the two regions whose text survives verbatim — the
    // scrutinee's and the fallback's — or the rewrite would lose words.
    const matchStart = match.span.start - info.base;
    const matchEnd = match.span.end - info.base;
    const kept = (c: CommentToken): boolean =>
      (c.start >= scrutStart && c.end <= scrutEnd) ||
      (c.start >= fallbackStart && c.end <= fallbackEnd);
    const lostComment = comments.some(
      (c) => c.start < matchEnd && c.end > matchStart && !kept(c),
    );
    const message =
      `${shape} (write '${receiver}.unwrapOr(d)' instead` +
      (lostComment
        ? "; this match's text keeps the mechanical rewrite off, so the change is by hand)"
        : "; 'rho lint --fix' rewrites it)");
    const diagnostic = lintDiagnostic(UNWRAP_OR_LINT_CODE, message, match.span);
    if (!lostComment) {
      diagnostic.fix = { edits: [{ start: match.span.start, end: match.span.end, text: replacement }] };
    }
    out.push(diagnostic);
  }
  return out;
}

/**
 * True when the expression's eager evaluation is observation-free: the
 * literals, a bare name read, a variant or constant path, a field read
 * through those, and tuples/arrays of plain values. Anything computed — a
 * call (impure or trapping), an index (bounds-checked, can trap), arithmetic
 * (the debug build's overflow traps) — refuses, because the method evaluates
 * its fallback on every call while the match did not.
 */
function fallbackIsPlainValue(expr: Expr): boolean {
  switch (expr.kind) {
    case "IntLitExpr":
    case "FloatLitExpr":
    case "BoolLitExpr":
    case "CharLitExpr":
    case "StringLitExpr":
    case "IdentExpr":
    case "PathExpr":
      return true;
    case "FieldExpr":
      return fallbackIsPlainValue(expr.object);
    case "TupleExpr":
    case "ArrayLitExpr":
    case "SetLitExpr":
      return expr.elems.every(fallbackIsPlainValue);
    case "MapLitExpr":
      return expr.entries.every(
        (entry) => fallbackIsPlainValue(entry.key) && fallbackIsPlainValue(entry.value),
      );
    default:
      return false;
  }
}

/**
 * True when the receiver text needs grouping before `.unwrapOr(...)`: every
 * kind whose grammar binds looser than the postfix method call, or whose
 * span cannot be trusted to cover its own text. The postfix chain (names,
 * calls, field and index reads) and the literals bind tighter than `.`, so
 * they carry the method directly.
 */
function needsGrouping(expr: Expr): boolean {
  switch (expr.kind) {
    case "IdentExpr":
    case "PathExpr":
    case "IntLitExpr":
    case "FloatLitExpr":
    case "StringLitExpr":
    case "BoolLitExpr":
    case "CharLitExpr":
    case "FieldExpr":
    case "IndexExpr":
      return false;
    case "CallExpr":
      // A call's callee is itself postfix (`a.b(c)`), so the whole chain
      // binds tighter than the method call; anything exotic under the
      // callee groups anyway at the outer level.
      return false;
    default:
      return true;
  }
}

// ---------------------------------------------------------------------------
// Doc-comment runs (the convention `packages/cli/src/doc.ts` spells)
// ---------------------------------------------------------------------------

/** True for a doc-comment line: exactly three slashes, not a `////` rule. */
function isDocComment(comment: CommentToken): boolean {
  return comment.text.startsWith("///") && comment.text.charAt(3) !== "/";
}

/** A doc-comment line's text: the source slice minus `///` and one space. */
function docCommentText(comment: CommentToken): string {
  return comment.text.slice(3).replace(/^ /, "");
}

/** True when only whitespace and exactly one line break sit between two offsets. */
function isNextLine(source: string, from: number, to: number): boolean {
  return /^[ \t\r]*\n[ \t\r]*$/.test(source.slice(from, to));
}

/**
 * The contiguous `///` lines ending on the line directly above `anchor`
 * (file coordinates), as their texts, or undefined — the same reading of an
 * attached doc run `rho doc` renders from.
 */
function attachedDocRun(
  source: string,
  comments: readonly CommentToken[],
  anchor: number,
): string[] | undefined {
  let i = comments.length - 1;
  while (i >= 0 && comments[i]!.end > anchor) i--;
  const last = comments[i];
  if (last === undefined || !isDocComment(last)) return undefined;
  if (!isNextLine(source, last.end, anchor)) return undefined;
  const lines = [docCommentText(last)];
  for (i--; i >= 0; i--) {
    const comment = comments[i]!;
    if (!isDocComment(comment) || !isNextLine(source, comment.end, comments[i + 1]!.start)) {
      break;
    }
    lines.unshift(docCommentText(comment));
  }
  return lines;
}

/**
 * The module's own doc run: the contiguous `///` block that opens the file,
 * before the first item, with nothing above it but blank lines and other
 * comments, and separated from the first item (a run glued straight onto
 * the first item is that item's doc, exactly as `rho doc` reads it).
 */
function fileHeaderDocRun(
  source: string,
  comments: readonly CommentToken[],
  firstItemStart: number | undefined,
): string[] | undefined {
  let candidate: number | undefined = undefined;
  for (let i = 0; i < comments.length; i++) {
    const comment = comments[i]!;
    if (firstItemStart !== undefined && comment.start >= firstItemStart) break;
    if (isDocComment(comment)) {
      candidate = i;
      break;
    }
  }
  if (candidate === undefined) return undefined;
  const lines = [docCommentText(comments[candidate]!)];
  let last = candidate;
  for (let i = candidate + 1; i < comments.length; i++) {
    const comment = comments[i]!;
    if (!isDocComment(comment) || !isNextLine(source, comments[i - 1]!.end, comment.start)) {
      break;
    }
    lines.push(docCommentText(comment));
    last = i;
  }
  if (firstItemStart !== undefined && isNextLine(source, comments[last]!.end, firstItemStart)) {
    return undefined;
  }
  return lines;
}

/** The item kinds the doc law names, as the words the messages spell. */
const DOC_ITEM_KINDS: Partial<Record<Item["kind"], string>> = {
  FnDecl: "fn",
  StructDecl: "struct",
  EnumDecl: "enum",
  TraitDecl: "trait",
  ConstDecl: "const",
};

/**
 * The doc paragraph a quick fix or `rho lint --fix` inserts above an item:
 * one `///` line naming the item, indented like it. A skeleton, not
 * documentation — the author's words replace it; the lint goes quiet the
 * moment a real paragraph sits above the item.
 */
export { missingDocSkeleton } from "./lint-rules.js";

/**
 * One lint finding at the rule table's declared severity: every emission
 * in this pass reads its severity from the rule's own row (the
 * disposition law — no emission may pick a severity of its own), so the
 * CLI's counting and the language server's publish derive from the table
 * by construction.
 */
function lintDiagnostic(
  code: string,
  message: string,
  span: { start: number; end: number },
): Diagnostic {
  const severity = lintSeverity(code);
  if (severity === "hint") return makeHint(message, span as Span, code);
  if (severity === "error") return makeError(message, span as Span, code);
  return makeWarning(message, span as Span, code);
}

/** A warning carrying mechanical edits, the shape `--fix` and the LSP read. */
function warningWithFix(
  message: string,
  span: { start: number; end: number },
  code: string,
  edits: Array<{ start: number; end: number; text: string }>,
): Diagnostic {
  return { ...lintDiagnostic(code, message, span), fix: { edits } };
}

/** Attach the structured quick-fix payload (`data`) to a built diagnostic. */
function withData(diag: Diagnostic, data: NonNullable<Diagnostic["data"]>): Diagnostic {
  diag.data = data;
  return diag;
}

/** The doc-coverage lints over one module: W0208 per undocumented pub item, W0209 for a profiled unit. */
function missingDocLints(input: LintModuleInput): Diagnostic[] {
  const { source, module, base } = input;
  // The module arrives in the driver's composite coordinates (its spans
  // shifted by `base`), but every comment run and every source slice this
  // pass reads lives in the file's own coordinates — a merged item's NAME
  // is the rewritten `module.name`, so the written spelling comes from the
  // name span's slice, and the doc-run walk anchors on the de-shifted
  // declaration start. Diagnostics and fix edits carry composite offsets.
  const comments = scanComments(source);
  const out: Diagnostic[] = [];

  for (const item of module.items) {
    const kind = DOC_ITEM_KINDS[item.kind];
    if (kind === undefined) continue;
    if (!(item as { isPub?: boolean }).isPub) continue;
    const nameSpan = (item as { nameSpan: { start: number; end: number } }).nameSpan;
    const name = source.slice(nameSpan.start - base, nameSpan.end - base);
    if (name === "" || name === "<error>") continue;
    const run = attachedDocRun(source, comments, item.span.start - base);
    const summary = run === undefined ? "" : parseDocSections(run.join("\n")).summary;
    if (summary !== "") continue;
    // The insertion point: the item line's own indentation, so the skeleton
    // sits exactly where the author's paragraph would.
    const itemStart = item.span.start - base;
    const lineStart = source.lastIndexOf("\n", Math.max(0, itemStart - 1)) + 1;
    const indent = source.slice(lineStart, itemStart).match(/^[ \t]*/)?.[0] ?? "";
    const editStart = lineStart + base;
    out.push(
      withData(
        warningWithFix(
          `'${name}' carries no doc paragraph — every pub ${kind} carries a /// paragraph directly above it (write one above 'pub ${kind} ${name}'; the LSP's quick fix inserts the skeleton)`,
          nameSpan,
          MISSING_DOC_LINT_CODE,
          [{ start: editStart, end: editStart, text: missingDocSkeleton(kind, name, indent) }],
        ),
        { fix: MISSING_DOC_FIX_FAMILY!, name, kind },
      ),
    );
  }

  if (input.isTopLevelProfiledUnit) {
    const firstItem = module.items[0];
    const header = fileHeaderDocRun(source, comments, firstItem === undefined ? undefined : firstItem.span.start - base);
    const hasExample =
      header !== undefined &&
      docExampleBlocks(header.join("\n")).some((block) => isRhoDocBlock(block));
    if (!hasExample) {
      // The message names the UNIT: a directory module's entry spells
      // `mod.rho`, and the unit's name is the segment above it.
      const unitStem = stemOf(input.path) === "mod" ? input.path.split(/[\\/]/).slice(-2, -1)[0] ?? "mod" : stemOf(input.path);
      out.push(
        lintDiagnostic(
          MISSING_MODULE_EXAMPLE_LINT_CODE,
          `std-profile unit '${unitStem}' documents no example — a std-profile unit's header /// run carries a fenced rho example (add a '# Example' section with a \`\`\`rho block; the tested-examples law compiles and runs it)`,
          { start: base, end: base },
        ),
      );
    }
  }

  return out;
}

/** A display path's file stem without directories (`std/hex.rho` -> `hex`). */
function stemOf(path: string): string {
  const stripped = path.split(/[\\/]/).pop() ?? path;
  const dot = stripped.lastIndexOf(".");
  return dot > 0 ? stripped.slice(0, dot) : stripped;
}

// ---------------------------------------------------------------------------
// The manual-index-loop lint (W0210)
// ---------------------------------------------------------------------------

/**
 * What the body walk learned about one candidate loop. Every fact is a fact
 * about the text, not a style judgement: a fact set to true means the
 * mechanical rewrite would change behavior or lose words, so the lint
 * reports without a fix.
 */
interface BodyFacts {
  /** At least one `E[i]` read sits in the body (the shape's signature). */
  indexesSequence: boolean;
  /** The body binds or shadows the counter again. */
  counterRebound: boolean;
  /** The body writes the counter anywhere but the trailing `i += 1`. */
  counterWritten: boolean;
  /** A bare `continue` targets this loop (a `for` steps where the `while` skipped). */
  continueTargetsLoop: boolean;
  /** The body touches a member of the sequence (a call or field through it). */
  sequenceMemberTouched: boolean;
  /** The body assigns the sequence binding itself. */
  sequenceWritten: boolean;
  /**
   * The body calls code, builds a closure, defers work, or writes through
   * an index. Any of these may mutate the sequence through an alias, run a
   * user-defined `Index.set`, or capture the counter; none is a plain walk.
   */
  opaqueEffect: boolean;
}

function freshFacts(): BodyFacts {
  return {
    indexesSequence: false,
    counterRebound: false,
    counterWritten: false,
    continueTargetsLoop: false,
    sequenceMemberTouched: false,
    sequenceWritten: false,
    opaqueEffect: false,
  };
}

/**
 * The built-in sequences whose `.len()` and `seq[i]` are compiler
 * operations. A `string` is not one: the language refuses `s[i]` (walk
 * characters with `for..in`, read one with `charAt`), so no manual loop
 * shape can stand over a string.
 */
function isBuiltinIndexSequence(type: RhoType | undefined): boolean {
  if (type === undefined) return false;
  return type.kind === "array" || type.kind === "bytes";
}

/**
 * The manual-index-loop lint over one module: every
 * `let mut i = 0; while i < E.len() { ... E[i] ...; i += 1 }` shape in every
 * statement block, as a report-only W0210 hint at the rule table's declared
 * severity. The checker's types must say the sequence is a compiler-owned
 * `Array`, `Bytes` or `string`: a user-defined `len` or `Index.get`/`set`
 * is code with effects this pass cannot bound, so it stays silent.
 *
 * The diagnostic never attaches a fix — `rho lint --fix` has nothing to
 * apply. Even on a built-in sequence, a range evaluates its bound once
 * before the loop while the `while` re-evaluates `E.len()` every iteration,
 * and arrays are references; the facts below keep the walks that could
 * change the length out of the lint entirely, and the editor's opt-in
 * conversion (see `rangeLoopConversionEdits`) re-derives the same proof
 * over the current buffer before it offers anything.
 *
 * It reports only the plain local walk. A loop whose counter is
 * written elsewhere, continued, read after the loop, rebound or captured,
 * whose sequence is touched by name, or whose body calls code, writes an
 * element or defers work is how the language spells a walk with extra
 * behavior, not a mistake; the lint stays silent rather than demand a
 * suppression file or steer the reader into a different program. There is
 * no inline directive, no suppression file and no baseline: a hint never
 * fails `rho lint`, so a deliberate plain walk needs no acknowledgement to
 * keep the tree green.
 */
function manualIndexLoopLints(input: LintModuleInput): Diagnostic[] {
  const { module } = input;
  const out: Diagnostic[] = [];
  const visit = (block: BlockExpr): void => {
    for (let k = 1; k < block.stmts.length; k++) {
      const prev = block.stmts[k - 1]!;
      const loop = block.stmts[k]!;
      if (prev.kind !== "LetStmt" || loop.kind !== "WhileStmt") continue;
      const hit = matchIndexLoop(prev, loop, block, k, input.types);
      if (hit !== undefined) out.push(hit);
    }
  };
  scanModuleBlocks(module.items, visit);
  return out;
}

/** Visit every statement block of a module's items. */
function scanModuleBlocks(items: Item[], visit: (block: BlockExpr) => void): void {
  for (const item of items) {
    if (item.kind === "FnDecl") walkBlockBlocks(item.body, visit);
    else if (item.kind === "ImplDecl" || item.kind === "ExtDecl") {
      for (const method of item.methods) walkBlockBlocks(method.body, visit);
    } else if (item.kind === "ConstDecl") {
      walkExprBlocks(item.init, visit);
    }
  }
}

/** Visit `block` and every block nested in it. */
function walkBlockBlocks(block: BlockExpr, visit: (block: BlockExpr) => void): void {
  visit(block);
  for (const stmt of block.stmts) walkStmtBlocks(stmt, visit);
  if (block.tail !== undefined) walkExprBlocks(block.tail, visit);
}

/** Visit every block nested in one statement. */
function walkStmtBlocks(stmt: Stmt, visit: (block: BlockExpr) => void): void {
  switch (stmt.kind) {
    case "LetStmt":
      walkExprBlocks(stmt.init, visit);
      // The early-exit binding: its else block is part of the statement.
      if (stmt.elseBlock !== undefined) walkExprBlocks(stmt.elseBlock, visit);
      return;
    case "AssignStmt":
      if (stmt.target.kind === "FieldTarget") walkExprBlocks(stmt.target.object, visit);
      if (stmt.target.kind === "IndexTarget") {
        walkExprBlocks(stmt.target.object, visit);
        for (const idx of stmt.target.indices) walkExprBlocks(idx, visit);
      }
      walkExprBlocks(stmt.value, visit);
      return;
    case "WhileStmt":
      walkExprBlocks(stmt.cond, visit);
      walkBlockBlocks(stmt.body, visit);
      return;
    case "ForStmt":
      if (stmt.iterable.kind === "range") {
        if (stmt.iterable.start !== undefined) walkExprBlocks(stmt.iterable.start, visit);
        if (stmt.iterable.end !== undefined) walkExprBlocks(stmt.iterable.end, visit);
      } else {
        walkExprBlocks(stmt.iterable.expr, visit);
      }
      walkBlockBlocks(stmt.body, visit);
      return;
    case "ReturnStmt":
      if (stmt.value !== undefined) walkExprBlocks(stmt.value, visit);
      return;
    case "DeferStmt":
      walkStmtBlocks(stmt.stmt, visit);
      return;
    case "ExprStmt":
      walkExprBlocks(stmt.expr, visit);
      return;
    default:
      return; // BreakStmt / ContinueStmt carry no blocks
  }
}

/** Visit every block nested in one expression. */
function walkExprBlocks(expr: Expr, visit: (block: BlockExpr) => void): void {
  switch (expr.kind) {
    case "UnaryExpr":
      walkExprBlocks(expr.operand, visit);
      return;
    case "BinaryExpr":
      walkExprBlocks(expr.left, visit);
      walkExprBlocks(expr.right, visit);
      return;
    case "CallExpr":
      walkExprBlocks(expr.callee, visit);
      for (const arg of expr.args) walkExprBlocks(arg, visit);
      return;
    case "FieldExpr":
      walkExprBlocks(expr.object, visit);
      return;
    case "IndexExpr":
      walkExprBlocks(expr.object, visit);
      for (const idx of expr.indices) walkExprBlocks(idx, visit);
      return;
    case "SliceExpr":
      walkExprBlocks(expr.object, visit);
      if (expr.start !== undefined) walkExprBlocks(expr.start, visit);
      if (expr.end !== undefined) walkExprBlocks(expr.end, visit);
      return;
    case "RangeExpr":
      if (expr.start !== undefined) walkExprBlocks(expr.start, visit);
      if (expr.end !== undefined) walkExprBlocks(expr.end, visit);
      return;
    case "TryExpr":
      walkExprBlocks(expr.expr, visit);
      return;
    case "CastExpr":
      walkExprBlocks(expr.expr, visit);
      return;
    case "StructLitExpr":
      for (const field of expr.fields) walkExprBlocks(field.value, visit);
      if (expr.base !== undefined) walkExprBlocks(expr.base, visit);
      return;
    case "BlockExpr":
      walkBlockBlocks(expr, visit);
      return;
    case "LoopExpr":
      // The loop expression's body is a block like any other (the statement
      // loop's case moved here when `loop` became an expression).
      walkBlockBlocks(expr.body, visit);
      return;
    case "IfExpr":
      walkExprBlocks(expr.cond, visit);
      walkBlockBlocks(expr.thenBranch, visit);
      if (expr.elseBranch !== undefined) walkExprBlocks(expr.elseBranch, visit);
      return;
    case "MatchExpr":
      walkExprBlocks(expr.scrutinee, visit);
      for (const arm of expr.arms) walkExprBlocks(arm.body, visit);
      return;
    case "ClosureExpr":
      walkBlockBlocks(expr.body, visit);
      return;
    case "InterpStringExpr":
      for (const part of expr.parts) {
        if (part.kind === "expr") walkExprBlocks(part.expr, visit);
      }
      return;
    case "TupleExpr":
      for (const element of expr.elems) walkExprBlocks(element, visit);
      return;
    case "ArrayLitExpr":
    case "SetLitExpr":
      for (const element of expr.elems) walkExprBlocks(element, visit);
      return;
    case "MapLitExpr":
      for (const entry of expr.entries) {
        walkExprBlocks(entry.key, visit);
        walkExprBlocks(entry.value, visit);
      }
      return;
    default:
      return; // literals and ErrorExpr carry no blocks
  }
}

/** The expression chain's rooted binding name, when it roots at a bare name. */
function rootName(expr: Expr): string | undefined {
  switch (expr.kind) {
    case "IdentExpr":
      return expr.name;
    case "FieldExpr":
      return rootName(expr.object);
    case "IndexExpr":
      return rootName(expr.object);
    case "CallExpr":
      return rootName(expr.callee);
    case "SliceExpr":
      return rootName(expr.object);
    default:
      return undefined;
  }
}

/** True when the expression chain roots at the named binding. */
function rootsAt(expr: Expr, name: string): boolean {
  return rootName(expr) === name;
}

/** True when the expression names the binding bare (`i`, not `i.f` or `f(i)`). */
function isBareName(expr: Expr, name: string): boolean {
  return expr.kind === "IdentExpr" && expr.name === name;
}

/** Every name a pattern binds (ident patterns, recursively into the composites). */
function patternBinds(pattern: Pattern, into: Set<string>): void {
  switch (pattern.kind) {
    case "IdentPat":
    case "TypedBindPat":
      into.add(pattern.name);
      return;
    case "TuplePat":
      for (const elem of pattern.elems) patternBinds(elem, into);
      return;
    case "VariantPat":
      for (const field of pattern.fields) patternBinds(field, into);
      return;
    case "StructPat":
      for (const field of pattern.fields) patternBinds(field.pattern, into);
      return;
    case "OrPat":
      for (const alt of pattern.alts) patternBinds(alt, into);
      return;
    case "AtPat":
      into.add(pattern.name);
      patternBinds(pattern.pattern, into);
      return;
    case "SlicePat":
      for (const elem of pattern.prefix) patternBinds(elem, into);
      if (pattern.rest?.name !== undefined) into.add(pattern.rest.name);
      return;
    default:
      return; // wildcard, literal, range and error patterns bind nothing
  }
}

/** Every name a destructuring pattern binds (`(a, (b, c))`). */
function destructureBinds(pattern: DestructurePattern, into: Set<string>): void {
  for (const elem of pattern.elems) {
    if (elem.kind === "name") into.add(elem.name);
    else destructureBinds(elem.pattern, into);
  }
}

/** Walk one statement's shapes, gathering the candidate's body facts. */
function walkFactsStmt(
  stmt: Stmt,
  counter: string,
  seq: string,
  facts: BodyFacts,
  nested: boolean,
): void {
  switch (stmt.kind) {
    case "LetStmt": {
      walkFactsExpr(stmt.init, counter, seq, facts, nested);
      // The early-exit binding: the else block runs without the binds, so
      // it walks first; the pattern's names join the bind set after.
      if (stmt.elseBlock !== undefined) walkBlockFacts(stmt.elseBlock, counter, seq, facts, nested);
      const binds = new Set<string>();
      if (stmt.pattern !== undefined) patternBinds(stmt.pattern, binds);
      else if (stmt.destructure !== undefined) destructureBinds(stmt.destructure, binds);
      else binds.add(stmt.name);
      if (binds.has(counter)) facts.counterRebound = true;
      return;
    }
    case "AssignStmt": {
      const target = stmt.target;
      if (target.kind === "VarTarget") {
        if (target.name === counter) facts.counterWritten = true;
        if (target.name === seq) facts.sequenceWritten = true;
      } else if (target.kind === "FieldTarget") {
        if (rootsAt(target.object, seq)) facts.sequenceMemberTouched = true;
        if (rootsAt(target.object, counter)) facts.counterWritten = true;
        walkFactsExpr(target.object, counter, seq, facts, nested);
      } else {
        // A write through an index may dispatch to a user-defined
        // `Index.set`, whose effects the syntax cannot bound. A write
        // through the counter is also a second counter write.
        if (rootsAt(target.object, counter)) facts.counterWritten = true;
        facts.opaqueEffect = true;
        walkFactsExpr(target.object, counter, seq, facts, nested);
        for (const idx of target.indices) walkFactsExpr(idx, counter, seq, facts, nested);
      }
      walkFactsExpr(stmt.value, counter, seq, facts, nested);
      return;
    }
    case "WhileStmt": {
      walkFactsExpr(stmt.cond, counter, seq, facts, nested);
      if (stmt.letPattern !== undefined) {
        const binds = new Set<string>();
        patternBinds(stmt.letPattern, binds);
        if (binds.has(counter)) facts.counterRebound = true;
      }
      // A nested loop owns every `continue` inside it; the walk below runs
      // `nested`, so only continues at this loop's own level flag the fact.
      walkBlockFacts(stmt.body, counter, seq, facts, true);
      return;
    }
    case "ForStmt": {
      if (stmt.iterable.kind === "range") {
        if (stmt.iterable.start !== undefined) walkFactsExpr(stmt.iterable.start, counter, seq, facts, nested);
        if (stmt.iterable.end !== undefined) walkFactsExpr(stmt.iterable.end, counter, seq, facts, nested);
      } else {
        walkFactsExpr(stmt.iterable.expr, counter, seq, facts, nested);
      }
      const binds = new Set<string>([stmt.name]);
      if (stmt.indexName !== undefined) binds.add(stmt.indexName);
      if (stmt.destructure !== undefined) destructureBinds(stmt.destructure, binds);
      if (binds.has(counter)) facts.counterRebound = true;
      walkBlockFacts(stmt.body, counter, seq, facts, true);
      return;
    }
    case "ReturnStmt":
      if (stmt.value !== undefined) walkFactsExpr(stmt.value, counter, seq, facts, nested);
      return;
    case "DeferStmt":
      facts.opaqueEffect = true;
      walkFactsStmt(stmt.stmt, counter, seq, facts, nested);
      return;
    case "ExprStmt":
      walkFactsExpr(stmt.expr, counter, seq, facts, nested);
      return;
    default:
      return; // BreakStmt / ContinueStmt: the block walk flags continues
  }
}

/** Walk a block's statements and tail, flagging bare continues at this level. */
function walkBlockFacts(
  block: BlockExpr,
  counter: string,
  seq: string,
  facts: BodyFacts,
  nested: boolean,
): void {
  for (const stmt of block.stmts) {
    if (stmt.kind === "ContinueStmt" && !nested && stmt.label === undefined) {
      facts.continueTargetsLoop = true;
    }
    walkFactsStmt(stmt, counter, seq, facts, nested);
  }
  if (block.tail !== undefined) walkFactsExpr(block.tail, counter, seq, facts, nested);
}

/** Walk one expression's shapes, gathering the candidate's body facts. */
function walkFactsExpr(
  expr: Expr,
  counter: string,
  seq: string,
  facts: BodyFacts,
  nested: boolean,
): void {
  if (
    expr.kind === "IndexExpr" &&
    expr.indices.length === 1 &&
    isBareName(expr.object, seq) &&
    isBareName(expr.indices[0]!, counter)
  ) {
    // The shape's signature: the sequence read by the counter. Its pieces
    // are plain names, so nothing deeper to walk.
    facts.indexesSequence = true;
    return;
  }
  switch (expr.kind) {
    case "IdentExpr":
    case "PathExpr":
      return;
    case "UnaryExpr":
      walkFactsExpr(expr.operand, counter, seq, facts, nested);
      return;
    case "BinaryExpr":
      walkFactsExpr(expr.left, counter, seq, facts, nested);
      walkFactsExpr(expr.right, counter, seq, facts, nested);
      return;
    case "CallExpr":
      facts.opaqueEffect = true;
      if (rootsAt(expr, seq)) facts.sequenceMemberTouched = true;
      if (rootsAt(expr, counter)) facts.counterWritten = true;
      walkFactsExpr(expr.callee, counter, seq, facts, nested);
      for (const arg of expr.args) walkFactsExpr(arg, counter, seq, facts, nested);
      return;
    case "FieldExpr":
      if (rootsAt(expr, seq)) facts.sequenceMemberTouched = true;
      if (rootsAt(expr, counter)) facts.counterWritten = true;
      walkFactsExpr(expr.object, counter, seq, facts, nested);
      return;
    case "IndexExpr":
      walkFactsExpr(expr.object, counter, seq, facts, nested);
      for (const idx of expr.indices) walkFactsExpr(idx, counter, seq, facts, nested);
      return;
    case "SliceExpr":
      if (rootsAt(expr, seq)) facts.sequenceMemberTouched = true;
      walkFactsExpr(expr.object, counter, seq, facts, nested);
      if (expr.start !== undefined) walkFactsExpr(expr.start, counter, seq, facts, nested);
      if (expr.end !== undefined) walkFactsExpr(expr.end, counter, seq, facts, nested);
      return;
    case "RangeExpr":
      if (expr.start !== undefined) walkFactsExpr(expr.start, counter, seq, facts, nested);
      if (expr.end !== undefined) walkFactsExpr(expr.end, counter, seq, facts, nested);
      return;
    case "TryExpr":
      walkFactsExpr(expr.expr, counter, seq, facts, nested);
      return;
    case "CastExpr":
      walkFactsExpr(expr.expr, counter, seq, facts, nested);
      return;
    case "StructLitExpr":
      if (rootsAt(expr, seq)) facts.sequenceMemberTouched = true;
      for (const field of expr.fields) walkFactsExpr(field.value, counter, seq, facts, nested);
      if (expr.base !== undefined) walkFactsExpr(expr.base, counter, seq, facts, nested);
      return;
    case "BlockExpr":
      walkBlockFacts(expr, counter, seq, facts, nested);
      return;
    case "LoopExpr":
      walkBlockFacts(expr.body, counter, seq, facts, nested);
      return;
    case "IfExpr": {
      walkFactsExpr(expr.cond, counter, seq, facts, nested);
      if (expr.letPattern !== undefined) {
        const binds = new Set<string>();
        patternBinds(expr.letPattern, binds);
        if (binds.has(counter)) facts.counterRebound = true;
      }
      walkBlockFacts(expr.thenBranch, counter, seq, facts, nested);
      if (expr.elseBranch !== undefined) {
        walkFactsExpr(expr.elseBranch, counter, seq, facts, nested);
      }
      return;
    }
    case "MatchExpr": {
      walkFactsExpr(expr.scrutinee, counter, seq, facts, nested);
      for (const arm of expr.arms) {
        const binds = new Set<string>();
        patternBinds(arm.pattern, binds);
        if (binds.has(counter)) facts.counterRebound = true;
        walkFactsExpr(arm.body, counter, seq, facts, nested);
      }
      return;
    }
    case "ClosureExpr": {
      facts.opaqueEffect = true;
      if (expr.params.some((param) => param.name === counter)) facts.counterRebound = true;
      walkBlockFacts(expr.body, counter, seq, facts, nested);
      return;
    }
    case "InterpStringExpr":
      for (const part of expr.parts) {
        if (part.kind === "expr") walkFactsExpr(part.expr, counter, seq, facts, nested);
      }
      return;
    case "TupleExpr":
      for (const element of expr.elems) walkFactsExpr(element, counter, seq, facts, nested);
      return;
    case "ArrayLitExpr":
    case "SetLitExpr":
      for (const element of expr.elems) walkFactsExpr(element, counter, seq, facts, nested);
      return;
    case "MapLitExpr":
      for (const entry of expr.entries) {
        walkFactsExpr(entry.key, counter, seq, facts, nested);
        walkFactsExpr(entry.value, counter, seq, facts, nested);
      }
      return;
    default:
      return; // literals and ErrorExpr carry nothing to read
  }
}

/**
 * True when the counter is read or written in the statements after the loop
 * or in the block's tail — the `for` binds its variable inside the loop, so
 * a surviving reference makes the rewrite a rename the text cannot carry. A
 * rebinding of the counter stops the walk (the name there is the shadow's).
 */
function counterUsedAfter(block: BlockExpr, from: number, counter: string): boolean {
  for (let k = from; k < block.stmts.length; k++) {
    if (stmtUsesCounter(block.stmts[k]!, counter)) return true;
  }
  return block.tail !== undefined && exprUsesCounter(block.tail, counter);
}

/** True when the statement reads or writes the counter. */
function stmtUsesCounter(stmt: Stmt, counter: string): boolean {
  switch (stmt.kind) {
    case "LetStmt": {
      // The initializer runs before the binding exists, so even a
      // rebinding's initializer can still read the outer counter. Reads
      // after a rebinding name the new binding, and the walk stays
      // conservative there: a shadowed counter after the loop refuses the
      // fix like any surviving reference. The early-exit binding's else
      // block runs without the pattern's binds, so it counts the same way.
      if (stmt.elseBlock !== undefined && blockUsesCounter(stmt.elseBlock, counter)) return true;
      return exprUsesCounter(stmt.init, counter);
    }
    case "AssignStmt": {
      const target = stmt.target;
      if (target.kind === "VarTarget") {
        return target.name === counter || exprUsesCounter(stmt.value, counter);
      }
      if (target.kind === "FieldTarget") {
        return exprUsesCounter(target.object, counter) || exprUsesCounter(stmt.value, counter);
      }
      return (
        exprUsesCounter(target.object, counter) ||
        target.indices.some((idx) => exprUsesCounter(idx, counter)) ||
        exprUsesCounter(stmt.value, counter)
      );
    }
    case "WhileStmt": {
      if (stmt.letPattern === undefined && exprUsesCounter(stmt.cond, counter)) return true;
      const binds = new Set<string>();
      if (stmt.letPattern !== undefined) patternBinds(stmt.letPattern, binds);
      if (binds.has(counter)) return false; // rebound: the body's name is the shadow's
      return blockUsesCounter(stmt.body, counter);
    }
    case "ForStmt": {
      const pieces =
        stmt.iterable.kind === "range"
          ? [stmt.iterable.start, stmt.iterable.end].filter((e) => e !== undefined)
          : [stmt.iterable.expr];
      if (pieces.some((expr) => exprUsesCounter(expr, counter))) return true;
      const binds = new Set<string>([stmt.name]);
      if (stmt.indexName !== undefined) binds.add(stmt.indexName);
      if (stmt.destructure !== undefined) destructureBinds(stmt.destructure, binds);
      if (binds.has(counter)) return false;
      return blockUsesCounter(stmt.body, counter);
    }
    case "ReturnStmt":
      return stmt.value !== undefined && exprUsesCounter(stmt.value, counter);
    case "DeferStmt":
      return stmtUsesCounter(stmt.stmt, counter);
    case "ExprStmt":
      return exprUsesCounter(stmt.expr, counter);
    default:
      return false; // BreakStmt / ContinueStmt name no counter
  }
}

/** True when the expression reads the counter (bare or through a chain). */
function exprUsesCounter(expr: Expr, counter: string): boolean {
  switch (expr.kind) {
    case "IdentExpr":
      return expr.name === counter;
    case "UnaryExpr":
      return exprUsesCounter(expr.operand, counter);
    case "BinaryExpr":
      return exprUsesCounter(expr.left, counter) || exprUsesCounter(expr.right, counter);
    case "CallExpr":
      return (
        exprUsesCounter(expr.callee, counter) ||
        expr.args.some((arg) => exprUsesCounter(arg, counter))
      );
    case "FieldExpr":
      return exprUsesCounter(expr.object, counter);
    case "IndexExpr":
      return (
        exprUsesCounter(expr.object, counter) ||
        expr.indices.some((idx) => exprUsesCounter(idx, counter))
      );
    case "SliceExpr":
      return (
        exprUsesCounter(expr.object, counter) ||
        (expr.start !== undefined && exprUsesCounter(expr.start, counter)) ||
        (expr.end !== undefined && exprUsesCounter(expr.end, counter))
      );
    case "RangeExpr":
      return (
        (expr.start !== undefined && exprUsesCounter(expr.start, counter)) ||
        (expr.end !== undefined && exprUsesCounter(expr.end, counter))
      );
    case "TryExpr":
      return exprUsesCounter(expr.expr, counter);
    case "CastExpr":
      return exprUsesCounter(expr.expr, counter);
    case "StructLitExpr":
      return (
        expr.fields.some((field) => exprUsesCounter(field.value, counter)) ||
        (expr.base !== undefined && exprUsesCounter(expr.base, counter))
      );
    case "BlockExpr":
      return blockUsesCounter(expr, counter);
    case "LoopExpr":
      return blockUsesCounter(expr.body, counter);
    case "IfExpr":
      return (
        exprUsesCounter(expr.cond, counter) ||
        blockUsesCounter(expr.thenBranch, counter) ||
        (expr.elseBranch !== undefined && exprUsesCounter(expr.elseBranch, counter))
      );
    case "MatchExpr":
      return (
        exprUsesCounter(expr.scrutinee, counter) ||
        expr.arms.some((arm) => {
          const binds = new Set<string>();
          patternBinds(arm.pattern, binds);
          if (binds.has(counter)) return false;
          return exprUsesCounter(arm.body, counter);
        })
      );
    case "ClosureExpr":
      if (expr.params.some((param) => param.name === counter)) return false;
      return blockUsesCounter(expr.body, counter);
    case "InterpStringExpr":
      return expr.parts.some(
        (part) => part.kind === "expr" && exprUsesCounter(part.expr, counter),
      );
    case "TupleExpr":
      return expr.elems.some((element) => exprUsesCounter(element, counter));
    case "ArrayLitExpr":
    case "SetLitExpr":
      return expr.elems.some((element) => exprUsesCounter(element, counter));
    case "MapLitExpr":
      return expr.entries.some(
        (entry) => exprUsesCounter(entry.key, counter) || exprUsesCounter(entry.value, counter),
      );
    default:
      return false;
  }
}

/** True when the block reads the counter in any statement or its tail. */
function blockUsesCounter(block: BlockExpr, counter: string): boolean {
  for (const stmt of block.stmts) {
    if (stmtUsesCounter(stmt, counter)) return true;
  }
  return block.tail !== undefined && exprUsesCounter(block.tail, counter);
}

/** One matched manual-index-loop candidate that passed the strict plain-walk proof. */
interface IndexLoopHit {
  /** The counter's `let mut i = 0;` statement (the diagnostic's anchor). */
  letStmt: Extract<Stmt, { kind: "LetStmt" }>;
  /** The `while` statement following it. */
  loop: Extract<Stmt, { kind: "WhileStmt" }>;
  /** The condition's `<` right side — the `seq.len()` call whose end ends the header. */
  cond: Extract<Expr, { kind: "BinaryExpr" }>;
  /** The counter's name (`i`). */
  counter: string;
  /** The walked sequence's name (`xs`). */
  seq: string;
  /** The trailing `i += 1;` statement (the shape's step; always present on a hit). */
  increment: Extract<Stmt, { kind: "AssignStmt" }>;
}

/**
 * Match one let+while pair against the strict plain-walk proof: the shape
 * (`let mut i = 0; while i < seq.len() { ... seq[i] ...; i += 1 }`), the
 * checker-resolved built-in sequence (so `.len()` and `seq[i]` are
 * compiler operations, not a user-defined `len` or `Index`), and a body
 * whose only behavior is the indexed read — no call, closure, deferred
 * statement, index write or other alias escape that could change the
 * length; the counter not written elsewhere, rebound, captured or read
 * after the loop; and no `continue` targeting the loop (the `while` form's
 * `continue` skips the step, the `for` form's advances).
 *
 * Under this proof the loop IS a plain local walk: its length cannot move
 * during the body, so a range that evaluates `seq.len()` once walks the
 * same elements with the same counter values. Both the lint (the finding
 * exists) and the opt-in conversion (the edit is honest) read this one
 * predicate — the two can never disagree about what is provable.
 */
function matchIndexLoopHit(
  letStmt: Extract<Stmt, { kind: "LetStmt" }>,
  loop: Extract<Stmt, { kind: "WhileStmt" }>,
  block: BlockExpr,
  loopAt: number,
  types: ReadonlyMap<Expr, RhoType> | undefined,
): IndexLoopHit | undefined {
  if (
    letStmt.isMut !== true ||
    letStmt.destructure !== undefined ||
    letStmt.pattern !== undefined ||
    letStmt.deferred === true
  ) {
    return undefined;
  }
  const counter = letStmt.name;
  if (counter === "_" || counter === "<error>") return undefined;
  const init = letStmt.init;
  if (init.kind !== "IntLitExpr" || init.raw !== "0") return undefined;
  if (loop.label !== undefined || loop.letPattern !== undefined) return undefined;
  const cond = loop.cond;
  if (cond.kind !== "BinaryExpr" || cond.op !== "<") return undefined;
  if (!isBareName(cond.left, counter)) return undefined;
  const lenCall = cond.right;
  if (
    lenCall.kind !== "CallExpr" ||
    lenCall.args.length !== 0 ||
    lenCall.callee.kind !== "FieldExpr" ||
    lenCall.callee.field !== "len" ||
    lenCall.callee.object.kind !== "IdentExpr"
  ) {
    return undefined;
  }
  const seq = lenCall.callee.object.name;
  if (seq === counter || seq === "_") return undefined;
  // Only a compiler-owned sequence qualifies. A user-defined `len` is a
  // method call and a user-defined `Index` dispatches `seq[i]` to its
  // `get`; either may do more than read. The syntax alone cannot tell, so
  // the checker's answer is required and an unknown type stays silent.
  if (!isBuiltinIndexSequence(types?.get(lenCall.callee.object))) return undefined;

  const facts = freshFacts();
  const body = loop.body;
  const last = body.stmts[body.stmts.length - 1];
  const increment =
    last !== undefined &&
    last.kind === "AssignStmt" &&
    last.target.kind === "VarTarget" &&
    last.target.name === counter &&
    last.op === "+=" &&
    last.value.kind === "IntLitExpr" &&
    last.value.raw === "1"
      ? last
      : undefined;
  // The facts walk skips the trailing increment's own write: the shape
  // allows exactly that one, as the body's last statement.
  const inner = increment !== undefined ? body.stmts.slice(0, -1) : body.stmts;
  for (const stmt of inner) {
    if (stmt.kind === "ContinueStmt" && stmt.label === undefined) {
      facts.continueTargetsLoop = true;
    }
    walkFactsStmt(stmt, counter, seq, facts, false);
  }
  if (body.tail !== undefined) walkFactsExpr(body.tail, counter, seq, facts, false);
  if (!facts.indexesSequence) return undefined; // no `seq[counter]` in the body: a bare counting loop is not the shape

  // Only the plain local walk is a hit. Every fact below marks a loop that
  // does more than pace the sequence read: silence is the verdict, not a
  // warning to be kept in an allowlist or a rewrite to be forced.
  const hasHazard =
    increment === undefined ||
    facts.counterRebound ||
    facts.counterWritten ||
    facts.continueTargetsLoop ||
    facts.sequenceMemberTouched ||
    facts.sequenceWritten ||
    facts.opaqueEffect ||
    counterUsedAfter(block, loopAt + 1, counter);
  if (hasHazard) return undefined;
  return { letStmt, loop, cond, counter, seq, increment };
}

/**
 * Match one let+while pair as the manual index loop and build its
 * report-only hint diagnostic. The strict proof (see `matchIndexLoopHit`)
 * holds on a hit; the diagnostic carries no fix — the conversion is the
 * editor's opt-in action (`rangeLoopConversionEdits`), never a batch
 * rewrite.
 */
function matchIndexLoop(
  letStmt: Extract<Stmt, { kind: "LetStmt" }>,
  loop: Extract<Stmt, { kind: "WhileStmt" }>,
  block: BlockExpr,
  loopAt: number,
  types: ReadonlyMap<Expr, RhoType> | undefined,
): Diagnostic | undefined {
  const hit = matchIndexLoopHit(letStmt, loop, block, loopAt, types);
  if (hit === undefined) return undefined;
  const shape = `'let mut ${hit.counter} = 0; while ${hit.counter} < ${hit.seq}.len() { ... ${hit.seq}[${hit.counter}] ...; ${hit.counter} += 1 }'`;
  const message =
    `'${hit.counter}' paces the loop by hand — ${shape} is the manual index loop` +
    ` (consider 'for ${hit.counter} in 0..${hit.seq}.len()' only after checking that the sequence length, ` +
    `the counter's lifetime and the indexed reads keep their meaning; 'rho lint --fix' does not rewrite it)`;
  return lintDiagnostic(MANUAL_INDEX_LOOP_LINT_CODE, message, letStmt.span);
}

/**
 * The opt-in range-loop conversion's edits over one let+while pair whose
 * diagnostic the lint raised: `anchor` (a composite offset naming the
 * counter declaration's span start) locates the pair the diagnostic came
 * from; the strict proof is re-derived over the current module — a stale
 * diagnostic over an edited buffer finds no hit and converts nothing.
 * Returns the three edits (delete the counter's line, rewrite the header,
 * delete the step's line) with their text replaced, or undefined when the
 * proof fails or a rewritten region would take a comment with it (the
 * formatter's never-lose-a-comment law). The edits carry composite
 * offsets; the lint command never applies them (the rule table declares
 * the fix editor-only).
 */
export interface RangeLoopConversion {
  /** The three edits, in composite offsets. */
  edits: Array<{ start: number; end: number; text: string }>;
  /** The rewritten loop's spelling (`for i in 0..xs.len()`), for the action's title. */
  spelling: string;
}

export function rangeLoopConversionEdits(
  source: string,
  module: Module,
  base: number,
  types: ReadonlyMap<Expr, RhoType> | undefined,
  anchor: number,
): RangeLoopConversion | undefined {
  let hit: IndexLoopHit | undefined;
  const visit = (block: BlockExpr): void => {
    if (hit !== undefined) return;
    for (let k = 1; k < block.stmts.length; k++) {
      const prev = block.stmts[k - 1]!;
      const loop = block.stmts[k]!;
      if (prev.kind !== "LetStmt" || loop.kind !== "WhileStmt") continue;
      if (prev.span.start !== anchor) continue;
      hit = matchIndexLoopHit(prev, loop, block, k, types);
      if (hit !== undefined) return;
    }
  };
  scanModuleBlocks(module.items, visit);
  if (hit === undefined) return undefined;
  const { letStmt, loop, cond, counter, seq, increment } = hit;

  // The three regions, in file-local offsets: the counter's whole line, the
  // header text, the step's whole line. A comment inside any of them would
  // be deleted or overwritten text — the conversion refuses (the hint
  // stays; the author re-spells the loop by hand around their words).
  const lineStart = (offset: number): number => source.lastIndexOf("\n", Math.max(0, offset - 1)) + 1;
  const lineEnd = (offset: number): number => {
    const nl = source.indexOf("\n", offset);
    return nl === -1 ? source.length : nl;
  };
  const letStart = letStmt.span.start - base;
  const letLineStart = lineStart(letStart);
  const letLineEnd = lineEnd(letStmt.span.end - base);
  const headerStart = loop.span.start - base;
  const headerEnd = cond.span.end - base;
  const stepStart = increment.span.start - base;
  const stepLineStart = lineStart(stepStart);
  const stepLineEnd = lineEnd(increment.span.end - base);
  // A whole-line deletion assumes the line carries only that statement: a
  // one-line loop (`let mut i = 0; while ... { ... }` on one physical line)
  // would lose its neighbors, so the conversion refuses unless the rest of
  // each line is plain whitespace.
  if (source.slice(letStmt.span.end - base, letLineEnd).trim() !== "") return undefined;
  if (source.slice(increment.span.end - base, stepLineEnd).trim() !== "") return undefined;

  const comments = scanComments(source);
  const deleted = [
    { start: letLineStart, end: letLineEnd },
    { start: headerStart, end: headerEnd },
    { start: stepLineStart, end: stepLineEnd },
  ];
  for (const comment of comments) {
    for (const region of deleted) {
      if (comment.start < region.end && comment.end > region.start) return undefined;
    }
  }
  // The header text must really spell the shape's `while` — a synthetic or
  // exotic span converts nothing.
  if (!/^while\b/.test(source.slice(headerStart, headerStart + 5))) return undefined;

  const spelling = `for ${counter} in 0..${seq}.len()`;
  const newlineOrNothing = (end: number): number => (end < source.length && source[end] === "\n" ? 1 : 0);
  return {
    edits: [
      // The counter's whole line (its indentation rode lineStart; the
      // newline goes with it, so no blank line is left behind).
      { start: letLineStart + base, end: letLineEnd + newlineOrNothing(letLineEnd) + base, text: "" },
      { start: loop.span.start, end: cond.span.end, text: spelling },
      { start: stepLineStart + base, end: stepLineEnd + newlineOrNothing(stepLineEnd) + base, text: "" },
    ],
    spelling,
  };
}
