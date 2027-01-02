/**
 * AST / token lookup and lexical scope analysis: declaration finders, the
 * visible-local collection walk (pattern bindings, params, `for` and zip
 * bindings included) and the AST-context walk.
 */

import type { BlockExpr, CheckResult, ConstDecl, ConstParamDecl, EnumDecl, EnumVariant, Expr, ExternDecl, FnDecl, FnSignature, ForStmt, LetStmt, Module, Param, PathExpr, Pattern, RhoType, Span, Stmt, StructDecl, StructField, Token, TraitDecl, TypeExpr, TypeParamBound, VariantPat } from "./compiler-types.js";
import {
  formatRhoType,
  formatTypeExpr,
  isIdentCharCode,
  spanContains,
  spanContainsInclusive,
} from "./doc.js";

// ---------------------------------------------------------------------------
// AST / Token Lookup & Lexical Scope Analysis
// ---------------------------------------------------------------------------

export function findTokenAtOffset(tokens: Token[], source: string, offset: number): Token | undefined {
  for (const tok of tokens) {
    if (tok.kind === "Eof") continue;
    if (spanContains(tok.span, offset)) {
      return tok;
    }
  }
  // If cursor sits right at the end of an identifier (e.g. before whitespace/EOF),
  // resolve to that identifier token.
  const nextCh = offset < source.length ? source.charCodeAt(offset) : 0;
  if (!isIdentCharCode(nextCh)) {
    for (const tok of tokens) {
      if (tok.kind === "Ident" && tok.span.end === offset) {
        return tok;
      }
    }
  }
  return undefined;
}

export function findIdentBeforeOffset(tokens: Token[], offset: number): Token | undefined {
  let prev: Token | undefined;
  for (const tok of tokens) {
    if (tok.kind === "Eof") break;
    if (tok.span.end <= offset) {
      prev = tok;
    } else {
      break;
    }
  }
  return prev !== undefined && prev.kind === "Ident" ? prev : undefined;
}

/**
 * The partial identifier typed at `offset` (the walk-back the completions
 * do): `{ prefix, start }`, with `prefix` possibly empty. The auto-import
 * search filters its project candidates with it.
 */
export function identifierPrefixAt(text: string, offset: number): { prefix: string; start: number } {
  let start = offset;
  while (start > 0 && isIdentCharCode(text.charCodeAt(start - 1))) {
    start--;
  }
  return { prefix: text.slice(start, offset), start };
}

export function findFnDecl(module: Module, name: string): FnDecl | undefined {
  for (const item of module.items) {
    if (item.kind === "FnDecl" && item.name === name) {
      return item;
    }
  }
  return undefined;
}

export function findExternDecl(module: Module, name: string): ExternDecl | undefined {
  for (const item of module.items) {
    if (item.kind === "ExternDecl" && item.name === name) {
      return item;
    }
  }
  return undefined;
}

/** The module's top-level constant declaration with the given (possibly qualified) name. */
export function findConstDecl(module: Module, name: string): ConstDecl | undefined {
  for (const item of module.items) {
    if (item.kind === "ConstDecl" && item.name === name) {
      return item;
    }
  }
  return undefined;
}

/**
 * The one-line signature of a constant: `pub const NAME: T = value` — the
 * initializer spelled as written, sliced from `source` at the initializer's
 * span. A merged project's module ASTs carry composite spans, so callers
 * pass the module's own `base` to subtract (0 for a single-file document).
 */
export function constDeclSignature(c: ConstDecl, source: string, base = 0): string {
  const pub = c.isPub ? "pub " : "";
  const init = source.slice(c.init.span.start - base, c.init.span.end - base);
  return `${pub}const ${c.name}: ${formatTypeExpr(c.type)} = ${init}`;
}

export function findStructDecl(module: Module, name: string): StructDecl | undefined {
  for (const item of module.items) {
    if (item.kind === "StructDecl" && item.name === name) {
      return item;
    }
  }
  return undefined;
}

export function findEnumDecl(module: Module, name: string): EnumDecl | undefined {
  for (const item of module.items) {
    if (item.kind === "EnumDecl" && item.name === name) {
      return item;
    }
  }
  return undefined;
}

/** The module's trait declaration with the given (possibly qualified) name. */
export function findTraitDecl(module: Module, name: string): TraitDecl | undefined {
  for (const item of module.items) {
    if (item.kind === "TraitDecl" && item.name === name) {
      return item;
    }
  }
  return undefined;
}

/** One-line trait signature for hover/completions: `trait Shape { fn area(self) -> i32; }`. */
export function formatTraitDecl(trait: TraitDecl): string {
  const methods = trait.methods.map((m) => {
    const params = m.params
      .map((p) => (p.isSelf ? "self" : `${p.name}: ${formatTypeExpr(p.type)}`))
      .join(", ");
    const ret = m.returnType !== undefined ? ` -> ${formatTypeExpr(m.returnType)}` : "";
    return `fn ${m.name}(${params})${ret};`;
  });
  return `trait ${trait.name} {${methods.length > 0 ? ` ${methods.join(" ")} ` : ""}}`;
}

// ---------------------------------------------------------------------------
// A declaration's own generic parameters (the shadowing law)
// ---------------------------------------------------------------------------

/**
 * One of a declaration's own generic parameters: a plain type parameter
 * (`fn idt[P](x: P)`, `impl[T: Dtype] NdArray[T]`) or a `const` parameter
 * (`fn twice[const N: i32]()`, `struct Board[const W: i32]`). The checker
 * resolves the declaration's own parameters FIRST inside its signature and
 * body — before any module-level item of the same name (the shadowing law
 * the flattener's rewrite walk follows). The query surfaces answer through
 * `ownGenericParamAt` when the word names one, so a same-named module item
 * can never dress a parameter up as itself.
 */
export interface OwnGenericParam {
  /** `const` parameters carry a declared type and a written spelling; a plain type parameter is a name alone. */
  kind: "type" | "const";
  name: string;
  /** The `const` parameter's written spelling in the declaration's bracket list; undefined for a plain type parameter. */
  nameSpan?: Span;
  /** The `const` parameter's declared type (`i32`); undefined for a plain type parameter. */
  type?: TypeExpr;
  /**
   * The declaration that owns the parameter, as its hover names it (`idt`,
   * `NdArray[T]`) — a plain type parameter has no written spelling of its
   * own in the AST, so the owner is the anchor.
   */
  ownerName: string;
  /** Where the owner's definition anchors: the fn/struct/enum name span, or an impl header's target-type spelling. */
  ownerAnchor: Span;
}

/** The word's match among a declaration's own parameter lists, if any. */
function genericParamOf(
  typeParams: string[] | undefined,
  constParams: ConstParamDecl[] | undefined,
  ownerName: string,
  ownerAnchor: Span,
  word: string,
): OwnGenericParam | undefined {
  // `typeParams` carries every generic name — the plain type parameters AND
  // the `const` ones ("a name's const-ness is the membership in
  // constParams") — so the const list decides the kind first.
  const constParam = constParams?.find((p) => p.name === word);
  if (constParam !== undefined) {
    return { kind: "const", name: constParam.name, nameSpan: constParam.nameSpan, type: constParam.type, ownerName, ownerAnchor };
  }
  if (typeParams !== undefined && typeParams.includes(word)) {
    return { kind: "type", name: word, ownerName, ownerAnchor };
  }
  return undefined;
}

