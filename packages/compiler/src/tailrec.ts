/**
 * Self- and mutual-tail-recursion elimination: an IR pass between lowering
 * and rc-insert.
 *
 * ## Self tail recursion
 *
 * A call a function makes to ITSELF is a tail call when its result flows to the
 * function's return value unchanged — `return f(...)`, the function's trailing
 * expression, or the same position inside an if/else arm. In a match only the
 * unguarded catch-all arm qualifies in expression position; every other match
 * arm (literal, variant, struct, guarded) qualifies only via `return f(...)`.
 * When EVERY self-call of a function is a tail call,
 * the whole body is wrapped in one `while` loop and each tail call becomes:
 * bind the call arguments to the parameter locals, then `continue` back to the
 * function entry. The function's result still flows from wherever the original
 * tail-call result would have flowed (the carrier local is unchanged), so the
 * rc-insert pass and the emitted code see an ordinary loop with ordinary
 * returns.
 *
 * ## Mutual tail recursion (SCC elimination)
 *
 * The rewrite generalizes to a strongly-connected component of the module's
 * direct-call graph whose intra-component edges are ALL tail calls. The
 * qualification law: every direct `call` a member makes to a fellow member
 * (itself included) must be a tail call in the sense above AND pass site
 * validation. Any other intra-SCC edge — a call under further computation, a
 * call inside a member's `while` body, a call whose argument shape cannot be
 * re-bound safely — disqualifies the WHOLE component: every member keeps
 * plain recursion and stays depth-bound. That is the honest wall of the 0.1.x
 * lowering; the fallback stays correct, and a run that needs unbounded depth
 * through a disqualified component traps at the configured depth limit (it
 * never misexecutes). Self-recursion inside a disqualified component's
 * members still eliminates through the singleton path below, exactly as
 * before this pass learned about components.
 *
 * Lowering (the per-SCC trampoline shape; chosen over folding every member's
 * body into each member's own loop, which would duplicate all N bodies N
 * times — here each body appears once, the dispatch is one selector compare
 * per member per iteration, and the only extra cost is one ordinary call
 * frame per SCC ENTRY, amortized to nothing across the loop's intra-SCC
 * iterations): a hidden function `$tco$<member module indices>` is appended
 * to the module. Its parameters are the concatenation of every member's
 * movable (Wasm-carrying) parameters in module order, plus a final i32
 * selector `$tco.mode` naming the member whose body to run. The body is one
 * wrapper `while` — the exact shape the self rewrite emits — whose body
 * dispatches on the selector with one `const` + `binop eq` + `if` per member,
 * and each branch holds that member's body remapped onto the hidden
 * function's locals (the same wholesale remap the inliner's body mapper
 * applies) and rewritten exactly like the self rewrite: an intra-SCC tail
 * call becomes the re-binding `storeLocal` moves into the CALLEE's parameter
 * slots, a `storeLocal` of the selector, and a `continue`. Each original
 * member keeps its name, signature, export and funcref-table identity and
 * becomes a thin entry wrapper: its movable parameters move into the hidden
 * function's own parameter slots at one ordinary `call`, the OTHER members'
 * slots receive zero constants (a null reference for heap slots, whose drop
 * is the documented no-op), the selector receives the member's index, and the
 * wrapper returns the hidden function's result. A member's `return` inside
 * the loop returns from the hidden function to its wrapper and on to the
 * caller unchanged. All members of a qualified SCC share one return shape —
 * every intra-SCC edge is a well-typed tail call, which forces the callee's
 * return onto the caller's, and connectivity spreads it across the
 * component — so the shared return is well formed.
 *
 * Zero new IR instruction kinds: the dispatch, the re-binds, the back-edges
 * and the entries are `const`/`binop`/`if`/`storeLocal`/`continue`/`call`.
 *
 * RC discipline: parameters crossing member boundaries move exactly as
 * ordinary call arguments do — the wrapper's `call` transfers them, a
 * re-binding store transfers them across a member boundary, and every
 * reference a store overwrites is released by rc-insert's overwrite law, so
 * the pass inserts no dup and no drop of its own; `verifyRcBalance` is the
 * referee. The hidden function's slots are its own frame parameters (defined
 * at entry, like every callee frame), the null seeds drop as no-ops, stale
 * slots of non-running members release at their next re-binding or at the
 * hidden function's return, and per-iteration temporaries release at the
 * `continue` exactly like the bodies of lowered `while` statements.
 *
 * Tail positions covered: the trailing expression, `return f(...)`, if/else
 * branches, match arms (both expression arms through the carrier chain and
 * block-body arms through the lowered arm-skip suffix — see
 * `scanTransparentSkip`), and the same positions in unit functions.
 *
 * Bail conditions (the recursion keeps its depth bound, which stays correct):
 * - any self-call or intra-SCC call that is not in tail position. A call
 *   inside a `while` body is never one: control there returns to the loop
 *   head, not the function exit, so there is no tail position of the function
 *   inside a loop (and an inserted back-edge would bind to the innermost loop
 *   anyway);
 * - any parameter whose value is captured by a closure created inside the
 *   function (checked per SCC member, disqualifying the whole component).
 *   Investigated for 0.1.x: value captures copy at `allocClosure` time, so
 *   re-binding the parameter slot each iteration looks equivalent — but the
 *   proof has to hold across rc-insert's capture dups, the re-binding drops
 *   of overwritten heap slots, and the back-edge frame drops together. That
 *   analysis is not worth its risk for the few capturing tail-recursive
 *   functions out there, so the bail stays (lifting it later only widens
 *   coverage; the bail itself is conservative, not load-bearing);
 * - a call whose argument locals overlap the slots the re-binding overwrites,
 *   whose arity does not match the movable parameters, or (SCC policy only —
 *   the inliner carries the same defensive law) whose arguments are not
 *   pairwise distinct. The lowerer always evaluates arguments into fresh
 *   distinct temporaries, so none of these ever fire on lowered code;
 * - a non-unit function (or member) without a trailing return carrier, an
 *   extern declaration, a v128 parameter (the zero seed has no constant
 *   form), or a component whose member count exceeds the fuse bound
 *   (MAX_SCC_FUSE_MEMBERS — the fused shape's output IR is quadratic in
 *   members) or whose summed body exceeds the instruction bound.
 *
 * Devirtualization thunks (`fnref$...`, `mval$...`) and hoisted closure bodies
 * carry no special casing: they are ordinary graph nodes, and a component
 * that genuinely reaches one through DIRECT calls transforms like any other.
 * The pass runs on monomorphized instances, so generic self-recursion is
 * handled on the concrete IR (instance bodies call their own mangled name).
 *
 * Interaction with rc-insert: parameter locals of heap type are re-bound with
 * `storeLocal`, for which rc-insert drops the overwritten reference; loop
 * frames release their per-iteration temporaries at `continue` exactly like
 * the bodies of lowered `while` statements. `verifyRcBalance` stays green:
 * the verifier treats a `while` whose body always terminates as terminating
 * (control never passes such a loop), which both this pass's wrapper loops
 * always satisfy — every dispatch arm ends in a `continue`, a `return`, or
 * the unreachable selector default.
 *
 * Determinism: the graph's adjacency lists follow module order, the Tarjan
 * walk follows them, members of a component are processed in module order,
 * and every fresh local and temp is allocated in that walk's order —
 * identical input produces byte-identical output.
 */

