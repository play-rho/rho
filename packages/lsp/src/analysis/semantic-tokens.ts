/**
 * Semantic tokens: the classification of every identifier token by the
 * checker's tables (`semanticTokensOf`) with the token/modifier legends.
 */

import type { ConstDecl, EnumDecl, ExternDecl, FnDecl, Module, StructDecl, Token, TraitDecl } from "./compiler-types.js";
import { builtinTypeOf, type AnalysisDoc } from "./doc.js";
import { findEnumDecl, findStructDecl, findTraitDecl } from "./locals.js";
import {
  findAstContext,
  findEnclosingFn,
  moduleIndexOf,
  visibleLocalAt,
} from "./visibility-index.js";
import { importedModule } from "./hover.js";
import {
  CLOSER_OF,
  declaredTypeOf,
  isParamList,
  isTypeParamList,
  nameContextAt,
  OPENER_OF,
  openerBefore,
  opensDeclBody,
  typeParamsInScope,
} from "./completion.js";
import { isProjectModuleName, targetFromContext } from "./rename.js";

// ---------------------------------------------------------------------------
// Semantic Tokens
// ---------------------------------------------------------------------------

/**
 * The semantic token types the server classifies. Kept small on purpose:
 * every entry must be something the token stream plus the analysis tables can
 * name correctly — nothing that would need a guess.
 */
export const SEMANTIC_TOKEN_TYPES: readonly string[] = [
  "namespace",
  "type",
  "struct",
  "enum",
  "interface",
  "enumMember",
  "function",
  "method",
  "property",
  "variable",
  "parameter",
  "typeParameter",
  "keyword",
  "comment",
  "string",
  "number",
  "operator",
];

/**
 * `declaration` marks the defining occurrence of a symbol; `modification`
 * marks `let mut` bindings (uses included), so a theme can tell a mutable
 * local from an immutable one.
 */
export const SEMANTIC_TOKEN_MODIFIERS: readonly string[] = ["declaration", "modification"];

/** The lexer keyword kinds, colored as keywords. */
const KEYWORD_TOKEN_KINDS: ReadonlySet<string> = new Set([
  "Fn", "Let", "Mut", "Struct", "Enum", "Match", "If", "Else", "While",
  "Loop", "Return", "Break", "Continue", "True", "False", "Pub", "Import",
  "Const", "Trait", "Impl", "For", "As", "Dyn", "Extern",
  // The reserved words (the lexer's unwired constructs) color as keywords
  // too: the editor shows the word as taken before its construct lands.
  // `ext` is not among them — the extension block's word is wired and reads
  // as a contextual keyword at item position, an ordinary identifier
  // everywhere else (the same law `value struct` spells).
  "Derive", "Defer", "Async", "Await",
]);

/** The operator kinds the legend colors; pure punctuation stays untouched. */
const OPERATOR_TOKEN_KINDS: ReadonlySet<string> = new Set([
  "Plus", "Minus", "Star", "StarEq", "Slash", "SlashEq", "Percent", "PercentEq",
  "EqEq", "BangEq", "Lt", "LtEq", "Gt", "GtEq", "AmpAmp", "PipePipe", "Amp",
  "Pipe", "Caret", "Shl", "Shr", "AmpEq", "PipeEq", "CaretEq", "ShlEq",
  "ShrEq", "Bang", "Eq", "PlusEq", "MinusEq", "Arrow", "FatArrow", "Question",
  "DotDot", "DotDotEq", "At",
]);

/** One classified token: absolute offsets and legend indices. */
interface RawSemanticToken {
  start: number;
  end: number;
  typeIndex: number;
  modifierBits: number;
}

type SemanticClassification = { type: string; mods: Set<string> };

function typeIndex(type: string): number {
  const at = SEMANTIC_TOKEN_TYPES.indexOf(type);
  return at === -1 ? 0 : at;
}

function modifierBits(mods: Set<string>): number {
  let bits = 0;
  for (const mod of mods) {
    const at = SEMANTIC_TOKEN_MODIFIERS.indexOf(mod);
    if (at >= 0) bits |= 1 << at;
  }
  return bits;
}

/**
 * The identifier token at `idx` classified, or null to leave it untouched.
 * The decision order runs from the cheapest exact facts outward: declaration
 * keywords, the bracket the name sits in (parameters, fields, variants,
 * destructurings, type parameters), qualified path segments, `.` members, the
 * completion machinery's type/trait position reader, call position, and last
 * the same resolution go-to-definition uses (locals with their binding kind,
 * then top-level declarations). A name none of these can name stays
 * unclassified — honest blank over a wrong color.
 */
