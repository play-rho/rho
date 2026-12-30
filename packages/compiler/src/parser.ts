/**
 * Recursive-descent + Pratt expression parser for rho with error recovery.
 * Collects multiple diagnostics instead of aborting on the first syntax error.
 */

import {
  AssignOp,
  AssignStmt,
  AssignTarget,
  Attribute,
  BinaryOp,
  BlockExpr,
  BreakStmt,
  CallExpr,
  ContinueStmt,
  DeferStmt,
  DestructureElem,
  DestructurePattern,
  EnumDecl,
  EnumVariant,
  ExtDecl,
  Expr,
  ExprStmt,
  FieldExpr,
  ExternDecl,
  ExternTypeDecl,
  ExternTypeMember,
  FnDecl,
  ForIterable,
  ForStmt,
  IfExpr,
  ImplDecl,
  ImportDecl,
  IntLitExpr,
  InterpFormatSpec,
  StringLitExpr,
  InterpPart,
  LoopExpr,
  MapLitEntry,
  MapLitExpr,
  FloatLitExpr,
  Item,
  LetStmt,
  MatchArm,
  MatchExpr,
  AssocConstBinding,
  AssocConstDecl,
  AssocConstraint,
  AssocTypeBinding,
  AssocTypeDecl,
  ConstArgTypeExpr,
  ConstDecl,
  ConstParamDecl,
  Module,
  OrPat,
  Param,
  Pattern,
  RangeEndpoint,
  RangeExpr,
  ReturnStmt,
  SliceRest,
  Stmt,
  StructDecl,
  StructField,
  StructLitExpr,
  StructLitField,
  StructPat,
  StructPatField,
  TraitDecl,
  TraitMethodSig,
  TupleExpr,
  TupleTypeExpr,
  TypeExpr,
  TypeParamBound,
  WhileStmt,
  RECOVERY_NAME,
} from "./ast.js";
import { WASM_FEATURES } from "./features.js";
import { BUILD_TARGETS, CFG_MEMORY_FLAGS } from "./capabilities.js";
import {
  Token,
  TokenKind,
  type CommentToken,
  rawStringLiteralValue,
  splitInterpBody,
  splitInterpolation,
  tokenize,
  unescapeBytesLiteral,
  unescapeCharLiteral,
  unescapeStringLiteral,
  unescapeStringText,
} from "./lexer.js";
import { Diagnostic, Span, DIAGNOSTIC_LIMIT_CODE, MAX_DIAGNOSTICS, diagnosticLimitNote, makeError, makeSpan, mergeSpans, visibleText } from "./span.js";

export interface ParseResult {
  module: Module;
  diagnostics: Diagnostic[];
}

/**
 * Binary operator precedence, loosest binds lowest. Bitwise operators sit
 * between the comparison operators and the shift operators: `|` < `^` < `&` <
 * `<< >>` < additive < multiplicative, while `||` < `&&` < equality <
 * comparison stay below all of them.
 */
const BINARY_PRECEDENCE: Partial<Record<TokenKind, { prec: number; op: BinaryOp }>> = {
  PipePipe: { prec: 1, op: "||" },
  AmpAmp: { prec: 2, op: "&&" },
  EqEq: { prec: 3, op: "==" },
  BangEq: { prec: 3, op: "!=" },
  Lt: { prec: 4, op: "<" },
  LtEq: { prec: 4, op: "<=" },
  Gt: { prec: 4, op: ">" },
  GtEq: { prec: 4, op: ">=" },
  Pipe: { prec: 5, op: "|" },
  Caret: { prec: 6, op: "^" },
  Amp: { prec: 7, op: "&" },
  Shl: { prec: 8, op: "<<" },
  Shr: { prec: 8, op: ">>" },
  Plus: { prec: 9, op: "+" },
  Minus: { prec: 9, op: "-" },
  Star: { prec: 10, op: "*" },
  Slash: { prec: 10, op: "/" },
  Percent: { prec: 10, op: "%" },
};

const ASSIGN_OPS: Partial<Record<TokenKind, AssignOp>> = {
  Eq: "=",
  PlusEq: "+=",
  MinusEq: "-=",
  StarEq: "*=",
  SlashEq: "/=",
  PercentEq: "%=",
  AmpEq: "&=",
  PipeEq: "|=",
  CaretEq: "^=",
  ShlEq: "<<=",
  ShrEq: ">>=",
};

const ITEM_START_TOKENS: ReadonlySet<TokenKind> = new Set([
  "Fn",
  "Struct",
  "Enum",
  "Pub",
  "Import",
  "Const",
  "Trait",
  "Impl",
  "Extern",
  "Hash",
]);

const STMT_START_TOKENS: ReadonlySet<TokenKind> = new Set([
  "Let",
  "While",
  "Loop",
  "For",
  "Return",
  "Break",
  "Continue",
  "Defer",
]);

/**
 * Token budget for the `{`-vs-literal lookahead scan (looksLikeCollection-
 * Literal): beyond this many tokens the braces read as a block. Ordinary
 * collection literals and blocks decide within a handful of tokens; the
 * budget only bounds the cost of pathological bodies.
 */
const COLLECTION_LIT_SCAN_LIMIT = 256;

function isBlockLikeExpr(expr: Expr): boolean {
  return (
    expr.kind === "BlockExpr" ||
    expr.kind === "IfExpr" ||
    expr.kind === "MatchExpr" ||
    expr.kind === "LoopExpr" ||
    expr.kind === "ClosureExpr"
  );
}

function parseIntLiteralToken(tok: Token): IntLitExpr {
  let raw = tok.text;
  let suffix: string | undefined;

  for (const s of ["i32", "i64", "byte", "u32", "u64", "u16", "i8", "i16"]) {
    if (raw.endsWith(s)) {
      suffix = s;
      raw = raw.slice(0, raw.length - s.length);
      break;
    }
  }

  const cleaned = raw.replaceAll("_", "");
  let value = 0n;
  try {
    value = BigInt(cleaned);
  } catch {
    value = 0n;
  }

  if (suffix !== undefined) {
    return { kind: "IntLitExpr", raw: tok.text, value, suffix, span: tok.span };
  }
  return { kind: "IntLitExpr", raw: tok.text, value, span: tok.span };
}

/**
 * The reserved words the lexer carries that the grammar has no construct for
 * yet, with the pin each is saved for. The lexer makes each word a keyword,
 * so it cannot drift into use as an identifier before its construct lands;
 * wherever the parser expects an identifier (a name, a type, an expression
 * start) the word refuses with this pin — one pointed diagnostic, never the
 * generic found-word wording, which would leave the reader guessing why a
 * legal-looking name fails everywhere.
 */
const RESERVED_PINS: ReadonlyMap<TokenKind, { word: string; pin: string; what: string; example: string }> = new Map([
  ["Derive", { word: "derive", pin: "a future '#[derive]' pin", what: "attribute '#[derive]'", example: "derived" }],
]);

/**
 * The builtin type spellings an impl block's parameter list refuses by name,
 * at the parse: `impl [` always begins the block's own parameter list (an
 * impl target is never a fixed-array type), so a bracket holding one of
 * these is the near-miss — a stray bracket meant for the target — and the
 * parser's teaching word fires here, never the checker's late shadow error.
 */
const IMPL_PARAM_TYPE_NEAR_MISS: ReadonlySet<string> = new Set([
  "i32", "i64", "f32", "f64", "bool", "byte", "u32", "u64", "u16", "i8", "i16", "char", "string",
  "Array", "Map", "Set", "Weak", "Option", "Result", "Bytes", "Slice",
]);

/** The reserved-word refusal the identifier expectations share, at `span`. */
function reservedWordMessage(pin: { word: string; pin: string }): string {
  return `'${pin.word}' is a reserved word — reserved for ${pin.pin}`;
}

/** The reserved-word fix clause, phrased for the position the word refused in. */
function reservedWordHelp(pin: { word: string; what: string; example: string }, renameWhat: string): string {
  return `rename the ${renameWhat} (any other identifier is legal, for example '${pin.example}'); the ${pin.what} itself is not wired yet, so no spelling with '${pin.word}' compiles today`;
}

function parseFloatLiteralToken(tok: Token): FloatLitExpr {
  let raw = tok.text;
  let suffix: string | undefined;

  for (const s of ["f32", "f64"]) {
    if (raw.endsWith(s)) {
      suffix = s;
      raw = raw.slice(0, raw.length - s.length);
      break;
    }
  }

  const cleaned = raw.replaceAll("_", "");
  // A hex literal is an integer by grammar, and Number.parseFloat does not
  // know the 0x prefix (`parseFloat("0xFF")` is 0), so a suffixed hex float
  // takes its mantissa from a radix-16 parse: `0xFFf64` is 255.0.
  const value = /^0[xX]/.test(cleaned)
    ? Number.parseInt(cleaned, 16)
    : Number.parseFloat(cleaned);

  if (suffix !== undefined) {
    return {
      kind: "FloatLitExpr",
      raw: tok.text,
      value: Number.isNaN(value) ? 0 : value,
      suffix,
      span: tok.span,
    };
  }
  return {
    kind: "FloatLitExpr",
    raw: tok.text,
    value: Number.isNaN(value) ? 0 : value,
    span: tok.span,
  };
}

/**
 * The parser's uniform nesting ceiling and the one spelled refusal its
 * guard carries. The checker's stack seam (checker/statements.ts) imports
 * the MESSAGE: an AST the parser admitted can still outrun the engine's
 * real stack in a downstream walker under load (the construct families'
 * per-node frame costs differ — the uniform budget is ~60% of each
 * family's measured wall, not a proof), so the seam converts the engine's
 * RangeError to this same diagnostic, reported exactly once, instead of
 * letting it escape as a crash.
 */
export const PARSER_MAX_NESTING_DEPTH = 600;
export const NESTING_DEPTH_MESSAGE = `expression is nested too deeply (over ${PARSER_MAX_NESTING_DEPTH} nesting levels); split it into smaller parts`;

class Parser {
  /**
   * Nesting limit after which the parser reports a diagnostic and abandons
   * the construct instead of recursing until the JavaScript stack overflows.
   * Measured against the point where deep inputs overflow the default
   * Node.js stack in some pipeline stage: the parser itself dies around 1000
   * nested parens/blocks, the checker/lowering around 1000 else-if branches
   * or 1600 `+` operands, and the formatter's recursive walk around 900
   * nested matches. A uniform limit of 600 keeps every construct family at
   * or below ~60% of its measured limit, and since every AST this parser can
   * build is at most this deep, the downstream walkers stay inside their
   * budget too — and where a family still outruns the engine's stack at
   * runtime (load-dependent frame costs), the checker's stack seam converts
   * the overflow to NESTING_DEPTH_MESSAGE instead of crashing.
   */
  private static readonly MAX_NESTING_DEPTH = PARSER_MAX_NESTING_DEPTH;

  /**
   * The format-spec knob bounds (spec/overview.md's "Format specs"). A width
   * or precision digit run past its bound is refused at the digits with E0100's
   * pointed voice instead of being silently clamped or narrowed: the spec text
   * is known verbatim at parse time, so a knob that would pad a megabyte (a
   * width narrowed mod 2^32 in the wasm helpers) or quietly lose its meaning
   * (a precision clamped at 27) is a spec that does not say what it spells —
   * the same law as every other malformed-spec refusal. 1024 is the pad bound
   * (a width past it cannot be a table column or an alignment field); 27 is
   * std/fmt's precision domain (the fixed path's bignum scratch is sized for
   * 27 fraction digits — see `rho_fmt_f64_fixed`'s clamp).
   */
  private static readonly MAX_SPEC_WIDTH = 1024;
  private static readonly MAX_SPEC_PREC = 27;

  /**
   * The for-header's iterable classification: a literal range spelling (the
   * parser's RangeExpr node — both bounds written, or an open form whose
   * unset side refuses at the check naming the unset-endpoint law) keeps the
   * specialized counter lowering; every other expression is the collection/
   * range-VALUE iterable (a `Range` value rides the iterator shape at the
   * check). The zip sides classify through the same helper, so both sequences
   * keep the one reading.
   */
  private static forIterableOf(expr: Expr): ForIterable {
    if (expr.kind === "RangeExpr") {
      const range = expr as RangeExpr;
      return {
        kind: "range",
        ...(range.start !== undefined ? { start: range.start } : {}),
        ...(range.end !== undefined ? { end: range.end } : {}),
        inclusive: range.inclusive,
        span: range.span,
      };
    }
    return { kind: "expr", expr };
  }

  private readonly tokens: Token[];
  private readonly diagnostics: Diagnostic[];
  private pos = 0;
  /** Current nesting depth: guarded constructs plus accumulated operand spines. */
  private depth: number;
  /** Set once the nesting diagnostic has been reported for this parse. */
  private reportedDepthOverflow = false;
  /** Set once a diagnostic was dropped because the list hit MAX_DIAGNOSTICS. */
  private truncated = false;

  /**
   * The loop labels currently in scope, in lexical nesting order (the nearest
   * enclosing loop is last). A `break IDENT;` — a lone identifier between
   * `break` and the semicolon — resolves as a loop label when a name on this
   * stack carries it, and otherwise parses as the value handed out; the
   * checker re-validates every label against its own rules, so this stack
   * only decides which of the two spellings the identifier is. Closures and
   * function bodies start a fresh stack (labels never cross that boundary —
   * the same law the checker's label resolution applies), so the parse-time
   * resolution and the checker's agree.
   */
  private loopLabels: string[] = [];

  /**
   * Set when the lexer truncated the token stream (an unterminated block
   * comment, E0001, or an unterminated string literal, E0006): every token
   * past the truncation is inside the construct the user never closed, so
   * any syntax expectation beyond it names a spot that one mistake caused.
   * Each such parse diagnostic reports `downstream` — the tally reads one
   * root, not a wall — while checker diagnostics on the recovered tree stay
   * unmarked (they may be independent judgments).
   */
  private afterLexerTruncation = false;

  /**
   * The project feature names the manifest's `[features]` table declares,
   * beside the wasm feature tiers in the `#[cfg(...)]` name vocabulary
   * (`undefined`: no manifest context — a `#[cfg]` name outside the tier
   * table is the pointed unknown-name error). A
   * `#[requires(...)]` name reads the tier table alone: a contract states an
   * engine capability the module's `rho_abi` section records, and a project
   * feature is a source-selection switch no host probes.
   */
  private readonly knownFeatures: readonly string[] | undefined;

  /**
   * The coordinate space this parse runs in: 0 for a file parsed in its own
   * coordinates (every direct caller), the file's composite offset for a
   * multi-module load's born-composite parse. The tokens arrive already in
   * these coordinates — the lexer minted their spans at the base — so the
   * parser reads it only where a span is minted from a raw anchor: the
   * truncation note (a post-parse shift would have moved its (0,0) birth to
   * (base, base)).
   */
  private readonly spanBase: number;

  constructor(
    tokens: Token[],
    initialDiagnostics: Diagnostic[],
    startDepth = 0,
    knownFeatures?: readonly string[],
    spanBase = 0,
  ) {
    this.tokens = tokens;
    this.diagnostics = [...initialDiagnostics];
    this.depth = startDepth;
    this.knownFeatures = knownFeatures;
    this.spanBase = spanBase;
    this.afterLexerTruncation = initialDiagnostics.some(
      (d) => d.code === "E0001" || d.code === "E0006",
    );
  }

  private peek(offset = 0): Token {
    const idx = this.pos + offset;
    if (idx < this.tokens.length) {
      return this.tokens[idx]!;
    }
    return this.tokens[this.tokens.length - 1]!;
  }

  private prev(): Token {
    if (this.pos > 0) {
      return this.tokens[this.pos - 1]!;
    }
    return this.tokens[0]!;
  }

  private at(kind: TokenKind): boolean {
    return this.peek().kind === kind;
  }

  private atEof(): boolean {
    return this.peek().kind === "Eof";
  }

  private advance(): Token {
    const tok = this.peek();
    if (tok.kind !== "Eof") {
      this.pos++;
    }
    return tok;
  }

  private eat(kind: TokenKind): Token | undefined {
    if (this.at(kind)) {
      return this.advance();
    }
    return undefined;
  }

  private error(
    message: string,
    span?: Span,
    code = "E0100",
    extra?: { help?: string; data?: { fix: string; [key: string]: string } },
  ): void {
    if (this.diagnostics.length >= MAX_DIAGNOSTICS) {
      this.truncated = true;
      return;
    }
    const diag = makeError(message, span ?? this.peek().span, code);
    if (extra?.help !== undefined) diag.help = extra.help;
    if (extra?.data !== undefined) diag.data = extra.data;
    if (this.afterLexerTruncation) diag.downstream = true;
    this.diagnostics.push(diag);
  }

  private expect(kind: TokenKind, expectedLabel: string): Token | undefined {
    if (this.at(kind)) {
      return this.advance();
    }
    const got = this.peek();
    // An Invalid token is a character that starts no token: the lexer's E0009
    // already reported it at this exact span, so the expectation adds only a
    // repeat at the same spot.
    if (got.kind === "Invalid") {
      return undefined;
    }
    // The reserved words: a keyword the lexer carries but the grammar has no
    // construct for yet. Wherever an identifier is expected, the word
    // refuses with the pin it is saved for — not the generic found-word
    // wording, which would leave the reader guessing why a legal-looking
    // name fails everywhere.
    if (kind === "Ident" && RESERVED_PINS.has(got.kind)) {
      const pin = RESERVED_PINS.get(got.kind)!;
      this.error(reservedWordMessage(pin), got.span, "E0100", {
        help: reservedWordHelp(pin, "binding"),
      });
      return undefined;
    }
    const gotDesc = got.kind === "Eof" ? "end of file" : `'${visibleText(got.text)}'`;
    this.error(`expected ${expectedLabel}, found ${gotDesc}`, got.span);
    return undefined;
  }

  /** How a token reads inside a diagnostic: "end of file" or the quoted, printable text. */
  private tokenDesc(tok: Token): string {
    return tok.kind === "Eof" ? "end of file" : `'${visibleText(tok.text)}'`;
  }

  private synchronizeItem(): void {
    if (!this.atEof()) {
      this.advance();
    }
    while (!this.atEof() && !ITEM_START_TOKENS.has(this.peek().kind)) {
      this.advance();
    }
  }

  private synchronizeStmt(): void {
    while (!this.atEof()) {
      const k = this.peek().kind;
      if (k === "Semi") {
        this.advance();
        return;
      }
      if (k === "RBrace" || STMT_START_TOKENS.has(k) || ITEM_START_TOKENS.has(k)) {
        return;
      }
      this.advance();
    }
  }

  /**
   * Enter a nested construct (expression, pattern, or type). Reports the
   * nesting diagnostic — once per parse — and runs error recovery when the
   * construct would nest past MAX_NESTING_DEPTH; the caller then returns its
   * error node immediately. Every caller pairs this with `leaveNesting`.
   */
  private enterNesting(span: Span): boolean {
    this.depth++;
    if (this.depth > Parser.MAX_NESTING_DEPTH) {
      this.reportDepthOverflow(span);
      this.synchronizeDepthOverflow();
      return false;
    }
    return true;
  }

  private leaveNesting(): void {
    this.depth--;
  }

  /**
   * Error recovery after a nesting overflow: the overflowing construct is
   * abandoned, so consume tokens up to — but not including — the closer
   * (`)`, `]`, `}`) that ends one of the enclosing constructs, or up to a
   * top-level `;`. The enclosing levels then unwind through their usual
   * `expect` paths without a cascade of secondary errors.
   */
  private synchronizeDepthOverflow(): void {
    // Bracket depth of everything consumed so far: the opens that are still
    // unclosed belong to the enclosing constructs.
    let opens = 0;
    for (let i = 0; i < this.pos && i < this.tokens.length; i++) {
      const k = this.tokens[i]!.kind;
      if (k === "LParen" || k === "LBrace" || k === "LBracket") {
        opens++;
      } else if (k === "RParen" || k === "RBrace" || k === "RBracket") {
        opens = Math.max(0, opens - 1);
      }
    }
    // Consume up to the closer of the nearest enclosing construct: the
    // overflowing construct's own brackets balance back to `entry`, and the
    // next closer after that belongs to the enclosing level, which unwinds
    // through its usual `expect` path.
    const entry = opens;
    while (!this.atEof()) {
      const k = this.peek().kind;
      if (k === "RParen" || k === "RBrace" || k === "RBracket") {
        if (opens === entry) {
          return; // closes an enclosing construct; leave it for the caller
        }
        opens--;
        this.advance();
        continue;
      }
      if (k === "Semi" && opens === entry) {
        return; // statement boundary; leave it for the caller
      }
      if (k === "LParen" || k === "LBrace" || k === "LBracket") {
        opens++;
      }
      this.advance();
    }
  }

  parseModule(): ParseResult {
    const items: Item[] = [];
    const startSpan = this.peek().span;
    // The file's `#![...]` attributes — exactly the module-level
    // contract `#![requires(name)]` — ride before the first item. Anything
    // `#!`-spelled after items have started reports at its own spot inside
    // parseAttribute (the item-position call below passes allowBang=false).
    const moduleAttributes = this.parseAttributeList(true);

    while (!this.atEof()) {
      const beforePos = this.pos;
      const item = this.parseItem();
      if (item !== undefined) {
        items.push(item);
      } else if (this.pos === beforePos) {
        this.synchronizeItem();
      }
    }

    const endSpan = this.prev().span;
    if (this.truncated && !this.diagnostics.some((d) => d.code === DIAGNOSTIC_LIMIT_CODE)) {
      // The note's span rides the parse's coordinate space: a post-parse
      // shift would have moved the (0,0) birth to (base, base), so the
      // born-composite parse mints it there directly.
      const note = diagnosticLimitNote();
      note.start += this.spanBase;
      note.end += this.spanBase;
      this.diagnostics.push(note);
    }
    const module: Module = {
      kind: "Module",
      items,
      span: mergeSpans(startSpan, endSpan),
    };
    if (moduleAttributes.length > 0) module.attributes = moduleAttributes;
    return {
      module,
      diagnostics: this.diagnostics,
    };
  }

  // ---------------------------------------------------------------------------
  // Attributes — the scoped conditional-compilation forms and the export mark
  // ---------------------------------------------------------------------------

  /**
   * One `#[...]` / `#![...]` attribute. The grammar is scoped — exactly these
   * forms exist:
   *
   * - `#[cfg(name)]` / `#[cfg(not(name))]` on an item: the item is one
   *   variant of its name, compiled only under the builds whose features the
   *   predicate selects;
   * - `#[cfg(target(name))]` / `#[cfg(not(target(name)))]`: the same variant
   *   law over the build's TARGET — `wasm` (the plain engine target, the
   *   default), `browser` and `node` — as the manifest's `[host].target`
   *   names it;
   * - `#[requires(name)]` on an item: the item's own contract, the loud
   *   spelling a bare cfg hides;
   * - `#![requires(name)]` at the top of a module: the module-level contract
   *   the code cannot show;
   * - `#[export]` on an item: the item is the compiled module's host surface
   *   (a `pub fn` exported under its rho name, a `pub` struct or enum
   *   JavaScript can construct);
   * - `#[export("jsName")]`: the same mark with a JS-facing rename for the
   *   function export;
   * - `#[export(handle)]` / `#[export(value)]`: the export FACE an annotated
   *   struct's instances cross with — a live handle the host class holds and
   *   releases, or the plain by-value object (the bare mark lets the
   *   explicit mode's default answer);
   * - `#[real_time]` on a function: the item states the real-time law — its
   *   body, and everything it calls, must allocate nothing and grow nothing
   *   (the checker's transitive proof refuses the first allocating call).
   *
   * cfg carries one of the build's wasm feature names, or one of the build's
   * target names spelled `target(name)`; requires carries a feature name.
   * Anything else — an unknown attribute word, a missing name, an unknown
   * capability or target name, `requires(not(..))`, `target(...)` inside
   * `requires` — is a pointed E0100 naming the supported set. A hyphenated
   * feature name (`relaxed-simd`) reads as one name: identifiers carry no
   * `-` anywhere else in the grammar, so the join inside the parentheses is
   * unambiguous.
   */
  private parseAttribute(allowBang: boolean): Attribute | undefined {
    const startTok = this.advance(); // the '#'
    let endTok = startTok;
    if (this.at("Bang")) {
      endTok = this.advance();
      if (!allowBang) {
        this.error(
          "a '#!' attribute is the module-level form and rides the top of the file, before the first item — #![requires(name)]; the item-level forms are #[cfg(name)], #[cfg(not(name))], #[requires(name)], #[export], #[export(\"jsName\")] and #[real_time]",
          mergeSpans(startTok.span, endTok.span),
        );
        this.syncPastAttribute();
        return undefined;
      }
    }
    if (!this.expect("LBracket", "'[' — the attribute forms are #[cfg(name)], #[cfg(not(name))], #[requires(name)], #[export], #[export(\"jsName\")] and #[real_time] on an item, #![requires(name)] at the top of a module")) {
      this.syncPastAttribute();
      return undefined;
    }
    const attrTok = this.expect("Ident", "the attribute's word — 'cfg' selects a build variant, 'requires' states a contract, 'export' marks the host boundary, 'real_time' states the allocation-free law");
    if (attrTok === undefined) {
      // The reserved word spelled where the attribute's word belongs
      // (`#[derive(...)]` is the pin's future spelling): the expectation
      // above already refused it with the reserved-word message, so the
      // recovery skips the attribute and reports once.
      this.syncPastAttribute();
      return undefined;
    }
    const word = attrTok.text;
    if (word !== "cfg" && word !== "requires" && word !== "export" && word !== "repr" && word !== "real_time") {
      this.error(
        `unknown attribute '${word}' — the supported attribute forms are #[cfg(name)], #[cfg(not(name))], #[cfg(target(name))], #[requires(name)], #[export], #[export("jsName")], #[export(handle)], #[repr(packed)] and #[real_time] on an item, #![requires(name)] at the top of a module`,
        attrTok.span,
      );
      this.syncPastAttribute();
      return undefined;
    }
    // `#[real_time]` is a bare word like `#[export]` — no parentheses, no
    // name: the mark states the whole law, the checker's transitive proof
    // carries it. It rides items only (a function's law; the module-level
    // form stays #![requires(name)] alone).
    if (word === "real_time") {
      if (endTok !== startTok) {
        this.error(
          "the real-time mark rides items, not the module — #[real_time] marks one function's allocation law; the module-level form is #![requires(name)]",
          attrTok.span,
        );
        this.syncPastAttribute();
        return undefined;
      }
      if (this.at("LParen")) {
        this.error(
          "#[real_time] takes no parentheses — the mark is one bare word stating the whole law (the body and everything it calls allocate nothing and grow nothing)",
          attrTok.span,
        );
        this.syncPastAttribute();
        return undefined;
      }
      const rbracket = this.expect("RBracket", "']' closing the attribute");
      return {
        kind: "Attribute",
        attr: "real_time",
        negated: false,
        name: "",
        nameSpan: attrTok.span,
        span: mergeSpans(startTok.span, rbracket?.span ?? attrTok.span),
      };
    }
    // `#[export]`'s parentheses are OPTIONAL and carry the export's MODE,
    // never a capability name: the bare form exports under the item's own
    // rho name; a string renames the JS-facing export; the face identifier
    // `handle` / `value` spells how an annotated type's instances cross; the
    // bare word `worker` marks the long-running export (the glue answers a
    // Promise from a worker instance of the same module); the comma form
    // spells rename and worker together — `#[export("jsName", worker)]` —
    // the rename first.
    if (word === "export") {
      // The export mark rides ITEMS: a module has one host surface assembled
      // from its annotated items, not a mark of its own — the module-level
      // form is #![requires(name)] alone.
      if (endTok !== startTok) {
        this.error(
          "the export mark rides items, not the module — #[export] marks one pub fn, struct or enum; the module-level form is #![requires(name)]",
          attrTok.span,
        );
        this.syncPastAttribute();
        return undefined;
      }
      let rename: string | undefined;
      let renameSpan: Span | undefined;
      let worker = false;
      let mode: "handle" | "value" | undefined;
      let endSpan = attrTok.span;
      if (this.at("LParen")) {
        this.advance(); // '('
        if (this.at("StringLit")) {
          const strTok = this.advance();
          rename = unescapeStringLiteral(strTok.text);
          renameSpan = strTok.span;
          if (this.at("Comma")) {
            this.advance(); // ','
          }
        }
        if (this.at("Ident")) {
          const modeTok = this.advance();
          if (modeTok.text === "worker") {
            worker = true;
          } else if (modeTok.text === "handle" || modeTok.text === "value") {
            mode = modeTok.text as "handle" | "value";
          } else {
            this.error(
              `unknown export mode '${modeTok.text}' — the parentheses carry a JavaScript name in quotes (#[export("jsName")]), the face identifier handle or value (#[export(handle)] crosses the type's instances as live handles the host class holds and releases; #[export(value)] keeps the plain by-value object), or the bare word worker (#[export(worker)] runs the long export on a worker instance); the comma form spells rename and worker together (#[export("jsName", worker)])`,
              modeTok.span,
            );
            this.syncPastAttribute();
            return undefined;
          }
        }
        this.expect("RParen", "')' closing the export form — a quoted name, the face identifier, the worker word, or nothing");
      }
      const rbracket = this.expect("RBracket", "']' closing the attribute");
      const span = mergeSpans(startTok.span, rbracket?.span ?? endSpan);
      return {
        kind: "Attribute",
        attr: "export",
        negated: false,
        name: "",
        nameSpan: attrTok.span,
        ...(rename !== undefined ? { rename, renameSpan: renameSpan! } : {}),
        ...(mode !== undefined ? { mode } : {}),
        ...(worker ? { worker: true } : {}),
        span,
      };
    }
    // `#[repr(packed)]`: the packed memory-layout mark, structs only. The
    // parentheses carry one LAYOUT name — `packed`, the whole supported set
    // the message spells — and nothing else. The item-kind check lives in
    // parseItem (the attribute list precedes the item it rides, so the
    // parser cannot know the kind yet); a repr on any non-struct item
    // refuses there, keeping the parsed item so the report stays one line.
    if (word === "repr") {
      if (endTok !== startTok) {
        this.error(
          "the repr mark rides items, not the module — #[repr(packed)] marks one struct; the module-level form is #![requires(name)]",
          attrTok.span,
        );
        this.syncPastAttribute();
        return undefined;
      }
      if (!this.at("LParen")) {
        this.error(
          "'(' and a layout name — #[repr(packed)] is the supported form",
          attrTok.span,
        );
        this.syncPastAttribute();
        return undefined;
      }
      this.advance(); // '('
      const layoutTok = this.expect("Ident", "a layout name — 'packed' is the supported layout");
      if (layoutTok === undefined) {
        this.syncPastAttribute();
        return undefined;
      }
      if (layoutTok.text !== "packed") {
        this.error(
          `unknown repr layout '${layoutTok.text}' — the supported layouts are: packed (fields in declaration order at their byte widths, no padding, little-endian, alignment 1)`,
          layoutTok.span,
        );
      }
      this.expect("RParen", "')' closing the repr name");
      const rbracket = this.expect("RBracket", "']' closing the attribute");
      const span = mergeSpans(startTok.span, rbracket?.span ?? layoutTok.span);
      return {
        kind: "Attribute",
        attr: "repr",
        negated: false,
        name: layoutTok.text,
        nameSpan: layoutTok.span,
        span,
      };
    }
    if (!this.expect("LParen", "'(' and a capability name — for example #[cfg(simd)], #[cfg(target(browser))] or #[requires(threads)]")) {
      this.syncPastAttribute();
      return undefined;
    }
    let negated = false;
    if (word === "cfg" && this.at("Ident") && this.peek().text === "not" && this.peek(1).kind === "LParen") {
      negated = true;
      this.advance(); // 'not'
      this.advance(); // '('
    } else if (word === "requires" && this.at("Ident") && this.peek().text === "not") {
      // The one near-miss worth teaching at its own spot: the negative
      // selection is cfg's, not requires'.
      this.error(
        "requires carries a plain capability name — the negative selection is cfg's: #[cfg(not(name))] compiles the item only when the build lacks the feature",
        this.peek().span,
      );
      this.syncPastAttribute();
      return undefined;
    }
    // The target selection: `cfg(target(name))` — and its negative twin
    // `cfg(not(target(name)))` — reads `target` as the predicate's word, the
    // way `not` reads as the negation's. A feature name cannot collide (no
    // tier is named `target`), so the spelling is unambiguous.
    let isTarget = false;
    if (word === "cfg" && this.at("Ident") && this.peek().text === "target" && this.peek(1).kind === "LParen") {
      isTarget = true;
      this.advance(); // 'target'
      this.advance(); // '('
    } else if (word === "requires" && this.at("Ident") && this.peek().text === "target") {
      this.error(
        "requires carries a plain capability name — a target is cfg's selection: #[cfg(target(browser))] compiles the item only under that target",
        this.peek().span,
      );
      this.syncPastAttribute();
      return undefined;
    }
    const nameTok = this.expect(
      "Ident",
      isTarget
        ? `a target name — the build's targets: ${BUILD_TARGETS.join(", ")} (the manifest's [host].target names which one this build compiles for)`
        : `a capability name — the build's feature set: ${WASM_FEATURES.join(", ")}`,
    );
    if (nameTok === undefined) {
      this.syncPastAttribute();
      return undefined;
    }
    let name = nameTok.text;
    let nameEnd = nameTok.span;
    // `relaxed-simd`, `tail-call`: the hyphen-joined spellings read as one
    // capability name here (an identifier cannot carry '-' elsewhere). A
    // target name never carries one, so a hyphen there fails the same
    // validation every other unknown name does.
    // The continuation is any word-shaped token: identifier or keyword.
    while (this.at("Minus") && /^[A-Za-z0-9_]+$/.test(this.peek(1).text)) {
      this.advance(); // '-'
      const part = this.advance();
      name = `${name}-${part.text}`;
      nameEnd = part.span;
    }
    // A name outside the vocabulary refuses here and only here (E0100's
    // pointed voice). The attribute survives recovery with `refused` marked
    // so every downstream gate skips the spelling it cannot judge — the
    // refusal stays the one diagnostic for the name, never doubled by a
    // build gate re-reading what the parser just refused.
    let refused = false;
    if (isTarget) {
      if (!(BUILD_TARGETS as readonly string[]).includes(name)) {
        refused = true;
        this.error(
          `unknown target name '${name}' — the conditional-compilation targets are the build's targets: ${BUILD_TARGETS.join(", ")}; the manifest's [host].target names which one this build compiles for`,
          mergeSpans(nameTok.span, nameEnd),
        );
      }
    } else if (word === "cfg" && !(WASM_FEATURES as readonly string[]).includes(name) && !(CFG_MEMORY_FLAGS as readonly string[]).includes(name) && !(this.knownFeatures ?? []).includes(name)) {
      // The cfg vocabulary is the tiers plus the project features the
      // manifest's [features] table declares; without a manifest context
      // (`knownFeatures` undefined) the message stays the tier table alone —
      // the single-file build's law, unchanged.
      refused = true;
      const declared =
        this.knownFeatures !== undefined
          ? this.knownFeatures.length > 0
            ? ` — or a project feature the manifest's [features] table declares: ${this.knownFeatures.join(", ")}`
            : " — or a project feature declared in rho.toml's [features] table (the table names none yet)"
          : "";
      this.error(
        `unknown capability name '${name}' — the conditional-compilation names are the build's feature set: ${WASM_FEATURES.join(", ")}, the build's memory flags: ${CFG_MEMORY_FLAGS.join(", ")}${declared}`,
        mergeSpans(nameTok.span, nameEnd),
      );
    } else if (word === "requires" && !(WASM_FEATURES as readonly string[]).includes(name)) {
      refused = true;
      this.error(
        `unknown capability name '${name}' — requires states a wasm tier contract: ${WASM_FEATURES.join(", ")}`,
        mergeSpans(nameTok.span, nameEnd),
      );
    }
    this.expect("RParen", "')' after the capability name");
    if (isTarget) this.expect("RParen", "')' closing target(...)");
    if (negated) this.expect("RParen", "')' closing cfg(not(...))");
    const rbracket = this.expect("RBracket", "']' closing the attribute");
    const span = mergeSpans(startTok.span, rbracket?.span ?? nameEnd);
    return {
      kind: "Attribute",
      attr: word as Attribute["attr"],
      negated,
      ...(isTarget ? { isTarget: true } : {}),
      ...(refused ? { refused: true } : {}),
      name,
      nameSpan: nameTok.span,
      span,
    };
  }