import { IrFunc, IrInstr, IrLocal, IrModule } from "./ir.js";
import { RhoType, WasmVal } from "./types.js";

/** Carrier sentinel: the unit value (a call or return with no payload local). */
const VOID = -1;
/** Carrier sentinel: an unknown producer (the result of an `if` expression). */
const ANY = -2;

/** Type of the wrapper loop's constant-true condition local. */
const BOOL_TYPE: RhoType = { kind: "prim", name: "bool", wasm: "i32", heap: false };
/** Type of the SCC trampoline's fn-selector local and its compare temps. */
const I32_TYPE: RhoType = { kind: "prim", name: "i32", wasm: "i32", heap: false };

export interface TailRecResult {
  /**
   * Names of the functions whose recursion became a loop: self-rewritten
   * functions, and the entry wrappers of eliminated mutual-recursion
   * components (the component's shared loop lives in the appended
   * `$tco$...` function).
   */
  transformed: string[];
}

/**
 * Whether normal control flow through `list` always terminates (return, break,
 * continue, unreachable, or an `if` whose branches all terminate). `while` and
 * plain statements fall through. Decides whether the instruction suffix
 * after an `if` (the carrier moves and the trailing `return`) is still
 * reachable after tail calls inside the branches became `continue`s.
 */
function listTerminates(list: IrInstr[]): boolean {
  for (const instr of list) {
    switch (instr.k) {
      case "return":
      case "brk":
      case "continue":
      case "unreachable":
        return true;
      case "if":
        if (listTerminates(instr.then) && listTerminates(instr.else)) return true;
        break;
      case "switch":
        if (instr.cases.every((c) => listTerminates(c.body)) && listTerminates(instr.fallback)) return true;
        break;
      default:
        break;
    }
  }
  return false;
}

interface Scan {
  /** Whether the suffix moves the carrier to the function's return. */
  ok: boolean;
  /**
   * The local whose value the suffix consumes: the carrier the producer (call
   * result or `if` result) must write, or the inherited target when the suffix
   * is empty and completion flows straight to the parent continuation.
   */
  entry: number;
  /** Exclusive end of the consumed suffix (moves plus the trailing return). */
  end: number;
}

/**
 * Scan the suffix of `list` starting at `from`: a chain of `storeLocal` moves
 * beginning at carrier `cur` (or an unknown carrier when `cur === ANY`) and
 * ending at the function's return instruction. `target` is the function's
 * result carrier (the returned local, or VOID for a unit function); `endOk`
 * says whether running off the end of `list` counts as reaching that return
 * (true inside lists whose parent continuation was already validated, and at
 * the top level of a unit function, where falling off the body IS the return).
 */
function scanSuffix(list: IrInstr[], from: number, cur: number, target: number, endOk: boolean): Scan {
  let carrier = cur;
  let entry: number | undefined = undefined;
  let i = from;
  while (i < list.length) {
    const instr = list[i]!;
    if (instr.k === "storeLocal" && instr.src !== VOID && (carrier === ANY || carrier === instr.src)) {
      if (entry === undefined) entry = carrier === ANY ? instr.src : cur;
      carrier = instr.dst;
      i++;
      continue;
    }
    if (instr.k === "return") {
      const final = instr.src === undefined ? VOID : instr.src;
      if (carrier === ANY) carrier = final;
      if (entry === undefined) entry = carrier;
      // An explicit `return` of the carrier is a tail position in its own
      // right — the call's (possibly moved) value leaves the function right
      // there, whether or not it is the function's single trailing return
      // (e.g. `return f(...);` inside a match arm, where the call writes the
      // return temp rather than the match's result local). A bare return is
      // the tail position of a unit function.
      const ok = instr.src === undefined ? carrier === VOID && target === VOID : final === carrier;
      return { ok, entry, end: i + 1 };
    }
    // Any other instruction (a second write, control flow, a computation)
    // breaks the chain: the producer's value would not reach the return.
    return { ok: false, entry: target, end: from };
  }
  // Ran off the end: the parent continuation (already validated when endOk)
  // takes the carrier over unchanged.
  if (entry === undefined) entry = carrier === ANY ? target : carrier;
  return { ok: endOk && (carrier === ANY || carrier === target), entry, end: list.length };
}

/**
 * Deep count of every direct call to `name` in the instruction tree. Walks
 * with an explicit stack: lowered match arms nest one `if` per arm, so a
 * recursive walk would overflow the compiler stack on very large matches.
 */
function countSelfCalls(list: IrInstr[], name: string): number {
  let n = 0;
  const stack: IrInstr[][] = [list];
  while (stack.length > 0) {
    const instrs = stack.pop()!;
    for (const instr of instrs) {
      if (instr.k === "call") {
        if (instr.func === name) n++;
      } else if (instr.k === "if") {
        stack.push(instr.then, instr.else);
      } else if (instr.k === "switch") {
        stack.push(...instr.cases.map((c) => c.body), instr.fallback);
      } else if (instr.k === "while") {
        stack.push(instr.condInstrs, instr.body);
      }
    }
  }
  return n;
}

/**
 * Deep count of every direct call to one of `names` — the intra-component
 * call sites an SCC rewrite must account for. Same walk shape as
 * `countSelfCalls`.
 */
function countCallsTo(list: IrInstr[], names: ReadonlySet<string>): number {
  let n = 0;
  const stack: IrInstr[][] = [list];
  while (stack.length > 0) {
    const instrs = stack.pop()!;
    for (const instr of instrs) {
      if (instr.k === "call") {
        if (names.has(instr.func)) n++;
      } else if (instr.k === "if") {
        stack.push(instr.then, instr.else);
      } else if (instr.k === "switch") {
        stack.push(...instr.cases.map((c) => c.body), instr.fallback);
      } else if (instr.k === "while") {
        stack.push(instr.condInstrs, instr.body);
      }
    }
  }
  return n;
}

