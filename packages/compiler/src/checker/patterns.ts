// The type checker, match expressions and pattern resolution.

import {
  AtPat,
  BoolLitExpr,
  CharLitExpr,
  DestructurePattern,
  Expr,
  FloatLitExpr,
  IdentExpr,
  IdentPat,
  IntLitExpr,
  LitPat,
  MatchArm,
  MatchExpr,
  OrPat,
  PathExpr,
  Pattern,
  RECOVERY_NAME,
  RangePat,
  SlicePat,
  StringLitExpr,
  StructPat,
  StructPatField,
  TuplePat,
  TypedBindPat,
  VariantPat,
  TypeExpr,
} from "../ast.js";
import { Span } from "../span.js";
import {
  EnumType,
  RhoType,
  enumVariantIndex,
  isFixArray,
  isHeap,
  isSlice,
  structFieldIndex,
  typeName,
  typesEqual,
} from "../types.js";
import { CaptureRecorder, FnContext, LocalVar, PendingFnInstance } from "./core.js";
import type { CheckerCtor } from "./core.js";
import {
  ExhaustBudget,
  UnreachableState,
  bucketVariantCoverage,
  coversWholeType,
  foldCoverer,
  isMatchableScrutinee,
  matchesBoolValue,
  matrixCovers,
  orBindings,
  unreachableByEarlier,
  witnessText,
} from "./coverage.js";
import { exprDiverges } from "./diverges.js";
import { intFits, intRangeMessage } from "./int-literals.js";
import { headSegmentSpan } from "./names.js";
import { isBuiltinOptionResultDef } from "./naming-lints.js";
import { PatternInfo } from "./records.js";