  /**
   * The attribute run directly ahead of the cursor, if any. `allowBang`
   * marks the module-top position, the only one where the `#![...]` spelling
   * is legal.
   */
  private parseAttributeList(allowBang: boolean): Attribute[] {
    const out: Attribute[] = [];
    while (this.at("Hash")) {
      // At the module top only the `#!` spelling belongs to the file; an
      // item's `#[...]` run right after it is that first item's own — leave
      // it for parseItem.
      if (allowBang && this.peek(1).kind !== "Bang") break;
      const before = this.pos;
      const attr = this.parseAttribute(allowBang);
      if (attr !== undefined) out.push(attr);
      if (this.pos === before) break; // recovery made no progress
    }
    return out;
  }

  /** Skip to just past the attribute's closing ']' (or the next item start). */
  private syncPastAttribute(): void {
    while (!this.atEof() && !this.at("RBracket") && !ITEM_START_TOKENS.has(this.peek().kind)) {
      this.advance();
    }
    this.eat("RBracket");
  }

  private parseItem(): Item | undefined {
    const item = this.parseItemBody();
    // The repr mark rides structs only: the attribute list precedes the item
    // it annotates, so the item kind is known only now. The refusal keeps
    // the parsed item (its other attributes still apply), so the report
    // stays one line and recovery continues at the next item.
    if (item !== undefined && item.kind !== "StructDecl" && item.attributes?.some((a) => a.attr === "repr")) {
      this.error(
        "the #[repr(packed)] mark rides structs only — the packed memory layout names a struct's field placement; remove the attribute here",
        item.attributes.find((a) => a.attr === "repr")!.span,
      );
    }
    return item;
  }

  private parseItemBody(): Item | undefined {
    const startTok = this.peek();
    const attributes = this.parseAttributeList(false);
    let isPub = false;
    if (this.eat("Pub")) {
      isPub = true;
    }

    const kind = this.peek().kind;
    if (kind === "Fn" || (kind === "Async" && this.peek(1).kind === "Fn")) {
      return this.parseFnDecl(isPub, startTok.span, attributes);
    }
    // `value struct Name { ... }`: the data-layout trio's leading modifier,
    // spelled as a CONTEXTUAL keyword — `value` stays an ordinary identifier
    // everywhere else (parameters, pattern bindings, field accesses), and a
    // top-level item can never begin with an identifier, so `value struct`
    // at item position is unambiguous. `pub` may precede it like any item.
    if (kind === "Ident" && this.peek().text === "value" && this.peek(1).kind === "Struct") {
      this.advance(); // consume the contextual `value`
      return this.parseStructDecl(isPub, startTok.span, true, attributes);
    }
    if (kind === "Struct") {
      return this.parseStructDecl(isPub, startTok.span, false, attributes);
    }
    if (kind === "Enum") {
      return this.parseEnumDecl(isPub, startTok.span, attributes);
    }
    if (kind === "Trait") {
      return this.parseTraitDecl(isPub, startTok.span, attributes);
    }
    if (kind === "Impl" && !isPub) {
      return this.parseImplDecl(startTok.span, attributes);
    }
    // `ext[T] List[T] { ... }`: the extension block's word, spelled as a
    // CONTEXTUAL keyword like `value` above — `ext` is an ordinary identifier
    // everywhere else (a binding, a field, an expression), and a top-level
    // item can never begin with an identifier, so `ext` at item position is
    // unambiguous. `pub` may precede it like any item (and refuses — the
    // per-method `pub fn` spelling is the form's only visibility): the
    // refusal keeps the parsed block, so the methods still check and the
    // report stays one line.
    if (kind === "Ident" && this.peek().text === "ext") {
      if (isPub) {
        this.error(
          "an ext block cannot be 'pub' — its methods join the target type's surface through the ordinary method lookup; spell 'pub' on each method instead",
          this.prev().span,
        );
      }
      return this.parseExtDecl(startTok.span, attributes);
    }
    if (kind === "Import" && !isPub) {
      return this.parseImportDecl(attributes);
    }
    if (kind === "Const") {
      return this.parseConstDecl(isPub, startTok.span, attributes);
    }
    if (kind === "Extern") {
      // An extern is an import, never an export: `pub` has no meaning on it
      // (an import's externs are used qualified, like its functions). The
      // declaration still parses, so the one error stands without a cascade.
      if (isPub) {
        this.error(
          "an extern cannot be 'pub' — an extern imports a host function; 'pub' exports this module's own functions",
          this.prev().span,
        );
      }
      return this.parseExternDecl(attributes);
    }

    const got = this.peek();
    // An Invalid token (a character that starts no token) was already named
    // by the lexer's E0009 at this span; skip it without a second report.
    if (got.kind === "Invalid") {
      this.advance();
      return undefined;
    }
    this.error(
      `expected top-level item ('fn', 'struct', 'enum', 'trait', 'impl', 'import', 'const', or 'extern'), found ${this.tokenDesc(got)}`,
      got.span,
    );
    this.synchronizeItem();
    return undefined;
  }

  /**
   * `const NAME: T = EXPR;` — a top-level constant. The annotation is part of
   * the grammar (a constant has no inference: the type is the contract every
   * use site sees), the initializer is one expression the checker confines to
   * a scalar literal, and the semicolon is required. Inside a block `const`
   * never appears: `Const` rides the item-start tokens, so a stray one reads
   * as a missing `}` exactly like a stray `fn` — the block recovery takes it
   * without swallowing the rest of the file.
   */
  private parseConstDecl(isPub: boolean, startSpan: Span, attributes: Attribute[]): ConstDecl {
    this.advance(); // 'const'
    const nameTok = this.expect("Ident", "constant name after 'const'");
    const name = nameTok?.text ?? RECOVERY_NAME;
    const nameSpan = nameTok?.span ?? this.prev().span;
    const hasColon = this.expect(
      "Colon",
      "':' and a type after the constant's name — a constant must declare its type: 'const NAME: T = value;'",
    );
    // A missing ':' already reported above; the type parse at the same token
    // would only add "expected type, found '='" to the same span.
    const type: TypeExpr = hasColon
      ? this.parseTypeExpr()
      : { kind: "ErrorType", span: nameSpan };
    this.expect("Eq", "'=' and a literal initializer");
    const init = this.parseExpr(true);
    const semi = this.expect("Semi", "';' after the constant's initializer");
    const end = semi ? semi.span : init.span;
    const decl: ConstDecl = {
      kind: "ConstDecl",
      isPub,
      name,
      nameSpan,
      type,
      init,
      span: mergeSpans(startSpan, end),
    };
    if (attributes.length > 0) decl.attributes = attributes;
    return decl;
  }

  /**
   * `import "vector";` — the one module-binding declaration, its path
   * written as a string literal. The path resolves relative to the importing
   * file's directory; without an alias the module's name is the file's stem
   * and becomes the qualifier for its items (`vector.Item`).
   * `import "std/json" as j;` names the module in this file: the alias is an
   * ordinary identifier (a keyword cannot spell one — the identifier
   * expectation refuses it) that the checker and the project driver hold to
   * the module-name laws (reserved names, and no collision with this file's
   * top-level items).
   */
  private parseImportDecl(attributes: Attribute[]): ImportDecl {
    const start = this.advance().span;

    let path = "";
    const tok = this.peek();
    if (tok.kind === "StringLit") {
      this.advance();
      path = unescapeStringLiteral(tok.text);
    } else {
      this.error(
        `expected a module path string after 'import' (for example import "vector"), found ${this.tokenDesc(tok)}`,
        tok.span,
      );
    }

    // `as IDENT` names the module in this file. Anything that is not an
    // identifier (a keyword among them) refuses at the same position without
    // a cascade: the semicolon expectation below reuses the offending token.
    let alias: string | undefined;
    let aliasSpan: Span | undefined;
    if (this.eat("As")) {
      const nameTok = this.expect(
        "Ident",
        "an identifier after 'as' — the alias names the module in this file (for example import \"std/json\" as j)",
      );
      if (nameTok !== undefined) {
        alias = nameTok.text;
        aliasSpan = nameTok.span;
      }
    }

    const semi = this.expect("Semi", "';'");
    const end = semi ? semi.span : this.prev().span;
    const decl: ImportDecl = { kind: "ImportDecl", path, span: mergeSpans(start, end) };
    if (attributes.length > 0) decl.attributes = attributes;
    if (alias !== undefined && aliasSpan !== undefined) {
      decl.alias = alias;
      decl.aliasSpan = aliasSpan;
    }
    return decl;
  }

  /**
   * `extern "env" fn now() -> f64;` — a host function the compiled module
   * imports. The module name is a string literal (dots and any content are
   * allowed); the contextual `optional` mark may sit between it and `fn`;
   * the rest mirrors a function declaration's header, but there is no body:
   * the declaration ends at `;`. A `{` where the `;` belongs is the
   * natural grammar outcome (an extern cannot have a body) and its recovery
   * is bounded: everything up to the next top-level `;` or item keyword is
   * skipped, so the misspelling reports once.
   */
  private parseExternDecl(attributes: Attribute[]): ExternDecl | ExternTypeDecl {
    const start = this.advance().span;

    let module = "";
    const modTok = this.peek();
    if (modTok.kind === "StringLit") {
      this.advance();
      module = unescapeStringLiteral(modTok.text);
    } else {
      this.error(
        `expected the extern's module name as a string literal (for example "env"), found ${this.tokenDesc(modTok)}`,
        modTok.span,
      );
    }

    // The handle form (`extern "ns" type Name;` / `extern "ns" class Name
    // { ... }`): the contextual `type`/`class`
    // word right after the module string picks the opaque-reference
    // declaration; anything else keeps the function path.
    const formTok = this.peek();
    if (formTok.kind === "Ident" && (formTok.text === "type" || formTok.text === "class")) {
      return this.parseExternTypeDecl(formTok.text === "class", attributes);
    }

    // The optional mark: `extern "env" optional fn now();` — the host may
    // omit the function (no wasm import exists; the loader binds the
    // exported optional-extern table instead). And the throws mark:
    // `extern "dom" throws fn parse(s: string) -> i32;` — the boundary
    // catches the group's host exceptions into the extern's own Result.
    // Both words are contextual identifiers exactly here: between the
    // module name and `fn`, in either order; anything else falls through to
    // the `fn` expectation's own error, so `extern "env" optionall fn`
    // reports once.
    let optional: boolean | undefined;
    let throws: boolean | undefined;
    let isAsync: boolean | undefined;
    for (;;) {
      const markTok = this.peek();
      if (markTok.kind === "Ident" && markTok.text === "optional" && optional === undefined) {
        this.advance();
        optional = true;
        continue;
      }
      if (markTok.kind === "Ident" && markTok.text === "throws" && throws === undefined) {
        this.advance();
        throws = true;
        continue;
      }
      // The async mark: `extern "host" async fn fetch(url: string) -> string;`
      // — the word is the lexer's keyword token, exactly like `fn` itself.
      if (markTok.kind === "Async" && isAsync === undefined) {
        this.advance();
        isAsync = true;
        continue;
      }
      break;
    }

    this.expect("Fn", "'fn' after the extern's module name");
    const nameTok = this.expect("Ident", "function name");
    const name = nameTok?.text ?? RECOVERY_NAME;
    const nameSpan = nameTok?.span ?? this.peek().span;
    // Type parameters are parsed for a clean `]` recovery but always rejected
    // by the checker: monomorphization has no host function to instantiate.
    const typeParams = this.parseTypeParams(false);
    const params = this.parseParamList();

    let returnType: TypeExpr | undefined;
    if (this.eat("Arrow")) {
      returnType = this.parseTypeExpr();
    }

    const semi = this.expect("Semi", "';' after extern declaration (no body)");
    if (semi === undefined) {
      // Skip a miswritten body up to the statement boundary or the next item,
      // so the one error stands instead of a cascade from the stray braces.
      while (!this.atEof() && !this.at("Semi") && !ITEM_START_TOKENS.has(this.peek().kind)) {
        this.advance();
      }
      this.eat("Semi");
    }
    const end = semi ? semi.span : this.prev().span;
    const decl: ExternDecl = {
      kind: "ExternDecl",
      module,
      name,
      nameSpan,
      params,
      span: mergeSpans(start, end),
    };
    if (attributes.length > 0) decl.attributes = attributes;
    if (optional) decl.optional = true;
    if (throws) decl.throws = true;
    if (isAsync) decl.async = true;
    if (typeParams !== undefined) {
      decl.typeParams = typeParams.names;
      if (typeParams.bounds !== undefined) decl.typeParamBounds = typeParams.bounds;
    }
    if (returnType !== undefined) decl.returnType = returnType;
    return decl;
  }

  /**
   * `extern "ns" type Name;` and `extern "ns" class Name { members }` —
   * the opaque host-object declarations. The bare `type` form
   * ends at `;`; the `class` form carries a body whose members mirror the
   * host surface: `new(params);` (the constructor), `static fn name(...);`
   * (a static), `fn name(self, ...);` (a method, the receiver spelled
   * `self` first), `get name() -> T;` and `set name(value: T);` (the
   * accessors). Members end at `;` — none carries a rho body. A stray body
   * brace recovers to the member boundary, so the one error stands.
   */
  private parseExternTypeDecl(isClass: boolean, attributes: Attribute[]): ExternTypeDecl {
    const start = this.prev().span; // the module string's span, advanced past
    const formTok = this.prev();
    this.advance(); // the `type`/`class` word
    const nameTok = this.expect("Ident", isClass ? "class name" : "type name");
    const name = nameTok?.text ?? RECOVERY_NAME;
    const nameSpan = nameTok?.span ?? this.peek().span;
    const members: ExternTypeMember[] = [];
    let end: Span | undefined;
    if (!isClass) {
      const semi = this.expect("Semi", "';' after the extern type declaration");
      end = semi?.span ?? this.prev().span;
    } else {
      const brace = this.expect("LBrace", "'{' to open the extern class's member list (or spell the bare 'extern \"ns\" type Name;' form)");
      if (brace !== undefined) {
        while (!this.atEof() && !this.at("RBrace")) {
          const member = this.parseExternTypeMember();
          if (member !== undefined) members.push(member);
        }
        const closing = this.expect("RBrace", "'}' to close the extern class's member list");
        end = closing?.span ?? this.prev().span;
      } else {
        end = this.prev().span;
      }
    }
    const decl: ExternTypeDecl = {
      kind: "ExternTypeDecl",
      ns: unescapeStringLiteral(formTok.text),
      isClass,
      name,
      nameSpan,
      members,
      span: mergeSpans(start, end),
    };
    if (attributes.length > 0) decl.attributes = attributes;
    return decl;
  }

  /**
   * One extern class member, up to its `;`. The member kind is the
   * contextual head: `new` (the constructor), `static` (a static follows),
   * `get` (the accessor read), `set` (the accessor write), or `fn` (a
   * method). Everything else reports once and skips to the member
   * boundary, so a misspelled head cannot cascade.
   */
  private parseExternTypeMember(): ExternTypeMember | undefined {
    const headTok = this.peek();
    if (headTok.kind === "Fn") {
      this.advance();
      const nameTok = this.expect("Ident", "method name");
      const name = nameTok?.text ?? RECOVERY_NAME;
      const nameSpan = nameTok?.span ?? this.peek().span;
      const params = this.parseParamList();
      let returnType: TypeExpr | undefined;
      if (this.eat("Arrow")) returnType = this.parseTypeExpr();
      const semi = this.expect("Semi", "';' after the method declaration (a member carries no body)");
      this.skipExternMemberRemainder();
      const span = mergeSpans(nameSpan, semi?.span ?? this.prev().span);
      return { kind: "method", name, nameSpan, params, ...(returnType !== undefined ? { returnType } : {}), span };
    }
    if (headTok.kind === "Ident" && headTok.text === "new") {
      const nameSpan = headTok.span;
      this.advance();
      const params = this.parseParamList();
      if (this.eat("Arrow")) {
        this.error("a constructor declares no result type — it builds the class's own handle", this.prev().span);
        this.parseTypeExpr();
      }
      const semi = this.expect("Semi", "';' after the constructor declaration");
      this.skipExternMemberRemainder();
      const span = mergeSpans(nameSpan, semi?.span ?? this.prev().span);
      return { kind: "constructor", params, span };
    }
    if (headTok.kind === "Ident" && headTok.text === "static") {
      this.advance();
      const fnTok = this.expect("Fn", "'fn' after 'static'");
      if (fnTok === undefined) {
        this.skipExternMemberRemainder();
        return undefined;
      }
      const nameTok = this.expect("Ident", "static member name");
      const name = nameTok?.text ?? RECOVERY_NAME;
      const nameSpan = nameTok?.span ?? this.peek().span;
      const params = this.parseParamList();
      let returnType: TypeExpr | undefined;
      if (this.eat("Arrow")) returnType = this.parseTypeExpr();
      const semi = this.expect("Semi", "';' after the static member declaration");
      this.skipExternMemberRemainder();
      const span = mergeSpans(nameSpan, semi?.span ?? this.prev().span);
      return { kind: "static", name, nameSpan, params, ...(returnType !== undefined ? { returnType } : {}), span };
    }
    if (headTok.kind === "Ident" && headTok.text === "get") {
      const nameSpan = headTok.span;
      this.advance();
      const nameTok = this.expect("Ident", "accessor name");
      const name = nameTok?.text ?? RECOVERY_NAME;
      // The empty parens are the canonical spelling (`get name() -> T;`);
      // a parameter spelled inside refuses — the read carries the receiver
      // only. The recovery skips to the member boundary.
      if (this.at("LParen")) {
        const params = this.parseParamList();
        if (params.length > 0) {
          this.error("a getter takes no parameters — the read carries the receiver only", headTok.span);
        }
      }
      let returnType: TypeExpr | undefined;
      if (this.eat("Arrow")) returnType = this.parseTypeExpr();
      const semi = this.expect("Semi", "';' after the getter declaration");
      this.skipExternMemberRemainder();
      const span = mergeSpans(nameSpan, semi?.span ?? this.prev().span);
      return { kind: "getter", name, nameSpan, ...(returnType !== undefined ? { returnType } : {}), span };
    }
    if (headTok.kind === "Ident" && headTok.text === "set") {
      const nameSpan = headTok.span;
      this.advance();
      const nameTok = this.expect("Ident", "accessor name");
      const name = nameTok?.text ?? RECOVERY_NAME;
      const params = this.parseParamList();
      if (this.at("Arrow")) {
        this.error("a setter declares no result type — the write answers unit", this.peek().span);
        this.advance();
        this.parseTypeExpr();
      }
      const semi = this.expect("Semi", "';' after the setter declaration");
      this.skipExternMemberRemainder();
      const span = mergeSpans(nameSpan, semi?.span ?? this.prev().span);
      const fallback: Param = {
        name: RECOVERY_NAME,
        nameSpan,
        type: { kind: "NamedType", name: "i32", typeArgs: [], span: nameSpan },
        span: mergeSpans(nameSpan, nameSpan),
      };
      const param = params[0] ?? fallback;
      if (params.length !== 1) {
        this.error("a setter takes exactly one parameter — the written value", nameSpan);
      }
      return { kind: "setter", name, nameSpan, param, span };
    }
    this.error(
      `expected a class member ('new', 'static fn', 'fn', 'get' or 'set'), found ${this.tokenDesc(headTok)}`,
      headTok.span,
    );
    this.skipExternMemberRemainder();
    return undefined;
  }

  /** Skip a member's stray remainder to its `;` or the next member head. */
  private skipExternMemberRemainder(): void {
    while (!this.atEof() && !this.at("Semi") && !this.at("RBrace")) {
      const t = this.peek();
      if (
        t.kind === "Ident" && (t.text === "new" || t.text === "static" || t.text === "get" || t.text === "set")
      ) {
        return; // the next member head: leave it for the loop
      }
      if (t.kind === "Fn") return;
      this.advance();
    }
    this.eat("Semi");
  }

  /**
   * A `where T: Draw, U: Hashable` clause after a declaration's parameters is
   * the not-yet-language shape Rust users reach for: rho spells bounds on the
   * type parameters themselves (`fn f[T: Draw](...)`). One diagnostic, then
   * the clause is consumed whole (the bounded-parameter list grammar, up to
   * the body's `{`), so the declaration parses on and one diagnostic stands
   * instead of a cascade off every token of the clause.
   */
  private parseWhereClauseRecovery(): void {
    if (!(this.at("Ident") && this.peek().text === "where")) return;
    const start = this.advance().span;
    this.error(
      "there are no 'where' clauses yet — spell the bounds on the type parameters themselves: 'fn f[T: Draw + Hashable](...)'",
      start,
    );
    while (!this.at("LBrace") && !this.atEof()) {
      const before = this.pos;
      if (this.peek().kind === "Ident" || this.peek().kind === "Mut") this.advance();
      if (this.eat("Colon")) {
        while (!this.at("Comma") && !this.at("LBrace") && !this.atEof()) this.advance();
      }
      if (!this.eat("Comma")) {
        while (!this.at("LBrace") && !this.atEof() && this.pos !== before) this.advance();
        break;
      }
      if (this.pos === before) break;
    }
  }

  /**
   * Parse the `[T, U: Draw + Hashable]` type parameter list of a declaration.
   * Returns every parameter's bare name — the plain type parameters AND the
   * `const N: i32` value parameters, in written order — plus the const
   * parameters' own declarations, the phantom parameters' names (the
   * contextual `phantom` marker before a plain parameter's name), and, when
   * at least one plain parameter carries a `: Trait (+ Trait)*` bound, the
   * bounds as written. A `const` parameter takes no trait bound (its
   * argument is a value the type system compares, never a type a trait impl
   * satisfies); the `const` keyword and the `: Type` are its whole head. The
   * `phantom` marker is legal only in a struct's or an enum's list — the one
   * declaration family whose appearance law needs the escape — and refused
   * with the teaching word everywhere else.
   */
  private parseTypeParams(allowPhantom: boolean): {
    names: string[];
    constParams?: ConstParamDecl[];
    bounds?: TypeParamBound[];
    phantoms?: string[];
  } | undefined {
    if (!this.eat("LBracket")) return undefined;
    const params: string[] = [];
    let constParams: ConstParamDecl[] | undefined;
    let bounds: TypeParamBound[] | undefined;
    let phantoms: string[] | undefined;
    while (!this.at("RBracket") && !this.atEof()) {
      if (this.at("Const")) {
        this.advance(); // 'const'
        const nameTok = this.expect("Ident", "const parameter name");
        if (!nameTok) break;
        const name = nameTok.text;
        const nameSpan = nameTok.span;
        this.expect("Colon", "':' after the const parameter's name — spell its scalar type: 'const N: i32'");
        const ptype = this.parseTypeExpr();
        constParams = constParams ?? [];
        constParams.push({ name, nameSpan, type: ptype });
        params.push(name);
        if (!this.eat("Comma")) break;
        continue;
      }
      // The phantom marker: the contextual word `phantom` before a plain
      // parameter's name (`struct W[T, phantom M]`). Read as a marker only
      // when a name follows it — a parameter actually NAMED `phantom`
      // (`struct W[phantom]`) parses as the name, exactly like every other
      // contextual keyword in the grammar.
      let phantom = false;
      if (this.at("Ident") && this.peek().text === "phantom" && this.peek(1).kind === "Ident") {
        if (!allowPhantom) {
          this.error(
            "the 'phantom' marker belongs to a struct's or an enum's parameter list — a parameter of a fn, a trait or an impl block needs no marker, because the appearance law never runs on it; drop 'phantom' here",
            this.peek().span,
          );
        }
        phantom = true;
        this.advance(); // 'phantom'
      }
      const tok = this.expect("Ident", "type parameter name");
      if (!tok) break;
      params.push(tok.text);
      if (phantom) {
        phantoms = phantoms ?? [];
        phantoms.push(tok.text);
      }
      if (this.eat("Colon")) {
        const traits: { name: string; nameSpan: Span; assoc?: AssocConstraint[] }[] = [];
        while (!this.at("RBracket") && !this.atEof()) {
          const traitTok = this.expect("Ident", "trait name in bound");
          if (traitTok) {
            // A bound may name a trait of an imported unit, like every
            // qualified type: `T: json.ToJson`. The head resolves through
            // the import map at the merge, the same law an impl header or
            // a `dyn Trait` spelling follows.
            let name = traitTok.text;
            let nameSpan = traitTok.span;
            while (this.at("Dot") && this.peek(1).kind === "Ident") {
              this.advance();
              const seg = this.expect("Ident", "trait name after '.' in bound");
              if (!seg) break;
              name = `${name}.${seg.text}`;
              nameSpan = mergeSpans(nameSpan, seg.span);
            }
            // Associated-type constraints ride the bound's brackets:
            // `T: Iter[Item = i32]` pins the binding every satisfying impl
            // must make. Inside the brackets the grammar is `Name = Type`
            // pairs — a trait takes no ordinary type arguments, so a type
            // expression there is the constraint misspelling and is refused
            // with the pair shape named.
            let assoc: AssocConstraint[] | undefined;
            if (this.at("LBracket")) {
              this.advance(); // '['
              assoc = [];
              while (!this.at("RBracket") && !this.atEof()) {
                const memberTok = this.expect("Ident", "associated type name in the bound's constraint");
                if (!memberTok) break;
                if (!this.eat("Eq")) {
                  this.error(
                    `a bound's associated-type constraint is 'Name = Type': write 'Iter[${memberTok.text} = i32]' — a trait takes no plain type arguments, so a bare type names nothing here`,
                    this.peek().span,
                  );
                }
                const constraintType = this.parseTypeExpr();
                assoc.push({
                  name: memberTok.text,
                  nameSpan: memberTok.span,
                  type: constraintType,
                });
                if (!this.eat("Comma")) break;
              }
              this.expect("RBracket", "']' after the bound's constraints");
            }
            traits.push(assoc !== undefined && assoc.length > 0 ? { name, nameSpan, assoc } : { name, nameSpan });
          }
          if (!this.eat("Plus")) break;
        }
        if (traits.length > 0) {
          bounds = bounds ?? [];
          bounds.push({ param: tok.text, traits });
        }
      }
      if (!this.eat("Comma")) break;
    }
    this.expect("RBracket", "']'");
    const out: { names: string[]; constParams?: ConstParamDecl[]; bounds?: TypeParamBound[]; phantoms?: string[] } = {
      names: params,
    };
    if (constParams !== undefined) out.constParams = constParams;
    if (bounds !== undefined) out.bounds = bounds;
    if (phantoms !== undefined) out.phantoms = phantoms;
    return out;
  }