/** Collect every instruction that writes `local`, through nesting. */
function writesOf(list: IrInstr[], local: number, into: IrInstr[]): void {
  for (const instr of list) {
    if (instr.k === "declareLocal") {
      if (instr.local === local) into.push(instr);
    } else if (instr.k === "storeLocal") {
      if (instr.dst === local) into.push(instr);
    } else if (instr.k === "if") {
      writesOf(instr.then, local, into);
      writesOf(instr.else, local, into);
    } else if (instr.k === "switch") {
      for (const c of instr.cases) writesOf(c.body, local, into);
      writesOf(instr.fallback, local, into);
    } else if (instr.k === "while") {
      writesOf(instr.condInstrs, local, into);
      writesOf(instr.body, local, into);
    }
  }
}

/** How many instructions in `list` (nested) write `local`. */
function countWrites(list: IrInstr[], local: number): number {
  const into: IrInstr[] = [];
  writesOf(list, local, into);
  return into.length;
}

/**
 * Whether a self-call whose value was just moved into the carrier may treat a
 * following `if (armOk) { return carrier } else { ... }` suffix as transparent
 * — i.e. skip it and re-enter the function directly.
 *
 * This is the shape the lowerer gives every non-final match arm: the arm's
 * dispatch is `if (pattern) { body } else { ok <- false }`, followed by
 * `if (ok) { return <carrier> } else { <next arm> }`, where `ok` is a compiler
 * temporary initialized from a constant-true temp and only ever cleared (from
 * a constant-false temp) as the whole else of a dispatch if. On the path where
 * the arm body completed, `ok` is therefore still true, the suffix returns the
 * carrier unchanged, and a tail call in the body can re-enter the function
 * without running the suffix — exactly what `continue` does. The suffix itself
 * stays for the not-matched paths, which the rewrite never touches.
 *
 * The structural check verifies the discipline so the argument above holds on
 * its own terms: the only writes to `ok` in the list are its constant-true
 * initialization (before the suffix) and whole-else clears of dispatch ifs
 * whose branches never write it. Anything else — user code shaped like this,
 * or a future lowering change — fails the check and the call is simply not
 * rewritten (the pass bails through the site count, keeping plain recursion).
 */
function scanTransparentSkip(
  list: IrInstr[],
  from: number,
  locals: IrLocal[],
): { carrier: number } | undefined {
  const skip = list[from];
  if (skip === undefined || skip.k !== "if") return undefined;
  if (skip.then.length !== 1) return undefined;
  const ret = skip.then[0]!;
  if (ret.k !== "return") return undefined;
  const carrier = ret.src === undefined ? VOID : ret.src;

  // The flag must be a compiler temp: parameters and declared locals are user
  // names whose values user code shapes arbitrarily.
  const flagLocal = locals[skip.cond];
  if (flagLocal === undefined || flagLocal.isParam || !flagLocal.isTemp) return undefined;

  // The flag's write discipline, over this list: exactly one initialization
  // (before the skip), and clears only as the entire else of a dispatch if
  // whose branches never write the flag. Then no path through an arm body can
  // have cleared the flag, so it is still true at the skip.
  let sawInit = false;
  for (let i = 0; i < list.length; i++) {
    const instr = list[i]!;
    if (instr.k === "declareLocal" && instr.local === skip.cond) {
      if (sawInit || i > from) return undefined;
      if (instr.init === undefined) return undefined;
      const defs: IrInstr[] = [];
      for (const cand of list) {
        if (cand.k === "const" && cand.dst === instr.init) defs.push(cand);
      }
      if (defs.length !== 1 || defs[0]!.k !== "const" || defs[0]!.value !== 1) return undefined;
      sawInit = true;
      continue;
    }
    if (instr.k === "storeLocal" && instr.dst === skip.cond) {
      return undefined; // a top-level store: not a sanctioned dispatch clear
    }
    if (instr.k === "if") {
      const thenWrites = countWrites(instr.then, skip.cond);
      if (thenWrites > 0) return undefined;
      const elseWrites = countWrites(instr.else, skip.cond);
      if (elseWrites === 0) continue;
      if (
        elseWrites === 1 &&
        instr.else.length === 1 &&
        instr.else[0]!.k === "storeLocal" &&
        instr.else[0]!.dst === skip.cond
      ) {
        continue; // the sanctioned clear
      }
      return undefined; // deeper writes: reject
    }
    if (instr.k === "switch") {
      // The match dispatch's arms: any write of the skip flag inside one
      // (beyond a single sanctioned top-level clear per arm) refuses.
      const arms = [...instr.cases.map((c) => c.body), instr.fallback];
      for (const arm of arms) {
        const armWrites = countWrites(arm, skip.cond);
        if (armWrites === 0) continue;
        if (
          armWrites === 1 &&
          arm.length === 1 &&
          arm[0]!.k === "storeLocal" &&
          arm[0]!.dst === skip.cond
        ) {
          continue; // the sanctioned clear
        }
        return undefined; // deeper writes: reject
      }
    }
    if (instr.k === "while") {
      if (countWrites(instr.condInstrs, skip.cond) > 0) return undefined;
      if (countWrites(instr.body, skip.cond) > 0) return undefined;
    }
  }
  if (!sawInit) return undefined;
  return { carrier };
}

/**
 * Conservative bail detector: whether any closure created anywhere in `fn`
 * captures a value that was read straight out of a parameter local (the
 * lowerer's capture patterns source captures via `loadLocal` copies,
 * `storeLocal` moves, or the parameter slot itself). Captures of computed
 * values do not bail.
 */
function paramCapturedByClosure(fn: IrFunc): boolean {
  const derived = new Set<number>(fn.params.map((p) => p.index));
  const walk = (instrs: IrInstr[]): boolean => {
    for (const instr of instrs) {
      if (instr.k === "allocClosure") {
        if (instr.captures.some((c) => derived.has(c.src))) return true;
      } else if (instr.k === "loadLocal" || instr.k === "storeLocal") {
        if (derived.has(instr.src)) derived.add(instr.dst);
      }
      if (instr.k === "if") {
        if (walk(instr.then) || walk(instr.else)) return true;
      } else if (instr.k === "switch") {
        for (const c of instr.cases) {
          if (walk(c.body)) return true;
        }
        if (walk(instr.fallback)) return true;
      } else if (instr.k === "while") {
        if (walk(instr.condInstrs) || walk(instr.body)) return true;
      }
    }
    return false;
  };
  return walk(fn.body);
}

/**
 * The per-rewrite tail-call policy: which callees count as rewritable tail
 * targets, how their arguments re-bind, and which slots a re-binding must
 * never read. The self rewrite and the SCC rewrite share the body walker;
 * they differ exactly here.
 */
