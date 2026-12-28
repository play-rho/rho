/**
 * Deterministic source code formatter for rho.
 * 2-space indentation, clean spacing around operators/braces/items, idempotent.
 *
 * Comments are never dropped. Own-line comments stay attached above the
 * statement, item, field, variant or match arm that follows them; same-line
 * comments stay on the line they annotate. A comment the formatter cannot
 * place without moving it (for example inside an expression or a declaration
 * header) makes the whole source come back unchanged, reported through
 * `formatResult`.
 *
 * Lines longer than the print width (100 columns) break at the argument
 * lists of calls and declaration headers, at collection and struct
 * literals, and at the top-level operators of binary chains, whose
 * operators stay at the end of their line. Children of a broken form come
 * out one indent unit deeper with the trailing commas every other
 * multi-line container uses. A line whose overflow no break point can
 * shorten — a long string literal, a long import path, a bare identifier —
 * keeps its one-line form. A run of imports — consecutive `import` items
 * separated by nothing but whitespace and comments — is one canonical
 * block: sorted by the import path as written, with no empty lines
 * inside, each comment keeping the import it describes (see
 * `printImportRun`). Everything is still comment-gated: a comment the
 * printer cannot place leaves the source untouched.
 *
 * Zero Node-only dependencies for browser compatibility.
 */

import {
  AssignTarget,
  Attribute,
  BinaryOp,
  BlockExpr,
  DestructureElem,
  DestructurePattern,
  ConstDecl,
  ConstParamDecl,
  EnumDecl,
  ExternDecl,
  Expr,
  ExtDecl,
  FnDecl,
  IfExpr,
  ImplDecl,
  ImportDecl,
  LetStmt,
  Item,
  MatchExpr,
  Module,
  Param,
  Pattern,
  Stmt,
  StructDecl,
  StructPatField,
  TraitDecl,
  TypeExpr,
  TypeParamBound, ExternTypeDecl } from "./ast.js";
import { scanComments, tokenize, type CommentToken, type Token } from "./lexer.js";
import { parse } from "./parser.js";
import { Diagnostic, Span } from "./span.js";
import { displayTypeName as displayName } from "./types.js";

/**
 * The range operator's formatter precedence: `..` and `..=` bind looser than
 * every binary row (the record's precedence law), so the constant 0 keeps a
 * range operand of any operator parenthesized on print (`(0..5) * 2`) while
 * the range's own endpoints — parsed at the loosest level — print bare
 * (`0..n - 1` re-parses as `0..(n - 1)`, the same program).
 */
const RANGE_PREC = 0;

/** Mirrors BINARY_PRECEDENCE in the parser; higher binds tighter. */
const PRECEDENCE: Record<BinaryOp, number> = {
  "||": 1,
  "&&": 2,
  "==": 3,
  "!=": 3,
  "<": 4,
  "<=": 4,
  ">": 4,
  ">=": 4,
  "|": 5,
  "^": 6,
  "&": 7,
  "<<": 8,
  ">>": 8,
  "+": 9,
  "-": 9,
  "*": 10,
  "/": 10,
  "%": 10,
};

/** State threaded through the printer so comments land next to their code. */
interface FormatContext {
  source: string;
  tokens: Token[];
  comments: CommentToken[];
  /** Index of the first comment that has not been printed yet. */
  next: number;
  /**
   * `fmtW`'s memo. The printer's flat-then-retry shape renders a whole
   * statement subtree once to measure its first line and again when the
   * width law breaks the line, so a block-like statement nested k levels
   * past the width costs 2^(k - the depth where the break starts) renders
   * of the innermost text. The memo keys a call by every one of its inputs
   * — node identity, the four layout arguments, and the comment cursor at
   * entry (the cursor fully determines comment placement) — and stores the
   * exit cursor beside the text, so a replayed subproblem returns the same
   * string and leaves the cursor exactly where the original call left it.
   */
  fmtIds: WeakMap<object, number>;
  fmtIdSeq: number;
  fmtMemo: Map<string, { text: string; next: number }>;
}

/** Something the printer puts on its own line inside a container. */
interface Printable {
  span: Span;
  print: (level: number) => string;
}

export interface FormatResult {
  /** The formatted text. Equal to the input when nothing was reformatted. */
  text: string;
  /** True when `text` differs from the input. */
  changed: boolean;
  /** Parse errors. Non-empty means the input was left untouched. */
  diagnostics: Diagnostic[];
  /**
   * Comments that cannot be printed without moving them. When non-zero the
   * input is returned untouched so that no comment is ever lost.
   */
  unplacedComments: number;
}

/** Escapes a string literal's body for its double-quoted spelling. */
const STRING_ESCAPES: Record<number, string> = {
  34: '\\"',
  92: "\\\\",
  10: "\\n",
  13: "\\r",
  9: "\\t",
  0: "\\0",
};

/**
 * A C0 control code point without a short escape spelling. Printing such a
 * literal as its raw byte would turn a formatted source file into binary
 * data for every tool downstream (`grep` calls the file binary, diffs show
 * `^@`), so the printer spells it instead — the general `\u{...}` form the
 * lexer accepts (spec §3 strings). Tab, newline and carriage return keep
 * their short spellings; NUL spells `\0`.
 */
function isRawControl(cp: number): boolean {
  return cp < 0x20 && cp !== 9 && cp !== 10 && cp !== 13;
}

/** The general `\u{...}` escape: lowercase hex, minimal digits, deterministic. */
function unicodeEscape(cp: number): string {
  return `\\u{${cp.toString(16)}}`;
}

function escapeString(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const cp = s.charCodeAt(i);
    const esc = STRING_ESCAPES[cp];
    if (esc !== undefined) {
      out += esc;
    } else if (cp === 36 && s.charCodeAt(i + 1) === 123) {
      // A `$` immediately before `{` must spell `\${`: the unescaped pair
      // re-lexes as an interpolation opener, so the printed literal would
      // run a different program (its `${...}` executed, not kept as text).
      // A bare `$` with no brace after it is literal text on re-lex and
      // needs no escape.
      out += "\\${";
      i++;
    } else if (isRawControl(cp)) {
      out += unicodeEscape(cp);
    } else {
      out += s[i]!;
    }
  }
  return out + '"';
}

function escapeChar(cp: number): string {
  if (cp === 39) return "'\\''";
  if (cp === 92) return "'\\\\'";
  if (cp === 10) return "'\\n'";
  if (cp === 13) return "'\\r'";
  if (cp === 9) return "'\\t'";
  if (cp === 0) return "'\\0'";
  if (isRawControl(cp)) return `'${unicodeEscape(cp)}'`;
  return `'${String.fromCodePoint(cp)}'`;
}

function ind(level: number): string {
  return "  ".repeat(level);
}

/** `ind` for an absolute column: the width-aware wrappers reason in columns. */
function pad(cols: number): string {
  return " ".repeat(cols);
}

/** The column a logical line may not run past; `rho fmt` and the editors share it. */
export const FORMAT_WIDTH = 100;

/**
 * True when the flat text holds a string or character literal longer than
 * the best placement a wrap could give it: alone on a continuation line one
 * indent unit deeper. Such a literal no break point can shorten, so the
 * line keeps its one-line form. Re-staircasing a giant encoded payload buys
 * nothing.
 */
function hasHugeLiteral(text: string, level: number): boolean {
  const limit = FORMAT_WIDTH - 2 * level - 2;
  const lit = /"(\\.|[^"\\\n])*"|'(\\.|[^'\\\n])*'/g;
  for (const m of text.matchAll(lit)) if (m[0].length > limit) return true;
  return false;
}

function makeContext(source: string): FormatContext {
  const comments: CommentToken[] = [];
  const { tokens } = tokenize(source, (comment) => {
    comments.push(comment);
  });
  return { source, tokens, comments, next: 0, fmtIds: new WeakMap(), fmtIdSeq: 0, fmtMemo: new Map() };
}

/**
 * Offsets just after the `{` and at the `}` of the braces opened at or after
 * `from` and closed before `to`. Without such a pair the range is empty.
 */
function braceRange(
  ctx: FormatContext,
  from: number,
  to: number,
): { open: number; close: number } {
  // First token that ends after `from` (tokens are ordered by offset).
  let lo = 0;
  let hi = ctx.tokens.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ctx.tokens[mid]!.span.end <= from) lo = mid + 1;
    else hi = mid;
  }

  let open = from;
  let depth = 0;
  for (let i = lo; i < ctx.tokens.length; i++) {
    const token = ctx.tokens[i]!;
    if (token.span.start >= to) break;
    if (token.kind === "LBrace") {
      if (depth === 0) open = token.span.end;
      depth++;
    } else if (token.kind === "RBrace") {
      depth--;
      if (depth === 0) return { open, close: token.span.start };
    }
  }
  return { open, close: from };
}

/** True when nothing but whitespace precedes `offset` on its line. */
function isOwnLine(ctx: FormatContext, offset: number): boolean {
  for (let i = offset - 1; i >= 0; i--) {
    const ch = ctx.source.charCodeAt(i);
    if (ch === 10) return true;
    if (ch !== 32 && ch !== 9 && ch !== 13) return false;
  }
  return true;
}

/** True when no line break separates `from` and `to`. */
function sameLine(ctx: FormatContext, from: number, to: number): boolean {
  for (let i = from; i < to; i++) {
    if (ctx.source.charCodeAt(i) === 10) return false;
  }
  return true;
}

/** True when an empty line sits between `from` and `to`. */
function hasBlankLine(ctx: FormatContext, from: number, to: number): boolean {
  return /\n[ \t\r]*\n/.test(ctx.source.slice(from, to));
}

/**
 * True when `comment` may be printed above the unit that starts at
 * `unitStart`: it lies between `floor` and the unit and nothing but
 * whitespace precedes it. Anything else is left in place so that the caller
 * reports it as unplaced.
 */
function startsCommentGroup(
  ctx: FormatContext,
  comment: CommentToken,
  floor: number,
  unitStart: number,
): boolean {
  return comment.start >= floor && comment.start < unitStart &&
    (isOwnLine(ctx, comment.start) || sameLine(ctx, floor, comment.start));
}

/**
 * Prints the comments that share the last line of a unit ending at `unitEnd`.
 * A `//` comment ends its line, so nothing can follow it.
 */
function trailingComments(ctx: FormatContext, unitEnd: number): string {
  let out = "";
  for (;;) {
    const comment = ctx.comments[ctx.next];
    if (comment === undefined || comment.start < unitEnd) break;
    if (!sameLine(ctx, unitEnd, comment.start)) break;
    out += ` ${comment.text.trimEnd()}`;
    ctx.next++;
    if (comment.text.startsWith("//")) break;
  }
  return out;
}

/**
 * Prints `units` one per line at `level + 1`, between the container offsets
 * `open` and `close`, together with the comments around them.
 * `gap` is `"blank"` when consecutive units are always separated by one empty
 * line, `"preserve"` when the author's empty lines are kept (at most one).
 */