  private parseParamList(): Param[] {
    const params: Param[] = [];
    // The trailing-default law's state: once one parameter carries `= expr`,
    // every later parameter must too (`sawDefault`), and the violation's
    // message names the defaulted parameter ahead of it (`prevName`). The
    // variadic law's state rides beside it: once one parameter carries `...`
    // (`sawVariadic`), every later parameter is the refusal's own evidence,
    // named against the variadic one (`variadicName`).
    let sawDefault = false;
    let prevName = "";
    let sawVariadic = false;
    let variadicName = "";
    this.expect("LParen", "'('");
    // `fn f( -> T { ... }` — the `(` is stray (or a parameter name was never
    // written): the shape's one diagnostic fires here, the return type still
    // parses below, and the ')' demand is dropped — asking for it at the
    // arrow would only repeat the complaint at the next token.
    let emptyArrowList = false;
    while (!this.at("RParen") && !this.atEof() && !this.at("LBrace")) {
      const before = this.pos;
      if (this.at("Arrow") && params.length === 0) {
        this.error(
          "expected parameter name, found '->' — if the function takes no parameters, drop the '(' before '->' and write 'fn f() -> i32'; otherwise write the parameter's name",
          this.peek().span,
        );
        emptyArrowList = true;
        break;
      }
      // `mut` — the binding mutability modifier. `mut` is the grammar's
      // existing keyword (`let mut`, §3), spelled before the binding it
      // relaxes. On the bare `self` binding it marks the `mut self` receiver
      // of a mutating method; on an ordinary parameter (`mut xs: Array[T]`)
      // it declares a binding the body writes through — a parameter is a
      // binding like any other. A `mut` before anything that is not a
      // parameter name is refused with the two legal spellings named.
      let mutSelf = false;
      let mutBinding = false;
      let mutSpan: Span | undefined;
      if (this.at("Mut")) {
        const mutTok = this.advance();
        mutSpan = mutTok.span;
        if (this.at("Ident") && this.peek().text === "self") {
          mutSelf = true;
        } else if (this.at("Ident")) {
          mutBinding = true;
        } else {
          this.error(
            `'mut' on a parameter is spelled before the binding it relaxes — 'mut self' for a mutating method's receiver, or 'mut ${this.peek().text ?? "?"}: T' for a parameter the body writes through`,
            mutTok.span,
          );
        }
      }
      const pName = this.expect("Ident", "parameter name");
      if (!pName) {
        while (!this.at("Comma") && !this.at("RParen") && !this.at("LBrace") && !this.atEof()) {
          this.advance();
        }
        if (this.eat("Comma")) continue;
        break;
      }
      if (pName.text === "self" && !this.at("Colon")) {
        // The receiver has no written type, but the `= expr` suffix still
        // parses (a defaulted `self` is refused by the checker with its own
        // pointed message, never a stray-syntax pileup).
        let selfDefault: Expr | undefined;
        if (this.eat("Eq") !== undefined) {
          selfDefault = this.parseExpr(true);
        }
        params.push({
          name: "self",
          nameSpan: pName.span,
          type: { kind: "NamedType", name: "Self", typeArgs: [], span: pName.span },
          isSelf: true,
          ...(mutSelf ? { mutSelf: true } : {}),
          ...(selfDefault !== undefined ? { defaultValue: selfDefault } : {}),
          span: mutSelf && mutSpan !== undefined ? mergeSpans(mutSpan, pName.span) : pName.span,
        });
      } else {
        // A `mut` before the name declares a binding the body writes through;
        // a misplaced `mut` (never before a name) already fired its error and
        // leaves the parameter ordinary.
        this.expect("Colon", "':' after parameter name");
        const pType = this.parseTypeExpr();
        // The variadic marker, `rest: T...`: the type parses whole first
        // (maximal munch would otherwise read the `...` of `Array[T]...` as
        // the array's own syntax), then the Ellipsis marks the parameter as
        // the call site's rest. Only the TRAILING shape is a syntax law: a
        // parameter after a variadic one leaves the marker nothing to gather,
        // so the refusal names both parameters. Whether this variadic
        // parameter is legal where it stands (a free function's trailing
        // parameter, never a closure's, an extern's or a trait
        // requirement's) is the checker's law.
        let variadic = false;
        const ellipsis = this.eat("Ellipsis");
        if (ellipsis !== undefined) {
          variadic = true;
          sawVariadic = true;
          variadicName = pName.text;
        } else if (sawVariadic) {
          this.error(
            `a parameter cannot follow '${variadicName}' (the variadic one): '...' gathers the call's remaining arguments, so the variadic parameter is the last — move '${pName.text}' before '${variadicName}'`,
            pName.span,
          );
        }
        // A trailing parameter may carry a default: `= expr`. The expression
        // parses in full (its constant law is the checker's E0207, not the
        // parser's); only the TRAILING shape is a syntax law — once one
        // parameter carries a default, every parameter after it must too, or
        // the omitted-argument reading would be ambiguous at call sites.
        let defaultValue: Expr | undefined;
        const eq = this.eat("Eq");
        if (eq !== undefined) {
          if (variadic) {
            this.error(
              `a variadic parameter cannot carry a default: '${pName.text}: ${"..."}` +
                " gathers the call's remaining arguments, so there is nothing to omit — drop the '= expr'",
              ellipsis?.span ?? pType.span,
            );
            defaultValue = this.parseExpr(true);
          } else {
            defaultValue = this.parseExpr(true);
            sawDefault = true;
          }
        } else if (sawDefault) {
          this.error(
            `a parameter without a default cannot follow '${prevName}' (which has one): default parameters are trailing — give this parameter its own '= expr' default or move it before '${prevName}'`,
            pName.span,
          );
        }
        params.push({
          name: pName.text,
          nameSpan: pName.span,
          type: pType,
          ...(defaultValue !== undefined ? { defaultValue } : {}),
          ...(mutBinding ? { mutBinding: true } : {}),
          ...(variadic ? { variadic: true } : {}),
          span:
            mutSpan !== undefined
              ? mergeSpans(mutSpan, ellipsis?.span ?? pType.span)
              : mergeSpans(pName.span, ellipsis?.span ?? pType.span),
        });
        prevName = pName.text;
      }
      if (!this.eat("Comma")) {
        break;
      }
      if (this.pos === before) break;
    }
    if (!emptyArrowList) {
      this.expect("RParen", "')'");
    }
    return params;
  }

  private parseTraitDecl(isPub: boolean, startSpan: Span, attributes: Attribute[]): TraitDecl {
    this.expect("Trait", "'trait'");
    const nameTok = this.expect("Ident", "trait name");
    const name = nameTok?.text ?? RECOVERY_NAME;
    const nameSpan = nameTok?.span ?? this.peek().span;
    // The supertrait list: `trait Shape: Show` or `trait S: A, B`. Each name
    // is a type position (module-qualified spellings ride the project merge's
    // rewrite); the list ends at the body's `{`, which starts no type, so the
    // comma-separated read is the whole shape. Resolution and the impl law
    // live in the checker.
    let supertraits: TypeExpr[] | undefined;
    if (this.at("Colon")) {
      this.advance();
      supertraits = [];
      for (;;) {
        supertraits.push(this.parseTypeExpr());
        if (this.eat("Comma")) continue;
        break;
      }
    }
    this.expect("LBrace", "'{'");

    const assocTypes: AssocTypeDecl[] = [];
    const assocConsts: AssocConstDecl[] = [];
    const methods: TraitMethodSig[] = [];
    while (!this.at("RBrace") && !this.atEof()) {
      const before = this.pos;
      // A `pub` inside a trait body is the trait-visibility law's one
      // refusal: a trait member has no visibility of its own — a method
      // inherits the trait's, whose `pub` spells the whole surface — so the
      // modifier refuses with the two fixes named (delete it here, or move
      // it to the trait declaration). The member still parses: the `pub` is
      // consumed and dropped, so the body's remaining members read on and
      // the report stays the one line. The structured `data` is the quick
      // fix layer's key — the language server deletes the modifier.
      if (this.at("Pub")) {
        const pubTok = this.advance();
        const isMethod = this.at("Fn");
        this.error(
          isMethod
            ? "a trait method takes no 'pub' — a method has no visibility of its own and inherits the trait's: delete 'pub' here, and spell 'pub' on the trait declaration if the trait is meant to be public"
            : "a trait member takes no 'pub' — the members inherit the trait's visibility: delete 'pub' here, and spell 'pub' on the trait declaration if the trait is meant to be public",
          pubTok.span,
          "E0100",
          { data: { fix: "remove-pub-modifier", scope: "trait-body" } },
        );
      }
      // The trait body's non-method members: the associated type (`type
      // Item;`) and the associated const (`const CAP: i32;`). Both are
      // REQUIREMENTS — the impls bind them (`type Item = i32;`, `const CAP:
      // i32 = 64;`), so the trait's own spelling takes no value and no `=`
      // of any kind: an initializer here is refused with the impl-side
      // spelling named, one diagnostic, and the member parses on.
      if (this.at("Ident") && this.peek().text === "type" && this.peek(1).kind === "Ident") {
        const kw = this.advance(); // 'type'
        const nameTok = this.expect("Ident", "associated type name");
        const name = nameTok?.text ?? RECOVERY_NAME;
        const nameSpan = nameTok?.span ?? kw.span;
        // The bound list after the name (`type Compute: Numeric;`): every
        // impl's binding must implement each bound trait, and the
        // projection's own members (`Self.Compute.Vec`) resolve through the
        // bounds the declaration carries. The shape is the type parameter's
        // bound list — trait names, `+`-separated — and a binding's `=`
        // keeps the impl-side spelling refusal below.
        let bounds: { name: string; nameSpan: Span }[] | undefined;
        if (this.eat("Colon")) {
          bounds = [];
          while (!this.at("Semi") && !this.at("RBrace") && !this.atEof()) {
            const traitTok = this.expect("Ident", "trait name in the bound");
            if (!traitTok) break;
            let tName = traitTok.text;
            let tSpan = traitTok.span;
            while (this.at("Dot") && this.peek(1).kind === "Ident") {
              this.advance();
              const seg = this.expect("Ident", "trait name after '.' in bound");
              if (!seg) break;
              tName = `${tName}.${seg.text}`;
              tSpan = mergeSpans(tSpan, seg.span);
            }
            bounds.push({ name: tName, nameSpan: tSpan });
            if (!this.eat("Plus")) break;
          }
        }
        if (this.at("Eq")) {
          this.error(
            "an associated type in a trait body takes no default — every impl of the trait binds it: write 'type " + name + ";' here and 'type " + name + " = <the type>;' in the impl",
            this.peek().span,
          );
          this.advance();
          if (!this.at("Semi") && !this.at("RBrace")) this.parseTypeExpr();
        }
        const semi = this.eat("Semi");
        if (semi === undefined) {
          this.error(`expected ';' after the associated type declaration`, this.peek().span);
        }
        assocTypes.push({
          kind: "AssocTypeDecl",
          name,
          nameSpan,
          ...(bounds !== undefined ? { bounds } : {}),
          span: mergeSpans(kw.span, semi?.span ?? this.prev().span),
        });
        if (this.pos === before) this.advance();
        continue;
      }
      if (this.at("Const")) {
        const kw = this.advance(); // 'const'
        const nameTok = this.expect("Ident", "associated const name");
        const name = nameTok?.text ?? RECOVERY_NAME;
        const nameSpan = nameTok?.span ?? kw.span;
        this.expect("Colon", "':' after the associated const name");
        const memberType = this.parseTypeExpr();
        if (this.at("Eq")) {
          this.error(
            "an associated const in a trait body takes no value — the impls set it: write 'const " + name + ": <type>;' here and 'const " + name + ": <type> = <value>;' in the impl",
            this.peek().span,
          );
          this.advance();
          if (!this.at("Semi") && !this.at("RBrace")) this.parseExpr(true);
        }
        const semi = this.eat("Semi");
        if (semi === undefined) {
          this.error(`expected ';' after the associated const declaration`, this.peek().span);
        }
        assocConsts.push({
          kind: "AssocConstDecl",
          name,
          nameSpan,
          type: memberType,
          span: mergeSpans(kw.span, semi?.span ?? this.prev().span),
        });
        if (this.pos === before) this.advance();
        continue;
      }
      const fnTok = this.expect("Fn", "'fn' in trait declaration");
      if (!fnTok) {
        this.advance();
        continue;
      }
      const mNameTok = this.expect("Ident", "method name");
      const mName = mNameTok?.text ?? RECOVERY_NAME;
      const mNameSpan = mNameTok?.span ?? this.peek().span;
      // The requirement method's own type parameters (`fn parse[T: Show](self,
      // s: string) -> T;`): the same bracketed list a fn's or struct's takes,
      // bounds included. The parameters are the requirement's own signature
      // variables — every impl serving the requirement declares the same
      // count of its own — and the declaration-time laws (duplicates, const
      // parameters, bounds) live in the checker, the same split the impl
      // methods' own parameters follow.
      const typeParams = this.parseTypeParams(false);
      const params = this.parseParamList();
      let returnType: TypeExpr | undefined;
      if (this.eat("Arrow")) {
        returnType = this.parseTypeExpr();
      }
      // The default body: `fn m(self) -> i32 { ... }` in the trait itself.
      // An impl that omits the method inherits it — the checker synthesizes
      // the impl-side method from the trait's signature and this body, so
      // the body checks exactly like a written impl method. A MALFORMED one
      // (a broken block, a stray token after it) reports once — the block's
      // own parse error, or the missing `;`'s single word below — and the
      // trait's remaining members parse on, never a cascade off every token
      // inside the block.
      let body: BlockExpr | undefined;
      if (this.at("LBrace")) {
        body = this.parseBlockExpr();
      }
      const semi = this.eat("Semi");
      if (body === undefined && semi === undefined) {
        // The missing terminator answers once — and only where no member
        // follows: a `}` closing the trait, or the next member's own keyword,
        // is the recovery the requirement form always tolerated (one line's
        // `;` missing never cascades into a fake diagnostic).
        const at = this.peek();
        const startsMember =
          at.kind === "Fn" || at.kind === "Const" || (at.kind === "Ident" && at.text === "type");
        if (!startsMember && at.kind !== "RBrace" && !this.atEof()) {
          this.error(
            `expected ';' or a default body after the trait method's signature — write 'fn ${mName}(...);' for the requirement form, or 'fn ${mName}(...) { ... }' for the default the impls inherit`,
            at.span,
          );
        }
      }
      const endSpan = semi?.span ?? body?.span ?? returnType?.span ?? this.prev().span;
      const sig: TraitMethodSig =
        returnType !== undefined
          ? { name: mName, nameSpan: mNameSpan, params, returnType, span: mergeSpans(fnTok.span, endSpan) }
          : { name: mName, nameSpan: mNameSpan, params, span: mergeSpans(fnTok.span, endSpan) };
      if (body !== undefined) sig.body = body;
      if (typeParams !== undefined) {
        sig.typeParams = typeParams.names;
        if (typeParams.constParams !== undefined) sig.constParams = typeParams.constParams;
        if (typeParams.bounds !== undefined) sig.typeParamBounds = typeParams.bounds;
      }
      methods.push(sig);
      if (this.pos === before) this.advance();
    }

    const rbrace = this.expect("RBrace", "'}'");
    const endSpan = rbrace ? rbrace.span : this.prev().span;
    const decl: TraitDecl = {
      kind: "TraitDecl",
      isPub,
      name,
      nameSpan,
      methods,
      span: mergeSpans(startSpan, endSpan),
    };
    if (supertraits !== undefined && supertraits.length > 0) decl.supertraits = supertraits;
    if (assocTypes.length > 0) decl.assocTypes = assocTypes;
    if (assocConsts.length > 0) decl.assocConsts = assocConsts;
    if (attributes.length > 0) decl.attributes = attributes;
    return decl;
  }

  private parseImplDecl(startSpan: Span, attributes: Attribute[]): ImplDecl {
    this.expect("Impl", "'impl'");
    // The block's own parameter list (`impl[T: Dtype] NdArray[T]`): the
    // bounded-impl spelling, the same grammar a struct's or an fn's list
    // takes (bounds included). The bracket ALWAYS begins the list — an impl
    // target can never legally be a fixed-array type — so a parameter that
    // names a builtin type is the near-miss the parser teaches here, never a
    // late shadow error from the checker.
    const blockParams = this.parseTypeParams(false);
    if (blockParams !== undefined) {
      for (const name of blockParams.names) {
        if (IMPL_PARAM_TYPE_NEAR_MISS.has(name)) {
          this.error(
            `type parameter '${name}' of the impl block shadows the type '${name}' — 'impl [' always begins the block's parameter list ('impl[T: Bound] Target[T]'), because an impl target is never a fixed-array type; the brackets never carry the target`,
            this.peek().span,
          );
        }
      }
    }
    const firstType = this.parseTypeExpr();
    let traitName: string | undefined;
    let traitNameSpan: Span | undefined;
    let traitTypeArgs: TypeExpr[] | undefined;
    let targetType: TypeExpr;

    if (this.eat("For")) {
      if (firstType.kind === "NamedType") {
        traitName = firstType.name;
        traitNameSpan = firstType.span;
        // Type arguments on the trait name (`impl From[E] for F`) ride along;
        // the checker decides which traits may carry them.
        if (firstType.typeArgs.length > 0) traitTypeArgs = firstType.typeArgs;
      } else {
        this.error("expected trait name before 'for'", firstType.span);
      }
      targetType = this.parseTypeExpr();
    } else {
      targetType = firstType;
    }

    this.expect("LBrace", "'{'");
    const assocTypes: AssocTypeBinding[] = [];
    const assocConsts: AssocConstBinding[] = [];
    const methods: FnDecl[] = [];
    while (!this.at("RBrace") && !this.atEof()) {
      const before = this.pos;
      const mStart = this.peek().span;
      // The impl body's non-method members: the associated type binding
      // (`type Item = U;`) and the associated const binding (`const CAP: i32
      // = 64;`). Both answer the trait's requirements of the same name, so
      // the binding form REQUIRES the `= ...` — a bare member is refused with
      // the binding spelling named. `pub` on a member is read and refused by
      // the checker (a binding is not a surface of its own); the parse reads
      // it so recovery stays pointed.
      if (this.at("Ident") && this.peek().text === "type" && this.peek(1).kind === "Ident") {
        const kw = this.advance(); // 'type'
        const nameTok = this.expect("Ident", "associated type name");
        const name = nameTok?.text ?? RECOVERY_NAME;
        const nameSpan = nameTok?.span ?? kw.span;
        if (!this.at("Eq")) {
          this.error(
            "an associated type in an impl body must be bound: write 'type " + name + " = <the type>;' — the bare 'type " + name + ";' spelling belongs to the trait body, where the requirement is declared",
            this.peek().span,
          );
        } else {
          this.advance(); // '='
        }
        const boundType = this.parseTypeExpr();
        const semi = this.eat("Semi");
        if (semi === undefined) {
          this.error(`expected ';' after the associated type binding`, this.peek().span);
        }
        assocTypes.push({
          kind: "AssocTypeBinding",
          name,
          nameSpan,
          type: boundType,
          span: mergeSpans(kw.span, semi?.span ?? this.prev().span),
        });
        if (this.pos === before) this.advance();
        continue;
      }
      if (this.at("Const")) {
        const kw = this.advance(); // 'const'
        const nameTok = this.expect("Ident", "associated const name");
        const name = nameTok?.text ?? RECOVERY_NAME;
        const nameSpan = nameTok?.span ?? kw.span;
        this.expect("Colon", "':' after the associated const name");
        const memberType = this.parseTypeExpr();
        if (!this.at("Eq")) {
          this.error(
            "an associated const in an impl body must carry its value: write 'const " + name + ": <type> = <value>;' — the value-less spelling belongs to the trait body, where the requirement is declared",
            this.peek().span,
          );
        } else {
          this.advance(); // '='
        }
        const init = this.parseExpr(true);
        const semi = this.eat("Semi");
        if (semi === undefined) {
          this.error(`expected ';' after the associated const binding`, this.peek().span);
        }
        assocConsts.push({
          kind: "AssocConstBinding",
          name,
          nameSpan,
          type: memberType,
          init,
          span: mergeSpans(kw.span, semi?.span ?? this.prev().span),
        });
        if (this.pos === before) this.advance();
        continue;
      }
      // A method's `#[...]` attributes ride above it, exactly like a
      // top-level item's; the same three forms, the same refusals.
      const methodAttributes = this.parseAttributeList(false);
      const isPub = this.eat("Pub") !== undefined;
      // A trait impl's method implements the trait's requirement: it has no
      // visibility of its own and is visible wherever the trait is, so the
      // modifier refuses with the fix named (the inherent impl's `pub fn` —
      // the exported-access spelling — keeps its meaning). The method still
      // parses, so the report stays one line; the structured `data` is the
      // language server's quick-fix key.
      if (isPub && traitName !== undefined) {
        this.error(
          "a trait impl's methods take no 'pub' — the method implements the trait's requirement and is visible wherever the trait is: delete 'pub' here (the exported-access spelling is an inherent impl method's 'pub fn')",
          this.prev().span,
          "E0100",
          { data: { fix: "remove-pub-modifier", scope: "trait-impl" } },
        );
      }
      if (this.at("Fn")) {
        methods.push(this.parseFnDecl(isPub, mStart, methodAttributes));
      } else if (this.at("Mut")) {
        // The one near-miss worth teaching: `mut fn f(...)` reads as intent to
        // write a mutating method, and the language spells the mutability on
        // the receiver — 'fn f(mut self)'. Name the fix, not just the miss.
        const methodName = this.peek(2);
        this.error(
          `expected 'fn' in impl block, found 'mut' — a mutating method is spelled on its receiver: write 'fn ${methodName.kind === "Ident" ? methodName.text : "name"}(mut self)'`,
          this.peek().span,
        );
        this.advance();
        if (this.at("Fn")) {
          // Recover by the written intent: the `mut` before `fn` says the
          // method mutates, so the parsed method's plain `self` receiver
          // reads as the `mut self` the user meant. Without this the body's
          // every write through `self` re-reported as an immutable-field
          // error — a cascade the spelling fix above already explained.
          const method = this.parseFnDecl(isPub, mStart, methodAttributes);
          const receiver = method.params.find((p) => p.isSelf && p.mutSelf !== true);
          if (receiver !== undefined) receiver.mutSelf = true;
          methods.push(method);
        }
      } else {
        this.error(`expected 'fn' in impl block, found ${this.tokenDesc(this.peek())}`, this.peek().span);
        this.advance();
      }
      if (this.pos === before) this.advance();
    }

    const rbrace = this.expect("RBrace", "'}'");
    const endSpan = rbrace ? rbrace.span : this.prev().span;
    const decl: ImplDecl = {
      kind: "ImplDecl",
      targetType,
      methods,
      span: mergeSpans(startSpan, endSpan),
    };
    if (blockParams !== undefined) {
      decl.typeParams = blockParams.names;
      if (blockParams.constParams !== undefined) decl.constParams = blockParams.constParams;
      if (blockParams.bounds !== undefined) decl.typeParamBounds = blockParams.bounds;
    }
    if (assocTypes.length > 0) decl.assocTypes = assocTypes;
    if (assocConsts.length > 0) decl.assocConsts = assocConsts;
    if (attributes.length > 0) decl.attributes = attributes;
    if (traitName !== undefined) {
      decl.traitName = traitName;
      if (traitNameSpan !== undefined) decl.traitNameSpan = traitNameSpan;
      if (traitTypeArgs !== undefined) decl.traitTypeArgs = traitTypeArgs;
    }
    return decl;
  }

  /**
   * `ext[T] List[T] { pub fn sum() -> T { ... } }`: the extension block's
   * grammar. The optional bracketed parameter list is the block's own type
   * parameters (the same grammar a fn's or struct's takes, bounds included);
   * the target type parses like an impl header's; the body carries the
   * methods, spelled exactly like impl methods (`pub fn` with a `self`
   * first parameter and a body — an ext method is a body the dispatch
   * materializes, so the bare-requirement `;` form a trait carries has no
   * meaning here and the missing-body case reports through the ordinary
   * block parse's error). The leading `ext` is the contextual keyword the
   * item dispatch verified — an ordinary identifier token carrying the
   * word, consumed here.
   */
  private parseExtDecl(startSpan: Span, attributes: Attribute[]): ExtDecl {
    if (this.at("Ident") && this.peek().text === "ext") {
      this.advance();
    } else {
      this.error("expected 'ext' — the extension block spells 'ext' before its target type", this.peek().span);
    }
    const typeParams = this.parseTypeParams(false);
    const targetType = this.parseTypeExpr();
    this.expect("LBrace", "'{'");
    const methods: FnDecl[] = [];
    while (!this.at("RBrace") && !this.atEof()) {
      const before = this.pos;
      const mStart = this.peek().span;
      const methodAttributes = this.parseAttributeList(false);
      const isPub = this.eat("Pub") !== undefined;
      if (this.at("Fn")) {
        methods.push(this.parseFnDecl(isPub, mStart, methodAttributes));
      } else if (this.at("Mut")) {
        // The impl blocks' near-miss lesson, carried over: `mut fn f(...)`
        // reads as intent to write a mutating method, and the language
        // spells the mutability on the receiver.
        const methodName = this.peek(2);
        this.error(
          `expected 'fn' in ext block, found 'mut' — a mutating method is spelled on its receiver: write 'fn ${methodName.kind === "Ident" ? methodName.text : "name"}(mut self)'`,
          this.peek().span,
        );
        this.advance();
        if (this.at("Fn")) {
          const method = this.parseFnDecl(isPub, mStart, methodAttributes);
          const receiver = method.params.find((p) => p.isSelf && p.mutSelf !== true);
          if (receiver !== undefined) receiver.mutSelf = true;
          methods.push(method);
        }
      } else {
        this.error(`expected 'fn' in ext block, found ${this.tokenDesc(this.peek())}`, this.peek().span);
        this.advance();
      }
      if (this.pos === before) this.advance();
    }
    const rbrace = this.expect("RBrace", "'}'");
    const endSpan = rbrace ? rbrace.span : this.prev().span;
    const decl: ExtDecl = {
      kind: "ExtDecl",
      targetType,
      methods,
      span: mergeSpans(startSpan, endSpan),
    };
    if (attributes.length > 0) decl.attributes = attributes;
    if (typeParams !== undefined) {
      decl.typeParams = typeParams.names;
      if (typeParams.constParams !== undefined) decl.constParams = typeParams.constParams;
      if (typeParams.bounds !== undefined) decl.typeParamBounds = typeParams.bounds;
    }
    return decl;
  }

  private parseFnDecl(isPub: boolean, startSpan: Span, attributes: Attribute[]): FnDecl {
    // The async mark: `async fn fetch(url: string) -> string { ... }` (also
    // after `pub`). The word is the lexer's keyword token; an `async` anywhere
    // else keeps the reserved-word refusals. The checker holds the placement
    // law (top-level functions only; impl and trait methods refuse by name).
    let isAsync = false;
    if (this.at("Async") && this.peek(1).kind === "Fn") {
      this.advance();
      isAsync = true;
    }
    this.expect("Fn", "'fn'");
    const nameTok = this.expect("Ident", "function name");
    const name = nameTok?.text ?? RECOVERY_NAME;
    const nameSpan = nameTok?.span ?? this.peek().span;
    const typeParams = this.parseTypeParams(false);
    const params = this.parseParamList();

    let returnType: TypeExpr | undefined;
    if (this.eat("Arrow")) {
      returnType = this.parseTypeExpr();
    }
    this.parseWhereClauseRecovery();

    // A function body starts a fresh label scope (labels never cross the
    // function boundary — the same law the checker's resolution applies).
    const savedLabels = this.loopLabels;
    this.loopLabels = [];
    let body: BlockExpr;
    try {
      body = this.parseBlockExpr();
    } finally {
      this.loopLabels = savedLabels;
    }
    const span = mergeSpans(startSpan, body.span);
    const fn: FnDecl = { kind: "FnDecl", isPub, name, nameSpan, params, body, span };
    if (isAsync) fn.async = true;
    if (attributes.length > 0) fn.attributes = attributes;
    if (typeParams !== undefined) {
      fn.typeParams = typeParams.names;
      if (typeParams.constParams !== undefined) fn.constParams = typeParams.constParams;
      if (typeParams.bounds !== undefined) fn.typeParamBounds = typeParams.bounds;
    }
    if (returnType !== undefined) fn.returnType = returnType;
    return fn;
  }

