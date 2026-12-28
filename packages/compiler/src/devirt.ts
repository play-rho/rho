/**
 * Post-inline closure devirtualization: rewrite `callIndirect` sites whose
 * callee value is provably the object of a same-function `allocClosure` into
 * direct `call`s of the hoisted body the closure's table slot names.
 *
 * Pipeline position — immediately after `inlineFunctions`, before constant
 * folding. The lowerer's own devirt facts (see lower.ts's `devirtFacts`) die
 * at exactly the shapes the inliner then opens up: a closure value passed as
 * an argument kills the lowerer's proof, but when the argument-receiving
 * function inlines, its parameter becomes a plain local of the caller's frame
 * holding the caller's closure object — and every `callIndirect` through it
 * inside the inlined body is statically dispatchable again. The inliner's
 * argument transfer is a `storeLocal` move, so the fact reaches the parameter
 * through the same copy/move propagation this pass tracks. Running after
 * inlining also recovers facts the lowerer killed for any non-callee use: the
 * facts here are about the OBJECT (its immutable funcref slot), not about the
 * variable's exclusivity, so an escape (argument, store, capture) never
 * invalidates one — only putting a different object in the slot can.
 *
 * Soundness rests on one layout law: a closure object's funcref slot (+12) is
 * written exactly once, by the `allocClosure` expansion itself. The surface
 * language cannot name a fn value's fields, RC dup/drop touch only the header
 * words, and aliasing hands out the same object — so "this local holds an
 * object of THAT allocClosure site" implies "a dispatch through it lands on
 * table[fnSlot]", wherever the identity holds, escaped or not. Trait objects
 * (`allocDyn`) are deliberately NOT tracked: their +12 is a vtable base that
 * the call site biases by the method index, so a bare slot equality would not
 * select one function.
 *
 * The rewrite is ABI-identical, not an approximation: `callIndirect` consumes
 * the callee as its env argument and every argument with it, and the direct
 * call keeps exactly that consumption — the callee becomes argument 0 (the
 * hoisted body's env parameter, owned and dropped by the callee's frame, the
 * same convention the lowerer's devirt fast path emits). RC insert and the
 * balance verifier see an ordinary call like any other.
 *
 * Facts and their stability. A fact is `local -> table slot` propagated
 * through `loadLocal` copies, `storeLocal` moves, `declareLocal` inits and
 * `dup`s; killed by every other redefinition of the local, by `drop`, and at
 * `if` merges where the branches disagree. Inside a `while` a linear walk is
 * not enough — the back-edge re-enters a site with whatever the rest of the
 * body last stored — so each loop runs a recording pass first: every
 * assignment the cycle performs is recorded as its SOURCE (a closure site's
 * slot, a copy of another local, or an unknown redefinition), and the value
 * set of each local resolves to a fixpoint through the copy chains. A local
 * is loop-stable with slot S exactly when its entry fact and every reachable
 * assignment agree on that one S — a per-iteration `dup` chain off a stable
 * parameter qualifies (every iteration carries the same object), while a
 * chain off a loop-reassigned local does not (its source's set grows past
 * one). Rewrites inside nested loops are gated by the OUTERMOST loop's
 * stability map: nested assignment sets are subsets of their ancestor's, so
 * outermost stability implies inner stability.
 *
 * Rewrite condition, all required:
 * 1. The callee local's fact is live at the site and equals its stability
 *    slot (or there is no enclosing loop — then the linear fact is exact).
 * 2. The site's slot operand is the bare slot read the lowerer emits for a
 *    closure call: a `loadField` of +12 (non-heap) from THIS callee, defined
 *    earlier in the same instruction list. A `binop`-composed slot chain is a
 *    trait-object dispatch (the method-index bias) and stays indirect.
 * 3. `table[fnSlot]` names a function (every slot the lowerer claims does).
 *
 * The slot load becomes dead at a rewritten site; it is deleted when it has
 * no other reader in the function (the lowerer gives each site a fresh temp,
 * so the common count is exactly one — the rewrite itself). When the def is
 * not provably single-reader the load stays: a dead i32 load from a valid
 * closure object cannot trap, so leaving it is always sound.
 *
 * Both walks run on explicit work stacks, not recursion: the match lowerer
 * nests one `blockScope` per arm chain, so bodies in the wild are thousands
 * of blocks deep and a recursive walk is a stack-overflow bug (the
 * 5000-arm match pins exactly that).
 */

