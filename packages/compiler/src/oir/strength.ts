/**
 * The optimization IR's strength pass: induction-variable strength
 * reduction, its PROOF on the structured-SSA form, its application on the
 * MIR body (spec/internals/optimization-ir.md, decision 4, step 5).
 *
 * The driver law is the hoist step's: THIS PASS IS THE PIPELINE'S
 * STRENGTH STEP — the only one. Every function the
 * substrate can model rides it; a function whose conversion bails KEEPS
 * ITS ORIGINAL BODY and the pass skips it, the reason counted in the
 * result's census fields — exactly one strength path touches any one
 * function, and there is no second strength pass (the fallback
 * retirement). The application stays on MIR for the reason the hoist step's
 * header records in full: a post-insert body cannot take the
 * convert -> legalize round-trip (the legalizer's homing law plans
 * carrier drops through rc-insert, which has already run). The form is
 * the pass's ANALYSIS substrate; the rewrite lands in the shapes the MIR
 * pass emitted: fresh i32 address registers (non-temp rows), prologue
 * builds spliced before the loop, step pairs spliced after the
 * induction's step writes, the sites annotated (`addrLocal` /
 * `addrOffset` / the static `addrNoIdx` fold), and the folded-away index
 * chains removed by the same scalar DCE.
 *
 * What the move changes is the PROOF:
 *
 * - **The induction is a header block argument.** The legacy recognized
 *   the counting shape by matching the lowerer's condition spelling and
 *   hunting the step write; on the form the induction is a header param
 *   whose every latch hand-off spells the same affine step
 *   (`p + s`, `1 <= s`) and whose condition compares it ascending — the
 *   uniform-step law the MIR pass approximated with write counts, now a
 *   structural fact. A `continue` that skips the step fails the affine
 *   law and refuses the loop, exactly as the write-count law did.
 * - **The index form is a value-graph resolution.** `m * i + R` falls out
 *   of the def-use edges (constants, add/sub/mul-by-constant compose; the
 *   induction is one value; every other atom must sit outside the loop's
 *   per-iteration frame). The frozen-value law DISSOLVES into SSA
 *   identity: a pre-loop snapshot of the induction is a different value
 *   from the carried one, so the register law cannot walk it at the
 *   induction's rate — the copy-chase the MIR pass needed does not exist
 *   here. The register's seed reads the carrier row itself: the enter
 *   hand-off store has spelled it before the prologue's splice point, so
 *   `addr0 = ptr + (m * seed + R) * stride` needs no init-shape scan.
 * - **The lockstep is structural.** The register becomes a second
 *   carried row: seeded once before the loop, stepped by `m * s * stride`
 *   after EVERY induction hand-off store the body spells — the same
 *   paths, the same rate, i32 wraparound included. A checked site keeps
 *   its index operand for the bounds check and the trap record; the
 *   register only replaces the address arithmetic.
 *
 * Runs after the OIR hoist (the sites carry `hoistedPtr` as the loop
 * qualification — the register inherits the hoist's pointer-freshness
 * proof) and before the balance verifier, which sees only plain non-heap
 * i32 computation. A bail keeps the function's original body whole —
 * the pass skips it and the census names the reason.
 */

import type { IrFunc, IrInstr, IrLocal, IrModule } from "../ir.js";
import { writerOf, walkInstrs } from "../irwalk.js";
import { lowerToOir, OirBail } from "./form.js";
import type { OirFunc, OirInstr, OirValue } from "./form.js";
import { loopTreeOf } from "./looptree.js";
import type { OirLoop } from "./looptree.js";

/** The pass's tally: the rewrite counts plus the conversion split. */
export interface OirStrengthResult {
  /** Address registers materialized before loops. */
  registers: number;
  /** Sites annotated with `addrLocal` (the register rewrites). */
  registerSites: number;
  /** Sites whose whole address folded to a memarg offset (`addrNoIdx`). */
  staticFolds: number;
  /** Index-chain instructions the DCE removed. */
  dced: number;
  /** Functions whose judgment ran on the OIR form. */
  oirFuncs: number;
  /** Functions whose conversion declined (the original body kept whole). */
  bailedFuncs: number;
  /** The per-reason bail tally (reason code -> function count). */
  bailReasons: Record<string, number>;
}

/** Slot stride per element-access helper base name (the MIR pass's own
 * table, carried verbatim — the runtime family's element byte widths). */
