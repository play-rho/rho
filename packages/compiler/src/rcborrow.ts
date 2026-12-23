/**
 * `borrow-sandwich` pass: paired increment/decrement elision for the RC
 * traffic rc-insert leaves around borrow-only reads of heap locals.
 *
 * rc-insert's read discipline turns every read of a heap local into
 * `dup t, x` plus a release of `t` — the dup exists so the CONSUMER of the
 * read can consume a reference of its own without touching `x`'s. But many
 * consumers only read: a scalar field load (`p.x`), a field/payload base, a
 * tagged-enum tag read, an overwriting `storeField`'s container base, a
 * `dropField`'s base, a borrowed runtime call's receiver or arguments. For
 * those, the sandwich
 *
 *   dup t, x;  ...borrow-only reads of t...;  drop t
 *
 * is pure overhead — one `rho_dup` call and one `rho_drop` call that move
 * the object's strong count up and back down with nothing ever observing
 * the copy. This pass deletes the pair and points the borrow reads at `x`
 * directly. The object's count never rises during the window (so nothing
 * can observe the difference: `rho_dup`/`rho_drop` are not allocation
 * events, and the count never reaches 0 — `x` holds its own reference
 * throughout, which the law below enforces), so the rewrite is
 * behavior-identical, including for modules that observe RC timing through
 * the weak builtins (`weak_upgrade` answers from the strong count, which
 * stays at its old value the whole way — the last-use move's "the object
 * dies inside the callee" hazard has no analogue here).
 *
 * The sandwich law, clause by clause (all in ONE flat instruction list):
 *
 * - The window opens at `dup t, x` (both heap-typed) and closes at the
 *   first `drop t`. `t` is a write-once compiler temp (rc-insert mints one
 *   per read), so a second mention in a non-borrow role ends the scan —
 *   the dup's reference is genuinely transferred there and the pair is
 *   real traffic.
 * - Borrow positions where `t` (and `x`) may appear inside the window:
 *   `loadField` / `loadPayload` / `enumTag` / `dropField` bases, `storeField`
 *   bases (its `src` is a consumption and may NOT be either), a
 *   `borrowRecv` call's receiver, a `borrowArgs` call's arguments. Any other
 *   mention — a consuming call argument, a `storeLocal` / allocation /
 *   `concatN` source, a `return`, a write of the slot — refuses the
 *   sandwich. `x` additionally may appear as a `dup`
 *   source (an independent read that keeps its own pairing) but must never
 *   be written (`storeLocal` / `declareLocal` destination) or consumed:
 *   the window's reads must see `x`'s unchanged slot value, and a consumed
 *   slot is zeroed by the emitter after its consuming instruction.
 * - No control instruction may sit inside the window: `if`, `while`,
 *   `blockScope`, `return`, `brk`, `continue`, `leaveBlock`, `unreachable`.
 *   Expression evaluation lowers contiguously, so the real sandwiches are
 *   straight-line stretches; a control instruction could re-run or skip the
 *   window's reads and the flat law does not price that. Conservative
 *   refusals only leave RC traffic behind.
 * - The `drop t` must be the FIRST drop of `t` after the dup and the
 *   window's only release of `t`; nothing else may drop the temp (a second
 *   drop would be a verifier error anyway — this pass never creates one,
 *   it deletes a balanced pair).
 *
 * Composition with the borrowed-env calling convention (a fn-value call's
 * `callIndirect borrowRecv` callee): rc-insert skips the consumption and the
 * verifier requires a live reference, so the consumption enumeration here
 * mirrors that law — a window source riding an indirect callee is a read and
 * no longer refuses the window. The window TEMP side refuses `callIndirect`
 * outright (see `allMentionsAreBorrow`): the lowering never dups a callee
 * temp, so the shape cannot occur, and the refusal keeps the rewrite case
 * set exact. The `cfnref$` owned-env thunk family keeps the consumed law —
 * its dup'd closure arguments are real transfers and refuse the window, as
 * every consuming argument always has.
 *
 * Nested sandwiches (a `storeField` base temp spanning inner read
 * sandwiches) rewrite outer-first: after the outer pair is deleted the
 * inner pairs surface to the continued scan, and every rewrite only
 * shrinks the list.
 *
 * Runs after `coalesceTempLocals` (its non-heap read renaming does not
 * interact: the sandwich's temps are heap-typed) and before the balance
 * verifier, which re-checks the module — the elision's output is ordinary
 * post-insert IR with fewer `dup` / `drop` instructions, so the verifier
 * needs no new rule.
 *
 * The indexed-element read's retained window is the same shape over a slot
 * the sandwich's walk cannot open, because the element reference is
 * materialized by a call, not a local read: `ps[j].f` lowers to
 *
 *   call rho_array_get*_b [ps, j, flag] -> t   (borrowRecv on the array)
 *   ...borrow-only reads of t...
 *   drop t
 *
 * where the element's strong bump happens inside the get — the emitter's
 * inline expansion emits one `rho_dup` for a heap element, the array keeping
 * its own reference — and the read's temp is released by the drop. That is
 * the read's whole extra cost: one retain and one release per indexed read,
 * on top of the load itself, paid again on every field of the same element
 * read in the same expression. `elideIndexedElementRetains` (bottom of this
 * file) applies the sandwich's shape to this window: where the law can prove
 * the array's slot pins the element for the whole window, the call is marked
 * `borrowResult` (the emitter then skips the `rho_dup`, exactly as it already
 * does for the indexed-place writes the lowerer emits directly) and the drop
 * is deleted — zero RC operations per read, the count never rising.
 */