export function WithPatterns<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  checkMatchExpr(expr: MatchExpr, expected: RhoType | undefined): RhoType {
    const scrutineeType = this.checkExpr(expr.scrutinee, undefined);
    if (scrutineeType.kind === "error") {
      for (const arm of expr.arms) {
        this.checkArmLoosely(arm, expected, "the match scrutinee failed to check");
      }
      return expected ?? { kind: "error" };
    }
    const matchable = isMatchableScrutinee(scrutineeType);
    if (!matchable) {
      this.error(
        `match scrutinee must be an enum, a struct or a matchable primitive type, found '${typeName(scrutineeType)}'`,
        expr.scrutinee.span,
        "E0215",
      );
      for (const arm of expr.arms) {
        this.checkArmLoosely(arm, expected, "the match scrutinee's type is not matchable");
      }
      return expected ?? { kind: "error" };
    }

    const infos: PatternInfo[] = [];
    const armTypes: RhoType[] = [];
    let resultType: RhoType | undefined;
    let sawError = false;
    // A bare empty-variant literal arm (`None`, `Option.None`) fixes no
    // payload of its own: unannotated it takes the default instantiation
    // `Option[i32]`, which must not LEAD the arm join — a later arm naming
    // `Option[string]` would then be read as the disagreement. The first such
    // arm waits here until a concrete arm fixes the type (the literal is
    // re-anchored onto it) or the arms run out (the default stands, the
    // documented default-payload law unchanged).
    let deferredNone: { type: EnumType; none: PathExpr | IdentExpr; body: Expr } | undefined;

    // Definite assignment across arms: each arm starts from the pre-match
    // state, and the match's exit state is the intersection of the
    // non-diverging arms' states. A guarded arm never counts as diverging
    // (its guard may be false and control falls through), so its
    // assignments contribute exactly what they produce — an unassigned read
    // on the guard-false path is caught because the arm's own flow starts
    // clean. Fall-through between arms is approximated the same
    // conservative way: an arm never inherits a previous arm's assignments.
    const matchFlowBefore = new Set(this.assignedFlow);
    let armJoinFlow: Set<number> | undefined;

    for (const arm of expr.arms) {
      const resolved = this.resolvePattern(arm.pattern, scrutineeType, false);
      this.patternInfo.set(arm.pattern, resolved);
      // The map keeps the raw shape for the lowerer; coverage analysis sees
      // guarded arms wrapped so they never satisfy exhaustiveness.
      infos.push(arm.guard !== undefined ? { kind: "guarded", inner: resolved } : resolved);

      // A resolution that died to a wildcard while the written pattern binds
      // names lost exactly those bindings: uses of them in the arm body are
      // derivative of whatever refused the pattern, so the arm checks under
      // the loose-binding context and `checkIdentExpr` can say so. A pattern
      // that binds nothing (a literal, a `_`) has no names to lose.
      const armNames = new Set<string>();
      this.rawPatternNames(arm.pattern, armNames);
      const savedLoose = this.loosePatternBindings;
      if (resolved.kind === "wildcard" && armNames.size > 0) {
        this.loosePatternBindings = {
          names: armNames,
          reason: "this arm's pattern failed to resolve",
          binding: "it",
          span: arm.pattern.span,
        };
      }

      this.pushScope();
      this.assignedFlow = new Set(matchFlowBefore);
      this.declarePatternBindings(resolved, arm.pattern.span);
      if (arm.guard !== undefined) {
        const guardType = this.checkExpr(arm.guard, this.ctx.bool);
        const isBool = guardType.kind === "prim" && guardType.name === "bool";
        if (!isBool && guardType.kind !== "error") {
          this.error(
            `match guard must be a bool expression, found '${typeName(guardType)}'`,
            arm.guard.span,
            "E0215",
          );
          sawError = true;
        }
      }
      const armDiverges = arm.guard === undefined && exprDiverges(arm.body);
      const armType = this.checkExpr(arm.body, expected);
      armTypes.push(armType);
      this.popScope();
      this.loosePatternBindings = savedLoose;

      if (armDiverges) {
        // Control never reaches the match's exit from this arm: its value is
        // never observed, so it contributes nothing to the flow join OR the
        // type join — an early-exit arm (`return`, `break`, `continue`)
        // rides beside value-carrying arms without forcing them unit.
      } else if (armJoinFlow === undefined) {
        armJoinFlow = new Set(this.assignedFlow);
      } else {
        for (const id of [...armJoinFlow]) {
          if (!this.assignedFlow.has(id)) armJoinFlow.delete(id);
        }
      }
      this.assignedFlow = matchFlowBefore;

      if (armType.kind === "error") {
        sawError = true;
        continue;
      }
      if (armDiverges) continue;
      const noneNode = this.bareOptionNoneValue(arm.body);
      if (resultType === undefined && deferredNone !== undefined) {
        // The defaulted literal waited; this arm fixes the type the arms
        // share. An Option sibling re-anchors it — the sibling fixed the
        // payload, so the default never had a voice. Anything else keeps the
        // default leading the join (exactly as when the literal's arm came
        // first), and this arm takes the ordinary disagreement diagnostic
        // below.
        if (this.isBuiltinOptionType(armType)) {
          this.retypeBareNone(deferredNone.none, deferredNone.body, armType);
          resultType = armType;
          deferredNone = undefined;
        } else {
          resultType = deferredNone.type;
          deferredNone = undefined;
        }
      }
      if (resultType === undefined) {
        if (noneNode !== undefined && this.isBuiltinOptionType(armType)) {
          deferredNone = { type: armType, none: noneNode, body: arm.body };
          continue;
        }
        resultType = armType;
      } else if (!typesEqual(resultType, armType)) {
        // Disagreement — but a bare literal arm yields to an established
        // Option sibling instead of erroring: its payload follows the arms
        // that fixed theirs.
        if (
          noneNode !== undefined &&
          this.isBuiltinOptionType(armType) &&
          this.isBuiltinOptionType(resultType)
        ) {
          this.retypeBareNone(noneNode, arm.body, resultType);
        } else {
          this.error(
            `match arm types disagree: expected '${typeName(resultType)}', found '${typeName(armType)}'`,
            arm.body.span,
            "E0215",
          );
          sawError = true;
        }
      }
    }
    // Every value arm was a bare literal (or the rest diverge): the default
    // instantiation the literals took IS the match's type — the documented
    // default-payload law, diagnostic included, unchanged.
    if (resultType === undefined && deferredNone !== undefined) {
      resultType = deferredNone.type;
    }
    this.assignedFlow = armJoinFlow ?? matchFlowBefore;
    this.noteUnwrapOrShape(expr, scrutineeType, infos, armTypes);

    // Unreachable arms: any unguarded arm whose values are all taken by the
    // unguarded arms before it. A guarded arm is never reported unreachable
    // (its guard may be false) and never makes a later arm unreachable.
    //
    // One linear pass carries incremental state instead of re-running
    // `patternCovers` over a sliced copy of every earlier arm (the pairwise
    // form is O(n^2) in arm count and dominated large integer-dispatch
    // matches). The state keeps the exact split of questions the pairwise
    // form could ask: a top-level `_`/binding arm sets `sawTopTotal` (the
    // dedicated wording, checked first); an or-pattern
    // with a `_`/binding alternative sets `sawAltTotal` (such a coverer takes
    // every value of any column); an arm that `fieldFullyCovers` the
    // scrutinee sets `sawColumnTotal` (only `_`/binding targets consult
    // whole-column coverage); literal and range keys go into sets; variant
    // and struct coverers land in per-shape buckets. A variant/struct target
    // still compares pairwise within its bucket — structural cover checks
    // are inherently pairwise within one shape and distinct-variant matches
    // are the rare case; the hot literal-dispatch shape is O(1) per arm and
    // never enters them.
    const st: UnreachableState = {
      sawTopTotal: false,
      sawAltTotal: false,
      sawColumnTotal: false,
      seenLit: new Set(),
      seenRange: new Set(),
      variantBuckets: new Map(),
      structBuckets: new Map(),
    };
    for (let i = 0; i < expr.arms.length; i++) {
      const info = infos[i]!;
      if (info.kind === "guarded") continue;
      // A recovery wildcard names its own error above: it asserts nothing
      // about what the arm covers, so it neither warns the arms after it
      // unreachable nor folds a total coverer into the state.
      if (info.kind === "wildcard" && info.recovery === true) continue;
      if (st.sawTopTotal) {
        if (!this.unreachableArmWarned.has(expr.arms[i]!.pattern.span.start)) {
          this.unreachableArmWarned.add(expr.arms[i]!.pattern.span.start);
          this.warning(
            "unreachable match arm: a previous arm already matches everything",
            expr.arms[i]!.pattern.span,
          );
        }
      } else if (unreachableByEarlier(info, scrutineeType, st)) {
        if (!this.unreachableArmWarned.has(expr.arms[i]!.pattern.span.start)) {
          this.unreachableArmWarned.add(expr.arms[i]!.pattern.span.start);
          this.warning("unreachable match arm", expr.arms[i]!.pattern.span);
        }
      }
      // A warned arm still folds into the state: the pairwise form kept it
      // in the earlier set for the arms after it.
      foldCoverer(info, scrutineeType, st, true);
    }

    // Exhaustiveness. Guards, range patterns and float literals never
    // contribute: an arm guarded with `if` may fall through, a range covers a
    // slice of values, and floats always leave room for NaN, which matches no
    // literal pattern. A recovery wildcard contributes neither — its arm
    // names its own error above, and reading it as a coverer would fake the
    // match exhaustive behind that error.
    const covering = infos.filter((i) => !(i.kind === "wildcard" && i.recovery === true));
    if (scrutineeType.kind === "enum") {
      const def = scrutineeType.def;
      const missing: string[] = [];
      const budget: ExhaustBudget = { left: 20000 };
      const buckets = bucketVariantCoverage(covering, def);
      if (!buckets.total) {
        for (let index = 0; index < def.variants.length; index++) {
          const variant = def.variants[index]!;
          const rows = buckets.rows[index]!;
          let fullyCovered: boolean;
          if (rows.length === 0) {
            fullyCovered = false;
          } else if (variant.payloads.length === 0) {
            // A payloadless variant's payload matrix is empty, so any
            // covering row (even the empty row) covers it.
            fullyCovered = true;
          } else {
            fullyCovered = matrixCovers(rows, [...variant.payloads], budget) === true;
          }
          if (!fullyCovered) missing.push(variant.name);
        }
      }
      if (missing.length > 0) {
        this.error(
          this.exhaustiveMessage(
            `match is not exhaustive: missing variant(s) ${missing.map((m) => `'${m}'`).join(", ")}; add arms for them, or a catch-all '_ =>'`,
            covering,
          ),
          expr.span,
          "E0215",
        );
        sawError = true;
      }
    } else if (scrutineeType.kind === "struct") {
      const budget: ExhaustBudget = { left: 20000 };
      const answer = matrixCovers(
        covering.map((info) => [info]),
        [scrutineeType],
        budget,
      );
      if (answer !== true) {
        // A witness names the uncovered shape when the missing vector is
        // made only of enumerable constructors; the top entry is the
        // scrutinee's shape (a plain wildcard means no arm at all — nothing
        // to name beyond the standard message).
        const witness = Array.isArray(answer) ? answer[0] : undefined;
        const shape =
          witness !== undefined && witness.kind !== "wildcard" ? witnessText(witness) : undefined;
        this.error(
          this.exhaustiveMessage(
            shape !== undefined
              ? `match on ${typeName(scrutineeType)} is not exhaustive: no arm covers ${shape}; add a total struct pattern or a catch-all '_ =>'`
              : `match on ${typeName(scrutineeType)} is not exhaustive; add a total struct pattern or a catch-all '_ =>'`,
            covering,
          ),
          expr.span,
          "E0215",
        );
        sawError = true;
      }
    } else if (scrutineeType.kind === "prim" && scrutineeType.name === "bool") {
      const hasTrue = covering.some((i) => matchesBoolValue(i, true));
      const hasFalse = covering.some((i) => matchesBoolValue(i, false));
      if (!(hasTrue && hasFalse)) {
        this.error(
          this.exhaustiveMessage(
            "match on bool is not exhaustive: cover both 'true' and 'false', or add a catch-all '_ =>'",
            covering,
          ),
          expr.span,
          "E0215",
        );
        sawError = true;
      }
    } else {
      if (!covering.some((info) => coversWholeType(info, scrutineeType))) {
        this.error(
          this.exhaustiveMessage(
            `match on ${typeName(scrutineeType)} needs a catch-all arm; add '_ =>'`,
            covering,
          ),
          expr.span,
          "E0215",
        );
        sawError = true;
      }
    }

    if (sawError) return { kind: "error" };
    // No value-carrying arm: every arm provably diverges, so the match's
    // value is never observed and it answers the expected type (unit when
    // there is none) — the same never-observed law the arms themselves use.
    if (resultType === undefined) return expected ?? this.ctx.unit;
    // The join value crossing its arms: a slice-typed value rooted at an
    // arm's own binding escapes the arm — the block ends when the match
    // ends, and the view would borrow a dropped region (E0221, the
    // slice-value escape law).
    return this.refuseSliceValueEscape(expr, resultType, expr.span, "match");
  }

  /**
   * Record the match for the W0211 lint voice when it spells the builtin
   * `unwrapOr` by hand: exactly two unguarded arms over the builtin
   * Option/Result, the carrying variant binding its payload and answering it
   * bare, the absent variant answering a fallback. The verdicts this reads
   * are the checker's own — the scrutinee's resolved type (a user enum with
   * `Some`-spelled variants never matches) and the arms' resolved
   * `PatternInfo`s (an `Err(e)` whose body used the payload, a literal
   * pattern, a third arm, a guard, all refuse the shape). Purely syntactic
   * near-misses stay out of the recording, so the lint never suggests a
   * rewrite the type checker would refuse.
   */
  noteUnwrapOrShape(
    expr: MatchExpr,
    scrutineeType: RhoType,
    infos: PatternInfo[],
    armTypes: RhoType[],
  ): void {
    const base =
      scrutineeType.kind === "enum"
        ? (scrutineeType.def.genericBase as "Option" | "Result" | undefined)
        : undefined;
    if (base !== "Option" && base !== "Result") return;
    if (expr.arms.length !== 2 || armTypes.length !== 2) return;
    if (expr.arms.some((arm) => arm.guard !== undefined)) return;
    // Both arms resolved as variants of the scrutinee's own enum, one per
    // variant: the carrying variant at index 0 (Some payload / Ok payload),
    // the absent variant at index 1 (Option's payload-less None, or Err).
    const variants = infos.map((info) =>
      info.kind === "variant" && info.def === (scrutineeType as EnumType).def
        ? info.variantIndex
        : -1,
    );
    if (variants[0] === -1 || variants[1] === -1 || variants[0] === variants[1]) return;
    const carryingAt = variants.indexOf(0);
    const absentAt = 1 - carryingAt;
    // The carrying arm: exactly one bound payload, and the arm body reads
    // that binding bare (`Some(x) => x` — anything else is a different shape).
    const carryingInfo = infos[carryingAt]!;
    if (carryingInfo.kind !== "variant" || carryingInfo.fields.length !== 1) return;
    const payload = carryingInfo.fields[0]!;
    if (payload.kind !== "bind") return;
    const carryingBody = expr.arms[carryingAt]!.body;
    if (carryingBody.kind !== "IdentExpr" || carryingBody.name !== payload.name) return;
    // The absent arm: Option's None binds nothing; Result's Err payload must
    // be a wildcard — a bound error payload the fallback could name is not
    // the shape the rewrite spells.
    const absentInfo = infos[absentAt]!;
    if (absentInfo.kind !== "variant") return;
    if (base === "Option") {
      if (absentInfo.fields.length !== 0) return;
    } else if (absentInfo.fields.length !== 1 || absentInfo.fields[0]!.kind !== "wildcard") {
      return;
    }
    // An arm whose body failed to check has no honest fallback to spell.
    if (armTypes[carryingAt]!.kind === "error" || armTypes[absentAt]!.kind === "error") return;
    this.unwrapOrMatches.push({
      match: expr,
      scrutinee: expr.scrutinee,
      binding: payload.name,
      fallback: expr.arms[absentAt]!.body,
      base,
    });
  }

  /**
   * Append the guarded-arms note to a non-exhaustive diagnostic when ignoring
   * the guards would have made the match exhaustive.
   */
  exhaustiveMessage(base: string, infos: PatternInfo[]): string {
    if (!infos.some((i) => i.kind === "guarded")) return base;
    return `${base} (guarded arms do not count toward exhaustiveness)`;
  }

  checkArmLoosely(arm: MatchArm, expected: RhoType | undefined, reason: string): void {
    this.patternInfo.set(arm.pattern, { kind: "wildcard" });
    const saved = this.loosePatternBindings;
    const names = new Set<string>();
    this.rawPatternNames(arm.pattern, names);
    if (names.size > 0)
      this.loosePatternBindings = { names, reason, binding: "this arm's pattern", span: arm.pattern.span };
    if (arm.guard !== undefined) this.checkExpr(arm.guard, undefined);
    this.checkExpr(arm.body, expected);
    this.loosePatternBindings = saved;
  }

  /**
   * Names a raw pattern binds — ident patterns, recursively into variant
   * payloads, struct fields, tuple elements and or-alternatives. Runs on the
   * written pattern (before resolution), so it answers "what WOULD this arm
   * have bound" even when resolution died and bound nothing.
   */
  rawPatternNames(pattern: Pattern, into: Set<string>): void {
    switch (pattern.kind) {
      case "IdentPat":
      case "TypedBindPat":
        into.add(pattern.name);
        return;
      case "VariantPat":
        for (const field of pattern.fields) this.rawPatternNames(field, into);
        return;
      case "StructPat":
        for (const field of pattern.fields) this.rawPatternNames(field.pattern, into);
        return;
      case "TuplePat":
        for (const elem of pattern.elems) this.rawPatternNames(elem, into);
        return;
      case "OrPat":
        for (const alt of pattern.alts) this.rawPatternNames(alt, into);
        return;
      case "AtPat":
        into.add(pattern.name);
        this.rawPatternNames(pattern.pattern, into);
        return;
      case "SlicePat":
        for (const elem of pattern.prefix) this.rawPatternNames(elem, into);
        if (pattern.rest?.name !== undefined) into.add(pattern.rest.name);
        return;
      default:
        return; // wildcards, literals, ranges and error patterns bind nothing
    }
  }

  /**
   * Names a destructuring pattern's elements bind — top-level names and,
   * recursively, nested tuple patterns'. Wildcard elements bind nothing.
   * Runs on the written pattern, so it answers "what WOULD this `let` have
   * bound" even when the initializer failed and nothing was declared.
   */
  rawDestructureNames(pat: DestructurePattern, into: Set<string>): void {
    for (const elem of pat.elems) {
      if (elem.kind === "name") {
        if (!elem.wildcard) into.add(elem.name);
      } else {
        this.rawDestructureNames(elem.pattern, into);
      }
    }
  }

  /**
   * Declare every binding of a (possibly nested) resolved pattern in the
   * current scope. The mutability is the caller's law: a match arm's and an
   * `if let`/`while let` header's bindings are immutable, and a `let ...
   * else` statement passes its own `isMut` down (the destructuring-let rule
   * — the mut rides the statement, every name it binds becomes writable).
   */
  declarePatternBindings(info: PatternInfo, span: Span, mutable = false): void {
    switch (info.kind) {
      case "wildcard":
      case "lit":
      case "range":
        return;
      case "bind":
        this.declareLocal(info.name, info.type, mutable, span);
        return;
      case "typedBind":
        this.declareLocal(info.name, info.type, mutable, span);
        return;
      case "variant":
      case "struct":
        for (const field of info.fields) this.declarePatternBindings(field, span, mutable);
        return;
      case "or":
        for (const alt of info.alts) this.declarePatternBindings(alt, span, mutable);
        return;
      case "at":
        this.declareLocal(info.name, info.type, mutable, span);
        this.declarePatternBindings(info.inner, span, mutable);
        return;
      case "slice":
        for (const elemInfo of info.prefix) this.declarePatternBindings(elemInfo, span, mutable);
        if (info.rest?.name !== undefined && info.rest.type !== undefined) {
          this.declareLocal(info.rest.name, info.rest.type, mutable, span);
        }
        return;
      case "guarded":
        this.declarePatternBindings(info.inner, span, mutable);
        return;
    }
  }

  /**
   * Resolve a pattern against the type it is matched against.
   * `nested` marks payload-slot and struct-field positions: there a bare
   * identifier binds the whole value even when the slot type is an enum (only
   * the top level keeps the strict unknown-variant error for bare identifiers).
   */
  resolvePattern(pattern: Pattern, expected: RhoType, nested: boolean): PatternInfo {
    switch (pattern.kind) {
      case "WildcardPat":
      case "ErrorPat":
        return { kind: "wildcard" };

      case "LitPat":
        return this.resolveLitPattern(pattern, expected);

      case "IdentPat":
        return this.resolveIdentPattern(pattern, expected, nested);

      case "TypedBindPat":
        return this.resolveTypedBindPattern(pattern, expected);

      case "VariantPat":
        return this.resolveVariantPattern(pattern, expected);

      case "StructPat":
        return this.resolveStructPattern(pattern, expected, nested);

      case "TuplePat":
        return this.resolveTuplePattern(pattern, expected);

      case "RangePat":
        return this.resolveRangePattern(pattern, expected);

      case "OrPat":
        return this.resolveOrPattern(pattern, expected, nested);

      case "AtPat":
        return this.resolveAtPattern(pattern, expected, nested);

      case "SlicePat":
        return this.resolveSlicePattern(pattern, expected);
    }
  }

  resolveOrPattern(pattern: OrPat, expected: RhoType, nested: boolean): PatternInfo {
    const alts = pattern.alts.map((alt) => {
      const info = this.resolvePattern(alt, expected, nested);
      this.patternInfo.set(alt, info);
      return info;
    });

    // Every alternative must bind the same name set with the same types: the
    // body runs once against whichever alternative matched.
    const first = orBindings(alts[0]!);
    for (let i = 1; i < alts.length; i++) {
      const other = orBindings(alts[i]!);
      for (const [name, type] of first) {
        if (!other.has(name)) {
          this.error(
            `or-pattern alternatives must bind the same names: '${name}' is not bound by alternative ${i + 1}`,
            pattern.alts[i]!.span,
            "E0215",
          );
        } else if (!typesEqual(type, other.get(name)!)) {
          this.error(
            `or-pattern binds '${name}' with type '${typeName(type)}' in alternative 1, but '${typeName(other.get(name)!)}' in alternative ${i + 1}`,
            pattern.alts[i]!.span,
            "E0215",
          );
        }
      }
      for (const name of other.keys()) {
        if (!first.has(name)) {
          this.error(
            `or-pattern alternatives must bind the same names: '${name}' is only bound by alternative ${i + 1}`,
            pattern.alts[i]!.span,
            "E0215",
          );
        }
      }
    }

    return { kind: "or", alts };
  }

  resolveAtPattern(pattern: AtPat, expected: RhoType, nested: boolean): PatternInfo {
    if (expected.kind === "error") return { kind: "wildcard" };
    // The name binds the whole value at this position while the sub-pattern
    // tests it; the sub-pattern resolves against the same type, so
    // `Some(v @ 1..=9)` checks the payload twice — once against the range,
    // once bound whole. A plain binding on the right (`x @ y`) is two
    // bindings of the same type, not an error.
    const inner = this.resolvePattern(pattern.pattern, expected, nested);
    this.patternInfo.set(pattern.pattern, inner);
    return { kind: "at", name: pattern.name, type: expected, inner };
  }

  resolveSlicePattern(pattern: SlicePat, expected: RhoType): PatternInfo {
    if (expected.kind === "error") return { kind: "wildcard" };

    const reject = (why: string): PatternInfo => {
      this.error(why, pattern.span, "E0215");
      return { kind: "wildcard", recovery: true };
    };

    let elem: RhoType;
    let fix: { n: number } | undefined;
    if (expected.kind === "array") {
      elem = expected.elem;
    } else if (isSlice(expected)) {
      elem = expected.def.slice.elem;
    } else if (isFixArray(expected)) {
      elem = expected.def.fixArray.elem;
      fix = { n: expected.def.fixArray.n };
    } else {
      return reject(
        `slice patterns match Array[T], Slice[T] and fixed arrays, found '${typeName(expected)}'`,
      );
    }

    // The fixed-array length is static, so the written shape must account
    // for every element at compile time: no bound rest (the elements are
    // value members with no heap region to view), and the prefix plus the
    // rest law must sum to N.
    if (fix !== undefined) {
      if (pattern.rest?.name !== undefined) {
        return reject(
          `a slice pattern's '..' rest over the fixed array '${typeName(expected)}' can only absorb (write '..'); the elements are value members with no heap region to view`,
        );
      }
      if (pattern.prefix.length > fix.n) {
        return reject(
          `slice pattern has ${pattern.prefix.length} element(s), but the fixed array '${typeName(expected)}' holds ${fix.n}`,
        );
      }
      if (pattern.rest === undefined && pattern.prefix.length < fix.n) {
        return reject(
          `slice pattern covers ${pattern.prefix.length} of the ${fix.n} element(s) of '${typeName(expected)}'; list every element, or absorb the rest with '..'`,
        );
      }
    }

    const prefix = pattern.prefix.map((sub) => {
      const info = this.resolvePattern(sub, elem, true);
      this.patternInfo.set(sub, info);
      return info;
    });
    const rest =
      pattern.rest !== undefined
        ? {
            ...(pattern.rest.name !== undefined && pattern.rest.nameSpan !== undefined
              ? { name: pattern.rest.name, type: this.ctx.sliceType(elem) as RhoType }
              : {}),
          }
        : undefined;
    return {
      kind: "slice",
      elem,
      prefix,
      ...(rest !== undefined ? { rest } : {}),
      ...(fix !== undefined ? { fix } : {}),
    };
  }

  resolveStructPattern(pattern: StructPat, expected: RhoType, nested: boolean): PatternInfo {
    if (expected.kind === "error") return { kind: "wildcard" };
    if (expected.kind !== "struct") {
      this.error(
        `struct pattern '${pattern.name}' requires a struct scrutinee, found '${typeName(expected)}'`,
        pattern.span,
        "E0215",
      );
      return { kind: "wildcard", recovery: true };
    }
    const def = expected.def;
    if (pattern.name !== def.name && pattern.name !== def.genericBase) {
      const named = this.ctx.lookup(pattern.name);
      if (named === undefined || named.kind !== "struct") {
        this.error(this.notAStructNameRow(pattern.name), pattern.span, "E0215");
        return { kind: "wildcard", recovery: true };
      }
      this.error(
        `pattern refers to struct '${pattern.name}' but scrutinee is '${def.name}'`,
        pattern.span,
        "E0215",
      );
    }

    const written = new Map<string, StructPatField>();
    for (const field of pattern.fields) {
      if (written.has(field.name)) {
        this.error(
          `duplicate field '${field.name}' in struct pattern '${def.name}'`,
          field.nameSpan,
          "E0215",
        );
      }
      written.set(field.name, field);
    }
    const unknown: string[] = [];
    for (const field of pattern.fields) {
      if (structFieldIndex(def, field.name) < 0 && !unknown.includes(field.name)) {
        unknown.push(field.name);
      }
    }
    if (unknown.length > 0) {
      this.error(
        `struct '${def.name}' has no field(s) ${unknown.map((n) => `'${n}'`).join(", ")}`,
        pattern.span,
        "E0215",
      );
    }
    const missing = def.fields.filter((f) => !written.has(f.name)).map((f) => `'${f.name}'`);
    if (missing.length > 0 && pattern.rest === undefined) {
      this.error(
        `struct pattern is missing field(s) ${missing.join(", ")} of '${def.name}' (list every field, or absorb the rest with '..')`,
        pattern.span,
        "E0215",
      );
    }

    // Unlisted fields (absorbed by `..`, or missing on an error path) resolve
    // to wildcards: they impose no constraint, bind nothing, and the lowering
    // never reads their slots — the scrutinee keeps owning them.
    const fields: PatternInfo[] = def.fields.map((defField) => {
      const sub = written.get(defField.name);
      if (sub === undefined) return { kind: "wildcard" };
      const info = this.resolvePattern(sub.pattern, defField.type, true);
      this.patternInfo.set(sub.pattern, info);
      return info;
    });
    return { kind: "struct", def, fields };
  }

  /**
   * A tuple pattern `(a, b)` against a tuple scrutinee: every element is
   * resolved against the corresponding field type. Resolution reuses the
   * `struct` PatternInfo shape — a tuple IS a struct to every pass after the
   * checker — so coverage analysis, binding collection and lowering all work
   * through the ordinary struct-pattern path.
   */
  resolveTuplePattern(pattern: TuplePat, expected: RhoType): PatternInfo {
    if (expected.kind === "error") return { kind: "wildcard" };
    if (!(expected.kind === "struct" && expected.def.isTuple)) {
      this.error(
        `tuple pattern requires a tuple scrutinee, found '${typeName(expected)}'`,
        pattern.span,
        "E0215",
      );
      return { kind: "wildcard", recovery: true };
    }
    const def = expected.def;
    if (pattern.elems.length !== def.fields.length) {
      this.error(
        `tuple pattern has ${pattern.elems.length} element(s), but tuple '${typeName(expected)}' has ${def.fields.length}`,
        pattern.span,
        "E0215",
      );
    }
    const fields: PatternInfo[] = [];
    const count = Math.min(pattern.elems.length, def.fields.length);
    for (let i = 0; i < count; i++) {
      const subInfo = this.resolvePattern(pattern.elems[i]!, def.fields[i]!.type, true);
      this.patternInfo.set(pattern.elems[i]!, subInfo);
      fields.push(subInfo);
    }
    for (let i = count; i < def.fields.length; i++) {
      fields.push({ kind: "wildcard" }); // error recovery: missing element pattern
    }
    return { kind: "struct", def, fields };
  }

  resolveRangePattern(pattern: RangePat, expected: RhoType): PatternInfo {
    if (expected.kind === "error") return { kind: "wildcard" };

    const rejected = (why: string): PatternInfo => {
      this.error(why, pattern.span, "E0215");
      return { kind: "range", type: expected, lo: 0, hi: 0, inclusive: true, key: "<error>" };
    };

    if (
      expected.kind !== "prim" ||
      (expected.name !== "i32" &&
        expected.name !== "i64" &&
        expected.name !== "byte" &&
        expected.name !== "u32" &&
        expected.name !== "u64" &&
        expected.name !== "u16" &&
        expected.name !== "i8" &&
        expected.name !== "i16" &&
        expected.name !== "char")
    ) {
      return rejected(
        `range patterns support i32, i64, byte, u32, u64, u16, i8, i16 and char scrutinees, found '${typeName(expected)}'`,
      );
    }

    const start = pattern.start;
    const end = pattern.end;
    if (start.kind === "FloatLitExpr" || end.kind === "FloatLitExpr") {
      return rejected(
        "range patterns do not support float endpoints; floats are matched with literal patterns",
      );
    }
    if (start.kind !== end.kind) {
      return rejected(
        start.kind === "CharLitExpr"
          ? "range endpoints must both be char literals"
          : "range endpoints must both be integer literals",
      );
    }

    if (expected.name === "char") {
      if (start.kind !== "CharLitExpr" || end.kind !== "CharLitExpr") {
        return rejected("a range over char requires char literal endpoints");
      }
      return {
        kind: "range",
        type: expected,
        lo: start.value,
        hi: end.value,
        inclusive: pattern.inclusive,
        key: `char:${start.value}:${end.value}:${pattern.inclusive ? "in" : "ex"}`,
      };
    }

    if (start.kind !== "IntLitExpr" || end.kind !== "IntLitExpr") {
      return rejected(
        `a range over ${expected.name} requires integer literal endpoints`,
      );
    }
    // u64 endpoints keep bigint like i64's: the domain reaches past 2^53,
    // where a Number would round the bound.
    const wide64 = expected.name === "i64" || expected.name === "u64";
    const outOfRange = (lit: IntLitExpr): boolean =>
      expected.name !== "i64" && !intFits(lit.value, expected.name);
    for (const lit of [start, end]) {
      if (outOfRange(lit)) {
        this.error(intRangeMessage(lit.raw, expected.name), lit.span, "E0215");
      }
    }
    const lo = wide64 ? start.value : Number(start.value);
    const hi = wide64 ? end.value : Number(end.value);
    return {
      kind: "range",
      type: expected,
      lo,
      hi,
      inclusive: pattern.inclusive,
      key: `${expected.name}:${start.value}:${end.value}:${pattern.inclusive ? "in" : "ex"}`,
    };
  }

  resolveLitPattern(pattern: LitPat, expected: RhoType): PatternInfo {
    const lit = pattern.value;
    if (expected.kind === "error") return { kind: "wildcard" };

    const invalid = (why: string): PatternInfo => {
      this.error(why, pattern.span, "E0215");
      return { kind: "lit", type: expected, lit, key: "<error>" };
    };

    if (expected.kind !== "prim") {
      return invalid(
        `cannot match a literal pattern against type '${typeName(expected)}'`,
      );
    }

    switch (lit.kind) {
      case "IntLitExpr": {
        if (
          expected.name === "i32" || expected.name === "i64" || expected.name === "byte" ||
          expected.name === "u32" || expected.name === "u64" ||
          expected.name === "u16" || expected.name === "i8" || expected.name === "i16"
        ) {
          if (expected.name !== "i64" && expected.name !== "u64" && !intFits(lit.value, expected.name)) {
            this.error(intRangeMessage(lit.raw, expected.name), lit.span, "E0215");
          }
          return { kind: "lit", type: expected, lit, key: `${expected.name}:${lit.value}` };
        }
        return invalid(
          `integer literal pattern requires an integer scrutinee, found '${expected.name}'`,
        );
      }
      case "FloatLitExpr": {
        if (expected.name !== "f32" && expected.name !== "f64") {
          return invalid(
            `float literal pattern requires a float scrutinee, found '${expected.name}'`,
          );
        }
        if (lit.suffix !== undefined && lit.suffix !== expected.name) {
          this.error(
            `float literal ${lit.raw} has suffix '${lit.suffix}' but the scrutinee is '${expected.name}'`,
            lit.span,
            "E0215",
          );
        }
        // The fit law at the scrutinee's width: a pattern arm spelling a
        // literal the width rounds past refuses like an expression site
        // would — the arm could never match a representable value anyway.
        this.refuseFloatLiteralFit(lit, expected.name as "f32" | "f64");
        // Float literal patterns never satisfy exhaustiveness: NaN matches no
        // literal and always falls to the wildcard.
        return { kind: "lit", type: expected, lit, key: `${expected.name}:${lit.value}` };
      }
      case "BoolLitExpr": {
        if (expected.name !== "bool") {
          return invalid(`boolean literal pattern requires a bool scrutinee, found '${expected.name}'`);
        }
        return { kind: "lit", type: expected, lit, key: `bool:${lit.value}` };
      }
      case "CharLitExpr": {
        if (expected.name !== "char") {
          return invalid(`char literal pattern requires a char scrutinee, found '${expected.name}'`);
        }
        return { kind: "lit", type: expected, lit, key: `char:${lit.value}` };
      }
      case "StringLitExpr": {
        if (expected.name !== "string") {
          return invalid(`string literal pattern requires a string scrutinee, found '${expected.name}'`);
        }
        return { kind: "lit", type: expected, lit, key: `string:${JSON.stringify(lit.value)}` };
      }
    }
  }

  resolveIdentPattern(pattern: IdentPat, expected: RhoType, nested: boolean): PatternInfo {
    if (expected.kind === "error") return { kind: "wildcard" };

    if (expected.kind === "enum") {
      const def = expected.def;
      // Bare payload-less variant names (None, Red) resolve as variant
      // patterns — but only when the enum is visible in this module: an
      // imported module's enum must be matched through qualified patterns.
      const directIdx =
        this.variantVisibleInModule(def)
          ? enumVariantIndex(def, pattern.name)
          : -1;
      if (directIdx !== -1) {
        const variant = def.variants[directIdx]!;
        if (variant.payloads.length > 0) {
          this.error(
            `variant '${def.name}.${variant.name}' has a payload; use '${variant.name}(binding)'`,
            pattern.span,
            "E0215",
          );
          return {
            kind: "variant",
            def,
            variantIndex: directIdx,
            fields: variant.payloads.map(() => ({ kind: "wildcard" as const })),
          };
        }
        return { kind: "variant", def, variantIndex: directIdx, fields: [] };
      }
      const candidates = this.variantIndex.get(pattern.name);
      // Only variants visible in this module may match unqualified.
      const visible = candidates?.filter((c) => this.variantVisibleInModule(c.def)) ?? [];
      const match = visible.find((c) => c.def === def) ?? visible[0];
      if (match !== undefined) {
        const variant = match.def.variants[match.variantIndex]!;
        if (match.def !== def) {
          this.error(
            `variant '${variant.name}' belongs to enum '${match.def.name}', not '${def.name}'`,
            pattern.span,
            "E0215",
          );
        }
        if (variant.payloads.length > 0) {
          this.error(
            `variant '${match.def.name}.${variant.name}' has a payload; use '${variant.name}(binding)'`,
            pattern.span,
            "E0215",
          );
          return {
            kind: "variant",
            def: match.def,
            variantIndex: match.variantIndex,
            fields: variant.payloads.map(() => ({ kind: "wildcard" as const })),
          };
        }
        return { kind: "variant", def: match.def, variantIndex: match.variantIndex, fields: [] };
      }
      if (nested) {
        // Inside a variant pattern a bare identifier binds the whole slot value.
        return { kind: "bind", name: pattern.name, type: expected };
      }
      this.error(
        `unknown variant '${pattern.name}' in pattern; use 'Enum.Variant', 'Variant(binding)', or '_'${this.didYouMean(pattern.name, this.variantIndex.keys())}`,
        pattern.span,
        "E0215",
      );
      return { kind: "wildcard", recovery: true };
    }

    // Non-enum scrutinee: a bare identifier binds the whole scrutinee value
    // (a catch-all binding arm).
    return { kind: "bind", name: pattern.name, type: expected };
  }

  /**
   * A typed binding `c: Circle` over a trait object — the downcast form. The
   * written type must be a heap struct or enum that implements the
   * scrutinee's trait: the object inside the box is always one of the
   * trait's impl receivers, so a pattern naming a type outside the impls is
   * refused at compile time (the arm could never match — a silent dead arm
   * would read as a subtype test the language does not carry). The binding
   * keeps the concrete type: inside the arm, `c` is a `Circle` and its own
   * methods dispatch statically.
   */
  resolveTypedBindPattern(pattern: TypedBindPat, expected: RhoType): PatternInfo {
    if (expected.kind === "error") return { kind: "wildcard" };
    // The rejection carries the written type when it resolved: the arm's
    // body reads its binding at the spelling the programmer wrote, so one
    // diagnostic covers the whole refusal — the arm never matches, and the
    // body's references stay quiet instead of cascading off an undeclared
    // name.
    const reject = (why: string, code?: string, written?: RhoType): PatternInfo => {
      this.error(why, pattern.span, code);
      if (written !== undefined && written.kind !== "error") {
        return { kind: "bind", name: pattern.name, type: written };
      }
      return { kind: "wildcard", recovery: true };
    };
    const traitName = expected.kind === "dyn" ? expected.traitName : "<trait>";
    const written = this.resolveTypeExpr(pattern.ty);
    if (expected.kind !== "dyn") {
      return reject(
        `a typed pattern '${pattern.name}: ${patternTypeName(pattern.ty)}' is the trait-object downcast form — its scrutinee must be a 'dyn' value, found '${typeName(expected)}'`,
        "E0215",
        written,
      );
    }
    if (written.kind === "error") return { kind: "wildcard", recovery: true };
    if (written.kind === "dyn") {
      return reject(
        `a typed pattern downcasts to a concrete type — '${typeName(written)}' is still a trait object; write the impl type the box carries`,
        "E0215",
      );
    }
    if (!isHeap(written) || (written.kind !== "struct" && written.kind !== "enum")) {
      return reject(
        `a typed pattern's type must be a heap struct or enum — a '${typeName(written)}' is never the value inside a 'dyn ${traitName}' box (only impl receivers are boxed)`,
        "E0215",
      );
    }
    if (!this.hasTraitImpl(traitName, written)) {
      return reject(
        `cannot downcast 'dyn ${traitName}' to '${typeName(written)}': '${typeName(written)}' does not implement '${traitName}' — a 'dyn ${traitName}' box only ever holds an impl receiver`,
        "E0230",
        written,
      );
    }
    // The (trait, concrete) vtable materializes here, beside the impl check:
    // the entries are the compile-time identity the lowerer compares the
    // box's stored base slot against (a signature mismatch refuses now, at
    // the pattern, the same voice an upcast site refuses in).
    const entries = this.materializeDynVtable(traitName, written, pattern.span);
    if (entries === undefined) return { kind: "wildcard", recovery: true };
    return { kind: "typedBind", name: pattern.name, type: written, traitName, entries };
  }

  resolveVariantPattern(pattern: VariantPat, expected: RhoType): PatternInfo {
    // The parser's recovery placeholder for a variant name it could not read:
    // the expectation's diagnostic already named the spot, so the resolution
    // stays silent and the arm recovers as a wildcard.
    if (pattern.variantName === RECOVERY_NAME) return { kind: "wildcard", recovery: true };
    if (expected.kind !== "enum") {
      if (expected.kind !== "error") {
        const name = pattern.enumName !== undefined ? `${pattern.enumName}.${pattern.variantName}` : pattern.variantName;
        this.error(
          `variant pattern '${name}' requires an enum scrutinee, found '${typeName(expected)}'`,
          pattern.span,
          "E0215",
        );
      }
      return { kind: "wildcard", ...(expected.kind !== "error" ? { recovery: true as const } : {}) };
    }
    let targetDef = expected.def;
    if (pattern.enumName !== undefined) {
      if (targetDef.genericBase !== undefined && pattern.enumName === targetDef.genericBase) {
        // Built-in Option/Result referenced by its generic base name — the
        // W0207 voice's pattern site when the base is the builtin and the
        // scrutinee's def is its own instantiation: the bare pattern (the
        // same variant name under no enum head) resolves against this same
        // scrutinee def, so the qualification is proven redundant unless a
        // name it would disambiguate shadows it (the same gate the call and
        // value sites apply; see lintQualifiedCtor).
        if (
          (pattern.enumName === "Option" || pattern.enumName === "Result") &&
          isBuiltinOptionResultDef(targetDef) &&
          // A synthesized pattern (the compiler's own json bodies and their
          // kin) carries a degenerate span: there is no written `Option.Some`
          // text to name or rewrite, so the voice stays out of it.
          pattern.span.end > pattern.span.start
        ) {
          // The pattern node's span covers its payload fields too; the
          // warning (and the quick fix's range) names only the written
          // `Option.Some` head, which sits at the span's start.
          this.lintQualifiedCtor(
            pattern.enumName,
            pattern.variantName,
            headSegmentSpan(pattern.span, `${pattern.enumName}.${pattern.variantName}`),
          );
        }
      } else {
        const named = this.ctx.lookup(pattern.enumName);
        if (named === undefined || named.kind !== "enum") {
          // The message names the enum, so the span underlines the enum's
          // segments of the qualified pattern, not the variant with it. The
          // variant rides along for the module row: a pattern that skipped
          // the type level (`vec.Red`) names the enum carrying it when
          // exactly one does.
          const message = this.notAnEnumName(pattern.enumName, pattern.variantName);
          this.error(
            message,
            headSegmentSpan(pattern.span, pattern.enumName),
            "E0215",
            message.startsWith("unknown ")
              ? { data: { fix: "rename", name: pattern.enumName } }
              : undefined,
          );
          return { kind: "wildcard", recovery: true };
        }
        if (named.def !== targetDef) {
          this.error(
            `pattern refers to enum '${pattern.enumName}' but scrutinee is '${targetDef.name}'`,
            pattern.span,
            "E0215",
          );
        }
        targetDef = named.def;
      }
    }
    const index = enumVariantIndex(targetDef, pattern.variantName);
    if (index === -1) {
      this.error(
        this.noVariantMessage(targetDef.name, pattern.variantName, targetDef.variants),
        pattern.span,
        "E0215",
      );
      return { kind: "wildcard", recovery: true };
    }
    const variant = targetDef.variants[index]!;
    const payloads = variant.payloads;

    if (payloads.length === 0) {
      if (pattern.fields.length > 0) {
        this.error(
          `variant '${targetDef.name}.${variant.name}' has no payload`,
          pattern.span,
          "E0215",
        );
      }
      return { kind: "variant", def: targetDef, variantIndex: index, fields: [] };
    }

    if (pattern.fields.length !== payloads.length) {
      this.error(
        `variant '${targetDef.name}.${variant.name}' expects ${payloads.length} pattern(s), found ${pattern.fields.length}`,
        pattern.span,
        "E0215",
      );
    }
    const fields: PatternInfo[] = [];
    const count = Math.min(pattern.fields.length, payloads.length);
    for (let i = 0; i < count; i++) {
      const subInfo = this.resolvePattern(pattern.fields[i]!, payloads[i]!, true);
      this.patternInfo.set(pattern.fields[i]!, subInfo);
      fields.push(subInfo);
    }
    for (let i = count; i < payloads.length; i++) {
      fields.push({ kind: "wildcard" }); // error recovery: missing sub-pattern
    }
    return { kind: "variant", def: targetDef, variantIndex: index, fields };
  }

};
}

/**
 * The written spelling of a pattern's type expression, for the diagnostics:
 * the name with its type arguments (`Circle`, `Pair[i32]`). The shape is
 * enough to name the written form; the resolved type's own `typeName` rides
 * beside it in the messages that already resolved.
 */
function patternTypeName(t: TypeExpr): string {
  if (t.kind !== "NamedType") return "<type>";
  return t.typeArgs.length > 0 ? `${t.name}[${t.typeArgs.map(patternTypeName).join(", ")}]` : t.name;
}
