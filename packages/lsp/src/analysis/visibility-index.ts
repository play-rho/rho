/**
 * The visibility-interval index: per-function scope pieces and AST-context
 * regions built once per analysis, the module index that folds them, and
 * the query entries (`findEnclosingFn`, `findAstContext`, `visibleLocalAt`).
 */

import type { AssignStmt, BinaryExpr, BlockExpr, CallExpr, CheckResult, EnumDecl, EnumDef, Expr, ExprStmt, FnDecl, ForStmt, IdentExpr, IfExpr, ImplDecl, LetStmt, Module, PathExpr, Pattern, Span, Stmt, StructDecl, StructDef, TraitDecl, TypeExpr, TypeParamBound, VariantPat } from "./compiler-types.js";
import { spanContainsInclusive, type AnalysisDoc } from "./doc.js";
import {
  closureParamBinding,
  findTraitDecl,
  collectVisibleLocalsWalk,
  fnParamBindings,
  forDestructureBindings,
  forVarBinding,
  forZipSecondBinding,
  letDestructureBindings,
  makeLetBinding,
  patternBindingPairs,
  type AstContext,
  type LocalBinding,
  type LocalBindingPair,
} from "./locals.js";

// ---------------------------------------------------------------------------
// Visibility-interval index
// ---------------------------------------------------------------------------

/**
 * The offset queries above walk the AST from the module root on every call,
 * so a single-giant function made each identifier pay a whole-body walk per
 * keystroke. The interval index built here once per analysis answers the same
 * questions from byte intervals: every local binding records where it is
 * visible, every AST-context site records the interval that yields it, and a
 * position's answer is a binary search over intervals instead of a tree walk.
 * The `*Walk` functions are the spec — the index encodes their visibility
 * regions exactly, and the differential tests compare the two answers at
 * every offset of a battery of sources.
 *
 * Shadow law encoding: the walkers accumulate bindings outermost-first along
 * the descent path, so a nested binding of the same name overwrites the outer
 * map entry while keeping its first-insertion slot. The index reproduces this
 * by ordering each binding's intervals into a nesting forest (a piece's
 * parent is the piece it sits inside) and folding the containing pieces
 * outermost-first into the map — the inner binding lands last and wins the
 * value, the outer one keeps the key's insertion position.
 */

/** One visibility region of one binding group: inclusive byte bounds. */
interface ScopePiece {
  start: number;
  end: number;
  /** Index of the piece this one nests in, -1 for none. */
  parent: number;
  bindings: readonly LocalBindingPair[];
}

/** One function's visible-local intervals, with its parameters up front. */
interface FnScopeIndex {
  /** The analysis the binding values were read from; a mismatch falls back to the walk. */
  analysis: CheckResult | undefined;
  params: readonly LocalBindingPair[];
  /** Sorted by (start asc, end desc); `parent` links the nesting forest. */
  pieces: ScopePiece[];
  /** `pieces[i].start`, parallel array for the binary search. */
  starts: number[];
}

/** One AST-context answer region: inclusive byte bounds and the context. */
interface ContextPiece {
  start: number;
  end: number;
  context: AstContext;
}

/** One module's context intervals and its enclosing-function table. */
interface ModuleIndex {
  /**
   * Sorted by start. Pairwise disjoint by construction: each site's region
   * excludes every region the walk descends into, so a position's answer is
   * one binary search plus one containment check.
   */
  contextPieces: ContextPiece[];
  contextStarts: number[];
  /** Free functions and impl methods; disjoint spans, sorted by start. */
  enclosingFns: { start: number; end: number; fn: FnDecl }[];
  enclosingStarts: number[];
}

/**
 * Last index with `starts[i] <= offset`, -1 when every start is past it.
 */
function lastStartAtMost(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  let at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid]! <= offset) {
      at = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return at;
}

/**
 * The inclusive ranges of `[start, end]` minus the closed hole spans. The
 * walkers express "visible everywhere in this region except inside these
 * sub-spans" (an initializer, a destructure pattern, a `for` iterable); this
 * turns that into the interval pieces the index stores.
 */
function regionMinusHoles(
  start: number,
  end: number,
  holes: readonly Span[],
): { start: number; end: number }[] {
  const sorted = [...holes].sort((a, b) => a.start - b.start);
  const out: { start: number; end: number }[] = [];
  let at = start;
  for (const hole of sorted) {
    if (hole.end < at) continue; // entirely before the filled range
    if (hole.start > at) out.push({ start: at, end: Math.min(hole.start - 1, end) });
    if (hole.end >= at) at = hole.end + 1;
  }
  if (at <= end) out.push({ start: at, end });
  return out.filter((piece) => piece.start <= piece.end);
}