import { IrFunc, IrInstr, IrModule } from "./ir.js";

/** The sub-lists of one control instruction, in execution order. */
function subListsOf(instr: IrInstr): IrInstr[][] {
  if (instr.k === "if") return [instr.then, instr.else];
  if (instr.k === "while") return [instr.condInstrs, instr.body];
  if (instr.k === "switch") return [...instr.cases.map((c) => c.body), instr.fallback];
  if (instr.k === "blockScope") return [instr.body];
  return [];
}

/**
 * Every list in the function's body, parents before their sub-lists. The
 * explicit frame stack keeps the walk off the JS call stack: lowered match
 * arms nest one `if` per arm, so the recursive form overflows on very
 * large matches (the same law rc-insert and the verifier walk under).
 */
function allLists(fn: IrFunc): IrInstr[][] {
  const lists: IrInstr[][] = [fn.body];
  const frames: IrInstr[][] = [fn.body];
  while (frames.length > 0) {
    const list = frames.pop()!;
    for (const instr of list) {
      for (const sub of subListsOf(instr)) {
        lists.push(sub);
        frames.push(sub);
      }
    }
  }
  return lists;
}

/**
 * Whether EVERY mention of `local` in `instr` rides a BORROW position — a
 * position that only reads through the reference without consuming or
 * releasing it. The enumeration mirrors rc-insert's (and the verifier's)
 * use roles exactly; a missing kind here refuses a valid sandwich (cheap),
 * while a wrong one would mis-elide a real transfer (fatal). A single
 * instruction can name a temp twice (`f(t, t)`, `t.f = t`), so the answer
 * is per-instruction, not per-position.
 */
function allMentionsAreBorrow(instr: IrInstr, local: number): boolean {
  switch (instr.k) {
    case "loadField":
    case "loadPayload":
    case "enumTag":
    case "dropField":
      return instr.local === local;
    case "storeField":
      // The base borrows; the stored value is a consumption and may not be
      // the window's temp.
      return instr.local === local && instr.src !== local;
    case "call":
      // A borrowed receiver call: position 0 borrows, every later argument
      // consumes. A fully borrowed call borrows every heap argument. Either
      // way a result write of the temp is not a borrow.
      if (instr.dst === local) return false;
      if (instr.borrowRecv === true) {
        return instr.args[0] === local && !instr.args.slice(1).includes(local);
      }
      if (instr.borrowArgs === true) return instr.args.includes(local);
      return false;
    default:
      // `dupReg` deliberately absent: its in-place bump is released by the
      // slot's own later drop, so a window temp bumped that way cannot move
      // to the source slot. The shape never occurs for a `dup` temp (the
      // bump only follows heap field/payload loads), and refusing it costs
      // nothing.
      //
      // `callIndirect` deliberately absent too, borrowRecv included: the
      // borrowed-env convention passes its callee as a READ, but the
      // lowering never dups a callee temp (a plain local rides one
      // `loadLocal.borrow`, a parked call result is read through one more
      // borrow load — no sandwich exists there), and refusing keeps the
      // rewrite case set exact: an admitted kind without a rewrite case
      // would leave the dead temp named after its dup was deleted. A dup
      // feeding a callIndirect callee would refuse here and the balance
      // verifier's own callee law would hold the module honest anyway.
      return false;
  }
}