  private parseStructDecl(isPub: boolean, startSpan: Span, isValue: boolean, attributes: Attribute[]): StructDecl {
    this.expect("Struct", "'struct'");
    const nameTok = this.expect("Ident", "struct name");
    const name = nameTok?.text ?? RECOVERY_NAME;
    const nameSpan = nameTok?.span ?? this.peek().span;
    const typeParams = this.parseTypeParams(true);

    this.expect("LBrace", "'{'");
    const fields: StructField[] = [];
    while (!this.at("RBrace") && !this.atEof()) {
      const before = this.pos;
      const fName = this.expect("Ident", "field name");
      if (!fName) {
        while (!this.at("Comma") && !this.at("RBrace") && !this.atEof()) {
          this.advance();
        }
        this.eat("Comma");
        if (this.pos === before) this.advance();
        continue;
      }
      this.expect("Colon", "':' after field name");
      const fType = this.parseTypeExpr();
      fields.push({
        name: fName.text,
        nameSpan: fName.span,
        type: fType,
        span: mergeSpans(fName.span, fType.span),
      });
      if (!this.eat("Comma")) {
        if (!this.at("RBrace")) {
          this.expect("Comma", "',' or '}'");
        }
        break;
      }
      if (this.pos === before) break;
    }
    const rbrace = this.expect("RBrace", "'}'");
    const endSpan = rbrace ? rbrace.span : this.prev().span;

    const decl: StructDecl = {
      kind: "StructDecl",
      isPub,
      ...(isValue ? { isValue: true } : {}),
      // `#[repr(packed)]`: the packed memory layout. The mark implies the
      // value-struct law — the checker records both flags on the def.
      ...(attributes.some((a) => a.attr === "repr" && a.name === "packed") ? { isPacked: true } : {}),
      name,
      nameSpan,
      fields,
      span: mergeSpans(startSpan, endSpan),
    };
    if (attributes.length > 0) decl.attributes = attributes;
    if (typeParams !== undefined) {
      decl.typeParams = typeParams.names;
      if (typeParams.constParams !== undefined) decl.constParams = typeParams.constParams;
      if (typeParams.bounds !== undefined) decl.typeParamBounds = typeParams.bounds;
      if (typeParams.phantoms !== undefined) decl.phantomParams = typeParams.phantoms;
    }
    return decl;
  }

  private parseEnumDecl(isPub: boolean, startSpan: Span, attributes: Attribute[]): EnumDecl {
    this.expect("Enum", "'enum'");
    const nameTok = this.expect("Ident", "enum name");
    const name = nameTok?.text ?? RECOVERY_NAME;
    const nameSpan = nameTok?.span ?? this.peek().span;
    const typeParams = this.parseTypeParams(true);

    this.expect("LBrace", "'{'");
    const variants: EnumVariant[] = [];
    while (!this.at("RBrace") && !this.atEof()) {
      const before = this.pos;
      const vName = this.expect("Ident", "variant name");
      if (!vName) {
        while (!this.at("Comma") && !this.at("RBrace") && !this.atEof()) {
          this.advance();
        }
        this.eat("Comma");
        if (this.pos === before) this.advance();
        continue;
      }

      let payload: TypeExpr[] | undefined;
      let vEnd = vName.span;
      if (this.eat("LParen")) {
        payload = [];
        while (!this.at("RParen") && !this.atEof() && !this.at("RBrace")) {
          payload.push(this.parseTypeExpr());
          if (!this.eat("Comma")) break;
        }
        const rparen = this.expect("RParen", "')'");
        vEnd = rparen ? rparen.span : this.prev().span;
      }

      const variant: EnumVariant =
        payload !== undefined
          ? {
              name: vName.text,
              nameSpan: vName.span,
              payload,
              span: mergeSpans(vName.span, vEnd),
            }
          : {
              name: vName.text,
              nameSpan: vName.span,
              span: mergeSpans(vName.span, vEnd),
            };
      variants.push(variant);

      if (!this.eat("Comma")) {
        if (!this.at("RBrace")) {
          this.expect("Comma", "',' or '}'");
        }
        break;
      }
      if (this.pos === before) break;
    }
    const rbrace = this.expect("RBrace", "'}'");
    const endSpan = rbrace ? rbrace.span : this.prev().span;

    const decl: EnumDecl = {
      kind: "EnumDecl",
      isPub,
      name,
      nameSpan,
      variants,
      span: mergeSpans(startSpan, endSpan),
    };
    if (attributes.length > 0) decl.attributes = attributes;
    if (typeParams !== undefined) {
      decl.typeParams = typeParams.names;
      if (typeParams.constParams !== undefined) decl.constParams = typeParams.constParams;
      if (typeParams.bounds !== undefined) decl.typeParamBounds = typeParams.bounds;
      if (typeParams.phantoms !== undefined) decl.phantomParams = typeParams.phantoms;
    }
    return decl;
  }

  /**
   * A type expression: a named type (possibly with `[...]` type arguments),
   * the unit type `()`, a tuple type `(T1, T2, ...)`, a fixed-array type
   * `[T; N]`, or a function type `(T1, T2) -> R`. The parenthesized forms
   * share one grammar: `()` alone is unit, `() -> R` is a function type with
   * no parameters, a single type in parentheses without `->` is just that
   * type (`(i32)` means i32), two or more without `->` form a tuple type,
   * and an arrow turns the list into a function type. `[T; N]` is legal here
   * and only here: the `[` that leads an EXPRESSION is the array literal, so
   * the two never collide — the grammar disambiguates by position.
   */
  /**
   * Whether the tokens from the current position to this slot's closing
   * bracket read as a CONSTANT EXPRESSION rather than a type — the shape
   * test behind a type-argument slot (`Row[SIZE * 2]` vs `Row[Vec[T]]`) and
   * a fixed-array length slot (`[f64; N + 1]`). The scan walks the token
   * run at THIS slot's own bracket depth: an integer, float, char, `true`
   * or `false` token first is a constant; a `-` first is the negated
   * constant; a name spelling with an arithmetic operator at depth zero
   * (`SIZE * 2`, `mat.SIZE - 1`) is one too, while the same name alone
   * stays ambiguous (`SIZE` names a constant at a const position, `Pair`
   * names a type at a type position — only the checker can tell those
   * apart, so the parser keeps it a `NamedType`) and any arithmetic INSIDE
   * nested brackets (a `[f64; SIZE * 2]` element type's own length) does
   * not make the outer slot a constant.
   */
  private constExprShaped(): boolean {
    let depth = 0;
    let pos = this.pos;
    let first = true;
    while (pos < this.tokens.length) {
      const kind = this.tokens[pos]!.kind;
      if (depth === 0) {
        if (kind === "RBracket" || kind === "Comma") break;
        if (first && (kind === "IntLit" || kind === "FloatLit" || kind === "CharLit" || kind === "True" || kind === "False" || kind === "Minus")) {
          return true;
        }
        if (kind === "Plus" || kind === "Minus" || kind === "Star" || kind === "Slash" || kind === "Percent" || kind === "Shl" || kind === "Shr" || kind === "Amp" || kind === "Pipe" || kind === "Caret") {
          return true;
        }
      }
      if (kind === "LBracket" || kind === "LParen" || kind === "LBrace") depth++;
      else if (kind === "RBracket" || kind === "RParen" || kind === "RBrace") depth--;
      first = false;
      pos++;
    }
    return false;
  }

  /**
   * Parse a constant-expression type slot (`Row[SIZE * 2]`, the length of
   * `[f64; N + 1]`): the ordinary expression grammar — the checker folds
   * it under the const-argument law and refuses whatever a constant cannot
   * be (a call, a runtime binding) by name — wrapped in the type-position
   * carrier.
   */
  private parseConstExprTypeArg(): ConstArgTypeExpr {
    const start = this.peek().span;
    const expr = this.parseExpr(false);
    return { kind: "ConstArgTypeExpr", expr, span: mergeSpans(start, this.prev().span) };
  }

  private parseTypeExpr(): TypeExpr {
    // Type expressions nest by direct recursion (`A[A[i32]]`, `() -> (i32)`),
    // so the entry is guarded like the expression entry points.
    if (!this.enterNesting(this.peek().span)) {
      return { kind: "ErrorType", span: this.peek().span };
    }
    try {
      // A fixed-array type `[T; N]` — the `[` is already unambiguous here:
      // parseTypeExpr only runs in type positions, where an expression is
      // never parsed. The SHAPE decides the spelling the user meant: a `;`
      // at bracket depth 1 before the matching `]` (`[i32; 4]`,
      // `[[f32; 2]; 2]` — the scan looks through nested brackets, so a
      // nested fixed-array type is still a type) parses as the type;
      // anything else (`[1, 2]`, a bare `[T]`) reports the
      // array-literal-is-not-a-type error once and skips to the `]`.
      if (this.at("LBracket")) {
        if (!this.fixedArrayShaped()) {
          const start = this.advance().span; // '['
          this.error(
            "an array literal is not a type — fixed-array types are written '[T; N]' with the element type first and the length after a semicolon, e.g. '[i32; 4]'",
            this.peek().span,
          );
          let depth = 1;
          while (!this.atEof() && depth > 0) {
            const k = this.peek().kind;
            if (k === "LBracket" || k === "LBrace" || k === "LParen") depth++;
            else if (k === "RBracket" || k === "RBrace" || k === "RParen") depth--;
            this.advance();
          }
          return { kind: "ErrorType", span: mergeSpans(start, this.prev().span) };
        }
        const start = this.advance().span; // '['
        const elem = this.parseTypeExpr();
        if (!this.eat("Semi")) {
          this.error(
            "a fixed-array type needs the length after a semicolon: write '[T; N]', e.g. '[i32; 4]' — a bare '[T]' is not a type",
            this.peek().span,
          );
          while (!this.at("RBracket") && !this.atEof()) this.advance();
          this.eat("RBracket");
          return { kind: "ErrorType", span: mergeSpans(start, this.prev().span) };
        }
        const lenTok = this.peek();
        // The length is a plain integer literal, or the associated-const
        // projection `T.CAP` — a type parameter naming a bound trait's const,
        // resolved per instantiation by the checker (the associated-consts
        // law). Any other spelling keeps the literal-shape refusal.
        const proj =
          lenTok.kind === "Ident" && this.peek(1).kind === "Dot" && this.peek(2).kind === "Ident"
            ? { head: lenTok.text, headSpan: lenTok.span, member: this.peek(2).text, memberSpan: this.peek(2).span }
            : undefined;
        if (proj !== undefined) {
          this.advance();
          this.advance();
          this.advance();
          const rbP = this.expect("RBracket", "']' after the fixed-array length");
          return {
            kind: "ArrayTypeExpr",
            elem,
            lengthText: "",
            length: 0,
            lengthProj: proj,
            span: mergeSpans(start, rbP?.span ?? this.prev().span),
          };
        }
        // A constant-expression length (`[f64; N]` over a `const N: i32`
        // parameter, `[f64; SIZE * 2]` over a `const` item): the checker
        // folds it per resolution and lands the value in `length`/`lengthText`,
        // the same law the associated-const projection follows. A bare name
        // is one of these shapes too (`N` names a constant or a const
        // parameter — the checker resolves which); only the projection
        // spelling keeps its own field, and a plain integer literal keeps
        // its literal fields.
        if (lenTok.kind === "IntLit" && /^[0-9]+$/.test(lenTok.text)) {
          this.advance();
          const rb = this.expect("RBracket", "']' after the fixed-array length");
          return {
            kind: "ArrayTypeExpr",
            elem,
            lengthText: lenTok.text,
            length: Number(lenTok.text),
            span: mergeSpans(start, rb?.span ?? this.prev().span),
          };
        }
        if (lenTok.kind === "Ident" || this.constExprShaped()) {
          const lengthArg = this.parseConstExprTypeArg();
          const rbE = this.expect("RBracket", "']' after the fixed-array length");
          return {
            kind: "ArrayTypeExpr",
            elem,
            lengthText: "",
            length: 0,
            lengthExpr: lengthArg.expr,
            span: mergeSpans(start, rbE?.span ?? this.prev().span),
          };
        }
        if (lenTok.kind !== "IntLit" || !/^[0-9]+$/.test(lenTok.text)) {
          this.error(
            "the length of a fixed-array type must be a plain positive integer literal, an associated-const projection 'T.CAP' over a bounded type parameter, or a constant expression over a const item or a const parameter: write '[T; N]', e.g. '[i32; 4]', '[f32; T.CAP]' or '[f64; SIZE * 2]'",
            lenTok.span,
          );
          while (!this.at("RBracket") && !this.atEof()) this.advance();
          this.eat("RBracket");
          return { kind: "ErrorType", span: mergeSpans(start, this.prev().span) };
        }
        this.advance();
        const rb = this.expect("RBracket", "']' after the fixed-array length");
        return {
          kind: "ArrayTypeExpr",
          elem,
          lengthText: lenTok.text,
          length: Number(lenTok.text),
          span: mergeSpans(start, rb?.span ?? this.prev().span),
        };
      }

      // `dyn Trait` — a trait object type. The trait name may be
      // module-qualified (`draw.Shape`) but carries no type arguments.
      if (this.at("Dyn")) {
        const start = this.advance().span;
        const nameTok = this.expect("Ident", "trait name after 'dyn'");
        let name = nameTok?.text ?? RECOVERY_NAME;
        let endSpan = nameTok?.span ?? start;
        // A `.` chain names a trait through its module (`draw.Shape`); the
        // segments join into one name the checker resolves through the
        // module table.
        if (this.at("Dot") && this.peek(1).kind === "Ident") {
          const segments = [name];
          while (this.at("Dot") && this.peek(1).kind === "Ident") {
            this.advance();
            const seg = this.expect("Ident", "identifier after '.'");
            if (!seg) break;
            segments.push(seg.text);
            endSpan = seg.span;
          }
          name = segments.join(".");
        }
        if (this.at("LBracket")) {
          this.error("'dyn' types take no type arguments: write 'dyn " + name + "'", this.peek().span);
          // Consume the bracketed list so parsing can continue.
          this.advance();
          while (!this.at("RBracket") && !this.atEof()) this.advance();
          this.eat("RBracket");
        }
        return { kind: "DynTypeExpr", name, span: mergeSpans(start, endSpan) };
      }

      if (this.at("LParen")) {
        const start = this.advance().span;
        if (this.eat("RParen")) {
          const afterEmpty = this.peek();
          if (afterEmpty.kind === "Arrow") {
            this.advance();
            const ret = this.parseTypeExpr();
            return { kind: "FnTypeExpr", params: [], ret, span: mergeSpans(start, ret.span) };
          }
          return { kind: "UnitType", span: mergeSpans(start, this.prev().span) };
        }
        const params: TypeExpr[] = [this.parseTypeExpr()];
        while (this.eat("Comma")) {
          params.push(this.parseTypeExpr());
        }
        const rparen = this.expect("RParen", "')' in type");
        const endSoFar = rparen?.span ?? this.prev().span;
        if (this.at("Arrow")) {
          this.advance();
          const ret = this.parseTypeExpr();
          return { kind: "FnTypeExpr", params, ret, span: mergeSpans(start, ret.span) };
        }
        if (params.length === 1) {
          return params[0]!;
        }
        const tuple: TupleTypeExpr = {
          kind: "TupleTypeExpr",
          elems: params,
          span: mergeSpans(start, endSoFar),
        };
        return tuple;
      }

      if (this.at("Ident")) {
        const nameTok = this.advance();
        const typeArgs: TypeExpr[] = [];
        let endSpan = nameTok.span;
        // A `.` chain names an item through an imported module (`vector.Item`,
        // `vector.Pair`); the segments join into one name the checker resolves
        // through the module table. A type position has no field access, so
        // every dot here is a separator — with one recovery valve: no type
        // grammar puts `(` directly after a dotted name, so a chain followed
        // by one is really a postfix method call on a cast value
        // (`x as f64.abs()` — the target is `f64`, `.abs()` the call), and
        // the chain backs off to the bare head.
        let name = nameTok.text;
        if (this.at("Dot") && this.peek(1).kind === "Ident") {
          const chainStart = this.pos;
          const segments = [nameTok.text];
          while (this.at("Dot") && this.peek(1).kind === "Ident") {
            this.advance();
            const seg = this.expect("Ident", "identifier after '.'");
            if (!seg) break;
            segments.push(seg.text);
            endSpan = seg.span;
          }
          if (this.at("LParen")) {
            this.pos = chainStart;
            name = nameTok.text;
            endSpan = nameTok.span;
          } else {
            name = segments.join(".");
          }
        }
        if (this.eat("LBracket")) {
          while (!this.at("RBracket") && !this.atEof()) {
            // A slot that starts a constant expression (`Mat[3, 4]`,
            // `Row[f64, SIZE * 2]`) parses as the const argument; anything
            // else parses as a type, and a bare name stays ambiguous until
            // the checker resolves the slot's position (a const parameter
            // reads its constant, a type parameter its type).
            typeArgs.push(
              this.constExprShaped() ? this.parseConstExprTypeArg() : this.parseTypeExpr(),
            );
            if (!this.eat("Comma")) break;
          }
          const rb = this.expect("RBracket", "']'");
          endSpan = rb ? rb.span : this.prev().span;
        }
        return {
          kind: "NamedType",
          name,
          typeArgs,
          span: mergeSpans(nameTok.span, endSpan),
        };
      }

      const bad = this.peek();
      // An Invalid token was already named by the lexer's E0009 at this span;
      // the type expectation would only repeat it.
      if (RESERVED_PINS.has(bad.kind)) {
        // The reserved word in a type position (an impl target, an
        // annotation): the pin message, one diagnostic, no cascade.
        const pin = RESERVED_PINS.get(bad.kind)!;
        this.error(reservedWordMessage(pin), bad.span, "E0100", {
          help: reservedWordHelp(pin, "type"),
        });
      } else if (bad.kind !== "Invalid") {
        this.error(`expected type, found ${this.tokenDesc(bad)}`, bad.span);
      }
      return { kind: "ErrorType", span: bad.span };
    } finally {
      this.leaveNesting();
    }
  }

  private parseBlockExpr(): BlockExpr {
    // Blocks nest through the expression cycle (`{ { 1 } }`); guarding the
    // entry keeps the per-level cost uniform with the other constructs.
    if (!this.enterNesting(this.peek().span)) {
      return { kind: "BlockExpr", stmts: [], span: this.peek().span };
    }
    try {
      return this.parseBlockExprInner();
    } finally {
      this.leaveNesting();
    }
  }

  private parseBlockExprInner(): BlockExpr {
    const lbrace = this.expect("LBrace", "'{'");
    const startSpan = lbrace?.span ?? this.peek().span;
    if (!lbrace) {
      return { kind: "BlockExpr", stmts: [], span: startSpan };
    }

    const stmts: Stmt[] = [];
    let tail: Expr | undefined;

    while (!this.at("RBrace") && !this.atEof()) {
      const beforePos = this.pos;

      // Stop if we hit a top-level item keyword (recover from missing '}').
      // `fn` directly followed by `(` starts a closure expression, not an item.
      if (ITEM_START_TOKENS.has(this.peek().kind) && !this.atClosureStart()) {
        break;
      }

      if (this.at("Let")) {
        stmts.push(this.parseLetStmt());
        continue;
      }
      // A loop label in front of the keyword: `outer: while ...`,
      // `outer: loop ...` or `outer: for ...`. The label is a plain identifier
      // plus `:` — rho has no lifetime quotes, so no sigil is needed and
      // `break outer;` names it. The label scopes over exactly the labeled
      // statement: a bare `break IDENT;` inside its body resolves as this
      // label (see loopLabels), and anything else parses as a break value.
      if (this.at("Ident") && this.peek(1).kind === "Colon") {
        const afterColon = this.peek(2).kind;
        if (afterColon === "While" || afterColon === "Loop" || afterColon === "For") {
          const labelTok = this.advance();
          this.advance(); // ':'
          const label = { name: labelTok.text, nameSpan: labelTok.span };
          this.loopLabels.push(label.name);
          if (afterColon === "While") {
            stmts.push(this.parseWhileStmt(label));
          } else if (afterColon === "For") {
            stmts.push(this.parseForStmt(label));
          } else {
            // The labeled `loop` is the loop EXPRESSION in statement position:
            // an expression statement like an unlabeled one, the label printed
            // back before the keyword.
            const expr = this.parseLoopExpr(label);
            stmts.push({ kind: "ExprStmt", expr, hasSemi: false, span: expr.span });
          }
          this.loopLabels.pop();
          continue;
        }
        // `x:` followed by anything else is not a label; report the label rule
        // rather than a bare unexpected-token error.
        this.error(
          "a label must be followed by 'while', 'loop' or 'for'; labels name loops for 'break' and 'continue'",
          this.peek(1).span,
        );
        // Recover by dropping the `ident :` pair and continuing.
        this.advance();
        this.advance();
        continue;
      }
      if (this.at("While")) {
        stmts.push(this.parseWhileStmt());
        continue;
      }
      // `loop` followed by `:` is a label written on the wrong side, or a
      // label NAMED loop — labels are identifiers and `loop` is a keyword.
      // One honest message; a following loop keyword takes over unlabeled.
      if (this.at("Loop") && this.peek(1).kind === "Colon") {
        this.error(
          "a label goes before the loop keyword ('name: loop { ... }'), and a label cannot be named 'loop' — labels are identifiers and 'loop' is a keyword",
          this.peek(1).span,
        );
        this.advance(); // 'loop'
        this.advance(); // ':'
        if (this.at("While")) {
          stmts.push(this.parseWhileStmt());
          continue;
        }
        if (this.at("For")) {
          stmts.push(this.parseForStmt());
          continue;
        }
        if (this.at("Loop")) {
          const expr = this.parseLoopExpr();
          stmts.push({ kind: "ExprStmt", expr, hasSemi: false, span: expr.span });
          continue;
        }
        continue;
      }
      if (this.at("For")) {
        stmts.push(this.parseForStmt());
        continue;
      }
      if (this.at("Return")) {
        stmts.push(this.parseReturnStmt());
        continue;
      }
      if (this.at("Break")) {
        stmts.push(this.parseBreakStmt());
        continue;
      }
      if (this.at("Continue")) {
        stmts.push(this.parseContinueStmt());
        continue;
      }
      if (this.at("Defer")) {
        stmts.push(this.parseDeferStmt());
        continue;
      }

      // Skip stray semicolons
      if (this.eat("Semi")) {
        continue;
      }

      // Expression statement, assignment statement, or tail expression.
      // Brace literals are off at statement start: a leading '{' keeps its
      // block meaning (scoped statements, labels, a tail expression); a map
      // or set literal must ride through a `let`, an argument, a return, or
      // another nested position.
      // The statement-head parse: `stmtHead` is what turns a following `(` at
      // statement level into a fresh statement instead of a call on a
      // block-like head (see the gate in parsePostfixExpr).
      const expr = this.parseExpr(true, 1, false, true);

      // Check for assignment operator (=, +=, -=)
      const assignOp = ASSIGN_OPS[this.peek().kind];
      if (assignOp !== undefined) {
        this.advance();
        const value = this.parseExpr(true);
        const semi = this.expect("Semi", "';' after assignment");
        const target = this.exprToAssignTarget(expr);
        const endSpan = semi?.span ?? value.span;
        if (target !== undefined) {
          const assignStmt: AssignStmt = {
            kind: "AssignStmt",
            target,
            op: assignOp,
            value,
            span: mergeSpans(expr.span, endSpan),
          };
          stmts.push(assignStmt);
        }
        continue;
      }

      if (this.eat("Semi")) {
        stmts.push({
          kind: "ExprStmt",
          expr,
          hasSemi: true,
          span: mergeSpans(expr.span, this.prev().span),
        });
        continue;
      }

      // No semicolon: either tail expression before '}', or block-like expr stmt, or missing ';'
      if (this.at("RBrace")) {
        tail = expr;
        break;
      }

      if (isBlockLikeExpr(expr)) {
        stmts.push({
          kind: "ExprStmt",
          expr,
          hasSemi: false,
          span: expr.span,
        });
        continue;
      }

      // Missing semicolon between statements: report error and recover
      if (expr.kind !== "ErrorExpr") {
        this.error(
          `expected ';' or '}' after expression, found ${this.tokenDesc(this.peek())}`,
          this.peek().span,
        );
      }
      stmts.push({
        kind: "ExprStmt",
        expr,
        hasSemi: false,
        span: expr.span,
      });

      if (this.pos === beforePos) {
        this.synchronizeStmt();
      }
    }

    const rbrace = this.expect("RBrace", "'}'");
    const endSpan = rbrace?.span ?? this.prev().span;
    const span = mergeSpans(startSpan, endSpan);
    if (tail !== undefined) {
      return { kind: "BlockExpr", stmts, tail, span };
    }
    return { kind: "BlockExpr", stmts, span };
  }

  /** True when the upcoming `fn` token starts a closure expression: `fn (`. */
  private atClosureStart(): boolean {
    return this.peek().kind === "Fn" && this.peek(1).kind === "LParen";
  }

  /**
   * A closure expression: `fn(x: i32) -> i32 { ... }` (the typed form), or
   * the light form `fn(a, b) => expr` whose bare parameter names and single
   * expression body take their types from the expected fn type at the site.
   */
  private parseClosureExpr(fnTok: Token): Expr {
    // Labels never reach across a closure boundary: the body starts a fresh
    // label scope (the same law the checker's resolution applies), so a
    // `break outer;` inside the closure parses as the closure's own spelling
    // — a value, unless the closure itself declares the label.
    const savedLabels = this.loopLabels;
    this.loopLabels = [];
    try {
      return this.parseClosureExprBody(fnTok);
    } finally {
      this.loopLabels = savedLabels;
    }
  }

  private parseClosureExprBody(fnTok: Token): Expr {
    const parsed = this.parseClosureParamList();
    const params = parsed.params;

    // The light form: `=>` picks the inference-driven spelling. Parameter
    // annotations stay out of it (the expected fn type supplies the types),
    // and the body is a single expression — a block body is the typed form's
    // territory.
    if (this.at("FatArrow")) {
      if (parsed.firstTyped !== undefined) {
        this.error(
          "a '=>' closure takes bare parameter names — the expected fn type supplies them; write the typed form 'fn(x: T) -> R { ... }' instead",
          parsed.firstTyped.type.span,
        );
      }
      this.advance(); // =>
      if (this.at("LBrace")) {
        this.error(
          "a '=>' closure's body is a single expression — write the typed form 'fn(params) -> T { ... }' for a block body",
          this.peek().span,
        );
        const body = this.parseBlockExpr();
        return {
          kind: "ClosureExpr",
          params,
          returnType: { kind: "ErrorType", span: this.prev().span },
          body,
          span: mergeSpans(fnTok.span, body.span),
        };
      }
      const bodyExpr = this.parseExpr(true);
      const body: BlockExpr = { kind: "BlockExpr", stmts: [], tail: bodyExpr, span: bodyExpr.span };
      return {
        kind: "ClosureExpr",
        params,
        returnType: { kind: "ErrorType", span: fnTok.span },
        body,
        light: { body: bodyExpr },
        span: mergeSpans(fnTok.span, bodyExpr.span),
      };
    }

    // Typed form. A parameter that skipped its `: Type` here is the plain
    // missing-colon syntax error (E0100), unchanged from before the light
    // form existed.
    if (parsed.firstUntyped !== undefined) {
      this.error("expected ':' after parameter name", parsed.firstUntyped);
    }
    const arrow = this.eat("Arrow");
    if (arrow === undefined) {
      this.error(
        "a closure must declare a return type: 'fn(params) -> T { ... }'",
        this.peek().span,
      );
      const body = this.at("LBrace") ? this.parseBlockExpr() : { kind: "BlockExpr" as const, stmts: [], span: this.peek().span };
      return {
        kind: "ClosureExpr",
        params,
        returnType: { kind: "ErrorType", span: this.prev().span },
        body,
        span: mergeSpans(fnTok.span, body.span),
      };
    }
    const returnType = this.parseTypeExpr();
    const body = this.parseBlockExpr();
    return {
      kind: "ClosureExpr",
      params,
      returnType,
      body,
      span: mergeSpans(fnTok.span, body.span),
    };
  }

  /**
   * The closure parameter list. Parameters may skip their `: Type` so the
   * light `=>` form can spell bare names; the caller decides whether that is
   * the light form (no error) or a missing colon (the E0100 voice), so each
   * diagnostic fires exactly once at the right token.
   */
  private parseClosureParamList(): { params: Param[]; firstUntyped?: Span; firstTyped?: Param } {
    const params: Param[] = [];
    let firstUntyped: Span | undefined;
    let firstTyped: Param | undefined;
    this.expect("LParen", "'('");
    while (!this.at("RParen") && !this.atEof() && !this.at("LBrace")) {
      const before = this.pos;
      // `mut xs` — a closure parameter the body writes through, the same
      // binding modifier a declaration's parameter list takes.
      let mutBinding = false;
      let mutSpan: Span | undefined;
      if (this.at("Mut")) {
        const mutTok = this.advance();
        mutSpan = mutTok.span;
        if (this.at("Ident")) {
          mutBinding = true;
        } else {
          this.error(
            `'mut' on a closure parameter is spelled before the binding it relaxes — 'mut ${this.peek().text ?? "?"}' or 'mut ${this.peek().text ?? "?"}: T'`,
            mutTok.span,
          );
        }
      }
      const pName = this.expect("Ident", "parameter name");
      if (!pName) {
        while (!this.at("Comma") && !this.at("RParen") && !this.at("LBrace") && !this.atEof()) {
          this.advance();
        }
        if (this.eat("Comma")) continue;
        break;
      }
      if (pName.text === "self" && !this.at("Colon")) {
        params.push({
          name: "self",
          nameSpan: pName.span,
          type: { kind: "NamedType", name: "Self", typeArgs: [], span: pName.span },
          isSelf: true,
          span: pName.span,
        });
      } else if (this.eat("Colon")) {
        const pType = this.parseTypeExpr();
        // The variadic marker parses for recovery (`fn(rest: T...)`), but a
        // closure's type is a fixed parameter list — the checker refuses the
        // carrier with its pointed error, so the shape never silently reads
        // as an ordinary array parameter.
        const variadic = this.eat("Ellipsis") !== undefined;
        const param: Param = {
          name: pName.text,
          nameSpan: pName.span,
          type: pType,
          ...(mutBinding ? { mutBinding: true } : {}),
          ...(variadic ? { variadic: true } : {}),
          span:
            mutSpan !== undefined
              ? mergeSpans(mutSpan, pType.span)
              : mergeSpans(pName.span, pType.span),
        };
        params.push(param);
        if (firstTyped === undefined) firstTyped = param;
      } else {
        params.push({
          name: pName.text,
          nameSpan: pName.span,
          type: { kind: "ErrorType", span: pName.span },
          ...(mutBinding ? { mutBinding: true } : {}),
          span: mutSpan !== undefined ? mergeSpans(mutSpan, pName.span) : pName.span,
        });
        if (firstUntyped === undefined) firstUntyped = pName.span;
      }
      if (!this.eat("Comma")) {
        break;
      }
      if (this.pos === before) break;
    }
    this.expect("RParen", "')'");
    const out: { params: Param[]; firstUntyped?: Span; firstTyped?: Param } = { params };
    if (firstUntyped !== undefined) out.firstUntyped = firstUntyped;
    if (firstTyped !== undefined) out.firstTyped = firstTyped;
    return out;
  }