import { IrInstr, IrModule } from "./ir.js";
import { applyListEdits, type ListEdit } from "./irwalk.js";

/** Byte offset of the funcref-table slot inside a closure object (see ir.ts's allocClosure). */
const CLOSURE_FN_SLOT_OFFSET = 12;

/** The callIndirect instruction plus its containing list and position. */
interface RewriteSite {
  list: IrInstr[];
  index: number;
  /** Table slot's function name — the direct call target. */
  name: string;
  /** The site's slot-load def, when deletable (same list, single reader). */
  slotDefIndex: number;
  slotDeletable: boolean;
}

/**
 * One recorded assignment: a closure-site slot, a copy of another local's
 * value, or an unknown redefinition. The loop-stability fixpoint resolves
 * copies through their sources, so a per-iteration `dup` chain off a stable
 * parameter is stable while a chain off a reassigned local is not.
 */
interface AssignSource {
  site?: number;
  copyOf?: number;
  unknown?: true;
}

/** Table slots are non-negative, so -1 is a safe "unknown value" mark. */
const VALUE_UNKNOWN = -1;

/** The dst this instruction writes (a fresh value into a local), if any. */
function writtenLocal(instr: IrInstr): number | undefined {
  switch (instr.k) {
    case "const":
    case "loadStaticString":
    case "concatN":
    case "allocStruct":
    case "allocEnum":
    case "allocClosure":
    case "allocDyn":
    case "enumInit":
    case "loadLocal":
    case "groupInit":
    case "groupGet":
    case "groupSet":
    case "dup":
    case "storeLocal":
    case "binop":
    case "unop":
    case "simdSplat":
    case "simdExtractLane":
    case "simdReplaceLane":
    case "simdBitSelect":
    case "simdShuffle":
    case "convertInt":
    case "convert":
    case "reinterpret":
    case "enumTag":
    case "loadField":
    case "loadPayload":
      return instr.dst;
    case "declareLocal":
      return instr.local;
    case "call":
    case "callIndirect":
      return instr.dst;
    default:
      // storeField, dupReg, drop, dropField, if, while, return, brk,
      // continue, unreachable, blockScope, leaveBlock: no local is written.
      return undefined;
  }
}

/** Count operand reads of every local in one body (explicit stack, not recursion). */
function countReads(body: IrInstr[]): Map<number, number> {
  const reads = new Map<number, number>();
  const note = (local: number | undefined): void => {
    if (local === undefined) return;
    reads.set(local, (reads.get(local) ?? 0) + 1);
  };
  const stack: IrInstr[][] = [body];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      switch (instr.k) {
        case "loadLocal":
        case "storeLocal":
        case "unop":
        case "convert":
        case "reinterpret":
        case "convertInt":
        case "groupGet":
        case "groupSet":
        case "simdSplat":
        case "simdExtractLane":
          note(instr.src);
          break;
        case "simdReplaceLane":
          note(instr.src);
          note(instr.value);
          break;
        case "simdBitSelect":
          note(instr.a);
          note(instr.b);
          note(instr.mask);
          break;
        case "simdShuffle":
          note(instr.a);
          note(instr.b);
          break;
        case "binop":
          note(instr.lhs);
          note(instr.rhs);
          break;
        case "enumTag":
        case "loadField":
        case "loadPayload":
          note(instr.local);
          break;
        case "call":
          for (const arg of instr.args) note(arg);
          break;
        case "callIndirect":
          note(instr.callee);
          note(instr.slot);
          for (const arg of instr.args) note(arg);
          break;
        case "if":
          note(instr.cond);
          stack.push(instr.then, instr.else);
          break;
        case "switch":
          note(instr.cond);
          stack.push(...instr.cases.map((c) => c.body), instr.fallback);
          break;
        case "while":
          stack.push(instr.condInstrs, instr.body);
          note(instr.cond);
          break;
        case "return":
          note(instr.src);
          break;
        case "declareLocal":
          note(instr.init);
          break;
        case "concatN":
          for (const piece of instr.pieces) note(piece);
          break;
        case "allocStruct":
          for (const field of instr.fields) note(field.src);
          break;
        case "allocEnum":
        case "enumInit":
          for (const payload of instr.payloads) note(payload.src);
          break;
        case "allocClosure":
          for (const capture of instr.captures) note(capture.src);
          break;
        case "allocDyn":
          note(instr.payload);
          break;
        case "groupInit":
          for (const field of instr.fields) note(field.src);
          break;
        case "storeField":
          note(instr.local);
          note(instr.src);
          break;
        case "drop":
          note(instr.local);
          break;
        case "dropField":
          note(instr.local);
          break;
        case "blockScope":
          stack.push(instr.body);
          break;
        default:
          break;
      }
    }
  }
  return reads;
}