/**
 * Whether `instr` CONSUMES `local` — takes or releases the reference the
 * slot holds. Mirrors rc-insert's consumption sites (and the emitter's
 * slot zeroing that follows them).
 */
function consumesLocal(instr: IrInstr, local: number): boolean {
  switch (instr.k) {
    case "storeLocal":
      return instr.src === local;
    case "declareLocal":
      return instr.init === local;
    case "storeField":
      return instr.src === local;
    case "drop":
      return instr.local === local;
    case "dup":
      return false; // a bump read, not a consumption
    case "binop":
      return instr.lhs === local || instr.rhs === local;
    case "unop":
    case "convert":
    case "reinterpret":
      return instr.src === local;
    case "simdSplat":
    case "simdExtractLane":
      return instr.src === local;
    case "simdReplaceLane":
      return instr.src === local || instr.value === local;
    case "simdBitSelect":
      return instr.a === local || instr.b === local || instr.mask === local;
    case "simdShuffle":
      return instr.a === local || instr.b === local;
    case "concatN":
      return instr.pieces.includes(local);
    case "allocStruct":
      return instr.fields.some((f) => f.src === local);
    case "allocEnum":
    case "enumInit":
      return instr.payloads.some((p) => p.src === local);
    case "allocClosure":
      return instr.captures.some((c) => c.src === local);
    case "allocDyn":
      return instr.payload === local;
    case "groupGet":
    case "groupSet":
      return instr.src === local;
    case "groupInit":
      return instr.fields.some((f) => f.src === local);
    case "call":
      if (instr.borrowArgs === true) return false;
      for (let a = instr.borrowRecv === true ? 1 : 0; a < instr.args.length; a++) {
        if (instr.args[a] === local) return true;
      }
      return false;
    case "callIndirect":
      // The borrowed-env convention (a fn-value call) reads its callee like
      // a mut call's borrowed receiver: rc-insert skips the consumption and
      // the verifier requires a live reference instead, so the callee slot
      // keeps its reference — a read, not a consumption. Trait-object
      // dispatch keeps the consumed-box law.
      if (instr.borrowRecv === true) return instr.args.includes(local);
      return instr.callee === local || instr.args.includes(local);
    case "return":
      return instr.src === local;
    default:
      return false;
  }
}

/** Whether `instr` WRITES `local` (the slot's value changes). */
function writesLocal(instr: IrInstr, local: number): boolean {
  switch (instr.k) {
    case "storeLocal":
      return instr.dst === local;
    case "declareLocal":
      return instr.local === local;
    case "loadField":
    case "loadPayload":
    case "loadLocal":
    case "dup":
    case "binop":
    case "unop":
    case "convert":
    case "reinterpret":
    case "convertInt":
    case "concatN":
    case "allocStruct":
    case "allocEnum":
    case "allocClosure":
    case "allocDyn":
    case "groupInit":
    case "groupGet":
    case "groupSet":
      return instr.dst === local;
    case "call":
    case "callIndirect":
      return instr.dst === local;
    default:
      return false;
  }
}

/** Whether the instruction is one the flat-window law refuses outright. */
function isControl(instr: IrInstr): boolean {
  return (
    instr.k === "if" ||
    instr.k === "while" ||
    instr.k === "switch" ||
    instr.k === "blockScope" ||
    instr.k === "return" ||
    instr.k === "brk" ||
    instr.k === "continue" ||
    instr.k === "leaveBlock" ||
    instr.k === "unreachable"
  );
}

/**
 * One rewrite of a window: every borrow mention of `t` in `list[i+1..j-1]`
 * reads `x` instead, and the `dup`/`drop` pair at the ends is deleted. The
 * scan's law guarantees only the borrow kinds can name `t` inside the
 * window, so the kinds without a rewrite case pass through untouched (they
 * are the window's argument evaluation — loads, constants, allocations,
 * independent dups).
 */