  /**
   * A dotted chain over a bare head (`a.b.c`) as a place expression: the
   * same FieldExpr chain the postfix spelling produces, with the segment
   * spans riding along as the chain's field spans. Place positions have no
   * module-path meaning (a module names no value), so the conversion is
   * unconditional and the checker's read answers a nonsense head the way it
   * always has.
   */
  private pathChainToFieldExpr(expr: Extract<Expr, { kind: "PathExpr" }>): Expr {
    const segments = expr.segments;
    const spans = expr.segmentSpans;
    let object: Expr = {
      kind: "IdentExpr",
      name: segments[0]!,
      span: spans?.[0] ?? expr.span,
    };
    for (let i = 1; i < segments.length - 1; i++) {
      const field = segments[i]!;
      const fieldSpan = spans?.[i] ?? expr.span;
      object = {
        kind: "FieldExpr",
        object,
        field,
        fieldSpan,
        span: { start: object.span.start, end: fieldSpan.end },
      };
    }
    const last = segments.length - 1;
    return {
      kind: "FieldExpr",
      object,
      field: segments[last]!,
      fieldSpan: spans?.[last] ?? expr.span,
      span: expr.span,
    };
  }

  /** Normalize every dotted chain inside a place expression's object walk. */
  private placeObject(expr: Expr): Expr {
    if (expr.kind === "PathExpr" && expr.segments.length >= 2) {
      return this.pathChainToFieldExpr(expr);
    }
    if (expr.kind === "FieldExpr") {
      return { ...expr, object: this.placeObject(expr.object) };
    }
    if (expr.kind === "IndexExpr") {
      return { ...expr, object: this.placeObject(expr.object) };
    }
    return expr;
  }

  private exprToAssignTarget(expr: Expr): AssignTarget | undefined {
    if (expr.kind === "IdentExpr") {
      return { kind: "VarTarget", name: expr.name, span: expr.span };
    }
    // A dotted chain over a bare head (`p.x = 1`, `a.b.c = v`): the parser
    // builds one PathExpr for the whole chain, so the target converts here —
    // the same FieldTarget shape the postfix spelling produces.
    if (expr.kind === "PathExpr" && expr.segments.length >= 2) {
      const chain = this.pathChainToFieldExpr(expr) as FieldExpr;
      return {
        kind: "FieldTarget",
        object: chain.object,
        field: chain.field,
        fieldSpan: chain.fieldSpan,
        span: expr.span,
      };
    }
    if (expr.kind === "FieldExpr") {
      return {
        kind: "FieldTarget",
        object: this.placeObject(expr.object),
        field: expr.field,
        fieldSpan: expr.fieldSpan,
        span: expr.span,
      };
    }
    if (expr.kind === "IndexExpr") {
      return { kind: "IndexTarget", object: this.placeObject(expr.object), indices: expr.indices, span: expr.span };
    }
    this.error("invalid assignment target", expr.span);
    return undefined;
  }

  private parseLetStmt(): LetStmt {
    const letTok = this.advance();
    const isMut = this.eat("Mut") !== undefined;

    // The early-exit binding: `let PATTERN = EXPR else { BLOCK };`. The
    // pattern position is decided by one token of lookahead, because the
    // plain `let` grammar owns the bare-name shapes (`let x = v`,
    // `let x: T = v`): a REFUTABLE pattern starts where a plain binding name
    // cannot continue — a variant or struct pattern's `(`/`{` after the
    // head name, a path's `.`, an at-binding's `@`, an or-alternative's `|`,
    // a range's `..`/`..=`, or a slice pattern's `[`. A bare name (or a
    // literal head, which the binding-name position refuses with its own
    // one-diagnostic voice) never takes the pattern position.
    if (this.atLetElsePatternStart()) {
      return this.parseLetElseStmt(letTok, isMut);
    }

    // Tuple destructuring: `let (a, b) = t;` — plain or `mut`. The `mut`
    // rides the BINDING, not the tuple: the tuple stays an immutable value
    // and the names become writable bindings (the same law `let mut x`
    // carries), so both spellings parse identically past this point.
    let destructure: DestructurePattern | undefined;
    if (this.at("LParen")) {
      destructure = this.parseDestructureNames();
    }

    const nameTok = destructure !== undefined ? undefined : this.expect("Ident", "variable name");
    if (nameTok === undefined && destructure === undefined) {
      // One report for one root cause: the missing binding name is the whole
      // mistake, so the statement's unreadable remainder is skipped (to the
      // ';', a statement keyword, or the block's '}') rather than re-read as
      // more syntax — without this, one typo avalanched into an '=' error, an
      // expression error and a ';' error at the same tokens. The placeholder
      // let carries an ErrorExpr initializer (nothing downstream reports on
      // it) and the block resumes after the ';'.
      this.synchronizeStmt();
      const endSpan = this.prev().span;
      const stmt: LetStmt = {
        kind: "LetStmt",
        isMut: false,
        name: "_",
        nameSpan: endSpan,
        init: { kind: "ErrorExpr", span: endSpan },
        span: mergeSpans(letTok.span, endSpan),
      };
      return stmt;
    }
    const name = nameTok?.text ?? "_";
    const nameSpan = nameTok?.span ?? this.peek().span;

    let type: TypeExpr | undefined;
    if (this.eat("Colon")) {
      type = this.parseTypeExpr();
    }

    // Deferred initialization: `let x: T;` — no initializer. The first plain
    // assignment initializes the binding; see the checker's definite-
    // assignment rules. A destructuring pattern cannot defer, and the type
    // annotation is required (there is nothing to infer a type from).
    if (this.at("Semi")) {
      if (destructure !== undefined) {
        this.error(
          "a destructuring 'let' must have an initializer; deferred initialization binds a single name: write 'let x: T;' and assign it later",
          destructure.span,
        );
        // Recover as an initialized let over an error expression so the rest
        // of the block still checks.
        const semiTok = this.advance();
        const stmt: LetStmt = {
          kind: "LetStmt",
          isMut,
          name,
          nameSpan,
          destructure,
          init: { kind: "ErrorExpr", span: semiTok?.span ?? nameSpan },
          span: mergeSpans(letTok.span, semiTok?.span ?? nameSpan),
        };
        if (type !== undefined) stmt.type = type;
        return stmt;
      }
      if (type === undefined) {
        this.error(
          `a deferred 'let' needs a type annotation: write 'let ${name}: T;' — there is no initializer to infer the type from`,
          nameSpan,
        );
        type = { kind: "ErrorType", span: nameSpan };
      }
      const semiTok = this.expect("Semi", "';' after let statement");
      return {
        kind: "LetStmt",
        isMut,
        name,
        nameSpan,
        type,
        deferred: true,
        // The required-`init` placeholder: a zero-width unit literal at the
        // semicolon. Every consumer reads `deferred` first; the placeholder
        // carries no value, type or effect.
        init: { kind: "UnitLitExpr", span: semiTok?.span ?? nameSpan },
        span: mergeSpans(letTok.span, semiTok?.span ?? this.prev().span),
      };
    }

    this.expect("Eq", "'=' in let binding");
    const init = this.parseExpr(true);
    // `let x = e else { ... }` and `let (a, b) = t else { ... }`: the shape
    // names an early-exit binding whose pattern is irrefutable — a plain
    // name binds every value and a destructuring pattern matches every
    // tuple — so the else could never run. One diagnosis at the `else`, and
    // the block is consumed blind so the statement ends where the writer
    // meant it to (the recovery keeps the rest of the block parseable).
    if (this.at("Else")) {
      const elseTok = this.peek();
      const what =
        destructure !== undefined
          ? "a destructuring 'let' matches every tuple"
          : "a plain 'let' binding matches every value";
      this.error(
        `'let ... else' needs a refutable pattern — ${what}, so the 'else' block could never run; drop the 'else' or match on a refutable pattern ('let Some(x) = ... else ...')`,
        elseTok.span,
      );
      this.advance();
      if (this.at("LBrace")) this.skipBalancedBraces();
      this.eat("Semi");
      const endSpan = this.prev().span;
      const stmt: LetStmt = {
        kind: "LetStmt",
        isMut,
        name,
        nameSpan,
        init,
        span: mergeSpans(letTok.span, endSpan),
      };
      if (destructure !== undefined) stmt.destructure = destructure;
      if (type !== undefined) stmt.type = type;
      return stmt;
    }
    const semi = this.expect("Semi", "';' after let statement");
    if (!semi) {
      // Do not double-consume next statement; just let loop continue cleanly
    }

    const endSpan = semi?.span ?? init.span;
    const span = mergeSpans(letTok.span, endSpan);
    const stmt: LetStmt = { kind: "LetStmt", isMut, name, nameSpan, init, span };
    if (destructure !== undefined) stmt.destructure = destructure;
    if (type !== undefined) stmt.type = type;
    return stmt;
  }

  /**
   * The lookahead that decides the `let ... else` pattern position, run after
   * `let` and its optional `mut`. A refutable pattern starts where a plain
   * binding name cannot continue (see parseLetStmt): the token AFTER the head
   * name — `(`, `{`, `.`, `@`, `|`, `..`, `..=` — or a head that is not a
   * name at all (a slice pattern's `[`). A bare name, an annotation colon
   * and an `=` keep the ordinary `let` reading, so the plain spellings never
   * shift grammar; a literal head keeps the binding-name position's own
   * refusal, so the `let 5 = 3;` mistake still reports once.
   */
  private atLetElsePatternStart(): boolean {
    const tok = this.peek();
    if (tok.kind === "Ident") {
      if (tok.text === "_") return false;
      switch (this.peek(1).kind) {
        case "LParen":
        case "LBrace":
        case "Dot":
        case "At":
        case "Pipe":
        case "DotDot":
        case "DotDotEq":
          return true;
        default:
          return false;
      }
    }
    return tok.kind === "LBracket";
  }

  /**
   * `let PATTERN = EXPR else { BLOCK };` — the early-exit binding. The
   * pattern grammar is the match arm's own (`parsePattern(true)`, so a typed
   * binding `c: Circle` reads inside the pattern the way it does under `if
   * let`); there is no statement-level type annotation, and the initializer
   * is required. The trailing `;` is part of the form, exactly as an
   * ordinary `let`'s is.
   */
  private parseLetElseStmt(letTok: Token, isMut: boolean): LetStmt {
    const pattern = this.parsePattern(true);
    this.expect("Eq", "'=' after the pattern in 'let ... else'");
    const init = this.parseExpr(true);
    this.expect("Else", "'else' after the matched value in 'let ... else'");
    const elseBlock = this.parseBlockExpr();
    const semi = this.expect("Semi", "';' after let statement");
    const endSpan = semi?.span ?? elseBlock.span;
    const stmt: LetStmt = {
      kind: "LetStmt",
      isMut,
      // The placeholders the `destructure` law already establishes: the
      // pattern defines the names, so `name`/`nameSpan` are never read.
      name: "_",
      nameSpan: pattern.span,
      init,
      span: mergeSpans(letTok.span, endSpan),
    };
    stmt.pattern = pattern;
    stmt.elseBlock = elseBlock;
    return stmt;
  }

  /**
   * The `(a, b, (c, _))` element list of a destructuring `let`/`for`. Every
   * element is an identifier, the wildcard `_`, or a nested parenthesized
   * pattern; at least two are required, because `(x)` would be a parenthesized
   * `x` and not a pattern.
   */
  private parseDestructureNames(): DestructurePattern {
    // Destructuring nests by direct recursion (`(a, (b, (c, _)))`), so the
    // entry is guarded like every other recursion entry: an unguarded walk
    // here crashed the parser with a bare RangeError once the nesting passed
    // the JS stack — no diagnostics, just the crash — the exact failure this
    // guard family exists to turn into the once-per-parse depth report.
    if (!this.enterNesting(this.peek().span)) {
      return { kind: "DestructurePattern", elems: [], span: this.peek().span };
    }
    try {
      return this.parseDestructureNamesInner();
    } finally {
      this.leaveNesting();
    }
  }

  private parseDestructureNamesInner(): DestructurePattern {
    const start = this.expect("LParen", "'('")!.span;
    const elems: DestructureElem[] = [];
    while (!this.at("RParen") && !this.atEof()) {
      const tok = this.peek();
      if (tok.kind === "Ident" && tok.text === "_") {
        this.advance();
        elems.push({ kind: "name", name: "_", nameSpan: tok.span, wildcard: true });
      } else if (tok.kind === "Ident") {
        this.advance();
        elems.push({ kind: "name", name: tok.text, nameSpan: tok.span, wildcard: false });
      } else if (tok.kind === "LParen") {
        const nested = this.parseDestructureNames();
        elems.push({ kind: "nested", pattern: nested, span: nested.span });
      } else {
        this.error(`expected a binding name or '_' in destructuring pattern, found ${this.tokenDesc(tok)}`, tok.span);
        // Recover: skip to the next comma or the closing paren.
        while (!this.at("Comma") && !this.at("RParen") && !this.atEof()) this.advance();
      }
      if (!this.eat("Comma")) break;
    }
    const rparen = this.expect("RParen", "')'");
    const span = mergeSpans(start, rparen?.span ?? this.prev().span);
    if (elems.length === 1) {
      this.error(
        "a one-element destructuring pattern is not supported; write 'let x = ...' without the parentheses",
        span,
      );
    } else if (elems.length === 0) {
      this.error("destructuring pattern must bind at least one name", span);
    }
    return { kind: "DestructurePattern", elems, span };
  }

  private parseWhileStmt(label?: { name: string; nameSpan: Span }): WhileStmt {
    const start = this.advance().span;
    // `while let PATTERN = EXPR { ... }`: the loop that runs the body only
    // while the pattern matches, re-evaluating the expression each iteration.
    let letPattern: Pattern | undefined;
    if (this.eat("Let")) {
      letPattern = this.parsePattern(true);
      this.expect("Eq", "'=' after the pattern in 'while let'");
    }
    const cond = this.parseExpr(false);
    const body = this.parseBlockExpr();
    const stmt: WhileStmt = {
      kind: "WhileStmt",
      cond,
      body,
      span: mergeSpans(start, body.span),
    };
    if (letPattern !== undefined) {
      stmt.letPattern = letPattern;
    }
    if (label !== undefined) {
      stmt.label = label.name;
      stmt.labelSpan = label.nameSpan;
    }
    return stmt;
  }

  /**
   * `loop { BODY }` — the divergence loop as an expression: no condition, and
   * the exits are `break` (optionally carrying the value the loop hands out)
   * or `return`. The label form `outer: loop { ... }` targets it from nested
   * loops exactly like a labeled `while`.
   */
  private parseLoopExpr(label?: { name: string; nameSpan: Span }): LoopExpr {
    const start = this.advance().span; // 'loop'
    const body = this.parseBlockExpr();
    const expr: LoopExpr = {
      kind: "LoopExpr",
      body,
      span: mergeSpans(start, body.span),
    };
    if (label !== undefined) {
      expr.label = label.name;
      expr.labelSpan = label.nameSpan;
    }
    return expr;
  }

  /**
   * `for NAME in ITERABLE { BODY }` — or with the element's index bound
   * alongside it, `for I, NAME in ITERABLE { BODY }` (collection iterables
   * only; the checker rejects the index form on ranges). ITERABLE is either
   * the literal range spelling in the header (`a..b` exclusive or `a..=b`
   * inclusive — the head spelling that keeps the specialized counter
   * lowering; an open form like `for x in a..` carries the unset endpoint
   * and refuses at the check) or an expression evaluating to an Array[T],
   * Set[T], Map[K, V], string, Bytes — or a range VALUE (the
   * compiler-provided `Range` struct: a bound range, a stepped or reversed
   * one), whose iteration rides the iterator shape. A comma after the
   * iterable spells the two-sequence zip form (`for a, b in xs, ys`): the
   * header's two names re-read as the two element bindings, one per
   * sequence, position-wise to the shorter side.
   */
  private parseForStmt(label?: { name: string; nameSpan: Span }): ForStmt {
    const start = this.advance().span; // 'for'
    // `for mut x in ...` — the loop bindings are mutable: the body may write
    // through the element binding the way a `let mut` local may (the one
    // mutability law's binding form for loops). The optional index binding
    // stays an immutable counter either way.
    const mutTok = this.at("Mut") ? this.advance() : undefined;
    // The element binds as a single name (`for v in ...`), a destructured
    // pair (`for (k, v) in m { ... }`), or — with the element's index bound
    // before it — `for i, v in items` and `for i, (k, v) in pairs`. In the
    // index form the FIRST name is the index (an immutable i32 the checker
    // rejects on ranges); the name after the comma is the element.
    let destructure: DestructurePattern | undefined;
    let nameTok: Token | undefined;
    let indexName: string | undefined;
    let indexNameSpan: Span | undefined;
    if (this.at("LParen")) {
      destructure = this.parseDestructureNames();
    } else if (this.at("Ident")) {
      const first = this.advance();
      if (this.at("Comma")) {
        this.advance();
        indexName = first.text;
        indexNameSpan = first.span;
        if (this.at("LParen")) {
          destructure = this.parseDestructureNames();
        } else {
          nameTok = this.expect("Ident", "element name after ', i' in the for header");
        }
      } else {
        nameTok = first;
      }
    } else {
      nameTok = this.expect("Ident", "loop variable name");
    }
    // `let`, not `const`: a zip header re-reads the two names as the two
    // element bindings (the first name re-frames from index to element).
    let name = nameTok?.text ?? "_";
    let nameSpan = nameTok?.span ?? this.peek().span;

    const inTok = this.peek();
    if (inTok.kind === "Ident" && inTok.text === "in") {
      this.advance();
    } else {
      this.error(`expected 'in' after 'for ${name}', found ${this.tokenDesc(inTok)}`, inTok.span);
    }

    let iterable: ForIterable;
    if (this.at("LBrace")) {
      // Recover from a missing iterable without swallowing the body block.
      const brace = this.peek();
      this.error(`expected an iterable after 'in', found ${this.tokenDesc(brace)}`, brace.span);
      iterable = { kind: "expr", expr: { kind: "ErrorExpr", span: brace.span } };
    } else if (this.at("DotDot") || this.at("DotDotEq")) {
      // The open-start spelling in the header (`for x in ..b`): the unset
      // endpoint rides the head's range kind, and the check refuses it
      // naming the unset-endpoint law (the same voice `for x in a..` gets
      // from the general range check).
      const opTok = this.advance();
      let end: Expr | undefined;
      if (!this.at("LBrace") && !this.atEof()) {
        end = this.parseExpr(false, 1, false, false, true);
      }
      iterable = {
        kind: "range",
        ...(end !== undefined ? { end } : {}),
        inclusive: opTok.kind === "DotDotEq",
        span: opTok.span,
      };
    } else {
      // Struct-literal syntax is off in the header, so `for x in items { }`
      // reads `items` as the iterable and `{ }` as the body.
      const first = this.parseExpr(false);
      iterable = Parser.forIterableOf(first);
    }

    // The two-sequence zip form: `for a, b in xs, ys` binds the two names as
    // ELEMENTS, one per sequence, position-wise to the shorter side. The
    // comma after the first iterable is what separates the zip from the index
    // form (`for i, v in xs` — one sequence, the first name the index): with
    // two sequences the header's two names re-read as the two element
    // bindings, and every other name shape refuses naming the zip spelling.
    let second: { name: string; nameSpan: Span; iterable: ForIterable } | undefined;
    if (this.at("Comma")) {
      const commaTok = this.advance();
      if (destructure !== undefined) {
        this.error(
          "the zip form binds one plain name per sequence: 'for a, b in xs, ys' — destructuring binds one sequence's pair",
          commaTok.span,
        );
      } else if (indexName === undefined) {
        this.error(
          "the zip form binds one name per sequence: 'for a, b in xs, ys' — a single name iterates one sequence",
          commaTok.span,
        );
      } else if (this.at("LBrace") || this.atEof()) {
        this.error(
          "expected a second sequence after the zip comma: 'for a, b in xs, ys'",
          commaTok.span,
        );
      } else {
        const secondParsed = this.parseExpr(false);
        second = { name: name, nameSpan: nameSpan, iterable: Parser.forIterableOf(secondParsed) };
        if (this.at("Comma")) {
          const third = this.advance();
          if (this.at("LBrace")) {
            this.error(
              "only two sequences zip: 'for a, b in xs, ys' — walk a third sequence in a nested loop or through std/iter",
              third.span,
            );
          } else {
            this.parseExpr(false);
            this.error(
              "only two sequences zip: 'for a, b in xs, ys' — walk a third sequence in a nested loop or through std/iter",
              third.span,
            );
          }
        }
        // The zip's two bindings are the two header names in order: the
        // first name (parsed as the index-form's index) becomes the first
        // element binding, the second name stays the second element's.
        nameTok = undefined;
        const firstName = indexName!;
        const firstNameSpan = indexNameSpan!;
        indexName = undefined;
        indexNameSpan = undefined;
        name = firstName;
        nameSpan = firstNameSpan;
      }
    }

    const body = this.parseBlockExpr();
    const stmt: ForStmt = {
      kind: "ForStmt",
      name,
      nameSpan,
      iterable,
      body,
      span: mergeSpans(start, body.span),
    };
    if (destructure !== undefined) stmt.destructure = destructure;
    if (indexName !== undefined && indexNameSpan !== undefined) {
      stmt.indexName = indexName;
      stmt.indexNameSpan = indexNameSpan;
    }
    if (second !== undefined) stmt.second = second;
    if (mutTok !== undefined) stmt.mutVars = true;
    if (label !== undefined) {
      stmt.label = label.name;
      stmt.labelSpan = label.nameSpan;
    }
    return stmt;
  }

  private parseReturnStmt(): ReturnStmt {
    const start = this.advance().span;
    if (this.eat("Semi")) {
      return { kind: "ReturnStmt", span: mergeSpans(start, this.prev().span) };
    }
    if (this.at("RBrace") || this.atEof()) {
      this.expect("Semi", "';' after return");
      return { kind: "ReturnStmt", span: start };
    }
    const value = this.parseExpr(true);
    const semi = this.expect("Semi", "';' after return value");
    return {
      kind: "ReturnStmt",
      value,
      span: mergeSpans(start, semi?.span ?? value.span),
    };
  }

  private parseBreakStmt(): BreakStmt {
    const start = this.advance().span;
    // `break` alone exits the innermost loop; a lone identifier before the
    // semicolon resolves as a loop label when an enclosing loop carries it
    // (`break outer;` — the parse-time stack holds the labels in scope, so
    // the resolution matches the checker's lexical rule), and otherwise it is
    // the value the break hands out (`break found;` inside a value loop).
    // Any other expression shape is the value: `break x + 1;`,
    // `break (x);`, `break x.field;`.
    let label: string | undefined;
    let labelSpan: Span | undefined;
    let value: Expr | undefined;
    const identTok = this.at("Ident") ? this.peek() : undefined;
    const labelHere =
      identTok !== undefined &&
      this.peek(1).kind === "Semi" &&
      this.loopLabels.includes(identTok.text);
    // The `break label value` mistake: an active label followed by a token
    // that starts a fresh expression (a name or a literal — anything that
    // cannot continue the label as a postfix like `.` or `(` reads as the
    // value the writer meant to hand out). One pointed refusal names both
    // spellings; `break label.field;` stays a value expression.
    const afterLabel = identTok !== undefined && this.loopLabels.includes(identTok.text)
      ? this.peek(1).kind
      : undefined;
    const startsValue =
      afterLabel === "Ident" ||
      afterLabel === "IntLit" ||
      afterLabel === "FloatLit" ||
      afterLabel === "CharLit" ||
      afterLabel === "StringLit" ||
      afterLabel === "RawStringLit" ||
      afterLabel === "BytesLit";
    if (identTok !== undefined && startsValue) {
      // `break label value;` — a labeled break never carries a value (there
      // is no `break outer value` form): the pointed refusal names both
      // spellings instead of reading `outer value` as a broken expression.
      this.error(
        `a labeled break exits with no value — rho has no 'break ${identTok.text} value' form; hand the value out of the innermost loop with 'break EXPR;', or record it in a binding the outer loop's own 'break EXPR;' reads`,
        this.peek(1).span,
      );
      this.advance(); // the label
      this.advance(); // the would-be value's first token
      if (!this.at("Semi") && !this.at("RBrace") && !this.atEof()) {
        this.parseExpr(true); // recovery: consume the rest of the value
      }
    } else if (labelHere && identTok !== undefined) {
      this.advance();
      label = identTok.text;
      labelSpan = identTok.span;
    } else if (!this.at("Semi") && !this.at("RBrace") && !this.atEof()) {
      value = this.parseExpr(true);
    }
    const semi = this.expect("Semi", "';' after 'break'");
    const stmt: BreakStmt = { kind: "BreakStmt", span: mergeSpans(start, semi?.span ?? start) };
    if (label !== undefined && labelSpan !== undefined) {
      stmt.label = label;
      stmt.labelSpan = labelSpan;
    }
    if (value !== undefined) {
      stmt.value = value;
    }
    return stmt;
  }

  private parseContinueStmt(): ContinueStmt {
    const start = this.advance().span;
    // Same shape as break: an optional loop label, then the semicolon.
    let label: string | undefined;
    let labelSpan: Span | undefined;
    if (this.at("Ident")) {
      const labelTok = this.advance();
      label = labelTok.text;
      labelSpan = labelTok.span;
    }
    const semi = this.expect("Semi", "';' after continue");
    const stmt: ContinueStmt = { kind: "ContinueStmt", span: mergeSpans(start, semi?.span ?? start) };
    if (label !== undefined && labelSpan !== undefined) {
      stmt.label = label;
      stmt.labelSpan = labelSpan;
    }
    return stmt;
  }

  /**
   * `defer <statement>;` — the deferred action for the enclosing block. The
   * parser accepts exactly one statement after the keyword: an assignment
   * (any target shape, any assignment operator) or a single expression
   * statement. The statement-form laws (the action must be a call or an
   * assignment; every other spelling has no action the block's exits could
   * replay) belong to the checker, which names the two forms it admits.
   */
  private parseDeferStmt(): DeferStmt {
    const start = this.advance().span; // 'defer'
    const expr = this.parseExpr(true, 1, false, true);
    const assignOp = ASSIGN_OPS[this.peek().kind];
    let inner: ExprStmt | AssignStmt;
    if (assignOp !== undefined) {
      this.advance();
      const value = this.parseExpr(true);
      const semi = this.expect("Semi", "';' after deferred assignment");
      const endSpan = semi?.span ?? value.span;
      const target = this.exprToAssignTarget(expr);
      if (target === undefined) {
        // Not a writable place (a call, a literal, ...): the checker's
        // target law would repeat it; one honest parse report instead.
        this.error("the left side of a deferred assignment must be a variable, a field or an index", expr.span);
      }
      inner = {
        kind: "AssignStmt",
        target: target ?? { kind: "VarTarget", name: "", span: expr.span },
        op: assignOp,
        value,
        span: mergeSpans(expr.span, endSpan),
      };
    } else {
      const semi = this.expect("Semi", "';' after deferred statement");
      inner = {
        kind: "ExprStmt",
        expr,
        hasSemi: true,
        span: mergeSpans(expr.span, semi?.span ?? expr.span),
      };
    }
    return { kind: "DeferStmt", stmt: inner, span: mergeSpans(start, inner.span) };
  }

  /**
   * `stmtHead` marks the statement-head parse (the one call from
   * parseBlockExprInner): there a trailing `(` begins a fresh statement, never
   * a call on a block-like head — see the gate in parsePostfixExpr. Every
   * nested position (binary operands, arguments, initializers, arm bodies)
   * parses with it off and keeps the ordinary postfix grammar.
   */
  private parseExpr(
    allowStructLit: boolean,
    minPrec = 1,
    allowBraceLit = allowStructLit,
    stmtHead = false,
    noRange = false,
  ): Expr {
    if (!this.enterNesting(this.peek().span)) {
      return { kind: "ErrorExpr", span: this.peek().span };
    }
    try {
      let left = this.parsePrefixExpr(allowStructLit, allowBraceLit, stmtHead);

      // Every fold grows the left operand's tree one level, so the chain is
      // charged against the nesting budget even though this loop is iterative
      // (`1 + 1 + ... + 1` would otherwise build an arbitrarily deep AST and
      // overflow the checker's and lowering's recursive walks downstream).
      let folds = 0;
      while (true) {
        const info = BINARY_PRECEDENCE[this.peek().kind];
        if (!info || info.prec < minPrec) {
          break;
        }
        this.advance();
        this.depth++;
        folds++;
        if (this.depth > Parser.MAX_NESTING_DEPTH) {
          this.reportDepthOverflow(this.prev().span);
          this.synchronizeDepthOverflow();
          break;
        }
        const right = this.parseExpr(allowStructLit, info.prec + 1, allowBraceLit);
        left = {
          kind: "BinaryExpr",
          op: info.op,
          left,
          right,
          span: mergeSpans(left.span, right.span),
        };
      }
      this.depth -= folds;

      // The range operator, the design record's precedence law: `..` and
      // `..=` bind looser than every operator in the statements reference's
      // table and tighter than assignment, and each endpoint parses at the
      // loosest operator level — so `0..n - 1` is `0..(n - 1)` and
      // `a == b..c == d` is `(a == b)..(c == d)` (a type error at the check,
      // never a different grouping). The check fires only at the loosest
      // level (minPrec <= 1): an operand-position parse (every binary right
      // operand arrives at prec + 1 >= 2) leaves the `..` for the enclosing
      // level, which is what makes the loosest binding hold. `noRange` marks
      // the positions that consume the range spelling themselves — the
      // bracket's component (whose `..` is the slice seam) and a range's own
      // endpoints (a range has exactly two endpoints; a third is the pointed
      // error the tail reports). The tail is its own method so this frame
      // keeps the nesting guard's budget: the parenthesized recursion's
      // frames stay exactly as wide as the guard assumed when it sized the
      // 600-level budget against the JS stack.
      if (!noRange && minPrec <= 1 && (this.at("DotDot") || this.at("DotDotEq"))) {
        return this.parseRangeTail(left, allowStructLit, allowBraceLit);
      }

      return left;
    } finally {
      this.leaveNesting();
    }
  }