interface SitePolicy {
  /**
   * Movable-arity (Wasm-carrying parameter count) of a rewritable tail
   * callee; negative when the name is not one.
   */
  arity(callee: string): number;
  /**
   * Slots a re-binding's stores overwrite (the callee's parameter slots): an
   * argument naming any of them would be consumed by a sibling store before
   * its own store reads it, so the site bails. The self policy names the
   * function's own parameter slots; the SCC policy names every shared slot of
   * the hidden trampoline function.
   */
  forbiddenArgs: ReadonlySet<number>;
  /** The re-binding stores for one validated tail call (before the `continue`). */
  moves(call: Extract<IrInstr, { k: "call" }>): IrInstr[];
  /**
   * Extra site validity beyond the shared checks. The SCC policy carries the
   * inliner's pairwise-distinct argument law (two stores reading one local
   * would transfer it twice) as a defensive check; the self policy carries
   * none — the shared checks are complete for it, since lowered call
   * arguments are always fresh distinct temporaries.
   */
  extraValid?(call: Extract<IrInstr, { k: "call" }>): boolean;
}

class BodyTransformer {
  private readonly fn: IrFunc;
  private readonly policy: SitePolicy;
  /** Number of tail calls actually rewritten (sites become `continue`s). */
  sites = 0;

  constructor(fn: IrFunc, target: number, topEndOk: boolean, policy: SitePolicy) {
    this.fn = fn;
    this.policy = policy;
  }

  /**
   * Whether a positionally-tail call may be rewritten: fixed arity over the
   * callee's movable parameters, no per-argument Wasm conversions (never
   * present on user-function calls), no argument local that names a slot the
   * re-binding overwrites (the lowerer always evaluates arguments into fresh
   * temporaries; enforcing this keeps the sequential re-binding order safe),
   * and the policy's own extra law.
   */
  private validSite(instr: Extract<IrInstr, { k: "call" }>): boolean {
    if (instr.args.length !== this.policy.arity(instr.func)) return false;
    if (instr.argConv !== undefined && instr.argConv.some((c) => c !== undefined)) return false;
    for (const arg of instr.args) {
      if (this.policy.forbiddenArgs.has(arg)) return false;
    }
    if (this.policy.extraValid !== undefined && !this.policy.extraValid(instr)) return false;
    return true;
  }

  /**
   * Rewrite `list` in tail position context: `target` is the function-result
   * carrier this list's normal completion must produce, `endOk` whether
   * running off the end of the list reaches the function's return, and
   * `inLoop` whether this list sits inside a `while` loop. The `continue`
   * instruction binds to the NEAREST enclosing loop, so a back-edge emitted
   * inside a user loop would jump to that loop instead of the function entry
   * (skipping everything between the two): no site is rewritten there, which
   * bails the whole rewrite through the site count.
   */
  transformList(list: IrInstr[], target: number, endOk: boolean, inLoop: boolean): IrInstr[] {
    const out: IrInstr[] = [];
    let i = 0;
    while (i < list.length) {
      const instr = list[i]!;

      if (instr.k === "call" && this.policy.arity(instr.func) >= 0 && !inLoop) {
        const carrier = instr.dst === undefined ? VOID : instr.dst;
        const scan = scanSuffix(list, i + 1, carrier, target, endOk);
        if (scan.ok && this.validSite(instr)) {
          out.push(...this.policy.moves(instr));
          out.push({ k: "continue" });
          this.sites++;
          i = scan.end;
          continue;
        }
      }

      if (instr.k === "if") {
        // The branches' completions flow into the suffix after the if; when
        // that suffix moves the if-result to the function's return, the
        // branches inherit tail status with the suffix's entry carrier. When
        // the suffix is a lowered match's arm-skip — `if (ok) { return
        // <carrier> } else { <next arms> }` with the flag discipline proven —
        // a completed arm body returns the carrier unchanged too, so the
        // branches still inherit tail status (the suffix stays for the
        // not-matched paths; the rewritten branch never reaches it).
        const chain = !inLoop ? scanSuffix(list, i + 1, ANY, target, endOk) : { ok: false, entry: VOID, end: i + 1 };
        const skip = chain.ok || inLoop ? undefined : scanTransparentSkip(list, i + 1, this.fn.locals);
        let thenList: IrInstr[];
        let elseList: IrInstr[];
        if (chain.ok) {
          thenList = this.transformList(instr.then, chain.entry, true, inLoop);
          elseList = this.transformList(instr.else, chain.entry, true, inLoop);
        } else if (skip !== undefined) {
          thenList = this.transformList(instr.then, skip.carrier, true, inLoop);
          elseList = this.transformList(instr.else, VOID, false, inLoop);
        } else {
          thenList = this.transformList(instr.then, VOID, false, inLoop);
          elseList = this.transformList(instr.else, VOID, false, inLoop);
        }
        out.push({ k: "if", cond: instr.cond, then: thenList, else: elseList });
        // When every branch path terminates (tail calls became `continue`s,
        // or the branches returned explicitly), the suffix's trailing return
        // is unreachable: dropping it keeps the carrier locals from being
        // read after their writers became back-edges. Otherwise the suffix
        // stays and serves the fall-through paths that still produce a value.
        if (chain.ok && !(listTerminates(thenList) && listTerminates(elseList))) {
          for (let j = i + 1; j < chain.end; j++) out.push(list[j]!);
        }
        i = chain.ok ? chain.end : i + 1;
        continue;
      }

      if (instr.k === "switch") {
        // The match dispatch's arms inherit the suffix's carrier the same way
        // an `if`'s branches do (an arm's completed body returns the carrier;
        // the suffix after the dispatch serves the not-matched paths).
        const chain = !inLoop ? scanSuffix(list, i + 1, ANY, target, endOk) : { ok: false, entry: VOID, end: i + 1 };
        const arms = instr.cases.map((c) => ({
          body: this.transformList(c.body, chain.ok ? chain.entry : VOID, chain.ok, inLoop),
        }));
        const fallback = this.transformList(instr.fallback, chain.ok ? chain.entry : VOID, chain.ok, inLoop);
        out.push({ k: "switch", cond: instr.cond, base: instr.base, cases: arms, fallback });
        if (chain.ok && !([...arms.map((a) => a.body), fallback].every(listTerminates))) {
          for (let j = i + 1; j < chain.end; j++) out.push(list[j]!);
        }
        i = chain.ok ? chain.end : i + 1;
        continue;
      }

      if (instr.k === "while") {
        // Nothing inside a loop may become a back-edge: the loop iterates or
        // exits past the instruction, and an inserted `continue` there would
        // re-enter this loop, not the function entry.
        out.push({
          k: "while",
          condInstrs: this.transformList(instr.condInstrs, VOID, false, true),
          cond: instr.cond,
          body: this.transformList(instr.body, VOID, false, true),
        });
        i++;
        continue;
      }

      out.push(instr);
      i++;
    }
    return out;
  }
}