function rewriteWindow(list: IrInstr[], i: number, j: number, t: number, x: number): void {
  for (let k = i + 1; k < j; k++) {
    const instr = list[k]!;
    switch (instr.k) {
      case "loadField":
      case "loadPayload":
      case "enumTag":
      case "dropField":
      case "storeField":
        if (instr.local === t) list[k] = { ...instr, local: x };
        break;
      case "call": {
        const args = instr.args.map((a) => (a === t ? x : a));
        list[k] = { ...instr, args };
        break;
      }
      default:
        break;
    }
  }
  list.splice(j, 1);
  list.splice(i, 1);
}

function elideFunc(fn: IrFunc): void {
  for (const list of allLists(fn)) {
    for (let i = 0; i < list.length; i++) {
      const dup = list[i]!;
      if (dup.k !== "dup") continue;
      const t = dup.dst;
      const x = dup.src;
      if (t === x) continue;
      const tl = fn.locals[t];
      const xl = fn.locals[x];
      if (tl === undefined || xl === undefined) continue;
      if (!tl.heap || !xl.heap) continue;
      // Scan forward for the window's terminator under the sandwich law.
      let j = -1;
      for (let k = i + 1; k < list.length; k++) {
        const instr = list[k]!;
        if (instr.k === "drop" && instr.local === t) {
          j = k;
          break;
        }
        if (isControl(instr)) break;
        // `t` must ride a borrow position (or not appear at all); `x` must
        // keep its slot value for the whole window (never written, never
        // consumed — a consumed slot is zeroed by the emitter and the
        // window's reads would see null).
        if (mentionsLocal(instr, t) && !allMentionsAreBorrow(instr, t)) break;
        if (writesLocal(instr, x) || consumesLocal(instr, x)) break;
      }
      if (j === -1) continue;
      rewriteWindow(list, i, j, t, x);
      // The list shrank by two; the same index may now open a sandwich the
      // outer window was hiding (nested base/read sandwiches).
      i -= 1;
    }
  }
}

/** Whether any operand of the instruction names `local` (borrow or not). */
function mentionsLocal(instr: IrInstr, local: number): boolean {
  switch (instr.k) {
    case "loadField":
    case "loadPayload":
    case "enumTag":
      return instr.local === local || instr.dst === local;
    case "dropField":
      return instr.local === local;
    case "storeField":
      return instr.local === local || instr.src === local;
    case "loadLocal":
    case "storeLocal":
    case "dup":
    case "unop":
    case "convert":
    case "reinterpret":
    case "convertInt":
    case "simdSplat":
    case "simdExtractLane":
      return instr.src === local || instr.dst === local;
    case "declareLocal":
      return instr.local === local || instr.init === local;
    case "binop":
      return instr.lhs === local || instr.rhs === local || instr.dst === local;
    case "simdReplaceLane":
      return instr.src === local || instr.value === local || instr.dst === local;
    case "simdBitSelect":
      return instr.a === local || instr.b === local || instr.mask === local || instr.dst === local;
    case "simdShuffle":
      return instr.a === local || instr.b === local || instr.dst === local;
    case "dupReg":
      return instr.reg === local;
    case "drop":
      return instr.local === local;
    case "call":
      return instr.args.includes(local) || instr.dst === local;
    case "callIndirect":
      return instr.callee === local || instr.args.includes(local) || instr.slot === local || instr.dst === local;
    case "concatN":
      return instr.pieces.includes(local) || instr.dst === local;
    case "allocStruct":
      return instr.dst === local || instr.fields.some((f) => f.src === local);
    case "allocEnum":
    case "enumInit":
      return instr.dst === local || instr.payloads.some((p) => p.src === local);
    case "allocClosure":
      return instr.dst === local || instr.captures.some((c) => c.src === local);
    case "allocDyn":
      return instr.dst === local || instr.payload === local;
    case "groupInit":
      return instr.dst === local || instr.fields.some((f) => f.src === local);
    case "groupGet":
    case "groupSet":
      return instr.src === local || instr.dst === local;
    case "if":
    case "while":
    case "switch":
      return instr.cond === local;
    case "return":
      return instr.src === local;
    default:
      return false;
  }
}

/**
 * Elide every borrow sandwich in the module: delete the `dup`/`drop` pair
 * around provably borrow-only windows and point the reads at the source
 * slot. Mutates function bodies in place.
 */
export function elideBorrowSandwiches(module: IrModule): void {
  for (const fn of module.funcs) {
    if (fn.extern !== undefined) continue; // no body to walk
    elideFunc(fn);
  }
}

