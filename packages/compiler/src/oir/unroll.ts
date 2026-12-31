/**
 * The optimization IR's unroll pass: the counting-loop 2x/full unroll and
 * the loop-carried recurrence (LCG) rewrite beside it, their PROOF on the
 * structured-SSA form, their application on the MIR body (spec/internals/
 * optimization-ir.md, decision 4, step 6).
 *
 * The driver law is the hoist and strength steps': THIS PASS IS THE
 * PIPELINE'S UNROLL STEP (the counting-loop unroll and the LCG rewrite
 * beside it) — the only one. Every function the substrate
 * can model rides it; a function whose conversion bails KEEPS ITS
 * ORIGINAL BODY and the pass skips it, the reason counted in the
 * result's census fields — exactly one unroll path touches any one
 * function, and there is no second unroll (the fallback retirement). The application stays on MIR (the hoist
 * step's header carries the post-insert finding, and these rewrites'
 * outputs are whole-loop replacements the downstream MIR passes and the
 * emitter already read): the form is the pass's ANALYSIS substrate — the
 * record's own framing ("the counting-loop unroll reads trip counts from
 * the range analysis on the loop tree"). The clone SOURCES are the MIR
 * body list, not the form's instruction set: the construction dissolved
 * the scalar carrier stores, and the rewrites must clone the rows the
 * loop's join actually spells. The form supplies the identities (the
 * step chain, the recurrence chain, the segment bounds, the privatized
 * rows); the MIR lists supply the clone bodies.
 *
 * What the move changes is the PROOF:
 *
 * - **The counting shape is structural.** The legacy matched the
 *   condition spelling and hunted the start and step through write-once
 *   copies with domination scans; on the form the counter is a header
 *   argument whose latch hand-off spells `k + 1`, the start is the enter
 *   edge's hand-off resolved to an exact constant, and the domination
 *   spans are the dominator tree. A loop whose body is not one flat
 *   block, whose exit joins from anything but the false edge, or whose
 *   bound is not invariant refuses — the same shape law, read off the
 *   skeleton instead of off lists.
 * - **The trip count is a value resolution.** The bound value resolves
 *   to the trip constant the full unroll needs; the growth budgets carry
 *   over unchanged.
 * - **The step chain and the clone laws become use enumeration.** The
 *   step chain is the latch hand-off's def tree inside the body block; a
 *   member whose row is read outside the chain stays in the clone source
 *   (the legacy's reader law, answered by one read count over the same
 *   lists, cascade included); a chain value any block outside the loop's
 *   frame reads refuses the loop (the conservative direction of the
 *   pooled-row case). The LCG segment's reads classify by SSA identity
 *   (the counter, the state, a segment def the clone's env threads, an
 *   invariant value — anything else refused), and law 3 (no outside
 *   reader of a privatized temp) is the same enumeration.
 * - **The recognition reads the form's actual spellings.** A read-only
 *   local stays a frame slot, so the body's array-reference reads are
 *   `loadLocal` rows — invariant re-reads the clone performs verbatim,
 *   admitted where the legacy list shape had the same rows. The earlier
 *   const-prop/GVN may deduplicate a chain constant into a dominating
 *   block; a pure constant is accepted from anywhere (the clone emits
 *   its own, and nothing remains in the body list to remove).
 *
 * Runs in the growth window before rc-insert, as TWO passes at the two
 * slots the pre-rewrite passes occupied: `oirLcgUnrollLoops` at the `lcgunroll`
 * slot (the growth window's first rewrite, before the unswitch and the
 * vectorizer) and `oirCountingUnrollLoops` at the `unroll` slot (after
 * the vectorizer, whose candidates must meet the step-+1 spelling — an
 * unroll-first order re-spells the step the vectorizer's counting law
 * reads, and every vectorization declines; the order the differential
 * gate's vectier legs pin). The emitted MIR is the recognized rewrites'
 * exact shapes (prelude + group loop + verbatim tail; the straight-line
 * full unroll; the four-advance LCG group), so rc-insert and the balance
 * verifier re-check it like any pre-insert output. A bail keeps the
 * function's ORIGINAL BODY whole — the pass skips it and the census names
 * the reason; there is no second unroll (the fallback retirement: the
 * substrate is the only optimizer).
 *
 * The counting slot's SIZE FACE: the slot runs at every optimizing level,
 * and the size level (`fullOnly`) keeps only the straight-line full
 * unroll — the one face whose replacement is at or under the rolled
 * form's own spelling. The rolled loop pays the scaffolding, the
 * per-iteration condition and the per-iteration step and backedge; the
 * full unroll pays one constant per copy beside a verbatim body copy and
 * the one-time exit store, inside the same admission window (a constant
 * trip of two through MAX_FULL_TRIP, MIN_BODY, the MAX_FULL_INSTRS
 * emission budget), so the corpus's size level compiles the admitted
 * loops no larger than speed's. The growth faces — the 2x group +
 * verbatim tail and the four-advance LCG group, each of which duplicates
 * the body — stand down at the size level on the form's plans (a loop
 * whose trip does not resolve takes no plan; a full-unroll budget
 * refusal stays an ordinary loop), and a bail at any level leaves the
 * function's original loop untouched.
 */

import type { IrFunc, IrInstr, IrLocal, IrModule } from "../ir.js";
import { writerOf, readCount, scalarKind } from "../irwalk.js";
import { lowerToOir, OirBail } from "./form.js";
import type { OirFunc, OirInstr, OirValue } from "./form.js";
import { loopTreeOf } from "./looptree.js";
import type { OirLoop } from "./looptree.js";

/** The pass's tally: the rewrite counts plus the conversion split. */
export interface OirUnrollResult {
  /** Counting loops rewritten (2x group or full straight-line). */
  counting: number;
  /** LCG recurrences rewritten (4x group). */
  lcg: number;
  /** Functions whose judgment ran on the OIR form. */
  oirFuncs: number;
  /** Functions whose conversion declined (the original body kept whole). */
  bailedFuncs: number;
  /** The per-reason bail tally (reason code -> function count). */
  bailReasons: Record<string, number>;
}

/** Element-get base names the counting body's calls may have (the
 * element-access family — the runtime's bounds-proof-preserving reads). */
const GET_BASES: ReadonlySet<string> = new Set([
  "rho_array_get",
  "rho_array_get1",
  "rho_array_get8",
  "rho_array_get8f",
  "rho_bytes_get",
]);

/** Element-store base names the LCG segment's one call may have. */
const STORE_BASES: ReadonlySet<string> = new Set([
  "rho_array_set",
  "rho_array_set8",
  "rho_array_set8f",
  "rho_array_set1",
  "rho_bytes_set",
]);

/** Numeric headroom for every constant that enters an emitted instruction. */
const NUM_LIMIT = 1 << 30;

/** Most loops one function may unroll (module-bytes guard). */
const MAX_UNROLLS_PER_FUNC = 8;

/** Smallest body (past the counter's step) worth doubling. The substrate
 * spelling reads thinner than the lowerer's: the legalized form carries the
 * counter's step as a direct binop write to the carrier row, GVN commons the
 * step's constant beside every other 1 in the body, and the join's
 * store-backs leave the body list — a two-statement loop the legacy
 * spelling spelled as four-plus instructions now spells as two, below the
 * old bar, and the trip guard's own boundary tests red for it. The
 * emission budget (MAX_FULL_INSTRS on the straight-line copy, the 2x
 * group's own size law) still bounds the cost; the bar guards taste, not
 * correctness, so it follows the spelling. */
const MIN_BODY = 2;

/** Largest trip count the full unroll accepts (module-bytes guard). */
const MAX_FULL_TRIP = 64;

/** Largest straight-line body the full unroll may emit, in IR instructions. */
const MAX_FULL_INSTRS = 512;

/** The substrate's size cap: the facts layer's own law (raised with the measured curve, lab/results/facts-cap-curve.json). */
const SUBSTRATE_INSTR_CAP = 131072;

