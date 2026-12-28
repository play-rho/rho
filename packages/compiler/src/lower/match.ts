// The lowering pass, match dispatch and the pattern test/bind machinery.

import {
  Expr,
  MatchArm,
  MatchExpr,
} from "../ast.js";
import { PatternInfo, blockDiverges } from "../checker.js";
import { makeSpan } from "../span.js";
import { IrBinOp, IrInstr, IrLocal } from "../ir.js";
import {
  RhoType,
  WasmVal,
  isFixArray,
  isHeap,
  valueStructFieldSpan,
  valueStructMembers,
  wasmOf,
} from "../types.js";
import {
  BOOL_TYPE,
  I32_TYPE,
  MatchValue,
  arrayElemSuffix,
  irOpForCompare,
  unboxedArrayElem,
  unboxedHelperName,
  isByteType,
  isStringType,
  isUnitType,
} from "./shared.js";
import { groupArrayLayout } from "../grouparray.js";
import type { LowererCtor } from "./core.js";

/**
 * The arm count past which the chain's per-arm temps come from the
 * reusable-scalar-temp pool (see `beginScalarTempPool`). Below the gate the
 * chain lowers exactly as before — one local per temp, byte-identical IR —
 * because the everyday corpus' matches are far under it and only the
 * engine-side memory economics change with width. 256 sits an order of
 * magnitude over the everyday match and two orders under the fixtures that
 * tripped the engine's Liftoff zone growth (the 2000-5000-arm chains in
 * match.test.ts / scale-tier.test.ts / constprop.test.ts).
 */
const MATCH_TEMP_POOL_MIN_ARMS = 256;