/**
 * The heap-word element gets whose result arrives RETAINED: the callee (or
 * the inline expansion) bumps the element's strong count before returning
 * it, and the caller's drop releases the copy. Only the four word-slot
 * spellings qualify — the `8`/`8f`/`1` widths carry scalar elements (no bump
 * exists to save) and a non-word result never rides this window. The
 * bounds-elided names are the same sites: the range analysis renames them
 * before rc-insert runs, and the borrowed-receiver suffix composes with both
 * base names, so all four spellings are listed.
 */
const RETAINING_ELEMENT_GETS: ReadonlySet<string> = new Set([
  "rho_array_get",
  "rho_array_get_b",
  "rho_array_get_unchecked",
  "rho_array_get_unchecked_b",
]);

/**
 * The indexed-element read's retained-window elision — the sandwich's shape
 * applied to the element slot a `dup`-opened window cannot reach (the
 * element reference is materialized by a call, not a local read).
 *
 * The window opens at a retained element get whose receiver is BORROWED:
 * `borrowRecv` is load-bearing twice. It proves the receiver is a kept local
 * (an owned get consumes the array reference it was handed — `mk()[j].f` —
 * and the callee's receiver drop can free the whole array, elements and all,
 * so a borrowed result would dangle inside the get itself), and it is the
 * local the window's receiver law pins below. The result temp must be a
 * heap local without `borrowResult` — the indexed-place writes the lowerer
 * emits directly (`items[0].n = v`) already carry the flag and have no drop
 * to delete — and the element must be heap (a scalar element has no bump).
 *
 * The window closes at the first `drop t`; between the ends the same
 * mention law as the sandwich holds for `t` (field/payload/tag reads,
 * `storeField`/`dropField` bases — the reads a field-access chain lowers
 * to), plus two laws the `dup`-opened window does not need:
 *
 * - NO call of any kind inside the window. The array's element slot is
 *   released only by the array's own runtime operations (pop/set/remove/
 *   clear) and by the disposal walk — all calls — and a call can reach the
 *   array through any alias a static walk cannot name (a global, a second
 *   binding of the same object): `ps[j].f = g()` where `g` pops the array
 *   would land the borrowed view on a freed element. The retained window
 *   survives exactly that — the bump IS the element's life support — so the
 *   refusal is what keeps the rewrite behavior-identical, and it prices the
 *   argument-evaluation calls (`ps[j].x = compute()`) out of the rewrite
 *   with it. (The indexed-place path carries the same exposure by its own
 *   lowering law, which is not this walk's to widen.)
 * - The receiver local is never written or consumed inside the window (the
 *   sandwich's source law): a move, an overwrite or a drop of `ps` frees
 *   the array and every element slot with it. Together with the no-call law
 *   this pins the slot: the array is alive (the receiver holds its
 *   reference) and unmutated (nothing that can touch a slot ran), so the
 *   element's count never reaches 0 while the window's reads borrow it —
 *   the weak-timing observer sees the same answers as under the retained
 *   window, whose extra count only ever moved the number further from zero.
 *
 * The rewrite marks the call `borrowResult` and deletes the drop; the
 * borrow reads keep naming the temp (it stays the slot word's only home).
 * The balance verifier needs no new rule: a `borrowResult` heap destination
 * is its existing borrowed-destination law (the indexed-place shape), and
 * the module it re-checks is ordinary post-insert IR with one fewer drop.
 * Windows never nest (a qualifying window contains no calls, so it cannot
 * contain another window's opening get), and a refused window only leaves
 * the retained pair behind — conservatism costs traffic, never soundness.
 */