/** Sort the raw pieces into a nesting forest with parent links. */
function buildScopePieces(
  raw: { start: number; end: number; bindings: readonly LocalBindingPair[] }[],
): { pieces: ScopePiece[]; starts: number[] } {
  const sorted = raw
    .filter((piece) => piece.start <= piece.end)
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const pieces: ScopePiece[] = [];
  const stack: number[] = [];
  for (const piece of sorted) {
    // Degenerate (error-recovery) spans can make two constructs' regions
    // partially overlap; the reference walk answers with whichever it checks
    // first, so the later piece yields the overlapped bytes to it.
    let start = piece.start;
    const top = stack.length > 0 ? pieces[stack[stack.length - 1]!]! : undefined;
    if (top !== undefined && start <= top.end && piece.end > top.end) {
      start = top.end + 1;
    }
    if (start > piece.end) continue;
    pieces.push({ start, end: piece.end, parent: -1, bindings: piece.bindings });
    const at = pieces.length - 1;
    while (stack.length > 0 && pieces[stack[stack.length - 1]!]!.end < piece.end) {
      stack.pop();
    }
    pieces[at]!.parent = stack.length > 0 ? stack[stack.length - 1]! : -1;
    stack.push(at);
  }
  return { pieces, starts: pieces.map((piece) => piece.start) };
}

/**
 * One function's interval index: the parameters, then the visibility regions
 * of every binding site in the body. The build walk mirrors the reference
 * walk (`collectVisibleLocalsWalk` and its block/stmt/expr helpers) branch
 * for branch; a divergence shows up as a differential mismatch.
 */