/**
 * Functions above this many instructions keep plain recursion even when every
 * self-call is a tail call. The rewritten body is one `while` whose body holds
 * the whole original function, and engine code generators size their code
 * objects from the loop body — a body of tens of thousands of instructions can
 * cross V8's single-code-object limit and abort instantiation outright, where
 * the same instructions as plain recursion (one frame per arm chain, no
 * wrapper) compile fine. Ordinary transformed functions are two to three
 * orders of magnitude below this; the guard only ever engages for
 * machine-generated monsters. The SCC rewrite sums the same bound over the
 * component's bodies, since its trampoline loop holds all of them.
 */
const MAX_TRANSFORM_INSTRS = 25_000;

/**
 * Components above this many members keep plain recursion even when every
 * intra-component edge is a validated tail call. The fused one-switch shape
 * is quadratic in the component's size by construction: the trampoline's
 * parameter list is the union of every member's movable slots, so each of
 * the N entry wrappers seeds the other N-1 members' slots with zero
 * constants (N x N instructions of output IR), and the selector dispatch is
 * a compare chain one arm per member, an O(N) cost on every hop at run
 * time. An N-member chain drives the shape home (opt=none, before this
 * bound): the pass's output IR held 168k / 656k / 2.59M instructions at
 * N=400/800/1600
 * — four times per doubling — and the full compile read 342ms / 1298ms at
 * N=400/800 at opt=speed. Below the bound both costs are small (64 members:
 * at most ~4k seed instructions, at most 64 compares per hop), so the
 * transform keeps everything a hand-written or generated state machine
 * plausibly has; above it the module keeps plain recursion — the same
 * depth-bound honest wall as every other disqualification, where a run
 * needing unbounded depth traps at the configured depth limit and never
 * misexecutes. The bound is a constant, so the decision is deterministic:
 * identical input always takes the same path.
 */
const MAX_SCC_FUSE_MEMBERS = 64;

/** Flattened instruction count of a body (explicit stack, like countSelfCalls). */
function countInstrs(list: IrInstr[]): number {
  let n = 0;
  const stack: IrInstr[][] = [list];
  while (stack.length > 0) {
    const instrs = stack.pop()!;
    for (const instr of instrs) {
      n++;
      if (instr.k === "if") stack.push(instr.then, instr.else);
      else if (instr.k === "switch") stack.push(...instr.cases.map((c) => c.body), instr.fallback);
      else if (instr.k === "while") stack.push(instr.condInstrs, instr.body);
    }
  }
  return n;
}

/**
 * The self-rewrite policy: a rewritable tail call is this function's own,
 * and the re-binding stores every movable parameter from the call's
 * arguments.
 */
function selfPolicy(fn: IrFunc): SitePolicy {
  const movableParams = fn.params.filter((p) => p.wasm !== "none");
  const paramIndices = new Set(fn.params.map((p) => p.index));
  return {
    arity: (callee) => (callee === fn.name ? movableParams.length : -1),
    forbiddenArgs: paramIndices,
    moves: (call) =>
      movableParams.map((param, i) => ({
        k: "storeLocal" as const,
        dst: param.index,
        src: call.args[i]!,
        wasm: param.wasm as WasmVal,
      })),
  };
}

/**
 * Convert one function's self-recursion to a loop. Returns whether the
 * function was transformed.
 */
function tryTransformFn(fn: IrFunc): boolean {
  const selfCalls = countSelfCalls(fn.body, fn.name);
  if (selfCalls === 0) return false;
  if (paramCapturedByClosure(fn)) return false;
  // A mut method's receiver is a BORROWED parameter: the caller keeps
  // ownership of the slot, so the transform's `storeLocal` re-binding (which
  // rc-insert pairs with a drop of the overwritten reference) must never
  // touch it. Plain self-recursion stays correct; the borrowed receiver is
  // simply re-read on every recursive call.
  if (fn.params.some((p) => p.borrowedRecv === true)) return false;
  // A value-struct `mut self` method's writeback channel: the transform's
  // plain-return carrier answers only the declared result, so the extra
  // self members a tail call would have to hand back have no path — the
  // function keeps plain recursion.
  if (fn.extraResult !== undefined) return false;
  if (countInstrs(fn.body) > MAX_TRANSFORM_INSTRS) return false;

  // The function's result carrier: the local of the trailing `return`, or the
  // unit value. Without it no call can be a tail call.
  const isUnit = fn.wasmRet === "none";
  let target = VOID;
  let topEndOk = false;
  if (isUnit) {
    // Falling off the end of a unit function's body is the implicit return.
    topEndOk = true;
  } else {
    const last = fn.body[fn.body.length - 1];
    if (last !== undefined && last.k === "return" && last.src !== undefined) {
      target = last.src;
    } else {
      return false;
    }
  }

  const transformer = new BodyTransformer(fn, target, topEndOk, selfPolicy(fn));
  const loopBody = transformer.transformList(fn.body, target, topEndOk, false);
  // A positionally-tail self-call that failed site validation (or any
  // non-tail self-call) leaves the count short: bail, keep plain recursion.
  if (transformer.sites !== selfCalls) return false;

  // The wrapper loop body must terminate on every path so control never falls
  // into another iteration without an explicit back-edge.
  if (!listTerminates(loopBody)) {
    loopBody.push(isUnit ? { k: "return" } : { k: "unreachable" });
  }

  const cond: IrLocal = {
    index: fn.locals.length,
    name: "$tco.cond",
    type: BOOL_TYPE,
    wasm: "i32",
    heap: false,
    isParam: false,
    isTemp: true,
  };
  fn.locals.push(cond);

  const loop: IrInstr = {
    k: "while",
    condInstrs: [{ k: "const", dst: cond.index, wasm: "i32", value: 1 }],
    cond: cond.index,
    body: loopBody,
  };
  fn.body = [loop];
  // Wasm validation needs the result value on the stack at function end; the
  // loop never exits, so a trailing unreachable satisfies the validator.
  if (!isUnit) fn.body.push({ k: "unreachable" });
  return true;
}

/**
 * Direct callees of `list` that name known module functions, deduped in
 * first-occurrence order (the same walk coverage as `countSelfCalls`).
 */
function directCallees(list: IrInstr[], known: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const stack: IrInstr[][] = [list];
  while (stack.length > 0) {
    const instrs = stack.pop()!;
    for (const instr of instrs) {
      if (instr.k === "call") {
        if (known.has(instr.func) && !seen.has(instr.func)) {
          seen.add(instr.func);
          out.push(instr.func);
        }
      } else if (instr.k === "if") {
        stack.push(instr.then, instr.else);
      } else if (instr.k === "switch") {
        stack.push(...instr.cases.map((c) => c.body), instr.fallback);
      } else if (instr.k === "while") {
        stack.push(instr.condInstrs, instr.body);
      }
    }
  }
  return out;
}