function printUnits(
  ctx: FormatContext,
  units: Printable[],
  open: number,
  close: number,
  level: number,
  gap: "preserve" | "blank",
): string[] {
  const lines: string[] = [];
  let floor = open;

  units.forEach((unit, index) => {
    const first = ctx.comments[ctx.next];
    const groupStart =
      first !== undefined && startsCommentGroup(ctx, first, floor, unit.span.start)
        ? first.start
        : unit.span.start;
    if (index > 0 && (gap === "blank" || hasBlankLine(ctx, floor, groupStart))) {
      lines.push("");
    }

    // Leading comments, keeping the author's empty lines between them and
    // before the unit they describe.
    let leading = 0;
    for (;;) {
      const comment = ctx.comments[ctx.next];
      if (comment === undefined || !startsCommentGroup(ctx, comment, floor, unit.span.start)) {
        break;
      }
      if (leading > 0 && hasBlankLine(ctx, floor, comment.start)) lines.push("");
      lines.push(`${ind(level + 1)}${comment.text.trimEnd()}`);
      floor = comment.end;
      ctx.next++;
      leading++;
    }
    if (leading > 0 && hasBlankLine(ctx, floor, unit.span.start)) lines.push("");

    lines.push(
      `${ind(level + 1)}${unit.print(level + 1)}${trailingComments(ctx, unit.span.end)}`,
    );
    floor = unit.span.end;
  });

  // Comments left between the last unit and the closing brace.
  for (;;) {
    const comment = ctx.comments[ctx.next];
    if (comment === undefined || comment.start < floor || comment.start >= close) break;
    lines.push(`${ind(level + 1)}${comment.text.trimEnd()}`);
    floor = comment.end;
    ctx.next++;
  }

  return lines;
}

/** A `{ ... }` body printed inline when empty: `header{}` or `header{ ... }`. */
function printBraced(
  ctx: FormatContext,
  header: string,
  units: Printable[],
  searchFrom: number,
  searchTo: number,
  level: number,
  gap: "preserve" | "blank",
): string {
  const { open, close } = braceRange(ctx, searchFrom, searchTo);
  const lines = printUnits(ctx, units, open, close, level, gap);
  if (lines.length === 0) return `${header}{}`;
  return [`${header}{`, ...lines, `${ind(level)}}`].join("\n");
}

function formatTypeExpr(t: TypeExpr): string {
  switch (t.kind) {
    case "UnitType":
      return "()";
    case "NamedType":
      if (t.typeArgs.length > 0) {
        return `${displayName(t.name)}[${t.typeArgs.map(formatTypeExpr).join(", ")}]`;
      }
      return displayName(t.name);
    case "FnTypeExpr":
      // The parameter parentheses are part of the syntax: `(i32) -> i32`
      // keeps them, an empty list prints `()`.
      return `(${t.params.map(formatTypeExpr).join(", ")}) -> ${formatTypeExpr(t.ret)}`;
    case "DynTypeExpr":
      return `dyn ${displayName(t.name)}`;
    case "TupleTypeExpr":
      return `(${t.elems.map(formatTypeExpr).join(", ")})`;
    case "ArrayTypeExpr":
      // The fixed-array type prints exactly as written: element, semicolon,
      // length — one space on each side of the semicolon. A length written
      // as an associated-const projection (`[f32; T.CAP]`) prints the
      // projection back — the resolved value is the checker's, never the
      // formatter's. A length written as a constant expression (`[f64;
      // SIZE * 2]`) prints the expression back, precedence-parenthesized.
      if (t.lengthExpr !== undefined) {
        return `[${formatTypeExpr(t.elem)}; ${formatConstArgExpr(t.lengthExpr)}]`;
      }
      if (t.lengthProj !== undefined) {
        return `[${formatTypeExpr(t.elem)}; ${t.lengthProj.head}.${t.lengthProj.member}]`;
      }
      return `[${formatTypeExpr(t.elem)}; ${t.lengthText}]`;
    case "ConstArgTypeExpr":
      return formatConstArgExpr(t.expr);
    case "ErrorType":
      return "_";
  }
}

/**
 * The text of a constant expression written in a type position (`Mat[3,
 * 4]`'s `3`, `[f64; SIZE * 2]`'s `SIZE * 2`). The const-argument grammar is
 * the literals, the `const` names (bare or module-qualified), the negation
 * and the arithmetic/bitwise operators over them — every form prints from
 * its own fields, with binary operands parenthesized by the same
 * precedence rule `formatExpr` applies, so `(SIZE + 1) * 2` keeps its
 * parentheses. A comment inside such an expression has no placement unit
 * here, and the ordinary never-lose-a-comment law leaves the source
 * untouched. Anything else cannot reach the printer from a checked module
 * (the const-argument law refuses it); the recovery fallback spells that.
 */
/** The public spelling of the const-argument printer (the CLI's `rho doc` shares it). */
export function formatConstArgExpr(expr: Expr, parentPrec = 0): string {
  switch (expr.kind) {
    case "IntLitExpr":
    case "FloatLitExpr":
      return expr.raw;
    case "BoolLitExpr":
      return expr.value ? "true" : "false";
    case "CharLitExpr":
      return escapeChar(expr.value);
    case "IdentExpr":
      return expr.name;
    case "PathExpr":
      return expr.segments.join(".");
    case "UnaryExpr":
      return `-${formatConstArgExpr(expr.operand)}`;
    case "BinaryExpr": {
      const prec = PRECEDENCE[expr.op];
      const left = formatConstArgExpr(expr.left, prec);
      const right = formatConstArgExpr(expr.right, prec + 1);
      const str = `${left} ${expr.op} ${right}`;
      return prec < parentPrec ? `(${str})` : str;
    }
    default:
      return "<error>";
  }
}

/** One parameter of a declaration or closure header, without separators. */
function paramText(p: Param): string {
  if (p.isSelf) return p.mutSelf === true ? "mut self" : "self";
  const dflt = p.defaultValue !== undefined ? ` = ${formatConstDefault(p.defaultValue)}` : "";
  const name = p.mutBinding === true ? `mut ${p.name}` : p.name;
  // The variadic parameter spells the ELEMENT it gathers (`rest: T...`),
  // never the gathered array type the checker builds from it.
  const variadic = p.variadic === true ? "..." : "";
  return `${name}: ${formatTypeExpr(p.type)}${variadic}${dflt}`;
}

function formatParams(params: Param[]): string {
  return params.map(paramText).join(", ");
}

/**
 * The text of a default parameter value, `= expr`'s expression. Defaults are
 * constant expressions (literals, `const` names, enum constructors — the
 * checker's E0207 law), and every one of those forms prints from the node's
 * own fields, with no comment placement involved: a comment written inside a
 * default expression has no slot here, and the ordinary never-lose-a-comment
 * law responds by leaving the whole source untouched. Shared with the LSP's
 * signature renderer, which spells the same text the formatter would.
 */
export function formatConstDefault(expr: Expr): string {
  switch (expr.kind) {
    case "IntLitExpr":
    case "FloatLitExpr":
      return expr.raw;
    case "BoolLitExpr":
      return expr.value ? "true" : "false";
    case "CharLitExpr":
      return escapeChar(expr.value);
    case "StringLitExpr":
      // A raw triple-quoted literal prints as written (see formatExpr's
      // StringLitExpr case); an ordinary literal re-escapes canonically.
      return expr.raw ?? escapeString(expr.value);
    case "IdentExpr":
      return expr.name;
    case "PathExpr":
      return expr.segments.join(".");
    case "UnaryExpr":
      return `-${formatConstDefault(expr.operand)}`;
    case "CallExpr": {
      const tyArgs =
        expr.typeArgs !== undefined && expr.typeArgs.length > 0
          ? `[${expr.typeArgs.map(formatTypeExpr).join(", ")}]`
          : "";
      return `${formatConstDefault(expr.callee)}${tyArgs}(${expr.args.map(formatConstDefault).join(", ")})`;
    }
    default:
      // Unreachable for a checked module (E0207 refuses every other shape).
      // A recovery parse that reaches this arm prints the <error> marker,
      // which cannot re-parse — formatResult's safety net answers the source
      // untouched, so the never-lose-a-comment law holds by that bail.
      return "<error>";
  }
}

/**
 * A declaration header whose parameter list does not fit the line: one
 * parameter per line one indent unit deeper, each with the trailing comma
 * the printer's other multi-line containers use, the closer back at the
 * header's own indentation and `tail` (` -> R { ...`, ` -> R;`, ...) riding
 * on its line.
 */
function wrapParams(head: string, params: Param[], tail: string, level: number): string {
  return [
    `${head}(`,
    ...params.map((p) => `${pad(2 * level + 2)}${paramText(p)},`),
    `${pad(2 * level)})${tail}`,
  ].join("\n");
}

/**
 * Print the `[T, U: Draw + Hashable]` type parameter list of a declaration,
 * keeping every written bound, spelling every `const` parameter with its
 * scalar type (`const N: i32`) and every `phantom` parameter with its
 * marker (`phantom M`) — the marker is legal only in a struct's or an
 * enum's list, and only those callers pass the set.
 */
function formatTypeParams(
  typeParams?: string[],
  bounds?: TypeParamBound[],
  constParams?: ConstParamDecl[],
  phantoms?: string[],
): string {
  if (!typeParams || typeParams.length === 0) return "";
  const byParam = new Map<string, TypeParamBound>();
  for (const b of bounds ?? []) byParam.set(b.param, b);
  const constByParam = new Map<string, ConstParamDecl>();
  for (const c of constParams ?? []) constByParam.set(c.name, c);
  const phantomSet = new Set(phantoms ?? []);
  const printed = typeParams.map((p) => {
    const c = constByParam.get(p);
    if (c !== undefined) return `const ${c.name}: ${formatTypeExpr(c.type)}`;
    const mark = phantomSet.has(p) ? "phantom " : "";
    const bound = byParam.get(p);
    if (bound === undefined) return `${mark}${p}`;
    const traitText = bound.traits
      .map((t) =>
        t.assoc !== undefined && t.assoc.length > 0
          ? `${t.name}[${t.assoc.map((c) => `${c.name} = ${formatTypeExpr(c.type)}`).join(", ")}]`
          : t.name,
      )
      .join(" + ");
    return `${mark}${p}: ${traitText}`;
  });
  return `[${printed.join(", ")}]`;
}