function scopeIndexForFn(
  fn: FnDecl,
  analysis: CheckResult | undefined,
): FnScopeIndex {
  const raw: { start: number; end: number; bindings: readonly LocalBindingPair[] }[] = [];
  const record = (
    regions: readonly { start: number; end: number }[],
    bindings: readonly LocalBindingPair[],
  ): void => {
    // An empty group binds nothing (an unresolved destructure, say), so no
    // region of it may surface a stale entry.
    if (bindings.length === 0) return;
    for (const region of regions) {
      raw.push({ start: region.start, end: region.end, bindings });
    }
  };

  // The walk records regions unconditionally; the reference walk's position
  // gates (`spanContainsInclusive` at each step, the `stmt.span.start >
  // offset` break) all become containment facts of the recorded pieces, since
  // every piece stays inside the construct that gates it.
  const walkBlock = (block: BlockExpr): void => {
    for (const stmt of block.stmts) walkStmt(stmt, block);
    if (block.tail !== undefined) walkExpr(block.tail);
  };

  const walkStmt = (stmt: Stmt, block: BlockExpr): void => {
    switch (stmt.kind) {
      case "LetStmt": {
        // The early-exit binding: the pattern's bindings are visible from
        // the statement's end to the block's end — the initializer and the
        // else block are the holes (the else runs without them) — and the
        // pattern itself is where the caret sees them declared.
        if (stmt.pattern !== undefined) {
          const pairs = patternBindingPairs(stmt.pattern, analysis);
          record(
            regionMinusHoles(stmt.pattern.span.start, stmt.pattern.span.end, [stmt.init.span]),
            pairs,
          );
          record(
            regionMinusHoles(
              stmt.span.end,
              block.span.end,
              [stmt.init.span, ...(stmt.elseBlock !== undefined ? [stmt.elseBlock.span] : [])],
            ),
            pairs,
          );
          walkExpr(stmt.init);
          if (stmt.elseBlock !== undefined) walkBlock(stmt.elseBlock);
          return;
        }
        if (stmt.destructure !== undefined) {
          // `let (a, b) = t;`: the names bind from the statement's start minus
          // the pattern and the initializer — the caret on the `let` keyword
          // sees them, mid-pattern and inside the initializer nothing does.
          record(
            regionMinusHoles(stmt.span.start, block.span.end, [
              stmt.destructure.span,
              stmt.init.span,
            ]),
            letDestructureBindings(stmt, analysis),
          );
          walkExpr(stmt.init);
          return;
        }
        const pair: LocalBindingPair = { name: stmt.name, binding: makeLetBinding(stmt, analysis) };
        // The name's own span, then everything from the statement's end on:
        // the initializer and the type annotation are the gap between, where
        // `let x = x + 1` still resolves to the outer `x`. The initializer's
        // own span (a zero-width placeholder on a deferred declaration or a
        // recovered `let x = ;`) is a hole in both: the walk descends into it
        // and stops, so the binding is not visible there.
        record(
          regionMinusHoles(stmt.nameSpan.start, stmt.nameSpan.end, [stmt.init.span]),
          [pair],
        );
        record(
          regionMinusHoles(stmt.span.end, block.span.end, [stmt.init.span]),
          [pair],
        );
        walkExpr(stmt.init);
        return;
      }
      case "WhileStmt":
        // A `while let` header's bindings re-bind every iteration and live in
        // the pattern and the body; the condition never sees them.
        if (stmt.letPattern !== undefined) {
          record(
            [stmt.letPattern.span, stmt.body.span],
            patternBindingPairs(stmt.letPattern, analysis),
          );
        }
        walkExpr(stmt.cond);
        walkBlock(stmt.body);
        return;
      case "ForStmt": {
        // Inside the iterable the loop variable does not exist yet.
        const iterable =
          stmt.iterable.kind === "range"
            ? [stmt.iterable.start, stmt.iterable.end]
            : [stmt.iterable.expr];
        if (stmt.second !== undefined && stmt.second.iterable.kind === "expr") {
          iterable.push(stmt.second.iterable.expr);
        }
        for (const part of iterable) walkExpr(part);
        if (stmt.destructure !== undefined) {
          record(
            regionMinusHoles(stmt.span.start, stmt.span.end, [
              stmt.destructure.span,
              ...iterable.map((part) => part.span),
            ]),
            forDestructureBindings(stmt, analysis),
          );
        } else if (stmt.second !== undefined) {
          // The zip's two element bindings: each name binds from its own
          // span on (the other name's span and the iterables are holes), so
          // hover/completion on `b` answers with the second sequence's
          // element type.
          record(
            regionMinusHoles(stmt.nameSpan.start, stmt.span.end, [
              stmt.second.nameSpan,
              ...iterable.map((part) => part.span),
            ]),
            [forVarBinding(stmt, analysis)],
          );
          record(
            regionMinusHoles(stmt.second.nameSpan.start, stmt.span.end, iterable.map((part) => part.span)),
            [forZipSecondBinding(stmt, analysis)],
          );
        } else {
          record(
            regionMinusHoles(stmt.nameSpan.start, stmt.span.end, iterable.map((part) => part.span)),
            [forVarBinding(stmt, analysis)],
          );
        }
        walkBlock(stmt.body);
        return;
      }
      case "AssignStmt":
        if (stmt.target.kind === "FieldTarget") walkExpr(stmt.target.object);
        else walkExpr(stmt.value);
        return;
      case "ReturnStmt":
        if (stmt.value !== undefined) walkExpr(stmt.value);
        return;
      case "DeferStmt":
        walkStmt(stmt.stmt, block);
        return;
      case "ExprStmt":
        walkExpr(stmt.expr);
        return;
      default:
        return;
    }
  };

  const walkExpr = (expr: Expr): void => {
    switch (expr.kind) {
      case "BlockExpr":
        walkBlock(expr);
        return;
      case "LoopExpr":
        // The loop expression's body is the block its bindings live in: a
        // `for` (the zip included) or a `let` inside a `loop` initializer
        // records its scope pieces the way a statement-position one does.
        walkBlock(expr.body);
        return;
      case "IfExpr":
        // An `if let` header's bindings live in the pattern and the
        // then-branch; the condition and the else branch never see them.
        if (expr.letPattern !== undefined) {
          record(
            [expr.letPattern.span, expr.thenBranch.span],
            patternBindingPairs(expr.letPattern, analysis),
          );
        }
        walkExpr(expr.cond);
        walkBlock(expr.thenBranch);
        if (expr.elseBranch !== undefined) {
          if (expr.elseBranch.kind === "IfExpr") walkExpr(expr.elseBranch);
          else walkBlock(expr.elseBranch);
        }
        return;
      case "MatchExpr":
        walkExpr(expr.scrutinee);
        for (const arm of expr.arms) {
          // An arm's bindings run from its first position to its end: the
          // pattern, the guard and the body all see them.
          record([{ start: arm.span.start, end: arm.span.end }], patternBindingPairs(arm.pattern, analysis));
          walkExpr(arm.body);
        }
        return;
      case "UnaryExpr":
        walkExpr(expr.operand);
        return;
      case "BinaryExpr":
        walkExpr(expr.left);
        walkExpr(expr.right);
        return;
      case "CallExpr":
        walkExpr(expr.callee);
        for (const arg of expr.args) walkExpr(arg);
        return;
      case "FieldExpr":
        walkExpr(expr.object);
        return;
      case "StructLitExpr":
        for (const field of expr.fields) walkExpr(field.value);
        if (expr.base !== undefined) walkExpr(expr.base);
        return;
      case "InterpStringExpr":
        for (const part of expr.parts) {
          if (part.kind === "expr") walkExpr(part.expr);
        }
        return;
      case "TupleExpr":
        for (const elem of expr.elems) walkExpr(elem);
        return;
      case "ClosureExpr": {
        // Closure parameters shadow outer names from their own names to the
        // closure's end; captured outer names are outer pieces here the same
        // way the reference walk has them already in the map.
        const closureType = analysis?.typeOf.get(expr);
        const inferredParams =
          closureType !== undefined && closureType.kind === "fn"
            ? closureType.params
            : undefined;
        for (let paramIndex = 0; paramIndex < expr.params.length; paramIndex++) {
          const param = expr.params[paramIndex]!;
          record(
            [{ start: param.nameSpan.start, end: expr.span.end }],
            [closureParamBinding(param, inferredParams?.[paramIndex])],
          );
        }
        walkBlock(expr.body);
        return;
      }
      default:
        return;
    }
  };

  walkBlock(fn.body);

  // The reference walk adds body bindings only for positions inside the
  // body's span; clipping every piece to that span is the exact interval form
  // of the gate.
  const gate = fn.body.span;
  const clipped = raw
    .map((piece) => ({
      start: Math.max(piece.start, gate.start),
      end: Math.min(piece.end, gate.end),
      bindings: piece.bindings,
    }))
    .filter((piece) => piece.start <= piece.end);
  const { pieces, starts } = buildScopePieces(clipped);
  return { analysis, params: fnParamBindings(fn, analysis), pieces, starts };
}