function classifyIdentToken(
  doc: AnalysisDoc,
  idx: number,
  open: number[],
  declNames: TopLevelDeclNames,
): SemanticClassification | null {
  const tokens = doc.tokens;
  const tok = tokens[idx]!;
  const prev = idx > 0 ? tokens[idx - 1] : undefined;
  const next = idx + 1 < tokens.length ? tokens[idx + 1] : undefined;
  const word = tok.text;
  const declMods = new Set<string>(["declaration"]);

  // Declaration names introduced by their keyword.
  if (prev !== undefined) {
    switch (prev.kind) {
      case "Fn":
        return { type: "function", mods: declMods };
      case "Struct":
        return { type: "struct", mods: declMods };
      case "Enum":
        return { type: "enum", mods: declMods };
      case "Trait":
        return { type: "interface", mods: declMods };
      case "Let":
        return { type: "variable", mods: declMods };
      case "Const":
        // A top-level constant's own name (`const LIMIT: i32 = 4;`) — a value
        // declaration like a `let`, at module scope.
        return { type: "variable", mods: declMods };
      case "For":
        // A loop variable (`for i in ...`); `impl Trait for Type` is not one.
        if (next !== undefined && next.kind === "Ident" && next.text === "in") {
          return { type: "variable", mods: declMods };
        }
        break;
      default:
        break;
    }
  }

  // `open` is the bracket state over tokens [0, idx), maintained by the
  // caller walking the token stream in order — the same array openBrackets
  // would rebuild here at quadratic cost over a whole-document scan.
  const inner = open[open.length - 1];
  const innerKind = inner !== undefined ? tokens[inner]!.kind : undefined;

  // A type parameter (`fn id[T](...)`); its bounds fall through to the trait
  // context below.
  if (innerKind === "LBracket" && isTypeParamList(tokens, inner!)) {
    if (prev === undefined || (prev.kind !== "Colon" && prev.kind !== "Plus")) {
      return { type: "typeParameter", mods: declMods };
    }
  }

  // Parameters of a fn declaration, trait method or closure. A name that
  // follows its `:` is the parameter's TYPE, not a parameter — that one falls
  // through to the type context below.
  if (innerKind === "LParen" && isParamList(tokens, inner!)) {
    if (prev === undefined || prev.kind !== "Colon") {
      return { type: "parameter", mods: declMods };
    }
  }

  // Destructured bindings: `let (a, b) = t;` and `for (k, v) in m {`.
  if (innerKind === "LParen" && inner! > 0) {
    const beforeOpener = tokens[inner! - 1]!.kind;
    if (beforeOpener === "Let" || beforeOpener === "For") {
      return { type: "variable", mods: declMods };
    }
  }

  // Inside a declaration body's braces: struct fields before their `:`, enum
  // variants anywhere (a payload type sits inside its own parentheses and so
  // reaches the type context below instead).
  if (innerKind === "LBrace") {
    if (opensDeclBody(tokens, inner!, "Struct") && next !== undefined && next.kind === "Colon") {
      return { type: "property", mods: declMods };
    }
    if (opensDeclBody(tokens, inner!, "Enum")) {
      return { type: "enumMember", mods: declMods };
    }
    // A struct literal's punned fields (`P { x, y }`): a bare name at a
    // field slot — opened by the brace or a comma, closed by `,` or `}` —
    // colors exactly like the longhand field name it abbreviates
    // (`P { x: x, y: y }`). The base expression after `..` is no field slot
    // (it opens with the `..` token) and keeps the use classification.
    if (
      isStructLiteralBrace(doc, tokens, inner!) &&
      prev !== undefined &&
      (prev.kind === "LBrace" || prev.kind === "Comma") &&
      next !== undefined &&
      (next.kind === "Comma" || next.kind === "RBrace")
    ) {
      return { type: "property", mods: new Set<string>() };
    }
    // A struct literal's fields: the brace follows the struct's name — plain,
    // generic (`Pair[i32] { ... }`) or module-qualified (`vec.Cell { ... }`).
    if (next !== undefined && next.kind === "Colon" && isStructLiteralBrace(doc, tokens, inner!)) {
      return { type: "property", mods: new Set<string>() };
    }
  }

  // Qualified heads: `mod.item` and `Enum.Variant` (the segment a dot
  // follows). The head of a qualified chain keeps its namespace/enum shape.
  if (next !== undefined && next.kind === "Dot") {
    if (importedModule(doc, word) !== undefined || isProjectModuleName(doc, word)) {
      return { type: "namespace", mods: new Set<string>() };
    }
    if (findEnumDecl(doc.module, word) !== undefined) {
      return { type: "enum", mods: new Set<string>() };
    }
  }
  // A segment after a dot: a chain whose head qualifies (a module's item, an
  // enum's variant) keeps the qualified shape; a plain receiver's member is a
  // method in call form, a field otherwise.
  if (prev !== undefined && prev.kind === "Dot") {
    const classified = classifyQualifiedSegment(doc, tokens, idx);
    if (classified !== null) return classified;
    if (next !== undefined && next.kind === "LParen") {
      return { type: "method", mods: new Set<string>() };
    }
    return { type: "property", mods: new Set<string>() };
  }

  // A call by position: the name directly before its argument list. `f[T](...)`
  // (the turbofish shape) has a bracket in between and falls through.
  if (next !== undefined && next.kind === "LParen") {
    return { type: "function", mods: new Set<string>() };
  }

  // Type, trait and cast positions, read the way completions read them.
  const context = nameContextAt(doc, tok.span.start, open);
  switch (context) {
    case "cast":
      return builtinTypeOf(word) !== undefined ? { type: "type", mods: new Set<string>() } : null;
    case "trait": {
      if (findTraitDecl(doc.module, word) !== undefined) {
        return { type: "interface", mods: new Set<string>() };
      }
      return null;
    }
    case "type":
    case "implTarget":
    case "typeOrTrait": {
      const named = classifyTypeName(doc, word);
      if (named !== null) return { type: named, mods: new Set<string>() };
      if (context === "type" && typeParamsInScope(doc, tok.span.start).includes(word)) {
        return { type: "typeParameter", mods: new Set<string>() };
      }
      return null;
    }
    default:
      break;
  }

  return resolveUseClassification(doc, tok.span.start, word, declNames);
}