/** The LCG group's fixed element count (the recognized rewrite's constant). */
const LCG_GROUP = 4;

const I32_ROW = (index: number, isTemp: boolean): IrLocal => ({
  index,
  type: { kind: "prim", name: "i32", wasm: "i32", heap: false },
  wasm: "i32",
  heap: false,
  isParam: false,
  isTemp,
});

/**
 * Run the LCG recurrence rewrite over the whole module, at the growth
 * window's first slot — the slot the pre-rewrite `lcgunroll` pass
 * occupied, so the vectorizer and the counting unroll meet the rewritten
 * spelling exactly as they did on the legacy pipeline. Per function,
 * convert to the SSA form, judge the recurrence shape on the form, apply
 * to the MIR body — or, on a bail, keep the original body and count the
 * reason. Mutates the module in place; the counters are the caller's
 * diagnostics.
 */
export function oirLcgUnrollLoops(module: IrModule): OirUnrollResult {
  return unrollWalk(module, "lcg");
}

/**
 * Run the counting-loop 2x/full unroll over the whole module, at the
 * slot the pre-rewrite `unroll` pass occupied — AFTER the vectorizer,
 * whose candidates must meet the step-+1 spelling (an unroll-first order
 * re-spells the step the counting law reads, and every vectorization
 * declines). Per function, convert to the SSA form, judge on the form,
 * apply to the MIR body — or, on a bail, keep the original body and
 * count the reason. `fullOnly` (the size level's face) keeps only the
 * straight-line full unroll: a plan whose trip does not resolve takes no
 * rewrite, a full-unroll budget refusal stays an ordinary loop, and the
 * 2x group stands down on the form's plans. Mutates the module in
 * place; the counters are the caller's diagnostics.
 */
export function oirCountingUnrollLoops(module: IrModule, fullOnly = false): OirUnrollResult {
  return unrollWalk(module, "counting", fullOnly);
}

/**
 * The shared module walk behind both slots: per function, convert to the
 * SSA form, judge on the form, apply to the MIR body — or, on a bail,
 * keep the original body and count the reason. Mutates the module in
 * place; the counters are the caller's diagnostics.
 */
function unrollWalk(module: IrModule, mode: "lcg" | "counting", fullOnly = false): OirUnrollResult {
  const result: OirUnrollResult = { counting: 0, lcg: 0, oirFuncs: 0, bailedFuncs: 0, bailReasons: {} };
  for (const fn of module.funcs) {
    if (fn.extern !== undefined) continue; // no body to walk
    if (!bearsFlatCountingLoop(fn)) continue; // no candidate shape: no target
    if (countBodyInstrs(fn.body) > SUBSTRATE_INSTR_CAP) {
      // The facts layer's own size law (the hoist step's gate carries the
      // full argument): above the cap the conversion declines — the
      // function keeps its original body and the census names the reason.
      result.bailReasons["substrate-cap"] = (result.bailReasons["substrate-cap"] ?? 0) + 1;
      result.bailedFuncs++;
      continue;
    }
    try {
      const oir = lowerToOir(fn);
      const plans = unrollOnForm(fn, oir, mode, fullOnly);
      const applied = applyUnrollPlan(fn, oir, plans, fullOnly);
      result.counting += applied.counting;
      result.lcg += applied.lcg;
      result.oirFuncs++;
    } catch (err) {
      if (!(err instanceof OirBail)) throw err; // a real bug is never a bail
      // The all-or-nothing law: keep the original body whole and count
      // the reason — never a half-converted shape, never a second unroll.
      result.bailReasons[err.reason] = (result.bailReasons[err.reason] ?? 0) + 1;
      result.bailedFuncs++;
    }
  }
  return result;
}

/** The body's instruction count, capped early. */
function countBodyInstrs(body: IrInstr[]): number {
  let n = 0;
  const stack: IrInstr[][] = [body];
  while (stack.length > 0 && n <= SUBSTRATE_INSTR_CAP) {
    const list = stack.pop()!;
    for (const instr of list) {
      n++;
      if (n > SUBSTRATE_INSTR_CAP) return n;
      switch (instr.k) {
        case "if":
          stack.push(instr.then, instr.else);
          break;
        case "while":
          stack.push(instr.condInstrs, instr.body);
          break;
        case "switch":
          for (const c of instr.cases) stack.push(c.body);
          stack.push(instr.fallback);
          break;
        case "blockScope":
          stack.push(instr.body);
          break;
        default:
          break;
      }
    }
  }
  return n;
}

/** Whether the body carries a `while` whose condition ends in a plain i32
 * `lt` compare (a counting shape's necessary condition — the cheap
 * pre-scan so straight-line functions never pay the conversion). */
function bearsFlatCountingLoop(fn: IrFunc): boolean {
  let found = false;
  const stack: IrInstr[][] = [fn.body];
  while (stack.length > 0 && !found) {
    const list = stack.pop()!;
    for (const instr of list) {
      if (instr.k === "while") {
        const last = instr.condInstrs[instr.condInstrs.length - 1];
        if (last !== undefined && last.k === "binop" && last.op === "lt" && last.wasm === "i32") {
          found = true;
          break;
        }
        stack.push(instr.condInstrs, instr.body);
      } else if (instr.k === "if") {
        stack.push(instr.then, instr.else);
      } else if (instr.k === "switch") {
        for (const c of instr.cases) stack.push(c.body);
        stack.push(instr.fallback);
      } else if (instr.k === "blockScope") {
        stack.push(instr.body);
      }
    }
  }
  return found;
}

/** A resolved exact-constant chase over OIR values (const defs compose
 * through add/sub/mul; everything else refuses). */
function makeConstOf() {
  const constOf = (v: OirValue, depth: number): number | undefined => {
    if (depth > 24) return undefined;
    if (v.kind !== "instr" || v.instr === undefined) return undefined;
    const raw = v.instr.raw;
    if (raw.k === "const" && raw.wasm === "i32") {
      const n = Number(raw.value);
      return Number.isInteger(n) && Math.abs(n) < NUM_LIMIT ? n : undefined;
    }
    if (raw.k === "binop" && raw.wasm === "i32" && raw.mask === undefined) {
      const a = constOf(v.instr.operands[0]!, depth + 1);
      const b = constOf(v.instr.operands[1]!, depth + 1);
      if (a === undefined || b === undefined) return undefined;
      if (raw.op === "add") return Math.abs(a + b) < NUM_LIMIT ? a + b : undefined;
      if (raw.op === "sub") return Math.abs(a - b) < NUM_LIMIT ? a - b : undefined;
      if (raw.op === "mul") return Math.abs(a * b) < NUM_LIMIT ? a * b : undefined;
    }
    return undefined;
  };
  return constOf;
}

/** The affine form of `x` over the carried value `v`: `coef * v + offset`. */
function affineOf(x: OirValue, v: OirValue, constOf: (v: OirValue, depth: number) => number | undefined, depth: number): { coef: number; offset: number } | undefined {
  if (depth > 24) return undefined;
  if (x === v) return { coef: 1, offset: 0 };
  if (x.kind !== "instr" || x.instr === undefined) return undefined;
  const raw = x.instr.raw;
  if (raw.k === "binop" && !x.heap && (raw.wasm === "i32" || raw.wasm === "i64") && raw.mask === undefined) {
    const a = x.instr.operands[0]!;
    const b = x.instr.operands[1]!;
    const fa = affineOf(a, v, constOf, depth + 1);
    const fb = affineOf(b, v, constOf, depth + 1);
    if (raw.op === "add") {
      if (fa !== undefined && fb !== undefined) return { coef: fa.coef + fb.coef, offset: fa.offset + fb.offset };
      if (fa !== undefined) {
        const k = constOf(b, 0);
        return k !== undefined ? { coef: fa.coef, offset: fa.offset + k } : undefined;
      }
      if (fb !== undefined) {
        const k = constOf(a, 0);
        return k !== undefined ? { coef: fb.coef, offset: fb.offset + k } : undefined;
      }
      return undefined;
    }
    if (raw.op === "sub") {
      if (fa !== undefined && fb !== undefined) return { coef: fa.coef - fb.coef, offset: fa.offset - fb.offset };
      if (fa !== undefined) {
        const k = constOf(b, 0);
        return k !== undefined ? { coef: fa.coef, offset: fa.offset - k } : undefined;
      }
      return undefined;
    }
    if (raw.op === "mul") {
      if (fa !== undefined && fb !== undefined) return undefined;
      const side = fa !== undefined ? fa : fb;
      const other = fa !== undefined ? b : a;
      const k = constOf(other, 0);
      if (side === undefined || k === undefined) return undefined;
      return { coef: side.coef * k, offset: side.offset * k };
    }
  }
  return undefined;
}