  /**
   * The range operator's own parse, in its own frame (see parseExpr's note):
   * the endpoint parses at the loosest operator level with ranges disabled
   * (a range has exactly two endpoints; a third `..` is the pointed error),
   * and the open forms leave the missing side unset (the slice-bound sugar
   * or the check's unset-endpoint refusal).
   */
  private parseRangeTail(left: Expr, allowStructLit: boolean, allowBraceLit: boolean): Expr {
    const opTok = this.advance();
    this.depth++;
    if (this.depth > Parser.MAX_NESTING_DEPTH) {
      this.reportDepthOverflow(opTok.span);
      this.synchronizeDepthOverflow();
      return left;
    }
    let end: Expr | undefined;
    if (
      !this.at("RBracket") &&
      !this.at("RBrace") &&
      !this.at("RParen") &&
      !this.at("Comma") &&
      !this.at("Semi") &&
      !this.at("LBrace") &&
      !this.atEof()
    ) {
      end = this.parseExpr(allowStructLit, 1, allowBraceLit, false, true);
    }
    this.depth--;
    const range: Expr = {
      kind: "RangeExpr",
      start: left,
      ...(end !== undefined ? { end } : {}),
      inclusive: opTok.kind === "DotDotEq",
      span: mergeSpans(left.span, (end ?? opTok).span),
    };
    // A range has exactly two endpoints: another `..` after the second one
    // has no reading (`a..b..c`), so it refuses pointed instead of leaving
    // the tail to a bare "missing semicolon" report.
    if (this.at("DotDot") || this.at("DotDotEq")) {
      this.error(
        "a range has exactly two endpoints — write 'a..b' or 'a..=b'; nest the walks or use two ranges instead of chaining '..'",
        this.peek().span,
      );
      this.advance();
      this.parseExpr(allowStructLit, 1, allowBraceLit, false, true);
    }
    return range;
  }

  /**
   * The bracket RANGE LIST's continuation (`g[0..4, 0..3]`, `g[..4, 0..3]`,
   * `g[1..=2, 0..3]`): the first element arrived range-shaped (the caller
   * built it) and every further component joins as written — its own
   * `..`/`..=` seam makes it the range literal it spelled, and a plain
   * component joins too (the checker's overload resolution answers the
   * mixed shape's honest mismatch, and the dense builtins' own list law
   * refuses the shape before any of this resolves).
   */
  private parseBracketRangeList(object: Expr, first: Expr): Expr {
    const elems: Expr[] = [first];
    while (this.at("Comma")) {
      const comma = this.advance();
      if (this.at("RBracket") || this.atEof()) {
        this.error(
          "a bracket range list names one range per component — write the next range after the ',' (no trailing comma: 'g[a..b, c..d]')",
          comma.span,
        );
        let depth = 1;
        while (depth > 0 && !this.atEof()) {
          const kind = this.advance().kind;
          if (kind === "LBracket") depth++;
          if (kind === "RBracket") depth--;
        }
        return { kind: "ErrorExpr", span: this.prev().span };
      }
      let comp = this.parseExpr(true, 1, true, false, true);
      if (this.at("DotDot") || this.at("DotDotEq")) {
        const opTok = this.advance();
        let end: Expr | undefined;
        if (!this.at("RBracket") && !this.at("Comma") && !this.atEof()) {
          end = this.parseExpr(true, 1, true, false, true);
        }
        if (this.at("DotDot") || this.at("DotDotEq")) {
          this.error(
            "a range has exactly two endpoints — write 'a..b' or 'a..=b'; the bracket's range list takes one '..' per component",
            this.peek().span,
          );
          let depth = 1;
          while (depth > 0 && !this.atEof()) {
            const kind = this.advance().kind;
            if (kind === "LBracket") depth++;
            if (kind === "RBracket") depth--;
          }
          return { kind: "ErrorExpr", span: this.prev().span };
        }
        comp = {
          kind: "RangeExpr",
          start: comp,
          ...(end !== undefined ? { end } : {}),
          inclusive: opTok.kind === "DotDotEq",
          span: mergeSpans(comp.span, (end ?? opTok).span),
        };
      }
      elems.push(comp);
    }
    const rBracket = this.expect("RBracket", "']' after the bracket's range list");
    return {
      kind: "IndexExpr",
      object,
      indices: elems,
      rangeList: true,
      span: mergeSpans(object.span, rBracket?.span ?? this.prev().span),
    };
  }

  /**
   * The exclusive seam's comma entry (`g[0..4, 0..3]`, `g[..4, 0..3]`):
   * the seam's end bound is already parsed; a comma turns the bracket into
   * the range list whose first element the bounds spell. No comma keeps
   * the slice reading (the caller builds the SliceExpr as before).
   */
  private parseBracketExclusiveList(
    object: Expr,
    start: Expr | undefined,
    end: Expr | undefined,
    seamSpan: Span,
  ): Expr {
    const first: Expr = {
      kind: "RangeExpr",
      ...(start !== undefined ? { start } : {}),
      ...(end !== undefined ? { end } : {}),
      inclusive: false,
      span: mergeSpans(start?.span ?? object.span, end !== undefined ? end.span : seamSpan),
    };
    return this.parseBracketRangeList(object, first);
  }

  /**
   * The comma loop's seam component: the component just parsed carries a
   * `..`/`..=` seam. A plain-first list refuses (the mix law — undefined
   * answers, the caller skips the bracket's tail); a range-rooted first
   * component makes the component the range value it spelled and seeds the
   * list with the first component as written; the element answers ready to
   * push. A second `..` after the element's end is the two-endpoint law's
   * own refusal (undefined, the same skip).
   */
  private seamElement(
    index: Expr,
    comp: Expr,
    rangeElems: Expr[] | undefined,
  ): { element: Expr; startList?: Expr[] } | undefined {
    if (rangeElems === undefined && !Parser.isRangeRootedExpr(index)) {
      const opTok = this.advance();
      this.error(
        opTok.kind === "DotDotEq"
          ? "'..=' has no slice reading — a slice's end is exclusive (the design record's slice law); a list and a slice do not mix, and an inclusive range value rides the impl-Index overload surface through a binding"
          : "a slice takes exactly two bounds in its own bracket — write 'xs[start..end]'; an index list and a slice do not mix",
        opTok.span,
      );
      return undefined;
    }
    const opTok = this.advance();
    let end: Expr | undefined;
    if (!this.at("RBracket") && !this.at("Comma") && !this.atEof()) {
      end = this.parseExpr(true, 1, true, false, true);
    }
    if (this.at("DotDot") || this.at("DotDotEq")) {
      this.error(
        "a range has exactly two endpoints — write 'a..b' or 'a..=b'; the bracket's range list takes one '..' per component",
        this.peek().span,
      );
      return undefined;
    }
    const element: Expr = {
      kind: "RangeExpr",
      start: comp,
      ...(end !== undefined ? { end } : {}),
      inclusive: opTok.kind === "DotDotEq",
      span: mergeSpans(comp.span, end !== undefined ? end.span : opTok.span),
    };
    return { element, ...(rangeElems === undefined ? { startList: [index] } : {}) };
  }

  /**
   * Whether the expression ROOTS at a range literal: the RangeExpr itself
   * or a postfix chain built on one (`(0..4).step(2)`, `(a..=b).rev()`).
   * This is the bracket range list's entry test for components the postfix
   * did not consume a seam for — the computed range spellings whose value
   * the overload surface reads. A plain head (an identifier, a call) is
   * not a range spelling, whatever its type turns out to be: the list
   * keeps the ordinary components-as-arguments law.
   */
  private static isRangeRootedExpr(e: Expr): boolean {
    let obj = e;
    while (true) {
      if (obj.kind === "RangeExpr") return true;
      if (obj.kind === "CallExpr" && obj.callee.kind === "FieldExpr") {
        obj = obj.callee.object;
        continue;
      }
      if (obj.kind === "FieldExpr") {
        obj = obj.object;
        continue;
      }
      return false;
    }
  }

  /**
   * Error recovery after a bracket-level refusal: consume tokens up to the
   * bracket's closing `]` (nested brackets counted) and answer the
   * ErrorExpr the postfix loop rides. One shared frame — the refusal sites
   * call it instead of carrying their own skip loops.
   */
  private skipBracketTail(): Expr {
    let depth = 1;
    while (depth > 0 && !this.atEof()) {
      const kind = this.advance().kind;
      if (kind === "LBracket") depth++;
      if (kind === "RBracket") depth--;
    }
    return { kind: "ErrorExpr", span: this.prev().span };
  }

  /**
   * The inclusive seam (`..=`) after a bracket's first bound: a comma makes
   * the bracket a range list whose first element is the inclusive literal
   * (`g[1..=2, 0..3]` — the element the method spelling's literal
   * carries); the single-component bracket stays the slice reading, whose
   * exclusive-end law refuses with the slice message this site owns. The
   * message and the start expression differ per call site (the open-start
   * head names the borrowing view alone; the seam after a bound names the
   * overload surface beside it).
   */
  private parseBracketInclusiveSeam(
    object: Expr,
    start: Expr | undefined,
    opTokSpan: Span,
    refuseMessage: string,
  ): Expr {
    let incEnd: Expr | undefined;
    if (!this.at("RBracket") && !this.at("Comma") && !this.atEof()) {
      incEnd = this.parseExpr(true, 1, true, false, true);
    }
    if (!this.at("Comma")) {
      this.error(refuseMessage, opTokSpan);
      return this.skipBracketTail();
    }
    const first: Expr = {
      kind: "RangeExpr",
      ...(start !== undefined ? { start } : {}),
      ...(incEnd !== undefined ? { end: incEnd } : {}),
      inclusive: true,
      span: mergeSpans(start?.span ?? object.span, incEnd !== undefined ? incEnd.span : opTokSpan),
    };
    return this.parseBracketRangeList(object, first);
  }

  /** Reports the nesting diagnostic once, at the construct that overflowed. */
  private reportDepthOverflow(span: Span): void {
    if (this.reportedDepthOverflow) {
      return;
    }
    this.reportedDepthOverflow = true;
    this.error(NESTING_DEPTH_MESSAGE, span);
  }

  private parsePrefixExpr(allowStructLit: boolean, allowBraceLit: boolean, stmtHead = false): Expr {
    if (this.at("DotDot") || this.at("DotDotEq")) {
      // The open-start value spelling (`..b`, `..=b`): the unset start rides
      // the RangeExpr, and the check's unset-endpoint law refuses it wherever
      // no sized bracket supplies the reading. The pattern grammar is its own
      // parse (RangePat), so this prefix fires in expression positions only.
      const opTok = this.advance();
      let end: Expr | undefined;
      if (
        !this.at("RBracket") &&
        !this.at("RBrace") &&
        !this.at("RParen") &&
        !this.at("Comma") &&
        !this.at("Semi") &&
        !this.at("LBrace") &&
        !this.atEof()
      ) {
        end = this.parseExpr(allowStructLit, 1, allowBraceLit, false, true);
      }
      return {
        kind: "RangeExpr",
        ...(end !== undefined ? { end } : {}),
        inclusive: opTok.kind === "DotDotEq",
        span: mergeSpans(opTok.span, (end ?? opTok).span),
      };
    }
    if (this.at("Comptime")) {
      // The compile-time evaluation prefix: `comptime f(args)`. The operand
      // is the prefix expression that follows — the postfix loop completes
      // the call INSIDE this node (`comptime buildTable(256)` wraps the
      // call, not the callee) — so `comptime f() + 1` parses the sum
      // outside and refuses at the check (comptime names a whole constant
      // initializer). One nesting charge, like every prefix form.
      if (!this.enterNesting(this.peek().span)) {
        return { kind: "ErrorExpr", span: this.peek().span };
      }
      try {
        const kw = this.advance();
        const expr = this.parsePrefixExpr(allowStructLit, allowBraceLit, stmtHead);
        return { kind: "ComptimeExpr", expr, span: mergeSpans(kw.span, expr.span) };
      } finally {
        this.leaveNesting();
      }
    }
    if (this.at("Await")) {
      // The await prefix: `await expr` (the operand is the prefix expression
      // that follows — `await fetch(u)?` wraps the await inside the `?`). The
      // checker holds the position law: an await fills a statement inside an
      // `async fn` and refuses everywhere else, naming the enclosing
      // function. One nesting charge, like every prefix form.
      if (!this.enterNesting(this.peek().span)) {
        return { kind: "ErrorExpr", span: this.peek().span };
      }
      try {
        const kw = this.advance();
        const expr = this.parsePrefixExpr(allowStructLit, allowBraceLit, stmtHead);
        return { kind: "AwaitExpr", expr, span: mergeSpans(kw.span, expr.span) };
      } finally {
        this.leaveNesting();
      }
    }
    if (this.at("Minus") || this.at("Bang")) {
      // Unary operators chain by direct recursion (`- - - x`), so each level
      // is guarded like any other nesting construct.
      if (!this.enterNesting(this.peek().span)) {
        return { kind: "ErrorExpr", span: this.peek().span };
      }
      try {
        const opTok = this.advance();
        const op = opTok.kind === "Minus" ? "-" : "!";
        const operand = this.parsePrefixExpr(allowStructLit, allowBraceLit, stmtHead);
        // A `-` directly before an integer literal folds into the literal
        // (the same law the pattern endpoints already spell): the literal's
        // range check sees the negative value, which is what lets
        // `-2147483648` and `-9223372036854775808i64` spell their types'
        // minima — the i64 minimum has no other literal spelling. A bare
        // IntLitExpr only: a postfix chain (`-2.abs()`) keeps the ordinary
        // reading, and an already-negative literal (`- -1`) never folds a
        // second time (the raw text would stop matching the value).
        if (op === "-" && operand.kind === "IntLitExpr" && operand.value >= 0n) {
          return {
            kind: "IntLitExpr",
            raw: `-${operand.raw}`,
            value: -operand.value,
            ...(operand.suffix !== undefined ? { suffix: operand.suffix } : {}),
            span: mergeSpans(opTok.span, operand.span),
          };
        }
        return {
          kind: "UnaryExpr",
          op,
          operand,
          span: mergeSpans(opTok.span, operand.span),
        };
      } finally {
        this.leaveNesting();
      }
    }
    return this.parsePostfixExpr(allowStructLit, allowBraceLit, stmtHead);
  }

  private parsePostfixExpr(allowStructLit: boolean, allowBraceLit: boolean, stmtHead = false): Expr {
    let expr = this.parsePrimaryExpr(allowStructLit, allowBraceLit);

    // Like binary folds, postfix steps (`f()`, `.x`, `?`, `as T`) deepen the
    // expression tree once per iteration without recursion, so they are
    // charged against the nesting budget too.
    let steps = 0;
    while (true) {
      // In statement position a leading `(` or `[` always begins a fresh
      // statement: neither reads as a postfix on the previous statement's
      // block-like value. The mis-glue this refuses — the line after
      // `if cond { }` opening with `(f())` glued onto the if as
      // `(ifexpr)(f())`, one call on the if's value that reached the checker
      // as E0224 "unit is not callable", and the line opening with `[1, 2]`
      // glued as an index on the if's value. A call or index that means the
      // block's value is spelled through a binding (`let xs = if cond { a }
      // else { b }; xs[0]`); in ordinary expression position the postfix
      // grammar is untouched — `let v = (if cond { a } else { b })[0]` keeps
      // indexing the if's value, and a closure keeps its immediately-invoked
      // call.
      if (stmtHead && (this.at("LParen") || this.at("LBracket")) && isBlockLikeExpr(expr)) {
        break;
      }

      // Explicit type arguments on a named call head: `f[T](x)`, `mod.f[T](x)`,
      // `Enum.Variant[T](x)`, `Map.new[K, V]()`. The bracketed list is consumed
      // only when it parses as type arguments AND is directly followed by the
      // call's `(` — anything else rewinds and falls through to the index
      // postfix below, so `a[i]`, `xs[a..b]` and every other `[` shape keep
      // their meaning. The list rides the CallExpr the `(` branch builds (the
      // callee node carries it across this one iteration); the checker
      // unifies it against the callee's type parameters. The statement gate
      // above already peeled off the block-like heads this branch could never
      // accept (isTypedCallHead is a named-value law), so the order here only
      // keeps the two `[` readers apart.
      if (this.at("LBracket") && this.isTypedCallHead(expr)) {
        const save = this.pos;
        const args = this.tryParseExplicitTypeArgs();
        if (args !== undefined && this.at("LParen")) {
          (expr as unknown as { typeArgs?: TypeExpr[] }).typeArgs = args;
        } else {
          this.pos = save;
        }
      }

      // Indexing: `a[i]` — sugar over the receiver's `get` element read
      // (checker and lowering own that mapping). This postfix binds like the
      // other postfix forms, so `a[i][j]`, `a[i].field` and `m.get(k)[0]`
      // all chain.
      if (this.at("LBracket")) {
        this.advance();
        // Slicing: `xs[start..end]` — a DotDot inside the brackets makes the
        // postfix a range view. The design record's slice law admits the open
        // ends as the sugar for `0` and the collection's length (`xs[..end]`,
        // `xs[start..]`, `xs[..]`): each builds the same SliceExpr with the
        // missing bound `undefined` (the checker and the borrowing lowering
        // resolve it before any walk). `..=` has no slice reading anywhere —
        // a slice's end is exclusive, the record's own law — so the literal
        // spelling refuses pointed naming it (a range value with an
        // inclusive end rides the impl-Index overload surface through a
        // binding or a parenthesized value instead).
        if (this.at("DotDot") || this.at("DotDotEq")) {
          const opTok = this.advance();
          if (opTok.kind === "DotDotEq") {
            // The inclusive spelling after the empty start: a comma makes
            // the bracket a range list whose first element is the inclusive
            // literal (the same element the method spelling's literal
            // carries — the checker's unset-endpoint law judges it); the
            // single-component bracket stays the slice reading, whose
            // exclusive-end law refuses byte-identically in the helper.
            expr = this.parseBracketInclusiveSeam(
              expr,
              undefined,
              opTok.span,
              "'..=' has no slice reading — a slice's end is exclusive (the design record's slice law); write 'xs[start..end]' for the borrowing view",
            );
            steps++;
            this.depth++;
            if (this.depth > Parser.MAX_NESTING_DEPTH) {
              this.reportDepthOverflow(expr.span);
              this.synchronizeDepthOverflow();
              break;
            }
            continue;
          }
          // `xs[..end]` / `xs[..]`: the open start. A trailing `..=`-shaped
          // tail after the empty start is the same exclusive-end refusal.
          if (this.at("DotDot") || this.at("DotDotEq")) {
            this.error(
              this.at("DotDotEq")
                ? "'..=' has no slice reading — a slice's end is exclusive (the design record's slice law); write 'xs[start..end]' for the borrowing view"
                : "a slice takes exactly two bounds — write 'xs[start..end]' with the open ends as the sugar ('xs[..end]', 'xs[start..]', 'xs[..]')",
              this.peek().span,
            );
            let depth = 1;
            while (depth > 0 && !this.atEof()) {
              const kind = this.advance().kind;
              if (kind === "LBracket") depth++;
              if (kind === "RBracket") depth--;
            }
            expr = { kind: "ErrorExpr", span: this.prev().span };
            continue;
          }
          let openEnd: Expr | undefined;
          if (!this.at("RBracket") && !this.atEof()) {
            openEnd = this.parseExpr(true, 1, true, false, true);
          }
          // A comma after the open-start component is the bracket RANGE
          // LIST's continuation (`g[..4, 0..3]`): the open-start spelling is
          // that list's first element (the unset start rides the RangeExpr
          // the same way an array literal's element does — the checker's
          // unset-endpoint law judges it exactly as it judges the method
          // spelling's literal). The single-component bracket keeps the
          // slice reading below.
          if (this.at("Comma")) {
            expr = this.parseBracketExclusiveList(expr, /* start */ undefined, openEnd, this.prev().span);
            steps++;
            this.depth++;
            if (this.depth > Parser.MAX_NESTING_DEPTH) {
              this.reportDepthOverflow(expr.span);
              this.synchronizeDepthOverflow();
              break;
            }
            continue;
          }
          const rBracket = this.expect("RBracket", "']' after the slice's bounds");
          expr = {
            kind: "SliceExpr",
            object: expr,
            ...(openEnd !== undefined ? { end: openEnd } : {}),
            span: mergeSpans(expr.span, rBracket?.span ?? this.prev().span),
          };
          steps++;
          this.depth++;
          if (this.depth > Parser.MAX_NESTING_DEPTH) {
            this.reportDepthOverflow(expr.span);
            this.synchronizeDepthOverflow();
            break;
          }
          continue;
        }
        // The bracket's component parse leaves the `..` seam for the postfix
        // (`noRange`): `xs[a..b]` is the two-bound slice, not an index whose
        // component is a range VALUE — the range-value reading belongs to
        // the impl-Index overload surface, spelled with a bound value
        // (`xs[r]`) or a parenthesized literal, and the checker resolves it
        // there.
        const index = this.parseExpr(true, 1, true, false, true);
        // A comma inside the brackets continues the index list (`a[i, j]`,
        // `a[i, j, k]`): the components ride the IndexExpr in written order,
        // and the checker lowers a two-or-more list as the receiver's
        // `get`/`set` call with the components as its arguments. The
        // typed-call gate above runs FIRST exactly as before, so a bracket
        // list whose entries spell types and sits directly before the call's
        // `(` stays the explicit-type-argument reading (`f[T, U](x)`) — this
        // loop parses only what that gate rewound.
        const indices: Expr[] = [index];
        // The bracket RANGE LIST's entry through a LATER component: a seam
        // after a component converts the list when the FIRST component
        // spelled a range at its root (`g[(0..4).step(2), 0..3]` — the
        // computed range the method spelling's literal carries). A plain
        // first component keeps the mix refusal below, byte-identical.
        let rangeElems: Expr[] | undefined;
        while (this.at("Comma")) {
          const comma = this.advance();
          if (this.at("RBracket") || this.atEof()) {
            this.error(
              "an index list names one expression per component — write the next index after the ',' (no trailing comma: 'a[i, j]')",
              comma.span,
            );
            expr = this.skipBracketTail();
            continue;
          }
          let comp = this.parseExpr(true, 1, true, false, true);
          // The two-bounds slice reads ONE range in its own bracket — a
          // plain-first list and a slice do not mix (`a[i, j..k]` is neither
          // an index list nor a slice), so the `..` after a later component
          // refuses with the slice surface named. A range-rooted first
          // component makes the seam the range list's own spelling instead:
          // the component takes the range value it wrote, and the list
          // rides the overload surface's `Array[Range]` shape.
          if (this.at("DotDot") || this.at("DotDotEq")) {
            const seam = this.seamElement(index, comp, rangeElems);
            if (seam === undefined) {
              expr = this.skipBracketTail();
              continue;
            }
            const elems: Expr[] = seam.startList !== undefined ? seam.startList : (rangeElems ?? []);
            elems.push(seam.element);
            rangeElems = elems;
            continue;
          }
          if (rangeElems !== undefined) rangeElems.push(comp);
          else indices.push(comp);
        }
        if (rangeElems !== undefined) {
          const rBracket = this.expect("RBracket", "']' after the bracket's range list");
          expr = {
            kind: "IndexExpr",
            object: expr,
            indices: rangeElems,
            rangeList: true,
            span: mergeSpans(expr.span, rBracket?.span ?? this.prev().span),
          };
          steps++;
          this.depth++;
          if (this.depth > Parser.MAX_NESTING_DEPTH) {
            this.reportDepthOverflow(expr.span);
            this.synchronizeDepthOverflow();
            break;
          }
          continue;
        }
        // `xs[a..b]`: the DotDot after the first bound turns the postfix into
        // a slice, the open end (`xs[start..]`) included. `..=` has no slice
        // reading (the design record's slice law: a slice's end is
        // exclusive), so it refuses pointed; a second `..` after the seam is
        // the two-endpoint law's own refusal.
        if (this.at("DotDot") || this.at("DotDotEq")) {
          const opTok = this.advance();
          if (opTok.kind === "DotDotEq") {
            // The inclusive spelling after the first bound: a comma makes
            // the bracket a range list whose first element is the inclusive
            // literal (`g[1..=2, 0..3]` — the element the method spelling's
            // literal carries); the single-component bracket stays the
            // slice reading, whose exclusive-end law refuses
            // byte-identically in the helper.
            expr = this.parseBracketInclusiveSeam(
              expr,
              index,
              opTok.span,
              "'..=' has no slice reading — a slice's end is exclusive (the design record's slice law); write 'xs[start..end]' for the borrowing view, or ride an inclusive range value through the impl-Index overload surface with a binding",
            );
            steps++;
            this.depth++;
            if (this.depth > Parser.MAX_NESTING_DEPTH) {
              this.reportDepthOverflow(expr.span);
              this.synchronizeDepthOverflow();
              break;
            }
            continue;
          }
          if (this.at("DotDot") || this.at("DotDotEq")) {
            this.error(
              "a range has exactly two endpoints — write 'xs[start..end]'; the slice takes one '..' between its bounds",
              this.peek().span,
            );
            let depth = 1;
            while (depth > 0 && !this.atEof()) {
              const kind = this.advance().kind;
              if (kind === "LBracket") depth++;
              if (kind === "RBracket") depth--;
            }
            expr = { kind: "ErrorExpr", span: this.prev().span };
            continue;
          }
          let end: Expr | undefined;
          if (!this.at("RBracket") && !this.atEof()) {
            end = this.parseExpr(true, 1, true, false, true);
          }
          // A comma after the end bound is the bracket RANGE LIST's
          // continuation (`g[0..4, 0..3]`): the range spelling is that
          // list's first element, and the overload surface (an `impl Index`
          // `get` taking the `Array[Range]` the list spells) resolves it —
          // the checker wraps the components into that array value exactly
          // as the method spelling's literal reaches it. The single-range
          // bracket keeps the slice reading below, and the dense builtins'
          // borrowing-slice law answers it unchanged.
          if (this.at("Comma")) {
            expr = this.parseBracketExclusiveList(expr, index, end, this.prev().span);
            steps++;
            this.depth++;
            if (this.depth > Parser.MAX_NESTING_DEPTH) {
              this.reportDepthOverflow(expr.span);
              this.synchronizeDepthOverflow();
              break;
            }
            continue;
          }
          if (this.at("DotDot") || this.at("DotDotEq")) {
            this.error(
              "a range has exactly two endpoints — the slice takes one '..' between its bounds",
              this.peek().span,
            );
            let depth = 1;
            while (depth > 0 && !this.atEof()) {
              const kind = this.advance().kind;
              if (kind === "LBracket") depth++;
              if (kind === "RBracket") depth--;
            }
            expr = { kind: "ErrorExpr", span: this.prev().span };
            continue;
          }
          const rBracket = this.expect("RBracket", "']' after the slice's end bound");
          expr = {
            kind: "SliceExpr",
            object: expr,
            start: index,
            ...(end !== undefined ? { end } : {}),
            span: mergeSpans(expr.span, rBracket?.span ?? this.prev().span),
          };
          steps++;
          this.depth++;
          if (this.depth > Parser.MAX_NESTING_DEPTH) {
            this.reportDepthOverflow(expr.span);
            this.synchronizeDepthOverflow();
            break;
          }
          continue;
        }
        const rBracket = this.expect("RBracket", "']' after the index");
        expr = {
          kind: "IndexExpr",
          object: expr,
          indices,
          span: mergeSpans(expr.span, rBracket?.span ?? this.prev().span),
        };
        steps++;
        this.depth++;
        if (this.depth > Parser.MAX_NESTING_DEPTH) {
          this.reportDepthOverflow(expr.span);
          this.synchronizeDepthOverflow();
          break;
        }
        continue;
      }

      if (this.eat("LParen")) {
        const args: Expr[] = [];
        while (!this.at("RParen") && !this.atEof()) {
          const arg = this.parseExpr(true);
          // The call-site spread, `f(prefix, xs...)`: the Ellipsis after the
          // expression wraps it in the spread node. Only the LAST argument
          // carries it — a comma after a spread has nothing left to gather,
          // so the argument list ends here with the pointed error and the
          // loop consumes the stray tail.
          const ellipsis = this.eat("Ellipsis");
          if (ellipsis !== undefined) {
            args.push({
              kind: "SpreadExpr",
              expr: arg,
              span: mergeSpans(arg.span, ellipsis.span),
            });
            if (this.eat("Comma") !== undefined && !this.at("RParen")) {
              this.error(
                "a spread argument must be the last — 'xs...' gathers the callee's remaining arguments, so no argument can follow it",
                this.peek().span,
              );
              while (!this.at("RParen") && !this.atEof()) {
                this.advance();
              }
            }
            break;
          }
          args.push(arg);
          if (!this.eat("Comma")) break;
        }
        const rparen = this.expect("RParen", "')'");
        // The typed-call gate above parks explicit type arguments on the
        // callee node for exactly this step; lift them onto the call and
        // leave the callee node clean for every other walker.
        const head = expr as unknown as { typeArgs?: TypeExpr[] };
        const typeArgs = head.typeArgs;
        if (typeArgs !== undefined) delete head.typeArgs;
        const call: CallExpr = {
          kind: "CallExpr",
          callee: expr,
          args,
          span: mergeSpans(expr.span, rparen?.span ?? this.prev().span),
        };
        if (typeArgs !== undefined) call.typeArgs = typeArgs;
        expr = call;
        steps++;
        this.depth++;
        if (this.depth > Parser.MAX_NESTING_DEPTH) {
          this.reportDepthOverflow(expr.span);
          this.synchronizeDepthOverflow();
          break;
        }
        continue;
      }

      if (this.eat("Dot")) {
        // Named field access: struct fields and method values (`p.x`, `h.op`).
        if (this.at("Ident")) {
          const fieldTok = this.advance();
          expr = {
            kind: "FieldExpr",
            object: expr,
            field: fieldTok.text,
            fieldSpan: fieldTok.span,
            span: mergeSpans(expr.span, fieldTok.span),
          };
          steps++;
          this.depth++;
          if (this.depth > Parser.MAX_NESTING_DEPTH) {
            this.reportDepthOverflow(expr.span);
            this.synchronizeDepthOverflow();
            break;
          }
          continue;
        }
        // Integer-literal field access: tuple element selection (`t.0`, `t.1`).
        // Only a bare numeral counts; `t.0i64` and friends stay errors.
        const numTok = this.peek();
        if (numTok.kind === "IntLit" && /^\d+$/.test(numTok.text)) {
          this.advance();
          expr = {
            kind: "FieldExpr",
            object: expr,
            field: numTok.text,
            fieldSpan: numTok.span,
            span: mergeSpans(expr.span, numTok.span),
          };
          steps++;
          this.depth++;
          if (this.depth > Parser.MAX_NESTING_DEPTH) {
            this.reportDepthOverflow(expr.span);
            this.synchronizeDepthOverflow();
            break;
          }
          continue;
        }
        // A dotted float token in field position splits into one tuple field
        // access per numeral: `t.1.5` lexes as Dot + FloatLit("1.5") because
        // the lexer joins `1.5` into one token, and the chain means `t.1.5`
        // — field 1 of t, then field 5 of that. Only digits-and-dots split;
        // suffixed or exponent spellings stay errors.
        if (numTok.kind === "FloatLit" && /^\d+(\.\d+)+$/.test(numTok.text)) {
          this.advance();
          let consumed = numTok.span.start;
          for (const part of numTok.text.split(".")) {
            const fieldSpan = makeSpan(consumed, consumed + part.length);
            consumed += part.length + 1;
            expr = {
              kind: "FieldExpr",
              object: expr,
              field: part,
              fieldSpan,
              span: mergeSpans(expr.span, fieldSpan),
            };
            steps++;
            this.depth++;
            if (this.depth > Parser.MAX_NESTING_DEPTH) {
              this.reportDepthOverflow(expr.span);
              this.synchronizeDepthOverflow();
              break;
            }
          }
          continue;
        }
        const fieldTok = this.expect("Ident", "field name");
        const field = fieldTok?.text ?? RECOVERY_NAME;
        const fieldSpan = fieldTok?.span ?? this.prev().span;
        expr = {
          kind: "FieldExpr",
          object: expr,
          field,
          fieldSpan,
          span: mergeSpans(expr.span, fieldSpan),
        };
        steps++;
        this.depth++;
        if (this.depth > Parser.MAX_NESTING_DEPTH) {
          this.reportDepthOverflow(expr.span);
          this.synchronizeDepthOverflow();
          break;
        }
        continue;
      }

      const qTok = this.eat("Question");
      if (qTok) {
        expr = {
          kind: "TryExpr",
          expr,
          span: mergeSpans(expr.span, qTok.span),
        };
        steps++;
        this.depth++;
        if (this.depth > Parser.MAX_NESTING_DEPTH) {
          this.reportDepthOverflow(expr.span);
          this.synchronizeDepthOverflow();
          break;
        }
        continue;
      }

      // Postfix cast: `expr as Target`, or the fallible `expr as? Target`
      // (the TryFrom conversion answering `Result[T, E]`). Both bind tighter
      // than every binary operator, so `x as i64 + 1` parses as `(x as i64)
      // + 1`, and casts chain: `v as i64 as f64`.
      if (this.at("As")) {
        this.advance();
        const fallible = this.eat("Question") !== undefined;
        const targetType = this.parseTypeExpr();
        expr = {
          kind: "CastExpr",
          expr,
          targetType,
          ...(fallible ? { fallible: true as const } : {}),
          span: mergeSpans(expr.span, targetType.span),
        };
        steps++;
        this.depth++;
        if (this.depth > Parser.MAX_NESTING_DEPTH) {
          this.reportDepthOverflow(expr.span);
          this.synchronizeDepthOverflow();
          break;
        }
        continue;
      }

      break;
    }
    this.depth -= steps;

    return expr;
  }