/** The locals visible at `offset`, folded from the containing pieces. */
function visibleLocalsFromIndex(
  index: FnScopeIndex,
  offset: number,
): Map<string, LocalBinding> {
  const locals = new Map<string, LocalBinding>();
  for (const { name, binding } of index.params) {
    locals.set(name, binding);
  }
  // The containing pieces, collected child-first up the nesting chain; a
  // position's visible bindings are exactly its containing pieces, so the
  // outermost-first fold replays the reference walk's map fill.
  const chain: ScopePiece[] = [];
  for (let i = lastStartAtMost(index.starts, offset); i >= 0; i = index.pieces[i]!.parent) {
    const piece = index.pieces[i]!;
    if (piece.start <= offset && offset <= piece.end) chain.push(piece);
  }
  for (let k = chain.length; k-- > 0; ) {
    for (const { name, binding } of chain[k]!.bindings) {
      locals.set(name, binding);
    }
  }
  return locals;
}

/**
 * One visible binding by name, answered without folding the whole map: the
 * innermost containing piece that binds `name` is what the folded map's
 * `get` would return (a nested binding overwrites the outer entry), and the
 * parameters sit under every piece. The per-identifier queries ask for one
 * name each, so this keeps a giant function's token walk linear.
 */
function visibleLocalBindingFromIndex(
  index: FnScopeIndex,
  offset: number,
  name: string,
): LocalBinding | undefined {
  for (let i = lastStartAtMost(index.starts, offset); i >= 0; i = index.pieces[i]!.parent) {
    const piece = index.pieces[i]!;
    if (piece.start <= offset && offset <= piece.end) {
      for (const pair of piece.bindings) {
        if (pair.name === name) return pair.binding;
      }
    }
  }
  for (const param of index.params) {
    if (param.name === name) return param.binding;
  }
  return undefined;
}

/**
 * One local binding visible at `offset` inside `fn`, by name — the indexed
 * form of `collectVisibleLocals(fn, offset, analysis).get(name)` (the
 * reference walk when this function's cached index was built against a
 * different analysis).
 */
export function visibleLocalAt(
  fn: FnDecl,
  offset: number,
  name: string,
  analysis: CheckResult | undefined,
): LocalBinding | undefined {
  const index = fnScopeIndexOf(fn, analysis);
  if (index === undefined) {
    return collectVisibleLocalsWalk(fn, offset, analysis).get(name);
  }
  return visibleLocalBindingFromIndex(index, offset, name);
}

/**
 * The module's context intervals and enclosing-function table. The context
 * build walk mirrors `findAstContextWalk` branch for branch; each answer
 * site's region is its span minus the sub-spans the walk descends into first,
 * so the deepest (only) containing piece is exactly what the walk returns.
 * Every place the reference walk answers terminally — a declaration name, a
 * gate that returns regardless of what the descent below yields — claims its
 * region, and later-recorded pieces are clipped against the claims: when a
 * degenerate (error-recovery) AST makes two constructs' spans overlap, the
 * walk answers with whichever it checks first, and so does the index.
 */