/** One recognized loop: everything the MIR application needs, decided on
 * the form. */
interface LoopPlan {
  loop: OirLoop;
  kind: "counting" | "lcg";
  /** The counter's MIR row (the carrier row the body spells). */
  kRow: number;
  boundRow: number;
  start: number;
  /** The step chain: the latch hand-off's def raws inside the body. */
  chainRaws: Set<IrInstr>;
  /** The counting shape's trip, when the full unroll's budget holds. */
  trip: number | undefined;
  /** The LCG shape: the state row, the recurrence add's dst row, the
   * constants, and the privatized temp rows. */
  sRow?: number;
  sNewRow?: number;
  a?: number;
  c?: number;
  privatized?: number[];
}

/** The whole-form judgment, narrowed to one slot's shape: the LCG slot
 * judges the recurrence shape alone, the counting slot the flat counting
 * shape alone — the sibling slot's pass owns its shape at its own place
 * in the pipeline, exactly as the two pre-rewrite passes did. `fullOnly` (the
 * size level's face) refuses the counting plans whose trip does not
 * resolve: the 2x group is the growth face the size level never runs. */
function unrollOnForm(fn: IrFunc, oir: OirFunc, mode: "lcg" | "counting", fullOnly = false): LoopPlan[] {
  const plans: LoopPlan[] = [];
  const tree = loopTreeOf(oir);
  if (tree.loops.length === 0) return plans;
  const constOf = makeConstOf();
  const rowIsTemp = (row: number): boolean => fn.locals[row]?.isTemp === true;

  // The value -> use-blocks table: the clone laws' outside-reader queries.
  const usesByValue = new Map<number, Set<number>>();
  const note = (v: OirValue, block: OirInstr["block"]): void => {
    let set = usesByValue.get(v.id);
    if (set === undefined) usesByValue.set(v.id, (set = new Set()));
    set.add(block.id);
  };
  for (const b of oir.blocks) {
    for (const s of b.instrs) {
      if (s.dead) continue;
      for (const o of s.operands) note(o, b);
    }
    const t = b.term;
    if (t === null) continue;
    if (t.k === "branch") {
      note(t.cond, b);
      const edges = t.shape === "switch" ? t.edges : [t.t, t.f];
      for (const e of edges) {
        for (const a of e.args) note(a, b);
        for (const sp of e.spill ?? []) note(sp.src, b);
      }
    }
    if (t.k === "jump") {
      for (const a of t.edge.args) note(a, b);
      for (const sp of t.edge.spill ?? []) note(sp.src, b);
    }
    if (t.k === "return" && t.val !== null) note(t.val, b);
  }

  // The per-loop frame block sets.
  const frames = new Map<OirLoop, Set<number>>();
  const frameOf = (loop: OirLoop): Set<number> => {
    let ids = frames.get(loop);
    if (ids === undefined) {
      ids = new Set<number>();
      for (const b of oir.blocks) {
        if (b.id === loop.exit.id) continue;
        if (tree.inConditionRegion(loop, b) || tree.inBodyFrame(loop, b)) ids.add(b.id);
      }
      frames.set(loop, ids);
    }
    return ids;
  };

  for (const loop of tree.loops) {
    const plan = planLoop(fn, oir, loop, frameOf(loop), usesByValue, constOf, rowIsTemp, mode, fullOnly);
    if (plan !== undefined) plans.push(plan);
  }
  return plans;
}

/** Whether any read of `v` sits in a block outside `frameIds` (the
 * conservative refusal direction of the clone laws' outside-reader
 * queries). */
function readOutsideFrame(v: OirValue, usesByValue: Map<number, Set<number>>, frameIds: Set<number>): boolean {
  const set = usesByValue.get(v.id);
  if (set === undefined) return false;
  for (const id of set) {
    if (!frameIds.has(id)) return true;
  }
  return false;
}

/** The shared flat counting-shape skeleton plus the step chain, or
 * undefined. */
function flatCountingShape(
  loop: OirLoop,
  frameIds: Set<number>,
  usesByValue: Map<number, Set<number>>,
  constOf: (v: OirValue, depth: number) => number | undefined,
): { k: OirValue; kRow: number; bound: OirValue; boundRow: number; start: number; stepChain: OirInstr[] } | undefined {
  // -- the skeleton. --------------------------------------------------------
  if (loop.branch !== loop.header) return undefined; // a carried condition: not the flat shape
  const term = loop.branch.term;
  if (term === null || term.k !== "branch" || term.shape !== "while") return undefined;
  if (loop.bodyChain.length !== 1) return undefined; // a flat body: one block
  if (loop.latchEdges.length !== 1) return undefined; // no continues
  if (loop.exit.edgesIn.length !== 1 || loop.exit.edgesIn[0]!.flow !== "fall") return undefined; // no breaks
  const condDef = term.cond.kind === "instr" ? term.cond.instr : undefined;
  if (condDef === undefined || condDef.raw.k !== "binop" || condDef.raw.op !== "lt" || condDef.raw.wasm !== "i32") return undefined;
  const lhs = condDef.operands[0]!;
  const rhs = condDef.operands[1]!;

  // -- the counter: the condition's left side, stepped +1 on the latch. -----
  const k = lhs;
  if (k.kind !== "param" || k.block !== loop.header) return undefined;
  const idx = loop.header.params.indexOf(k);
  if (idx < 0) return undefined;
  const latch = loop.latchEdges[0]!;
  const kArg = latch.args[idx];
  if (kArg === undefined) return undefined;
  const kAff = affineOf(kArg, k, constOf, 0);
  if (kAff === undefined || kAff.coef !== 1 || kAff.offset !== 1) return undefined;

  // -- the start: the enter hand-off resolves to an exact constant. ---------
  const enterArg = loop.enterEdge.args[idx];
  if (enterArg === undefined) return undefined;
  const start = constOf(enterArg, 0);
  if (start === undefined || Math.abs(start) >= NUM_LIMIT) return undefined;

  // -- the bound: invariant, and not the counter. ---------------------------
  const bound = rhs;
  if (bound === k) return undefined;
  if (bound.kind === "param" && bound.block === loop.header) return undefined;
  const boundDefBlock = bound.kind === "instr" ? bound.instr?.block : bound.block;
  if (boundDefBlock !== undefined && frameIds.has(boundDefBlock.id)) return undefined;
  const boundRow = bound.kind === "param" ? bound.carriedSlot! : bound.slot;

  // -- the body: one flat block, no heap writes, no extra-results. ----------
  // A heap-typed dst is an allocation or a producer of an object the clone
  // laws cannot thread — EXCEPT the loadLocal of an object reference: a
  // read-only local stays a frame slot in the form, the body re-reads it
  // per iteration, and the clone performs the same re-read verbatim (its
  // RC discipline is rc-insert's, which sees the clones as ordinary
  // pre-insert code).
  const bodyBlock = loop.bodyChain[0]!;
  const bodyInstrs = bodyBlock.instrs.filter((s) => !s.dead);
  for (const s of bodyInstrs) {
    if (s.dst !== null && s.dst.heap && s.raw.k !== "loadLocal") return undefined;
    if (s.dst2 !== undefined) return undefined;
  }

  // -- the step chain: the latch hand-off's defs inside the body block. -----
  const stepChain: OirInstr[] = [];
  {
    const seen = new Set<number>();
    const stack: OirValue[] = [kArg];
    while (stack.length > 0) {
      const v = stack.pop()!;
      if (v === k) continue;
      if (v.kind !== "instr" || v.instr === undefined) return undefined;
      const def = v.instr;
      if (def.block !== bodyBlock) {
        // A chain operand the earlier const-prop/GVN deduplicated into a
        // dominating block: a pure constant the group builder re-emits
        // itself (the advance is rebuilt from gConst/gBinop), and nothing
        // left to remove from the body list. Anything else spelled outside
        // the body block is not the recognized shape.
        if (def.raw.k === "const") continue;
        return undefined;
      }
      if (!seen.has(def.id)) {
        seen.add(def.id);
        stepChain.push(def);
      }
      const raw = def.raw;
      if (raw.k === "const") continue;
      if (raw.k === "binop" && raw.wasm === "i32" && raw.mask === undefined) {
        stack.push(def.operands[0]!, def.operands[1]!);
        continue;
      }
      return undefined; // plumbing in the step chain: not the recognized shape
    }
  }
  // A chain value read from outside the loop's frame refuses the loop (the
  // conservative direction of the pooled-row case — the copies rename every
  // in-frame reader, so an out-of-frame one would read a row the group
  // never writes).
  for (const def of stepChain) {
    if (def.dst !== null && readOutsideFrame(def.dst, usesByValue, frameIds)) return undefined;
  }
  return { k, kRow: k.carriedSlot!, bound, boundRow, start, stepChain };
}