/**
 * Iterative Tarjan over the call graph: every strongly-connected component as
 * a list of member names, popped bottom-up. Adjacency lists arrive in module
 * order, so the components come out deterministically. (The same skeleton the
 * inliner's `cyclicNames` walks; this one keeps every component, not just the
 * cyclic members.)
 */
function stronglyConnectedComponents(names: string[], edges: Map<string, string[]>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];
  let counter = 0;

  for (const root of names) {
    if (index.has(root)) continue;
    // Frame stack: one entry per open node, with its next-edge cursor.
    const work: { node: string; edge: number }[] = [{ node: root, edge: 0 }];
    index.set(root, counter);
    low.set(root, counter);
    counter++;
    stack.push(root);
    onStack.add(root);
    while (work.length > 0) {
      const frame = work[work.length - 1]!;
      const successors = edges.get(frame.node) ?? [];
      if (frame.edge < successors.length) {
        const next = successors[frame.edge]!;
        frame.edge++;
        if (!index.has(next)) {
          index.set(next, counter);
          low.set(next, counter);
          counter++;
          stack.push(next);
          onStack.add(next);
          work.push({ node: next, edge: 0 });
        } else if (onStack.has(next)) {
          low.set(frame.node, Math.min(low.get(frame.node)!, index.get(next)!));
        }
        continue;
      }
      // Node finished: fold its low-link into the parent, close its SCC.
      work.pop();
      const parent = work[work.length - 1];
      if (parent !== undefined) {
        low.set(parent.node, Math.min(low.get(parent.node)!, low.get(frame.node)!));
      }
      if (low.get(frame.node) === index.get(frame.node)) {
        const scc: string[] = [];
        for (;;) {
          const member = stack.pop()!;
          onStack.delete(member);
          scc.push(member);
          if (member === frame.node) break;
        }
        components.push(scc);
      }
    }
  }
  return components;
}

/**
 * Local-index fields per instruction kind that remap wholesale: spread the
 * instruction, shift each listed field through the map. Kinds with array,
 * optional, or nested operands get explicit cases in `mapList`. (The same
 * table the inliner's body mapper keeps.)
 */
const SCC_FIELD_MAP: Readonly<Record<string, readonly string[]>> = {
  const: ["dst"],
  loadStaticString: ["dst"],
  loadLocal: ["dst", "src"],
  dup: ["dst", "src"],
  storeLocal: ["dst", "src"],
  binop: ["dst", "lhs", "rhs"],
  unop: ["dst", "src"],
  simdSplat: ["dst", "src"],
  simdExtractLane: ["dst", "src"],
  simdReplaceLane: ["dst", "src", "value"],
  simdBitSelect: ["dst", "a", "b", "mask"],
  simdShuffle: ["dst", "a", "b"],
  convert: ["dst", "src"],
  reinterpret: ["dst", "src"],
  convertInt: ["dst", "src"],
  enumTag: ["dst", "local"],
  loadField: ["dst", "local"],
  loadPayload: ["dst", "local"],
  storeField: ["local", "src"],
  dupReg: ["reg"],
  drop: ["local"],
  dropField: ["local"],
  // The value-struct group shapes. `member` / `dstMember` are SLOT
  // indexes, not IR locals — the spread keeps them untouched.
  groupGet: ["dst", "src"],
  groupSet: ["dst", "src"],
};

/**
 * Remap one member's body onto the trampoline's local table: movable
 * parameters go to their shared slots, everything else to a fresh clone
 * appended to the trampoline's locals (the inliner's mapper law). Returns
 * return unchanged — a member's `return` is the trampoline's return.
 */
class SccMapper {
  private readonly map = new Map<number, number>();

  constructor(memberLocals: IrLocal[], h: IrFunc, movableSlots: ReadonlyMap<number, number>) {
    for (const local of memberLocals) {
      const slot = movableSlots.get(local.index);
      if (slot !== undefined) {
        this.map.set(local.index, slot);
        continue;
      }
      const fresh: IrLocal = {
        index: h.locals.length,
        ...(local.name !== undefined ? { name: local.name } : {}),
        type: local.type,
        wasm: local.wasm,
        heap: local.heap,
        isParam: false,
        isTemp: local.isTemp,
      };
      h.locals.push(fresh);
      this.map.set(local.index, fresh.index);
    }
  }

  mapList(list: IrInstr[]): IrInstr[] {
    const out: IrInstr[] = [];
    for (const instr of list) {
      const fields = SCC_FIELD_MAP[instr.k];
      if (fields !== undefined) {
        const copy = { ...instr } as Record<string, unknown>;
        for (const f of fields) {
          copy[f] = this.map.get(copy[f] as number)!;
        }
        out.push(copy as unknown as IrInstr);
        continue;
      }
      switch (instr.k) {
        case "if":
          out.push({
            k: "if",
            cond: this.map.get(instr.cond)!,
            then: this.mapList(instr.then),
            else: this.mapList(instr.else),
          });
          break;
        case "while":
          out.push({
            k: "while",
            condInstrs: this.mapList(instr.condInstrs),
            cond: this.map.get(instr.cond)!,
            body: this.mapList(instr.body),
          });
          break;
        case "blockScope":
          out.push({ k: "blockScope", body: this.mapList(instr.body) });
          break;
        case "concatN":
          out.push({
            ...instr,
            dst: this.map.get(instr.dst)!,
            pieces: instr.pieces.map((p) => this.map.get(p)!),
          });
          break;
        case "allocStruct":
          out.push({
            ...instr,
            dst: this.map.get(instr.dst)!,
            fields: instr.fields.map((f) => ({ ...f, src: this.map.get(f.src)! })),
          });
          break;
        case "groupInit":
          out.push({
            ...instr,
            dst: this.map.get(instr.dst)!,
            fields: instr.fields.map((f) => ({ ...f, src: this.map.get(f.src)! })),
          });
          break;
        case "allocEnum":
          out.push({
            ...instr,
            dst: this.map.get(instr.dst)!,
            payloads: instr.payloads.map((p) => ({ ...p, src: this.map.get(p.src)! })),
          });
          break;
        case "enumInit":
          out.push({
            ...instr,
            dst: this.map.get(instr.dst)!,
            payloads: instr.payloads.map((p) => ({ ...p, src: this.map.get(p.src)! })),
          });
          break;
        case "allocClosure":
          // The funcref-table slot is module-global: mapped bodies keep it.
          out.push({
            ...instr,
            dst: this.map.get(instr.dst)!,
            captures: instr.captures.map((c) => ({ ...c, src: this.map.get(c.src)! })),
          });
          break;
        case "allocDyn":
          out.push({ ...instr, dst: this.map.get(instr.dst)!, payload: this.map.get(instr.payload)! });
          break;
        case "declareLocal":
          out.push({
            k: "declareLocal",
            local: this.map.get(instr.local)!,
            ...(instr.init !== undefined ? { init: this.map.get(instr.init)! } : {}),
          });
          break;
        case "call":
          out.push({
            ...instr,
            ...(instr.dst !== undefined ? { dst: this.map.get(instr.dst)! } : {}),
            // The value-struct writeback channel (`dst2`) is a callee local
            // like any other: left unmapped it names the trampoline's slot
            // of the same index, and the writeback lands there.
            ...(instr.dst2 !== undefined ? { dst2: this.map.get(instr.dst2)! } : {}),
            args: instr.args.map((a) => this.map.get(a)!),
          });
          break;
        case "callIndirect":
          out.push({
            ...instr,
            ...(instr.dst !== undefined ? { dst: this.map.get(instr.dst)! } : {}),
            callee: this.map.get(instr.callee)!,
            slot: this.map.get(instr.slot)!,
            args: instr.args.map((a) => this.map.get(a)!),
          });
          break;
        case "return":
          // A member's return IS the trampoline's return: its payload local
          // remaps like every other index-bearing field.
          out.push(
            instr.src !== undefined ? { k: "return", src: this.map.get(instr.src)! } : instr,
          );
          break;
        case "brk":
        case "continue":
        case "unreachable":
        case "leaveBlock":
          out.push(instr);
          break;
      }
    }
    return out;
  }
}