/**
 * The identifier before an opener, skipping one balanced `[...]` group
 * (`Pair[i32] {`): the name a struct literal's brace follows, when there is
 * one.
 */
export function identBeforeBracketGroup(tokens: Token[], openIdx: number): Token | undefined {
  let at = openIdx - 1;
  if (at >= 0 && tokens[at]!.kind === "RBracket") {
    const open = openerBefore(tokens, at);
    if (open === -1) return undefined;
    at = open - 1;
  }
  return at >= 0 && tokens[at]!.kind === "Ident" ? tokens[at] : undefined;
}

/**
 * Whether the brace at `braceIdx` opens a struct literal: the name before it
 * (type arguments skipped) is a declared struct of this file, or a qualified
 * `mod.Struct` the project tables resolve.
 */
export function isStructLiteralBrace(doc: AnalysisDoc, tokens: Token[], braceIdx: number): boolean {
  const name = identBeforeBracketGroup(tokens, braceIdx);
  if (name === undefined) return false;
  const before = braceIdx - 1 >= 0 ? tokens[braceIdx - 1] : undefined;
  if (
    before !== undefined &&
    before.kind === "Ident" &&
    braceIdx - 2 >= 0 &&
    tokens[braceIdx - 2]!.kind === "Dot" &&
    braceIdx - 3 >= 0 &&
    tokens[braceIdx - 3]!.kind === "Ident"
  ) {
    // `vec.Cell { ... }`: resolve through the imported module.
    const qualifier = tokens[braceIdx - 3]!.text;
    const module = importedModule(doc, qualifier);
    const project = doc.project;
    if (module === undefined || project === undefined) return false;
    return project.ctx.lookup(`${qualifier}.${name.text}`)?.kind === "struct";
  }
  return declaredTypeOf(doc, name.text) !== undefined;
}

/** The token type of a declared or builtin type name, or null. */
function classifyTypeName(doc: AnalysisDoc, name: string): string | null {
  if (builtinTypeOf(name) !== undefined) return "type";
  if (findStructDecl(doc.module, name) !== undefined) return "struct";
  if (findEnumDecl(doc.module, name) !== undefined) return "enum";
  if (findTraitDecl(doc.module, name) !== undefined) return "interface";
  return null;
}

/**
 * One segment of a qualified path after a `.`: the item of an imported
 * module (`vec.make`, `vec.Vec3`, `vec.Color.Red`) or the variant of a
 * local enum (`Color.Red`). Names the tables cannot resolve stay null.
 */