/**
 * The declaration's own generic parameter the word names at `offset`, or
 * undefined. Free functions and impl/ext methods answer through their own
 * type and `const` parameters (signature and body alike); an impl or ext
 * header answers through the block's parameters for the positions outside
 * its methods (a method's own parameters win inside the method — it may
 * redeclare local names); a generic struct or enum answers through its own
 * parameters across its span (a field or payload type naming one). A merged
 * project's foreign items carry spans past the open file's end, so the
 * containment checks never match another unit's declaration.
 */
export function ownGenericParamAt(module: Module, offset: number, word: string): OwnGenericParam | undefined {
  for (const item of module.items) {
    if (!spanContainsInclusive(item.span, offset)) continue;
    if (item.kind === "FnDecl") {
      const hit = genericParamOf(item.typeParams, item.constParams, item.name, item.nameSpan, word);
      if (hit !== undefined) return hit;
      continue;
    }
    if (item.kind === "ImplDecl" || item.kind === "ExtDecl") {
      for (const method of item.methods) {
        if (spanContainsInclusive(method.span, offset)) {
          const hit = genericParamOf(method.typeParams, method.constParams, method.name, method.nameSpan, word);
          if (hit !== undefined) return hit;
          // Inside a method the method's own parameters are the only answer;
          // the block's parameters do not shadow a method-local name here.
          continue;
        }
      }
      const hit = genericParamOf(item.typeParams, item.constParams, formatTypeExpr(item.targetType), item.targetType.span, word);
      if (hit !== undefined) return hit;
      continue;
    }
    if (item.kind === "StructDecl" || item.kind === "EnumDecl") {
      const hit = genericParamOf(item.typeParams, item.constParams, item.name, item.nameSpan, word);
      if (hit !== undefined) return hit;
    }
  }
  return undefined;
}

/**
 * The enclosing function of `offset`, answered by the direct item scan. Kept
 * as the exactness baseline for the interval index that serves the exported
 * `findEnclosingFn` (and as the fallback for a module with no index); the
 * index encodes the same scan — free functions and impl methods, whose spans
 * are disjoint, sorted by start for a binary search.
 */
export function findEnclosingFnWalk(module: Module, offset: number): FnDecl | undefined {
  for (const item of module.items) {
    if (item.kind === "FnDecl" && spanContainsInclusive(item.span, offset)) {
      return item;
    }
    // An impl method's body is a function body like a free function's: every
    // query that reads the enclosing function's scope (locals, receiver
    // types, deferred assignments) answers inside impls exactly as it does
    // outside them.
    if (item.kind === "ImplDecl") {
      for (const method of item.methods) {
        if (spanContainsInclusive(method.span, offset)) {
          return method;
        }
      }
    }
  }
  return undefined;
}

/**
 * The checker's signature for a declaration, by name first and then by
 * span. The span pass answers for impl methods, whose `functions` entries
 * are keyed by the mangled name (`Rect__area`) while the AST spells the
 * plain one — the entry carries the method's own `nameSpan`, which is
 * unique per declaration. The checker's resolved parameter types then feed
 * hover, completions and the locals' types inside impl bodies, exactly as
 * the plain-name lookup does for free functions.
 */
export function signatureForFnDecl(
  analysis: CheckResult | undefined,
  decl: FnDecl,
): FnSignature | undefined {
  const byName = analysis?.functions.get(decl.name);
  if (byName !== undefined) return byName;
  if (analysis === undefined) return undefined;
  for (const sig of analysis.functions.values()) {
    if (
      sig.nameSpan.start === decl.nameSpan.start &&
      sig.nameSpan.end === decl.nameSpan.end
    ) {
      return sig;
    }
  }
  return undefined;
}

export interface LocalBinding {
  kind: "param" | "let" | "pattern" | "for";
  name: string;
  nameSpan: Span;
  isMut: boolean;
  typeText: string;
  resolvedType?: RhoType;
  /**
   * Deferred initialization (`let x: T;`): the binding starts unassigned and
   * its first plain assignment initializes it. Hover states the exact
   * assigned-state at the hovered position through `CheckResult.flow`, with
   * the syntactic hedge as fallback for positions the checker never walked.
   */
  deferred?: boolean;
}

function collectPatternBindings(
  pattern: Pattern,
  analysis: CheckResult | undefined,
  out: Map<string, LocalBinding>,
): void {
  const info = analysis?.patternInfo.get(pattern);
  switch (pattern.kind) {
    case "IdentPat": {
      const binding: LocalBinding = {
        kind: "pattern",
        name: pattern.name,
        nameSpan: pattern.span,
        isMut: false,
        typeText: "unknown",
      };
      out.set(pattern.name, binding);
      return;
    }
    case "TypedBindPat": {
      // A downcast arm's binding: the resolved concrete type when the
      // checker answered (the arm's PatternInfo carries it), otherwise the
      // written spelling.
      const resolved = info !== undefined && info.kind === "typedBind" ? info.type : undefined;
      const binding: LocalBinding = {
        kind: "pattern",
        name: pattern.name,
        nameSpan: pattern.nameSpan,
        isMut: false,
        typeText: resolved !== undefined ? formatRhoType(resolved) : "unknown",
      };
      if (resolved !== undefined) {
        binding.resolvedType = resolved;
      }
      out.set(pattern.name, binding);
      return;
    }
    case "VariantPat": {
      // The resolved shape of the pattern: `fields` has one entry per payload
      // slot; a slot the checker recovered (its arm refused by name) still
      // knows its payload's type from the enum definition.
      const fieldInfos =
        info !== undefined && info.kind === "variant" ? info.fields : [];
      const payloads =
        info !== undefined && info.kind === "variant"
          ? info.def.variants[info.variantIndex]?.payloads
          : undefined;
      for (let i = 0; i < pattern.fields.length; i++) {
        const fieldPat = pattern.fields[i]!;
        if (fieldPat.kind === "IdentPat") {
          const slotInfo = fieldInfos[i];
          const slotType =
            slotInfo !== undefined && slotInfo.kind === "bind"
              ? slotInfo.type
              : payloads?.[i];
          const binding: LocalBinding = {
            kind: "pattern",
            name: fieldPat.name,
            nameSpan: fieldPat.span,
            isMut: false,
            typeText: slotType !== undefined ? formatRhoType(slotType) : "unknown",
          };
          if (slotType !== undefined) {
            binding.resolvedType = slotType;
          }
          out.set(fieldPat.name, binding);
        } else {
          collectPatternBindings(fieldPat, analysis, out);
        }
      }
      return;
    }
    case "AtPat": {
      // The at-binding's name binds the whole matched value (the resolved
      // info carries its type); the sub-pattern's own bindings recurse
      // beside it, exactly the checker's declare order.
      const infoAt = info !== undefined && info.kind === "at" ? info : undefined;
      const binding: LocalBinding = {
        kind: "pattern",
        name: pattern.name,
        nameSpan: pattern.nameSpan,
        isMut: false,
        typeText: infoAt !== undefined ? formatRhoType(infoAt.type) : "unknown",
      };
      if (infoAt !== undefined) {
        binding.resolvedType = infoAt.type;
      }
      out.set(pattern.name, binding);
      collectPatternBindings(pattern.pattern, analysis, out);
      return;
    }
    case "SlicePat": {
      // Prefix elements resolve per element column; the `..rest` name binds
      // a Slice[T] view over the remainder (the checker's rest type).
      const sliceInfos = info !== undefined && info.kind === "slice" ? info.prefix : [];
      const restInfo =
        info !== undefined && info.kind === "slice" && info.rest !== undefined ? info.rest : undefined;
      for (let i = 0; i < pattern.prefix.length; i++) {
        const elemPat = pattern.prefix[i]!;
        if (elemPat.kind === "IdentPat") {
          const slotInfo = sliceInfos[i];
          const slotType =
            slotInfo !== undefined && slotInfo.kind === "bind" ? slotInfo.type : undefined;
          const binding: LocalBinding = {
            kind: "pattern",
            name: elemPat.name,
            nameSpan: elemPat.span,
            isMut: false,
            typeText: slotType !== undefined ? formatRhoType(slotType) : "unknown",
          };
          if (slotType !== undefined) {
            binding.resolvedType = slotType;
          }
          out.set(elemPat.name, binding);
        } else {
          collectPatternBindings(elemPat, analysis, out);
        }
      }
      if (pattern.rest?.name !== undefined && pattern.rest.nameSpan !== undefined) {
        const binding: LocalBinding = {
          kind: "pattern",
          name: pattern.rest.name,
          nameSpan: pattern.rest.nameSpan,
          isMut: false,
          typeText: restInfo?.type !== undefined ? formatRhoType(restInfo.type) : "unknown",
        };
        if (restInfo?.type !== undefined) {
          binding.resolvedType = restInfo.type;
        }
        out.set(pattern.rest.name, binding);
      }
      return;
    }
    case "TuplePat": {
      // The checker resolves a tuple pattern to the `struct` info shape (a
      // tuple IS a struct to the passes), so element bindings resolve like
      // struct-field patterns, one per positional field.
      const fieldInfos =
        info !== undefined && info.kind === "struct" ? info.fields : [];
      for (let i = 0; i < pattern.elems.length; i++) {
        const elemPat = pattern.elems[i]!;
        if (elemPat.kind === "IdentPat") {
          const slotInfo = fieldInfos[i];
          const slotType =
            slotInfo !== undefined && slotInfo.kind === "bind" ? slotInfo.type : undefined;
          const binding: LocalBinding = {
            kind: "pattern",
            name: elemPat.name,
            nameSpan: elemPat.span,
            isMut: false,
            typeText: slotType !== undefined ? formatRhoType(slotType) : "unknown",
          };
          if (slotType !== undefined) {
            binding.resolvedType = slotType;
          }
          out.set(elemPat.name, binding);
        } else {
          collectPatternBindings(elemPat, analysis, out);
        }
      }
      return;
    }
    default:
      return;
  }
}