function formatPattern(ctx: FormatContext, pat: Pattern): string {
  switch (pat.kind) {
    case "WildcardPat":
      return "_";
    case "IdentPat":
      return pat.name;
    case "TypedBindPat":
      // The downcast arm: the binding and its written type print back
      // exactly as spelled (`c: Circle`).
      return `${pat.name}: ${formatTypeExpr(pat.ty)}`;
    case "LitPat":
      return formatExpr(ctx, pat.value, 0);
    case "VariantPat": {
      const prefix = pat.enumName !== undefined ? `${displayName(pat.enumName)}.` : "";
      if (pat.fields.length > 0 || pat.hasParens === true) {
        return `${prefix}${pat.variantName}(${pat.fields.map((p) => formatPattern(ctx, p)).join(", ")})`;
      }
      // No fields and no paren list: the bare qualified spelling. (The
      // unqualified variant pattern only exists parenthesized — the bare
      // `Some` parses as an IdentPat — so an empty list here always carries
      // hasParens and the `()` above already printed it.)
      return `${prefix}${pat.variantName}`;
    }
    case "StructPat": {
      // The `..` rest prints in its written position (leading, middle or
      // trailing); dropping it would change what the pattern matches.
      const parts: string[] = [];
      const before = pat.rest?.before ?? pat.fields.length;
      const printField = (f: StructPatField): string => {
        const shorthand = f.pattern.kind === "IdentPat" && f.pattern.name === f.name;
        return shorthand ? f.name : `${f.name}: ${formatPattern(ctx, f.pattern)}`;
      };
      for (let i = 0; i < pat.fields.length; i++) {
        if (i === before && pat.rest !== undefined) parts.push("..");
        parts.push(printField(pat.fields[i]!));
      }
      if (pat.rest !== undefined && before >= pat.fields.length) parts.push("..");
      if (parts.length === 0) return `${pat.name} {}`;
      return `${pat.name} { ${parts.join(", ")} }`;
    }
    case "RangePat": {
      // Printed like the for-header ranges: no spaces around the operator.
      const op = pat.inclusive ? "..=" : "..";
      return `${formatExpr(ctx, pat.start, 0)}${op}${formatExpr(ctx, pat.end, 0)}`;
    }
    case "TuplePat":
      return `(${pat.elems.map((p) => formatPattern(ctx, p)).join(", ")})`;
    case "OrPat":
      return pat.alts.map((alt) => formatPattern(ctx, alt)).join(" | ");
    case "AtPat":
      // The binding and the sub-pattern print back exactly as written; the
      // sub-pattern is one primary, so no parentheses are ever needed.
      return `${pat.name} @ ${formatPattern(ctx, pat.pattern)}`;
    case "SlicePat": {
      // The `..rest` tail prints in its written place (always last); an
      // empty prefix with no rest is the empty slice pattern `[]`.
      const parts = pat.prefix.map((p) => formatPattern(ctx, p));
      if (pat.rest !== undefined) {
        parts.push(pat.rest.name !== undefined ? `..${pat.rest.name}` : "..");
      }
      return `[${parts.join(", ")}]`;
    }
    case "ErrorPat":
      return "_";
  }
}

/**
 * True when printing `object.field` joined (`obj.field` with no separator)
 * would fuse the dot into the object's token on re-lex. That happens only
 * when the object is a bare decimal integer literal — digits and `_`
 * separators, no `0x`/`0b` prefix and no suffix — because the lexer scan of
 * such a token absorbs a following `.` + digit as a fractional part: the
 * joined spelling `1.0` re-parses as a FloatLitExpr, a different program.
 * The field must start with a digit too (tuple-element access); a named
 * field can never fuse (`1.x` keeps IntLit, Dot, Ident). Every other object
 * ending stops its scan at the dot — hex/binary/float/suffixed literals end
 * their digit run before it — and a numeral chain like `t.0.1` re-lexes as
 * Dot + FloatLit("0.1"), which the parser's dotted-field splitter turns back
 * into the same chain. So exactly this one shape prints with the separator:
 * `1. 0`, the spelling that keeps IntLit, Dot, IntLit on re-lex.
 */
function fieldDotNeedsSpace(object: Expr, field: string): boolean {
  return (
    object.kind === "IntLitExpr" &&
    /^\d[\d_]*$/.test(object.raw) &&
    /^\d/.test(field)
  );
}

/**
 * The postfix operand shapes that re-parse differently without
 * parentheses: the binary and unary expressions, and the folded negative
 * literal. The parser folds `-` into a bare integer literal only when no
 * postfix suffix follows (the prefix site's own fold law), so a negative
 * literal before a `.field`/`[index]`/`as` suffix must keep its
 * parentheses: `(-26).i32x4Splat()` printed bare re-reads as
 * `-(26.i32x4Splat())` — a different program.
 */
function postfixOperandNeedsParens(expr: Expr): boolean {
  if (expr.kind === "BinaryExpr" || expr.kind === "UnaryExpr" || expr.kind === "RangeExpr") return true;
  return (
    (expr.kind === "IntLitExpr" || expr.kind === "FloatLitExpr") &&
    expr.raw.startsWith("-")
  );
}

/**
 * The cast before a postfix suffix keeps its parentheses unless the parser
 * re-reads the bare spelling as the same program. The target type rides the
 * dotted-path grammar with one recovery valve — a chain followed directly
 * by `(` backs off — so the bare spelling survives only when BOTH hold:
 * the cast sits in a call chain (the printed suffix ends at the call's own
 * `(`) and the target is one unbroken name (the valve backs off to the
 * bare HEAD, so a qualified target's tail would re-read as postfix fields
 * of the first segment). Everywhere else the bare spelling is a different
 * program: under a field suffix the chain is consumed into the target
 * (`("z" as Seed).n` re-reads as a cast to the type `Seed.n`, which the
 * checker refuses), under an index suffix the bracket list is consumed as
 * type arguments (the re-read is a cast to a dotted type whose tail is
 * fields, which the checker refuses by name), and a qualified target before
 * a call re-reads the tail as fields.
 */
function castOperandNeedsParens(expr: Expr, callChain: boolean): boolean {
  if (expr.kind !== "CastExpr") return false;
  if (!callChain) return true;
  const target = expr.targetType;
  return !(target.kind === "NamedType" && !target.name.includes("."));
}

function formatAssignTarget(ctx: FormatContext, target: AssignTarget, level: number): string {
  if (target.kind === "VarTarget") return target.name;
  if (target.kind === "IndexTarget") {
    const obj = castOperandNeedsParens(target.object, false)
      ? `(${formatExpr(ctx, target.object, level)})`
      : formatExpr(ctx, target.object, level);
    return `${obj}[${target.indices.map((idx) => formatExpr(ctx, idx, level)).join(", ")}]`;
  }
  const dot = fieldDotNeedsSpace(target.object, target.field) ? ". " : ".";
  const obj = castOperandNeedsParens(target.object, false)
    ? `(${formatExpr(ctx, target.object, level)})`
    : formatExpr(ctx, target.object, level);
  return `${obj}${dot}${target.field}`;
}

function formatBlock(ctx: FormatContext, block: BlockExpr, level: number): string {
  const units: Printable[] = block.stmts.map((stmt) => ({
    span: stmt.span,
    print: (innerLevel: number) => formatStmt(ctx, stmt, innerLevel),
  }));
  if (block.tail !== undefined) {
    units.push({
      span: block.tail.span,
      print: (innerLevel: number) => fmtW(ctx, block.tail!, innerLevel, 2 * innerLevel),
    });
  }
  return printBraced(ctx, "", units, block.span.start, block.span.end, level, "preserve");
}

/** True when a comment token lies wholly inside `[start, end)`. */
function hasCommentInside(ctx: FormatContext, start: number, end: number): boolean {
  for (const comment of ctx.comments) {
    if (comment.start >= start && comment.end <= end) return true;
  }
  return false;
}

/**
 * A block printed on one line: `{ stmt; tail }`. Each statement keeps its
 * ordinary spelling with the line breaks taken out; `undefined` answers when
 * any piece needs a line of its own (a nested block form, a wide broken
 * expression), and the caller falls back to the multi-line block law. Only
 * tried for comment-free ranges (see `formatIfFlat`), so it never moves a
 * comment; the cursor check in `formatIfFlat` is the second net.
 */
function formatBlockFlat(ctx: FormatContext, block: BlockExpr): string | undefined {
  const parts: string[] = [];
  for (const stmt of block.stmts) {
    const text = formatStmtFlat(ctx, stmt);
    if (text === undefined) return undefined;
    parts.push(text);
  }
  if (block.tail !== undefined) parts.push(formatExpr(ctx, block.tail, 0));
  if (parts.length === 0) return "{}";
  const inner = parts.join(" ");
  return inner.includes("\n") ? undefined : `{ ${inner} }`;
}

/**
 * One statement spelled for a single-line block: the same text `formatStmt`
 * would print, only flat — value positions keep the flat printer's form, so
 * any piece that must break answers `undefined` instead of a wide layout.
 */
function formatStmtFlat(ctx: FormatContext, stmt: Stmt): string | undefined {
  const flat = (text: string): string | undefined => (text.includes("\n") ? undefined : text);
  switch (stmt.kind) {
    case "LetStmt": {
      const mut = stmt.isMut ? "mut " : "";
      const ty = stmt.type !== undefined ? `: ${formatTypeExpr(stmt.type)}` : "";
      if (stmt.deferred === true) return `let ${mut}${stmt.name}${ty};`;
      // The early-exit binding: `let P = E else { ... };` — the whole form
      // on one line when the flat block can hold it (the enclosing
      // comment-free net already checked the range).
      if (stmt.pattern !== undefined) {
        const elseBlock = formatBlockFlat(ctx, stmt.elseBlock!);
        if (elseBlock === undefined) return undefined;
        return flat(
          `let ${mut}${formatPattern(ctx, stmt.pattern)} = ${formatExpr(ctx, stmt.init, 0)} else ${elseBlock};`,
        );
      }
      // The `mut` rides the binding, so it prints before a destructuring
      // pattern exactly as before a plain name.
      const name =
        stmt.destructure !== undefined
          ? `${mut}${formatDestructurePattern(stmt.destructure)}`
          : `${mut}${stmt.name}`;
      return flat(`let ${name}${ty} = ${formatExpr(ctx, stmt.init, 0)};`);
    }
    case "AssignStmt": {
      const head = `${formatAssignTarget(ctx, stmt.target, 0)} ${stmt.op} `;
      return flat(`${head}${formatExpr(ctx, stmt.value, 0)};`);
    }
    case "WhileStmt": {
      const head = `${stmt.label !== undefined ? `${stmt.label}: ` : ""}while `;
      const letPart =
        stmt.letPattern !== undefined ? `let ${formatPattern(ctx, stmt.letPattern)} = ` : "";
      const body = formatBlockFlat(ctx, stmt.body);
      if (body === undefined) return undefined;
      return flat(`${head}${letPart}${formatExpr(ctx, stmt.cond, 0)} ${body}`);
    }
    case "ForStmt": {
      const iterable = stmt.iterable;
      const varText =
        stmt.destructure !== undefined
          ? formatDestructurePattern(stmt.destructure)
          : stmt.name;
      const second = stmt.second;
      const nameText = second !== undefined ? `${varText}, ${second.name}` : varText;
      const indexText = stmt.indexName !== undefined ? `${stmt.indexName}, ` : "";
      const mutText = stmt.mutVars === true ? "mut " : "";
      const secondText =
        second !== undefined && second.iterable.kind === "expr"
          ? `, ${formatExpr(ctx, second.iterable.expr, 0)}`
          : "";
      const header =
        iterable.kind === "range"
          ? `for ${mutText}${nameText} in ${iterable.start !== undefined ? formatExpr(ctx, iterable.start, 0) : ""}${iterable.inclusive ? "..=" : ".."}${iterable.end !== undefined ? formatExpr(ctx, iterable.end, 0) : ""}`
          : `for ${mutText}${indexText}${nameText} in ${formatExpr(ctx, iterable.expr, 0)}${secondText}`;
      const body = formatBlockFlat(ctx, stmt.body);
      if (body === undefined) return undefined;
      return flat(`${stmt.label !== undefined ? `${stmt.label}: ` : ""}${header} ${body}`);
    }
    case "ReturnStmt":
      if (stmt.value === undefined) return "return;";
      return flat(`return ${formatExpr(ctx, stmt.value, 0)};`);
    case "BreakStmt":
      if (stmt.label !== undefined) return `break ${stmt.label};`;
      if (stmt.value !== undefined) return flat(`break ${formatExpr(ctx, stmt.value, 0)};`);
      return "break;";
    case "ContinueStmt":
      return stmt.label !== undefined ? `continue ${stmt.label};` : "continue;";
    case "DeferStmt": {
      const inner = stmt.stmt;
      if (inner.kind === "AssignStmt") {
        const head = `defer ${formatAssignTarget(ctx, inner.target, 0)} ${inner.op} `;
        return flat(`${head}${formatExpr(ctx, inner.value, 0)};`);
      }
      return flat(`defer ${formatExpr(ctx, inner.expr, 0)};`);
    }
    case "ExprStmt": {
      const isBlockLike =
        stmt.expr.kind === "IfExpr" ||
        stmt.expr.kind === "MatchExpr" ||
        stmt.expr.kind === "BlockExpr" ||
        stmt.expr.kind === "LoopExpr" ||
        stmt.expr.kind === "ClosureExpr";
      const e = formatExpr(ctx, stmt.expr, 0);
      if (e.includes("\n")) return undefined;
      return isBlockLike && !stmt.hasSemi ? e : `${e};`;
    }
  }
}