/** Copy a fact through a copy/move: dst takes src's identity, src keeps its own. */
function transferFact(facts: Map<number, number>, src: number, dst: number): void {
  const slot = facts.get(src);
  if (slot !== undefined) facts.set(dst, slot);
  else facts.delete(dst);
}

/**
 * One function's walk, driven by an explicit work stack (deeply nested
 * bodies — match arm chains — must not recurse). Two modes over the same
 * traversal: RECORDING (the per-loop analysis — every assignment's source
 * lands in the active record stack) and REWRITING (callIndirect sites that
 * pass the gate are collected for the final rewrite). Deterministic IR makes
 * the two walks of one range see identical fact sequences.
 */
class Walker {
  private reads: Map<number, number>;
  private table: string[];
  /** Loop-stability gate for rewrites: local -> the only slot it may hold. */
  private stable: Map<number, number> | null = null;
  /** Active assignment records; non-null exactly while recording. */
  private recs: Map<number, AssignSource[]>[] | null = null;
  private rewrites: RewriteSite[] = [];
  /** The work stack: every walkList call schedules its driver here. */
  private readonly work: (() => void)[] = [];

  constructor(reads: Map<number, number>, table: string[]) {
    this.reads = reads;
    this.table = table;
  }

  private recordAssign(local: number, source: AssignSource): void {
    if (this.recs === null) return;
    for (const rec of this.recs) {
      let list = rec.get(local);
      if (list === undefined) rec.set(local, (list = []));
      list.push(source);
    }
  }

  /** Drain the work stack; call after scheduling the entry body. */
  run(): void {
    while (this.work.length > 0) this.work.pop()!();
    this.applyRewrites();
  }