/** One loop's judgment, or undefined when neither shape qualifies. */
function planLoop(
  fn: IrFunc,
  oir: OirFunc,
  loop: OirLoop,
  frameIds: Set<number>,
  usesByValue: Map<number, Set<number>>,
  constOf: (v: OirValue, depth: number) => number | undefined,
  rowIsTemp: (row: number) => boolean,
  mode: "lcg" | "counting",
  fullOnly = false,
): LoopPlan | undefined {
  const shape = flatCountingShape(loop, frameIds, usesByValue, constOf);
  if (shape === undefined) return undefined;
  const { k, kRow, boundRow, start, stepChain } = shape;
  const bodyBlock = loop.bodyChain[0]!;
  const bodyInstrs = bodyBlock.instrs.filter((s) => !s.dead);

  // -- the counting shape's body gate: element-get calls only. ---------------
  // The exhaustiveness law the pre-rewrite pass's own gate spells (the clone
  // copier's handled set): every body instruction is a scalar kind the
  // clone maps, or an element-get call. A closure call's spelling —
  // `callIndirect` and its `loadField` fn-word read — maps no operands in
  // `cloneInto`, so a copy would keep reading the ORIGINAL temp rows its
  // producers never write (stale scalar reads, uninitialized heap reads
  // the balance verifier refuses); any other kind refuses the loop here,
  // exactly as the pre-rewrite recognition refused it.
  let countingOk = true;
  for (const s of bodyInstrs) {
    if (s.raw.k === "call") {
      let base = s.raw.func;
      // The call names carry the borrowed-read suffix the pipeline spells
      // before this slot (`rho_array_get_b`, the borrowed twin the element
      // sites lower to — the same four-spelling family the hoist step's
      // HEADER_NEUTRAL set enumerates). Without the strip every borrow-
      // spelled get misses GET_BASES and the counting unroll refuses the
      // one loop shape it exists for (the tap/fir reductions: dead lever
      // under the structural spelling's suffix).
      if (base.endsWith("_unchecked")) base = base.slice(0, -"_unchecked".length);
      if (base.endsWith("_b")) base = base.slice(0, -2);
      if (!GET_BASES.has(base)) {
        countingOk = false;
        break;
      }
    } else if (!scalarKind(s.raw)) {
      countingOk = false;
      break;
    }
  }

  // -- the counting shape's trip. --------------------------------------------
  let trip: number | undefined;
  if (countingOk) {
    const boundConst = constOf(shape.bound, 0);
    if (boundConst !== undefined && Math.abs(boundConst) < NUM_LIMIT && boundConst - start >= 2 && boundConst - start <= MAX_FULL_TRIP) {
      trip = boundConst;
    }
  }

  // -- the slot's own shape. The LCG slot judges the recurrence shape
  //    alone (the growth window's first rewrite, before the vectorizer);
  //    the counting slot judges the flat counting shape alone — after the
  //    vectorizer, whose candidates must meet the step-+1 spelling. A
  //    loop this slot's sibling took reads here in its rewritten spelling
  //    and is judged exactly as the pre-rewrite passes judged it, in the same
  //    order the legacy pipeline ran them.
  if (mode === "lcg") {
    return planLcgShape(fn, oir, loop, bodyBlock, bodyInstrs, frameIds, usesByValue, constOf, rowIsTemp, k, kRow, boundRow, start, stepChain);
  }
  if (!countingOk) return undefined;
  // The full-only law (the size level's face): a loop whose trip does not
  // resolve stands down — its only rewrite here would be the 2x group +
  // verbatim tail, the growth face the size level never runs.
  if (fullOnly && trip === undefined) return undefined;
  return { loop, kind: "counting", kRow, boundRow, start, trip, chainRaws: new Set(stepChain.map((d) => d.raw)) };
}