/**
 * The whole `let ... else` statement printed on one line — the single-line
 * preservation law the if chain keeps, applied to the form whose point is
 * the compact early exit: `let Some(v) = o else { return -1; };` stays one
 * line when the author wrote it that way. `undefined` answers when it may
 * not print flat: written across lines (never merge), a comment inside the
 * range (the comment must keep its placed line), a piece that needs a line
 * of its own, or a piece that placed a comment (the cursor net — rewound so
 * the multi-line fallback sees the cursor exactly as it arrived).
 */
function formatLetElseFlat(ctx: FormatContext, stmt: LetStmt): string | undefined {
  if (!sameLine(ctx, stmt.span.start, stmt.span.end)) return undefined;
  if (hasCommentInside(ctx, stmt.span.start, stmt.span.end)) return undefined;
  const mark = ctx.next;
  const mut = stmt.isMut ? "mut " : "";
  const elseBlock = formatBlockFlat(ctx, stmt.elseBlock!);
  if (elseBlock === undefined) return undefined;
  const out = `let ${mut}${formatPattern(ctx, stmt.pattern!)} = ${formatExpr(ctx, stmt.init, 0)} else ${elseBlock};`;
  if (out.includes("\n")) return undefined;
  if (ctx.next !== mark) {
    ctx.next = mark;
    return undefined;
  }
  return out;
}

/**
 * The whole if-expression chain printed on one line — the form the single-line
 * preservation law keeps (spec style: `if c { a } else { b }` stays one line
 * when the author wrote it that way and it fits the width budget; a multi-line
 * if is never merged). `undefined` answers when the chain may not print flat:
 * it was written across lines (never merge), a comment sits inside it (the
 * comment must keep, and possibly move to, a placed line), or a piece needs a
 * line break. Comment placement is checked twice — the span scan here and the
 * comment-cursor net at the end — so the printer cannot consume one.
 */
function formatIfFlat(ctx: FormatContext, expr: IfExpr): string | undefined {
  if (!sameLine(ctx, expr.span.start, expr.span.end)) return undefined;
  if (hasCommentInside(ctx, expr.span.start, expr.span.end)) return undefined;
  const mark = ctx.next;
  const letPart =
    expr.letPattern !== undefined ? `let ${formatPattern(ctx, expr.letPattern)} = ` : "";
  const then = formatBlockFlat(ctx, expr.thenBranch);
  if (then === undefined) return undefined;
  let out = `if ${letPart}${formatExpr(ctx, expr.cond, 0)} ${then}`;
  if (expr.elseBranch !== undefined) {
    if (expr.elseBranch.kind === "IfExpr") {
      const inner = formatIfFlat(ctx, expr.elseBranch);
      if (inner === undefined) return undefined;
      out += ` else ${inner}`;
    } else {
      const elseBlock = formatBlockFlat(ctx, expr.elseBranch);
      if (elseBlock === undefined) return undefined;
      out += ` else ${elseBlock}`;
    }
  }
  if (out.includes("\n")) return undefined;
  if (ctx.next !== mark) {
    // A piece of the flat form placed a comment: not flat after all. Rewind
    // so the multi-line fallback sees the cursor exactly as it arrived.
    ctx.next = mark;
    return undefined;
  }
  return out;
}

function formatIf(ctx: FormatContext, expr: IfExpr, level: number, at?: number): string {
  // Single-line preservation: a chain written on one line prints on one line
  // (its width is the caller's law — `fmtW` measures the flat text first and
  // only hands out a position when the line must break). Without a position
  // the expression sits mid-line in a context with no break points, so the
  // flat attempt runs first and the multi-line block law is the fallback.
  // An `else if` always has a position of its own: the closing brace of the
  // previous branch prints at `ind(level)`.
  // An `if let` header prints its pattern between the keyword and the `=`,
  // and the matched expression's width treatment accounts for the columns
  // the pattern added.
  if (at === undefined) {
    const flat = formatIfFlat(ctx, expr);
    if (flat !== undefined) return flat;
  }
  const letPart =
    expr.letPattern !== undefined ? `let ${formatPattern(ctx, expr.letPattern)} = ` : "";
  const cond =
    at !== undefined
      ? fmtW(ctx, expr.cond, level, at + 3 + letPart.length, 0, 2)
      : formatExpr(ctx, expr.cond, level);
  let out = `if ${letPart}${cond} ${formatBlock(ctx, expr.thenBranch, level)}`;
  if (expr.elseBranch !== undefined) {
    if (expr.elseBranch.kind === "IfExpr") {
      // An `else if` always has a position of its own: the previous
      // branch's closing brace prints at `ind(level)`, so `} else if `
      // precedes the condition on that line whatever the outer context is.
      out += ` else ${formatIf(ctx, expr.elseBranch, level, 2 * level + 7)}`;
    } else {
      out += ` else ${formatBlock(ctx, expr.elseBranch, level)}`;
    }
  }
  return out;
}

function formatMatch(ctx: FormatContext, expr: MatchExpr, level: number, at?: number): string {
  const scrutinee =
    at !== undefined
      ? fmtW(ctx, expr.scrutinee, level, at + 6, 0, 2)
      : formatExpr(ctx, expr.scrutinee, level);
  const header = `match ${scrutinee} `;
  const arms: Printable[] = expr.arms.map((arm) => ({
    span: arm.span,
    print: (innerLevel: number) => {
      const guard =
        arm.guard !== undefined ? ` if ${formatExpr(ctx, arm.guard, innerLevel)}` : "";
      // The `return` shorthand prints in the shape it was written: the
      // parser desugared `_ => return EXPR,` into the block arm the explicit
      // spelling produces, and the flag carries that spelling back out (the
      // same law as VariantPat's hasParens). The shorthand's single
      // return statement prints without its trailing `;`, comma included.
      if (arm.shorthandReturn === true && arm.body.kind === "BlockExpr") {
        const ret = arm.body.stmts[0]! as Extract<Stmt, { kind: "ReturnStmt" }>;
        const value = ret.value !== undefined ? ` ${fmtW(ctx, ret.value, innerLevel, 2 * innerLevel + 7, 0, 0)}` : "";
        return `${formatPattern(ctx, arm.pattern)}${guard} => return${value},`;
      }
      return `${formatPattern(ctx, arm.pattern)}${guard} => ${formatExpr(ctx, arm.body, innerLevel)},`;
    },
  }));
  return printBraced(ctx, header, arms, expr.scrutinee.span.end, expr.span.end, level, "preserve");
}