function collectLocalsInExpr(
  expr: Expr,
  offset: number,
  analysis: CheckResult | undefined,
  locals: Map<string, LocalBinding>,
): void {
  if (!spanContainsInclusive(expr.span, offset)) return;
  switch (expr.kind) {
    case "BlockExpr":
      collectLocalsInBlock(expr, offset, analysis, locals);
      return;
    case "LoopExpr":
      // The loop expression's body is the block its locals live in.
      collectLocalsInBlock(expr.body, offset, analysis, locals);
      return;
    case "IfExpr":
      if (spanContainsInclusive(expr.cond.span, offset)) {
        collectLocalsInExpr(expr.cond, offset, analysis, locals);
      } else if (spanContainsInclusive(expr.thenBranch.span, offset)) {
        // An `if let` header's bindings live in the then-branch: collect the
        // pattern the same way a match arm's is, before the branch's own.
        if (expr.letPattern !== undefined) {
          collectPatternBindings(expr.letPattern, analysis, locals);
        }
        collectLocalsInBlock(expr.thenBranch, offset, analysis, locals);
      } else if (
        expr.letPattern !== undefined &&
        spanContainsInclusive(expr.letPattern.span, offset)
      ) {
        // The caret sits on the pattern itself: its bindings are what the
        // position declares.
        collectPatternBindings(expr.letPattern, analysis, locals);
      } else if (
        expr.elseBranch !== undefined &&
        spanContainsInclusive(expr.elseBranch.span, offset)
      ) {
        if (expr.elseBranch.kind === "IfExpr") {
          collectLocalsInExpr(expr.elseBranch, offset, analysis, locals);
        } else {
          collectLocalsInBlock(expr.elseBranch, offset, analysis, locals);
        }
      }
      return;
    case "MatchExpr":
      if (spanContainsInclusive(expr.scrutinee.span, offset)) {
        collectLocalsInExpr(expr.scrutinee, offset, analysis, locals);
        return;
      }
      for (const arm of expr.arms) {
        if (spanContainsInclusive(arm.span, offset)) {
          collectPatternBindings(arm.pattern, analysis, locals);
          if (spanContainsInclusive(arm.body.span, offset)) {
            collectLocalsInExpr(arm.body, offset, analysis, locals);
          }
          return;
        }
      }
      return;
    case "UnaryExpr":
      collectLocalsInExpr(expr.operand, offset, analysis, locals);
      return;
    case "BinaryExpr":
      collectLocalsInExpr(expr.left, offset, analysis, locals);
      collectLocalsInExpr(expr.right, offset, analysis, locals);
      return;
    case "CallExpr":
      collectLocalsInExpr(expr.callee, offset, analysis, locals);
      for (const arg of expr.args) {
        collectLocalsInExpr(arg, offset, analysis, locals);
      }
      return;
    case "FieldExpr":
      collectLocalsInExpr(expr.object, offset, analysis, locals);
      return;
    case "StructLitExpr":
      for (const field of expr.fields) {
        collectLocalsInExpr(field.value, offset, analysis, locals);
      }
      if (expr.base !== undefined) collectLocalsInExpr(expr.base, offset, analysis, locals);
      return;
    case "InterpStringExpr":
      // Bindings an interpolation's `${...}` part introduces (a match arm's
      // pattern, a closure's parameters) are visible inside that part only;
      // follow the one part holding the offset.
      for (const part of expr.parts) {
        if (part.kind !== "expr") continue;
        if (spanContainsInclusive(part.expr.span, offset)) {
          collectLocalsInExpr(part.expr, offset, analysis, locals);
          return;
        }
      }
      return;
    case "TupleExpr":
      for (const elem of expr.elems) {
        collectLocalsInExpr(elem, offset, analysis, locals);
      }
      return;
    case "ClosureExpr": {
      // Closure parameters shadow outer names for the rest of the signature
      // and the whole body; captured outer names were added by the caller.
      // A light `fn(x) => expr` closure writes no parameter types: the
      // checker's expected-type inference is the only place they exist, so
      // the closure's checked fn type supplies each parameter's text (an
      // untyped site keeps the written form).
      const closureType = analysis?.typeOf.get(expr);
      const inferredParams =
        closureType !== undefined && closureType.kind === "fn"
          ? closureType.params
          : undefined;
      for (let paramIndex = 0; paramIndex < expr.params.length; paramIndex++) {
        const param = expr.params[paramIndex]!;
        if (
          spanContainsInclusive(param.nameSpan, offset) ||
          param.nameSpan.end <= offset
        ) {
          locals.set(param.name, closureParamBinding(param, inferredParams?.[paramIndex]).binding);
        }
        if (spanContainsInclusive(param.nameSpan, offset)) {
          return;
        }
      }
      collectLocalsInBlock(expr.body, offset, analysis, locals);
      return;
    }
    default:
      return;
  }
}