const STRIDE_OF: ReadonlyMap<string, number> = new Map([
  ["rho_array_get", 4],
  ["rho_array_set", 4],
  ["rho_array_get8", 8],
  ["rho_array_set8", 8],
  ["rho_array_get8f", 8],
  ["rho_array_set8f", 8],
  ["rho_array_get1", 1],
  ["rho_array_set1", 1],
  ["rho_bytes_get", 1],
  ["rho_bytes_set", 1],
  // SIMD windows: the element slot's BYTE stride per index unit — the
  // 4-byte-slot arrays stride 4, the 8-byte-slot arrays 8, the 2-byte
  // half-slot arrays (the i16x8 window over Array[f16]/Array[bf16]) 2; the
  // Bytes twins index bytes directly (stride 1), as do the extended loads.
  ...["f32x4", "i32x4"].flatMap((l) => [[`rho_simd_load_${l}`, 4], [`rho_simd_store_${l}`, 4]] as [string, number][]),
  ...["f64x2", "i64x2"].flatMap((l) => [[`rho_simd_load_${l}`, 8], [`rho_simd_store_${l}`, 8]] as [string, number][]),
  // The group-element windows (the complex rows' carriers): the suffix
  // IS the two-scalar group layout, the stride the layout's own (16 for
  // the wide windows' one-element form, 8 for the narrow windows'
  // two-element pair).
  ...["f64x2_gdd", "i64x2_gjj"].flatMap((l) => [[`rho_simd_load_${l}`, 16], [`rho_simd_store_${l}`, 16]] as [string, number][]),
  ...["f32x4_gff", "i32x4_gii"].flatMap((l) => [[`rho_simd_load_${l}`, 8], [`rho_simd_store_${l}`, 8]] as [string, number][]),
  ...["i16x8"].flatMap((l) => [[`rho_simd_load_${l}`, 2], [`rho_simd_store_${l}`, 2]] as [string, number][]),
  ...["f32x4", "i32x4", "f64x2", "i64x2", "i16x8", "i8x16"].flatMap((l) => [
    [`rho_simd_bytes_load_${l}`, 1],
    [`rho_simd_bytes_store_${l}`, 1],
  ] as [string, number][]),
  ...["ext8x8_s", "ext8x8_u", "ext16x4_s", "ext16x4_u", "ext32x2_s", "ext32x2_u"].map((e) => [`rho_simd_bytes_load_${e}`, 1] as [string, number]),
  // The typed scalar loads/stores over byte storage: the index IS the byte
  // offset (stride 1), whatever the form's width.
  ...["i8", "u8", "i16", "u16", "i32", "u32", "i64", "f32", "f64"].flatMap((f) => [
    [`rho_bytes_load_${f}`, 1],
    [`rho_bytes_store_${f}`, 1],
  ] as [string, number][]),
]);

/** The slot stride of an element-access call, or undefined for other calls. */
function strideOf(func: string): number | undefined {
  let base = func;
  if (base.endsWith("_b")) base = base.slice(0, -2);
  if (base.endsWith("_unchecked")) base = base.slice(0, -"_unchecked".length);
  return STRIDE_OF.get(base);
}

/** Numeric headroom for every constant that enters an emitted instruction. */
const NUM_LIMIT = 1 << 30;

const I32_ROW = (index: number, isTemp: boolean): IrLocal => ({
  index,
  type: { kind: "prim", name: "i32", wasm: "i32", heap: false },
  wasm: "i32",
  heap: false,
  isParam: false,
  isTemp,
});

/**
 * Run the pass over the whole module: per function, convert to the SSA
 * form, judge on the form, apply to the MIR body — or, on a bail, keep
 * the original body and count the reason. Mutates the module in place.
 */
export function oirReduceInductionAddresses(module: IrModule): OirStrengthResult {
  const result: OirStrengthResult = {
    registers: 0,
    registerSites: 0,
    staticFolds: 0,
    dced: 0,
    oirFuncs: 0,
    bailedFuncs: 0,
    bailReasons: {},
  };
  for (const fn of module.funcs) {
    if (fn.extern !== undefined) continue; // no body to walk
    if (!bearsAnnotatedLoop(fn)) continue; // no hoisted sites: no target
    if (countBodyInstrs(fn.body) > SUBSTRATE_INSTR_CAP) {
      // The facts layer's own size law (the hoist step's gate carries the
      // full argument): above the cap the conversion declines, and the
      // function keeps its original body.
      result.bailReasons["substrate-cap"] = (result.bailReasons["substrate-cap"] ?? 0) + 1;
      result.bailedFuncs++;
      continue;
    }
    try {
      const oir = lowerToOir(fn);
      const plan = strengthOnForm(oir);
      const applied = applyStrengthPlan(fn, oir, plan);
      result.registers += applied.registers;
      result.registerSites += applied.registerSites;
      result.staticFolds += applied.staticFolds;
      result.dced += applied.dced;
      result.oirFuncs++;
    } catch (err) {
      if (!(err instanceof OirBail)) throw err; // a real bug is never a bail
      // The all-or-nothing law: keep the original body whole and count
      // the reason — never a half-converted shape, never a second pass.
      result.bailReasons[err.reason] = (result.bailReasons[err.reason] ?? 0) + 1;
      result.bailedFuncs++;
    }
  }
  return result;
}