function formatExpr(ctx: FormatContext, expr: Expr, level: number, parentPrec = 0, callChain = false): string {
  switch (expr.kind) {
    case "AwaitExpr":
      // The await prefix prints tight against its operand — the postfix `?`
      // completes inside the prefix's own text, so the whole form round-trips
      // through the parser (the operator-operand law the unary forms follow).
      return `await ${formatExpr(ctx, expr.expr, level)}`;
    case "IntLitExpr":
      return expr.raw;
    case "FloatLitExpr":
      return expr.raw;
    case "BoolLitExpr":
      return expr.value ? "true" : "false";
    case "CharLitExpr":
      return escapeChar(expr.value);
    case "StringLitExpr":
      // A raw triple-quoted literal prints as written: its lines, the
      // indentation the author chose and the `\"""` guard are the value's
      // own spelling, and the stripped value cannot be re-encoded back into
      // them (the same print-as-written law the interpolation and bytes
      // literals beside it follow). An ordinary quoted literal keeps the
      // canonical re-escape.
      if (expr.raw !== undefined) return expr.raw;
      return escapeString(expr.value);
    case "BytesLitExpr":
      // Printed as written: the byte escapes are the canonical spelling of
      // their own content, and re-escaping could only move it away from the
      // author's `b"\xFF\x00"`.
      return ctx.source.slice(expr.span.start, expr.span.end);
    case "InterpStringExpr":
      // Printed as written: its expressions and any comment in them live inside
      // one string token, where the printer cannot see them.
      return ctx.source.slice(expr.span.start, expr.span.end);
    case "UnitLitExpr":
      return "()";
    case "IdentExpr":
      return expr.name;
    case "SpreadExpr":
      // The call-site spread: the inner expression's own text, the ellipsis
      // tight against it — the only shape the parser accepts it in (the last
      // argument of a call's argument list, which prints as one comma
      // entry).
      return `${formatExpr(ctx, expr.expr, level)}...`;
    case "ComptimeExpr":
      // The compile-time prefix prints tight against its operand — the
      // postfix call completes inside the prefix's own text, so the whole
      // form round-trips through the parser (the operator-operand law the
      // unary forms follow).
      return `comptime ${formatExpr(ctx, expr.expr, level)}`;
    case "PathExpr":
      return expr.segments.join(".");
    case "UnaryExpr": {
      const inner =
        expr.operand.kind === "BinaryExpr"
          ? `(${formatExpr(ctx, expr.operand, level)})`
          : formatExpr(ctx, expr.operand, level);
      return `${expr.op}${inner}`;
    }
    case "BinaryExpr": {
      const prec = PRECEDENCE[expr.op];
      const left = formatExpr(ctx, expr.left, level, prec);
      const right = formatExpr(ctx, expr.right, level, prec + 1);
      const str = `${left} ${expr.op} ${right}`;
      return prec < parentPrec ? `(${str})` : str;
    }
    case "RangeExpr": {
      // The range prints with no spaces around the seam (the spelling every
      // `for` header prints), each endpoint at its own loosest level — a
      // binary endpoint re-parses as the range's endpoint (the precedence
      // law), so no parentheses on either side. An open form prints the
      // missing side bare (`xs[..end]`, `for x in a..`); an unset endpoint
      // is a parse-recovery shape whose printing keeps the spelling.
      const prec = RANGE_PREC;
      const startText = expr.start !== undefined ? formatExpr(ctx, expr.start, level, prec + 1) : "";
      const endText = expr.end !== undefined ? formatExpr(ctx, expr.end, level, prec + 1) : "";
      const str = `${startText}${expr.inclusive ? "..=" : ".."}${endText}`;
      return prec < parentPrec ? `(${str})` : str;
    }
    case "CallExpr": {
      const callee =
        postfixOperandNeedsParens(expr.callee) || castOperandNeedsParens(expr.callee, true)
          ? `(${formatExpr(ctx, expr.callee, level)})`
          : formatExpr(ctx, expr.callee, level, 0, true);
      // Explicit type arguments ride the call (`f[T, U](x)`), printed inline
      // like a struct literal's; a comment inside the list has no unit of its
      // own here and leaves the printer no legal slot, so the ordinary
      // never-lose-a-comment law returns the source untouched.
      const tyArgs =
        expr.typeArgs !== undefined && expr.typeArgs.length > 0
          ? `[${expr.typeArgs.map(formatTypeExpr).join(", ")}]`
          : "";
      const args = expr.args.map((a) => formatExpr(ctx, a, level)).join(", ");
      return `${callee}${tyArgs}(${args})`;
    }
    case "FieldExpr": {
      const obj =
        postfixOperandNeedsParens(expr.object) || castOperandNeedsParens(expr.object, callChain)
          ? `(${formatExpr(ctx, expr.object, level)})`
          : formatExpr(ctx, expr.object, level, 0, callChain);
      // `1 . 0` must not print joined: `1.0` re-lexes as one float token and
      // re-parses as a different program (fieldDotNeedsSpace).
      const dot = fieldDotNeedsSpace(expr.object, expr.field) ? ". " : ".";
      return `${obj}${dot}${expr.field}`;
    }
    case "IndexExpr": {
      // Indexing is postfix like field access: only operands that re-parse
      // differently without parentheses need them (`(a + b)[0]`, `(-x)[0]`,
      // the folded negative literal beside them, a cast whose bracket list
      // would re-read as type arguments).
      const obj =
        postfixOperandNeedsParens(expr.object) || castOperandNeedsParens(expr.object, false)
          ? `(${formatExpr(ctx, expr.object, level)})`
          : formatExpr(ctx, expr.object, level);
      return `${obj}[${expr.indices.map((idx) => formatExpr(ctx, idx, level)).join(", ")}]`;
    }
    case "SliceExpr": {
      // Slicing is postfix like indexing, and the designed surface spells
      // both bounds: `xs[start..end]`, no spaces around the `..` (the same
      // range spelling every `for` loop prints). Only operands that re-parse
      // differently without parentheses get them. A comment inside the
      // brackets has no unit of its own here — like an interior comment in a
      // binary operand list it leaves the printer no legal slot, and the
      // ordinary never-lose-a-comment law returns the source untouched.
      const obj =
        postfixOperandNeedsParens(expr.object) || castOperandNeedsParens(expr.object, false)
          ? `(${formatExpr(ctx, expr.object, level)})`
          : formatExpr(ctx, expr.object, level);
      return `${obj}[${expr.start !== undefined ? formatExpr(ctx, expr.start, level) : ""}..${expr.end !== undefined ? formatExpr(ctx, expr.end, level) : ""}]`;
    }
    case "TryExpr": {
      const inner = postfixOperandNeedsParens(expr.expr)
        ? `(${formatExpr(ctx, expr.expr, level)})`
        : formatExpr(ctx, expr.expr, level);
      return `${inner}?`;
    }
    case "CastExpr": {
      // `as`/`as?` is postfix and binds tighter than every binary and prefix
      // operator, so only operands that re-parse differently without
      // parentheses need them (`(-x) as i64`, `(a + b) as i64`, the folded
      // negative literal beside them).
      const inner = postfixOperandNeedsParens(expr.expr)
        ? `(${formatExpr(ctx, expr.expr, level)})`
        : formatExpr(ctx, expr.expr, level);
      return `${inner} as${expr.fallible === true ? "?" : ""} ${formatTypeExpr(expr.targetType)}`;
    }
    case "StructLitExpr": {
      const tyArgs =
        expr.typeArgs !== undefined && expr.typeArgs.length > 0
          ? `[${expr.typeArgs.map(formatTypeExpr).join(", ")}]`
          : "";
      if (expr.fields.length === 0 && expr.base === undefined) return `${expr.name}${tyArgs} {}`;
      // Punned fields print as the bare name; longhand prints verbatim.
      // The canonical-form law: punned is the output spelling only for
      // input written punned — `x: x` does not normalize to `x` (matching
      // rustfmt: both spellings stay accepted, the written form round-trips).
      const parts = expr.fields.map((f) =>
        f.punned === true ? f.name : `${f.name}: ${formatExpr(ctx, f.value, level)}`,
      );
      if (expr.base !== undefined) parts.push(`..${formatExpr(ctx, expr.base, level)}`);
      return `${expr.name}${tyArgs} { ${parts.join(", ")} }`;
    }
    case "TupleExpr":
      return `(${expr.elems.map((e) => formatExpr(ctx, e, level)).join(", ")})`;
    case "ArrayLitExpr":
      // Printed on one line like every other non-block composite; a comment
      // inside stays unplaced and the whole source comes back unchanged (the
      // never-lose-a-comment law). The repeat spelling `[v; N]` keeps its
      // one value and the count after the semicolon.
      if (expr.repeat !== undefined) {
        const count = expr.repeat.countProj !== undefined
          ? `${expr.repeat.countProj.head}.${expr.repeat.countProj.member}`
          : expr.repeat.countExpr !== undefined
            ? formatConstArgExpr(expr.repeat.countExpr)
            : `${expr.repeat.count}`;
        return `[${formatExpr(ctx, expr.elems[0]!, level)}; ${count}]`;
      }
      return `[${expr.elems.map((e) => formatExpr(ctx, e, level)).join(", ")}]`;
    case "MapLitExpr":
      if (expr.entries.length === 0) return "{}";
      return `{ ${expr.entries.map((entry) => `${formatExpr(ctx, entry.key, level)}: ${formatExpr(ctx, entry.value, level)}`).join(", ")} }`;
    case "SetLitExpr":
      // A one-element set keeps its trailing comma: `{ x, }` is the only
      // spelling that re-parses as a set — `{ x }` is a block with a tail.
      // (An empty set literal cannot come out of the parser; `{}` is the
      // empty map.)
      if (expr.elems.length === 1) {
        return `{ ${formatExpr(ctx, expr.elems[0]!, level)}, }`;
      }
      return `{ ${expr.elems.map((e) => formatExpr(ctx, e, level)).join(", ")} }`;
    case "BlockExpr":
      return formatBlock(ctx, expr, level);
    case "IfExpr":
      return formatIf(ctx, expr, level);
    case "MatchExpr":
      return formatMatch(ctx, expr, level);
    case "LoopExpr":
      // The loop expression prints like the statement did: the label before
      // the keyword, the body block on its own lines.
      return `${expr.label !== undefined ? `${expr.label}: ` : ""}loop ${formatBlock(ctx, expr.body, level)}`;
    case "ClosureExpr":
      if (expr.light !== undefined) {
        // The light form prints canonically: bare parameter names over the
        // `=>` spelling and its single expression body (which carries its own
        // comments). A comment inside the parameter list has no unit here —
        // like an interior slice-comment it leaves the source untouched
        // (never lose a comment).
        return `fn(${expr.params.map((p) => p.name).join(", ")}) => ${formatExpr(ctx, expr.light.body, level)}`;
      }
      // Formats like a fn declaration header over a block body; the block's
      // statements (and their comments) print on their own lines.
      return `fn(${formatParams(expr.params)}) -> ${formatTypeExpr(expr.returnType)} ${formatBlock(ctx, expr.body, level)}`;
    case "ErrorExpr":
      return "/* error */";
  }
}

/**
 * Print `expr` for a line the expression starts at column `col`, breaking it
 * across lines when the header would run past the print width. Break points,
 * in priority order: call argument lists, collection and struct literals,
 * top-level binary chains (operators stay at line end), the try operator,
 * and the headers of `if`/`match` expressions. Children of a broken form
 * print one indent unit deeper; `parentPrec` keeps the flat printer's
 * parenthesization. A form with no usable break point — a long string
 * literal, an import path, a bare identifier — keeps its one-line form, so
 * its line may still run long. `after` counts the columns that follow the
 * form on its header line (`;`, `,`, the ` {` of a block-bodied header), so
 * the whole logical line is measured.
 *
 * Measuring prints the form once flat, which consumes the comments its
 * blocks place; a broken form re-prints the same units, so the comment
 * cursor is rewound first. `formatResult`'s re-parse is the safety net that
 * keeps every comment either way.
 */