function classifyQualifiedSegment(
  doc: AnalysisDoc,
  tokens: Token[],
  idx: number,
): SemanticClassification | null {
  const word = tokens[idx]!.text;
  const segs: string[] = [];
  let at = idx;
  while (at >= 2 && tokens[at - 1]!.kind === "Dot" && tokens[at - 2]!.kind === "Ident") {
    segs.unshift(tokens[at - 2]!.text);
    at -= 2;
  }
  if (segs.length === 0) return null;
  const qualifier = segs[0]!;

  if (segs.length === 1 && findEnumDecl(doc.module, qualifier) !== undefined) {
    // `Color.Red`: the variant of a same-file enum.
    return { type: "enumMember", mods: new Set<string>() };
  }

  const module = importedModule(doc, qualifier);
  if (module === undefined) return null;
  const project = doc.project;
  if (project === undefined) return null;
  // The written qualifier resolves through the import map; the merged tables
  // key items under the module's internal name, which the written head may
  // or may not spell (an alias never does).
  const internalHead = module.name;
  if (segs.length === 1) {
    const qualified = `${internalHead}.${word}`;
    if (project.functions.get(qualified) !== undefined) {
      return { type: "function", mods: new Set<string>() };
    }
    if (project.consts?.get(qualified) !== undefined) {
      return { type: "variable", mods: new Set<string>() };
    }
    const type = project.ctx.lookup(qualified);
    if (type?.kind === "struct") return { type: "struct", mods: new Set<string>() };
    if (type?.kind === "enum") return { type: "enum", mods: new Set<string>() };
    if (findTraitDecl(module.ast, qualified) !== undefined) {
      return { type: "interface", mods: new Set<string>() };
    }
    return null;
  }
  if (segs.length === 2) {
    // `vec.Color.Red`: the variant of the imported enum.
    const type = project.ctx.lookup(`${internalHead}.${segs[1]!}`);
    if (type?.kind === "enum" && type.def.variants.some((v) => v.name === word)) {
      return { type: "enumMember", mods: new Set<string>() };
    }
  }
  return null;
}

/**
 * The module's top-level declaration names, in the lookup order the use
 * classification applies them. Built once per document walk (semantic
 * tokens) so each identifier answers with a set probe instead of a rescan
 * of every item.
 */
interface TopLevelDeclNames {
  fns: Set<string>;
  externs: Set<string>;
  consts: Set<string>;
  structs: Set<string>;
  enums: Set<string>;
  traits: Set<string>;
  variants: Set<string>;
}

function topLevelDeclNames(module: Module): TopLevelDeclNames {
  const names: TopLevelDeclNames = {
    fns: new Set(),
    externs: new Set(),
    consts: new Set(),
    structs: new Set(),
    enums: new Set(),
    traits: new Set(),
    variants: new Set(),
  };
  for (const item of module.items) {
    if (item.kind === "FnDecl") names.fns.add(item.name);
    else if (item.kind === "ExternDecl") names.externs.add(item.name);
    else if (item.kind === "ConstDecl") names.consts.add(item.name);
    else if (item.kind === "StructDecl") names.structs.add(item.name);
    else if (item.kind === "EnumDecl") {
      names.enums.add(item.name);
      for (const variant of item.variants) names.variants.add(variant.name);
    } else if (item.kind === "TraitDecl") names.traits.add(item.name);
  }
  return names;
}

/**
 * The classification of a plain name use: the same resolution go-to-definition
 * runs (AST context, then the lexical scope, then top-level declarations), but
 * a local keeps its binding kind — a parameter is a `parameter`, a mutable
 * `let` a `variable` carrying the `modification` modifier.
 */
function resolveUseClassification(
  doc: AnalysisDoc,
  offset: number,
  word: string,
  declNames: TopLevelDeclNames,
): SemanticClassification | null {
  const ctx = findAstContext(doc.module, offset);
  if (ctx !== undefined) {
    const target = targetFromContext(doc, ctx, word);
    if (target !== null && target !== undefined) {
      const type =
        target.kind === "fn"
          ? "function"
          : target.kind === "struct"
            ? "struct"
            : target.kind === "enum"
              ? "enum"
              : target.kind === "variant"
                ? "enumMember"
                : target.kind === "const"
                  // A constant use is a value read like a local's; the LSP
                  // token model has no separate constant type, so it rides
                  // `variable` (never the `modification` modifier — a
                  // constant cannot be reassigned).
                  ? "variable"
                  : "interface";
      return { type, mods: new Set<string>() };
    }
    // undefined: a plain name use — scope and declarations decide below.
  }

  const enclosingFn = findEnclosingFn(doc.module, offset);
  if (enclosingFn !== undefined) {
    const local = visibleLocalAt(enclosingFn, offset, word, doc.analysis);
    if (local !== undefined) {
      const mods = new Set<string>();
      if (local.nameSpan.start === offset) mods.add("declaration");
      if (local.isMut) mods.add("modification");
      return { type: local.kind === "param" ? "parameter" : "variable", mods };
    }
  }

  // The top-level declaration tables, answered from the name sets the caller
  // built once for the whole token walk (rescanning every item per ident was
  // a second quadratic term over large documents).
  if (declNames.fns.has(word) || declNames.externs.has(word)) {
    return { type: "function", mods: new Set<string>() };
  }
  if (declNames.consts.has(word)) return { type: "variable", mods: new Set<string>() };
  if (declNames.structs.has(word)) return { type: "struct", mods: new Set<string>() };
  if (declNames.enums.has(word)) return { type: "enum", mods: new Set<string>() };
  if (declNames.variants.has(word)) return { type: "enumMember", mods: new Set<string>() };
  if (declNames.traits.has(word)) {
    return { type: "interface", mods: new Set<string>() };
  }
  return null;
}