/** The substrate's size cap: the facts layer's own law (raised with the measured curve, lab/results/facts-cap-curve.json). */
const SUBSTRATE_INSTR_CAP = 131072;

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

/** Whether the body carries a hoisted element-access site (the strength
 * pass's only target shape): a cheap pre-scan so straight-line functions
 * never pay the conversion. */
function bearsAnnotatedLoop(fn: IrFunc): boolean {
  let found = false;
  const stack: IrInstr[][] = [fn.body];
  while (stack.length > 0 && !found) {
    const list = stack.pop()!;
    for (const instr of list) {
      if (instr.k === "call") {
        if (instr.hoistedPtr !== undefined) {
          found = true;
          break;
        }
      } else if (instr.k === "if") {
        stack.push(instr.then, instr.else);
      } else if (instr.k === "while") {
        stack.push(instr.condInstrs, instr.body);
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

/** A resolved linear form `sum(coef * atom) + c` over OIR values. The
 * governing induction may appear as an atom — the caller extracts its
 * coefficient as the affine `m` and requires every remaining atom to sit
 * outside the loop's per-iteration frame. */
interface Form {
  atoms: Map<OirValue, number>;
  c: number;
}

/** One loop's strength decision: the induction's MIR row and step, and
 * one address register per (pointer, scaled-form) site group. */
interface LoopPlan {
  loop: OirLoop;
  /** The induction's MIR row: the carrier row as the body spells it (the
   * previous legalize's block-argument row — the condition reads it and
   * the step stores write it). A block argument's `carriedSlot` names it;
   * this body is never re-legalized, so the row is the real one. */
  indRow: number;
  /** The uniform latch step. */
  step: number;
  registers: RegisterPlan[];
}

interface RegisterPlan {
  ptrRow: number;
  /** The scaled invariant terms: `coef * atomRow`, atoms outside the frame. */
  terms: { coef: number; row: number }[];
  /** The induction-seed term: the coefficient on the carrier row itself. */
  seedCoef: number;
  /** The group's anchor constant (the smallest member's constant part). */
  konst: number;
  /** The step constant: `m * step * stride`. */
  delta: number;
  /** The group's sites with their own constant parts (memarg deltas). */
  sites: { raw: Extract<IrInstr, { k: "call" }>; konst: number }[];
}

/** The whole-form judgment. Runs in two stages, like the MIR pass: the
 * static constant-index fold over the whole function first, then the
 * loop walk innermost-first. */
function strengthOnForm(oir: OirFunc): { folds: { raw: Extract<IrInstr, { k: "call" }>; off: number }[]; loops: LoopPlan[] } {
  const tree = loopTreeOf(oir);
  const folds: { raw: Extract<IrInstr, { k: "call" }>; off: number }[] = [];
  const loops: LoopPlan[] = [];
  if (tree.loops.length === 0) return { folds, loops };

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

  // -- the static fold, whole function. ------------------------------------
  // An index that resolves to a single constant makes the site's whole
  // address (pointer + index * stride) a compile-time constant, folded
  // into the memarg offset with the index leaving the address entirely
  // (`addrNoIdx`; a checked site keeps its index operand for the check).
  // The offset window is the memarg law: unsigned, naming the site's
  // element — negative or oversized keeps the arithmetic.
  for (const b of oir.blocks) {
    for (const s of b.instrs) {
      if (s.dead || s.raw.k !== "call" || s.raw.addrLocal !== undefined || s.raw.addrNoIdx === true) continue;
      if (s.raw.args.length < 2) continue;
      const stride = strideOf(s.raw.func);
      if (stride === undefined) continue;
      const c = constOf(s.operands[1]!, 0);
      if (c === undefined) continue;
      const off = c * stride + (s.raw.addrOffset ?? 0);
      if (off < 0 || off >= NUM_LIMIT) continue;
      folds.push({ raw: s.raw as Extract<IrInstr, { k: "call" }>, off });
    }
  }

  // -- the loop walk, innermost-first. --------------------------------------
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
  const depthOf = (loop: OirLoop): number => {
    let d = 0;
    for (let cur = loop.parent; cur !== undefined; cur = cur.parent) d++;
    return d;
  };
  // The pointer row's defining value: the hoist's fresh i32 row is
  // written once; exactly one value names it.
  const ptrValueOf = (slot: number): OirValue | undefined => {
    let hit: OirValue | undefined;
    for (const v of oir.values) {
      if (v.slot !== slot || v.kind !== "instr") continue;
      if (v.instr === undefined || v.instr.raw.k !== "loadField") continue;
      if (hit !== undefined) return undefined;
      hit = v;
    }
    return hit;
  };

  const order = [...tree.loops].sort((a, b) => depthOf(b) - depthOf(a));
  for (const loop of order) {
    const plan = planLoopStrength(oir, loop, frameOf(loop), constOf, ptrValueOf);
    if (plan !== undefined) loops.push(plan);
  }
  return { folds, loops };
}

/** The affine form of `x` over the carried value `v`: `coef * v + offset`.
 * The loop rewrites spell their conditions and hand-offs through temps, so
 * both sides chase the affine form instead of demanding operand identity.
 * Coefficients other than 1 refuse where the caller needs them to. */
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

/** The MIR row a value lives in as this body spells it: a block argument
 * carries the row the previous legalize created (its `carriedSlot`); an
 * instruction value names its defining instruction's own row. */
function atomRow(v: OirValue): number {
  return v.kind === "param" ? v.carriedSlot! : v.slot;
}

/** One loop's strength judgment, or undefined when the loop does not
 * qualify (no uniform ascending induction, no registerable sites). */
function planLoopStrength(
  oir: OirFunc,
  loop: OirLoop,
  frameIds: Set<number>,
  constOf: (v: OirValue, depth: number) => number | undefined,
  ptrValueOf: (slot: number) => OirValue | undefined,
): LoopPlan | undefined {
  // -- the sites. ------------------------------------------------------------
  const siteRaws: Extract<IrInstr, { k: "call" }>[] = [];
  const siteByRaw = new Map<IrInstr, OirInstr>();
  const writtenSlots = new Set<number>();
  for (const block of oir.blocks) {
    if (!frameIds.has(block.id)) continue;
    for (const s of block.instrs) {
      if (s.dead) continue;
      if (s.dst !== null) writtenSlots.add(s.dst.slot);
      if (s.dst2 !== undefined) writtenSlots.add(s.dst2.slot);
      if (s.raw.k !== "call") continue;
      if (s.raw.hoistedPtr === undefined || s.raw.addrLocal !== undefined || s.raw.addrNoIdx === true) continue;
      if (s.raw.args.length < 2 || strideOf(s.raw.func) === undefined) continue;
      siteRaws.push(s.raw as Extract<IrInstr, { k: "call" }>);
      siteByRaw.set(s.raw, s);
    }
  }
  if (siteRaws.length === 0) return undefined;

  // -- the induction: the condition-named header param with a uniform ----
  //    positive affine step on every latch hand-off.
  const term = loop.branch.term;
  if (term === null || term.k !== "branch" || term.shape !== "while") return undefined;
  const condDef = term.cond.kind === "instr" ? term.cond.instr : undefined;
  if (condDef === undefined || condDef.raw.k !== "binop") return undefined;
  const cmp = condDef.raw;
  if (cmp.wasm !== "i32" || (cmp.op !== "lt" && cmp.op !== "le" && cmp.op !== "gt" && cmp.op !== "ge")) return undefined;
  const lhs = condDef.operands[0]!;
  const rhs = condDef.operands[1]!;
  let ind: OirValue | undefined;
  let ascending: boolean | undefined;
  for (const p of loop.header.params) {
    const la = affineOf(lhs, p, constOf, 0);
    if (la !== undefined && la.coef === 1) {
      ind = p;
      ascending = cmp.op === "lt" || cmp.op === "le";
      break;
    }
    const ra = affineOf(rhs, p, constOf, 0);
    if (ra !== undefined && ra.coef === 1) {
      ind = p;
      ascending = cmp.op === "gt" || cmp.op === "ge";
      break;
    }
  }
  if (ind === undefined || ascending !== true) return undefined;
  const idx = loop.header.params.indexOf(ind);
  if (idx < 0) return undefined;
  let step: number | undefined;
  for (const latch of loop.latchEdges) {
    const arg = latch.args[idx];
    if (arg === undefined) return undefined;
    const aff = affineOf(arg, ind, constOf, 0);
    if (aff === undefined || aff.coef !== 1) return undefined;
    const s = aff.offset;
    if (s < 1 || s >= NUM_LIMIT) return undefined;
    if (step !== undefined && step !== s) return undefined;
    step = s;
  }
  if (step === undefined) return undefined;

  // -- the index forms. -------------------------------------------------------
  const resolve = (v: OirValue, depth: number): Form | undefined => {
    if (depth > 24) return undefined;
    if (v === ind) return { atoms: new Map([[ind, 1]]), c: 0 };
    const konst = constOf(v, 0);
    if (konst !== undefined) return { atoms: new Map(), c: konst };
    if (v.kind !== "instr" || v.instr === undefined) {
      // A function parameter or an undefined value: an opaque atom (the
      // caller demands frame-ex invariance of every atom).
      return { atoms: new Map([[v, 1]]), c: 0 };
    }
    const raw = v.instr.raw;
    if (raw.k === "binop" && raw.wasm === "i32" && raw.mask === undefined) {
      if (raw.op === "add" || raw.op === "sub") {
        const a = resolve(v.instr.operands[0]!, depth + 1);
        const b = resolve(v.instr.operands[1]!, depth + 1);
        if (a === undefined || b === undefined) return undefined;
        const atoms = new Map(a.atoms);
        for (const [k, coef] of b.atoms) {
          const nv = (atoms.get(k) ?? 0) + (raw.op === "add" ? coef : -coef);
          if (nv === 0) atoms.delete(k);
          else atoms.set(k, nv);
        }
        return { atoms, c: raw.op === "add" ? a.c + b.c : a.c - b.c };
      }
      if (raw.op === "mul") {
        const a = resolve(v.instr.operands[0]!, depth + 1);
        const b = resolve(v.instr.operands[1]!, depth + 1);
        if (a === undefined || b === undefined) return undefined;
        // Multiplication composes only against a pure constant; a product
        // of two symbolic terms is refused (its atoms would not be
        // invariant).
        const ca = a.atoms.size === 0 ? a.c : undefined;
        const cb = b.atoms.size === 0 ? b.c : undefined;
        let base: Form;
        let scaleBy: number;
        if (ca !== undefined && cb !== undefined) return { atoms: new Map(), c: ca * cb };
        if (ca !== undefined) {
          base = b;
          scaleBy = ca;
        } else if (cb !== undefined) {
          base = a;
          scaleBy = cb;
        } else {
          return undefined;
        }
        if (Math.abs(scaleBy) >= NUM_LIMIT) return undefined;
        const atoms = new Map<OirValue, number>();
        for (const [k, coef] of base.atoms) {
          const nv = coef * scaleBy;
          if (nv === 0) continue;
          if (Math.abs(nv) >= NUM_LIMIT) return undefined;
          atoms.set(k, nv);
        }
        const c = base.c * scaleBy;
        if (Math.abs(c) >= NUM_LIMIT) return undefined;
        return { atoms, c };
      }
    }
    // Stop as an atom: an opaque producer (a call result, a field read,
    // plumbing the construction materialized). The caller demands frame-ex
    // invariance.
    return { atoms: new Map([[v, 1]]), c: 0 };
  };

  /** Frame-ex invariance of an atom: its def (for a param, its block)
   * outside the frame, and its row never rewritten inside the frame. */
  const invariant = (v: OirValue): boolean => {
    if (v.kind === "instr") {
      if (v.instr !== undefined && frameIds.has(v.instr.block.id)) return false;
    } else if (v.kind === "param") {
      if (frameIds.has(v.block.id)) return false;
    }
    return !writtenSlots.has(v.slot);
  };

  // -- the register groups. ---------------------------------------------------
  const groups = new Map<string, RegisterPlan>();
  for (const raw of siteRaws) {
    const site = siteByRaw.get(raw)!;
    const stride = strideOf(raw.func)!;
    const ptrV = ptrValueOf(raw.hoistedPtr!);
    if (ptrV === undefined) continue;
    if (ptrV.instr !== undefined && frameIds.has(ptrV.instr.block.id)) continue; // an inner loop's hoist claim
    const form = resolve(site.operands[1]!, 0);
    if (form === undefined) continue;
    const m = form.atoms.get(ind!) ?? 0;
    const atoms = new Map(form.atoms);
    atoms.delete(ind!);
    if (m === 0) continue; // the index does not move with the induction
    let ok = true;
    for (const atom of atoms.keys()) {
      if (!invariant(atom)) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    const terms: { coef: number; row: number }[] = [];
    for (const [atom, coef] of atoms) {
      const scaled = coef * stride;
      if (scaled === 0) continue;
      if (Math.abs(scaled) >= NUM_LIMIT) {
        ok = false;
        break;
      }
      terms.push({ coef: scaled, row: atomRow(atom) });
    }
    const seedCoef = m * stride;
    const deltaRaw = m * step! * stride;
    const konstRaw = form.c * stride;
    if (
      !ok ||
      Math.abs(seedCoef) >= NUM_LIMIT ||
      Math.abs(deltaRaw) >= NUM_LIMIT ||
      deltaRaw === 0 ||
      konstRaw < -NUM_LIMIT ||
      konstRaw >= NUM_LIMIT
    ) {
      continue;
    }
    const key =
      `${ptrV.id}|${deltaRaw}|` +
      terms
        .map((t) => `${t.row}:${t.coef}`)
        .sort()
        .join(",");
    let group = groups.get(key);
    if (group === undefined) {
      group = { ptrRow: raw.hoistedPtr!, terms, seedCoef, konst: konstRaw, delta: deltaRaw, sites: [] };
      groups.set(key, group);
    } else if (konstRaw < group.konst) {
      group.konst = konstRaw;
    }
    group.sites.push({ raw, konst: konstRaw });
  }
  if (groups.size === 0) return undefined;
  return { loop, indRow: ind.carriedSlot!, step: step!, registers: [...groups.values()] };
}

/** The MIR position of one instruction: its containing list and index. */
interface MirPos {
  list: IrInstr[];
  at: number;
}

/** Apply a plan to the MIR body: annotate the register sites, splice each
 * group's prologue before the loop's `while` node, splice a step pair
 * after every induction hand-off store the body spells, and remove the
 * folded-away index chains. */
function applyStrengthPlan(
  fn: IrFunc,
  oir: OirFunc,
  plan: { folds: { raw: Extract<IrInstr, { k: "call" }>; off: number }[]; loops: LoopPlan[] },
): { registers: number; registerSites: number; staticFolds: number; dced: number } {
  let registers = 0;
  let registerSites = 0;
  // -- the static folds (annotations only: no positions move). --------------
  for (const f of plan.folds) {
    f.raw.addrOffset = f.off;
    f.raw.addrNoIdx = true;
  }
  const staticFolds = plan.folds.length;
  if (plan.loops.length === 0) return { registers, registerSites, staticFolds, dced: 0 };

  // One MIR walk: the while nodes (with positions, matched by their
  // condition raws) and every instruction position for the step splices.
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

  type Insert = { list: IrInstr[]; at: number; instrs: IrInstr[] };
  const inserts: Insert[] = [];

  for (const p of plan.loops) {
    // -- the while match. -------------------------------------------------
    let whileNode: Extract<IrInstr, { k: "while" }> | undefined;
    const term = p.loop.branch.term;
    if (term !== null && term.k === "branch" && term.shape === "while") {
      const condDef = term.cond.kind === "instr" ? term.cond.instr : undefined;
      if (condDef !== undefined) whileNode = whileByCondRaw.get(condDef.raw);
    }
    if (whileNode === undefined) continue; // the match stands down
    const loopPos = whilePos.get(whileNode);
    if (loopPos === undefined) continue;

    // -- the induction's step writes. ---------------------------------------
    // The legalizer spelled each latch hand-off as a store into the
    // carrier row (a direct binop destination or an early storeLocal).
    // Every such store the body spells must be found OUTSIDE a nested
    // `while` (the register steps on every path the induction steps);
    // anything else stands the loop down.
    const stepWrites: MirPos[] = [];
    {
      let failed = false;
      const stack: { instrs: IrInstr[]; whileDepth: number }[] = [{ instrs: whileNode.body, whileDepth: 0 }];
      while (stack.length > 0 && !failed) {
        const fr = stack.pop()!;
        for (let at = 0; at < fr.instrs.length; at++) {
          const instr = fr.instrs[at]!;
          if (writerOf(instr) === p.indRow) {
            if (fr.whileDepth > 0) {
              failed = true; // a step inside a nested while: the lockstep dies
              break;
            }
            stepWrites.push({ list: fr.instrs, at });
          }
          if (instr.k === "if") {
            stack.push({ instrs: instr.else, whileDepth: fr.whileDepth }, { instrs: instr.then, whileDepth: fr.whileDepth });
          } else if (instr.k === "switch") {
            for (const c of instr.cases) stack.push({ instrs: c.body, whileDepth: fr.whileDepth });
            stack.push({ instrs: instr.fallback, whileDepth: fr.whileDepth });
          } else if (instr.k === "while") {
            stack.push({ instrs: instr.body, whileDepth: fr.whileDepth + 1 }, { instrs: instr.condInstrs, whileDepth: fr.whileDepth + 1 });
          } else if (instr.k === "blockScope") {
            stack.push({ instrs: instr.body, whileDepth: fr.whileDepth });
          }
        }
      }
      if (failed || stepWrites.length === 0) continue;
    }

    // -- the registers. ------------------------------------------------------
    const steps: { addr: number; deltaRow: number; after: MirPos }[] = [];
    for (const group of p.registers) {
      const addr = newRow(false);
      const prologue: IrInstr[] = [];
      let acc = -1;
      const combine = (t: number): void => {
        if (acc < 0) {
          acc = t;
        } else {
          const dst = newRow(true);
          prologue.push({ k: "binop", dst, op: "add", wasm: "i32", lhs: acc, rhs: t });
          acc = dst;
        }
      };
      const mulConst = (row: number, coef: number): void => {
        const cL = newRow(true);
        const vL = newRow(true);
        const mL = newRow(true);
        prologue.push({ k: "const", dst: cL, wasm: "i32", value: coef });
        prologue.push({ k: "loadLocal", dst: vL, src: row, wasm: "i32" });
        prologue.push({ k: "binop", dst: mL, op: "mul", wasm: "i32", lhs: vL, rhs: cL });
        combine(mL);
      };
      for (const t of group.terms) {
        if (t.coef === 1) {
          combine(t.row);
          continue;
        }
        mulConst(t.row, t.coef);
      }
      // The induction-seed term: the carrier row already holds the entry
      // value here (the enter hand-off store spelled before the splice
      // point), so the seed term multiplies that row directly.
      if (group.seedCoef === 1) {
        combine(p.indRow);
      } else {
        mulConst(p.indRow, group.seedCoef);
      }
      if (group.konst !== 0) {
        const cL = newRow(true);
        prologue.push({ k: "const", dst: cL, wasm: "i32", value: group.konst });
        combine(cL);
      }
      if (acc < 0) {
        prologue.push({ k: "loadLocal", dst: addr, src: group.ptrRow, wasm: "i32" });
      } else {
        prologue.push({ k: "binop", dst: addr, op: "add", wasm: "i32", lhs: group.ptrRow, rhs: acc });
      }
      const deltaRow = newRow(true);
      prologue.push({ k: "const", dst: deltaRow, wasm: "i32", value: group.delta });
      inserts.push({ list: loopPos.list, at: loopPos.at, instrs: prologue });
      registers++;
      for (const { raw, konst } of group.sites) {
        raw.addrLocal = addr;
        const off = konst - group.konst;
        if (off !== 0) raw.addrOffset = off;
        registerSites++;
      }
      for (const sw of stepWrites) {
        steps.push({ addr, deltaRow, after: sw });
      }
    }
    // The step pairs land right after the induction's step writes, in
    // creation order — recorded like the prologues and landed below.
    for (const sp of steps) {
      const tmp = newRow(true);
      inserts.push({
        list: sp.after.list,
        at: sp.after.at + 1,
        instrs: [
          { k: "binop", dst: tmp, op: "add", wasm: "i32", lhs: sp.addr, rhs: sp.deltaRow },
          { k: "storeLocal", dst: sp.addr, src: tmp, wasm: "i32" },
        ],
      });
    }
  }
  void oir;

  // -- land the inserts: per touched list, back-to-front. --------------------
  const byList = new Map<IrInstr[], Insert[]>();
  for (const s of inserts) {
    let entries = byList.get(s.list);
    if (entries === undefined) byList.set(s.list, (entries = []));
    entries.push(s);
  }
  for (const [, entries] of byList) {
    entries.sort((a, b) => b.at - a.at);
    for (const e of entries) e.list.splice(e.at, 0, ...e.instrs);
  }

  // -- the scalar DCE. ---------------------------------------------------------
  // Index producer chains that fed only unchecked annotated sites are dead:
  // write-once i32 non-heap producers whose read count fell to zero,
  // cascading through their operands. The same removable set the MIR pass's
  // DCE states — pure scalar kinds only, so the RC balance domain is
  // untouched.
  const dced = dceIndexChains(fn);
  return { registers, registerSites, staticFolds, dced };
}

/**
 * The scalar dead-code elimination seeded at the rewritten sites: remove
 * write-once i32 non-heap producers whose read count fell to zero,
 * cascading through their operands. An unchecked annotated site's index
 * operand is excluded from the read counts (the emitter does not read it;
 * a checked site keeps its check, so its index stays live). Marking runs
 * to a fixpoint over precomputed counts, then each touched list compacts
 * once, preserving survivor order.
 */
function dceIndexChains(fn: IrFunc): number {
  const counts: number[] = [];
  const producers = new Map<number, { instr: IrInstr; list: IrInstr[] }>();
  walkInstrs(fn.body, (instr, list) => {
    const dst = writerOf(instr);
    if (dst === undefined) return;
    counts[dst] = (counts[dst] ?? 0) + 1;
    if (counts[dst] === 1) producers.set(dst, { instr, list });
  });
  const reads: number[] = [];
  const note = (l: number | undefined): void => {
    if (l !== undefined) reads[l] = (reads[l] ?? 0) + 1;
  };
  // The census must be TOTAL over the kinds with a local operand — the same
  // enumeration irwalk.ts's readCount spells (the callers of that count a
  // producer's reads before rewriting; this one counts them before deleting).
  // An earlier copy missed the SIMD kinds, so a scalar read ONLY by a
  // simdReplaceLane/simdSplat/... appeared unread: once the cascade removed
  // the address binop that shared the row (a GVN-commoned constant feeding
  // both a withLane chain's replace_lane value and a `p * 3` index product),
  // the const's def was deleted while the swizzle readers stayed — the wasm
  // carried local.get of a local nothing ever stored, and every engine
  // answered the zero-initialized slot. The group/packed/keep-alive kinds
  // ride the same total law.
  walkInstrs(fn.body, (instr) => {
    switch (instr.k) {
      case "loadLocal":
      case "storeLocal":
      case "dup":
      case "closureKeepAlive":
        note(instr.src);
        break;
      case "declareLocal":
        note(instr.init);
        break;
      case "binop":
        note(instr.lhs);
        note(instr.rhs);
        break;
      case "unop":
      case "convert":
      case "reinterpret":
      case "convertInt":
        note(instr.src);
        break;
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
      case "enumTag":
      case "loadField":
      case "drop":
      case "dropField":
        note(instr.local);
        break;
      case "loadPayload":
        note(instr.local);
        note(instr.slot);
        break;
      case "storeField":
        note(instr.local);
        note(instr.src);
        break;
      case "loadPacked":
        note(instr.addr);
        break;
      case "storePacked":
        note(instr.addr);
        note(instr.src);
        break;
      case "call":
        if ((instr.addrLocal !== undefined || instr.addrNoIdx === true) && instr.func.includes("_unchecked")) {
          for (let i = 0; i < instr.args.length; i++) {
            if (i !== 1) note(instr.args[i]);
          }
        } else {
          for (const a of instr.args) note(a);
        }
        break;
      case "callIndirect":
        note(instr.callee);
        note(instr.slot);
        for (const a of instr.args) note(a);
        break;
      case "if":
      case "while":
      case "switch":
        note(instr.cond);
        break;
      case "return":
        note(instr.src);
        break;
      case "concatN":
        for (const p of instr.pieces) note(p);
        break;
      case "allocStruct":
        for (const f of instr.fields) note(f.src);
        break;
      case "allocEnum":
      case "enumInit":
        for (const p of instr.payloads) note(p.src);
        break;
      case "allocClosure":
        for (const c of instr.captures) note(c.src);
        break;
      case "allocDyn":
        note(instr.payload);
        break;
      case "groupInit":
        for (const f of instr.fields) note(f.src);
        break;
      case "groupGet":
      case "groupSet":
        note(instr.src);
        break;
      default:
        break;
    }
  });
  const removable = (instr: IrInstr): boolean => {
    if (instr.k === "const") return instr.wasm === "i32";
    if (instr.k === "loadLocal" || instr.k === "storeLocal") return true;
    return (
      instr.k === "binop" &&
      instr.wasm === "i32" &&
      instr.mask === undefined &&
      instr.span === undefined &&
      (instr.op === "add" || instr.op === "sub" || instr.op === "mul")
    );
  };
  const work: number[] = [];
  walkInstrs(fn.body, (instr) => {
    if (
      instr.k === "call" &&
      (instr.addrLocal !== undefined || instr.addrNoIdx === true) &&
      instr.func.includes("_unchecked")
    ) {
      const idx = instr.args[1];
      if (idx !== undefined) work.push(idx);
    }
  });
  const victims = new Set<IrInstr>();
  const victimLists = new Set<IrInstr[]>();
  let removed = 0;
  while (work.length > 0) {
    const local = work.pop()!;
    if (counts[local] !== 1 || (reads[local] ?? 0) !== 0) continue;
    const ty = fn.locals[local];
    if (ty === undefined || ty.heap || ty.wasm !== "i32") continue;
    const prod = producers.get(local);
    if (prod === undefined || !removable(prod.instr)) continue;
    if (victims.has(prod.instr)) continue;
    victims.add(prod.instr);
    victimLists.add(prod.list);
    removed++;
    const feed = (l: number | undefined): void => {
      if (l === undefined) return;
      reads[l] = (reads[l] ?? 1) - 1;
      if (counts[l] === 1 && (reads[l] ?? 0) === 0) work.push(l);
    };
    if (prod.instr.k === "loadLocal" || prod.instr.k === "storeLocal") {
      feed(prod.instr.src);
    } else if (prod.instr.k === "binop") {
      feed(prod.instr.lhs);
      feed(prod.instr.rhs);
    }
  }
  for (const list of victimLists) {
    let w = 0;
    for (let r = 0; r < list.length; r++) {
      const instr = list[r]!;
      if (!victims.has(instr)) list[w++] = instr;
    }
    list.length = w;
  }
  return removed;
}
