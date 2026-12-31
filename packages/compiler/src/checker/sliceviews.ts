// The checker, the slice-view successor: the owner resolver every slice law
// shares (the slice-return law, the caller-side owner-scope and freeze law,
// the slice-value escape law), the escape law itself — the value-channel half
// of E0222's outlives family — and the root-naming diagnostic voice.

import { Expr } from "../ast.js";
import { Span } from "../span.js";
import { RhoType, isSlice } from "../types.js";
import { LocalVar } from "./core.js";
import type { CheckerCtor } from "./core.js";
import { blockDiverges, exprDiverges } from "./diverges.js";

export function WithSliceViews<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * The owner information of a slice-valued expression — the resolver the
   * whole slice-return law shares. A slice expr reads its recorded root (direct
   * and field-path views set it; re-slices inherit), a slice-typed binding
   * reads its own inherited pair, a slice-valued call result reads the
   * call's recorded scope, a bare block expression reads its tail's chain,
   * an `if` value (plain or `if let`) resolves BOTH arms — skipping a branch
   * that provably diverges, which contributes no observable value — and a
   * match value resolves every non-diverging arm the same way (the roots
   * unite; the scope is the most restrictive). Undefined means the chain's
   * owner is unknown — the shape the return law and the slice-value escape
   * law refuse ("cannot prove the view's root owner").
   */
  sliceViewInfo(expr: Expr): { scope: number; roots: LocalVar[] } | undefined {
    if (expr.kind === "SliceExpr") {
      const scope = this.sliceOwnerScopes.get(expr);
      if (scope === undefined) return undefined;
      return { scope, roots: this.sliceRootOwners.get(expr) ?? [] };
    }
    if (expr.kind === "IdentExpr") {
      const local = this.lookupLocal(expr.name);
      if (local === undefined || !isSlice(local.type)) return undefined;
      return {
        scope: local.sliceOwnerScope ?? local.scopeIndex,
        roots: local.sliceRootOwners ?? [],
      };
    }
    if (expr.kind === "CallExpr") {
      const info = this.sliceCallInfos.get(expr);
      if (info === undefined) return undefined;
      return { scope: info.scope, roots: info.roots };
    }
    if (expr.kind === "BlockExpr") {
      // The bare block expression's value is its tail (a block with no tail
      // is unit — never slice-typed): the tail's own view chain answers.
      if (expr.tail === undefined) return undefined;
      return this.sliceViewInfo(expr.tail);
    }
    if (expr.kind === "IfExpr") {
      // The branch join, plain `if` and `if let` alike: a branch that
      // provably diverges contributes NO value (control never reaches the
      // expression's end from it — the same never-observed law the type join
      // applies), so its chain is skipped, not poisoned — a diverging then
      // arm beside a resolvable else arm answers with the else chain alone.
      // A value-carrying arm whose chain does not resolve poisons the join
      // (undefined), the same honesty the return law speaks.
      const contributions: ({ scope: number; roots: LocalVar[] } | undefined)[] = [];
      if (!blockDiverges(expr.thenBranch)) {
        contributions.push(
          expr.thenBranch.tail !== undefined ? this.sliceViewInfo(expr.thenBranch.tail) : undefined,
        );
      }
      // The else arm is a block OR a chained `else if` — recurse into the
      // chain the same way.
      if (expr.elseBranch !== undefined && !exprDiverges(expr.elseBranch)) {
        contributions.push(
          expr.elseBranch.kind === "IfExpr"
            ? this.sliceViewInfo(expr.elseBranch)
            : expr.elseBranch.tail !== undefined
              ? this.sliceViewInfo(expr.elseBranch.tail)
              : undefined,
        );
      }
      if (contributions.length === 0) return undefined;
      const first = contributions[0]!;
      if (first === undefined) return undefined;
      const roots = [...first.roots];
      let scope = first.scope;
      for (let i = 1; i < contributions.length; i++) {
        const next = contributions[i]!;
        if (next === undefined) return undefined;
        scope = Math.max(scope, next.scope);
        for (const r of next.roots) {
          if (!roots.some((seen) => seen.id === r.id)) roots.push(r);
        }
      }
      return { scope, roots };
    }
    if (expr.kind === "MatchExpr") {
      // The arm join: every arm whose body provably diverges contributes no
      // value (an unguarded divergence — control never reaches the match's
      // end from it; a guarded arm may still run, so its body counts), and
      // the value-carrying arms' chains unite, the scope the most
      // restrictive. An arm body is a plain expression or a block spelling —
      // the body's own view chain answers either way (a BlockExpr body
      // recurses through its tail). An arm whose chain does not resolve
      // leaves the whole join unresolved — the same honesty the return law
      // speaks.
      let joined: { scope: number; roots: LocalVar[] } | undefined;
      for (const arm of expr.arms) {
        if (arm.guard === undefined && exprDiverges(arm.body)) continue;
        const info = this.sliceViewInfo(arm.body);
        if (info === undefined) return undefined;
        if (joined === undefined) {
          joined = { scope: info.scope, roots: [...info.roots] };
        } else {
          joined.scope = Math.max(joined.scope, info.scope);
          for (const r of info.roots) {
            if (!joined.roots.some((seen) => seen.id === r.id)) joined.roots.push(r);
          }
        }
      }
      return joined;
    }
    return undefined;
  }

  /**
   * The slice-value escape law, at one slice-typed composite value crossing
   * out of the block that owns its root — an if/else join, an `if let` join,
   * a match join, or a bare block expression's value. The value's view chain
   * must root at bindings of the receiving scope or shallower: the block's
   * own bindings die when the expression ends, the view holds no reference
   * of its own, and the value carried outward (into a `let`, an assignment,
   * a call argument, a loop iterable — the receiver does not matter) would
   * borrow a region already dropped. The exact shape the ndarray lane hit:
   * the `else` arm that owned a materialized copy handed its slice out of
   * the arm, and the GEMM call after the block read freed cells.
   *
   * A resolved chain roots shallow — the value passes through unchanged (the
   * ordinary slice-typed if/match spellings stay legal: both arms rooted at
   * the function's own parameters or storage). A resolved chain rooted
   * deeper refuses, naming the owning block, the escaping root bindings and
   * the borrow law; an unresolvable chain refuses with the cannot-prove
   * voice, the same honesty the return law speaks (every legal slice-typed
   * value resolves — slices ride no payload slots, so the chain's producers
   * are exactly the shapes above).
   */
  refuseSliceValueEscape(expr: Expr, type: RhoType, span: Span, construct: string): RhoType {
    if (!isSlice(type)) return type;
    const receiving = this.scope.length - 1;
    const info = this.sliceViewInfo(expr);
    if (info !== undefined && info.scope <= receiving) return type;
    const law = "a slice borrows the owner's buffer, and the borrow may not outlive the owner's scope";
    if (info === undefined || info.roots.length === 0) {
      this.error(
        `cannot carry this slice value out of its block: the checker cannot prove the view's root owner — a slice value leaving a ${construct} must root at a binding declared outside it, since the block's own bindings die when the expression ends (E0222: ${law})`,
        span,
        "E0222",
      );
      return { kind: "error" };
    }
    // Name the OFFENDING roots: the ones whose own scope ends after the
    // join (a united chain may also carry shallow roots — fn storage one
    // arm legitimately viewed — and those are not the escape).
    const deep = info.roots.filter(
      (r) => Math.max(r.scopeIndex, r.sliceOwnerScope ?? 0) > receiving,
    );
    const named = deep.length > 0 ? deep : info.roots;
    const who = named.map((r) => `'${this.nameOfLocal(r)}'`).join(", ");
    const owner =
      named.length === 1
        ? `a binding of the block this ${construct} value leaves`
        : `bindings of the block this ${construct} value leaves`;
    this.error(
      `cannot carry this slice value out of its block: the view roots at ${who}, ${owner} — the block ends when the expression ends, and the view holds no reference of its own, so the borrow would outlive the region it views (E0222: ${law}). Take the view inside that block, or declare the owner binding outside it so the storage outlives the value`,
      span,
      "E0222",
    );
    return { kind: "error" };
  }

  /** A local's written name, for diagnostics that name a root owner. */
  nameOfLocal(local: LocalVar): string {
    // The scope maps key by name; a linear probe is fine for a diagnostic.
    // The recorded name answers when the declaring scope has already been
    // popped — the escape law names the root at the join, where the arm's
    // block is gone.
    for (const scope of this.scope) {
      for (const [name, local2] of scope) {
        if (local2 === local) return name;
      }
    }
    return local.name ?? "?";
  }
}
}
