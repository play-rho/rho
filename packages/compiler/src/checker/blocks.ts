// The type checker, blocks, if and if-let expressions and the bare-None retyping.

import { BlockExpr, DeferStmt, DestructurePattern, Expr, IdentExpr, IfExpr, PathExpr } from "../ast.js";
import { Span } from "../span.js";
import { EnumType, RhoType, isSlice, typeName, typesEqual } from "../types.js";
import { CaptureRecorder, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { isMatchableScrutinee, patternIsIrrefutable } from "./coverage.js";
import { blockDiverges, exprDiverges } from "./diverges.js";

export function WithBlocks<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  checkBlock(block: BlockExpr, expected: RhoType | undefined, context = "block value"): RhoType {
    this.pushScope();
    let resultType: RhoType = this.ctx.unit;
    // The block is a frame for the dropped-bindings context as well: a failed
    // destructuring `let` inside it installs the context for the rest of the
    // block — exactly the scope its bindings would have lived in, tail
    // expression included — and the frame hands back whatever the enclosing
    // construct had installed when the block ends. A use after the block is
    // outside the causal scope (the binding would be out of scope even had
    // the `let` succeeded), so it keeps the plain message.
    const savedLoose = this.loosePatternBindings;

    let dead = false;
    // The unreachable suffix checks against a COPY of the flow at the point
    // control left: its reads see exactly what the live path saw (no
    // spurious unassigned errors), and its assignments land in the copy,
    // never in the live state a branch join reads.
    let deadFlow: Set<number> | undefined;
    // A deferred assignment names its target when the `defer` runs, but the
    // write lands at the block's exits — after any later statement of this
    // block has lowered. A binding declared LATER in the same block would
    // shadow the target exactly there: the replayed write would land in the
    // shadow and vanish with it. Refuse the shadowing binding and name both
    // spellings out.
    const deferWrittenNames = new Map<string, Span>();
    // Same law for a deferred CALL through a name: the replay resolves the
    // callee value when it fires, so a later shadow would hand the exits a
    // different function than the one the `defer` checked. The maps carry
    // the refusal's own wording, so the report names what the shadow would
    // intercept.
    const deferCalleeNames = new Map<string, Span>();
    const shadowRefusal = (name: string, span: Span): void => {
      const written = deferWrittenNames.get(name);
      const isWrite = written !== undefined;
      this.error(
        isWrite
          ? `this binding shadows '${name}', which a deferred assignment in this block writes — the defer's write lands at the block's exits, where this shadow would swallow it`
          : `this binding shadows '${name}', which a deferred call in this block calls through — the exits would replay it against this shadow, not the function the defer checked`,
        span,
        "E0208",
        {
          help: "rename one of the two, or move the `defer` after this binding so the action names the binding it means",
        },
      );
    };
    for (const stmt of block.stmts) {
      if (stmt.kind === "DeferStmt") {
        if (stmt.stmt.kind === "AssignStmt" && stmt.stmt.target.kind === "VarTarget") {
          deferWrittenNames.set(stmt.stmt.target.name, stmt.stmt.target.span);
        }
        if (stmt.stmt.kind === "ExprStmt" && stmt.stmt.expr.kind === "CallExpr") {
          const callee = stmt.stmt.expr.callee;
          const root =
            callee.kind === "IdentExpr"
              ? callee.name
              : callee.kind === "PathExpr"
                ? callee.segments[0]
                : undefined;
          if (root !== undefined) deferCalleeNames.set(root, stmt.stmt.span);
        }
      }
      if (stmt.kind === "LetStmt") {
        if (
          stmt.destructure === undefined &&
          stmt.pattern === undefined &&
          (deferWrittenNames.has(stmt.name) || deferCalleeNames.has(stmt.name))
        ) {
          shadowRefusal(stmt.name, stmt.nameSpan);
        }
        if (stmt.destructure !== undefined) {
          const names: string[] = [];
          const collect = (pat: DestructurePattern): void => {
            for (const elem of pat.elems) {
              if (elem.kind === "name") names.push(elem.name);
              else collect(elem.pattern);
            }
          };
          collect(stmt.destructure);
          for (const name of names) {
            if (deferWrittenNames.has(name) || deferCalleeNames.has(name)) {
              shadowRefusal(name, stmt.nameSpan);
            }
          }
        }
        // The early-exit binding: the pattern's names shadow the same way —
        // a defer above may not be re-bound by the unwrap.
        if (stmt.pattern !== undefined) {
          const names = new Set<string>();
          this.rawPatternNames(stmt.pattern, names);
          for (const name of names) {
            if (deferWrittenNames.has(name) || deferCalleeNames.has(name)) {
              shadowRefusal(name, stmt.nameSpan);
            }
          }
        }
      }
      if (dead) {
        if (deadFlow === undefined) deadFlow = new Set(this.assignedFlow);
        const live = this.assignedFlow;
        this.assignedFlow = deadFlow;
        this.checkStmt(stmt);
        deadFlow = this.assignedFlow;
        this.assignedFlow = live;
        continue;
      }
      this.checkStmt(stmt);
      if (this.stmtDiverges(stmt)) dead = true;
    }

    if (block.tail !== undefined) {
      // The tail IS the block's value (a function's implicit return among
      // the rest), so the slot law applies: a tail whose type widens into
      // `expected` records the widening, and the block ANSWERS the expected
      // type — every enclosing check then sees the wider width and the
      // widening never stacks (an if arm's tail widened to the branch's
      // expected type leaves the if itself exactly typed).
      if (dead) {
        if (deadFlow === undefined) deadFlow = new Set(this.assignedFlow);
        const live = this.assignedFlow;
        this.assignedFlow = deadFlow;
        resultType = this.checkExpr(block.tail, expected);
        this.assignedFlow = live;
      } else {
        resultType = this.checkExpr(block.tail, expected);
      }
      if (expected !== undefined && resultType.kind !== "error") {
        const unified = this.unify(resultType, expected, block.tail.span, context, block.tail);
        // A widening (or exact) answer re-types the block; a refusal keeps
        // the raw type so the caller's own diagnostics (the discarded-if
        // warning among them) still see the written value's type.
        if (unified.kind !== "error") resultType = unified;
      }
      // The function body's tail IS a return: the slice-return law
      // runs here exactly as at a `return` statement. Only a slice-returning
      // FUNCTION's body carries the law's seat (`fnCtx.sliceReturn`), so a
      // closure's tail never reaches it.
      if (
        context === "function body" &&
        expected !== undefined &&
        resultType.kind !== "error" &&
        isSlice(expected)
      ) {
        this.enforceSliceReturnLaw(block.tail, block.tail.span);
      }
    } else if (blockDiverges(block)) {
      resultType = expected ?? this.ctx.unit;
    } else if (expected !== undefined && !typesEqual(this.ctx.unit, expected)) {
      // Block without a tail has unit type; leave unification to the caller context.
      resultType = this.ctx.unit;
    }

    this.popScope();
    this.loosePatternBindings = savedLoose;
    return resultType;
  }

  checkIfExpr(expr: IfExpr, expected: RhoType | undefined): RhoType {
    if (expr.letPattern !== undefined) {
      return this.checkIfLetExpr(expr, expected);
    }
    const condType = this.checkExpr(expr.cond, this.ctx.bool);
    this.unify(condType, this.ctx.bool, expr.cond.span, "if condition");

    let branchExpected = expected;
    if (expr.elseBranch === undefined) {
      // if without else evaluates to unit
      const flowBefore = new Set(this.assignedFlow);
      const thenType = this.checkBlock(expr.thenBranch, this.ctx.unit, "then branch");
      if (thenType.kind !== "error" && !typesEqual(thenType, this.ctx.unit)) {
        if (!this.ifDiscardWarned.has(expr.thenBranch.span.start)) {
          this.ifDiscardWarned.add(expr.thenBranch.span.start);
          this.warning(
            "value of 'if' expression without 'else' is discarded",
            expr.thenBranch.span,
          );
        }
      }
      // Definite assignment: only the condition-false path leaves this
      // construct, and it never ran the branch — the branch's assignments
      // stay inside it.
      this.assignedFlow = flowBefore;
      return this.ctx.unit;
    }

    // Definite assignment: the join of an if/else keeps a binding only when
    // BOTH non-diverging paths assigned it; a branch that always transfers
    // control (return/break/continue) contributes vacuous truth — control
    // never reaches the join from it.
    const flowBefore = new Set(this.assignedFlow);
    let thenType = this.checkBlock(expr.thenBranch, branchExpected, "then branch");
    const thenDiv = blockDiverges(expr.thenBranch);
    const thenFlow = this.assignedFlow;
    this.assignedFlow = flowBefore;
    let elseType: RhoType;
    if (expr.elseBranch.kind === "IfExpr") {
      elseType = this.checkIfExpr(expr.elseBranch, branchExpected);
    } else {
      elseType = this.checkBlock(expr.elseBranch, branchExpected, "else branch");
    }
    // The chain's own divergence uses the same static rule the dead-code
    // logic and the lowerer use (exprDiverges handles the else-if chain).
    const elseDiv = exprDiverges(expr.elseBranch);
    this.joinAssignedFlow(thenFlow, thenDiv, elseDiv);

    if (thenType.kind === "error" || elseType.kind === "error") {
      return thenType.kind === "error" ? thenType : elseType;
    }
    // A branch that provably diverges has no observable value: the join's
    // type is the other branch's. This is what lets an early-exit branch
    // (`return 9;`) sit beside a value-carrying branch without forcing the
    // expression's type to unit — the same never-observed law the match
    // arm join applies.
    if (thenDiv) {
      return this.refuseSliceValueEscape(expr, elseType, expr.span, "if/else");
    }
    if (elseDiv) {
      return this.refuseSliceValueEscape(expr, thenType, expr.span, "if/else");
    }
    // The branch join's empty-literal law (the match-arm join's sibling): a
    // bare `None` in a branch's value position took the default
    // instantiation (`Option[i32]`) only because no expected type reached it;
    // when the sibling branch names a different Option instantiation, THAT
    // type is the fixed one and the literal re-anchors onto it instead of
    // failing the join. With both sides bare, or no Option sibling to
    // anchor to, the default stands — diagnostic included, unchanged.
    if (!typesEqual(thenType, elseType)) {
      const thenNone = this.bareOptionNoneValue(expr.thenBranch);
      const elseNone =
        expr.elseBranch !== undefined && expr.elseBranch.kind === "BlockExpr"
          ? this.bareOptionNoneValue(expr.elseBranch)
          : undefined;
      if (
        thenNone !== undefined &&
        elseNone === undefined &&
        this.isBuiltinOptionType(thenType) &&
        this.isBuiltinOptionType(elseType)
      ) {
        this.retypeBareNone(thenNone, expr.thenBranch, elseType);
        thenType = elseType;
      } else if (
        elseNone !== undefined &&
        this.isBuiltinOptionType(thenType) &&
        this.isBuiltinOptionType(elseType)
      ) {
        this.retypeBareNone(elseNone, expr.elseBranch as BlockExpr, thenType);
        elseType = thenType;
      }
    }
    if (typesEqual(thenType, elseType)) {
      // The join value crossing its arms: a slice-typed value rooted at an
      // arm's own binding escapes the arm — the block ends when the
      // expression ends, and the view would borrow a dropped region (E0222,
      // the slice-value escape law).
      return this.refuseSliceValueEscape(expr, thenType, expr.span, "if/else");
    }
    this.error(
      `incompatible 'if' branch types: '${typeName(thenType)}' and '${typeName(elseType)}'`,
      expr.span,
    );
    return { kind: "error" };
  }

  /**
   * Write the if/else branch join into `assignedFlow`. `elseFlow` is the
   * state the else side just left in `assignedFlow`; a diverging side
   * contributes vacuous truth (only the other path reaches the join), and
   * when neither diverges the join is the intersection.
   */
  joinAssignedFlow(thenFlow: Set<number>, thenDiv: boolean, elseDiv: boolean): void {
    const elseFlow = this.assignedFlow;
    if (thenDiv) {
      this.assignedFlow = elseFlow;
      return;
    }
    if (elseDiv) {
      this.assignedFlow = thenFlow;
      return;
    }
    const merged = new Set<number>();
    const [small, large] =
      thenFlow.size <= elseFlow.size ? [thenFlow, elseFlow] : [elseFlow, thenFlow];
    for (const id of small) {
      if (large.has(id)) merged.add(id);
    }
    this.assignedFlow = merged;
  }

  /**
   * `if let PATTERN = EXPR { ... } else { ... }` — the two-arm match spelled
   * flat. The pattern must be REFUTABLE (an irrefutable one makes the else
   * dead, and a plain `let` is the honest spelling), its bindings live in the
   * then-branch only, and everything else follows the plain `if` laws: the
   * construct is an expression over the branch values, `else if` chains
   * recurse (each link may carry its own `if let`), and the definite-assignment
   * join is the intersection of the two paths.
   *
   * The lowerer replays this as a two-arm match through the ordinary match
   * machinery, so the resolved pattern goes into `patternInfo` exactly as a
   * match arm's does.
   */
  checkIfLetExpr(expr: IfExpr, expected: RhoType | undefined): RhoType {
    const pattern = expr.letPattern!;
    const scrutineeType = this.checkExpr(expr.cond, undefined);
    let sawPatternError = false;
    // Why the pattern's bindings may have been dropped, when they were: the
    // message `checkIdentExpr` attaches to a downstream undefined variable
    // names this cause. Undefined when the scrutinee and pattern both stand.
    let droppedReason: string | undefined;
    if (scrutineeType.kind === "error") {
      // The scrutinee already failed; resolve the pattern loosely so the
      // branches still check.
      this.patternInfo.set(pattern, this.resolvePattern(pattern, scrutineeType, false));
      sawPatternError = true;
      droppedReason = "the 'if let' scrutinee failed to check";
    } else if (!isMatchableScrutinee(scrutineeType)) {
      this.error(
        `'if let' scrutinee must be an enum, a struct or a matchable primitive type, found '${typeName(scrutineeType)}'`,
        expr.cond.span,
        "E0216",
      );
      this.patternInfo.set(pattern, this.resolvePattern(pattern, scrutineeType, false));
      sawPatternError = true;
      droppedReason = "the 'if let' scrutinee's type is not matchable";
    } else {
      const before = this.diagnostics.length;
      const resolved = this.resolvePattern(pattern, scrutineeType, false);
      this.patternInfo.set(pattern, resolved);
      if (this.diagnostics.length > before) {
        sawPatternError = true;
        droppedReason = "this pattern failed to resolve";
      } else if (patternIsIrrefutable(resolved, scrutineeType)) {
        this.error(
          `'if let' pattern is irrefutable: it matches every value of '${typeName(scrutineeType)}', so the 'else' branch can never run; bind with 'let' instead`,
          pattern.span,
          "E0216",
        );
      }
    }

    // Bindings the written pattern names, for the dropped-bindings context:
    // set only when the resolution answered a wildcard (nothing was bound)
    // while the pattern itself binds names — the uses of those names in the
    // then-branch are derivative of `droppedReason`, not independent mistakes.
    const droppedNames = new Set<string>();
    this.rawPatternNames(pattern, droppedNames);
    const resolvedInfo = this.patternInfo.get(pattern)!;
    const dropsBindings =
      droppedReason !== undefined && resolvedInfo.kind === "wildcard" && droppedNames.size > 0;

    let branchExpected = expected;
    if (expr.elseBranch === undefined) {
      const flowBefore = new Set(this.assignedFlow);
      const savedLoose = this.loosePatternBindings;
      if (dropsBindings) {
        this.loosePatternBindings = {
          names: droppedNames,
          reason: droppedReason!,
          binding: "the pattern",
          span: pattern.span,
        };
      }
      this.pushScope();
      this.declarePatternBindings(this.patternInfo.get(pattern)!, pattern.span);
      const thenType = this.checkBlock(expr.thenBranch, this.ctx.unit, "then branch");
      this.popScope();
      this.loosePatternBindings = savedLoose;
      if (thenType.kind !== "error" && !typesEqual(thenType, this.ctx.unit)) {
        if (!this.ifDiscardWarned.has(expr.thenBranch.span.start)) {
          this.ifDiscardWarned.add(expr.thenBranch.span.start);
          this.warning(
            "value of 'if' expression without 'else' is discarded",
            expr.thenBranch.span,
          );
        }
      }
      this.assignedFlow = flowBefore;
      return this.ctx.unit;
    }

    const flowBefore = new Set(this.assignedFlow);
    const savedLoose = this.loosePatternBindings;
    if (dropsBindings) {
      this.loosePatternBindings = {
        names: droppedNames,
        reason: droppedReason!,
        binding: "the pattern",
        span: pattern.span,
      };
    }
    this.pushScope();
    this.assignedFlow = new Set(flowBefore);
    this.declarePatternBindings(this.patternInfo.get(pattern)!, pattern.span);
    let thenType = this.checkBlock(expr.thenBranch, branchExpected, "then branch");
    this.popScope();
    this.loosePatternBindings = savedLoose;
    const thenDiv = blockDiverges(expr.thenBranch);
    const thenFlow = sawPatternError ? new Set(flowBefore) : this.assignedFlow;
    this.assignedFlow = flowBefore;
    let elseType: RhoType;
    if (expr.elseBranch.kind === "IfExpr") {
      elseType = this.checkIfExpr(expr.elseBranch, branchExpected);
    } else {
      elseType = this.checkBlock(expr.elseBranch, branchExpected, "else branch");
    }
    const elseDiv = exprDiverges(expr.elseBranch);
    this.joinAssignedFlow(thenFlow, thenDiv, elseDiv);

    if (thenType.kind === "error" || elseType.kind === "error") {
      return thenType.kind === "error" ? thenType : elseType;
    }
    // The same never-observed law the plain if/else join applies: a branch
    // that provably diverges contributes no value type.
    if (thenDiv) {
      return this.refuseSliceValueEscape(expr, elseType, expr.span, "if/else");
    }
    if (elseDiv) {
      return this.refuseSliceValueEscape(expr, thenType, expr.span, "if/else");
    }
    // The branch join's empty-literal law (the match-arm join's sibling): a
    // bare `None` in a branch's value position took the default
    // instantiation (`Option[i32]`) only because no expected type reached it;
    // when the sibling branch names a different Option instantiation, THAT
    // type is the fixed one and the literal re-anchors onto it instead of
    // failing the join. With both sides bare, or no Option sibling to
    // anchor to, the default stands — diagnostic included, unchanged.
    if (!typesEqual(thenType, elseType)) {
      const thenNone = this.bareOptionNoneValue(expr.thenBranch);
      const elseNone =
        expr.elseBranch !== undefined && expr.elseBranch.kind === "BlockExpr"
          ? this.bareOptionNoneValue(expr.elseBranch)
          : undefined;
      if (
        thenNone !== undefined &&
        elseNone === undefined &&
        this.isBuiltinOptionType(thenType) &&
        this.isBuiltinOptionType(elseType)
      ) {
        this.retypeBareNone(thenNone, expr.thenBranch, elseType);
        thenType = elseType;
      } else if (
        elseNone !== undefined &&
        this.isBuiltinOptionType(thenType) &&
        this.isBuiltinOptionType(elseType)
      ) {
        this.retypeBareNone(elseNone, expr.elseBranch as BlockExpr, thenType);
        elseType = thenType;
      }
    }
    if (typesEqual(thenType, elseType)) {
      // The join value crossing its arms: a slice-typed value rooted at an
      // arm's own binding escapes the arm — the block ends when the
      // expression ends, and the view would borrow a dropped region (E0222,
      // the slice-value escape law).
      return this.refuseSliceValueEscape(expr, thenType, expr.span, "if/else");
    }
    this.error(
      `incompatible 'if' branch types: '${typeName(thenType)}' and '${typeName(elseType)}'`,
      expr.span,
    );
    return { kind: "error" };
  }

  /**
   * The bare empty-variant literal spellings the checker defaults: `None` and
   * `Option.None` name the built-in Option's zero-payload variant. A branch's
   * value can ride a block, so a value-carrying block whose tail is the bare
   * literal counts too. Returns the literal node, or undefined when the
   * expression is anything else — anything carrying its own payload or whose
   * type was fixed by its own construct.
   */
  bareOptionNoneValue(expr: Expr): PathExpr | IdentExpr | undefined {
    if (expr.kind === "IdentExpr" && expr.name === "None") return expr;
    if (
      expr.kind === "PathExpr" &&
      expr.segments.length === 2 &&
      expr.segments[0] === "Option" &&
      expr.segments[1] === "None"
    ) {
      return expr;
    }
    if (expr.kind === "BlockExpr" && expr.tail !== undefined) {
      return this.bareOptionNoneValue(expr.tail);
    }
    return undefined;
  }

  /** The built-in generic Option instantiations — the only enums the bare `None` literals default over. */
  isBuiltinOptionType(t: RhoType): t is EnumType {
    return t.kind === "enum" && t.def.genericBase === "Option";
  }

  /**
   * Re-anchor a defaulted bare `None` literal (and the branch value wrapping
   * it) onto the Option instantiation a sibling branch fixed: the literal's
   * constructor allocates that layout from here on, and the recorded node
   * types follow so lowering and RC see one consistent type. The literal is
   * zero-payload, so no subexpression needs re-checking — only these map
   * entries move.
   */
  retypeBareNone(noneNode: PathExpr | IdentExpr, valueNode: Expr, fixed: EnumType): void {
    this.enumCtors.set(noneNode, { def: fixed.def, variantIndex: 1, payloadTypes: [] });
    this.typeOf.set(noneNode, fixed);
    if (valueNode !== (noneNode as Expr)) this.typeOf.set(valueNode, fixed);
  }

};
}