function buildModuleIndex(module: Module): ModuleIndex {
  const raw: { start: number; end: number; context: AstContext }[] = [];
  const claimed: { start: number; end: number }[] = [];

  /** First part of `[start, end]` already claimed, in `at`-order. */
  const claimedAt = (start: number): number => {
    let lo = 0;
    let hi = claimed.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (claimed[mid]!.end < start) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  /** The sub-regions of `[start, end]` no earlier-recorded piece claimed. */
  const unclaimed = (start: number, end: number): { start: number; end: number }[] => {
    const out: { start: number; end: number }[] = [];
    let at = start;
    for (let i = claimedAt(start); i < claimed.length && claimed[i]!.start <= end; i++) {
      const region = claimed[i]!;
      if (region.start > at) out.push({ start: at, end: region.start - 1 });
      if (region.end >= at) at = region.end + 1;
    }
    if (at <= end) out.push({ start: at, end });
    return out.filter((piece) => piece.start <= piece.end);
  };
  const claim = (start: number, end: number): void => {
    if (start > end) return;
    let at = claimedAt(start);
    let s = start;
    let e = end;
    while (at < claimed.length && claimed[at]!.start <= e + 1) {
      s = Math.min(s, claimed[at]!.start);
      e = Math.max(e, claimed[at]!.end);
      claimed.splice(at, 1);
    }
    claimed.splice(at, 0, { start: s, end: e });
  };
  const record = (
    regions: readonly { start: number; end: number }[],
    context: AstContext,
  ): void => {
    for (const region of regions) {
      for (const piece of unclaimed(region.start, region.end)) {
        raw.push({ start: piece.start, end: piece.end, context });
        claim(piece.start, piece.end);
      }
    }
  };
  /** A gate the reference walk answers terminally: later pieces yield it. */
  const claimTerminal = (span: Span): void => {
    claim(span.start, span.end);
  };

  // A named type answers everywhere except inside a type argument that
  // answers itself (another named type, `dyn Trait`): the reference walk's
  // argument loop falls through an argument it cannot resolve (a tuple type,
  // say) and names the outer type there. A `dyn Trait` names its trait across
  // the whole span.
  const walkTypeExpr = (typeExpr: TypeExpr): void => {
    if (typeExpr.kind === "NamedType") {
      for (const arg of typeExpr.typeArgs) walkTypeExpr(arg);
      // A dotted name's member segment is its own answer when the projection
      // resolves: the region below records the head, and the member segment
      // rides as its own piece (the index keeps both answerable).
      let memberPiece: { start: number; end: number } | undefined;
      if (typeExpr.name.includes(".")) {
        const member = typeExpr.name.slice(typeExpr.name.lastIndexOf(".") + 1);
        memberPiece = { start: typeExpr.span.end - member.length, end: typeExpr.span.end };
      }
      const holes = [
        ...typeExpr.typeArgs
          .filter((arg) => arg.kind === "NamedType" || arg.kind === "DynTypeExpr")
          .map((arg) => arg.span),
        ...(memberPiece !== undefined ? [memberPiece] : []),
      ];
      record(
        regionMinusHoles(typeExpr.span.start, typeExpr.span.end, holes),
        { kind: "type", name: typeExpr.name, span: typeExpr.span },
      );
      if (memberPiece !== undefined) {
        const member = typeExpr.name.slice(typeExpr.name.lastIndexOf(".") + 1);
        record([memberPiece], {
          kind: "assocProjection",
          head: typeExpr.name.slice(0, typeExpr.name.lastIndexOf(".")),
          member,
          memberSpan: { start: memberPiece.start, end: memberPiece.end },
        });
      }
      return;
    }
    if (typeExpr.kind === "DynTypeExpr") {
      record([typeExpr.span], { kind: "type", name: typeExpr.name, span: typeExpr.span });
      return;
    }
    // A fixed-array type's associated-const length (`[f32; T.CAP]`), and the
    // element type's own positions.
    if (typeExpr.kind === "ArrayTypeExpr") {
      if (typeExpr.lengthProj !== undefined) {
        record([typeExpr.lengthProj.memberSpan], {
          kind: "assocProjection",
          head: typeExpr.lengthProj.head,
          member: typeExpr.lengthProj.member,
          memberSpan: typeExpr.lengthProj.memberSpan,
        });
      }
      walkTypeExpr(typeExpr.elem);
    }
  };

  const walkBounds = (bounds: TypeParamBound[] | undefined): void => {
    if (bounds === undefined) return;
    for (const bound of bounds) {
      for (const trait of bound.traits) {
        record([trait.nameSpan], { kind: "type", name: trait.name, span: trait.nameSpan });
        // A bound's associated-type constraints (`Iter[Item = i32]`).
        for (const constraint of trait.assoc ?? []) {
          record([constraint.nameSpan], {
            kind: "assocProjection",
            head: bound.param,
            member: constraint.name,
            memberSpan: constraint.nameSpan,
          });
        }
      }
    }
  };

  // A variant pattern's name answers except inside a field's subpattern —
  // the reference walk stops at a field whose subpattern yields nothing, and
  // the hole encodes that: no piece covers it, so the answer stays undefined.
  const walkPattern = (pattern: Pattern): void => {
    if (pattern.kind === "VariantPat") {
      for (const field of pattern.fields) walkPattern(field);
      record(
        regionMinusHoles(pattern.span.start, pattern.span.end, pattern.fields.map((field) => field.span)),
        { kind: "variantPat", pat: pattern },
      );
    }
  };

  const walkExpr = (expr: Expr): void => {
    switch (expr.kind) {
      case "ArrayLitExpr":
        // The repeat spelling's associated-const count (`[0.0; T.CAP]`): the
        // count's member segment answers like a projection. The elements
        // keep the literal answers (the walk never descended into literals).
        if (expr.repeat?.countProj !== undefined) {
          record([expr.repeat.countProj.memberSpan], {
            kind: "assocProjection",
            head: expr.repeat.countProj.head,
            member: expr.repeat.countProj.member,
            memberSpan: expr.repeat.countProj.memberSpan,
          });
        }
        return;
      case "PathExpr":
        record([expr.span], { kind: "path", expr });
        return;
      case "IdentExpr":
        // A resolved analysis's merged module rewrites every qualified use
        // (`sort.byCmp`) into one identifier carrying the qualified name —
        // the path contexts the qualified queries read are the same spelling
        // split on `.`.
        if (expr.name.includes(".")) {
          record([expr.span], {
            kind: "path",
            expr: { kind: "PathExpr", segments: expr.name.split("."), span: expr.span },
          });
        }
        return;
      case "FieldExpr":
        record([expr.fieldSpan], {
          kind: "fieldAccess",
          object: expr.object,
          field: expr.field,
          fieldSpan: expr.fieldSpan,
        });
        walkExpr(expr.object);
        return;
      case "StructLitExpr": {
        record([expr.nameSpan], { kind: "structLitName", structName: expr.name, span: expr.nameSpan });
        for (const field of expr.fields) {
          record([field.nameSpan], {
            kind: "structLitField",
            structName: expr.name,
            field: field.name,
            fieldSpan: field.nameSpan,
          });
          walkExpr(field.value);
        }
        // The `..base` expression is opaque to the context walk: the
        // reference walk answers `undefined` there, so nothing descends.
        return;
      }
      case "CallExpr":
        walkExpr(expr.callee);
        for (const arg of expr.args) walkExpr(arg);
        return;
      case "CastExpr":
        // `x as T`: the converted expression's positions keep their contexts;
        // the cast's own type is a type position.
        walkExpr(expr.expr);
        walkTypeExpr(expr.targetType);
        return;
      case "TryExpr":
        walkExpr(expr.expr);
        return;
      case "UnaryExpr":
        walkExpr(expr.operand);
        return;
      case "BinaryExpr":
        walkExpr(expr.left);
        walkExpr(expr.right);
        return;
      case "InterpStringExpr":
        for (const part of expr.parts) {
          if (part.kind === "expr") walkExpr(part.expr);
        }
        return;
      case "BlockExpr":
        walkBlock(expr);
        return;
      case "IfExpr":
        // An `if let` pattern is a context of its own, checked before the
        // matched expression; the gate answers terminally.
        if (expr.letPattern !== undefined) {
          walkPattern(expr.letPattern);
          claimTerminal(expr.letPattern.span);
        }
        walkExpr(expr.cond);
        walkBlock(expr.thenBranch);
        if (expr.elseBranch !== undefined) {
          if (expr.elseBranch.kind === "IfExpr") walkExpr(expr.elseBranch);
          else walkBlock(expr.elseBranch);
        }
        return;
      case "MatchExpr":
        walkExpr(expr.scrutinee);
        for (const arm of expr.arms) {
          // An arm gate answers terminally (pattern, then body), so a later
          // overlapping arm yields it.
          walkPattern(arm.pattern);
          walkExpr(arm.body);
          claimTerminal(arm.span);
        }
        return;
      case "LoopExpr":
        walkBlock(expr.body);
        return;
      default:
        // Closures, tuples and the rest are opaque to the context walk.
        return;
    }
  };

  const walkStmt = (stmt: Stmt): void => {
    switch (stmt.kind) {
      case "LetStmt":
        if (stmt.type !== undefined) walkTypeExpr(stmt.type);
        // The early-exit binding: its pattern is a context of its own
        // (the gate answers terminally), then the initializer; the else
        // block is the remaining position.
        if (stmt.pattern !== undefined) {
          walkPattern(stmt.pattern);
          claimTerminal(stmt.pattern.span);
          walkExpr(stmt.init);
          if (stmt.elseBlock !== undefined) walkBlock(stmt.elseBlock);
          return;
        }
        walkExpr(stmt.init);
        return;
      case "AssignStmt":
        // A field target's span and its object answer first, then the value:
        // the reference walk falls through to it for both target kinds.
        if (stmt.target.kind === "FieldTarget") {
          record([stmt.target.fieldSpan], {
            kind: "fieldAccess",
            object: stmt.target.object,
            field: stmt.target.field,
            fieldSpan: stmt.target.fieldSpan,
          });
          walkExpr(stmt.target.object);
        }
        walkExpr(stmt.value);
        return;
      case "WhileStmt":
        // A `while let` pattern is a context of its own, before the matched
        // expression; the gate answers terminally.
        if (stmt.letPattern !== undefined) {
          walkPattern(stmt.letPattern);
          claimTerminal(stmt.letPattern.span);
        }
        walkExpr(stmt.cond);
        walkBlock(stmt.body);
        return;
      case "ReturnStmt":
        if (stmt.value !== undefined) walkExpr(stmt.value);
        return;
      case "DeferStmt":
        walkStmt(stmt.stmt);
        return;
      case "ExprStmt":
        walkExpr(stmt.expr);
        return;
      default:
        // A `for` statement: the context walk does not descend into it.
        return;
    }
  };

  const walkBlock = (block: BlockExpr): void => {
    for (const stmt of block.stmts) walkStmt(stmt);
    if (block.tail !== undefined) walkExpr(block.tail);
  };

  const walkFnLike = (decl: FnDecl): void => {
    record([decl.nameSpan], { kind: "fnDecl", decl });
    walkBounds(decl.typeParamBounds);
    for (const param of decl.params) walkTypeExpr(param.type);
    if (decl.returnType !== undefined) walkTypeExpr(decl.returnType);
    walkBlock(decl.body);
  };

  const enclosingFns: { start: number; end: number; fn: FnDecl }[] = [];
  for (const item of module.items) {
    switch (item.kind) {
      case "FnDecl":
        walkFnLike(item);
        // Every path through a handled item answers terminally, so the whole
        // item's span is claimed for the index.
        claimTerminal(item.span);
        enclosingFns.push({ start: item.span.start, end: item.span.end, fn: item });
        break;
      case "StructDecl": {
        record([item.nameSpan], { kind: "structDecl", decl: item });
        walkBounds(item.typeParamBounds);
        for (const field of item.fields) {
          record([field.nameSpan], { kind: "structFieldDecl", structDecl: item, field });
          walkTypeExpr(field.type);
        }
        claimTerminal(item.span);
        break;
      }
      case "EnumDecl": {
        record([item.nameSpan], { kind: "enumDecl", decl: item });
        walkBounds(item.typeParamBounds);
        for (const variant of item.variants) {
          record([variant.nameSpan], { kind: "enumVariantDecl", enumDecl: item, variant });
          if (variant.payload !== undefined) {
            for (const payloadType of variant.payload) walkTypeExpr(payloadType);
          }
        }
        claimTerminal(item.span);
        break;
      }
      case "ImplDecl": {
        if (item.traitNameSpan !== undefined) {
          record([item.traitNameSpan], {
            kind: "type",
            name: item.traitName ?? "<error>",
            span: item.traitNameSpan,
          });
        }
        walkTypeExpr(item.targetType);
        // The associated bindings answer like their trait's member: the
        // binding's name resolves to the trait's own declaration (through
        // the impl's trait), and the bound type is a type position. An
        // unknown trait keeps the binding's own span as the anchor (the
        // checker refuses the impl; the editor still answers coherently).
        const bindingTrait =
          item.traitName !== undefined ? findTraitDecl(module, item.traitName) : undefined;
        const traitAnchor: TraitDecl = bindingTrait ?? {
          kind: "TraitDecl",
          isPub: true,
          name: item.traitName ?? "<error>",
          nameSpan: item.traitNameSpan ?? binding0Span(item),
          methods: [],
          span: item.traitNameSpan ?? binding0Span(item),
        };
        for (const binding of item.assocTypes ?? []) {
          record([binding.nameSpan], {
            kind: "assocMemberDecl",
            trait: traitAnchor,
            memberName: binding.name,
            memberNameSpan: binding.nameSpan,
            family: "type",
          });
          walkTypeExpr(binding.type);
        }
        for (const binding of item.assocConsts ?? []) {
          record([binding.nameSpan], {
            kind: "assocMemberDecl",
            trait: traitAnchor,
            memberName: binding.name,
            memberNameSpan: binding.nameSpan,
            family: "const",
          });
          walkTypeExpr(binding.type);
        }
        // The methods are function bodies like a free function's.
        for (const method of item.methods) {
          walkFnLike(method);
          claimTerminal(method.span);
          enclosingFns.push({ start: method.span.start, end: method.span.end, fn: method });
        }
        break;
      }
      case "TraitDecl": {
        // The associated members are declarations the same way a method's
        // name is: the member answers as assocMemberDecl (the identity every
        // projection resolves to), and the const's declared type is a type
        // position.
        for (const member of item.assocTypes ?? []) {
          record([member.nameSpan], {
            kind: "assocMemberDecl",
            trait: item,
            memberName: member.name,
            memberNameSpan: member.nameSpan,
            family: "type",
          });
        }
        for (const member of item.assocConsts ?? []) {
          record([member.nameSpan], {
            kind: "assocMemberDecl",
            trait: item,
            memberName: member.name,
            memberNameSpan: member.nameSpan,
            family: "const",
          });
          walkTypeExpr(member.type);
        }
        // A trait method's signature mirrors the impl case's fnDecl record,
        // bodyless: the name is the declaration a `dyn` dispatch site
        // resolves to, the parameter and return types are type positions,
        // and the whole signature claims terminally (nothing inside it is a
        // context of its own). The walk answers the same way.
        for (const method of item.methods) {
          record([method.nameSpan], { kind: "fnDecl", decl: method as unknown as FnDecl });
          for (const param of method.params) walkTypeExpr(param.type);
          if (method.returnType !== undefined) walkTypeExpr(method.returnType);
          claimTerminal(method.span);
        }
        claimTerminal(item.span);
        break;
      }
      default:
        // An unhandled item kind (a `use`, say) answers nothing and does not
        // claim: the reference walk's item loop continues past it.
        break;
    }
  }

  const contextPieces = raw
    .filter((piece) => piece.start <= piece.end)
    .sort((a, b) => a.start - b.start);
  enclosingFns.sort((a, b) => a.start - b.start);
  return {
    contextPieces,
    contextStarts: contextPieces.map((piece) => piece.start),
    enclosingFns,
    enclosingStarts: enclosingFns.map((entry) => entry.start),
  };
}

/** A binding-less impl's anchor fallback: the impl header's own span. */
function binding0Span(item: ImplDecl): Span {
  return item.targetType.span;
}

/** The per-analysis index cache: a module object is fresh per analysis. */
const moduleIndexes = new WeakMap<Module, ModuleIndex>();

/** The per-function scope cache; a function object is fresh per analysis. */
const fnScopeIndexes = new WeakMap<FnDecl, FnScopeIndex>();

/** The index for `module`, built on first use, shared by every query after. */
export function moduleIndexOf(module: Module): ModuleIndex {
  let index = moduleIndexes.get(module);
  if (index === undefined) {
    index = buildModuleIndex(module);
    moduleIndexes.set(module, index);
  }
  return index;
}

/**
 * The scope index for `fn`, built on first use. Returns undefined when the
 * cached index was built against a different analysis — its binding values
 * (types, mutability) would be stale, so the caller answers from the walk.
 */
function fnScopeIndexOf(
  fn: FnDecl,
  analysis: CheckResult | undefined,
): FnScopeIndex | undefined {
  const cached = fnScopeIndexes.get(fn);
  if (cached !== undefined) {
    return cached.analysis === analysis ? cached : undefined;
  }
  const index = scopeIndexForFn(fn, analysis);
  fnScopeIndexes.set(fn, index);
  return index;
}

/** The enclosing function of `offset`, from the module index (or the walk). */
export function findEnclosingFn(module: Module, offset: number): FnDecl | undefined {
  const index = moduleIndexOf(module);
  const at = lastStartAtMost(index.enclosingStarts, offset);
  if (at < 0) return undefined;
  const entry = index.enclosingFns[at]!;
  return entry.start <= offset && offset <= entry.end ? entry.fn : undefined;
}

/**
 * What the AST node at `offset` is, from the module index: the context site
 * whose interval contains the offset. The sites are pairwise disjoint, so one
 * binary search plus one containment check answers.
 */
export function findAstContext(module: Module, offset: number): AstContext | undefined {
  const index = moduleIndexOf(module);
  const at = lastStartAtMost(index.contextStarts, offset);
  if (at < 0) return undefined;
  const piece = index.contextPieces[at]!;
  return piece.start <= offset && offset <= piece.end ? piece.context : undefined;
}

/**
 * Every local binding visible at `offset` inside `fn`: its parameters, then
 * the `let`s, pattern bindings and loop variables of the blocks that contain
 * the position, with the checker's resolved types where available — answered
 * from the visibility-interval index (the reference walk when this function's
 * cached index was built against a different analysis).
 */
export function collectVisibleLocals(
  fn: FnDecl,
  offset: number,
  analysis: CheckResult | undefined,
): Map<string, LocalBinding> {
  const index = fnScopeIndexOf(fn, analysis);
  if (index === undefined) {
    return collectVisibleLocalsWalk(fn, offset, analysis);
  }
  return visibleLocalsFromIndex(index, offset);
}

export function resolveStructDefByName(
  doc: AnalysisDoc,
  name: string,
): StructDef | undefined {
  const looked = lookupType(doc, name);
  if (looked !== undefined && looked.kind === "struct") {
    return looked.def;
  }
  return undefined;
}

export function resolveEnumDefByName(
  doc: AnalysisDoc,
  name: string,
): EnumDef | undefined {
  const looked = lookupType(doc, name);
  if (looked !== undefined && looked.kind === "enum") {
    return looked.def;
  }
  return undefined;
}

/**
 * The checker's type table under a (possibly qualified, possibly
 * instantiated) type name: the document's own check first, then the merged
 * project tables an imported module's items live in (`fmt.Spec`).
 */
export function lookupType(
  doc: AnalysisDoc,
  name: string,
): { kind: "struct"; def: StructDef } | { kind: "enum"; def: EnumDef } | undefined {
  const own = doc.analysis?.ctx.lookup(name);
  if (own !== undefined && own.kind === "struct") return { kind: "struct", def: own.def };
  if (own !== undefined && own.kind === "enum") return { kind: "enum", def: own.def };
  const project = doc.project?.ctx.lookup(name);
  if (project !== undefined && project.kind === "struct") return { kind: "struct", def: project.def };
  if (project !== undefined && project.kind === "enum") return { kind: "enum", def: project.def };
  return undefined;
}

/**
 * The innermost AST node of one of `kinds` whose span contains `offset`
 * (boundaries inclusive), or undefined. A reflective walk, because the
 * position queries this serves — a struct literal's braces mid-edit, an
 * enum constructor call's callee — ask for node shapes the context walk
 * does not name.
 */
export function innermostAstNode(
  module: Module,
  offset: number,
  kinds: ReadonlySet<string>,
): Record<string, unknown> | undefined {
  let best: { span: Span; node: Record<string, unknown> } | undefined;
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
    const span = node.span as Span | undefined;
    if (
      span !== undefined &&
      spanContainsInclusive(span, offset) &&
      kinds.has(node.kind) &&
      (best === undefined || span.end - span.start <= best.span.end - best.span.start)
    ) {
      best = { span, node };
    }
    for (const child of Object.values(node)) visit(child);
  };
  visit(module.items);
  return best?.node;
}