export function makeLetBinding(
  stmt: LetStmt,
  analysis: CheckResult | undefined,
): LocalBinding {
  const checkedType =
    analysis?.localTypes.get(stmt) ??
    // A deferred declaration's `init` is the parser's zero-width placeholder
    // and the checker never types it — only the annotation carries the type.
    (stmt.deferred !== true ? analysis?.typeOf.get(stmt.init) : undefined);
  const typeText =
    checkedType !== undefined && checkedType.kind !== "error"
      ? formatRhoType(checkedType)
      : stmt.type !== undefined
        ? formatTypeExpr(stmt.type)
        : "unknown";
  const binding: LocalBinding = {
    kind: "let",
    name: stmt.name,
    nameSpan: stmt.nameSpan,
    isMut: stmt.isMut,
    typeText,
  };
  if (stmt.deferred === true) {
    binding.deferred = true;
  }
  if (checkedType !== undefined && checkedType.kind !== "error") {
    binding.resolvedType = checkedType;
  }
  return binding;
}

function collectLocalsInBlock(
  block: BlockExpr,
  offset: number,
  analysis: CheckResult | undefined,
  locals: Map<string, LocalBinding>,
): void {
  for (const stmt of block.stmts) {
    if (stmt.span.start > offset) {
      break;
    }
    if (stmt.kind === "LetStmt") {
      // If cursor is inside the initializer of `let x = expr`, descend before
      // introducing `x` so `let x = x + 1` resolves to the outer `x`.
      if (spanContainsInclusive(stmt.init.span, offset)) {
        collectLocalsInExpr(stmt.init, offset, analysis, locals);
        return;
      }
      // The early-exit binding: the else block runs without the pattern's
      // bindings; the pattern's own span is where they are declared; from
      // the statement's end they are locals of this block like any let's.
      if (stmt.pattern !== undefined) {
        if (stmt.elseBlock !== undefined && spanContainsInclusive(stmt.elseBlock.span, offset)) {
          collectLocalsInBlock(stmt.elseBlock, offset, analysis, locals);
          return;
        }
        if (spanContainsInclusive(stmt.pattern.span, offset)) {
          collectPatternBindings(stmt.pattern, analysis, locals);
          return;
        }
        collectPatternBindings(stmt.pattern, analysis, locals);
        continue;
      }
      if (stmt.destructure !== undefined) {
        // `let (a, b) = t;`: each name binds its own tuple field type once
        // the pattern is past (mid-pattern has no bindings visible yet).
        if (spanContainsInclusive(stmt.destructure.span, offset)) {
          return;
        }
        for (const { name, binding } of letDestructureBindings(stmt, analysis)) {
          locals.set(name, binding);
        }
        continue;
      }
      if (
        spanContainsInclusive(stmt.nameSpan, offset) ||
        stmt.span.end <= offset
      ) {
        locals.set(stmt.name, makeLetBinding(stmt, analysis));
      }
      if (spanContainsInclusive(stmt.nameSpan, offset)) {
        return;
      }
      continue;
    }

    if (spanContainsInclusive(stmt.span, offset)) {
      collectLocalsInStmt(stmt, offset, analysis, locals);
      return;
    }
  }

  if (
    block.tail !== undefined &&
    spanContainsInclusive(block.tail.span, offset)
  ) {
    collectLocalsInExpr(block.tail, offset, analysis, locals);
  }
}

function collectLocalsInStmt(
  stmt: Stmt,
  offset: number,
  analysis: CheckResult | undefined,
  locals: Map<string, LocalBinding>,
): void {
  switch (stmt.kind) {
    case "WhileStmt":
      if (spanContainsInclusive(stmt.cond.span, offset)) {
        collectLocalsInExpr(stmt.cond, offset, analysis, locals);
      } else if (spanContainsInclusive(stmt.body.span, offset)) {
        // A `while let` header's bindings re-bind every iteration and live
        // in the body: collect the pattern the way a match arm's is.
        if (stmt.letPattern !== undefined) {
          collectPatternBindings(stmt.letPattern, analysis, locals);
        }
        collectLocalsInBlock(stmt.body, offset, analysis, locals);
      } else if (
        stmt.letPattern !== undefined &&
        spanContainsInclusive(stmt.letPattern.span, offset)
      ) {
        // The caret sits on the pattern itself: its bindings are what the
        // position declares.
        collectPatternBindings(stmt.letPattern, analysis, locals);
      }
      return;
    case "ForStmt": {
      // Inside the iterable the loop variable does not exist yet; from its
      // name onward it is an immutable binding whose type the checker resolved.
      const iterable =
        stmt.iterable.kind === "range"
          ? [stmt.iterable.start, stmt.iterable.end].filter((e) => e !== undefined)
          : [stmt.iterable.expr];
      if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
        iterable.push(stmt.second.iterable.expr);
      }
      for (const part of iterable) {
        if (spanContainsInclusive(part.span, offset)) {
          collectLocalsInExpr(part, offset, analysis, locals);
          return;
        }
      }
      if (stmt.destructure !== undefined) {
        // `for (k, v) in m`: each name binds its own tuple field type; the
        // whole-pattern span itself has no bindings visible yet.
        if (spanContainsInclusive(stmt.destructure.span, offset)) {
          return;
        }
        for (const { name, binding } of forDestructureBindings(stmt, analysis)) {
          locals.set(name, binding);
        }
      } else if (
        spanContainsInclusive(stmt.nameSpan, offset) ||
        stmt.nameSpan.end <= offset
      ) {
        locals.set(stmt.name, forVarBinding(stmt, analysis).binding);
        if (spanContainsInclusive(stmt.nameSpan, offset)) {
          return;
        }
        if (stmt.second !== undefined) {
          locals.set(stmt.second.name, forZipSecondBinding(stmt, analysis).binding);
          if (spanContainsInclusive(stmt.second.nameSpan, offset)) {
            return;
          }
        }
      }
      collectLocalsInBlock(stmt.body, offset, analysis, locals);
      return;
    }
    case "AssignStmt":
      if (
        stmt.target.kind === "FieldTarget" &&
        spanContainsInclusive(stmt.target.object.span, offset)
      ) {
        collectLocalsInExpr(stmt.target.object, offset, analysis, locals);
      } else if (spanContainsInclusive(stmt.value.span, offset)) {
        collectLocalsInExpr(stmt.value, offset, analysis, locals);
      }
      return;
    case "ReturnStmt":
      if (
        stmt.value !== undefined &&
        spanContainsInclusive(stmt.value.span, offset)
      ) {
        collectLocalsInExpr(stmt.value, offset, analysis, locals);
      }
      return;
    case "DeferStmt":
      collectLocalsInStmt(stmt.stmt, offset, analysis, locals);
      return;
    case "ExprStmt":
      collectLocalsInExpr(stmt.expr, offset, analysis, locals);
      return;
    default:
      return;
  }
}

/**
 * Whether an initializing assignment to `name` (`x = …`, plain `=` only — a
 * compound form is a read, and a field or index write reads `x` to reach the
 * place) stands anywhere before `before` in `fn`'s body. Assignments inside
 * closure bodies are skipped: they run when the closure runs, not where the
 * closure stands, and the checker's flow never lets them out. This is the
 * analysis's one sound statement about a deferred binding's state: with no
 * such assignment textually before the position, every read there is
 * unassigned — exactly the checker's use-before-assignment error. The
 * converse (an assignment seen) proves nothing about a given position —
 * branch joins and loop exits decide — so callers stay hedged there.
 */