/** The LCG shape's judgment, or undefined. */
function planLcgShape(
  fn: IrFunc,
  oir: OirFunc,
  loop: OirLoop,
  bodyBlock: OirInstr["block"],
  bodyInstrs: OirInstr[],
  frameIds: Set<number>,
  usesByValue: Map<number, Set<number>>,
  constOf: (v: OirValue, depth: number) => number | undefined,
  rowIsTemp: (row: number) => boolean,
  k: OirValue,
  kRow: number,
  boundRow: number,
  start: number,
  stepChain: OirInstr[],
): LoopPlan | undefined {
  // -- the state: another carried i32 param handed the recurrence's add. ----
  let sParam: OirValue | undefined;
  let sArg: OirValue | undefined;
  let addDef: OirInstr | undefined;
  for (const p of loop.header.params) {
    if (p === k || p.heap || p.type !== "i32") continue;
    const idx = loop.header.params.indexOf(p);
    const arg = loop.latchEdges[0]!.args[idx];
    if (arg === undefined || arg.kind !== "instr" || arg.instr === undefined) continue;
    const def = arg.instr;
    if (def.block !== bodyBlock) continue;
    if (def.raw.k !== "binop" || def.raw.op !== "add" || def.raw.wasm !== "i32") continue;
    sParam = p;
    sArg = arg;
    addDef = def;
    break;
  }
  if (sParam === undefined || sArg === undefined || addDef === undefined) return undefined;
  const sRow = sParam.carriedSlot!;
  const sNewRow = (addDef.raw as Extract<IrInstr, { k: "binop" }>).dst!;
  const cConst = constOf(addDef.operands[1]!, 0);
  if (cConst === undefined) return undefined;
  const mulV = addDef.operands[0]!;
  if (mulV.kind !== "instr" || mulV.instr === undefined) return undefined;
  const mulDef = mulV.instr;
  if (mulDef.block !== bodyBlock || mulDef.raw.k !== "binop" || mulDef.raw.op !== "mul" || mulDef.raw.wasm !== "i32") return undefined;
  let a: number | undefined;
  if (mulDef.operands[0] === sParam) a = constOf(mulDef.operands[1]!, 0);
  else if (mulDef.operands[1] === sParam) a = constOf(mulDef.operands[0]!, 0);
  if (a === undefined) return undefined;

  // -- the recurrence's producer chain: every body instruction BEFORE the ---
  //    add belongs to it (the constants and the multiply). The group
  //    replaces the chain with the advance sequence.
  const chainIds = new Set<number>([addDef.id, mulDef.id]);
  const chainInstrs: OirInstr[] = [addDef, mulDef];
  {
    const stack: OirValue[] = [addDef.operands[1]!, ...mulDef.operands];
    while (stack.length > 0) {
      const v = stack.pop()!;
      if (v === sParam) continue;
      if (v.kind !== "instr" || v.instr === undefined) return undefined;
      const def = v.instr;
      if (def.block !== bodyBlock) {
        // A chain operand the earlier const-prop/GVN deduplicated into a
        // dominating block: a pure constant the clone emits itself, and
        // nothing left to remove from the body list. Anything else spelled
        // outside the body block is not the recognized shape.
        if (def.raw.k === "const") continue;
        return undefined;
      }
      if (!chainIds.has(def.id)) {
        chainIds.add(def.id);
        chainInstrs.push(def);
      }
      if (def.raw.k === "const") continue;
      if (def.raw.k === "binop" && def.raw.wasm === "i32" && def.raw.mask === undefined) {
        stack.push(def.operands[0]!, def.operands[1]!);
        continue;
      }
      return undefined;
    }
  }
  const addAt = bodyInstrs.indexOf(addDef);
  for (let i = 0; i < addAt; i++) {
    if (!chainIds.has(bodyInstrs[i]!.id)) return undefined; // a foreign instruction the group would drop
  }

  // -- the store: the body's ONLY call past the add, an element set whose ---
  //    index is the counter; the segment runs to it.
  let store: OirInstr | undefined;
  for (let i = addAt + 1; i < bodyInstrs.length; i++) {
    const s = bodyInstrs[i]!;
    if (s.raw.k === "call") {
      if (store !== undefined) return undefined;
      store = s;
      continue;
    }
    if (!scalarRaw(s.raw)) return undefined;
  }
  if (store === undefined) return undefined;
  {
    const sraw = store.raw as Extract<IrInstr, { k: "call" }>;
    let base = sraw.func;
    // The borrowed-read suffix strip, the counting gate's own law: the
    // element sites lower to the `_b` twins the same family the hoist
    // step enumerates.
    if (base.endsWith("_unchecked")) base = base.slice(0, -"_unchecked".length);
    if (base.endsWith("_b")) base = base.slice(0, -2);
    if (!STORE_BASES.has(base) || sraw.args.length < 3) return undefined;
  }
  // The form's call operands are [callee, receiver, ...args], so the
  // store's index argument sits at operands[2].
  // The form's call operands are the MIR call's args: the receiver first
  // (borrowRecv borrows args[0] alone), so the store's index argument
  // sits at operands[1].
  if (store.operands[1] !== k) return undefined; // the store's index is the counter
  const storeAt = bodyInstrs.indexOf(store);

  // -- the counter-step region: after the store, the step chain only. -------
  for (let i = storeAt + 1; i < bodyInstrs.length; i++) {
    if (!stepChain.includes(bodyInstrs[i]!)) return undefined;
  }

  // -- the segment's reads and writes (the clone-rename laws). ---------------
  const segmentIds = new Set<number>();
  for (let i = addAt + 1; i <= storeAt; i++) segmentIds.add(bodyInstrs[i]!.id);
  const privatized: number[] = [];
  for (let i = addAt + 1; i <= storeAt; i++) {
    const s = bodyInstrs[i]!;
    if (s.dst !== null && s.dst.heap && s.raw.k !== "loadLocal") return undefined;
    if (s.dst2 !== undefined) return undefined;
    // A read the clone laws cannot reproduce: a value defined in the body
    // before the segment that is neither the counter nor the state (the
    // chains' temps read as previous iterations' values).
    for (const o of s.operands) {
      if (o === k || o === sParam || o === sArg) continue; // substituted per element
      const def = o.kind === "instr" ? o.instr : undefined;
      if (def !== undefined && def.block === bodyBlock && !segmentIds.has(def.id)) return undefined;
    }
    const row = writerOf(s.raw);
    if (row === undefined || s.dst === null) continue;
    const local = s.dst;
    if (rowIsTemp(row) && !local.heap) {
      if (privatized.includes(row)) return undefined; // two writes: no single value to rename
      // Law 3: no instruction outside the segment may read a privatized
      // temp — its writer is per-clone.
      const uses = usesByValue.get(local.id);
      if (uses !== undefined) {
        for (const id of uses) {
          if (id !== bodyBlock.id) return undefined;
        }
      }
      privatized.push(row);
    }
  }
  void fn;

  return {
    loop,
    kind: "lcg",
    kRow,
    boundRow,
    start,
    chainRaws: new Set([...stepChain, ...chainInstrs].map((d) => d.raw)),
    trip: undefined,
    sRow,
    sNewRow,
    a,
    c: cConst,
    privatized,
  };
}

/** The scalar raw kinds a flat LCG body admits outside the one store. A
 * loadLocal reads a non-carried local — every local the loop writes rides
 * a header param in the form — so it is an invariant re-read the clone
 * performs verbatim, the receiver included. */
function scalarRaw(raw: IrInstr): boolean {
  switch (raw.k) {
    case "const":
    case "binop":
    case "unop":
    case "convert":
    case "convertInt":
    case "reinterpret":
    case "loadLocal":
      return true;
    default:
      return false;
  }
}

/** The MIR position of one instruction: its containing list and index. */
interface MirPos {
  list: IrInstr[];
  at: number;
}

/** Apply a plan to the MIR body: replace each planned loop's `while` node
 * with the unroll rewrites' exact shapes — the emission the byte-identity
 * pins hold (the spelling the retired pipeline standardized, kept). */
function applyUnrollPlan(
  fn: IrFunc,
  oir: OirFunc,
  plans: LoopPlan[],
  fullOnly = false,
): { counting: number; lcg: number } {
  let counting = 0;
  let lcg = 0;
  if (plans.length === 0) return { counting, lcg };

  // The while nodes and their positions, matched by their condition raws.
  const whileByCondRaw = new Map<IrInstr, Extract<IrInstr, { k: "while" }>>();
  const whilePos = new Map<IrInstr, MirPos>();
  {
    const stack: IrInstr[][] = [fn.body];
    while (stack.length > 0) {
      const list = stack.pop()!;
      for (let at = 0; at < list.length; at++) {
        const instr = list[at]!;
        if (instr.k === "while") {
          whilePos.set(instr, { list, at });
          for (const raw of instr.condInstrs) whileByCondRaw.set(raw, instr);
          stack.push(instr.condInstrs, instr.body);
        } else if (instr.k === "if") {
          stack.push(instr.then, instr.else);
        } else if (instr.k === "switch") {
          for (const c of instr.cases) stack.push(c.body);
          stack.push(instr.fallback);
        } else if (instr.k === "blockScope") {
          stack.push(instr.body);
        }
      }
    }
  }

  const newRow = (isTemp: boolean): number => {
    const slot = fn.locals.length;
    fn.locals.push(I32_ROW(slot, isTemp));
    return slot;
  };

  type Edit = { list: IrInstr[]; at: number; instrs: IrInstr[] };
  const edits: Edit[] = [];
  let unrolled = 0;

  for (const p of plans) {
    const term = p.loop.branch.term;
    if (term === null || term.k !== "branch" || term.shape !== "while") continue;
    const condDef = term.cond.kind === "instr" ? term.cond.instr : undefined;
    if (condDef === undefined) continue;
    const node = whileByCondRaw.get(condDef.raw);
    if (node === undefined) { continue; } // the match stands down
    const pos = whilePos.get(node);
    if (pos === undefined) { continue; }

    if (p.kind === "lcg") {
      const built = buildLcg(fn, p, node, newRow);
      if (built === undefined) { continue; }
      edits.push({ list: pos.list, at: pos.at, instrs: built });
      lcg++;
      continue;
    }

    // The counting clone source: the MIR body list minus (a) the step
    // chain's raws except the stays (a member whose row is read outside
    // the chain stays — the copies re-emit it, renamed per copy, keeping
    // their own chain producers), (b) the step write itself (either
    // spelling — the group rebuilds the counter's advance), and (c) the
    // dropped chain temps' carrier stores.
    const stays = chainStays(node, p.chainRaws);
    const chainRows = new Set<number>();
    for (const raw of p.chainRaws) {
      const w = writerOf(raw);
      if (w !== undefined) chainRows.add(w);
    }
    const body1: IrInstr[] = [];
    for (const instr of node.body) {
      if (chainRawsDrop(p.chainRaws, stays, instr)) continue;
      if (writerOf(instr) === p.kRow) continue; // the step write, either spelling
      if (instr.k === "storeLocal" && chainRows.has(instr.src)) continue;
      body1.push(instr);
    }
    if (body1.length < MIN_BODY) { continue; }
    if (unrolled >= MAX_UNROLLS_PER_FUNC) break;

    const built = buildCounting(fn, p, node, body1, newRow, fullOnly);
    if (built === undefined) { continue; }
    edits.push({ list: pos.list, at: pos.at, instrs: built });
    counting++;
    unrolled++;
  }
  void oir;

  // Back-to-front per list: the rewrites replace one node with many, so
  // positions shift — the descending order keeps every walk-time position
  // valid (sibling rewrites in one list were collected left-to-right).
  const byList = new Map<IrInstr[], Edit[]>();
  for (const e of edits) {
    let entries = byList.get(e.list);
    if (entries === undefined) byList.set(e.list, (entries = []));
    entries.push(e);
  }
  for (const [, entries] of byList) {
    entries.sort((a, b) => b.at - a.at);
    for (const e of entries) e.list.splice(e.at, 1, ...e.instrs);
  }
  return { counting, lcg };
}