  private looksLikeStructLiteral(): boolean {
    if (!this.at("LBrace")) return false;
    const t1 = this.peek(1).kind;
    if (t1 === "RBrace") return true;
    // The struct update's base-only head: `P { ..base }`.
    if (t1 === "DotDot") return true;
    if (t1 !== "Ident") return false;
    const t2 = this.peek(2).kind;
    // Longhand field head: `P { x: ... }`. The punned heads too: a bare
    // field name ends the list (`P { x }`) or a comma continues it
    // (`P { x, y }`). Nothing else reads as a field — an ident followed by
    // `..` is no field list (the base rides its own comma after a field).
    return t2 === "Colon" || t2 === "Comma" || t2 === "RBrace";
  }

  /**
   * Whether `expr` can head an explicit-type-arguments call: a bare name, a
   * `.` path (`mod.f`, `Enum.Variant`), or a field path (`Type.new`,
   * `recv.method`). Only these heads attempt the `[T, U]` list before `(`;
   * every other bracket stays an index postfix, so the parse never rewrites
   * an indexing shape it cannot mean. The checker refuses the list on every
   * callee it cannot mean — a method's receiver fixes its types — with the
   * voice that names the spelling.
   */
  private isTypedCallHead(expr: Expr): boolean {
    return (
      expr.kind === "IdentExpr" || expr.kind === "PathExpr" || expr.kind === "FieldExpr"
    );
  }

  /**
   * Parse an explicit type-argument list `[T, U]` in expression position,
   * after the caller has seen the opening `[`. Returns undefined (with any
   * diagnostics from the attempt retracted) when the contents do not parse as
   * type arguments, so the caller can rewind and report a better error.
   */
  private tryParseExplicitTypeArgs(): TypeExpr[] | undefined {
    if (!this.eat("LBracket")) return undefined;
    const args: TypeExpr[] = [];
    const beforeDiagnostics = this.diagnostics.length;
    while (!this.at("RBracket") && !this.atEof()) {
      // The same slot law a type expression's own brackets follow: a slot
      // that starts a constant expression (`Mat[3, 4] { ... }`) parses as
      // the const argument, everything else as a type.
      const arg = this.constExprShaped() ? this.parseConstExprTypeArg() : this.parseTypeExpr();
      if (arg.kind === "ErrorType") {
        this.diagnostics.length = beforeDiagnostics;
        return undefined;
      }
      args.push(arg);
      if (!this.eat("Comma")) break;
    }
    const rb = this.expect("RBracket", "']'");
    if (rb === undefined || args.length === 0) {
      this.diagnostics.length = beforeDiagnostics;
      return undefined;
    }
    return args;
  }

  private parsePrimaryExpr(allowStructLit: boolean, allowBraceLit: boolean): Expr {
    const tok = this.peek();

    switch (tok.kind) {
      case "IntLit":
        this.advance();
        return parseIntLiteralToken(tok);

      case "FloatLit":
        this.advance();
        return parseFloatLiteralToken(tok);

      case "True":
        this.advance();
        return { kind: "BoolLitExpr", value: true, span: tok.span };

      case "False":
        this.advance();
        return { kind: "BoolLitExpr", value: false, span: tok.span };

      case "CharLit":
        this.advance();
        return {
          kind: "CharLitExpr",
          value: unescapeCharLiteral(tok.text),
          span: tok.span,
        };

      case "StringLit": {
        this.advance();
        const pieces = splitInterpolation(tok.text);
        if (!pieces.some((piece) => piece.kind === "expr")) {
          return {
            kind: "StringLitExpr",
            value: unescapeStringLiteral(tok.text),
            span: tok.span,
          };
        }
        const parts: InterpPart[] = [];
        for (const piece of pieces) {
          if (piece.kind === "text") {
            if (piece.text.length > 0) {
              parts.push({ kind: "text", value: unescapeStringText(piece.text) });
            }
          } else {
            const offset = tok.span.start + piece.start;
            const body = splitInterpBody(piece.text);
            const spec = body.spec !== undefined
              ? this.parseFormatSpec(body.spec, offset + body.specStart)
              : undefined;
            const expr = this.parseInterpolation(body.expr, offset);
            if (spec !== undefined) {
              parts.push({ kind: "expr", expr, spec });
            } else {
              parts.push({ kind: "expr", expr });
            }
          }
        }
        return { kind: "InterpStringExpr", parts, span: tok.span };
      }

      case "RawStringLit": {
        // One verbatim string: no escapes decoded, no interpolation, the
        // C#/Kotlin indentation already stripped by the value walk. The
        // token's exact text rides along so the formatter prints the
        // literal as written.
        this.advance();
        return {
          kind: "StringLitExpr",
          value: rawStringLiteralValue(tok.text),
          raw: tok.text,
          span: tok.span,
        };
      }

      case "BytesLit":
        this.advance();
        return {
          kind: "BytesLitExpr",
          bytes: unescapeBytesLiteral(tok.text),
          span: tok.span,
        };

      case "Ident": {
        this.advance();
        // Path expression: what `a.b` means is decided by what `a` is — a
        // local binding (field or method), then a type name (variant or
        // static call: `Result.Ok`, `Array.new`), then a module name
        // (`json.parse`) — resolved in that fixed order by the checker and
        // the driver's rewriter. The parser builds one PathExpr for the whole
        // dot chain and carries each segment's own span.
        if (this.at("Dot") && this.peek(1).kind === "Ident") {
          const segments = [tok.text];
          const segmentSpans = [tok.span];
          let endSpan: Span = tok.span;
          // Like binary folds and postfix steps, the chain is charged against
          // the nesting budget per segment — the checker desugars a long path
          // into a field chain of the same depth — and the charge is released
          // once the chain ends, so it bounds this loop's iterations only and
          // never accumulates across the file.
          let chainSteps = 0;
          while (this.at("Dot") && this.peek(1).kind === "Ident") {
            this.advance();
            const seg = this.expect("Ident", "identifier after '.'");
            if (!seg) break;
            segments.push(seg.text);
            segmentSpans.push(seg.span);
            endSpan = seg.span;
            chainSteps++;
            this.depth++;
            if (this.depth > Parser.MAX_NESTING_DEPTH) {
              this.reportDepthOverflow(mergeSpans(tok.span, endSpan));
              this.synchronizeDepthOverflow();
              break;
            }
          }
          this.depth -= chainSteps;
          const qualifiedName = segments.join(".");
          // Struct literal through a module: vector.Point { x: 1, y: 2 }.
          if (allowStructLit && this.looksLikeStructLiteral()) {
            return this.parseStructLitExpr(tok, qualifiedName, mergeSpans(tok.span, endSpan));
          }
          // Generic struct literal through a module with explicit type
          // arguments: vector.Pair[i32] { a: 1, b: 2 } — the same
          // try-and-restore dance as the plain-ident branch below, so a `[`
          // that is not followed by a struct literal stays a turbofish-style
          // index for the postfix handler's targeted message.
          if (allowStructLit && this.at("LBracket")) {
            const save = this.pos;
            const args = this.tryParseExplicitTypeArgs();
            if (args !== undefined && this.looksLikeStructLiteral()) {
              const lit = this.parseStructLitExpr(tok, qualifiedName, mergeSpans(tok.span, endSpan));
              lit.typeArgs = args;
              return lit;
            }
            this.pos = save;
          }
          return {
            kind: "PathExpr",
            segments,
            segmentSpans,
            span: mergeSpans(tok.span, endSpan),
          };
        }

        // Struct literal: Point { x: 1, y: 2 }
        if (allowStructLit && this.looksLikeStructLiteral()) {
          return this.parseStructLitExpr(tok);
        }

        // Generic struct literal with explicit type arguments: Pair[i32] { ... }.
        // A '[' after an identifier is only consumed when a struct literal
        // follows it; every other use (a turbofish call like `id[i32](5)`) is
        // left for the postfix handler, which reports it with a targeted message.
        if (allowStructLit && this.at("LBracket")) {
          const save = this.pos;
          const args = this.tryParseExplicitTypeArgs();
          if (args !== undefined && this.looksLikeStructLiteral()) {
            const lit = this.parseStructLitExpr(tok);
            lit.typeArgs = args;
            return lit;
          }
          this.pos = save;
        }

        return { kind: "IdentExpr", name: tok.text, span: tok.span };
      }

      case "LParen": {
        const start = this.advance().span;
        if (this.eat("RParen")) {
          return {
            kind: "UnitLitExpr",
            span: mergeSpans(start, this.prev().span),
          };
        }
        const inner = this.parseExpr(true);
        // A comma turns the parenthesized expression into a tuple. There are
        // no single-element tuples: `(x)` is just `x`, and `(x,)` is rejected
        // with a note rather than silently becoming `x`.
        if (this.at("Comma")) {
          const commaTok = this.advance();
          if (this.at("RParen")) {
            this.error(
              "single-element tuples are not supported; '(x)' is just 'x'",
              commaTok.span,
            );
            this.expect("RParen", "')'");
            return inner;
          }
          const elems: Expr[] = [inner];
          while (true) {
            elems.push(this.parseExpr(true));
            if (!this.eat("Comma")) break;
            if (this.at("RParen")) break; // tolerate a trailing comma in a >=2 tuple
          }
          const rparen = this.expect("RParen", "')'");
          const tuple: TupleExpr = {
            kind: "TupleExpr",
            elems,
            span: mergeSpans(start, rparen?.span ?? this.prev().span),
          };
          return tuple;
        }
        this.expect("RParen", "')'");
        return inner;
      }

      // An array literal `[a, b, ...]`. A LEADING '[' cannot start any other
      // expression (indexing is postfix, type arguments ride types), so this
      // form is unambiguous in every expression position — including the
      // header contexts (`if`, `while`, `for`) where brace literals are off.
      case "LBracket":
        return this.parseArrayLitExpr();

      case "LBrace":
        // A brace in expression position: a map/set literal when the contents
        // read as elements (see looksLikeCollectionLiteral), and a block
        // expression otherwise. Statement-leading braces keep the block: the
        // statement loop reaches this handler with allowBraceLit=false.
        if (allowBraceLit && this.looksLikeCollectionLiteral()) {
          return this.parseCollectionLiteral();
        }
        return this.parseBlockExpr();

      case "If":
        return this.parseIfExpr();

      case "Match":
        return this.parseMatchExpr();

      case "Loop":
        // The divergence loop is an expression like `if` and `match` — its
        // value is the join of its break values (a `break` with no value
        // contributes unit), so it reads in initializer, argument and tail
        // positions; statement position is the ordinary expression statement.
        return this.parseLoopExpr();

      case "Fn":
        // In expression position `fn` only starts a closure: `fn(x: i32) -> i32 { ... }`.
        if (this.atClosureStart()) {
          this.advance();
          return this.parseClosureExpr(tok);
        }
        this.error(
          "expected '(' after 'fn' in a closure expression; closures are written 'fn(params) -> T { ... }'",
          this.peek().span,
        );
        this.advance();
        return { kind: "ErrorExpr", span: tok.span };

      default: {
        // An Invalid token is a character that starts no token at all: the
        // lexer's E0009 already named it at this exact span, so a parser
        // complaint about the same character would only repeat the report.
        if (RESERVED_PINS.has(tok.kind)) {
          // The reserved word in expression position: the same pin message
          // every identifier expectation gives, so the word refuses with
          // its reason wherever it appears.
          const pin = RESERVED_PINS.get(tok.kind)!;
          this.error(reservedWordMessage(pin), tok.span, "E0100", {
            help: reservedWordHelp(pin, "binding"),
          });
        } else if (tok.kind !== "Invalid") {
          this.error(`expected expression, found ${this.tokenDesc(tok)}`, tok.span);
        }
        if (
          !this.atEof() &&
          tok.kind !== "RBrace" &&
          tok.kind !== "RParen" &&
          tok.kind !== "Semi" &&
          tok.kind !== "Comma" &&
          !ITEM_START_TOKENS.has(tok.kind)
        ) {
          this.advance();
        }
        return { kind: "ErrorExpr", span: tok.span };
      }
    }
  }

  private parseStructLitExpr(nameTok: Token, qualifiedName?: string, qualifiedSpan?: Span): StructLitExpr {
    this.expect("LBrace", "'{'");
    const fields: StructLitField[] = [];
    let base: Expr | undefined;
    while (!this.at("RBrace") && !this.atEof()) {
      // The struct update's base: `P { x: 7, ..base }` — one optional
      // expression, last in the list, overriding nothing and read (not
      // consumed) for every field the listed inits leave out.
      if (this.at("DotDot")) {
        this.advance();
        base = this.parseExpr(true);
        if (this.eat("Comma")) continue;
        break;
      }
      const fName = this.expect("Ident", "field name");
      if (!fName) {
        while (!this.at("Comma") && !this.at("RBrace") && !this.atEof()) {
          this.advance();
        }
        this.eat("Comma");
        continue;
      }
      if (this.eat("Colon")) {
        const value = this.parseExpr(true);
        fields.push({
          name: fName.text,
          nameSpan: fName.span,
          value,
          span: mergeSpans(fName.span, value.span),
        });
        if (!this.eat("Comma")) {
          break;
        }
        continue;
      }
      // Punned field: a bare identifier names the field and the in-scope
      // binding of the same name — `P { x, y }` spells `P { x: x, y: y }`.
      // The value is the identifier itself at the name's span, so every
      // stage below (the checker's binding resolution and field-type
      // unification, the RC pass, the lowering) sees exactly the longhand
      // the pun abbreviates; the `punned` flag exists so the formatter
      // prints the bare name back and the checker can extend the
      // missing-field voice when no binding is there to pun.
      if (!this.at("Comma") && !this.at("RBrace") && !this.at("DotDot") && !this.atEof()) {
        const bad = this.peek();
        this.error(
          `expected ':' after field name, found ${this.tokenDesc(bad)}; a bare '${fName.text}' is a punned field (the binding of the same name), and an explicit value needs '${fName.text}:'`,
          bad.span,
        );
        while (!this.at("Comma") && !this.at("RBrace") && !this.at("DotDot") && !this.atEof()) {
          this.advance();
        }
      }
      const punnedValue: Expr = { kind: "IdentExpr", name: fName.text, span: fName.span };
      fields.push({
        name: fName.text,
        nameSpan: fName.span,
        value: punnedValue,
        punned: true,
        span: fName.span,
      });
      if (!this.eat("Comma")) {
        break;
      }
    }
    const rbrace = this.expect("RBrace", "'}'");
    // The name is the bare identifier, or a `.`-qualified path
    // (`vector.Point`) whose span covers every segment.
    const name = qualifiedName ?? nameTok.text;
    const nameSpan = qualifiedSpan ?? nameTok.span;
    return {
      kind: "StructLitExpr",
      name,
      nameSpan,
      fields,
      ...(base !== undefined ? { base } : {}),
      span: mergeSpans(nameTok.span, rbrace?.span ?? this.prev().span),
    };
  }

  /**
   * Whether the `[` at the cursor opens a fixed-array TYPE: a `;` at bracket
   * depth 1 before the matching `]`. The scan looks THROUGH nested brackets
   * (so `[[i32; 2]; 2]` is a type — the inner `;` sits at depth 2 and the
   * outer one at depth 1) and treats every bracket kind uniformly, so a
   * tuple-typed element `(i32, [f32; 2])` still reads as a type. Element
   * commas, a bare `[T]` and EOF all answer false — the caller reports the
   * array-literal-is-not-a-type error for those.
   */
  private fixedArrayShaped(): boolean {
    let depth = 0;
    for (let i = this.pos; i < this.tokens.length; i++) {
      const k = this.tokens[i]!.kind;
      if (k === "Eof") return false;
      if (k === "LBracket" || k === "LBrace" || k === "LParen") depth++;
      else if (k === "RBracket" || k === "RBrace" || k === "RParen") {
        depth--;
        if (depth <= 0) return false;
      } else if (k === "Semi" && depth === 1) return true;
    }
    return false;
  }

  /** Parse an array literal `[a, b, ...]` — the `[` is already current. */
  private parseArrayLitExpr(): Expr {
    const start = this.advance().span; // '['
    const elems: Expr[] = [];
    let repeat: { count: number; countProj?: { head: string; headSpan: Span; member: string; memberSpan: Span }; countExpr?: Expr } | undefined;
    while (!this.at("RBracket") && !this.atEof()) {
      elems.push(this.parseExpr(true));
      if (!this.eat("Comma")) break;
    }
    // `;` after exactly one element is the fixed-array REPEAT spelling
    // `[v; N]` — the value expression followed by the count, the same
    // grammar the `[T; N]` type spelling carries. Any other element count
    // before the `;` stays the old diagnostic: the spelling is almost
    // always the fixed-array TYPE reaching an expression position, and
    // types disambiguate by position.
    if (this.at("Semi")) {
      if (elems.length === 1) {
        this.advance(); // ';'
        // The count is a plain integer literal, or the associated-const
        // projection `T.CAP` — a type parameter naming a bound trait's const,
        // which the checker resolves per instantiation (the associated-consts
        // law). Any other spelling keeps the literal-shape refusal.
        const lenTok = this.peek();
        const proj =
          lenTok.kind === "Ident" && this.peek(1).kind === "Dot" && this.peek(2).kind === "Ident"
            ? { head: lenTok.text, headSpan: lenTok.span, member: this.peek(2).text, memberSpan: this.peek(2).span }
            : undefined;
        if (proj !== undefined) {
          this.advance();
          this.advance();
          this.advance();
          repeat = { count: 0, countProj: proj };
        } else if (lenTok.kind === "IntLit" && /^[0-9]+$/.test(lenTok.text)) {
          this.advance();
          repeat = { count: Number(lenTok.text) };
        } else if (lenTok.kind === "Ident" || this.constExprShaped()) {
          // A constant-expression count (`[0.0; N]` over a const parameter,
          // `[0.0; SIZE * 2]` over a const item): the checker folds it per
          // instantiation, the same law the fixed-array type's length
          // expression follows. The closing bracket belongs to the outer
          // expect, exactly like the literal and projection counts.
          const countArg = this.parseConstExprTypeArg();
          repeat = { count: 0, countExpr: countArg.expr };
        } else {
          this.error(
            "the repeat count of a '[v; N]' literal must be a plain positive integer literal, an associated-const projection 'T.CAP' over a bounded type parameter, or a constant expression over a const item or a const parameter: write '[0.0; 16]', '[0.0; T.CAP]' or '[0.0; SIZE * 2]'",
            lenTok.span,
          );
          while (!this.at("RBracket") && !this.atEof()) this.advance();
        }
      } else {
        this.error(
          "';' cannot appear in an array literal — the repeat spelling '[v; N]' takes exactly one element before the semicolon, and a fixed-array TYPE '[T; N]' exists only in type positions (annotations, parameters, fields); write 'let a: [i32; 3] = [0; 3]' to build one",
          this.peek().span,
        );
        while (!this.at("RBracket") && !this.atEof()) this.advance();
      }
    }
    const rBracket = this.expect("RBracket", "']' after the array literal");
    return {
      kind: "ArrayLitExpr",
      elems,
      ...(repeat !== undefined ? { repeat } : {}),
      span: mergeSpans(start, rBracket?.span ?? this.prev().span),
    };
  }

  /**
   * Whether the current `{` opens a map or set literal rather than a block
   * expression. One bounded token scan decides: the first depth-0 terminator
   * inside the braces names the form —
   *
   * - `}` immediately: the empty map (the empty set is `Set.new()`).
   * - `,` before any `:`: a set literal (`{a, b}`; a lone trailing comma
   *   `{a,}` keeps one-element sets writable).
   * - `:` before any `,`: a map literal (`{k: v, ...}`). The loop-label
   *   spelling is exempt: `x: while ...` inside the braces is a labeled
   *   statement, so a `:` whose previous token is an identifier and whose
   *   next token is `while` or `for` keeps the block.
   * - `;` or a statement keyword (`let`, `return`, `if`, `match`, a closure
   *   `fn(`, ...): statements — a block expression.
   * - a complete expression followed straight by `}` (no comma): a block
   *   whose tail is that expression.
   *
   * The scan tracks (), [], {} nesting so an element's own commas and braces
   * (`{[1, 2], {3}}`) never read as top-level separators, and it bails to
   * "block" past a token budget so pathological bodies stay cheap.
   */
  private looksLikeCollectionLiteral(): boolean {
    if (!this.at("LBrace")) return false;
    if (this.peek(1).kind === "RBrace") return true;
    let depth = 0;
    const limit = Math.min(this.pos + COLLECTION_LIT_SCAN_LIMIT, this.tokens.length);
    for (let i = this.pos + 1; i < limit; i++) {
      const kind = this.tokens[i]!.kind;
      if (kind === "LParen" || kind === "LBracket" || kind === "LBrace") {
        depth++;
        continue;
      }
      if (kind === "RParen" || kind === "RBracket") {
        if (depth > 0) depth--;
        continue;
      }
      if (kind === "RBrace") {
        if (depth > 0) {
          depth--;
          continue;
        }
        return false; // complete expression, no separator: block with a tail
      }
      if (depth > 0) continue;
      if (kind === "Comma") return true;
      if (kind === "Semi") return false;
      if (kind === "Colon") {
        const prev = this.tokens[i - 1]!.kind;
        const next = this.tokens[i + 1]?.kind;
        if (prev === "Ident" && (next === "While" || next === "Loop" || next === "For")) return false;
        return true;
      }
      if (
        kind === "Let" ||
        kind === "Return" ||
        kind === "Break" ||
        kind === "Continue" ||
        kind === "While" ||
        kind === "Loop" ||
        kind === "For" ||
        kind === "If" ||
        kind === "Match" ||
        (kind === "Fn" && this.tokens[i + 1]?.kind === "LParen")
      ) {
        return false;
      }
    }
    return false;
  }

  /**
   * Parse a map literal `{k: v, ...}` or a set literal `{a, b, ...}` — the
   * form was already decided by looksLikeCollectionLiteral. Entries parse
   * like struct-literal fields (expression, `:`-or-comma separated), and a
   * trailing comma is tolerated in both forms.
   */
  private parseCollectionLiteral(): Expr {
    const start = this.advance().span; // '{'
    if (this.at("RBrace")) {
      const rbrace = this.advance();
      const empty: MapLitExpr = {
        kind: "MapLitExpr",
        entries: [],
        span: mergeSpans(start, rbrace.span),
      };
      return empty;
    }
    // The scan promised a `,` or `:` at depth 0 before any statement token;
    // re-decide here from the first element so the error surfaces once.
    const savePos = this.pos;
    const saveDiags = this.diagnostics.length;
    const first = this.parseExpr(true);
    const kind = this.peek().kind;
    if (kind === "Colon") {
      // Map literal. (A struct-literal-like `x: v` after a bare expression is
      // intentionally not recoverable here: map keys are expressions.)
      this.advance();
      const firstValue = this.parseExpr(true);
      const entries: MapLitEntry[] = [
        { key: first, value: firstValue, span: mergeSpans(first.span, firstValue.span) },
      ];
      while (this.eat("Comma")) {
        if (this.at("RBrace")) break; // tolerate a trailing comma
        const key = this.parseExpr(true);
        this.expect("Colon", "':' after the key in a map literal");
        const value = this.parseExpr(true);
        entries.push({ key, value, span: mergeSpans(key.span, value.span) });
      }
      const rbrace = this.expect("RBrace", "'}' after the map literal");
      return {
        kind: "MapLitExpr",
        entries,
        span: mergeSpans(start, rbrace?.span ?? this.prev().span),
      };
    }
    if (kind === "Comma") {
      // Set literal: `{a, b, ...}`. The scan promises a set only when a
      // depth-0 comma came first, so `kind` is `Comma` here; `{a}` (single
      // element, no comma) never reaches this method — the scan refuses it
      // and it parses as a block with a tail. No defensive arm handles
      // `kind === "RBrace"`: the scan's promise — a depth-0 separator
      // precedes every promised literal — makes one unreachable, and its
      // firing would silently drop the element. The routing battery in
      // collection-literals.test.ts is the guard, and a scan that ever lied
      // lands in the rewind-block path below, whose diagnostics are loud.
      const elems: Expr[] = [first];
      while (this.eat("Comma")) {
        if (this.at("RBrace")) break; // tolerate a trailing comma
        elems.push(this.parseExpr(true));
      }
      const rbrace = this.expect("RBrace", "'}' after the set literal");
      return {
        kind: "SetLitExpr",
        elems,
        span: mergeSpans(start, rbrace?.span ?? this.prev().span),
      };
    }
    // The scan said literal but the first element is followed by something
    // else (`{a b}`): rewind and let the block parser produce its usual
    // diagnostics for the statement shape.
    this.pos = savePos;
    this.diagnostics.length = saveDiags;
    return this.parseBlockExpr();
  }

  /**
   * Parse the expression inside `${...}`. Its text is lexed on its own at
   * span base `offset` — the body's composite position in the whole file —
   * so every birthed span and diagnostic addresses the whole file directly.
   */
  private parseInterpolation(text: string, offset: number): Expr {
    const whole = makeSpan(offset, offset + text.length);
    if (text.trim().length === 0) {
      this.error("expected an expression in string interpolation", whole);
      return { kind: "ErrorExpr", span: whole };
    }
    const lexed = tokenize(text, undefined, offset);
    // A '#' lexes now (the attribute marker), but an interpolation carries
    // expressions only — the one near-miss gets its own pointed line instead
    // of the parser's two generic reports around the same token.
    if (lexed.tokens[0]?.kind === "Hash") {
      // The token spans above are already born in file coordinates.
      this.error(
        "a '#' inside a string interpolation starts no expression — attributes ride above items, interpolation bodies carry expressions",
        lexed.tokens[0].span,
      );
      return { kind: "ErrorExpr", span: whole };
    }
    // The sub-parser lexes on its own, but it runs on the same JavaScript
    // stack, so it inherits the outer nesting budget.
    const sub = new Parser(lexed.tokens, [], this.depth);
    const expr = sub.parseExpr(true);
    const after = sub.peek();
    if (after.kind !== "Eof") {
      sub.error(`unexpected '${after.text}' in string interpolation`, after.span);
    }
    this.diagnostics.push(...lexed.diagnostics, ...sub.diagnostics);
    if (sub.truncated || this.diagnostics.length > MAX_DIAGNOSTICS) this.truncated = true;
    return expr;
  }