export function deferredAssignmentSeen(fn: FnDecl, name: string, before: number): boolean {
  const seen = (expr: Expr): boolean => {
    switch (expr.kind) {
      case "BlockExpr":
        return seenInBlock(expr);
      case "IfExpr":
        return (
          seen(expr.cond) ||
          seenInBlock(expr.thenBranch) ||
          (expr.elseBranch !== undefined && seen(expr.elseBranch))
        );
      case "MatchExpr":
        return (
          seen(expr.scrutinee) ||
          expr.arms.some(
            (arm) =>
              seen(arm.body) || (arm.guard !== undefined && seen(arm.guard)),
          )
        );
      case "LoopExpr":
        return seenInBlock(expr.body);
      case "UnaryExpr":
        return seen(expr.operand);
      case "BinaryExpr":
        return seen(expr.left) || seen(expr.right);
      case "CallExpr":
        return seen(expr.callee) || expr.args.some((arg) => seen(arg));
      case "FieldExpr":
        return seen(expr.object);
      case "StructLitExpr":
        return expr.fields.some((field) => seen(field.value)) || (expr.base !== undefined && seen(expr.base));
      case "TupleExpr":
        return expr.elems.some((elem) => seen(elem));
      case "InterpStringExpr":
        // A block interpolated whole can carry the assignment (`"${ { x = 1;
        // x } }"`); a plain part cannot, and scanning it is exact.
        return expr.parts.some(
          (part) => part.kind === "expr" && seen(part.expr),
        );
      // A closure body's assignments run when the closure runs; they never
      // initialize for code outside it.
      case "ClosureExpr":
        return false;
      default:
        return false;
    }
  };
  const seenStmt = (stmt: Stmt): boolean => {
    switch (stmt.kind) {
      case "AssignStmt":
        // Plain `=` to the name itself: a compound form is a read, and a
        // field or index write reads `x` to reach the place.
        return (
          stmt.op === "=" &&
          stmt.target.kind === "VarTarget" &&
          stmt.target.name === name
        );
      case "WhileStmt":
        return seen(stmt.cond) || seenInBlock(stmt.body);
      case "ForStmt": {
        const iterable =
          stmt.iterable.kind === "range"
            ? [stmt.iterable.start, stmt.iterable.end].filter((e) => e !== undefined)
            : [stmt.iterable.expr];
        if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
          iterable.push(stmt.second.iterable.expr);
        }
        return iterable.some((part) => seen(part)) || seenInBlock(stmt.body);
      }
      case "ReturnStmt":
        return stmt.value !== undefined && seen(stmt.value);
      case "DeferStmt":
        return seenStmt(stmt.stmt);
      case "ExprStmt":
        return seen(stmt.expr);
      case "LetStmt":
        // A nested block in an initializer can carry an assignment; the
        // placeholder init of a deferred declaration cannot.
        return stmt.deferred !== true && seen(stmt.init);
      default:
        return false;
    }
  };
  const seenInBlock = (block: BlockExpr): boolean => {
    for (const stmt of block.stmts) {
      if (stmt.span.start > before) break; // entirely past the position
      if (seenStmt(stmt)) return true;
      if (stmt.span.end > before) break; // straddles it: later stmts follow it
    }
    // A completed block's tail can carry the assignment too (an `if` tail
    // assigning in both arms is the checker's "assigned at the join"); a tail
    // the position sits inside is scanned whole, which can only hedge.
    return block.tail !== undefined && block.tail.span.start <= before
      ? seen(block.tail)
      : false;
  };
  return seenInBlock(fn.body);
}

/** One name-to-binding pair, in the order the maps were filled. */
export interface LocalBindingPair {
  name: string;
  binding: LocalBinding;
}

/** A parameter's binding, its type the checker's resolution when it has one. */
export function fnParamBindings(
  fn: FnDecl,
  analysis: CheckResult | undefined,
): LocalBindingPair[] {
  const sig = signatureForFnDecl(analysis, fn);
  const params: LocalBindingPair[] = [];
  for (let i = 0; i < fn.params.length; i++) {
    const param = fn.params[i]!;
    const sigParam = sig?.params[i];
    const resolved =
      sigParam !== undefined && sigParam.type.kind !== "error"
        ? sigParam.type
        : undefined;
    const binding: LocalBinding = {
      kind: "param",
      name: param.name,
      nameSpan: param.nameSpan,
      isMut: false,
      typeText:
        resolved !== undefined
          ? formatRhoType(resolved)
          : formatTypeExpr(param.type),
    };
    if (resolved !== undefined) {
      binding.resolvedType = resolved;
    }
    params.push({ name: param.name, binding });
  }
  return params;
}

/**
 * A destructuring `let (a, b) = t;`'s bindings, each name its tuple field's
 * type once the checker resolved the tuple (empty when it did not — the
 * walkers then introduce nothing).
 */
export function letDestructureBindings(
  stmt: LetStmt,
  analysis: CheckResult | undefined,
): LocalBindingPair[] {
  const tupleType = analysis?.localTypes.get(stmt);
  if (tupleType === undefined || tupleType.kind !== "struct") return [];
  const pairs: LocalBindingPair[] = [];
  stmt.destructure!.elems.forEach((elem, i) => {
    if (elem.kind !== "name" || elem.wildcard) return;
    const slot = tupleType.def.fields[i];
    const binding: LocalBinding = {
      kind: "let",
      name: elem.name,
      nameSpan: elem.nameSpan,
      isMut: false,
      typeText: slot !== undefined ? formatRhoType(slot.type) : "unknown",
    };
    if (slot !== undefined) {
      binding.resolvedType = slot.type;
    }
    pairs.push({ name: elem.name, binding });
  });
  return pairs;
}

/** A plain `for x in e` loop variable, its type the checker's resolution. */
export function forVarBinding(stmt: ForStmt, analysis: CheckResult | undefined): LocalBindingPair {
  const checkedType = analysis?.forVarTypes.get(stmt);
  const binding: LocalBinding = {
    kind: "for",
    name: stmt.name,
    nameSpan: stmt.nameSpan,
    isMut: false,
    typeText:
      checkedType !== undefined && checkedType.kind !== "error"
        ? formatRhoType(checkedType)
        : "unknown",
  };
  if (checkedType !== undefined && checkedType.kind !== "error") {
    binding.resolvedType = checkedType;
  }
  return { name: stmt.name, binding };
}

/**
 * The zip form's SECOND element binding (`for a, b in xs, ys`): typed by the
 * checker's forZipTypes, the same way the first binding reads forVarTypes.
 */
export function forZipSecondBinding(stmt: ForStmt, analysis: CheckResult | undefined): LocalBindingPair {
  const second = stmt.second!;
  const checkedType = analysis?.forZipTypes.get(stmt)?.[1];
  const binding: LocalBinding = {
    kind: "for",
    name: second.name,
    nameSpan: second.nameSpan,
    isMut: false,
    typeText:
      checkedType !== undefined && checkedType.kind !== "error"
        ? formatRhoType(checkedType)
        : "unknown",
  };
  if (checkedType !== undefined && checkedType.kind !== "error") {
    binding.resolvedType = checkedType;
  }
  return { name: second.name, binding };
}