/** Whether a chain raw drops from the clone source: a dropped member
 * unless it stays (the reader law) or is read by a staying member. */
function chainRawsDrop(chainRaws: Set<IrInstr>, stays: Set<IrInstr>, instr: IrInstr): boolean {
  if (!chainRaws.has(instr)) return false;
  if (stays.has(instr)) return false;
  // A staying member keeps its own chain producers: any chain raw an
  // operand of a staying member reads stays too (the fixpoint in
  // chainStays already grew the set to stability, so a member reachable
  // only through a staying member is in `stays` by now).
  return true;
}

/** The stays reader-law: a chain member whose row is read outside the
 * chain stays in the clone source (the copies re-emit it, renamed per
 * copy), and every chain member a staying member reads stays with it.
 * Answered over the loop's own lists — the legacy law's scope, with the
 * out-of-frame readers already refused at recognition. */
function chainStays(node: Extract<IrInstr, { k: "while" }>, chainRaws: Set<IrInstr>): Set<IrInstr> {
  const stays = new Set<IrInstr>();
  const chainList = [...chainRaws];
  for (;;) {
    let grew = false;
    for (const member of chainList) {
      if (stays.has(member)) continue;
      const row = writerOf(member);
      if (row === undefined) continue;
      if (readCount(node.body, row) > readCount(chainList, row)) {
        stays.add(member);
        grew = true;
      }
    }
    for (const member of chainList) {
      if (!stays.has(member) || member.k !== "binop") continue;
      for (const r of [member.lhs, member.rhs]) {
        for (const other of chainList) {
          if (!stays.has(other)) {
            const w = writerOf(other);
            if (w === r) {
              stays.add(other);
              grew = true;
            }
          }
        }
      }
    }
    if (!grew) break;
  }
  return stays;
}

/** Build the counting rewrite's replacement (the 2x group + verbatim tail,
 * or the straight-line full unroll). The shapes are the recognized
 * builders'. `fullOnly` (the size level's face) refuses the 2x group: a
 * full-unroll budget refusal stays an ordinary loop, the growth face the
 * size level never runs. */
function buildCounting(
  fn: IrFunc,
  p: LoopPlan,
  node: Extract<IrInstr, { k: "while" }>,
  body1: IrInstr[],
  newRow: (isTemp: boolean) => number,
  fullOnly = false,
): IrInstr[] | undefined {
  const k = p.kRow;
  const newLocal = (): number => newRow(true);

  // -- the full unroll: a compile-time-constant trip replaces the loop ------
  //    with straight-line copies. The trip's proof is the form's: the bound
  //    value resolved to the constant, the counter runs start..bound-1, and
  //    the exit state is `k = bound` because the trip is positive. The
  //    emission budget refuses the straight-line shape past its cap and the
  //    2x group + verbatim tail carries the loop instead — the rewrite's
  //    own body-guard law (a budget refusal was a whole-rewrite refusal in
  //    the first cut, silently dropping the fallback).
  if (p.trip !== undefined && body1.length * (p.trip - p.start) <= MAX_FULL_INSTRS) {
    const out: IrInstr[] = [];
    for (let c = p.start; c < p.trip; c++) {
      const kSub = newLocal();
      out.push({ k: "const", dst: kSub, wasm: "i32", value: c });
      cloneInto(fn, body1, kSub, k, out);
    }
    const endTmp = newLocal();
    out.push({ k: "const", dst: endTmp, wasm: "i32", value: p.trip });
    out.push({ k: "storeLocal", dst: k, src: endTmp, wasm: "i32" });
    return out;
  }

  // The full-only law (the size level's face): the 2x group duplicates the
  // body, so a budget refusal above stays an ordinary loop here.
  if (fullOnly) return undefined;

  // -- the 2x group + verbatim tail. -----------------------------------------
  const prelude: IrInstr[] = [];
  const konst = (v: number): number => {
    const dst = newLocal();
    prelude.push({ k: "const", dst, wasm: "i32", value: v });
    return dst;
  };
  const load = (src: number): number => {
    const dst = newLocal();
    prelude.push({ k: "loadLocal", dst, src, wasm: "i32" });
    return dst;
  };
  const binop = (op: "add" | "sub" | "and", lhs: number, rhs: number): number => {
    const dst = newLocal();
    prelude.push({ k: "binop", dst, op, wasm: "i32", lhs, rhs });
    return dst;
  };
  let groupedBound: number;
  if (p.start === 0) {
    groupedBound = binop("and", load(p.boundRow), konst(-2));
  } else {
    const off = binop("sub", load(p.boundRow), konst(p.start));
    groupedBound = binop("add", binop("and", off, konst(-2)), konst(p.start));
  }

  const groupBody: IrInstr[] = [];
  const gConst = (v: number): number => {
    const dst = newLocal();
    groupBody.push({ k: "const", dst, wasm: "i32", value: v });
    return dst;
  };
  const gLoad = (src: number): number => {
    const dst = newLocal();
    groupBody.push({ k: "loadLocal", dst, src, wasm: "i32" });
    return dst;
  };
  const gBinop = (op: "add", lhs: number, rhs: number): number => {
    const dst = newLocal();
    groupBody.push({ k: "binop", dst, op, wasm: "i32", lhs, rhs });
    return dst;
  };

  cloneInto(fn, body1, undefined, k, groupBody);
  const tOne = gConst(1);
  const tK = gLoad(k);
  const kPlus1 = gBinop("add", tK, tOne);
  cloneInto(fn, body1, kPlus1, k, groupBody);

  const tTwo = gConst(2);
  const tK2 = gLoad(k);
  const tUp = gBinop("add", tK2, tTwo);
  groupBody.push({ k: "storeLocal", dst: k, src: tUp, wasm: "i32" });

  const condG = newLocal();
  const gL = newLocal();
  const gR = newLocal();
  const condInstrs: IrInstr[] = [
    { k: "loadLocal", dst: gL, src: k, wasm: "i32" },
    { k: "loadLocal", dst: gR, src: groupedBound, wasm: "i32" },
    { k: "binop", dst: condG, op: "lt", wasm: "i32", lhs: gL, rhs: gR },
  ];
  const groupWhile: IrInstr = { k: "while", condInstrs, cond: condG, body: groupBody };

  // The tail: a verbatim clone of the original body and condition (the
  // original loop node is replaced, so its temp locals stay single-write).
  const tailCond = node.condInstrs.map(cloneInstr);
  const tailBody = node.body.map(cloneInstr);
  const tailWhile: IrInstr = { k: "while", condInstrs: tailCond, cond: node.cond, body: tailBody };

  return [...prelude, groupWhile, tailWhile];
}