/** Append a fresh compiler temp to `fn.locals` and return its index. */
function freshTemp(fn: IrFunc, name: string, type: RhoType, wasm: WasmVal, heap: boolean): number {
  const index = fn.locals.length;
  fn.locals.push({
    index,
    name,
    type,
    wasm,
    heap,
    isParam: false,
    isTemp: true,
  });
  return index;
}

/**
 * Try to eliminate one mutual-recursion component: rewrite every member into
 * an entry wrapper and return the appended trampoline function, or undefined
 * when the component disqualifies (nothing is mutated on a bail — case
 * bodies build into fresh lists and members are rewritten only after every
 * qualification check passes).
 */
function tryTransformScc(members: IrFunc[], moduleIndexOf: ReadonlyMap<string, number>): IrFunc | undefined {
  const head = members[0]!;

  // Component-wide qualification: no externs (they carry no body), one
  // common return shape (the tail-call law forces it; the check is
  // defensive), no parameter captured by any closure, a member count under
  // the fuse bound (the fused shape's output is quadratic in members — see
  // MAX_SCC_FUSE_MEMBERS), and a summed body size under the same bound the
  // self rewrite applies to its loop body.
  for (const m of members) {
    if (m.extern !== undefined) return undefined;
    if (m.wasmRet !== head.wasmRet) return undefined;
    if (paramCapturedByClosure(m)) return undefined;
  }
  if (members.length > MAX_SCC_FUSE_MEMBERS) return undefined;
  let size = 0;
  for (const m of members) size += countInstrs(m.body);
  if (size > MAX_TRANSFORM_INSTRS) return undefined;

  const nameList = members.map((m) => m.name);
  const names = new Set(nameList);
  const nameIndex = new Map<string, number>();
  for (let i = 0; i < nameList.length; i++) nameIndex.set(nameList[i]!, i);

  // The trampoline: union parameters in module order, then the selector.
  const h: IrFunc = {
    name: `$tco$` + members.map((m) => String(moduleIndexOf.get(m.name)!)).join(`$`),
    params: [],
    locals: [],
    retType: head.retType,
    wasmRet: head.wasmRet,
    body: [],
  };
  const slotOf = new Map<string, number[]>();
  const slotWasm: WasmVal[] = [];
  const slotType: RhoType[] = [];
  const slotHeap: boolean[] = [];
  const slotOwner: string[] = [];
  const forbiddenArgs = new Set<number>();
  for (const m of members) {
    const slots: number[] = [];
    for (const p of m.params) {
      if (p.wasm === "none") continue;
      // A v128 slot has no zero constant to seed it with; bail keeps the
      // component plain (no user surface produces a v128 parameter).
      if (p.wasm === "v128") return undefined;
      const slot = h.locals.length;
      const clone: IrLocal = { ...p, index: slot };
      h.locals.push(clone);
      h.params.push(clone);
      slots.push(slot);
      slotWasm.push(p.wasm as WasmVal);
      slotType.push(p.type);
      slotHeap.push(p.heap);
      slotOwner.push(m.name);
      forbiddenArgs.add(slot);
    }
    slotOf.set(m.name, slots);
  }
  // The selector is the trampoline's last parameter: an i32 member index the
  // entry wrappers seed and the re-binds overwrite.
  const modeIdx = h.locals.length;
  const modeLocal: IrLocal = {
    index: modeIdx,
    name: "$tco.mode",
    type: I32_TYPE,
    wasm: "i32",
    heap: false,
    isParam: true,
    isTemp: false,
  };
  h.locals.push(modeLocal);
  h.params.push(modeLocal);
  forbiddenArgs.add(modeIdx);

  // Heap-ness of the shared return (for the wrappers' result temps), taken
  // from the head's mapped trailing carrier (a fresh clone or a shared slot,
  // both of which live in the trampoline's local table); unit components
  // have none.
  let retHeap = false;

  // Per member: remap, derive the carrier, rewrite, count the sites.
  const cases: IrInstr[][] = [];
  for (let mi = 0; mi < members.length; mi++) {
    const m = members[mi]!;
    const slots = slotOf.get(m.name)!;
    const movableSlots = new Map<number, number>();
    let pi = 0;
    for (const p of m.params) {
      if (p.wasm === "none") continue;
      movableSlots.set(p.index, slots[pi++]!);
    }
    const mapper = new SccMapper(m.locals, h, movableSlots);
    const mapped = mapper.mapList(m.body);

    const isUnit = m.wasmRet === "none";
    let target = VOID;
    let topEndOk = false;
    if (isUnit) {
      // Falling off a unit member's case body would run the next member's
      // dispatch, so the case gets a terminating filler below.
      topEndOk = true;
    } else {
      const last = mapped[mapped.length - 1];
      if (last === undefined || last.k !== "return" || last.src === undefined) return undefined;
      target = last.src;
      retHeap = h.locals[target]!.heap;
    }

    const policy: SitePolicy = {
      arity: (callee) => slotOf.get(callee)?.length ?? -1,
      forbiddenArgs,
      extraValid: (call) => {
        // The inliner's defensive law: two arguments naming one local would
        // both read it after the first store consumed it. Lowered code never
        // produces this shape.
        for (let i = 0; i < call.args.length; i++) {
          for (let j = i + 1; j < call.args.length; j++) {
            if (call.args[i] === call.args[j]) return false;
          }
        }
        return true;
      },
      moves: (call) => {
        const calleeSlots = slotOf.get(call.func)!;
        const callee = members[nameIndex.get(call.func)!]!;
        const out: IrInstr[] = [];
        let ai = 0;
        for (const p of callee.params) {
          if (p.wasm === "none") continue;
          out.push({
            k: "storeLocal",
            dst: calleeSlots[ai]!,
            src: call.args[ai]!,
            wasm: p.wasm as WasmVal,
          });
          ai++;
        }
        // The selector: a fresh temp holds the callee's member index.
        const selT = freshTemp(h, "$tco.sel", I32_TYPE, "i32", false);
        out.push({ k: "const", dst: selT, wasm: "i32", value: nameIndex.get(call.func)! });
        out.push({ k: "storeLocal", dst: modeIdx, src: selT, wasm: "i32" });
        return out;
      },
    };

    const transformer = new BodyTransformer(h, target, topEndOk, policy);
    const caseBody = transformer.transformList(mapped, target, topEndOk, false);
    // Every intra-component call must have rewritten, or the component
    // disqualifies and every member keeps plain recursion.
    if (transformer.sites !== countCallsTo(mapped, names)) return undefined;
    if (!listTerminates(caseBody)) {
      caseBody.push(isUnit ? { k: "return" } : { k: "unreachable" });
    }
    cases.push(caseBody);
  }

  // The dispatch: one const + eq + if per member, innermost default
  // unreachable. Each case terminates (rewritten sites continue, base cases
  // return, the filler covers fall-off), so the wrapper loop's body always
  // terminates — the shape verifyRcBalance's terminating-loop law expects.
  const condIdx = freshTemp(h, "$tco.cond", BOOL_TYPE, "i32", false);
  let dispatch: IrInstr[] = [{ k: "unreachable" }];
  for (let i = cases.length - 1; i >= 0; i--) {
    const idxT = freshTemp(h, "$tco.idx", I32_TYPE, "i32", false);
    const cmpT = freshTemp(h, "$tco.cmp", BOOL_TYPE, "i32", false);
    const test: IrInstr[] = [
      { k: "const", dst: idxT, wasm: "i32", value: i },
      { k: "binop", dst: cmpT, op: "eq", wasm: "i32", lhs: modeIdx, rhs: idxT },
    ];
    dispatch = [...test, { k: "if", cond: cmpT, then: cases[i]!, else: dispatch }];
  }
  const loop: IrInstr = {
    k: "while",
    condInstrs: [{ k: "const", dst: condIdx, wasm: "i32", value: 1 }],
    cond: condIdx,
    body: dispatch,
  };
  h.body = [loop];
  if (head.wasmRet !== "none") h.body.push({ k: "unreachable" });

  // Entry wrappers: each member keeps name, signature, export and table
  // identity, seeds the trampoline's slots (its own parameters move at the
  // call; the other members' slots and the selector take constants), and
  // returns the trampoline's result.
  for (let i = 0; i < members.length; i++) {
    const m = members[i]!;
    const body: IrInstr[] = [];
    const args: number[] = [];
    // The call's arguments follow the trampoline's parameter order exactly:
    // this member's slots receive its own parameters (the ownership transfer
    // an ordinary call performs), the other members' slots receive null
    // seeds, the selector receives the member's index. Members other than the
    // first must interleave their parameters among the seeds — walking the
    // union in order is what keeps every slot on its own parameter.
    const ownParams = m.params.filter((p) => p.wasm !== "none").map((p) => p.index);
    let own = 0;
    for (let s = 0; s < slotOwner.length; s++) {
      if (slotOwner[s] === m.name) {
        args.push(ownParams[own++]!);
        continue;
      }
      const seedT = freshTemp(m, "$tco.seed", slotType[s]!, slotWasm[s]!, slotHeap[s]!);
      body.push({ k: "const", dst: seedT, wasm: slotWasm[s]!, value: 0 });
      args.push(seedT);
    }
    const selT = freshTemp(m, "$tco.sel", I32_TYPE, "i32", false);
    body.push({ k: "const", dst: selT, wasm: "i32", value: i });
    args.push(selT);
    let dst: number | undefined = undefined;
    if (head.wasmRet !== "none") {
      dst = freshTemp(m, "$tco.result", head.retType, head.wasmRet as WasmVal, retHeap);
    }
    body.push({ k: "call", ...(dst !== undefined ? { dst } : {}), func: h.name, args });
    body.push(dst !== undefined ? { k: "return", src: dst } : { k: "return" });
    m.body = body;
  }

  return h;
}