/** A destructuring `for (k, v) in m`'s bindings, one per tuple field. */
export function forDestructureBindings(
  stmt: ForStmt,
  analysis: CheckResult | undefined,
): LocalBindingPair[] {
  const pairType = analysis?.forVarTypes.get(stmt);
  if (pairType === undefined || pairType.kind !== "struct") return [];
  const pairs: LocalBindingPair[] = [];
  stmt.destructure!.elems.forEach((elem, i) => {
    if (elem.kind !== "name" || elem.wildcard) return;
    const slot = pairType.def.fields[i];
    const binding: LocalBinding = {
      kind: "for",
      name: elem.name,
      nameSpan: elem.nameSpan,
      isMut: false,
      typeText: slot !== undefined ? formatRhoType(slot.type) : "unknown",
    };
    if (slot !== undefined) {
      binding.resolvedType = slot.type;
    }
    pairs.push({ name: elem.name, binding });
  });
  return pairs;
}

/** A closure parameter, its type the expected fn type's inference when read. */
export function closureParamBinding(
  param: Param,
  inferred: RhoType | undefined,
): LocalBindingPair {
  const binding: LocalBinding = {
    kind: "param",
    name: param.name,
    nameSpan: param.nameSpan,
    isMut: false,
    typeText:
      inferred !== undefined && inferred.kind !== "error"
        ? formatRhoType(inferred)
        : formatTypeExpr(param.type),
    ...(inferred !== undefined && inferred.kind !== "error"
      ? { resolvedType: inferred }
      : {}),
  };
  return { name: param.name, binding };
}

/** Every pattern binding in insertion order (the map fill, captured). */
export function patternBindingPairs(
  pattern: Pattern,
  analysis: CheckResult | undefined,
): LocalBindingPair[] {
  const out = new Map<string, LocalBinding>();
  collectPatternBindings(pattern, analysis, out);
  return [...out].map(([name, binding]) => ({ name, binding }));
}

/**
 * Every local binding visible at `offset` inside `fn`, answered by the direct
 * block walk. Kept as the exactness baseline for the interval index that
 * serves the exported `collectVisibleLocals` (and as the fallback for a
 * binding site whose index was built against a different analysis); the index
 * encodes the same walk's visibility regions, this function is its spec.
 */
export function collectVisibleLocalsWalk(
  fn: FnDecl,
  offset: number,
  analysis: CheckResult | undefined,
): Map<string, LocalBinding> {
  const locals = new Map<string, LocalBinding>();
  for (const { name, binding } of fnParamBindings(fn, analysis)) {
    locals.set(name, binding);
  }

  if (spanContainsInclusive(fn.body.span, offset)) {
    collectLocalsInBlock(fn.body, offset, analysis, locals);
  }

  return locals;
}

export type AstContext =
  | { kind: "type"; name: string; span: Span }
  | {
      /** A trait's associated member declaration (`type Item;`, `const CAP: i32;`). */
      kind: "assocMemberDecl";
      trait: TraitDecl;
      memberName: string;
      memberNameSpan: Span;
      family: "type" | "const";
    }
  | {
      /** A projection's member segment (`T.Item`, `Self.Item`, `T.CAP`, a bound's constraint). */
      kind: "assocProjection";
      head: string;
      member: string;
      memberSpan: Span;
    }
  | { kind: "fnDecl"; decl: FnDecl }
  | { kind: "structDecl"; decl: StructDecl }
  | { kind: "structFieldDecl"; structDecl: StructDecl; field: StructField }
  | { kind: "enumDecl"; decl: EnumDecl }
  | { kind: "enumVariantDecl"; enumDecl: EnumDecl; variant: EnumVariant }
  | { kind: "fieldAccess"; object: Expr; field: string; fieldSpan: Span }
  | { kind: "structLitName"; structName: string; span: Span }
  | { kind: "structLitField"; structName: string; field: string; fieldSpan: Span }
  | { kind: "path"; expr: PathExpr }
  | { kind: "variantPat"; pat: VariantPat };

function findContextInTypeExpr(
  typeExpr: TypeExpr,
  offset: number,
): AstContext | undefined {
  if (!spanContainsInclusive(typeExpr.span, offset)) return undefined;
  if (typeExpr.kind === "NamedType") {
    for (const arg of typeExpr.typeArgs) {
      const inner = findContextInTypeExpr(arg, offset);
      if (inner !== undefined) return inner;
    }
    // A dotted name's member segment (`T.Item`, `mod.Shape`): the trailing
    // identifier's own characters. A projection names an associated member
    // the checker resolves; the segment answers as its own context, and the
    // resolution decides whether it is one (every other dotted name keeps
    // the whole-name type context on the head).
    if (typeExpr.name.includes(".")) {
      const member = typeExpr.name.slice(typeExpr.name.lastIndexOf(".") + 1);
      const memberSpan: Span = { start: typeExpr.span.end - member.length, end: typeExpr.span.end };
      if (spanContainsInclusive(memberSpan, offset)) {
        return { kind: "assocProjection", head: typeExpr.name.slice(0, typeExpr.name.lastIndexOf(".")), member, memberSpan };
      }
    }
    return { kind: "type", name: typeExpr.name, span: typeExpr.span };
  }
  // The trait name of a `dyn Trait` type: the name resolves through the
  // ordinary type-position machinery (hover shows the trait declaration).
  if (typeExpr.kind === "DynTypeExpr") {
    return { kind: "type", name: typeExpr.name, span: typeExpr.span };
  }
  // A fixed-array type's associated-const length (`[f32; T.CAP]`).
  if (typeExpr.kind === "ArrayTypeExpr") {
    if (
      typeExpr.lengthProj !== undefined &&
      spanContainsInclusive(typeExpr.lengthProj.memberSpan, offset)
    ) {
      const proj = typeExpr.lengthProj;
      return { kind: "assocProjection", head: proj.head, member: proj.member, memberSpan: proj.memberSpan };
    }
    return findContextInTypeExpr(typeExpr.elem, offset);
  }
  return undefined;
}

function findContextInPattern(
  pattern: Pattern,
  offset: number,
): AstContext | undefined {
  if (!spanContainsInclusive(pattern.span, offset)) return undefined;
  if (pattern.kind === "VariantPat") {
    for (const field of pattern.fields) {
      if (spanContainsInclusive(field.span, offset)) {
        const inner = findContextInPattern(field, offset);
        if (inner !== undefined) return inner;
        return undefined;
      }
    }
    return { kind: "variantPat", pat: pattern };
  }
  return undefined;
}