/** Build the LCG rewrite's replacement (the 4x state-advance group +
 * verbatim tail). The shapes are the recognized builders' own. */
function buildLcg(
  fn: IrFunc,
  p: LoopPlan,
  node: Extract<IrInstr, { k: "while" }>,
  newRow: (isTemp: boolean) => number,
): IrInstr[] | undefined {
  const GROUP = LCG_GROUP;
  const A: number[] = [];
  const C: number[] = [];
  {
    let av = p.a! | 0;
    let cv = p.c! | 0;
    for (let j = 0; j < GROUP; j++) {
      A.push(av);
      C.push(cv);
      av = Math.imul(av, p.a! | 0) | 0;
      cv = (Math.imul(cv, p.a! | 0) + (p.c! | 0)) | 0;
    }
  }
  const k = p.kRow;
  const s = p.sRow!;
  const sNew = p.sNewRow!;
  // The clone source: the MIR segment — everything after the recurrence's
  // chain, through the store, carrier stores included.
  const addRaw = [...p.chainRaws].find((r) => r.k === "binop" && r.op === "add" && r.dst === sNew);
  if (addRaw === undefined) return undefined;
  const addAt = node.body.indexOf(addRaw);
  if (addAt < 0) return undefined;
  let storeAt = -1;
  for (let i = addAt + 1; i < node.body.length; i++) {
    if (node.body[i]!.k === "call") {
      storeAt = i;
      break;
    }
  }
  if (storeAt < 0) return undefined;
  const segment = node.body.slice(addAt + 1, storeAt + 1);
  if (segment.length === 0) return undefined;

  const newLocal = (): number => newRow(true);

  const prelude: IrInstr[] = [];
  const konst = (v: number): number => {
    const dst = newLocal();
    prelude.push({ k: "const", dst, wasm: "i32", value: v });
    return dst;
  };
  const load = (src: number): number => {
    const dst = newLocal();
    prelude.push({ k: "loadLocal", dst, src, wasm: "i32" });
    return dst;
  };
  const binop = (op: "add" | "sub" | "and", lhs: number, rhs: number): number => {
    const dst = newLocal();
    prelude.push({ k: "binop", dst, op, wasm: "i32", lhs, rhs });
    return dst;
  };

  // -- the grouped bound: start + ((n - start) & -4), wrapping i32. ---------
  let groupedBound: number;
  if (p.start === 0) {
    groupedBound = binop("and", load(p.boundRow), konst(-4));
  } else {
    const off = binop("sub", load(p.boundRow), konst(p.start));
    groupedBound = binop("add", binop("and", off, konst(-4)), konst(p.start));
  }

  // -- the group body. --------------------------------------------------------
  const groupBody: IrInstr[] = [];
  const gConst = (v: number): number => {
    const dst = newLocal();
    groupBody.push({ k: "const", dst, wasm: "i32", value: v });
    return dst;
  };
  const gLoad = (src: number): number => {
    const dst = newLocal();
    groupBody.push({ k: "loadLocal", dst, src, wasm: "i32" });
    return dst;
  };
  const gBinop = (op: "add" | "mul", lhs: number, rhs: number): number => {
    const dst = newLocal();
    groupBody.push({ k: "binop", dst, op, wasm: "i32", lhs, rhs });
    return dst;
  };

  // The four state advances, all reading the group's base s: one serial
  // multiply (j = 0 feeds the store-back at the end) and three independent.
  const advanceTemps: number[] = [];
  for (let j = 0; j < GROUP; j++) {
    const tA = gConst(A[j]!);
    const tS = gLoad(s);
    const tM = gBinop("mul", tS, tA);
    const tC = gConst(C[j]!);
    advanceTemps.push(gBinop("add", tM, tC));
  }

  // The per-element counter offsets: k+1, k+2, k+3 (the first element
  // reads k itself — the counter steps once per group, after the segments).
  const kPlus: number[] = [];
  for (let j = 1; j < GROUP; j++) {
    const tJ = gConst(j);
    const tK = gLoad(k);
    kPlus.push(gBinop("add", tK, tJ));
  }

  // Four clones of the store segment. Every read of the state becomes the
  // element's exact advance; every read of the counter becomes k+j; every
  // privatized temp becomes the clone's own fresh row (the recognition's
  // law 3 proved the rename exact).
  for (let j = 0; j < GROUP; j++) {
    const sSub = advanceTemps[j]!;
    const kSub = j === 0 ? k : kPlus[j - 1]!;
    const cloneMap = new Map<number, number>();
    for (const row of p.privatized!) {
      const desc = fn.locals[row]!;
      const index = fn.locals.length;
      fn.locals.push({
        index,
        name: "$lcg.e",
        type: desc.type,
        wasm: desc.wasm,
        heap: false,
        isParam: false,
        isTemp: true,
      });
      cloneMap.set(row, index);
    }
    const sub = (l: number): number => {
      const hitRow = cloneMap.get(l);
      if (hitRow !== undefined) return hitRow;
      if (l === s || l === sNew) return sSub;
      if (l === k) return kSub;
      return l;
    };
    const renameWriter = (w: number): number => cloneMap.get(w) ?? w;
    for (const ins of segment) {
      const clone = cloneInstr(ins);
      switch (clone.k) {
        case "loadLocal":
        case "unop":
        case "convert":
        case "reinterpret":
        case "convertInt":
          clone.src = sub(clone.src);
          clone.dst = renameWriter(clone.dst);
          break;
        case "storeLocal":
          // The state row's own carrier store-back (the legalized spelling
          // hands the latch carrier across with a storeLocal beside the
          // direct binop step) is the group's single store-back's job — a
          // clone keeping it would write the state row mid-group, dead
          // behind the next clone's advance and the store-back, and break
          // the write-once law the coalescer reads. The counting path's
          // clone drops its step write the same way ("either spelling").
          if (clone.dst === s || clone.dst === sNew) continue;
          clone.src = sub(clone.src);
          clone.dst = renameWriter(clone.dst);
          break;
        case "binop":
          clone.lhs = sub(clone.lhs);
          clone.rhs = sub(clone.rhs);
          clone.dst = renameWriter(clone.dst);
          break;
        case "call":
          clone.args = clone.args.map(sub);
          if (clone.dst !== undefined) clone.dst = renameWriter(clone.dst);
          break;
        case "const":
          clone.dst = renameWriter(clone.dst);
          break;
        case "declareLocal":
          if (clone.init !== undefined) clone.init = sub(clone.init);
          clone.local = renameWriter(clone.local);
          break;
        default:
          break; // the recognition admits no other kinds here
      }
      groupBody.push(clone);
    }
  }

  // The group's state and counter updates: s = s_4 (one serial store-back),
  // k += GROUP.
  const tS4 = gLoad(advanceTemps[GROUP - 1]!);
  groupBody.push({ k: "storeLocal", dst: s, src: tS4, wasm: "i32" });
  const t4 = gConst(GROUP);
  const tK = gLoad(k);
  const tU = gBinop("add", tK, t4);
  groupBody.push({ k: "storeLocal", dst: k, src: tU, wasm: "i32" });

  // -- the group loop. --------------------------------------------------------
  const condG = newLocal();
  const gL = newLocal();
  const gR = newLocal();
  const condInstrs: IrInstr[] = [
    { k: "loadLocal", dst: gL, src: k, wasm: "i32" },
    { k: "loadLocal", dst: gR, src: groupedBound, wasm: "i32" },
    { k: "binop", dst: condG, op: "lt", wasm: "i32", lhs: gL, rhs: gR },
  ];
  const groupWhile: IrInstr = { k: "while", condInstrs, cond: condG, body: groupBody };

  // -- the tail: a verbatim clone of the original body and condition. --------
  const tailCond = node.condInstrs.map(cloneInstr);
  const tailBody = node.body.map(cloneInstr);
  const tailWhile: IrInstr = { k: "while", condInstrs: tailCond, cond: node.cond, body: tailBody };

  return [...prelude, groupWhile, tailWhile];
}
/**
 * A clone of one IR instruction with every ARRAY field freshly copied. The
 * shallow `{...instr}` pattern silently shares `args` / `pieces` / field-init
 * arrays between the clone and the original — an operand rewrite on the clone
 * then rewrites the original (and any other clone of it), which is exactly
 * the aliasing that once desynchronized the tail loop's receivers here.
 */