  /**
   * Schedule one instruction list for walking with the facts live at its
   * entry, mutating `facts` into the facts live at its exit (complete when
   * the scheduled driver has run).
   */
  walkList(instrs: IrInstr[], facts: Map<number, number>): void {
    // Most recent def per local WITHIN this list, for the slot-load check.
    // The lowerer emits a site's slot load immediately before its
    // callIndirect and the inliner copies bodies verbatim, so the def is
    // always same-list; a miss only costs the rewrite, never soundness.
    const defs = new Map<number, number>();
    let i = 0;
    const step = (): void => {
      while (i < instrs.length) {
        const index = i++;
        const instr = instrs[index]!;
        switch (instr.k) {
          case "allocClosure":
            // The object's funcref slot is static from creation on — captures
            // or not. (Trait objects take the allocDyn path and stay untracked.)
            facts.set(instr.dst, instr.fnSlot);
            this.recordAssign(instr.dst, { site: instr.fnSlot });
            defs.set(instr.dst, index);
            break;
          case "loadLocal":
          case "storeLocal":
          case "dup":
            transferFact(facts, instr.src, instr.dst);
            this.recordAssign(instr.dst, { copyOf: instr.src });
            defs.set(instr.dst, index);
            break;
          case "declareLocal":
            if (instr.init !== undefined) {
              transferFact(facts, instr.init, instr.local);
              this.recordAssign(instr.local, { copyOf: instr.init });
            } else {
              facts.delete(instr.local);
              this.recordAssign(instr.local, { unknown: true });
            }
            defs.set(instr.local, index);
            break;
          case "drop":
            facts.delete(instr.local);
            break;
          case "callIndirect": {
            const siteSlot = instr.slot;
            if (instr.dst !== undefined) {
              facts.delete(instr.dst);
              this.recordAssign(instr.dst, { unknown: true });
            }
            const slot = facts.get(instr.callee);
            const name = slot !== undefined ? this.table[slot] : undefined;
            const defIndex = defs.get(siteSlot);
            const def = defIndex !== undefined ? instrs[defIndex] : undefined;
            const bareSlotLoad =
              defIndex !== undefined &&
              def !== undefined &&
              def.k === "loadField" &&
              def.local === instr.callee &&
              def.offset === CLOSURE_FN_SLOT_OFFSET &&
              def.heap === false;
            const stableSlot = this.stable === null ? slot : this.stable.get(instr.callee);
            if (
              this.recs === null && // the recording walk never collects
              slot !== undefined &&
              name !== undefined &&
              stableSlot === slot &&
              bareSlotLoad
            ) {
              this.rewrites.push({
                list: instrs,
                index,
                name,
                slotDefIndex: defIndex,
                slotDeletable: this.reads.get(siteSlot) === 1,
              });
            }
            break;
          }
          case "if": {
            // Each branch walks a copy; a local survives the merge only when
            // both branches leave it holding the same object.
            const thenFacts = new Map(facts);
            const elseFacts = new Map(facts);
            const thenBody = instr.then;
            const elseBody = instr.else;
            // LIFO: then, else, merge, resume this list.
            this.work.push(step);
            this.work.push(() => {
              for (const [local, slot] of thenFacts) {
                if (elseFacts.get(local) !== slot) facts.delete(local);
              }
              for (const local of elseFacts.keys()) {
                if (!thenFacts.has(local)) facts.delete(local);
              }
            });
            this.work.push(() => this.walkList(elseBody, elseFacts));
            this.work.push(() => this.walkList(thenBody, thenFacts));
            return;
          }
          case "while": {
            // The cycle is analyzed first: one recording walk over cond+body
            // collects every assignment the back-edge can perform. The
            // stability fixpoint then decides which locals hold one value
            // across iterations; the rewrite walk gates on the OUTERMOST
            // loop's map (nested assignment sets are subsets of the
            // ancestor's, so outermost stability implies inner stability).
            const entry = new Map(facts);
            const rec: Map<number, AssignSource[]> = new Map();
            const savedRecs = this.recs;
            const savedStable = this.stable;
            const condInstrs = instr.condInstrs;
            const loopBody = instr.body;
            let stable: Map<number, number> | undefined;
            // LIFO: record walk, stability fixpoint, rewrite walk (rewrite
            // mode only — its gate is the outermost map), post-loop facts,
            // resume this list.
            this.work.push(step);
            this.work.push(() => {
              // Post-loop facts: the cycle's stable locals keep their entry
              // fact (zero iterations included); anything the cycle rewrites
              // to other or unknown values leaves with no fact.
              for (const [local, slot] of entry) {
                if (!rec.has(local)) continue; // untouched: fact persists
                if (stable!.get(local) !== slot) facts.delete(local);
              }
            });
            if (savedRecs === null) {
              this.work.push(() => {
                this.stable = savedStable ?? stable!;
                // The gate restore is pushed BEFORE the walk drivers so it
                // pops AFTER them (LIFO) — pushed last it would run first and
                // flip this.stable back while the walks are still pending.
                this.work.push(() => {
                  this.stable = savedStable;
                });
                this.walkList(condInstrs, new Map(entry));
                this.walkList(loopBody, new Map(entry));
              });
            }
            this.work.push(() => {
              stable = this.stabilityMap(rec, entry);
              this.recs = savedRecs;
            });
            this.recs = savedRecs === null ? [rec] : [rec, ...savedRecs];
            this.work.push(() => {
              this.walkList(condInstrs, new Map(entry));
              this.walkList(loopBody, new Map(entry));
            });
            return;
          }
          case "switch": {
            // The match dispatch's arms: each walks a copy of the facts, and
            // a local survives the merge only when every arm leaves it
            // holding the same object (the `if`'s two-branch rule over N+1).
            const armFacts = instr.cases.map(() => new Map(facts));
            armFacts.push(new Map(facts));
            const arms = [...instr.cases.map((c) => c.body), instr.fallback];
            this.work.push(step);
            this.work.push(() => {
              for (const [local, slot] of armFacts[0]!) {
                if (armFacts.some((m) => m.get(local) !== slot)) facts.delete(local);
              }
              for (const local of armFacts[armFacts.length - 1]!.keys()) {
                if (armFacts.some((m) => !m.has(local))) facts.delete(local);
              }
            });
            for (let ai = arms.length - 1; ai >= 0; ai--) {
              const body = arms[ai]!;
              const own = armFacts[ai]!;
              this.work.push(() => this.walkList(body, own));
            }
            return;
          }
          case "blockScope":
            this.work.push(step);
            this.work.push(() => this.walkList(instr.body, facts));
            return;
          default: {
            const dst = writtenLocal(instr);
            if (dst !== undefined) {
              facts.delete(dst);
              this.recordAssign(dst, { unknown: true });
              defs.set(dst, index);
            }
            break;
          }
        }
      }
    };
    this.work.push(step);
  }