  /**
   * Parse the format spec of a `${expr:spec}` piece: the text after the body's
   * first top-level `:`. The grammar is a strict left-to-right element order,
   * each element at most once:
   *
   *   spec := flags? width? ('.' prec)? type?
   *   flags := ('<' | '>' | '^')? ('+')? ('0')? (',')? ('#')?
   *   width := digits | '${' expr '}'      prec := digits | '${' expr '}'
   *   type := 'e' | 'E' | 'x' | 'X' | 'o' | 'b' | 'd'
   *
   * A width or precision spelled `${expr}` is DYNAMIC: the expression is
   * parsed here and evaluated at run time (the checker pins its type to
   * i32), so a program can take the field width from a variable. A literal
   * width digit run must still spell 0..1024 and a literal precision run
   * 0..27 — a longer run is refused at its digits (E0100's voice, like every
   * other malformed spec) rather than silently clamped or narrowed — see
   * MAX_SPEC_WIDTH / MAX_SPEC_PREC. A dynamic part carries no such bound:
   * the runtime formatter takes whatever the expression yields.
   *
   * Every element is optional; one written out of order, repeated, or not
   * belonging to the grammar at all is a parse error at its own character, so
   * the diagnostic addresses the spec text and not the whole string. Whether a
   * well-formed spec applies to the embedded expression's type is the
   * checker's law, not this grammar's. Returns undefined when a diagnostic was
   * recorded, so the part falls back to its plain-interpolation handling.
   */
  private parseFormatSpec(text: string, offset: number): InterpFormatSpec | undefined {
    const spec: InterpFormatSpec = {
      text,
      span: makeSpan(offset, offset + text.length),
      align: undefined,
      zero: false,
      plus: false,
      group: false,
      prefix: false,
      width: 0,
      widthExpr: undefined,
      hasPrec: false,
      prec: 0,
      precExpr: undefined,
      type: undefined,
    };
    if (text.length === 0) {
      // The colon is the only landmark an empty spec has; point at it.
      this.error("empty format spec after ':'", makeSpan(offset - 1, offset));
      return undefined;
    }
    const isDigit = (ch: string): boolean => ch >= "0" && ch <= "9";
    const misplaced = (ch: string, at: number): void => {
      this.error(
        `misplaced '${ch}' in format spec; the order is <, >, ^, +, 0, ',', '#', width, .prec, type`,
        makeSpan(offset + at, offset + at + 1),
      );
    };
    /** Parse the `${expr}` that starts at `at`; records a diagnostic and
     * returns undefined when the braces never close or the body is empty. */
    const dynamic = (at: number): Expr | undefined => {
      let depth = 0;
      let j = at + 1;
      while (j < text.length) {
        if (text[j] === "{") depth++;
        if (text[j] === "}") {
          depth--;
          if (depth === 0) break;
        }
        j++;
      }
      if (j >= text.length) {
        this.error("unterminated '${' in format spec", makeSpan(offset + at, offset + text.length));
        return undefined;
      }
      const inner = text.slice(at + 2, j);
      if (inner.trim().length === 0) {
        this.error("expected an expression inside '${}' in format spec", makeSpan(offset + at, offset + j + 1));
        return undefined;
      }
      return this.parseInterpolation(inner, offset + at + 2);
    };
    // The stage each element occupies; a stage already passed cannot reappear.
    //   0 align  1 '+'  2 '0'  3 ','  4 '#'  5 width  6 '.prec'  7 type
    let stage = 0;
    let i = 0;
    while (i < text.length) {
      const ch = text[i]!;
      if (ch === "<" || ch === ">" || ch === "^") {
        if (stage > 0) {
          misplaced(ch, i);
          return undefined;
        }
        spec.align = ch === "<" ? "left" : ch === "^" ? "center" : "right";
        stage = 1;
      } else if (ch === "+") {
        if (stage > 1) {
          misplaced(ch, i);
          return undefined;
        }
        spec.plus = true;
        stage = 2;
      } else if (ch === "0" && !spec.zero && stage < 3) {
        // The zero flag in its own position (before any width digits); a
        // width may follow it. `${v:0}` is the flag without a width — the
        // same no-padding reading a width of 0 would have.
        spec.zero = true;
        stage = 3;
      } else if (ch === ",") {
        if (stage > 3) {
          misplaced(ch, i);
          return undefined;
        }
        spec.group = true;
        stage = 4;
      } else if (ch === "#") {
        if (stage > 4) {
          misplaced(ch, i);
          return undefined;
        }
        spec.prefix = true;
        stage = 5;
      } else if (ch === "$" && text[i + 1] === "{") {
        if (stage > 5) {
          misplaced(ch, i);
          return undefined;
        }
        const expr = dynamic(i);
        if (expr === undefined) return undefined;
        spec.widthExpr = expr;
        stage = 6;
        // Skip past the closing brace of the `${...}` just parsed.
        let depth = 0;
        let j = i + 1;
        while (j < text.length) {
          if (text[j] === "{") depth++;
          if (text[j] === "}") {
            depth--;
            if (depth === 0) break;
          }
          j++;
        }
        i = j + 1;
        continue;
      } else if (isDigit(ch)) {
        if (stage > 5) {
          misplaced(ch, i);
          return undefined;
        }
        let end = i;
        while (end < text.length && isDigit(text[end]!)) end++;
        const digits = text.slice(i, end);
        const width = Number(digits);
        if (width > Parser.MAX_SPEC_WIDTH) {
          this.error(
            `format-spec width '${digits}' is out of range; the width knob pads to at most ` +
              `${Parser.MAX_SPEC_WIDTH} characters`,
            makeSpan(offset + i, offset + end),
          );
          return undefined;
        }
        spec.width = width;
        stage = 6;
        i = end;
        continue;
      } else if (ch === ".") {
        if (stage > 6) {
          misplaced(ch, i);
          return undefined;
        }
        if (i + 1 < text.length && text[i + 1] === "$" && text[i + 2] === "{") {
          const expr = dynamic(i + 1);
          if (expr === undefined) return undefined;
          spec.hasPrec = true;
          spec.precExpr = expr;
          stage = 7;
          let depth = 0;
          let j = i + 2;
          while (j < text.length) {
            if (text[j] === "{") depth++;
            if (text[j] === "}") {
              depth--;
              if (depth === 0) break;
            }
            j++;
          }
          i = j + 1;
          continue;
        }
        if (i + 1 >= text.length || !isDigit(text[i + 1]!)) {
          this.error(
            "expected digits or '${' after '.' in format spec",
            makeSpan(offset + i, offset + i + 1),
          );
          return undefined;
        }
        let end = i + 1;
        while (end < text.length && isDigit(text[end]!)) end++;
        const digits = text.slice(i + 1, end);
        const prec = Number(digits);
        if (prec > Parser.MAX_SPEC_PREC) {
          this.error(
            `format-spec precision '${digits}' is out of range; the precision knob takes at most ` +
              `${Parser.MAX_SPEC_PREC} fraction digits (std/fmt's fixed-form domain)`,
            makeSpan(offset + i, offset + end),
          );
          return undefined;
        }
        spec.hasPrec = true;
        spec.prec = prec;
        stage = 7;
        i = end;
        continue;
      } else if (ch === "e" || ch === "E" || ch === "x" || ch === "X" || ch === "o" || ch === "b" || ch === "d") {
        if (stage > 7) {
          misplaced(ch, i);
          return undefined;
        }
        spec.type = ch;
        stage = 8;
      } else {
        this.error(
          `unknown format spec character '${ch}'`,
          makeSpan(offset + i, offset + i + 1),
        );
        return undefined;
      }
      i++;
    }
    return spec;
  }

  private parseIfExpr(): IfExpr {
    // `else if` chains recurse directly (parseIfExpr -> parseIfExpr), so the
    // entry is guarded like the expression entry points.
    if (!this.enterNesting(this.peek().span)) {
      const at = this.peek().span;
      return {
        kind: "IfExpr",
        cond: { kind: "ErrorExpr", span: at },
        thenBranch: { kind: "BlockExpr", stmts: [], span: at },
        span: at,
      };
    }
    try {
      const start = this.advance().span;
      // `if let PATTERN = EXPR { ... }`: the sugar over the two-arm match.
      // An `else if` chain carries the sugar through, because the recursion
      // below re-enters this same function.
      let letPattern: Pattern | undefined;
      if (this.eat("Let")) {
        letPattern = this.parsePattern(true);
        this.expect("Eq", "'=' after the pattern in 'if let'");
      }
      const cond = this.parseExpr(false);
      const thenBranch = this.parseBlockExpr();
      let elseBranch: BlockExpr | IfExpr | undefined;

      if (this.eat("Else")) {
        if (this.at("If")) {
          elseBranch = this.parseIfExpr();
        } else {
          elseBranch = this.parseBlockExpr();
        }
      }

      const endSpan = elseBranch ? elseBranch.span : thenBranch.span;
      const span = mergeSpans(start, endSpan);
      const expr: IfExpr = { kind: "IfExpr", cond, thenBranch, span };
      if (elseBranch !== undefined) {
        expr.elseBranch = elseBranch;
      }
      if (letPattern !== undefined) {
        expr.letPattern = letPattern;
      }
      return expr;
    } finally {
      this.leaveNesting();
    }
  }

  private parseMatchExpr(): MatchExpr {
    // Matches nest through the expression cycle (`match x { _ => match ... }`);
    // guarding the entry keeps the per-level cost uniform with the other
    // constructs, and the formatter walks these trees recursively too.
    if (!this.enterNesting(this.peek().span)) {
      const at = this.peek().span;
      return { kind: "MatchExpr", scrutinee: { kind: "ErrorExpr", span: at }, arms: [], span: at };
    }
    try {
      const start = this.advance().span;
      const scrutinee = this.parseExpr(false);
      this.expect("LBrace", "'{'");

      const arms: MatchArm[] = [];
      while (!this.at("RBrace") && !this.atEof()) {
        const before = this.pos;
        const pattern = this.parsePattern(true);
        // Optional guard: `pat if cond => body`. The condition expression stops
        // at `'=>'` because the arrow is not an operator.
        let guard: Expr | undefined;
        if (this.eat("If")) {
          guard = this.parseExpr(false);
        }
        this.expect("FatArrow", "'=>'");
        // A body starting with '{' is a block arm; parsing it through the
        // binary-expression loop would glue a following `- literal` arm pattern
        // onto it as a binary minus.
        let body: Expr;
        let shorthandReturn = false;
        if (this.at("LBrace")) {
          body = this.parseBlockExpr();
        } else if (this.at("Return")) {
          // `pat => return [EXPR],` — the early-exit shorthand. `return` is a
          // statement shape, not an expression, so the arm grammar accepts it
          // directly and desugars into the exact block arm the explicit
          // spelling produces: one ReturnStmt, no tail, nothing else. The
          // checker and lowerer then see the ordinary diverging block arm and
          // need no new rule; the shorthand flag only carries the spelling
          // for the formatter (the same law as VariantPat's hasParens).
          const retStart = this.advance().span;
          let value: Expr | undefined;
          if (!this.at("Comma") && !this.at("RBrace")) {
            value = this.parseExpr(true);
          }
          const retEnd = this.prev().span;
          const ret: ReturnStmt = {
            kind: "ReturnStmt",
            ...(value !== undefined ? { value } : {}),
            span: mergeSpans(retStart, retEnd),
          };
          body = {
            kind: "BlockExpr",
            stmts: [ret],
            span: mergeSpans(retStart, retEnd),
          };
          shorthandReturn = true;
        } else {
          body = this.parseExpr(true);
        }
        const arm: MatchArm = {
          pattern,
          body,
          span: mergeSpans(pattern.span, body.span),
        };
        if (shorthandReturn) {
          arm.shorthandReturn = true;
        }
        if (guard !== undefined) {
          arm.guard = guard;
        }
        arms.push(arm);
        if (!this.eat("Comma")) {
          // Comma is optional after block-bodied match arms or before '}'
          if (!this.at("RBrace") && !isBlockLikeExpr(body)) {
            this.expect("Comma", "',' or '}' after match arm");
          }
        }
        if (this.pos === before) {
          this.advance();
        }
      }

      const rbrace = this.expect("RBrace", "'}'");
      return {
        kind: "MatchExpr",
        scrutinee,
        arms,
        span: mergeSpans(start, rbrace?.span ?? this.prev().span),
      };
    } finally {
      this.leaveNesting();
    }
  }

  /**
   * Parse a pattern, including or-pattern alternatives (`A(x) | B(x)`).
   * Alternatives are tried left to right by the checker/lowerer.
   */
  private parsePattern(allowTyped = false): Pattern {
    // Variant patterns nest by direct recursion (`S(S(_))`), so the entry is
    // guarded like the expression entry points.
    if (!this.enterNesting(this.peek().span)) {
      return { kind: "ErrorPat", span: this.peek().span };
    }
    try {
      return this.parsePatternInner(allowTyped);
    } finally {
      this.leaveNesting();
    }
  }

  /**
   * Consume one balanced `{ ... }` group blind (a depth walk over the token
   * stream, strings and comments already tokenized away) and return its
   * span. The error-recovery reader for shapes the grammar refuses whole: a
   * trait method's default body — the block is skipped so one diagnostic
   * stands instead of a cascade of `expected` lines off every token inside.
   * At end of file with no closing brace, stops at the file's end.
   */
  private skipBalancedBraces(): Span {
    const open = this.peek().span;
    let depth = 0;
    do {
      const kind = this.peek().kind;
      if (kind === "LBrace") depth++;
      else if (kind === "RBrace") depth--;
      this.advance();
    } while (depth > 0 && !this.atEof());
    return mergeSpans(open, this.prev().span);
  }


  private parsePatternInner(allowTyped = false): Pattern {
    const first = this.parsePatternPrimary(allowTyped);
    if (!this.at("Pipe")) return first;

    const alts: Pattern[] = [first];
    while (this.eat("Pipe")) {
      alts.push(this.parsePatternPrimary(allowTyped));
    }
    const span = mergeSpans(first.span, alts[alts.length - 1]!.span);
    const or: OrPat = { kind: "OrPat", alts, span };
    return or;
  }

  /** Parse one alternative of a pattern (no leading `|`). */
  private parsePatternPrimary(allowTyped = false): Pattern {
    const tok = this.peek();

    // The Rust borrow spellings (`ref x`, `ref mut x`) name a shape the
    // language has no meaning for: rho patterns bind by value, and `mut`
    // lives on the declaration, not the pattern. One diagnostic, and the
    // spelling parses on as the binding it names — the arm checks like the
    // by-value binding the language would have written.
    if (tok.kind === "Ident" && tok.text === "ref" && (this.peek(1).kind === "Ident" || this.peek(1).kind === "Mut")) {
      this.error(
        "there is no 'ref' pattern — rho binds by value: write the binding's name alone ('mut' lives on the declaration: 'let mut x', 'for mut x')",
        tok.span,
      );
      this.advance();
      this.eat("Mut");
      const nameTok = this.expect("Ident", "pattern name");
      return {
        kind: "IdentPat",
        name: nameTok?.text ?? RECOVERY_NAME,
        span: mergeSpans(tok.span, nameTok?.span ?? tok.span),
      };
    }

    if (tok.kind === "Ident" && tok.text === "_") {
      this.advance();
      return { kind: "WildcardPat", span: tok.span };
    }

    if (tok.kind === "True" || tok.kind === "False") {
      this.advance();
      return this.maybeRangePattern({
        kind: "LitPat",
        value: {
          kind: "BoolLitExpr",
          value: tok.kind === "True",
          span: tok.span,
        },
        span: tok.span,
      });
    }

    if (tok.kind === "IntLit") {
      this.advance();
      const lit = parseIntLiteralToken(tok);
      return this.maybeRangePattern({ kind: "LitPat", value: lit, span: tok.span });
    }

    if (tok.kind === "FloatLit") {
      this.advance();
      const lit = parseFloatLiteralToken(tok);
      return this.maybeRangePattern({ kind: "LitPat", value: lit, span: tok.span });
    }

    if (tok.kind === "Minus" && (this.peek(1).kind === "IntLit" || this.peek(1).kind === "FloatLit")) {
      const minus = this.advance();
      const numTok = this.advance();
      if (numTok.kind === "FloatLit") {
        const lit = parseFloatLiteralToken(numTok);
        const negLit: FloatLitExpr = {
          kind: "FloatLitExpr",
          raw: `-${lit.raw}`,
          value: -lit.value,
          ...(lit.suffix !== undefined ? { suffix: lit.suffix } : {}),
          span: mergeSpans(minus.span, numTok.span),
        };
        return this.maybeRangePattern({ kind: "LitPat", value: negLit, span: negLit.span });
      }
      const lit = parseIntLiteralToken(numTok);
      const negLit: IntLitExpr =
        lit.suffix !== undefined
          ? {
              kind: "IntLitExpr",
              raw: `-${lit.raw}`,
              value: -lit.value,
              suffix: lit.suffix,
              span: mergeSpans(minus.span, numTok.span),
            }
          : {
              kind: "IntLitExpr",
              raw: `-${lit.raw}`,
              value: -lit.value,
              span: mergeSpans(minus.span, numTok.span),
            };
      return this.maybeRangePattern({ kind: "LitPat", value: negLit, span: negLit.span });
    }

    if (tok.kind === "CharLit") {
      this.advance();
      return this.maybeRangePattern({
        kind: "LitPat",
        value: {
          kind: "CharLitExpr",
          value: unescapeCharLiteral(tok.text),
          span: tok.span,
        },
        span: tok.span,
      });
    }

    if (tok.kind === "StringLit" || tok.kind === "RawStringLit") {
      this.advance();
      const literal: StringLitExpr =
        tok.kind === "RawStringLit"
          ? { kind: "StringLitExpr", value: rawStringLiteralValue(tok.text), raw: tok.text, span: tok.span }
          : { kind: "StringLitExpr", value: unescapeStringLiteral(tok.text), span: tok.span };
      return this.maybeRangePattern({
        kind: "LitPat",
        value: literal,
        span: tok.span,
      });
    }

    if (tok.kind === "Ident") {
      this.advance();
      // Qualified enum variant pattern: EnumName.Variant,
      // Module.EnumName.Variant, or with payload fields
      // (EnumName.Variant(p1, p2)). The segments before the last join into
      // the enum's (possibly module-qualified) name.
      if (this.at("Dot") && this.peek(1).kind === "Ident") {
        const segments = [tok.text];
        this.advance();
        let variantTok = this.expect("Ident", "identifier after '.'");
        while (variantTok !== undefined && this.at("Dot") && this.peek(1).kind === "Ident") {
          segments.push(variantTok.text);
          this.advance();
          variantTok = this.expect("Ident", "identifier after '.'");
          if (variantTok === undefined) break;
        }
        const variantName = variantTok?.text ?? RECOVERY_NAME;
        const enumName = segments.join(".");
        const fields: Pattern[] = [];
        let endSpan = variantTok?.span ?? this.prev().span;
        let hasParens = false;
        if (this.eat("LParen")) {
          hasParens = true;
          while (!this.at("RParen") && !this.atEof() && !this.at("RBrace")) {
            fields.push(this.parsePattern());
            if (!this.eat("Comma")) break;
          }
          const rparen = this.expect("RParen", "')'");
          endSpan = rparen?.span ?? this.prev().span;
        }
        return {
          kind: "VariantPat",
          enumName,
          variantName,
          fields,
          // The bare qualified spelling and the empty-paren spelling parse to
          // the same fields list; the flag carries the difference so the
          // formatter prints back the shape that was written instead of
          // churning `Opt.None` into `Opt.None()` (or vice versa).
          hasParens,
          span: mergeSpans(tok.span, endSpan),
        };
      }

      // Unqualified variant pattern with payload: Some(x). The branch only
      // runs when the paren list is present — the bare `Some` parses as an
      // IdentPat — so hasParens is unconditionally true here and the empty
      // `Some()` prints its parens back.
      if (this.eat("LParen")) {
        const fields: Pattern[] = [];
        while (!this.at("RParen") && !this.atEof() && !this.at("RBrace")) {
          fields.push(this.parsePattern());
          if (!this.eat("Comma")) break;
        }
        const rparen = this.expect("RParen", "')'");
        return {
          kind: "VariantPat",
          variantName: tok.text,
          fields,
          hasParens: true,
          span: mergeSpans(tok.span, rparen?.span ?? this.prev().span),
        };
      }

      // Struct pattern: Point { x, y: py }
      if (this.at("LBrace")) {
        return this.parseStructPatternRest(tok);
      }

      // At-binding: `v @ subpattern` — the name binds the whole value while
      // the sub-pattern checks it (`Some(v @ 1..=9)`). The sub-pattern is
      // one primary (never an or-alternative): `x @ 1 | 2` is the or-pattern
      // `(x @ 1) | 2`, the same grouping Rust gives it, and a bare `x @ y`
      // lets both sides bind — two bindings of the same type at one value.
      if (this.at("At")) {
        this.advance();
        const sub = this.parsePatternPrimary();
        return {
          kind: "AtPat",
          name: tok.text,
          nameSpan: tok.span,
          pattern: sub,
          span: mergeSpans(tok.span, sub.span),
        };
      }

      // Typed binding: `c: Circle` in a match arm over a trait object — the
      // downcast form. The colon is only a pattern grammar shape at the ARM
      // positions (match arms, if let, while let): the plain `let` reads its
      // annotation itself, so it never hands a colon to this loop. A typed
      // binding is itself an atom (an or-alternative may be one), and its
      // type expression stops at `=>` because the arrow starts no type.
      if (allowTyped && this.at("Colon")) {
        this.advance();
        const ty = this.parseTypeExpr();
        return {
          kind: "TypedBindPat",
          name: tok.text,
          nameSpan: tok.span,
          ty,
          span: mergeSpans(tok.span, ty.span),
        };
      }

      return { kind: "IdentPat", name: tok.text, span: tok.span };
    }

    // Tuple pattern: `(a, b)`, `(a, (b, c))`, `(x, _)`. At least two elements
    // are required (a parenthesized single pattern is not a tuple), and `()`
    // is the unit expression rather than a pattern.
    if (tok.kind === "LParen") {
      const start = this.advance().span;
      const elems: Pattern[] = [];
      while (!this.at("RParen") && !this.atEof()) {
        elems.push(this.parsePattern());
        if (!this.eat("Comma")) break;
      }
      const rparen = this.expect("RParen", "')' in pattern");
      const span = mergeSpans(start, rparen?.span ?? this.prev().span);
      if (elems.length < 2) {
        this.error(
          "a one-element pattern in parentheses is just that pattern; tuples need at least two elements",
          span,
        );
        return elems.length === 1 ? elems[0]! : ({ kind: "WildcardPat", span } as Pattern);
      }
      return { kind: "TuplePat", elems, span };
    }

    // Slice pattern: `[a, b, ..rest]`, `[a, b]`, `[a, ..]`, `[..]`. A fixed
    // prefix of element patterns plus at most one `..rest` tail, which is
    // always the last element when written — a `..` before a further
    // element (or a second `..`) names the error and rides recovery.
    if (tok.kind === "LBracket") {
      const start = this.advance().span;
      const prefix: Pattern[] = [];
      let rest: SliceRest | undefined;
      while (!this.at("RBracket") && !this.atEof()) {
        if (this.at("DotDot") || this.at("DotDotEq")) {
          const restTok = this.advance();
          if (rest !== undefined) {
            this.error("'..' may appear at most once in a slice pattern", restTok.span);
          } else {
            rest = { span: restTok.span };
            // `.. name` binds the remainder; anything but a name or the
            // closing bracket reads as an attempt to write a sub-pattern,
            // which a rest cannot carry.
            if (this.at("Ident")) {
              const nameTok = this.advance();
              rest.name = nameTok.text;
              rest.nameSpan = nameTok.span;
            } else if (!this.at("RBracket") && !this.at("Comma")) {
              this.error(
                "a slice pattern's '..' may absorb the rest or bind it as a name; write '..' or '.. name'",
                restTok.span,
              );
            }
          }
          // The rest is the tail: only an optional trailing comma may follow.
          if (!this.at("RBracket")) {
            if (this.eat("Comma")) {
              if (!this.at("RBracket")) {
                this.error(
                  "a slice pattern's '..' rest is always the last element; move it after the fixed patterns",
                  restTok.span,
                );
              }
            } else {
              this.error(
                "a slice pattern's '..' rest is always the last element; move it after the fixed patterns",
                restTok.span,
              );
            }
          }
          if (!this.eat("Comma")) break;
          continue;
        }
        prefix.push(this.parsePattern());
        if (!this.eat("Comma")) break;
      }
      const rbracket = this.expect("RBracket", "']' in slice pattern");
      const span = mergeSpans(start, rbracket?.span ?? this.prev().span);
      return { kind: "SlicePat", prefix, ...(rest !== undefined ? { rest } : {}), span };
    }

    this.error(`expected pattern, found ${this.tokenDesc(tok)}`, tok.span);
    if (!this.atEof() && tok.kind !== "FatArrow" && tok.kind !== "RBrace") {
      this.advance();
    }
    return { kind: "ErrorPat", span: makeSpan(tok.span.start, tok.span.end) };
  }

  /**
   * After a literal pattern, check for a range operator and build a
   * `RangePat` (`1..=5` inclusive, `1..5` exclusive). Integer, char and float
   * endpoints produce a range for the checker to type-check; string and bool
   * endpoints are rejected here (ranges never apply to them).
   */
  private maybeRangePattern(startPat: Pattern): Pattern {
    if (!this.at("DotDot") && !this.at("DotDotEq")) return startPat;
    if (startPat.kind !== "LitPat") return startPat;

    const inclTok = this.eat("DotDotEq");
    const inclusive = inclTok !== undefined;
    if (!inclusive) this.eat("DotDot");

    const fail = (why: string, span: Span): Pattern => {
      this.error(why, span);
      return { kind: "ErrorPat", span: makeSpan(startPat.span.start, this.prev().span.end) };
    };

    const start = startPat.value;
    if (start.kind !== "IntLitExpr" && start.kind !== "CharLitExpr" && start.kind !== "FloatLitExpr") {
      return fail("range pattern endpoints must be integer or char literals", startPat.span);
    }

    const endTok = this.peek();
    let end: RangeEndpoint | undefined;
    if (endTok.kind === "IntLit") {
      this.advance();
      end = parseIntLiteralToken(endTok);
    } else if (endTok.kind === "FloatLit") {
      this.advance();
      end = parseFloatLiteralToken(endTok);
    } else if (endTok.kind === "CharLit") {
      this.advance();
      end = {
        kind: "CharLitExpr",
        value: unescapeCharLiteral(endTok.text),
        span: endTok.span,
      };
    } else {
      return fail(`expected a literal after '${inclusive ? "..=" : ".."}' in range pattern`, endTok.span);
    }

    return {
      kind: "RangePat",
      start,
      end,
      inclusive,
      span: mergeSpans(startPat.span, endTok.span),
    };
  }

  /**
   * Parse `{ field, name: pattern, .. }` after the struct name was consumed.
   *
   * Rest law: `..` may appear at most once, in any position (leading, middle
   * or trailing — position carries no meaning since fields bind by name). The
   * rest absorbs the unlisted fields without binding them, so `.. name`
   * (binding the remainder as a value) is rejected here: only `,` or `}` may
   * follow the `..` token.
   */
  private parseStructPatternRest(nameTok: Token): StructPat {
    this.expect("LBrace", "'{'");
    const fields: StructPatField[] = [];
    let rest: { before: number; span: Span } | undefined;
    while (!this.at("RBrace") && !this.atEof()) {
      if (this.at("DotDot") || this.at("DotDotEq")) {
        const restTok = this.advance();
        if (rest !== undefined) {
          this.error("'..' may appear at most once in a struct pattern", restTok.span);
        } else {
          rest = { before: fields.length, span: restTok.span };
          // Anything but ',' or '}' after `..` reads as an attempt to bind the
          // remainder (`.. rest`); rest patterns cannot bind.
          if (!this.at("Comma") && !this.at("RBrace") && !this.atEof()) {
            this.error("'..' rest patterns cannot bind; write '..' alone", this.peek().span);
          }
        }
        // Skip the rest of this entry up to the next comma or the closing brace.
        while (!this.at("Comma") && !this.at("RBrace") && !this.atEof()) this.advance();
        if (this.eat("Comma")) continue;
        break;
      }
      const fieldTok = this.expect("Ident", "field name in struct pattern");
      if (fieldTok === undefined) {
        this.advance();
        continue;
      }
      let sub: Pattern = { kind: "IdentPat", name: fieldTok.text, span: fieldTok.span };
      let endSpan = fieldTok.span;
      if (this.eat("Colon")) {
        sub = this.parsePattern();
        endSpan = sub.span;
      }
      fields.push({
        name: fieldTok.text,
        nameSpan: fieldTok.span,
        pattern: sub,
        span: mergeSpans(fieldTok.span, endSpan),
      });
      if (!this.eat("Comma")) break;
    }
    const rbrace = this.expect("RBrace", "'}'");
    const structPat: StructPat = {
      kind: "StructPat",
      name: nameTok.text,
      fields,
      span: mergeSpans(nameTok.span, rbrace?.span ?? this.prev().span),
    };
    if (rest !== undefined) structPat.rest = rest;
    return structPat;
  }
}

/** The optional parse settings beyond the source itself. */
export interface ParseOptions {
  /**
   * The coordinate space the parse runs in: 0 (the default) lexes and
   * parses the file in its own coordinates; a multi-module load hands the
   * file's composite offset so the AST's spans and this parse's diagnostics
   * are BORN in composite coordinates — the loader takes the parse result
   * as-is instead of walking every node to shift the spans after the fact.
   * The numbers land exactly where the shift would have put them; only the
   * walk is gone.
   */
  spanBase?: number;
  /**
   * The comment collector the lex hands each comment to, in source order.
   * The records are exactly `scanComments`' — the same lexer emits them, the
   * offsets stay FILE-LOCAL regardless of `spanBase` (the hook's contract),
   * and both comment kinds (line and nested block) ride it — so a caller
   * that parses once can feed the doc-attach pass and the comment-reading
   * lints from this stream instead of re-tokenizing the text. A caller that
   * passes no collector pays nothing; one that needs comments without a
   * parse keeps its `scanComments` pass.
   */
  onComment?: (comment: CommentToken) => void;
}

/**
 * Lex and parse rho source code into an AST Module plus all collected diagnostics.
 * `knownFeatures` names the project features the manifest's `[features]`
 * table declares: `#[cfg(name)]` accepts them beside the wasm feature tiers
 * (undefined — the single-file, no-manifest spelling — keeps the tier table
 * alone as the vocabulary). A `#[requires(...)]` name reads the tier table
 * under every caller: a contract states an engine capability, not a
 * selection switch.
 */
export function parse(source: string, knownFeatures?: readonly string[], options?: ParseOptions): ParseResult {
  const spanBase = options?.spanBase ?? 0;
  const lex = tokenize(source, options?.onComment, spanBase);
  const parser = new Parser(lex.tokens, lex.diagnostics, 0, knownFeatures, spanBase);
  return parser.parseModule();
}