function fmtW(
  ctx: FormatContext,
  expr: Expr,
  level: number,
  col: number,
  parentPrec = 0,
  after = 0,
): string {
  // The memo (see FormatContext.fmtMemo): same node, same four layout
  // arguments, same comment cursor at entry — then the render is the same
  // deterministic function of those inputs, so replay it whole, exit
  // cursor included.
  let id = ctx.fmtIds.get(expr);
  if (id === undefined) {
    id = ctx.fmtIdSeq++;
    ctx.fmtIds.set(expr, id);
  }
  const memoKey = `${id}|${level}|${col}|${parentPrec}|${after}|${ctx.next}`;
  const hit = ctx.fmtMemo.get(memoKey);
  if (hit !== undefined) {
    ctx.next = hit.next;
    return hit.text;
  }
  const mark = ctx.next;
  const flat = formatExpr(ctx, expr, level, parentPrec);
  // The cursor the flat text stands on: every comment its render placed is
  // accounted for exactly there. The overflow path rewinds and re-renders,
  // but the no-break-point forms reuse this very text — their placements
  // must stand (see the default case below).
  const flatNext = ctx.next;
  // The header line of the form plus whatever follows it on the line (`;`,
  // `,`, the ` {` of a block-bodied header) must stay inside the width — and
  // so must every later line of a multiline flat text, each standing at its
  // own indentation. A later line overflowing — a nested header's operator
  // line that a one-line-preserved operand inflated — is the same width
  // breach the breaking path exists to answer; taking it there too keeps
  // the measure a function of the AST alone, so the source's line breaks
  // stop steering the flat-vs-break decision (the seam fmt∘fmt once
  // diverged on: a break taken against a one-line render vanished from the
  // re-measure once the break itself had rewritten that render multiline).
  const nl = flat.indexOf("\n");
  let fits = col + (nl === -1 ? flat.length : nl) + after <= FORMAT_WIDTH;
  if (fits && nl !== -1) {
    let at = nl + 1;
    for (;;) {
      const end = flat.indexOf("\n", at);
      if ((end === -1 ? flat.length : end) - at > FORMAT_WIDTH) {
        fits = false;
        break;
      }
      if (end === -1) break;
      at = end + 1;
    }
  }
  if (fits || hasHugeLiteral(flat, level)) {
    ctx.fmtMemo.set(memoKey, { text: flat, next: ctx.next });
    return flat;
  }
  ctx.next = mark;
  const deep = 2 * level + 2;
  // One child of a broken form per line, one indent unit deeper, with the
  // trailing comma the printer's other multi-line containers use.
  const item = (e: Expr): string => `${pad(deep)}${fmtW(ctx, e, level + 1, deep, 0, 1)},`;
  const closed = (open: string, items: string[], close: string): string =>
    [open, ...items, `${pad(deep - 2)}${close}`].join("\n");
  let out: string;
  switch (expr.kind) {
    case "CallExpr": {
      // The type-argument list stays inline with the callee (like a struct
      // literal's, printed before the brace): only the argument items break.
      const tyArgs =
        expr.typeArgs !== undefined && expr.typeArgs.length > 0
          ? `[${expr.typeArgs.map(formatTypeExpr).join(", ")}]`
          : "";
      out = closed(`${formatExpr(ctx, expr.callee, level)}${tyArgs}(`, expr.args.map(item), ")");
      break;
    }
    case "ArrayLitExpr":
      // The repeat spelling `[v; N]` has one value and a count — nothing to
      // break, so it prints flat even on the breaking path.
      if (expr.repeat !== undefined) {
        const count = expr.repeat.countProj !== undefined
          ? `${expr.repeat.countProj.head}.${expr.repeat.countProj.member}`
          : `${expr.repeat.count}`;
        out = `[${formatExpr(ctx, expr.elems[0]!, level)}; ${count}]`;
        break;
      }
      // falls through: the ordinary element list
    case "SetLitExpr":
    case "TupleExpr": {
      // A set keeps its trailing comma per element: the comma is what keeps
      // a wrapped one-element form re-parsing as a set, not a block.
      const open = expr.kind === "TupleExpr" ? "(" : expr.kind === "SetLitExpr" ? "{" : "[";
      out = closed(open, expr.elems.map(item), open === "(" ? ")" : open === "{" ? "}" : "]");
      break;
    }
    case "MapLitExpr":
      out = closed(
        "{",
        expr.entries.map((entry) => {
          const key = formatExpr(ctx, entry.key, level + 1);
          return `${pad(deep)}${key}: ${fmtW(ctx, entry.value, level + 1, deep + key.length + 2, 0, 1)},`;
        }),
        "}",
      );
      break;
    case "StructLitExpr": {
      const tyArgs =
        expr.typeArgs !== undefined && expr.typeArgs.length > 0
          ? `[${expr.typeArgs.map(formatTypeExpr).join(", ")}]`
          : "";
      // Punned fields print as the bare name (the flat printer's law above
      // holds here too: longhand stays longhand).
      const lines = expr.fields.map((f) =>
        f.punned === true
          ? `${pad(deep)}${f.name},`
          : `${pad(deep)}${f.name}: ${fmtW(ctx, f.value, level + 1, deep + f.name.length + 2, 0, 1)},`,
      );
      if (expr.base !== undefined) {
        lines.push(`${pad(deep)}..${fmtW(ctx, expr.base, level + 1, deep + 2, 0, 1)},`);
      }
      out = closed(`${expr.name}${tyArgs} {`, lines, "}");
      break;
    }
    case "BinaryExpr": {
      // Break at the root operator, operator at line end; the left side
      // recurses with the same rule, so a whole chain of one precedence
      // breaks at every operator. `after` carries the columns that follow
      // an operand on its line (` op` mid-chain, the statement suffix at
      // the end), and the right operand keeps the flat printer's stricter
      // paren context, so a re-parse stays the same expression.
      const rootPrec = PRECEDENCE[expr.op];
      const left = fmtW(ctx, expr.left, level, col, rootPrec, expr.op.length + 1);
      // A block-like left operand (if/match/loop) renders multiline whenever
      // its own header overflowed — and against that shape the operator
      // break is not a decision the next format reproduces: the flat
      // re-measure sees the operand's early newline, fits, and collapses the
      // break, so fmt∘fmt diverges (the break was taken against a one-line
      // render the break itself had rewritten). When the operand's closing
      // line can carry the operator within the width, the collapsed
      // composition is the layout both the breaking path and the flat
      // re-measure produce; the break stays only for a composed line that
      // genuinely overflows. Chains keep the operator break — their left is
      // a binary of its own, and the every-operator law governs it.
      const afterLeft = ctx.next;
      let composed: string | undefined;
      if (
        left.includes("\n") &&
        (expr.left.kind === "IfExpr" || expr.left.kind === "MatchExpr" || expr.left.kind === "LoopExpr")
      ) {
        const lastStart = left.lastIndexOf("\n") + 1;
        const lastLine = left.slice(lastStart);
        const opCol =
          lastLine.length - lastLine.trimStart().length + lastLine.trimEnd().length + 1 + expr.op.length + 1;
        const rightFlat = fmtW(ctx, expr.right, level, opCol, rootPrec + 1, after);
        if (!rightFlat.includes("\n") && opCol + rightFlat.length + after <= FORMAT_WIDTH) {
          composed = `${left} ${expr.op} ${rightFlat}`;
        }
      }
      if (composed !== undefined) {
        out = rootPrec < parentPrec ? `(${composed})` : composed;
      } else {
        // The composed probe rendered the right at the collapsed column;
        // the broken form must see the cursor exactly as the left left it.
        ctx.next = afterLeft;
        const right = fmtW(ctx, expr.right, level + 1, deep, rootPrec + 1, after);
        const chained = `${left} ${expr.op}\n${pad(deep)}${right}`;
        out = rootPrec < parentPrec ? `(${chained})` : chained;
      }
      break;
    }
    case "TryExpr":
      // The `?` rides the wrapped form's last line; it costs one column on
      // the header, which the inner form's check accounts for.
      out = `${fmtW(ctx, expr.expr, level, col, 0, after + 1)}?`;
      break;
    case "IfExpr":
      out = formatIf(ctx, expr, level, col);
      break;
    case "MatchExpr":
      out = formatMatch(ctx, expr, level, col);
      break;
    default:
      // No break point: the form keeps the flat text rendered above. That
      // text carries the placements its render made, so the cursor stands
      // where the render left it, not at the rewind mark — reusing the text
      // with the rewound cursor would report a comment the text visibly
      // keeps (a long closure header whose body holds a comment, a block
      // value deep past the width) and leave the whole file untouched.
      out = flat;
      ctx.next = flatNext;
  }
  ctx.fmtMemo.set(memoKey, { text: out, next: ctx.next });
  return out;
}

/** Print a destructuring element: a name, a wildcard, or a nested pattern. */
function formatDestructureElem(elem: DestructureElem): string {
  if (elem.kind === "name") {
    return elem.wildcard ? "_" : elem.name;
  }
  return formatDestructurePattern(elem.pattern);
}

function formatDestructurePattern(pat: DestructurePattern): string {
  return `(${pat.elems.map(formatDestructureElem).join(", ")})`;
}

/** Columns the `;` of a statement adds to its value's header line: none for a
 * block-bodied value, whose `;` rides the block's last line. A light closure
 * is a one-line value, so its `;` counts like every plain expression's. */
function semiAfter(expr: Expr): number {
  return expr.kind === "IfExpr" || expr.kind === "MatchExpr" ||
      expr.kind === "BlockExpr" ||
      expr.kind === "LoopExpr" ||
      (expr.kind === "ClosureExpr" && expr.light === undefined)
    ? 0
    : 1;
}

function formatStmt(ctx: FormatContext, stmt: Stmt, level: number): string {
  // Value positions get the width treatment: `base` is the statement's own
  // column and every prefix before the value is accounted for in `col`.
  const base = 2 * level;
  switch (stmt.kind) {
    case "LetStmt": {
      const mut = stmt.isMut ? "mut " : "";
      const ty = stmt.type !== undefined ? `: ${formatTypeExpr(stmt.type)}` : "";
      // Deferred initialization has no initializer to print: `let x: T;`.
      // The `init` field's placeholder (a zero-width unit literal) never
      // reaches the printer.
      if (stmt.deferred === true) {
        return `let ${mut}${stmt.name}${ty};`;
      }
      // The early-exit binding: the single-line preservation first (the form
      // whose point is the compact early exit), then the multi-line law —
      // the matched value takes the width treatment (` else ` closes its
      // header line, whatever the value does) and the block prints by its
      // own law, with the form's `;` riding the block's last line.
      if (stmt.pattern !== undefined) {
        const flat = formatLetElseFlat(ctx, stmt);
        if (flat !== undefined) return flat;
        const head = `let ${mut}${formatPattern(ctx, stmt.pattern)} = `;
        return `${head}${fmtW(ctx, stmt.init, level, base + head.length, 0, 2)} else ${formatBlock(ctx, stmt.elseBlock!, level)};`;
      }
      // The `mut` rides the binding, so it prints before a destructuring
      // pattern exactly as before a plain name.
      const name =
        stmt.destructure !== undefined ? `${mut}${formatDestructurePattern(stmt.destructure)}` : `${mut}${stmt.name}`;
      const head = `let ${name}${ty} = `;
      return `${head}${fmtW(ctx, stmt.init, level, base + head.length, 0, semiAfter(stmt.init))};`;
    }
    case "AssignStmt": {
      const head = `${formatAssignTarget(ctx, stmt.target, level)} ${stmt.op} `;
      return `${head}${fmtW(ctx, stmt.value, level, base + head.length, 0, semiAfter(stmt.value))};`;
    }
    case "WhileStmt": {
      const head = `${stmt.label !== undefined ? `${stmt.label}: ` : ""}while `;
      // A `while let` header prints its pattern before the `=`; the matched
      // expression's width treatment accounts for the columns it added. The
      // body's ` {` closes the header line, whatever the condition does.
      const letPart =
        stmt.letPattern !== undefined ? `let ${formatPattern(ctx, stmt.letPattern)} = ` : "";
      return `${head}${letPart}${fmtW(ctx, stmt.cond, level, base + head.length + letPart.length, 0, 2)} ${formatBlock(ctx, stmt.body, level)}`;
    }
    case "ForStmt": {
      const iterable = stmt.iterable;
      const varText =
        stmt.destructure !== undefined
          ? formatDestructurePattern(stmt.destructure)
          : stmt.name;
      // The zip form's second half: the two names before `in`, the two
      // sequences after it (a range never zips — the checker refuses it, so
      // a zip's first iterable always prints as a plain expression).
      const second = stmt.second;
      const nameText = second !== undefined ? `${varText}, ${second.name}` : varText;
      const indexText = stmt.indexName !== undefined ? `${stmt.indexName}, ` : "";
      const mutText = stmt.mutVars === true ? "mut " : "";
      // A range header has no break point (`a..b` is unbreakable); only an
      // iterable expression gets the width treatment.
      const header =
        iterable.kind === "range"
          ? `for ${mutText}${nameText} in ${iterable.start !== undefined ? formatExpr(ctx, iterable.start, level) : ""}${iterable.inclusive ? "..=" : ".."}${iterable.end !== undefined ? formatExpr(ctx, iterable.end, level) : ""}`
          : `for ${mutText}${indexText}${nameText} in ${fmtW(ctx, iterable.expr, level, base + 8 + mutText.length + indexText.length + nameText.length, 0, 2)}${second !== undefined && second.iterable.kind === "expr" ? `, ${fmtW(ctx, second.iterable.expr, level, base + 8 + mutText.length + indexText.length + nameText.length, 0, 2)}` : ""}`;
      return `${stmt.label !== undefined ? `${stmt.label}: ` : ""}${header} ${formatBlock(ctx, stmt.body, level)}`;
    }
    case "ReturnStmt":
      return stmt.value !== undefined
        ? `return ${fmtW(ctx, stmt.value, level, base + 7, 0, semiAfter(stmt.value))};`
        : "return;";
    case "BreakStmt":
      if (stmt.label !== undefined) return `break ${stmt.label};`;
      if (stmt.value !== undefined) {
        return `break ${fmtW(ctx, stmt.value, level, base + 6, 0, semiAfter(stmt.value))};`;
      }
      return "break;";
    case "ContinueStmt":
      return stmt.label !== undefined ? `continue ${stmt.label};` : "continue;";
    case "DeferStmt": {
      // The deferred action prints as the written statement behind the
      // keyword; the width treatment accounts for the `defer ` prefix.
      const inner = stmt.stmt;
      if (inner.kind === "AssignStmt") {
        const head = `defer ${formatAssignTarget(ctx, inner.target, level)} ${inner.op} `;
        return `${head}${fmtW(ctx, inner.value, level, base + head.length, 0, semiAfter(inner.value))};`;
      }
      return `defer ${fmtW(ctx, inner.expr, level, base + 6, 0, 1)};`;
    }
    case "ExprStmt": {
      const isBlockLike =
        stmt.expr.kind === "IfExpr" ||
        stmt.expr.kind === "MatchExpr" ||
        stmt.expr.kind === "BlockExpr" ||
        stmt.expr.kind === "LoopExpr" ||
        stmt.expr.kind === "ClosureExpr";
      const e = fmtW(ctx, stmt.expr, level, base, 0, isBlockLike ? 0 : 1);
      return isBlockLike && !stmt.hasSemi ? e : `${e};`;
    }
  }
}