function findContextInExpr(expr: Expr, offset: number): AstContext | undefined {
  if (!spanContainsInclusive(expr.span, offset)) return undefined;
  // The repeat spelling's associated-const count (`[0.0; T.CAP]`).
  if (expr.kind === "ArrayLitExpr") {
    if (
      expr.repeat?.countProj !== undefined &&
      spanContainsInclusive(expr.repeat.countProj.memberSpan, offset)
    ) {
      const proj = expr.repeat.countProj;
      return { kind: "assocProjection", head: proj.head, member: proj.member, memberSpan: proj.memberSpan };
    }
    return undefined;
  }
  switch (expr.kind) {
    case "PathExpr":
      return { kind: "path", expr };
    case "IdentExpr":
      // A resolved analysis's merged module rewrites every qualified use
      // (`sort.byCmp`) into one identifier carrying the qualified name —
      // the merge's own spelling rule. The path contexts the qualified
      // queries read are the same spelling split on `.`, so a use under a
      // resolved analysis answers exactly like one under a plain parse
      // (only a merged module produces qualified-name identifiers; a plain
      // parse keeps its PathExpr nodes).
      if (expr.name.includes(".")) {
        return {
          kind: "path",
          expr: { kind: "PathExpr", segments: expr.name.split("."), span: expr.span },
        };
      }
      return undefined;
    case "FieldExpr":
      if (spanContainsInclusive(expr.fieldSpan, offset)) {
        return {
          kind: "fieldAccess",
          object: expr.object,
          field: expr.field,
          fieldSpan: expr.fieldSpan,
        };
      }
      return findContextInExpr(expr.object, offset);
    case "StructLitExpr":
      if (spanContainsInclusive(expr.nameSpan, offset)) {
        return {
          kind: "structLitName",
          structName: expr.name,
          span: expr.nameSpan,
        };
      }
      for (const field of expr.fields) {
        if (spanContainsInclusive(field.nameSpan, offset)) {
          return {
            kind: "structLitField",
            structName: expr.name,
            field: field.name,
            fieldSpan: field.nameSpan,
          };
        }
        const inner = findContextInExpr(field.value, offset);
        if (inner !== undefined) return inner;
      }
      return undefined;
    case "CallExpr": {
      const inCallee = findContextInExpr(expr.callee, offset);
      if (inCallee !== undefined) return inCallee;
      for (const arg of expr.args) {
        const inArg = findContextInExpr(arg, offset);
        if (inArg !== undefined) return inArg;
      }
      return undefined;
    }
    case "CastExpr":
      // `x as T`: the converted expression's positions keep their contexts
      // (a method call under a cast hovers like a bare one); the cast's own
      // type is a type position.
      return (
        findContextInExpr(expr.expr, offset) ??
        findContextInTypeExpr(expr.targetType, offset)
      );
    case "TryExpr":
      // `x?`: the `?` is punctuation; the tried expression's positions are
      // the ones that mean anything.
      return findContextInExpr(expr.expr, offset);
    case "UnaryExpr":
      return findContextInExpr(expr.operand, offset);
    case "BinaryExpr":
      return (
        findContextInExpr(expr.left, offset) ??
        findContextInExpr(expr.right, offset)
      );
    case "InterpStringExpr":
      // A `${...}` part's sub-expression is a full expression the checker
      // type-checks; the context walk descends into it so a use inside an
      // interpolation resolves exactly like the same text outside a string.
      for (const part of expr.parts) {
        if (part.kind !== "expr") continue;
        const inPart = findContextInExpr(part.expr, offset);
        if (inPart !== undefined) return inPart;
      }
      return undefined;
    case "BlockExpr":
      return findContextInBlock(expr, offset);
    case "IfExpr":
      // An `if let` pattern is a context of its own (hover/rename on a
      // binding inside it), checked before the matched expression.
      if (expr.letPattern !== undefined && spanContainsInclusive(expr.letPattern.span, offset)) {
        return findContextInPattern(expr.letPattern, offset);
      }
      return (
        findContextInExpr(expr.cond, offset) ??
        findContextInBlock(expr.thenBranch, offset) ??
        (expr.elseBranch !== undefined
          ? expr.elseBranch.kind === "IfExpr"
            ? findContextInExpr(expr.elseBranch, offset)
            : findContextInBlock(expr.elseBranch, offset)
          : undefined)
      );
    case "MatchExpr": {
      const inScrutinee = findContextInExpr(expr.scrutinee, offset);
      if (inScrutinee !== undefined) return inScrutinee;
      for (const arm of expr.arms) {
        if (spanContainsInclusive(arm.span, offset)) {
          const inPat = findContextInPattern(arm.pattern, offset);
          if (inPat !== undefined) return inPat;
          return findContextInExpr(arm.body, offset);
        }
      }
      return undefined;
    }
    case "LoopExpr":
      return findContextInBlock(expr.body, offset);
    default:
      return undefined;
  }
}

function findContextInStmt(stmt: Stmt, offset: number): AstContext | undefined {
  if (!spanContainsInclusive(stmt.span, offset)) return undefined;
  switch (stmt.kind) {
    case "LetStmt":
      if (stmt.type !== undefined) {
        const inType = findContextInTypeExpr(stmt.type, offset);
        if (inType !== undefined) return inType;
      }
      // The early-exit binding: its pattern is a context of its own (hover
      // and rename on a binding inside it), before the matched expression;
      // the else block is the remaining position.
      if (stmt.pattern !== undefined) {
        if (spanContainsInclusive(stmt.pattern.span, offset)) {
          return findContextInPattern(stmt.pattern, offset);
        }
        return (
          findContextInExpr(stmt.init, offset) ??
          (stmt.elseBlock !== undefined ? findContextInBlock(stmt.elseBlock, offset) : undefined)
        );
      }
      return findContextInExpr(stmt.init, offset);
    case "AssignStmt":
      if (stmt.target.kind === "FieldTarget") {
        if (spanContainsInclusive(stmt.target.fieldSpan, offset)) {
          return {
            kind: "fieldAccess",
            object: stmt.target.object,
            field: stmt.target.field,
            fieldSpan: stmt.target.fieldSpan,
          };
        }
        const inObj = findContextInExpr(stmt.target.object, offset);
        if (inObj !== undefined) return inObj;
      }
      return findContextInExpr(stmt.value, offset);
    case "WhileStmt":
      // A `while let` pattern is a context of its own, before the matched
      // expression.
      if (stmt.letPattern !== undefined && spanContainsInclusive(stmt.letPattern.span, offset)) {
        return findContextInPattern(stmt.letPattern, offset);
      }
      return (
        findContextInExpr(stmt.cond, offset) ??
        findContextInBlock(stmt.body, offset)
      );
    case "ReturnStmt":
      return stmt.value !== undefined
        ? findContextInExpr(stmt.value, offset)
        : undefined;
    case "DeferStmt":
      return findContextInStmt(stmt.stmt, offset);
    case "ExprStmt":
      return findContextInExpr(stmt.expr, offset);
    default:
      return undefined;
  }
}

function findContextInBlock(
  block: BlockExpr,
  offset: number,
): AstContext | undefined {
  if (!spanContainsInclusive(block.span, offset)) return undefined;
  for (const stmt of block.stmts) {
    const inner = findContextInStmt(stmt, offset);
    if (inner !== undefined) return inner;
  }
  if (block.tail !== undefined) {
    return findContextInExpr(block.tail, offset);
  }
  return undefined;
}

/**
 * The trait name a type-parameter bound names at `offset`, if any: bounds are
 * plain identifier lists in the grammar (`fn f[T: Draw + Clone]`), so they
 * are scanned by span, not through `findContextInTypeExpr`.
 */
function findContextInBounds(
  bounds: TypeParamBound[] | undefined,
  offset: number,
): AstContext | undefined {
  if (bounds === undefined) return undefined;
  for (const bound of bounds) {
    for (const trait of bound.traits) {
      if (spanContainsInclusive(trait.nameSpan, offset)) {
        return { kind: "type", name: trait.name, span: trait.nameSpan };
      }
      // A bound's associated-type constraints (`Iter[Item = i32]`): each
      // member name is a projection-like use of the trait's member.
      for (const constraint of trait.assoc ?? []) {
        if (spanContainsInclusive(constraint.nameSpan, offset)) {
          return {
            kind: "assocProjection",
            head: bound.param,
            member: constraint.name,
            memberSpan: constraint.nameSpan,
          };
        }
      }
    }
  }
  return undefined;
}