function elideFuncElementWindows(fn: IrFunc): void {
  for (const list of allLists(fn)) {
    for (let i = 0; i < list.length; i++) {
      const open = list[i]!;
      if (open.k !== "call") continue;
      if (open.borrowRecv !== true || open.borrowResult === true) continue;
      if (!RETAINING_ELEMENT_GETS.has(open.func)) continue;
      if (open.dst === undefined || open.args.length !== 3) continue;
      const t = open.dst;
      const recv = open.args[0]!;
      const tl = fn.locals[t];
      const rl = fn.locals[recv];
      if (tl === undefined || rl === undefined) continue;
      if (!tl.heap || !rl.heap) continue;
      // Scan forward for the window's terminator under the element law: the
      // slot word stays pinned because the array is alive and unmutated for
      // the whole stretch, and every mention of the temp is a borrow read.
      let j = -1;
      for (let k = i + 1; k < list.length; k++) {
        const instr = list[k]!;
        if (instr.k === "drop" && instr.local === t) {
          j = k;
          break;
        }
        if (isControl(instr)) break;
        // The no-call law (see above): any call — argument evaluation
        // included — could pop, overwrite or clear the array's slot through
        // an alias; the retained window keeps the element alive under it.
        if (instr.k === "call" || instr.k === "callIndirect") break;
        if (mentionsLocal(instr, t) && !allMentionsAreBorrow(instr, t)) break;
        if (writesLocal(instr, recv) || consumesLocal(instr, recv)) break;
      }
      if (j === -1) continue;
      list[i] = { ...open, borrowResult: true };
      list.splice(j, 1);
    }
  }
}

/**
 * Elide every retained indexed-element read in the module: mark the provably
 * pinned element gets `borrowResult` (the emitter then skips the element's
 * `rho_dup`) and delete the read temp's release. Mutates function bodies in
 * place. Runs right after `elideBorrowSandwiches` under its own compile
 * switch (index.ts's `elementGetBorrowOpt`, the lab A/B harness's off
 * switch) — the two walks' windows are disjoint (one opens at a `dup`, the
 * other at a call), so neither can consume the other's rewrite.
 */
export function elideIndexedElementRetains(module: IrModule): void {
  for (const fn of module.funcs) {
    if (fn.extern !== undefined) continue; // no body to walk
    elideFuncElementWindows(fn);
  }
}

// ---------------------------------------------------------------------------
// The read-only user call: the escape analysis and the borrowed rewrite.
//
// An IMMUTABLE method call's receiver rides the owned ABI — `dup t, x; call
// f(t)` at the site, the callee's frame-end drop of its parameter at exit —
// where a known builtin would take the borrowed path. When the callee never
// STORES, RETURNS or DROPS the parameter inside its own body (the escape
// analysis below proves it over the whole post-RC body: every mention rides
// a borrow position or a dup bump, and the only release is the trailing
// frame-end drop the ABI itself added), the pair is the read sandwich's
// pure overhead moved across the call boundary, and the rewrite deletes it
// from BOTH ends: the callee's parameter enters `borrowedRecv` (the same
// marking a `mut self` receiver carries — no frame-end drop, balanced alive
// at exit) and each qualifying site names the source local directly under
// `borrowRecv`, the dup and the callee-side drop gone.
//
// The law is all-or-nothing per callee parameter: every call site of the
// function must be convertible, because the parameter's ABI is shared. A
// site qualifies when its first argument is a dup temp over a live source
// local (the sandwich's own shape: `dup t, x` opens the window, the call
// closes it, every mention of `t` between the ends rides a borrow position,
// and `x` is never written or consumed inside the window). A site whose
// argument arrives by any other route — a callIndirect thunk's payload
// read, a direct parameter hand-off, a fresh temporary — vetoes the
// rewrite for the whole function, and the owned pairs stay (conservatism
// costs traffic, never soundness). Exported functions keep their ABI: the
// host's calling convention is the module's contract.
//
// `self.report()` inside a mut body is the shape this exists for: the
// caller's receiver is a borrowed slot (never moved, so the last-use move
// never rewrites the site), the dup is the one retain the call needs, and
// the callee's frame-end drop is the one release — both deleted, the call
// costs zero RC operations like every other borrow-only read.
// ---------------------------------------------------------------------------

/**
 * Whether `instr` mentions `param` ONLY in roles the borrowed ABI can honor:
 * borrow positions (field/payload/tag reads, storeField and dropField bases,
 * borrowed call operands), a dup bump (an owned COPY leaving for a consumer
 * — the copy's own count is what transfers, the slot keeps its reference),
 * or a borrowing loadLocal. Any consuming, writing or dropping role refuses.
 */