/** A function declaration without its indentation. */
function fnText(ctx: FormatContext, fn: FnDecl, level: number): string {
  const pub = fn.isPub ? "pub " : "";
  const asy = fn.async === true ? "async " : "";
  const tp = formatTypeParams(fn.typeParams, fn.typeParamBounds, fn.constParams);
  const ret = fn.returnType !== undefined ? ` -> ${formatTypeExpr(fn.returnType)}` : "";
  const head = `${pub}${asy}fn ${fn.name}${tp}`;
  const params = formatParams(fn.params);
  // The header line decides between the one-line and the wrapped parameter
  // list; the block below it is printed either way and only once. The two
  // columns added are the ` {` (or `{}`) that closes the header line.
  const tail = `${ret} ${formatBlock(ctx, fn.body, level)}`;
  if (2 * level + head.length + 1 + params.length + ret.length + 2 <= FORMAT_WIDTH) {
    return `${head}(${params})${tail}`;
  }
  return wrapParams(head, fn.params, tail, level);
}

function formatStructDecl(ctx: FormatContext, s: StructDecl): string {
  const pub = s.isPub ? "pub " : "";
  // The value modifier prints back exactly where the grammar allows it:
  // between the (optional) `pub` and the `struct` keyword.
  const value = s.isValue === true ? "value " : "";
  const tp = formatTypeParams(s.typeParams, s.typeParamBounds, s.constParams, s.phantomParams);
  const fields: Printable[] = s.fields.map((f) => ({
    span: f.span,
    print: () => `${f.name}: ${formatTypeExpr(f.type)},`,
  }));
  return printBraced(
    ctx,
    `${pub}${value}struct ${s.name}${tp} `,
    fields,
    s.nameSpan.end,
    s.span.end,
    0,
    "preserve",
  );
}

function formatEnumDecl(ctx: FormatContext, e: EnumDecl): string {
  const pub = e.isPub ? "pub " : "";
  const tp = formatTypeParams(e.typeParams, e.typeParamBounds, e.constParams, e.phantomParams);
  const variants: Printable[] = e.variants.map((v) => ({
    span: v.span,
    print: () =>
      // payload: [] is the explicit `Name()` spelling; undefined is the bare
      // name. The checker treats the two as the same zero-payload variant,
      // but the ASTs differ, so the declaration prints the spelling it was
      // given (the same law as VariantPat's empty fields above).
      v.payload !== undefined && v.payload.length > 0
        ? `${v.name}(${v.payload.map(formatTypeExpr).join(", ")}),`
        : v.payload !== undefined
          ? `${v.name}(),`
          : `${v.name},`,
  }));
  return printBraced(
    ctx,
    `${pub}enum ${e.name}${tp} `,
    variants,
    e.nameSpan.end,
    e.span.end,
    0,
    "preserve",
  );
}

function formatTraitDecl(ctx: FormatContext, t: TraitDecl): string {
  const pub = t.isPub ? "pub " : "";
  // The associated requirements print with the methods, in written order
  // (the two member families interleave freely in the source, so the list
  // sorts by span — the written order). A `type Item;` / `const CAP: i32;`
  // requirement rides its own span like a method's, so a comment above it
  // stays placed (the never-lose-a-comment law).
  const members: Printable[] = [
    ...(t.assocTypes ?? []).map((at) => ({
      span: at.span,
      print: () =>
        `type ${at.name}${at.bounds !== undefined && at.bounds.length > 0 ? `: ${at.bounds.map((b) => b.name).join(" + ")}` : ""};`,
    })),
    ...(t.assocConsts ?? []).map((ac) => ({
      span: ac.span,
      print: () => `const ${ac.name}: ${formatTypeExpr(ac.type)};`,
    })),
  ];
  members.sort((a, b) => a.span.start - b.span.start);
  for (const m of t.methods) {
    members.push({
      span: m.span,
      print: (level: number) => {
        const ret = m.returnType !== undefined ? ` -> ${formatTypeExpr(m.returnType)}` : "";
        // The requirement's own type parameters print back exactly as
        // spelled (`fn parse[T: Show](...)`), bounds included — the same
        // printing every other declaration's list takes.
        const tp = formatTypeParams(m.typeParams, m.typeParamBounds);
        // The default body prints whole: a trait method that carries one is
        // the form the impls inherit, and the body's own comments place by
        // span inside it like any method body's.
        if (m.body !== undefined) {
          return `fn ${m.name}${tp}(${formatParams(m.params)})${ret} ${formatBlock(ctx, m.body, level)}`;
        }
        return `fn ${m.name}${tp}(${formatParams(m.params)})${ret};`;
      },
    });
  }
  const supers =
    t.supertraits !== undefined && t.supertraits.length > 0
      ? `: ${t.supertraits.map(formatTypeExpr).join(", ")}`
      : "";
  return printBraced(
    ctx,
    `${pub}trait ${t.name}${supers} `,
    members,
    t.nameSpan.end,
    t.span.end,
    0,
    "preserve",
  );
}

function formatImplDecl(ctx: FormatContext, im: ImplDecl): string {
  const target = formatTypeExpr(im.targetType);
  // The associated bindings print ahead of the methods, in written order
  // (the two families interleave freely in the source, so the list sorts by
  // span): `type Item = U;` / `const CAP: i32 = 64;` on their own spans, so
  // a comment above a binding stays placed like a method's.
  const methods: Printable[] = [
    ...(im.assocTypes ?? []).map((at) => ({
      span: at.span,
      print: () => `type ${at.name} = ${formatTypeExpr(at.type)};`,
    })),
    ...(im.assocConsts ?? []).map((ac) => ({
      span: ac.span,
      print: () => `const ${ac.name}: ${formatTypeExpr(ac.type)} = ${formatExpr(ctx, ac.init, 0)};`,
    })),
  ];
  methods.sort((a, b) => a.span.start - b.span.start);
  methods.push(...im.methods.map((m) => ({
    span: m.span,
    // A method's `#[...]` attributes print above it exactly like a top-level
    // item's (`formatItem`): dropping them would silently rewrite the
    // program's feature gates and requires contracts. They ride the method's
    // own unit text, below any lead comments. A unit's first line is bare —
    // `printUnits` indents it — so the first attribute carries no indent of
    // its own and every line after it indents at the method's own level.
    print: (level: number) => {
      const attrs = m.attributes ?? [];
      if (attrs.length === 0) return fnText(ctx, m, level);
      const attrLines = attrs.map((a) => formatAttributes([a]).trimEnd());
      return [
        attrLines[0]!,
        ...attrLines.slice(1).map((line) => `${ind(level)}${line}`),
        `${ind(level)}${fnText(ctx, m, level)}`,
      ].join("\n");
    },
  })));
  // The trait header prints its type arguments when written (`From[ParseErr]`
  // — the `?` conversion impl); other traits carry none.
  const traitArgs =
    im.traitTypeArgs !== undefined && im.traitTypeArgs.length > 0
      ? `[${im.traitTypeArgs.map(formatTypeExpr).join(", ")}]`
      : "";
  // The block's own parameter list (`impl[T: Dtype] NdArray[T]`) prints
  // before the target, exactly where the grammar reads it — the bounded-impl
  // spelling keeps every written bound and const parameter.
  const blockParams = formatTypeParams(im.typeParams, im.typeParamBounds, im.constParams);
  const header =
    im.traitName !== undefined
      ? `impl${blockParams} ${displayName(im.traitName)}${traitArgs} for ${target} `
      : `impl${blockParams} ${target} `;
  return printBraced(
    ctx,
    header,
    methods,
    im.targetType.span.end,
    im.span.end,
    0,
    "blank",
  );
}

/**
 * An extension block prints like an impl block with the `ext` header: the
 * block's own type parameters ride the keyword (`ext[T, U]`), the target
 * type follows, and the methods print exactly like impl methods (their
 * attributes above them, bodies whole). The formatter never loses a comment:
 * the printUnits walk places each method's lead comments by span, same as an
 * impl's.
 */
function formatExtDecl(ctx: FormatContext, ex: ExtDecl): string {
  const target = formatTypeExpr(ex.targetType);
  const methods: Printable[] = ex.methods.map((m) => ({
    span: m.span,
    print: (level: number) => {
      const attrs = m.attributes ?? [];
      if (attrs.length === 0) return fnText(ctx, m, level);
      const attrLines = attrs.map((a) => formatAttributes([a]).trimEnd());
      return [
        attrLines[0]!,
        ...attrLines.slice(1).map((line) => `${ind(level)}${line}`),
        `${ind(level)}${fnText(ctx, m, level)}`,
      ].join("\n");
    },
  }));
  const params = formatTypeParams(ex.typeParams, undefined, ex.constParams);
  return printBraced(
    ctx,
    `ext${params} ${target} `,
    methods,
    ex.targetType.span.end,
    ex.span.end,
    0,
    "blank",
  );
}

/** One printed import of a run: its path, its placed comments, its alias. */
interface ImportEntry {
  path: string;
  lead: string;
  tail: string;
  /** The alias as written (`j` of `import "std/json" as j;`), when spelled. */
  alias?: string;
}

/**
 * Prints one run of import items — consecutive imports the source separates
 * by nothing but whitespace and comments. The run sorts by the import path
 * as written, plain lexicographic order (UTF-16 code units — byte order for
 * the ASCII paths rho imports), deterministic and locale-independent; equal
 * paths keep their source order. The entries print as one block with no
 * empty lines between them. Comments before the run's first import are the
 * run's header group: the module printer places them above the run, so the
 * cursor already sits at the run's first interior comment when it prints,
 * and only comments from there on are classified here.
 *
 * A comment between two imports describes the import it sits directly
 * above: the block must sit directly on the import, and it travels when the
 * import moves. A same-line comment after the `;` stays on its import's
 * line. A block an empty line floats away from the import it would describe
 * cannot be attributed once the run reorders, and a comment inside a
 * declaration has no line of the block to print on at all — the printer
 * then leaves the run's comments unconsumed, and `formatResult` answers
 * with the untouched-source law: the file comes back exactly as written,
 * comment included. The cursor consumes exactly the run's comments, between
 * the header group above it and the comments that follow it.
 */