function cloneInstr(instr: IrInstr): IrInstr {
  const out = { ...instr } as IrInstr;
  if (out.k === "call") {
    out.args = [...out.args];
    if (out.argConv !== undefined) out.argConv = [...out.argConv];
  } else if (out.k === "callIndirect") {
    out.args = [...out.args];
  } else if (out.k === "concatN") {
    out.pieces = [...out.pieces];
  } else if (out.k === "allocStruct") {
    out.fields = out.fields.map((f) => ({ ...f }));
  } else if (out.k === "allocEnum" || out.k === "enumInit") {
    out.payloads = out.payloads.map((p2) => ({ ...p2 }));
  } else if (out.k === "allocClosure") {
    out.captures = out.captures.map((c) => ({ ...c }));
  } else if (out.k === "groupInit") {
    out.fields = out.fields.map((f) => ({ ...f }));
  }
  return out;
}

/**
 * A fresh local mirroring an existing one's type descriptor (temps only —
 * non-temp writes are the accumulators and pass through unchanged).
 */
function cloneLocalOf(fn: IrFunc, orig: number): number {
  const desc = fn.locals[orig]!;
  const index = fn.locals.length;
  fn.locals.push({ ...desc, index, isParam: false });
  return index;
}

/**
 * Clone `source` into `out`: operands first (a produced temp maps to this
 * copy's fresh local; the counter maps to kSub when given; accumulators,
 * receivers and the bound pass through), then a fresh local for the
 * instruction's own write position when it is a temp.
 *
 * The read mapping is TOTAL over the instruction kinds a recognized loop
 * body can carry (every pre-rc-insert kind with a local operand): the
 * write side below renames any temp row's destination whatever its kind,
 * so a kind whose reads skipped the map would leave the copy's reads
 * pointing at the ORIGINAL's rows — rows the copy never writes. That
 * mismatch was exactly the E0900 the oir counting unroll hit on a
 * fn-value-call body (the substrate's recognition admits `loadField` and
 * `callIndirect` where the legacy MIR recognition admitted only scalars
 * and element gets, and this map predated them): the callee's loadLocal
 * was renamed per copy while the loadField container and the callIndirect
 * callee/slot kept reading the stale rows. The nested-flow kinds stay
 * absent by law, not by omission — every recognition refuses a body with
 * `if`/`while`/`switch`/`blockScope` (the oir shape demands one flat body
 * block), and `dupReg` is rc-insert's own spelling, which runs after
 * every unroll.
 */
function cloneInto(
  fn: IrFunc,
  source: IrInstr[],
  kSub: number | undefined,
  k: number,
  out: IrInstr[],
): void {
  const map = new Map<number, number>();
  const operand = (l: number): number => {
    const hit = map.get(l);
    if (hit !== undefined) return hit;
    return kSub !== undefined && l === k ? kSub : l;
  };
  for (const ins of source) {
    const clone = cloneInstr(ins);
    switch (clone.k) {
      case "loadLocal":
      case "storeLocal":
      case "dup":
      case "closureKeepAlive":
        clone.src = operand(clone.src);
        break;
      case "declareLocal":
        if (clone.init !== undefined) clone.init = operand(clone.init);
        break;
      case "binop":
        clone.lhs = operand(clone.lhs);
        clone.rhs = operand(clone.rhs);
        break;
      case "unop":
      case "convert":
      case "reinterpret":
      case "convertInt":
        clone.src = operand(clone.src);
        break;
      case "call":
        for (let i = 0; i < clone.args.length; i++) clone.args[i] = operand(clone.args[i]!);
        break;
      case "callIndirect":
        clone.callee = operand(clone.callee);
        clone.slot = operand(clone.slot);
        for (let i = 0; i < clone.args.length; i++) clone.args[i] = operand(clone.args[i]!);
        break;
      case "enumTag":
      case "loadField":
      case "drop":
      case "dropField":
        clone.local = operand(clone.local);
        break;
      case "loadPayload":
        clone.local = operand(clone.local);
        clone.slot = operand(clone.slot);
        break;
      case "storeField":
        clone.local = operand(clone.local);
        clone.src = operand(clone.src);
        break;
      case "loadPacked":
        clone.addr = operand(clone.addr);
        break;
      case "storePacked":
        clone.addr = operand(clone.addr);
        clone.src = operand(clone.src);
        break;
      case "allocDyn":
        clone.payload = operand(clone.payload);
        break;
      case "concatN":
        for (let i = 0; i < clone.pieces.length; i++) clone.pieces[i] = operand(clone.pieces[i]!);
        break;
      case "allocStruct":
        for (const field of clone.fields) field.src = operand(field.src);
        break;
      case "allocEnum":
      case "enumInit":
        for (const payload of clone.payloads) payload.src = operand(payload.src);
        break;
      case "allocClosure":
        for (const capture of clone.captures) capture.src = operand(capture.src);
        break;
      case "simdSplat":
      case "simdExtractLane":
        clone.src = operand(clone.src);
        break;
      case "simdReplaceLane":
        clone.src = operand(clone.src);
        clone.value = operand(clone.value);
        break;
      case "simdBitSelect":
        clone.a = operand(clone.a);
        clone.b = operand(clone.b);
        clone.mask = operand(clone.mask);
        break;
      case "simdShuffle":
        clone.a = operand(clone.a);
        clone.b = operand(clone.b);
        break;
      case "groupInit":
        // The assembled scalars move into the copy: a counter operand inside
        // a member slot must map like any other read.
        for (let i = 0; i < clone.fields.length; i++) clone.fields[i]!.src = operand(clone.fields[i]!.src);
        break;
      case "groupGet":
        // The group itself is never a temp nor the counter; mapped for
        // completeness only.
        clone.src = operand(clone.src);
        break;
      case "groupSet":
        // The written scalar moves; the group operand is a user binding.
        clone.src = operand(clone.src);
        break;
      case "return":
        // A recognized body is flat and never returns; mapped so the switch
        // stays total over the kinds that can ever reach this walk.
        if (clone.src !== undefined) clone.src = operand(clone.src);
        break;
      default:
        break;
    }
    const w = writerOf(clone);
    if (w !== undefined && fn.locals[w]!.isTemp) {
      const fresh = cloneLocalOf(fn, w);
      map.set(w, fresh);
      writeDstOf(clone, fresh);
    }
    out.push(clone);
  }
}

/** The dst field name per instruction kind (declareLocal writes `local`). */
function writeDstOf(instr: IrInstr, fresh: number): void {
  if (instr.k === "declareLocal") instr.local = fresh;
  else (instr as { dst?: number }).dst = fresh;
}