  /**
   * The loop-stability map of one recorded cycle: local -> the single table
   * slot every iteration sees. The value set of each local starts at its
   * entry fact and grows through the recorded assignment sources (closure
   * sites contribute their slot, copies contribute their source's set,
   * unknown redefinitions contribute UNKNOWN) until the fixpoint; a local is
   * stable exactly when its set holds one concrete slot. Entry locals the
   * cycle never touches are trivially stable.
   */
  private stabilityMap(
    rec: Map<number, AssignSource[]>,
    entry: Map<number, number>,
  ): Map<number, number> {
    const possible = new Map<number, Set<number>>();
    for (const [local, slot] of entry) possible.set(local, new Set([slot]));
    for (const local of rec.keys()) {
      if (!possible.has(local)) possible.set(local, new Set());
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const [local, sources] of rec) {
        const set = possible.get(local)!;
        for (const source of sources) {
          if (source.site !== undefined) {
            if (!set.has(source.site)) {
              set.add(source.site);
              changed = true;
            }
          } else if (source.copyOf !== undefined) {
            const upstream = possible.get(source.copyOf);
            if (upstream !== undefined) {
              for (const value of upstream) {
                if (!set.has(value)) {
                  set.add(value);
                  changed = true;
                }
              }
            }
          } else if (!set.has(VALUE_UNKNOWN)) {
            set.add(VALUE_UNKNOWN);
            changed = true;
          }
        }
      }
    }
    const stable = new Map<number, number>();
    for (const [local, set] of possible) {
      if (set.size !== 1) continue;
      const only = [...set][0]!;
      if (only !== VALUE_UNKNOWN) stable.set(local, only);
    }
    for (const [local, slot] of entry) {
      if (!rec.has(local)) stable.set(local, slot);
    }
    return stable;
  }

  applyRewrites(): void {
    if (this.rewrites.length === 0) return;
    // In-place replacement first (no index shifts), then the dead slot-load
    // deletions per list, descending.
    for (const site of this.rewrites) {
      const old = site.list[site.index] as Extract<IrInstr, { k: "callIndirect" }>;
      const direct: IrInstr = {
        k: "call",
        func: site.name,
        args: [old.callee, ...old.args],
        // The rewritten site keeps the borrowed-env convention the lowering
        // gave the callIndirect (or the consumed law it had): the callee
        // object rides as argument 0 exactly as the indirect site passed it.
        ...(old.borrowRecv === true ? { borrowRecv: true as const } : {}),
        ...(old.dst !== undefined ? { dst: old.dst } : {}),
      };
      site.list[site.index] = direct;
    }
    const deletions = new Map<IrInstr[], number[]>();
    for (const site of this.rewrites) {
      if (!site.slotDeletable) continue;
      let list = deletions.get(site.list);
      if (list === undefined) deletions.set(site.list, (list = []));
      list.push(site.slotDefIndex);
    }
    for (const [list, indices] of deletions) {
      const edits: ListEdit[] = indices.map((pos) => ({ pos, deleteCount: 1 }));
      applyListEdits(list, edits);
    }
  }
}

/**
 * The pass entry: rewrite every function body in place. Extern declarations
 * have no body to walk (the emitter places the import or drops the function).
 */
export function devirtualizeCalls(module: IrModule): void {
  for (const fn of module.funcs) {
    if (fn.extern !== undefined) continue;
    const reads = countReads(fn.body);
    const walker = new Walker(reads, module.table ?? []);
    walker.walkList(fn.body, new Map());
    walker.run();
  }
}