function printImportRun(ctx: FormatContext, run: ImportDecl[]): string {
  const cs = ctx.comments;
  let s = ctx.next;
  const entries: ImportEntry[] = [];
  let ambiguous = false;
  for (const imp of run) {
    let lead = "", tail = "";
    while (s < cs.length && cs[s]!.start < imp.span.start) {
      lead += `${cs[s++]!.text.trim()}\n`;
    }
    if ((lead && hasBlankLine(ctx, cs[s - 1]!.end, imp.span.start)) ||
      (s < cs.length && cs[s]!.start < imp.span.end)) {
      // An empty line floats the block away from the import it would
      // describe, or a comment sits inside the declaration itself: under
      // reordering the printer cannot pin the comment to an import.
      ambiguous = true;
    }
    while (s < cs.length && sameLine(ctx, imp.span.end, cs[s]!.start)) {
      tail += ` ${cs[s++]!.text.trim()}`;
    }
    // The alias rides its binding (`import "std/json" as j;`): the entry
    // keeps it so the run's reordering prints it back, unchanged, on the
    // same line as its path.
    const entry: ImportEntry = { path: imp.path, lead, tail };
    if (imp.alias !== undefined) entry.alias = imp.alias;
    entries.push(entry);
  }
  if (ambiguous) return "";
  ctx.next = s;
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return entries
    .map((entry) => {
      const head = `import "${entry.path}"`;
      return entry.alias !== undefined
        ? `${entry.lead}${head} as ${entry.alias};${entry.tail}`
        : `${entry.lead}${head};${entry.tail}`;
    })
    .join("\n");
}

/**
 * An extern class body prints through the same braced-body walk every other
 * member list uses: each member rides its own span, so a lead comment before
 * the first member, a comment between members, a comment after the last one
 * (before the `}`), a doc block riding its member and a same-line comment
 * after the `;` all place exactly like a struct field's or a trait member's.
 * The author's empty lines between members are kept (at most one) — the
 * layout a member-list body keeps, same as a trait's. A comment the walk has
 * no slot for (inside the header between the name and the brace, inside a
 * member's parameter list) stays unconsumed, and the never-lose-a-comment
 * law leaves the file untouched with the count. The empty body prints inline
 * (`{}`) like every other empty braced body.
 */
function formatExternTypeDecl(ctx: FormatContext, ex: ExternTypeDecl): string {
  if (!ex.isClass) return `extern "${ex.ns}" type ${ex.name};`;
  const members: Printable[] = ex.members.map((m) => ({
    span: m.span,
    print: () => {
      switch (m.kind) {
        case "constructor":
          return `new(${formatParams(m.params)});`;
        case "static":
          return `static fn ${m.name}(${formatParams(m.params)})${m.returnType !== undefined ? ` -> ${formatTypeExpr(m.returnType)}` : ""};`;
        case "method":
          return `fn ${m.name}(${formatParams(m.params)})${m.returnType !== undefined ? ` -> ${formatTypeExpr(m.returnType)}` : ""};`;
        case "getter":
          return `get ${m.name}()${m.returnType !== undefined ? ` -> ${formatTypeExpr(m.returnType)}` : ""};`;
        case "setter":
          return `set ${m.name}(${formatParams([m.param])});`;
      }
    },
  }));
  return printBraced(
    ctx,
    `extern "${ex.ns}" class ${ex.name} `,
    members,
    ex.nameSpan.end,
    ex.span.end,
    0,
    "preserve",
  );
}

function formatExternDecl(ex: ExternDecl): string {
  // Type parameters print when present: only a checker-rejected extern can
  // carry them, and formatting never rewrites a declaration's tokens.
  const tp = formatTypeParams(ex.typeParams, ex.typeParamBounds);
  const ret = ex.returnType !== undefined ? ` -> ${formatTypeExpr(ex.returnType)}` : "";
  // The contextual marks print in the grammar's canonical order (the parser
  // takes them in either order): throws first, optional second, async
  // third.
  const opt = ex.optional === true ? " optional" : "";
  const thr = ex.throws === true ? " throws" : "";
  const asy = ex.async === true ? " async" : "";
  return `extern "${ex.module}"${thr}${opt}${asy} fn ${ex.name}${tp}(${formatParams(ex.params)})${ret};`;
}

/** The module bindings print through the run printer; every other item prints here. */
function formatItem(ctx: FormatContext, item: Exclude<Item, ImportDecl>): string {
  return `${formatAttributes(item.attributes)}${formatItemBody(ctx, item)}`;
}

/** An item's own text, its attributes already printed above it. */
function formatItemBody(ctx: FormatContext, item: Exclude<Item, ImportDecl>): string {
  switch (item.kind) {
    case "FnDecl":
      return fnText(ctx, item, 0);
    case "StructDecl":
      return formatStructDecl(ctx, item);
    case "EnumDecl":
      return formatEnumDecl(ctx, item);
    case "TraitDecl":
      return formatTraitDecl(ctx, item);
    case "ImplDecl":
      return formatImplDecl(ctx, item);
    case "ExtDecl":
      return formatExtDecl(ctx, item);
    case "ExternDecl":
      return formatExternDecl(item);
    case "ExternTypeDecl":
      return formatExternTypeDecl(ctx, item);
    case "ConstDecl":
      return formatConstDecl(ctx, item);
  }
}

/**
 * An item's (or the module's) attribute lines, one per line, directly above
 * what they mark — the canonical layout the grammar's own forms print back
 * as. `cfg(not(name))` keeps its negative spelling; everything else prints
 * `#[word(name)]` (the module-level form prints `#![requires(name)]`); the
 * export mark prints bare (`#[export]`) or with its parentheses whole: the
 * quoted rename first (`#[export("jsName")]`), the face identifier
 * (`#[export(handle)]`, `#[export(value)]`), the worker word
 * (`#[export(worker)]`), and the comma form spells rename and worker
 * together (`#[export("jsName", worker)]`) — every argument the parser
 * carries, never dropped (a dropped argument changes the mark's meaning:
 * a bare `#[export]` on a fn is the plain export, not the worker face);
 * the real-time mark prints bare (`#[real_time]` — one word, no predicate).
 */
function formatAttributes(attributes: Attribute[] | undefined, moduleLevel = false): string {
  if (attributes === undefined || attributes.length === 0) return "";
  const spell = (a: Attribute): string => {
    if (a.attr === "export") {
      const parts: string[] = [];
      if (a.rename !== undefined) parts.push(JSON.stringify(a.rename));
      if (a.mode !== undefined) parts.push(a.mode);
      if (a.worker === true) parts.push("worker");
      return parts.length === 0 ? "#[export]" : `#[export(${parts.join(", ")})]`;
    }
    // The real-time mark is one bare word — the whole law rides the word.
    if (a.attr === "real_time") {
      return "#[real_time]";
    }
    const predicate = a.isTarget === true ? `target(${a.name})` : a.name;
    return a.negated ? `#[cfg(not(${predicate}))]` : `${moduleLevel ? "#!" : "#"}[${a.attr}(${predicate})]`;
  };
  return `${attributes.map(spell).join("\n")}\n`;
}

/** A top-level constant: `pub const NAME: T = value;` — one line. */
function formatConstDecl(ctx: FormatContext, c: ConstDecl): string {
  const pub = c.isPub ? "pub " : "";
  const head = `${pub}const ${c.name}: ${formatTypeExpr(c.type)} = `;
  return `${head}${fmtW(ctx, c.init, 0, head.length, 0, 1)};`;
}

function formatModule(ctx: FormatContext, mod: Module): string {
  const units: Printable[] = [];
  const items = mod.items;
  // The file's `#![...]` attributes print at the very top, before every
  // unit — including the module doc run that may follow them.
  const moduleAttrs = formatAttributes(mod.attributes, true);
  let i = 0;
  while (i < items.length) {
    const item = items[i]!;
    // An attributed module binding prints as its own unit: the run printer
    // reorders its members, and an attribute pins to exactly one binding.
    if (item.kind === "ImportDecl" && item.attributes !== undefined) {
      const body =
        item.alias !== undefined
          ? `import "${item.path}" as ${item.alias};`
          : `import "${item.path}";`;
      units.push({
        span: item.span,
        print: () => `${formatAttributes(item.attributes)}${body}`,
      });
      i++;
      continue;
    }
    if (item.kind !== "ImportDecl") {
      units.push({ span: item.span, print: () => formatItem(ctx, item) });
      i++;
      continue;
    }
    // A run of imports: sorted and printed as one block with no empty lines
    // inside (the layout law in spec/style.md); a run whose comments cannot
    // be attributed under reordering leaves its comments unplaced, and the
    // untouched-source law answers for the whole file.
    let j = i + 1;
    while (j < items.length && items[j]!.kind === "ImportDecl" && items[j]!.attributes === undefined) j++;
    const run = items.slice(i, j) as ImportDecl[];
    units.push({
      span: { start: run[0]!.span.start, end: run[run.length - 1]!.span.end },
      print: () => printImportRun(ctx, run),
    });
    i = j;
  }
  if (moduleAttrs !== "" && mod.attributes !== undefined) {
    units.unshift({ span: mod.attributes[0]!.span, print: () => moduleAttrs.trimEnd() });
  }
  const lines = printUnits(ctx, units, 0, ctx.source.length, -1, "blank");
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

/**
 * Format rho source code, reporting why nothing was reformatted when that
 * happens. The input is returned untouched when it has syntax errors or
 * holds a comment the printer cannot place.
 */
export function formatResult(source: string, knownFeatures?: readonly string[]): FormatResult {
  const unchanged = (
    diagnostics: Diagnostic[],
    unplacedComments: number,
  ): FormatResult => ({ text: source, changed: false, diagnostics, unplacedComments });

  // The build's declared feature vocabulary (the manifest's [features]
  // table), when the formatting host knows it: the cfg grammar validates
  // names against the tiers plus this list, so a manifest-declared name
  // formats clean where a bare single-file parse would refuse it.
  const parsed = parse(source, knownFeatures);
  if (parsed.diagnostics.length > 0) {
    return unchanged(parsed.diagnostics, 0);
  }

  const ctx = makeContext(source);
  const text = formatModule(ctx, parsed.module);
  const unplacedComments = ctx.comments.length - ctx.next;
  if (unplacedComments > 0) {
    return unchanged([], unplacedComments);
  }

  // Safety net: the output must re-parse cleanly and keep every comment.
  // Sorting a run of imports may permute the comments attached to them, so
  // the net compares comment multisets — none lost, duplicated or rewritten,
  // in whatever order the canonical layout places them.
  const reparsed = parse(text);
  const kept = scanComments(text).map((comment) => comment.text.trimEnd()).sort();
  const written = ctx.comments.map((comment) => comment.text.trimEnd()).sort();
  const commentsKept =
    kept.length === written.length && kept.every((t, i) => t === written[i]!);
  if (reparsed.diagnostics.length > 0 || !commentsKept) {
    return unchanged([], ctx.comments.length);
  }

  return { text, changed: text !== source, diagnostics: [], unplacedComments: 0 };
}

/**
 * Format valid rho source code deterministically.
 * Returns the original source unchanged if it contains syntax errors or a
 * comment the printer cannot place (see `formatResult`).
 */
export function format(source: string, knownFeatures?: readonly string[]): string {
  return formatResult(source, knownFeatures).text;
}