function paramMentionsAreBorrow(instr: IrInstr, param: number): boolean {
  switch (instr.k) {
    case "dup":
      return instr.src === param && instr.dst !== param;
    case "loadField":
    case "loadPayload":
    case "enumTag":
      return instr.local === param && instr.dst !== param;
    case "dropField":
      return instr.local === param;
    case "storeField":
      return instr.local === param && instr.src !== param;
    case "loadLocal":
      return instr.src === param && instr.borrow === true && instr.dst !== param;
    case "call":
      if (instr.dst === param) return false;
      if (instr.borrowRecv === true) {
        return instr.args[0] === param && !instr.args.slice(1).includes(param);
      }
      if (instr.borrowArgs === true) return instr.args.includes(param);
      return false;
    case "callIndirect":
      // The borrowed-env convention reads its callee; a mut dyn dispatch
      // reads its box. Either way the operand is a read.
      if (instr.borrowRecv === true) {
        return instr.callee === param && !instr.args.includes(param);
      }
      return false;
    default:
      return false;
  }
}

/**
 * The per-callee verdict: whether param 0 is provably read-only in this
 * body. Every release of the parameter (`drop`, wherever the walk materialized
 * it — before each `return` and at the frame end) is one the OWNED ABI added,
 * never user code (rho spells no local drop), so all of them delete together;
 * any other non-borrow mention refuses.
 */
function readOnlyParam0(fn: IrFunc): { ok: boolean; drops: { list: IrInstr[]; at: number }[] } {
  const param = fn.params[0];
  if (param === undefined) return { ok: false, drops: [] };
  if (param.borrowedRecv === true) return { ok: false, drops: [] };
  if (!param.heap) return { ok: false, drops: [] };
  const drops: { list: IrInstr[]; at: number }[] = [];
  for (const list of allLists(fn)) {
    for (let i = 0; i < list.length; i++) {
      const instr = list[i]!;
      if (instr.k === "drop" && instr.local === param.index) {
        drops.push({ list, at: i });
        continue;
      }
      if (mentionsLocal(instr, param.index) && !paramMentionsAreBorrow(instr, param.index)) {
        return { ok: false, drops: [] };
      }
    }
  }
  if (drops.length === 0) return { ok: false, drops: [] };
  return { ok: true, drops };
}

/**
 * Elide the read-only user calls across the module: for each callee whose
 * first parameter the escape analysis proves never stored, returned or
 * dropped inside the body (the frame-end drop excepted), check every call
 * site for the dup-opened sandwich shape; when all of them qualify, the
 * parameter enters `borrowedRecv`, the frame-end drop deletes, and each
 * site names the source local under `borrowRecv`. Mutates the module in
 * place; runs after the sandwich and element walks, whose windows are
 * disjoint from this one (a dup feeding a consuming call refused their
 * scans — the callee-side half is what was missing).
 */