/**
 * Run tail-recursion elimination over every function of the module: the
 * mutual components first (an SCC of the direct-call graph with every
 * intra-SCC edge a validated tail call becomes one trampoline loop), then the
 * per-function self rewrite over everything the component pass left alone —
 * including disqualified components' members, whose own self-recursion still
 * takes the per-function path. Mutates function bodies in place and appends
 * one trampoline per eliminated component, like `insertRc`. Must run BEFORE
 * `insertRc` (the re-binding stores and back-edge drops are RC-relevant, and
 * the pass requires the pre-RC instruction shape).
 */
export function eliminateTailRecursion(module: IrModule): TailRecResult {
  const transformed: string[] = [];
  const rewritten = new Set<string>();
  const trampolines: IrFunc[] = [];

  // The call graph: nodes are the module's own functions (module order),
  // edges the direct calls between them (first-occurrence order per body).
  const names = module.funcs.map((f) => f.name);
  const known = new Set(names);
  const moduleIndexOf = new Map<string, number>();
  const edges = new Map<string, string[]>();
  for (let i = 0; i < module.funcs.length; i++) {
    const fn = module.funcs[i]!;
    moduleIndexOf.set(fn.name, i);
    edges.set(fn.name, directCallees(fn.body, known));
  }

  for (const scc of stronglyConnectedComponents(names, edges)) {
    // A component of one is self-recursion: the per-function path below owns
    // it. Components of two or more go through the
    // trampoline rewrite; a disqualification falls through to that path too.
    if (scc.length < 2) continue;
    const members = scc
      .map((name) => module.funcs[moduleIndexOf.get(name)!]!)
      .sort((a, b) => moduleIndexOf.get(a.name)! - moduleIndexOf.get(b.name)!);
    const h = tryTransformScc(members, moduleIndexOf);
    if (h === undefined) continue;
    trampolines.push(h);
    for (const m of members) {
      transformed.push(m.name);
      rewritten.add(m.name);
    }
  }

  for (const fn of module.funcs) {
    if (rewritten.has(fn.name)) continue;
    if (tryTransformFn(fn)) transformed.push(fn.name);
  }

  module.funcs.push(...trampolines);
  return { transformed };
}