export function WithMatch<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {

  lowerMatch(expr: MatchExpr, dst: IrLocal | undefined, completedReturns = false): void {
    this.lowerMatchDispatch(expr.scrutinee, expr.arms, dst, completedReturns);
  }

  /**
   * The byte offset of the payload slot inside a `dyn Trait` box (the +16
   * word beside the vtable base at +12 — the closure object's capture slot).
   * The offset reads off the payload layout so the shape stays the one
   * source of truth.
   */
  dynPayloadOffset(payloadType: RhoType): number {
    const layout = this.check.ctx.dynLayout(payloadType);
    return layout.captures[0]?.offset ?? 16;
  }

  /**
   * The switch dispatch: every pre-terminator arm a payload-free variant
   * pattern (no guard) whose tags are contiguous, the terminator the
   * wildcard. The match lowers to one IR `switch` node - the `enumTag`
   * result dispatches through `br_table` at emit time - in place of the
   * armOk flag chain. The tag is the scrutinee's own clean index (the
   * `enumTag` read), so out-of-table tags are impossible; the table still
   * routes them to the fallback, and the table's own length (max tag + 1,
   * at most eight default-fill entries past the case count) is the shape
   * gate that keeps sparse matches on the chain path. Returns false (the
   * caller falls back to the chain) for anything that does not fit.
   */
  tryLowerSwitchDispatch(
    scrutType: RhoType,
    arms: MatchArm[],
    terminator: number,
    matchLocal: IrLocal,
    dst: IrLocal | undefined,
    completedReturns = false,
  ): boolean {
    if (scrutType.kind !== "enum") return false;
    if (arms.length === 0) return false;
    // The fallback arm: the wildcard terminator, or none (the checker
    // already reported the non-exhaustive match; the fallthrough is the
    // same `unreachable` the chain spells).
    let fallbackArm: MatchArm | undefined;
    if (terminator < arms.length) {
      const arm = arms[terminator]!;
      const info = this.check.patternInfo.get(arm.pattern);
      const wildcard = info === undefined || info.kind === "wildcard";
      if (!wildcard || arm.guard !== undefined) return false;
      fallbackArm = arm;
    }
    // The case arms: payload-free variant patterns without guards.
    if (terminator === 0) return false;
    const tags: number[] = [];
    const armOfTag = new Map<number, MatchArm>();
    for (let i = 0; i < terminator; i++) {
      const arm = arms[i]!;
      const info = this.check.patternInfo.get(arm.pattern);
      if (info === undefined || info.kind !== "variant" || info.fields.length > 0 || arm.guard !== undefined) {
        return false;
      }
      if (armOfTag.has(info.variantIndex)) return false; // a duplicated tag
      tags.push(info.variantIndex);
      armOfTag.set(info.variantIndex, arm);
    }
    tags.sort((a, b) => a - b);
    const base = tags[0]!;
    for (let i = 1; i < tags.length; i++) {
      if (tags[i] !== tags[i - 1]! + 1) return false; // a gap: not contiguous
    }
    // Table sparseness: the `base` tags below the case set fill with the
    // fallback's depth; more than eight of them keeps the match on the
    // chain path.
    if (base > 8) return false;

    // The caller's prologue already owns both declares — the scrutinee
    // carrier (initialized from the evaluated scrutinee) and the match
    // value's carrier. Re-declaring them here would read as a fresh
    // uninitialized slot to the RC verifier (a heap enum's bare re-declare
    // resets its slot law), so the switch shape emits only its own tag
    // temp.
    const tag = this.newTemp(I32_TYPE, "matchTag");
    this.emit({ k: "enumTag", dst: tag.index, local: matchLocal.index });

    const completedTail = (body: MatchArm, list: IrInstr[]): void => {
      // A completed match-as-tail-expression returns the carrier right from
      // the arm (the chain spells the same `return` as the flag branch's
      // completion); a body the checker typed as diverging never reaches it.
      if (completedReturns && dst !== undefined && !(body.body.kind === "BlockExpr" && blockDiverges(body.body))) {
        list.push({ k: "return", src: dst.index });
      }
    };

    const cases = tags.map((t) => {
      const arm = armOfTag.get(t)!;
      const body: IrInstr[] = [];
      this.intoList(body, () => {
        this.emitArmBody(arm, dst);
        completedTail(arm, body);
      });
      return { body };
    });
    const fallback: IrInstr[] = fallbackArm !== undefined
      ? (() => {
          const body: IrInstr[] = [];
          this.intoList(body, () => this.emitArmBody(fallbackArm!, dst));
          return body;
        })()
      : [{ k: "unreachable" }];
    this.emit({ k: "switch", cond: tag.index, base, cases, fallback });
    return true;
  }

  /**
   * The match dispatch the whole family shares: `match` itself, and the
   * `if let` / `while let` sugar whose bodies arrive as synthesized two-arm
   * lists over the same AST patterns (so the checker's `patternInfo` entries
   * line up). No new wasm shape is introduced by the sugar — this is the
   * match path, unchanged.
   */
  lowerMatchDispatch(
    scrutinee: Expr,
    arms: MatchArm[],
    dst: IrLocal | undefined,
    completedReturns = false,
  ): void {
    // The tag-dispatch law's fold: a scrutinee that folds to a compile-time
    // literal (an expression-position associated-const read — `T.TAG` — or a
    // bare integer literal) selects its one arm here, at lowering time. The
    // surviving arm's body lowers alone: no scrutinee evaluation, no
    // dispatch chain, no comparison on the tag survives into the IR. A
    // guard on the surviving arm keeps its evaluation and its rejection
    // path (the carrier stays at its zero), exactly the shape the chain's
    // guarded arm builds.
    const folded = this.foldedScrutineeValue(scrutinee);
    if (folded !== undefined) {
      const survivor = this.foldSurvivor(arms, folded);
      if (survivor !== undefined) {
        this.lowerFoldedArm(survivor, dst, completedReturns);
        return;
      }
    }
    const scrutType = this.typeOf(scrutinee);
    const scrutTemp = this.evalToTemp(scrutinee, "matchScrut");
    if (scrutTemp === undefined) return;

    // The match owns the scrutinee until an arm body consumes the bound values
    // or the enclosing scope drops the match temp.
    const matchLocal = this.newTemp(scrutType, "matchTmp");
    this.emit({ k: "declareLocal", local: matchLocal.index, init: scrutTemp.index });

    if (dst !== undefined) {
      this.emit({ k: "declareLocal", local: dst.index });
    }

    // Find the chain terminator: the first arm whose body always runs (a
    // wildcard or untracked pattern with no live guard). Arms after it are
    // unreachable — the previous recursive build stopped lowering there, so
    // the iterative build skips them the same way.
    let terminator = arms.length;
    for (let i = 0; i < arms.length; i++) {
      const arm = arms[i]!;
      const info = this.check.patternInfo.get(arm.pattern);
      const alwaysMatches = info === undefined || info.kind === "wildcard";
      const guardLive = arm.guard !== undefined && !isUnitType(this.typeOf(arm.guard));
      if (alwaysMatches && !guardLive) {
        terminator = i;
        break;
      }
    }

    // The switch shape first: every arm before the terminator a payload-free
    // variant pattern over contiguous tags (no guard), the terminator itself
    // the wildcard fallback (or nothing - a non-exhaustive match's
    // fallthrough). One `br_table` dispatch replaces the per-arm test/flag
    // chain (see the chain build below for the
    // shape the general case keeps).
    if (this.tryLowerSwitchDispatch(scrutType, arms, terminator, matchLocal, dst, completedReturns)) {
      return;
    }

    // The arm chain is assembled BOTTOM-UP so lowering stays O(1) JS stack
    // per arm no matter how many arms there are (the recursive form nested
    // one closure chain per arm and overflowed the compiler stack around
    // 1000-2000 arms). Each arm emits its own dispatch block into a fresh
    // list: an `armOk` flag (1 = this arm is still live), the pattern-test
    // tree and the guarded body exactly as the recursive shape built them,
    // with every rejection — a failed test node or a false guard — clearing
    // the flag instead of referencing the rest of the chain, and one trailing
    // `if` whose fail branch is the next arm's block. The next arm is
    // therefore referenced exactly once per arm, and an N-arm chain lowers,
    // verifies, and emits in O(N) — the previous per-consumer references
    // doubled a guarded arm's remaining tail (2^k instructions for k guarded
    // arms).
    let failPath: IrInstr[];
    if (terminator < arms.length) {
      const arm = arms[terminator]!;
      failPath = [];
      this.intoList(failPath, () => {
        // A wildcard arm keeps the guard's evaluation when the guard is
        // ill-typed but side-effecting (checker already reported).
        if (arm.guard !== undefined) this.evalExpr(arm.guard, undefined);
        this.emitArmBody(arm, dst);
      });
    } else {
      // Non-exhaustive match (checker already reported): guard the fallthrough.
      failPath = [{ k: "unreachable" }];
    }

    // A wide chain's per-arm temps (the armOk trio, the pattern-test and
    // body temps) come from the reusable-scalar-temp pool past the gate: the
    // arms' dispatch blocks are sequential and mutually exclusive, so a
    // slot minted for arm i is provably dead when arm i-1's block is built
    // (the chain assembles bottom-up). Without the pool the function's
    // local count scales with the arm count, and the engine's Liftoff
    // compiler — one cache-state snapshot per control merge, each sized to
    // the whole local list — pays (arms x locals) zone memory at instantiate
    // (gigabytes past ~2000 arms; see lab/results/memdiet-pool-ab.json).
    // Every arm temp here is a scalar, so the pool's non-heap law holds.
    const pooled = arms.length >= MATCH_TEMP_POOL_MIN_ARMS;
    if (pooled) this.beginScalarTempPool();

    for (let i = terminator - 1; i >= 0; i--) {
      const arm = arms[i]!;
      const info = this.check.patternInfo.get(arm.pattern);
      const armList: IrInstr[] = [];
      // The pool mark: everything minted below is read only inside this
      // arm's dispatch block (the trailing `if ok` included), so the slots
      // return to the pool once the block is built.
      const poolMark = this.scalarPoolMark();

      // The arm's live flag and the constant it is cleared from. Scalars —
      // no RC interaction.
      const ok = this.newTemp(BOOL_TYPE, "armOk");
      const okTrue = this.newTemp(BOOL_TYPE, "armOkYes");
      const okFalse = this.newTemp(BOOL_TYPE, "armOkNo");
      this.intoList(armList, () => {
        this.emit({ k: "const", dst: okTrue.index, wasm: "i32", value: 1 });
        this.emit({ k: "declareLocal", local: ok.index, init: okTrue.index });
        this.emit({ k: "const", dst: okFalse.index, wasm: "i32", value: 0 });
      });
      const clearOk = (): void => {
        this.emit({ k: "storeLocal", dst: ok.index, src: okFalse.index, wasm: "i32" });
      };

      // Runs once the arm's pattern fully matched, inside the test tree's
      // innermost match continuation so the pattern bindings are still owned
      // by frames that close only after the body ran (their frame-end drops
      // must land after the body consumed them). A false guard clears `ok`
      // instead of referencing the chain.
      const runGuardedBody = (): void => {
        const condTemp = arm.guard !== undefined ? this.evalToTemp(arm.guard, "armGuard") : undefined;
        if (condTemp !== undefined) {
          const thenList: IrInstr[] = [];
          this.intoList(thenList, () => this.emitArmBody(arm, dst));
          const elseList: IrInstr[] = [];
          this.intoList(elseList, clearOk);
          this.emit({ k: "if", cond: condTemp.index, then: thenList, else: elseList });
          return;
        }
        // No guard, or a unit-typed guard (checker already reported) whose
        // evaluation's side effects ran above: the body runs unconditionally.
        this.emitArmBody(arm, dst);
      };

      // The arm's bindings must stay in scope for the guard and the body.
      this.pushScope();
      if (info === undefined || info.kind === "wildcard") {
        this.intoList(armList, runGuardedBody);
      } else {
        this.intoList(armList, () => {
          this.emitPatternTests(
            info,
            { local: matchLocal, type: scrutType },
            runGuardedBody,
            clearOk,
          );
        });
      }
      this.popScope();

      // The arm's single fail branch: every rejection left `ok` at 0, and a
      // completed body leaves it at 1 (skipping the rest of the chain). When
      // the match's value is returned right away, the completed branch ends
      // in an explicit return so every dispatch level structurally
      // terminates (see `evalExpr`'s `completedReturns`): a value-typed body
      // stored the carrier, so the branch returns it; a body the checker
      // typed as diverging (always returns, breaks, or continues) never
      // reaches past itself, so the branch is unreachable.
      let completed: IrInstr[] = [];
      if (completedReturns && dst !== undefined) {
        completed =
          arm.body.kind === "BlockExpr" && blockDiverges(arm.body)
            ? [{ k: "unreachable" }]
            : [{ k: "return", src: dst.index }];
      }
      this.intoList(armList, () => {
        this.emit({ k: "if", cond: ok.index, then: completed, else: failPath });
      });

      this.scalarPoolRelease(poolMark);
      failPath = armList;
    }

    if (pooled) this.endScalarTempPool();

    this.emitInstrs(failPath);
  }

  /**
   * The compile-time value a match scrutinee folds to, when its shape is
   * one the fold owns: an expression-position associated-const read (`T.TAG`
   * — the checker recorded the folded value) or a bare integer literal.
   * Both are side-effect-free reads, so skipping the scrutinee evaluation
   * changes nothing but the dispatch that would have compared the value.
   */
  foldedScrutineeValue(scrutinee: Expr): number | bigint | undefined {
    if (scrutinee.kind === "PathExpr") {
      const read = this.check.assocConstReads.get(scrutinee);
      return read !== undefined ? read.value : undefined;
    }
    if (scrutinee.kind === "IntLitExpr") return scrutinee.value;
    return undefined;
  }

  /**
   * The one arm a folded scrutinee keeps: an integer-literal pattern whose
   * value equals the scrutinee's, else the terminating wildcard. The fold
   * owns exactly the literal-chain shape: every arm is an integer-literal
   * pattern, or the wildcard that ends the chain. Anything else — a range
   * (`6..=9` can match the folded value), an or-, a binding, a structured
   * pattern, a guard-carrying arm the chain must test in order — declines
   * the fold and the match lowers on the chain path, correct for every
   * shape. A `recovery` wildcard (the resolver's stand-in for a failed
   * pattern) declines the same way: that arm matches only by recovery.
   */
  foldSurvivor(arms: MatchArm[], folded: number | bigint): MatchArm | undefined {
    const foldedBig = BigInt(folded);
    for (const arm of arms) {
      const info = this.check.patternInfo.get(arm.pattern);
      if (info === undefined || (info.kind === "wildcard" && info.recovery !== true)) {
        return arm;
      }
      if (info.kind === "lit" && info.lit.kind === "IntLitExpr") {
        if (info.lit.value === foldedBig) return arm;
        continue;
      }
      return undefined;
    }
    return undefined;
  }

  /**
   * Lower the fold's one surviving arm: the guard (when written) evaluates
   * and gates the body, a value carrier is declared at its zero first and
   * written by the body — the exact shapes the chain's arm emits, minus the
   * scrutinee evaluation and the dispatch. Under `completedReturns` a
   * non-diverging body ends in the explicit carrier return, the same
   * completed-arm shape the chain spells.
   */
  lowerFoldedArm(arm: MatchArm, dst: IrLocal | undefined, completedReturns: boolean): void {
    if (dst !== undefined) {
      this.emit({ k: "declareLocal", local: dst.index });
    }
    this.pushScope();
    if (arm.guard !== undefined && !isUnitType(this.typeOf(arm.guard))) {
      const condTemp = this.evalToTemp(arm.guard, "armGuard");
      if (condTemp !== undefined) {
        const thenList: IrInstr[] = [];
        this.intoList(thenList, () => this.emitArmBody(arm, dst));
        this.emit({ k: "if", cond: condTemp.index, then: thenList, else: [] });
        this.popScope();
        if (completedReturns && dst !== undefined) {
          this.emit({ k: "return", src: dst.index });
        }
        return;
      }
    } else if (arm.guard !== undefined) {
      // A unit-typed guard (the checker already reported): run it for its
      // effects, the body unconditionally — the chain's shape.
      this.evalExpr(arm.guard, undefined);
    }
    this.emitArmBody(arm, dst);
    this.popScope();
    if (completedReturns && dst !== undefined) {
      const diverges = arm.body.kind === "BlockExpr" && blockDiverges(arm.body);
      if (!diverges) this.emit({ k: "return", src: dst.index });
    }
  }

  /** Append a prebuilt instruction tail to the current emit list. */
  emitInstrs(instrs: IrInstr[]): void {
    for (const instr of instrs) this.emit(instr);
  }

  /**
   * Emit the test/bind tree for one pattern against `value`.
   *
   * Tests borrow: heap payload slots are dup'd for comparisons, so a rejected
   * arm never consumes (and never drops) the scrutinee. Bindings take a dup'd
   * owned reference per bound slot; the match retains ownership of the
   * scrutinee and releases it when the enclosing scope ends.
   *
   * `bindingTargets` is set while the alternatives of an enclosing or-pattern
   * are being tested: a bind then stores into the or's shared local instead of
   * declaring its own (see the "or" case).
   */
  emitPatternTests(
    info: PatternInfo,
    value: MatchValue,
    onMatch: () => void,
    onFail: () => void,
    bindingTargets?: Map<string, IrLocal>,
  ): void {
    switch (info.kind) {
      case "wildcard":
        onMatch();
        return;

      case "bind": {
        this.emitPatternBind(info.name, info.type, value, bindingTargets);
        onMatch();
        return;
      }

      case "typedBind": {
        // The downcast test: the box's +12 word is the (trait, concrete
        // type) vtable base the allocation stored — claim the same pair's
        // vtable here (memoized, so an upcast site's slots return) and
        // compare. Equality IS the concrete type: the slot is claimed once
        // per (trait, type) pair in this module's funcref table, so no other
        // type's box can carry it. On a match, the payload (+16) binds as
        // the concrete type — a fresh reference (the RC pass retains the
        // heap load), the box itself stays owned by the match until its
        // scope ends.
        const box = this.readMatchValue(value, "dynBox");
        if (box === undefined) {
          onMatch();
          return;
        }
        const dynType = this.check.ctx.internDyn(info.traitName);
        const vtable = this.claimDynVtable(info.traitName, info.type, info.entries, dynType);
        const slotWord = this.newTemp(I32_TYPE, "dynSlot");
        this.emit({ k: "loadField", dst: slotWord.index, local: box.index, offset: 12, wasm: "i32", heap: false });
        const slotConst = this.emitVtableSlotConst(vtable.slot, "dynSlotVal");
        const eqTemp = this.newTemp(BOOL_TYPE, "dynSlotEq");
        this.emit({
          k: "binop",
          dst: eqTemp.index,
          op: "eq",
          wasm: "i32",
          lhs: slotWord.index,
          rhs: slotConst.index,
        });
        const thenList: IrInstr[] = [];
        this.intoList(thenList, () => {
          const payloadView = { local: box, slot: { index: 0, offset: this.dynPayloadOffset(info.type) }, type: info.type };
          this.emitPatternBind(info.name, info.type, payloadView, bindingTargets);
          onMatch();
        });
        const elseList: IrInstr[] = [];
        this.intoList(elseList, onFail);
        this.emit({ k: "if", cond: eqTemp.index, then: thenList, else: elseList });
        return;
      }

      case "at": {
        // The sub-pattern tests first; only once it matched does the name
        // bind (the same dup'd owned reference the `bind` case takes) — so
        // a failed sub-pattern never leaves a bound local behind on the
        // fail path, and the guard/body see name and sub-bindings together.
        this.emitPatternTests(
          info.inner,
          value,
          () => {
            this.emitPatternBind(info.name, info.type, value, bindingTargets);
            onMatch();
          },
          onFail,
          bindingTargets,
        );
        return;
      }

      case "slice": {
        this.emitSlicePattern(info, value, onMatch, onFail, bindingTargets);
        return;
      }

      case "lit": {
        const lhs = this.readMatchValue(value, "litScrut");
        const rhs = this.emitPatternLiteral(info);
        if (lhs === undefined || rhs === undefined) {
          // Ill-typed literal (compile already failed): run the body.
          onMatch();
          return;
        }
        const eq = this.newTemp(BOOL_TYPE, "litEq");
        if (isStringType(info.type)) {
          this.emit({ k: "call", dst: eq.index, func: "rho_str_eq", args: [lhs.index, rhs.index] });
        } else {
          const wasm = wasmOf(info.type);
          this.emit({
            k: "binop",
            dst: eq.index,
            op: "eq",
            wasm: wasm === "none" ? "i32" : wasm,
            lhs: lhs.index,
            rhs: rhs.index,
          });
        }
        const thenList: IrInstr[] = [];
        this.intoList(thenList, onMatch);
        const elseList: IrInstr[] = [];
        this.intoList(elseList, onFail);
        this.emit({ k: "if", cond: eq.index, then: thenList, else: elseList });
        return;
      }

      case "range": {
        const lhs = this.readMatchValue(value, "rngScrut");
        if (lhs === undefined) {
          onMatch();
          return;
        }
        const wasm = wasmOf(info.type);
        if (wasm === "none") {
          onMatch();
          return;
        }
        const loTemp = this.newTemp(info.type, "rngLo");
        this.emit({ k: "const", dst: loTemp.index, wasm, value: info.lo });
        const geTemp = this.newTemp(BOOL_TYPE, "rngGe");
        this.emit({
          k: "binop",
          dst: geTemp.index,
          // The unsigned word orders its range unsigned (a u32 pattern's
          // high half reads negative signed — the signed `ge` would admit
          // only bit patterns below 2^31).
          op: irOpForCompare("ge", info.type),
          wasm,
          lhs: lhs.index,
          rhs: loTemp.index,
        });
        const hiTemp = this.newTemp(info.type, "rngHi");
        this.emit({ k: "const", dst: hiTemp.index, wasm, value: info.hi });
        const cmpOp: IrBinOp = irOpForCompare(info.inclusive ? "le" : "lt", info.type);
        const leTemp = this.newTemp(BOOL_TYPE, "rngLe");
        this.emit({
          k: "binop",
          dst: leTemp.index,
          op: cmpOp,
          wasm,
          lhs: lhs.index,
          rhs: hiTemp.index,
        });
        const inTemp = this.newTemp(BOOL_TYPE, "rngIn");
        this.emit({
          k: "binop",
          dst: inTemp.index,
          op: "and",
          wasm: "i32",
          lhs: geTemp.index,
          rhs: leTemp.index,
        });
        const thenList: IrInstr[] = [];
        this.intoList(thenList, onMatch);
        const elseList: IrInstr[] = [];
        this.intoList(elseList, onFail);
        this.emit({ k: "if", cond: inTemp.index, then: thenList, else: elseList });
        return;
      }

      case "struct": {
        // The struct object to read fields from: the scrutinee itself, or a
        // payload slot holding a nested struct value.
        let structLocal = value.local;
        if (value.slot !== undefined) {
          const loaded = this.readMatchValue(value, "sub");
          if (loaded === undefined) {
            onMatch();
            return;
          }
          structLocal = loaded;
        }
        const chainField = (fieldIdx: number): void => {
          if (fieldIdx >= info.fields.length) {
            onMatch();
            return;
          }
          const field = info.def.fields[fieldIdx]!;
          this.emitPatternTests(
            info.fields[fieldIdx]!,
            { local: structLocal, slot: { index: fieldIdx, offset: field.offset }, type: field.type },
            () => chainField(fieldIdx + 1),
            onFail,
            bindingTargets,
          );
        };
        chainField(0);
        return;
      }

      case "variant": {
        // The enum object to tag-test: the scrutinee itself, or a payload
        // slot holding a nested enum value.
        let enumLocal = value.local;
        if (value.slot !== undefined) {
          const loaded = this.readMatchValue(value, "sub");
          if (loaded === undefined) {
            onMatch();
            return;
          }
          enumLocal = loaded;
        }
        const tagTemp = this.newTemp(I32_TYPE, "tag");
        const constTemp = this.newTemp(I32_TYPE, "tagVal");
        const cmpTemp = this.newTemp(BOOL_TYPE, "tagCmp");
        this.emit({ k: "enumTag", dst: tagTemp.index, local: enumLocal.index });
        this.emit({ k: "const", dst: constTemp.index, wasm: "i32", value: info.variantIndex });
        this.emit({
          k: "binop",
          dst: cmpTemp.index,
          op: "eq",
          wasm: "i32",
          lhs: tagTemp.index,
          rhs: constTemp.index,
        });

        const thenList: IrInstr[] = [];
        this.intoList(thenList, () => {
          const chainSlot = (slotIdx: number): void => {
            if (slotIdx >= info.fields.length) {
              onMatch();
              return;
            }
            const slot = info.def.variants[info.variantIndex]!.slots[slotIdx]!;
            this.emitPatternTests(
              info.fields[slotIdx]!,
              { local: enumLocal, slot: { index: slotIdx, offset: slot.offset }, type: slot.type },
              () => chainSlot(slotIdx + 1),
              onFail,
              bindingTargets,
            );
          };
          chainSlot(0);
        });
        const elseList: IrInstr[] = [];
        this.intoList(elseList, onFail);
        this.emit({ k: "if", cond: cmpTemp.index, then: thenList, else: elseList });
        return;
      }

      case "or": {
        this.emitOrPattern(info, value, onMatch, onFail, bindingTargets);
        return;
      }

      case "guarded":
        // Only the arm-level wrapper carries guards; a guarded info never
        // reaches the lowerer (the map stores the raw shape).
        onMatch();
        return;
    }
  }

  /**
   * Bind `name` to the whole value a pattern position matched — the `bind`
   * case's move, factored so the at-binding (`v @ sub`) rides the exact
   * same shapes: the or-pattern's shared local when one encloses, otherwise
   * a fresh arm-scope local declared from the matched value.
   */
  emitPatternBind(
    name: string,
    type: RhoType,
    value: MatchValue,
    bindingTargets: Map<string, IrLocal> | undefined,
  ): void {
    const shared = bindingTargets !== undefined ? bindingTargets.get(name) : undefined;
    if (shared !== undefined) {
      // Or-pattern alternative: store into the shared binding local
      // declared when the or was entered. The local's scope entry already
      // exists; only the value moves here.
      if (shared.wasm !== "none") {
        const temp = this.readMatchValue(value, `bind.${name}`);
        if (temp !== undefined) {
          this.emit({
            k: "storeLocal",
            dst: shared.index,
            src: temp.index,
            wasm: shared.wasm,
          });
        }
      }
      return;
    }
    const bindLocal = this.makeLocal(type, name, false, false);
    this.declareInScope(name, bindLocal);
    if (bindLocal.wasm !== "none") {
      const temp = this.readMatchValue(value, `bind.${name}`);
      if (temp !== undefined) {
        this.emit({ k: "declareLocal", local: bindLocal.index, init: temp.index });
      } else {
        this.emit({ k: "declareLocal", local: bindLocal.index });
      }
    } else {
      this.emit({ k: "declareLocal", local: bindLocal.index });
    }
  }

  /**
   * A slice pattern: the fixed prefix tests element-wise, the `..rest` tail
   * absorbs (or views) what is left. The length is a RUN-TIME check over the
   * dynamic shapes — a wrong length falls through to the next arm exactly
   * like a false guard (never traps); a fixed array's length is static, so
   * the checker refused the wrong shapes and no check emits at all. Element
   * reads ride the collection's own access helper: the array's checked get
   * (its bounds are already proven by the length check, so the helper's own
   * check never trips), the slice's unchecked expansion through the view's
   * (owner, start + i) words, and the fixed array's plain member reads.
   */
  emitSlicePattern(
    info: Extract<PatternInfo, { kind: "slice" }>,
    value: MatchValue,
    onMatch: () => void,
    onFail: () => void,
    bindingTargets?: Map<string, IrLocal>,
  ): void {
    const scrutType = value.type;
    const elem = info.elem;

    // One prefix element, read into a fresh temp of the element's own type
    // and handed to the sub-pattern as an ordinary MatchValue.
    const readElement = (read: (dst: IrLocal) => void): MatchValue => {
      const elemT = this.newTemp(elem, "sliceElem");
      read(elemT);
      return { local: elemT, type: elem };
    };

    if (isFixArray(scrutType)) {
      // Static length (checker-verified): every prefix element is a plain
      // member read, the rest absorbs silently — no run-time check at all.
      const chainElement = (i: number): void => {
        if (i >= info.prefix.length) {
          onMatch();
          return;
        }
        const elemMatch = readElement((dst) => {
          const fieldSpan = valueStructFieldSpan(scrutType.def, String(i));
          if (fieldSpan === undefined || fieldSpan.count === 0) return;
          const members = valueStructMembers(scrutType.def);
          for (let k = 0; k < fieldSpan.count; k++) {
            const m = members[fieldSpan.start + k]!;
            this.emit({
              k: "groupGet",
              dst: dst.index,
              src: value.local.index,
              member: fieldSpan.start + k,
              wasm: m.wasm,
              ...(fieldSpan.count > 1 ? { dstMember: k } : {}),
            });
          }
        });
        this.emitPatternTests(
          info.prefix[i]!,
          elemMatch,
          () => chainElement(i + 1),
          onFail,
          bindingTargets,
        );
      };
      chainElement(0);
      return;
    }

    const scrut = this.readMatchValue(value, "sliceScrut");
    if (scrut === undefined) {
      // The checker already reported the site; the arm matches by recovery.
      onMatch();
      return;
    }

    // The CURRENT length: the array's header count at +12 (the same word
    // every collection's len reads), or the view's own window (member 2).
    const lenT = this.newTemp(I32_TYPE, "slicePatLen");
    if (scrutType.kind === "array") {
      this.emit({ k: "loadField", dst: lenT.index, local: scrut.index, offset: 12, wasm: "i32", heap: false });
    } else {
      this.emit({ k: "groupGet", dst: lenT.index, src: scrut.index, member: 2, wasm: "i32" });
    }

    // The run-time length check: with a rest, at least the prefix; without,
    // exactly the prefix. A failure clears the arm's flag — the same
    // fall-through a false guard takes, never a trap.
    const count = this.emitConstI32(info.prefix.length, "slicePatCount");
    const fits = this.newTemp(BOOL_TYPE, "slicePatFits");
    this.emit({
      k: "binop",
      dst: fits.index,
      op: info.rest !== undefined ? "ge" : "eq",
      wasm: "i32",
      lhs: lenT.index,
      rhs: count.index,
    });
    const thenList: IrInstr[] = [];
    this.intoList(thenList, () => {
      const chainElement = (i: number): void => {
        if (i >= info.prefix.length) {
          this.emitRestBinding(info, scrut, lenT, scrutType, bindingTargets);
          onMatch();
          return;
        }
        const idxT = this.emitConstI32(i, "slicePatIdx");
        const heapFlag = this.emitConstI32(isHeap(elem) ? 1 : 0, "elemHeap");
        const elemMatch = readElement((dst) => {
          if (scrutType.kind === "array") {
            // The array get consumes its receiver (the checked helper's own
            // move-in shape), so every element read dups the scrutinee
            // fresh — the same one-dup-per-access shape `a[i]` lowers to.
            const arr = this.readMatchValue(value, "slicePatArr");
            if (arr === undefined) return;
            // An unboxed element boxes per read (the `s` get): the pattern's
            // element local owns a fresh struct — the receiver word rides
            // borrowed (the body never drops it; the read's dup is released
            // at the temp's end).
            const ubMatch = unboxedArrayElem(elem);
            if (ubMatch !== undefined) {
              const tagM = this.emitConstI32(ubMatch.structTypeId, "elemTag");
              this.emit({
                k: "call",
                dst: dst.index,
                func: unboxedHelperName("get", ubMatch.layout, false),
                args: [arr.index, idxT.index, tagM.index],
                borrowRecv: true,
                resultConv: this.f32ResultConv(elem),
              });
              return;
            }
            this.emit({
              k: "call",
              dst: dst.index,
              func: `rho_array_get${arrayElemSuffix(elem)}`,
              args: [arr.index, idxT.index, heapFlag.index],
              resultConv: this.f32ResultConv(elem),
            });
            return;
          }
          const { owner, addr } = this.emitSliceAccessParts(scrut, idxT, makeSpan(0, 0), false);
          if (isByteType(elem)) {
            this.emit({
              k: "call",
              dst: dst.index,
              func: "rho_bytes_get_unchecked",
              args: [owner.index, addr.index],
              borrowRecv: true,
            });
            return;
          }
          this.emit({
            k: "call",
            dst: dst.index,
            // The group family's `_b` twin: the view's owner word is a kept
            // reference under borrowRecv (the owned body's release would
            // free the array under the live match — the audit's finding).
            func: `rho_array_get${arrayElemSuffix(elem)}_unchecked${groupArrayLayout(elem) !== undefined ? "_b" : ""}`,
            args: [owner.index, addr.index, heapFlag.index],
            borrowRecv: true,
            resultConv: this.f32ResultConv(elem),
          });
        });
        this.emitPatternTests(
          info.prefix[i]!,
          elemMatch,
          () => chainElement(i + 1),
          onFail,
          bindingTargets,
        );
      };
      chainElement(0);
    });
    const elseList: IrInstr[] = [];
    this.intoList(elseList, onFail);
    this.emit({ k: "if", cond: fits.index, then: thenList, else: elseList });
  }

  /**
   * The `..rest` tail's binding: a `Slice[T]` view (owner, start, len) over
   * the matched region's remainder. Over an array the owner word borrows the
   * scrutinee's own reference (the match temp keeps ownership — the same law
   * an `xs[a..b]` view over a binding rides); over a slice the words are the
   * view's own owner and a re-based start, exactly a re-slice's assembly.
   */
  emitRestBinding(
    info: Extract<PatternInfo, { kind: "slice" }>,
    scrut: IrLocal,
    lenT: IrLocal,
    scrutType: RhoType,
    bindingTargets?: Map<string, IrLocal>,
  ): void {
    if (info.rest?.name === undefined || info.rest.type === undefined) return;
    // An enclosing or-pattern's shared local takes the view (its scope
    // entry exists); otherwise a fresh arm-scope local.
    const shared = bindingTargets !== undefined ? bindingTargets.get(info.rest.name) : undefined;
    const view = shared ?? this.makeLocal(info.rest.type, info.rest.name, false, false);
    if (shared === undefined) {
      this.declareInScope(info.rest.name, view);
      this.emit({ k: "declareLocal", local: view.index });
    }
    const ownerT = this.newTemp(I32_TYPE, "restOwner");
    let startT: IrLocal;
    if (scrutType.kind === "array") {
      this.emit({ k: "loadLocal", dst: ownerT.index, src: scrut.index, wasm: "i32", borrow: true });
      startT = this.emitConstI32(info.prefix.length, "restStart");
    } else {
      this.emit({ k: "groupGet", dst: ownerT.index, src: scrut.index, member: 0, wasm: "i32" });
      const baseT = this.newTemp(I32_TYPE, "restBase");
      this.emit({ k: "groupGet", dst: baseT.index, src: scrut.index, member: 1, wasm: "i32" });
      startT = this.newTemp(I32_TYPE, "restStart");
      this.emit({
        k: "binop",
        dst: startT.index,
        op: "add",
        wasm: "i32",
        lhs: baseT.index,
        rhs: this.emitConstI32(info.prefix.length, "restOff").index,
      });
    }
    const restLenT = this.newTemp(I32_TYPE, "restLen");
    this.emit({
      k: "binop",
      dst: restLenT.index,
      op: "sub",
      wasm: "i32",
      lhs: lenT.index,
      rhs: this.emitConstI32(info.prefix.length, "restOff").index,
    });
    this.emit({
      k: "groupInit",
      dst: view.index,
      fields: [
        { src: ownerT.index, wasm: "i32" },
        { src: startT.index, wasm: "i32" },
        { src: restLenT.index, wasm: "i32" },
      ],
    });
  }

  /**
   * Lower an or-pattern with a shared success path.
   *
   * Binding locals for every name bound across the alternatives are declared
   * once up front (nested or-patterns reuse them via `bindingTargets`); each
   * alternative is then tested in sequence, wrapped in `if (!matched)` so a
   * later alternative never runs after one matched. A matched alternative
   * stores its bindings into the shared locals and sets the flag; the body
   * (and guard) is materialized exactly once, after all alternatives, behind
   * the flag.
   *
   * Why the `!matched` wrappers matter for RC: when two alternatives share a
   * test prefix (`E.Pair(s, 1) | E.Pair(s, 2)`), an alternative can bind a
   * heap payload and then fail on a later slot. The next alternative's store
   * into the shared local sees the merged "maybe owned" state and the rc pass
   * inserts a defensive drop before the overwrite, so the abandoned partial
   * binding is released instead of leaked, and an unassigned slot (holding 0)
   * drops as a no-op. A single body emission also keeps every RC drop of the
   * body in one place.
   */
  emitOrPattern(
    info: Extract<PatternInfo, { kind: "or" }>,
    value: MatchValue,
    onMatch: () => void,
    onFail: () => void,
    outerTargets: Map<string, IrLocal> | undefined,
  ): void {
    const targets = outerTargets ?? new Map<string, IrLocal>();

    // Hoist one shared local per bound name (alternatives bind the same name
    // set with the same types — checker-enforced). Nested or-patterns find
    // their names already present and reuse these locals.
    const binds: Extract<PatternInfo, { kind: "bind" }>[] = [];
    this.collectOrBindings(info, binds);
    for (const bind of binds) {
      if (targets.has(bind.name)) continue;
      const local = this.makeLocal(bind.type, bind.name, false, false);
      this.emit({ k: "declareLocal", local: local.index });
      targets.set(bind.name, local);
      this.declareInScope(bind.name, local);
    }

    // The flag must be CLEARED every time the or-pattern is entered: a bare
    // `declareLocal` zero-stores only heap locals (the emitter relies on
    // wasm's function-entry zero init for scalars), so inside a loop the
    // declaration emits no code and iteration N reads iteration N-1's flag.
    // A stale 1 skips every alternative's test and the shared body then runs
    // against the previous iteration's bindings. The arm chain's `armOk`
    // carries the same explicit-init shape for the same reason.
    const flag = this.newTemp(BOOL_TYPE, "orMatched");
    const flagNo = this.newTemp(BOOL_TYPE, "orMatchedNo");
    this.emit({ k: "const", dst: flagNo.index, wasm: "i32", value: 0 });
    this.emit({ k: "declareLocal", local: flag.index, init: flagNo.index });

    for (const alt of info.alts) {
      const altList: IrInstr[] = [];
      this.intoList(altList, () => {
        this.emitPatternTests(
          alt,
          value,
          () => {
            const hit = this.newTemp(I32_TYPE, "orHit");
            this.emit({ k: "const", dst: hit.index, wasm: "i32", value: 1 });
            this.emit({ k: "storeLocal", dst: flag.index, src: hit.index, wasm: "i32" });
          },
          () => {
            // Fall through to the next alternative; the sequence continues
            // with the next emitted instruction.
          },
          targets,
        );
      });
      const tryTemp = this.newTemp(BOOL_TYPE, "orTry");
      this.emit({ k: "unop", dst: tryTemp.index, op: "not", wasm: "i32", src: flag.index });
      this.emit({ k: "if", cond: tryTemp.index, then: altList, else: [] });
    }

    // Shared success path: the guard and body run once, with whichever
    // alternative's bindings are in the shared locals.
    const thenList: IrInstr[] = [];
    this.intoList(thenList, onMatch);
    const elseList: IrInstr[] = [];
    this.intoList(elseList, onFail);
    this.emit({ k: "if", cond: flag.index, then: thenList, else: elseList });
  }

  /** Collect the shared bindings of an or-pattern; nested ors are transparent. */
  collectOrBindings(
    info: PatternInfo,
    out: Extract<PatternInfo, { kind: "bind" }>[],
  ): void {
    switch (info.kind) {
      case "bind":
        if (!out.some((b) => b.name === info.name)) out.push(info);
        return;
      case "typedBind":
        if (!out.some((b) => b.name === info.name)) {
          out.push({ kind: "bind", name: info.name, type: info.type });
        }
        return;
      case "variant":
      case "struct":
        for (const field of info.fields) this.collectOrBindings(field, out);
        return;
      case "or":
        for (const alt of info.alts) this.collectOrBindings(alt, out);
        return;
      case "at":
        // The at-binding joins the shared set exactly like a bind of its
        // whole value, beside whatever its sub-pattern binds.
        if (!out.some((b) => b.name === info.name)) {
          out.push({ kind: "bind", name: info.name, type: info.type });
        }
        this.collectOrBindings(info.inner, out);
        return;
      case "slice":
        for (const elemInfo of info.prefix) this.collectOrBindings(elemInfo, out);
        if (info.rest?.name !== undefined && info.rest.type !== undefined) {
          if (!out.some((b) => b.name === info.rest!.name)) {
            out.push({ kind: "bind", name: info.rest.name, type: info.rest.type });
          }
        }
        return;
      case "guarded":
        this.collectOrBindings(info.inner, out);
        return;
      default:
        return;
    }
  }

  /** Read the matched value into a fresh temp (dup'd when heap-typed). */
  readMatchValue(value: MatchValue, label: string): IrLocal | undefined {
    if (value.slot === undefined) {
      return this.readLocal(value.local, label);
    }
    const wasm = wasmOf(value.type);
    if (wasm === "none") return undefined;
    const temp = this.newTemp(value.type, label);
    this.emit({
      k: "loadPayload",
      dst: temp.index,
      local: value.local.index,
      slot: value.slot.index,
      offset: value.slot.offset,
      wasm: wasm as WasmVal,
      heap: isHeap(value.type),
    });
    return temp;
  }

  /** Build the literal value a `lit` pattern compares against. */
  emitPatternLiteral(info: Extract<PatternInfo, { kind: "lit" }>): IrLocal | undefined {
    const lit = info.lit;
    const wasm = wasmOf(info.type);
    if (wasm === "none") return undefined;
    const temp = this.newTemp(info.type, "litPat");
    switch (lit.kind) {
      case "IntLitExpr":
        this.emit({
          k: "const",
          dst: temp.index,
          wasm,
          value: wasm === "i64" ? lit.value : Number(lit.value),
        });
        return temp;
      case "FloatLitExpr":
        // The emitter rounds to the literal's target width (f32/f64), the
        // same rounding the scrutinee expression got, so equal spellings
        // compare equal; NaN never compares equal to any literal.
        this.emit({ k: "const", dst: temp.index, wasm, value: lit.value });
        return temp;
      case "BoolLitExpr":
        this.emit({ k: "const", dst: temp.index, wasm: "i32", value: lit.value ? 1 : 0 });
        return temp;
      case "CharLitExpr":
        this.emit({ k: "const", dst: temp.index, wasm: "i32", value: lit.value });
        return temp;
      case "StringLitExpr": {
        const entry = this.addString(lit.value);
        this.emit({ k: "loadStaticString", dst: temp.index, dataOffset: entry.offset, len: entry.len });
        return temp;
      }
    }
  }

  /** Evaluate an arm body once its pattern has matched, writing `dst` if present. */
  emitArmBody(arm: MatchArm, dst: IrLocal | undefined): void {
    this.pushScope();
    if (dst !== undefined) {
      const bodyType = this.typeOf(arm.body);
      if (isUnitType(bodyType)) {
        this.evalExpr(arm.body, undefined);
        // Zero of the destination slot's own type (see lowerValueBlock).
        this.emit({ k: "const", dst: dst.index, wasm: dst.wasm === "none" ? "i32" : dst.wasm, value: 0 });
      } else if (arm.body.kind === "BlockExpr" && blockDiverges(arm.body)) {
        // The body always exits (return/break/continue), so it produces no
        // value: run it for its effects and leave the carrier untouched. The
        // zero-store the value path would emit sits after the body's `return`,
        // where the RC verifier skips it as unreachable — a later arm's
        // completed path or the code after the match would then read a
        // carrier that is uninitialized on every merged live path (E0900).
        this.evalExpr(arm.body, undefined);
      } else {
        const bodyTemp = this.evalToTemp(arm.body, "armBody");
        if (bodyTemp !== undefined) {
          this.emit({
            k: "storeLocal",
            dst: dst.index,
            src: bodyTemp.index,
            wasm: wasmOf(bodyType) as WasmVal,
          });
        }
      }
    } else {
      this.evalExpr(arm.body, undefined);
    }
    this.popScope();
  }
};
}