export function elideReadOnlyCallRetains(module: IrModule): void {
  const bodies = module.funcs.filter((f) => f.extern === undefined);
  const listsByFn = new Map<IrFunc, IrInstr[][]>(bodies.map((f) => [f, allLists(f)]));
  // One walk over the whole module indexes every direct call by callee, so
  // a candidate judges only its OWN sites — the pass stays linear in the
  // module's size, the shape an instance-heavy compile needs (hundreds of
  // instances, each a candidate).
  const sitesByCallee = new Map<string, { caller: IrFunc; list: IrInstr[]; at: number }[]>();
  for (const caller of bodies) {
    for (const list of listsByFn.get(caller)!) {
      for (let i = 0; i < list.length; i++) {
        const instr = list[i]!;
        if (instr.k !== "call") continue;
        const arr = sitesByCallee.get(instr.func);
        if (arr !== undefined) arr.push({ caller, list, at: i });
        else sitesByCallee.set(instr.func, [{ caller, list, at: i }]);
      }
    }
  }
  // The rewrite trades the callee's frame-end releases for borrowed sites,
  // so EVERY entry into the candidate must be a direct call this pass
  // rewrites. A body reachable through the funcref table (a vtable thunk, a
  // hoisted closure) also takes ownership through `call_indirect` sites no
  // index can name — deleting its releases would strand the caller's dup —
  // so table members keep their owned ABI.
  const indirectTargets = new Set(module.table ?? []);
  // The rewrite plans accumulate under a scan that never mutates: every
  // candidate's verdict and site windows read the ORIGINAL lists, so no
  // index can go stale under another candidate's rewrite. The splices —
  // dups, drops, several candidates sharing one list — apply in one final
  // sweep, per list, newest index first.
  const cuts = new Map<IrInstr[], number[]>();
  const planCut = (list: IrInstr[], at: number): void => {
    const idxs = cuts.get(list);
    if (idxs === undefined) cuts.set(list, [at]);
    else idxs.push(at);
  };
  for (const fn of bodies) {
    if (fn.exported === true || fn.name === "main") continue; // the ABI is the module's contract
    if (indirectTargets.has(fn.name)) continue; // entries this pass cannot rewrite
    const verdict = readOnlyParam0(fn);
    if (!verdict.ok) continue;
    // Every site — the whole module's, the callee's own recursion included —
    // must be convertible: a dup temp over a live source local, the window's
    // laws holding between the ends. With no direct site at all there is
    // nothing to borrow through, so the body keeps its owned ABI.
    let convertible = true;
    let siteCount = 0;
    for (const site of sitesByCallee.get(fn.name) ?? []) {
      const callerLocals = site.caller.locals;
      const list = site.list;
      const i = site.at;
      const call = list[i] as Extract<IrInstr, { k: "call" }>;
      // A synthetic stamp's zero-argument call (the debug hooks) carries no
      // argument list at all — it can never feed a parameter, so it is no
      // site of this law.
      if (call.args === undefined || call.args.length < 1 || call.args[0] === undefined) continue;
      if (call.borrowRecv === true || call.borrowArgs === true) {
        convertible = false;
        break;
      }
      if (call.argConv !== undefined && call.argConv[0] !== undefined) {
        convertible = false;
        break;
      }
      const t = call.args[0]!;
      const tl = callerLocals[t];
      if (tl === undefined || !tl.heap) {
        convertible = false;
        break;
      }
      let dupAt = -1;
      let source = -1;
      for (let k = i - 1; k >= 0; k--) {
        const instr = list[k]!;
        if (isControl(instr)) break;
        if (instr.k === "dup" && instr.dst === t) {
          dupAt = k;
          source = instr.src;
          break;
        }
        if (mentionsLocal(instr, t)) {
          // A non-dup mention before the dup is a shape the walk does not
          // own; refusing is exact (the temp is write-once).
          break;
        }
      }
      if (dupAt === -1 || source === t) {
        convertible = false;
        break;
      }
      const xl = callerLocals[source];
      if (xl === undefined || !xl.heap) {
        convertible = false;
        break;
      }
      for (let k = dupAt + 1; k < i; k++) {
        const instr = list[k]!;
        if (isControl(instr) || instr.k === "call" || instr.k === "callIndirect") {
          // A call between the ends could reach the source through an alias
          // the static walk cannot name (the element window's law).
          convertible = false;
          break;
        }
        if (mentionsLocal(instr, t) && !allMentionsAreBorrow(instr, t)) {
          convertible = false;
          break;
        }
        if (writesLocal(instr, source) || consumesLocal(instr, source)) {
          convertible = false;
          break;
        }
      }
      if (!convertible) break;
      siteCount++;
    }
    if (!convertible || siteCount === 0) continue;
    // The rewrite plan: the callee's parameter enters the borrowed state,
    // every site names the source directly, every release the owned ABI
    // added deletes. The calls mutate in place (no index moves); the dup
    // and drop positions ride the deferred sweep.
    fn.params[0]!.borrowedRecv = true;
    for (const site of sitesByCallee.get(fn.name) ?? []) {
      const call = site.list[site.at] as Extract<IrInstr, { k: "call" }>;
      if (call.args === undefined || call.args.length < 1 || call.args[0] === undefined) continue;
      if (call.borrowRecv === true || call.borrowArgs === true) continue;
      if (call.argConv !== undefined && call.argConv[0] !== undefined) continue;
      const t = call.args[0]!;
      const tl = site.caller.locals[t];
      if (tl === undefined || !tl.heap) continue;
      let dupAt = -1;
      let source = -1;
      for (let k = site.at - 1; k >= 0; k--) {
        const instr = site.list[k]!;
        if (isControl(instr)) break;
        if (instr.k === "dup" && instr.dst === t) {
          dupAt = k;
          source = instr.src;
          break;
        }
        if (mentionsLocal(instr, t)) break;
      }
      if (dupAt === -1 || source === t) continue;
      call.args = [source, ...call.args.slice(1)];
      call.borrowRecv = true;
      planCut(site.list, dupAt);
    }
    for (const drop of verdict.drops) planCut(drop.list, drop.at);
  }
  for (const [list, idxs] of cuts) {
    idxs.sort((a, b) => b - a);
    for (const at of idxs) list.splice(at, 1);
  }}