/**
 * Every semantic token of the document, source order, absolute 0-based
 * lines and UTF-16 columns: keywords, literals, operators and comments from
 * the exact lexer spans; identifiers classified against the analysis tables;
 * the requested document only. The server encodes the deltas per LSP.
 */
export interface SemanticTokenSpan {
  /** 0-based line. */
  line: number;
  /** 0-based UTF-16 column. */
  character: number;
  /** Length in UTF-16 code units. */
  length: number;
  /** Index into `SEMANTIC_TOKEN_TYPES`. */
  typeIndex: number;
  /** Bit set of indices into `SEMANTIC_TOKEN_MODIFIERS`. */
  modifierBits: number;
}

export function semanticTokensOf(doc: AnalysisDoc): SemanticTokenSpan[] {
  const raw: RawSemanticToken[] = [];
  // The visibility-interval index (AST contexts, enclosing functions, local
  // scopes), built once here so every identifier's classification below — and
  // every hover, completion and definition query after — answers from one
  // shared structure instead of a per-position AST walk.
  moduleIndexOf(doc.module);
  // The bracket state over the tokens seen so far, updated in step with the
  // walk (the same rule openBrackets applies) and handed to each
  // identifier's classification — the per-ident prefix rescan was the
  // quadratic term that made a big document's token walk crawl.
  const open: number[] = [];
  // The top-level declaration names, probed per identifier below.
  const declNames = topLevelDeclNames(doc.module);
  for (let i = 0; i < doc.tokens.length; i++) {
    const tok = doc.tokens[i]!;
    if (tok.kind === "Eof") continue;
    let type: string | null = null;
    let mods: Set<string> = new Set<string>();
    if (KEYWORD_TOKEN_KINDS.has(tok.kind)) type = "keyword";
    else if (tok.kind === "IntLit" || tok.kind === "FloatLit") type = "number";
    else if (tok.kind === "StringLit" || tok.kind === "RawStringLit" || tok.kind === "CharLit") type = "string";
    else if (OPERATOR_TOKEN_KINDS.has(tok.kind)) type = "operator";
    else if (tok.kind === "Ident") {
      const classified = classifyIdentToken(doc, i, open, declNames);
      if (classified !== null) {
        type = classified.type;
        mods = classified.mods;
      }
    }
    // The state moves with every token, classified or not: identifiers and
    // keywords open and close nothing, so the update is a no-op for them.
    const opener = OPENER_OF[tok.kind];
    if (opener !== undefined) {
      if (open.length > 0 && doc.tokens[open[open.length - 1]!]!.kind === opener) open.pop();
    } else if (CLOSER_OF[tok.kind] !== undefined) {
      open.push(i);
    }
    if (type === null) continue;
    raw.push({ start: tok.span.start, end: tok.span.end, typeIndex: typeIndex(type), modifierBits: modifierBits(mods) });
  }
  for (const comment of doc.comments) {
    raw.push({ start: comment.start, end: comment.end, typeIndex: typeIndex("comment"), modifierBits: 0 });
  }
  raw.sort((a, b) => a.start - b.start || a.end - b.end);

  // Line starts, for the absolute line/column of each offset.
  const lineStarts: number[] = [0];
  for (let i = 0; i < doc.text.length; i++) {
    if (doc.text.charCodeAt(i) === 10) lineStarts.push(i + 1);
  }
  const lineOf = (offset: number): { line: number; character: number } => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo, character: offset - lineStarts[lo]! };
  };

  return raw.map((token) => {
    const start = lineOf(token.start);
    return {
      line: start.line,
      character: start.character,
      length: token.end - token.start,
      typeIndex: token.typeIndex,
      modifierBits: token.modifierBits,
    };
  });
}