/**
 * What the AST node at `offset` is: a declaration name, a type position, a
 * field access, a struct literal field, a (possibly qualified) path or a
 * variant pattern, answered by the direct descent from the module root. Kept
 * as the exactness baseline for the interval index that serves the exported
 * `findAstContext` (and as the fallback for a module with no index); the
 * index records the same walk's answer regions, this function is its spec.
 */
export function findAstContextWalk(module: Module, offset: number): AstContext | undefined {
  for (const item of module.items) {
    if (!spanContainsInclusive(item.span, offset)) continue;
    switch (item.kind) {
      case "FnDecl":
        if (spanContainsInclusive(item.nameSpan, offset)) {
          return { kind: "fnDecl", decl: item };
        }
        const inBounds = findContextInBounds(item.typeParamBounds, offset);
        if (inBounds !== undefined) return inBounds;
        for (const param of item.params) {
          const inType = findContextInTypeExpr(param.type, offset);
          if (inType !== undefined) return inType;
        }
        if (item.returnType !== undefined) {
          const inRet = findContextInTypeExpr(item.returnType, offset);
          if (inRet !== undefined) return inRet;
        }
        return findContextInBlock(item.body, offset);
      case "StructDecl":
        if (spanContainsInclusive(item.nameSpan, offset)) {
          return { kind: "structDecl", decl: item };
        }
        const structBounds = findContextInBounds(item.typeParamBounds, offset);
        if (structBounds !== undefined) return structBounds;
        for (const field of item.fields) {
          if (spanContainsInclusive(field.nameSpan, offset)) {
            return { kind: "structFieldDecl", structDecl: item, field };
          }
          const inType = findContextInTypeExpr(field.type, offset);
          if (inType !== undefined) return inType;
        }
        return undefined;
      case "EnumDecl":
        if (spanContainsInclusive(item.nameSpan, offset)) {
          return { kind: "enumDecl", decl: item };
        }
        const enumBounds = findContextInBounds(item.typeParamBounds, offset);
        if (enumBounds !== undefined) return enumBounds;
        for (const variant of item.variants) {
          if (spanContainsInclusive(variant.nameSpan, offset)) {
            return { kind: "enumVariantDecl", enumDecl: item, variant };
          }
          if (variant.payload !== undefined) {
            for (const payloadType of variant.payload) {
              const inType = findContextInTypeExpr(payloadType, offset);
              if (inType !== undefined) return inType;
            }
          }
        }
        return undefined;
      case "ImplDecl":
        // The impl header: the trait it implements and the type it is for.
        // The methods are function bodies like a free function's: the method
        // name hovers like a fn declaration, and the body's positions get the
        // same contexts (field access, struct literal, path) every other
        // function body gets. The associated bindings are declarations of
        // their own: the binding's name answers like its trait's member.
        if (item.traitNameSpan !== undefined && spanContainsInclusive(item.traitNameSpan, offset)) {
          return { kind: "type", name: item.traitName ?? "<error>", span: item.traitNameSpan };
        }
        const inTargetType = findContextInTypeExpr(item.targetType, offset);
        if (inTargetType !== undefined) return inTargetType;
        const bindingTrait = item.traitName !== undefined ? findTraitDecl(module, item.traitName) : undefined;
        for (const binding of item.assocTypes ?? []) {
          if (spanContainsInclusive(binding.nameSpan, offset)) {
            return bindingTrait !== undefined
              ? { kind: "assocMemberDecl", trait: bindingTrait, memberName: binding.name, memberNameSpan: binding.nameSpan, family: "type" }
              : undefined;
          }
          const inBindingType = findContextInTypeExpr(binding.type, offset);
          if (inBindingType !== undefined) return inBindingType;
        }
        for (const binding of item.assocConsts ?? []) {
          if (spanContainsInclusive(binding.nameSpan, offset)) {
            return bindingTrait !== undefined
              ? { kind: "assocMemberDecl", trait: bindingTrait, memberName: binding.name, memberNameSpan: binding.nameSpan, family: "const" }
              : undefined;
          }
          const inBindingType = findContextInTypeExpr(binding.type, offset);
          if (inBindingType !== undefined) return inBindingType;
        }
        for (const method of item.methods) {
          if (!spanContainsInclusive(method.span, offset)) continue;
          if (spanContainsInclusive(method.nameSpan, offset)) {
            return { kind: "fnDecl", decl: method };
          }
          const inBounds = findContextInBounds(method.typeParamBounds, offset);
          if (inBounds !== undefined) return inBounds;
          for (const param of method.params) {
            const inParamType = findContextInTypeExpr(param.type, offset);
            if (inParamType !== undefined) return inParamType;
          }
          if (method.returnType !== undefined) {
            const inRet = findContextInTypeExpr(method.returnType, offset);
            if (inRet !== undefined) return inRet;
          }
          return findContextInBlock(method.body, offset);
        }
        return undefined;
      case "TraitDecl":
        // A trait method's signature positions read like a fn declaration's:
        // the name gets the fnDecl context — the same identity a `dyn`
        // dispatch site resolves to — and its parameter and return types get
        // type contexts. The associated members are declarations the same
        // way: the member's name is the identity every projection resolves
        // to. There is no body; the signature is everything.
        // The supertrait list is a type position: `trait Shape: Described`'s
        // names hover, define and rename like a bound's trait names.
        for (const sup of item.supertraits ?? []) {
          const inSuper = findContextInTypeExpr(sup, offset);
          if (inSuper !== undefined) return inSuper;
        }
        for (const member of item.assocTypes ?? []) {
          if (spanContainsInclusive(member.nameSpan, offset)) {
            return { kind: "assocMemberDecl", trait: item, memberName: member.name, memberNameSpan: member.nameSpan, family: "type" };
          }
        }
        for (const member of item.assocConsts ?? []) {
          if (spanContainsInclusive(member.nameSpan, offset)) {
            return { kind: "assocMemberDecl", trait: item, memberName: member.name, memberNameSpan: member.nameSpan, family: "const" };
          }
          const inMemberType = findContextInTypeExpr(member.type, offset);
          if (inMemberType !== undefined) return inMemberType;
        }
        for (const method of item.methods) {
          if (!spanContainsInclusive(method.span, offset)) continue;
          if (spanContainsInclusive(method.nameSpan, offset)) {
            return { kind: "fnDecl", decl: method as unknown as FnDecl };
          }
          for (const param of method.params) {
            const inParamType = findContextInTypeExpr(param.type, offset);
            if (inParamType !== undefined) return inParamType;
          }
          if (method.returnType !== undefined) {
            const inRet = findContextInTypeExpr(method.returnType, offset);
            if (inRet !== undefined) return inRet;
          }
          // A default body reads like any function body: the field access,
          // struct literal and path contexts apply (the method hovers, defines
          // and renames inside its own body the way an impl method's does).
          if (method.body !== undefined) {
            return findContextInBlock(method.body, offset);
          }
          return undefined;
        }
        return undefined;
      default:
        break;
    }
  }
  return undefined;
}
