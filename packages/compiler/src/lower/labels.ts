// The lowering pass, labeled loops: flag locals, escape scans, guards, body-end exits.

import {
  BlockExpr,
  BreakStmt,
  ContinueStmt,
  Expr,
  ForStmt,
  LoopExpr,
  Stmt,
  WhileStmt,
} from "../ast.js";
import { IrInstr, IrLocal } from "../ir.js";
import { BOOL_TYPE, LabeledJumpSite, LoopCtx } from "./shared.js";
import type { LowererCtor } from "./core.js";

export function WithLabels<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {

  // ------------------------------------------------------------------
  // Labeled loops: flag locals, escape scans, guards and body-end exits
  // ------------------------------------------------------------------

  /**
   * The escape flags a single statement may leave set when it completes: the
   * flag of every labeled jump inside it whose target loop encloses this
   * region. Jumps whose target lies inside the statement are consumed at that
   * inner loop's own body end and do not concern this region; plain jumps
   * (target is the site's innermost loop) branch exactly and set no flag.
   */
  escapeFlagsOf(stmt: Stmt, ownerLoop: WhileStmt | LoopExpr | ForStmt | undefined): IrLocal[] {
    const scan = this.scanLabeledJumps([stmt], undefined, ownerLoop);
    const flags = new Set<IrLocal>();
    for (const site of scan.sites) {
      if (site.plain) continue;
      if (scan.loopsSeen.has(site.target)) continue;
      const label = site.target.label;
      if (label === undefined) continue;
      const flag = this.labelFlagOf(label, site.isContinue);
      if (flag !== undefined) flags.add(flag);
    }
    return [...flags];
  }

  /**
   * Collect every labeled jump in a statement list. `loopsSeen` records the
   * loop statements the walk descended into, so a caller can tell whether a
   * jump's target lies inside the scanned subtree (its flag is consumed there)
   * or above it (the flag escapes the subtree). The walk stops at closure
   * bodies — labels never reach across a closure boundary, the checker
   * already rejects those — and skips loop conditions and for-iterables,
   * where the checker rejects every jump form.
   */
  scanLabeledJumps(
    stmts: Stmt[],
    tail: Expr | undefined,
    ownerLoop: WhileStmt | LoopExpr | ForStmt | undefined,
  ): { sites: LabeledJumpSite[]; loopsSeen: Set<WhileStmt | LoopExpr | ForStmt> } {
    const sites: LabeledJumpSite[] = [];
    const loopsSeen = new Set<WhileStmt | LoopExpr | ForStmt>();
    const chain: (WhileStmt | LoopExpr | ForStmt)[] = [];

    const visitExpr = (expr: Expr): void => {
      switch (expr.kind) {
        case "BlockExpr":
          this.scanBlockInto(expr, visitStmt, visitExpr);
          break;
        case "LoopExpr":
          // The loop EXPRESSION is a loop the walk descends into: its body
          // may hold labeled jumps targeting it (its own consumption) or an
          // enclosing loop (the flags escape this subtree).
          loopsSeen.add(expr);
          chain.push(expr);
          this.scanBlockInto(expr.body, visitStmt, visitExpr);
          chain.pop();
          break;
        case "IfExpr":
          visitExpr(expr.cond);
          this.scanBlockInto(expr.thenBranch, visitStmt, visitExpr);
          if (expr.elseBranch !== undefined) {
            if (expr.elseBranch.kind === "IfExpr") {
              visitExpr(expr.elseBranch);
            } else {
              this.scanBlockInto(expr.elseBranch, visitStmt, visitExpr);
            }
          }
          break;
        case "MatchExpr":
          visitExpr(expr.scrutinee);
          for (const arm of expr.arms) {
            if (arm.guard !== undefined) visitExpr(arm.guard);
            visitExpr(arm.body);
          }
          break;
        case "ClosureExpr":
          break; // another function: its labels are checked separately
        case "CallExpr":
          visitExpr(expr.callee);
          for (const arg of expr.args) visitExpr(arg);
          break;
        case "UnaryExpr":
          visitExpr(expr.operand);
          break;
        case "BinaryExpr":
          visitExpr(expr.left);
          visitExpr(expr.right);
          break;
        case "FieldExpr":
          visitExpr(expr.object);
          break;
        case "IndexExpr":
          visitExpr(expr.object);
          for (const idx of expr.indices) visitExpr(idx);
          break;
        case "SliceExpr":
          visitExpr(expr.object);
          if (expr.start !== undefined) visitExpr(expr.start);
          if (expr.end !== undefined) visitExpr(expr.end);
          break;
        case "RangeExpr":
          if (expr.start !== undefined) visitExpr(expr.start);
          if (expr.end !== undefined) visitExpr(expr.end);
          break;
        case "TryExpr":
          visitExpr(expr.expr);
          break;
        case "CastExpr":
          visitExpr(expr.expr);
          break;
        case "StructLitExpr":
          for (const field of expr.fields) visitExpr(field.value);
          if (expr.base !== undefined) visitExpr(expr.base);
          break;
        case "TupleExpr":
          for (const elem of expr.elems) visitExpr(elem);
          break;
        case "ArrayLitExpr":
        case "SetLitExpr":
          for (const elem of expr.elems) visitExpr(elem);
          break;
        case "MapLitExpr":
          for (const entry of expr.entries) {
            visitExpr(entry.key);
            visitExpr(entry.value);
          }
          break;
        case "InterpStringExpr":
          for (const part of expr.parts) {
            if (part.kind === "expr") visitExpr(part.expr);
          }
          break;
        default:
          break;
      }
    };

    const visitStmt = (stmt: Stmt): void => {
      switch (stmt.kind) {
        case "WhileStmt":
        case "ForStmt": {
          loopsSeen.add(stmt);
          chain.push(stmt);
          this.scanBlockInto(stmt.body, visitStmt, visitExpr);
          chain.pop();
          break;
        }
        case "BreakStmt":
        case "ContinueStmt": {
          if (stmt.label === undefined) break;
          const target = this.check.labelTargets.get(stmt);
          if (target === undefined) break; // checker reported; lower best-effort
          const innermost = chain.length > 0 ? chain[chain.length - 1]! : ownerLoop;
          sites.push({
            stmt,
            isContinue: stmt.kind === "ContinueStmt",
            target,
            plain: target === innermost,
          });
          break;
        }
        case "LetStmt":
          visitExpr(stmt.init);
          // A `let ... else` block is real code: a labeled jump inside it
          // escapes this region the same way any statement's would.
          if (stmt.elseBlock !== undefined) {
            this.scanBlockInto(stmt.elseBlock, visitStmt, visitExpr);
          }
          break;
        case "AssignStmt":
          if (stmt.target.kind !== "VarTarget") visitExpr(stmt.target.object);
          if (stmt.target.kind === "IndexTarget") {
            for (const idx of stmt.target.indices) visitExpr(idx);
          }
          visitExpr(stmt.value);
          break;
        case "ExprStmt":
          visitExpr(stmt.expr);
          break;
        case "ReturnStmt":
          if (stmt.value !== undefined) visitExpr(stmt.value);
          break;
        case "DeferStmt":
          // The deferred action's operands evaluate when the `defer` runs, so
          // a loop expression inside them can jump out of the capture the
          // same way an ordinary statement's expressions can — the walk sees
          // them exactly there.
          visitStmt(stmt.stmt);
          break;
      }
    };

    for (const stmt of stmts) visitStmt(stmt);
    if (tail !== undefined) visitExpr(tail);
    return { sites, loopsSeen };
  }

  scanBlockInto(
    block: BlockExpr,
    visitStmt: (s: Stmt) => void,
    visitExpr: (e: Expr) => void,
  ): void {
    for (const stmt of block.stmts) visitStmt(stmt);
    if (block.tail !== undefined) visitExpr(block.tail);
  }

  /**
   * Allocate the flag locals a labeled loop's inner jumps set, registered for
   * the body's lowering and removed afterwards. Called with the loop-level
   * scan of its body, so only kinds actually used get a local.
   */
  registerLabelFlags(stmt: WhileStmt | LoopExpr | ForStmt, sites: LabeledJumpSite[]): void {
    if (stmt.label === undefined) return;
    let entry = this.labelFlags.get(stmt.label);
    for (const site of sites) {
      if (site.target !== stmt) continue;
      if (entry === undefined) {
        entry = {};
        this.labelFlags.set(stmt.label, entry);
      }
      if (site.isContinue) {
        if (entry.cont === undefined) entry.cont = this.newTemp(BOOL_TYPE, `contFlag.${stmt.label}`);
      } else {
        if (entry.brk === undefined) entry.brk = this.newTemp(BOOL_TYPE, `brkFlag.${stmt.label}`);
      }
    }
  }

  unregisterLabelFlags(stmt: WhileStmt | LoopExpr | ForStmt): void {
    if (stmt.label !== undefined) this.labelFlags.delete(stmt.label);
  }

  /**
   * The loop a labeled `break`/`continue` names, with the contexts the jump
   * rides: the innermost loop's context, the named target (undefined for a
   * plain jump or one the checker refused — lowering goes best-effort), and
   * the target's own context (the innermost's when no frame answers — the
   * defers walk and the valued break's result local read it).
   */
  labeledJumpTargetOf(stmt: BreakStmt | ContinueStmt): {
    ctx: LoopCtx | undefined;
    targetCtx: LoopCtx | undefined;
    target: WhileStmt | LoopExpr | ForStmt | undefined;
  } {
    const ctx = this.loopStack[this.loopStack.length - 1];
    let targetCtx = ctx;
    let target: WhileStmt | LoopExpr | ForStmt | undefined;
    if (stmt.label !== undefined) {
      target = this.check.labelTargets.get(stmt);
      if (target !== undefined) {
        targetCtx = this.loopStack.find((c) => c.node === target) ?? ctx;
      }
    }
    return { ctx, targetCtx, target };
  }

  /** The escape flag one labeled jump sets: the continue flag for a
   * `continue`, the break flag otherwise; undefined when the target loop
   * lowered without needing the flag. */
  labelFlagOf(label: string, isContinue: boolean): IrLocal | undefined {
    const entry = this.labelFlags.get(label);
    return isContinue ? entry?.cont : entry?.brk;
  }

  /**
   * A labeled jump that crosses at least one loop boundary: set the named
   * loop's escape flag — the branch itself only exits the innermost loop,
   * and the enclosing body-end checks and region guards carry the exit the
   * rest of the way up. Answers whether the jump crossed: a plain jump
   * answers false and sets nothing, and so does a label the checker refused.
   */
  labeledJumpCrosses(
    stmt: BreakStmt | ContinueStmt,
    ctx: LoopCtx | undefined,
    target: WhileStmt | LoopExpr | ForStmt | undefined,
  ): boolean {
    if (stmt.label === undefined) return false;
    if (target === undefined) return false;
    if (ctx === undefined || ctx.node === target) return false;
    const flag = this.labelFlagOf(stmt.label, stmt.kind === "ContinueStmt");
    if (flag !== undefined) this.emitFlagSet(flag);
    return true;
  }

  /** Store 1 into an escape flag: a labeled jump is in flight. */
  emitFlagSet(flag: IrLocal): void {
    const one = this.newTemp(BOOL_TYPE, "flagSet");
    this.emit({ k: "const", dst: one.index, wasm: "i32", value: 1 });
    this.emit({ k: "storeLocal", dst: flag.index, src: one.index, wasm: "i32" });
  }

  /** Store 0 into an escape flag: the target loop consumed the jump. */
  emitFlagClear(flag: IrLocal): void {
    const zero = this.newTemp(BOOL_TYPE, "flagClr");
    this.emit({ k: "const", dst: zero.index, wasm: "i32", value: 0 });
    this.emit({ k: "storeLocal", dst: flag.index, src: zero.index, wasm: "i32" });
  }

  /** `if flag != 0 { body }` — one escape-flag test. */
  emitIfFlagSet(flag: IrLocal, body: () => void): void {
    const isSet = this.newTemp(BOOL_TYPE, "jumpFlag");
    const zero = this.newTemp(BOOL_TYPE, "jumpZero");
    this.emit({ k: "const", dst: zero.index, wasm: "i32", value: 0 });
    this.emit({
      k: "binop",
      dst: isSet.index,
      op: "ne",
      wasm: "i32",
      lhs: flag.index,
      rhs: zero.index,
    });
    const list: IrInstr[] = [];
    this.intoList(list, body);
    this.emit({ k: "if", cond: isSet.index, then: list, else: [] });
  }

  /**
   * Emit a nested `if` chain whose innermost else holds `rest`: every
   * in-flight escape flag skips the region's remaining code, so a labeled
   * jump's abandoned iteration never runs the statements after its site.
   */
  emitEscapeGuard(flags: IrLocal[], rest: () => void): void {
    if (flags.length === 0) {
      rest();
      return;
    }
    const flag = flags[0]!;
    const isSet = this.newTemp(BOOL_TYPE, "escFlag");
    const zero = this.newTemp(BOOL_TYPE, "escZero");
    this.emit({ k: "const", dst: zero.index, wasm: "i32", value: 0 });
    this.emit({
      k: "binop",
      dst: isSet.index,
      op: "ne",
      wasm: "i32",
      lhs: flag.index,
      rhs: zero.index,
    });
    const restList: IrInstr[] = [];
    this.intoList(restList, () => this.emitEscapeGuard(flags.slice(1), rest));
    this.emit({ k: "if", cond: isSet.index, then: [], else: restList });
  }

  /**
   * The body-end machinery of a loop whose body may complete with a
   * labeled-jump flag set. Flags targeting loops above this one propagate
   * (`if flag { break }` — the target consumes them further up, so they stay
   * set); this loop's own flags are consumed: cleared, then the branch —
   * `break` exits, `continue` re-runs this loop (a desugared `for` steps its
   * counter or index first, exactly like a plain `continue`).
   */
  emitLoopJumpExits(
    stmt: WhileStmt | LoopExpr | ForStmt,
    ctx: LoopCtx,
    sites: LabeledJumpSite[],
  ): void {
    const handled = new Set<string>();
    for (const site of sites) {
      if (site.plain || site.target === stmt) continue;
      const label = site.target.label;
      if (label === undefined) continue;
      const key = `${label}\u0000${site.isContinue ? "c" : "b"}`;
      if (handled.has(key)) continue;
      handled.add(key);
      const flag = this.labelFlagOf(label, site.isContinue);
      if (flag === undefined) continue;
      this.emitIfFlagSet(flag, () => {
        this.emit({ k: "brk" });
      });
    }
    if (stmt.label === undefined) return;
    const entry = this.labelFlags.get(stmt.label);
    if (entry?.brk !== undefined) {
      const flag = entry.brk;
      this.emitIfFlagSet(flag, () => {
        this.emitFlagClear(flag);
        this.emit({ k: "brk" });
      });
    }
    if (entry?.cont !== undefined) {
      const flag = entry.cont;
      this.emitIfFlagSet(flag, () => {
        this.emitFlagClear(flag);
        if (ctx.asyncBackEdge !== undefined) ctx.asyncBackEdge();
        else if (ctx.kind !== "while") this.emitForStep(ctx);
        this.emit({ k: "continue" });
      });
    }
  }
};
}
