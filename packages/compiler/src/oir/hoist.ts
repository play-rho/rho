/**
 * The optimization IR's hoist pass: loop-invariant header-word hoisting,
 * its PROOF on the structured-SSA form, its application on the MIR body
 * (spec/internals/optimization-ir.md, decision 4, step 4).
 *
 * The invariant that shapes this driver is the one the constprop step
 * spelled: THIS PASS IS THE PIPELINE'S HOIST STEP — the only one. Every
 * function whose conversion the substrate can model rides it; a function
 * whose conversion bails keeps its original body and the pass skips it,
 * the reason counted in the result's census fields — exactly one hoist
 * path touches any one function, and there is no second hoist (the
 * fallback retirement).
 *
 * **Why the application stays on MIR.** The post-insert window cannot
 * take the constprop step's convert -> rewrite -> legalize -> splice
 * round-trip: the legalizer's homing law gives every heap block argument
 * a function-entry or loop-body-head `declareLocal` whose frame-end drop
 * is planned by rc-insert — and rc-insert has already run. Re-legalizing
 * a post-insert body re-homes the carriers into fresh rows whose drop
 * discipline nothing will ever plan (the differential gate caught it:
 * `unresolved ownership at function exit` and use-after-move errors on
 * every loop-bearing post-insert body, with the rewrite disabled
 * entirely). The form is therefore this pass's ANALYSIS substrate — the
 * proof the record's law 3 names — and the rewrite lands on the MIR body
 * in the shapes rc-insert already saw: annotated access sites, two plain
 * non-heap `loadField` reads per receiver spliced before the loop, and
 * annotated len-shaped calls folded into copies of the hoisted word.
 *
 * What the move changes is the PROOF, not the rewrite. The rewrite is the
 * hoist's own: for every loop whose per-iteration body provably
 * cannot write a collection header word (+12 length, +20 data pointer) of
 * any object, each accessed receiver's two words are loaded once before
 * the loop into fresh i32 rows and the access sites are annotated
 * (`hoistedLen` / `hoistedPtr` — the emitter's contract). What replaces
 * the legacy's per-shape rescans is the substrate:
 *
 * - **Receiver identity is value identity.** The legacy chased write-once
 *   copies to receiver locals and resolved the compound-index dup temp
 *   one hop to its source; on the form a receiver IS an SSA value, so the
 *   sites group by their receiver operand and the dup resolution reads
 *   the dup's own operand — the one hop became chasing one def-use edge.
 * - **Loop variance is a def-location query.** The legacy's written-locals
 *   scan becomes: the receiver's def (or the dup source's def) must lie
 *   outside the loop's per-iteration frame, and no instruction in the
 *   frame may write the pinned value's row. The frozen-value law and the
 *   init-domination scan do not exist here — the form's env hands the
 *   pre-loop value to the enter edge, so the row a hoisted read names is
 *   exactly the row the loop entry sees.
 * - **The stage-C judge reads the facts queries.** A call outside the
 *   element-access family poisons a receiver exactly when some heap
 *   argument may alias it (`facts.mayAlias`, refined by the fresh-allocator
 *   birth chase the stage-C scan carried — two statically-known distinct
 *   births cannot alias) AND the callee may write through that parameter
 *   (`facts.paramWrites` — the callee summary, an unknown callback counting
 *   as a write). The kind allow-list remains only as the pass's own
 *   declared effect facet: the element-access family is header-neutral by
 *   the runtime's contract (element data, never headers), a wild unchecked
 *   set refuses the loop, and an unmodeled instruction kind refuses it —
 *   the same exhaustiveness law the MIR scan stated, over the form's
 *   post-insert kind set.
 *
 * Runs after rc-insert (the sites carry `borrowRecv`) and before the
 * balance verifier, which sees only the two plain non-heap `loadField`
 * reads per receiver and stays balanced — the same window and the same
 * shapes the rc-insert saw. A function whose conversion bails KEEPS ITS
 * ORIGINAL BODY and the pass skips it, the reason counted in the
 * result's census fields — exactly one hoist path per function, and
 * there is no second hoist (the fallback retirement: the substrate is
 * the only optimizer).
 */

import type { IrFunc, IrInstr, IrLocal, IrModule } from "../ir.js";
import { userFnNamesOf, type AnalysisCache } from "../analyses.js";
import { bodyBearsWhile, lowerToOir, OirBail } from "./form.js";
import type { OirFunc, OirInstr, OirValue } from "./form.js";
import { loopTreeOf } from "./looptree.js";
import type { OirLoop } from "./looptree.js";
import { oirFacts } from "./facts.js";
import type { OirFacts } from "./facts.js";

import { rowWrittenBefore } from "./bounds.js";

/** The pass's tally: the rewrite counts plus the conversion split. */
export interface OirHoistResult {
  /** Receivers whose header-word pair was materialized before a loop. */
  hoistedReceivers: number;
  /** Annotated len-shaped calls collapsed into copies of the hoisted word. */
  collapsedLens: number;
  /** Functions whose judgment ran on the OIR form. */
  oirFuncs: number;
  /** Functions whose conversion declined (the original body kept whole). */
  bailedFuncs: number;
  /** The per-reason bail tally (reason code -> function count). */
  bailReasons: Record<string, number>;
}

/** Element-access helpers whose call can never write an object header.
 * The runtime's own contract: these helpers read and write ELEMENT data;
 * a checked set writes proven-or-checked element cells, a get or a len
 * reads them — no helper in the family touches the +12/+20 words. (The
 * legacy pass's stage-A list, carried verbatim: a declared effect facet
 * of the runtime family, not a lowerer-spelling match.) */
const HEADER_NEUTRAL: ReadonlySet<string> = new Set(
  [
    "rho_array_get",
    "rho_array_get8",
    "rho_array_get8f",
    "rho_array_get1",
    "rho_array_set",
    "rho_array_set8",
    "rho_array_set8f",
    "rho_array_set1",
    "rho_bytes_get",
    "rho_bytes_set",
    "rho_array_len",
    "rho_bytes_len",
    // SIMD window loads/stores (std/simd): the same no-header-write law as
    // the scalar accesses, so their length/pointer operands hoist too — the
    // array families' element windows, every family's Bytes reinterpret and
    // the extended loads.
    ...["f32x4", "i32x4", "f64x2", "i64x2", "i16x8"].flatMap((l) => [`rho_simd_load_${l}`, `rho_simd_store_${l}`]),
    // The group-element windows (the complex rows' carriers): the suffix
    // IS the two-scalar group layout (grouparray.ts's window law).
    ...["f64x2_gdd", "i64x2_gjj", "f32x4_gff", "i32x4_gii"].flatMap((l) => [`rho_simd_load_${l}`, `rho_simd_store_${l}`]),
    ...["f32x4", "i32x4", "f64x2", "i64x2", "i16x8", "i8x16"].flatMap((l) => [
      `rho_simd_bytes_load_${l}`,
      `rho_simd_bytes_store_${l}`,
    ]),
    ...["ext8x8_s", "ext8x8_u", "ext16x4_s", "ext16x4_u", "ext32x2_s", "ext32x2_u"].map((e) => `rho_simd_bytes_load_${e}`),
    // The typed scalar loads/stores over byte storage: the same
    // no-header-write law (the +12/+20 reads are the whole receiver use), so
    // their length/pointer operands hoist like the windows'.
    ...["i8", "u8", "i16", "u16", "i32", "u32", "i64", "f32", "f64"].flatMap((f) => [
      `rho_bytes_load_${f}`,
      `rho_bytes_store_${f}`,
    ]),
    // String length: the same count-at-+12 read as the collection lens, and
    // a string's header is immutable (concat allocates fresh), so the call
    // is header-neutral too. No `_unchecked` spelling exists; the phantom
    // names the flatMap generates never match a real call site.
    "rho_str_len",
  ].flatMap((base) => [base, `${base}_b`, `${base}_unchecked`, `${base}_unchecked_b`]),
);

/**
 * The length-read call sites the collapse may rewrite into a copy of the
 * hoisted word. Exactly the len-shaped helpers — element accesses keep
 * their call sites (the emitter expands them in place around the hoisted
 * operands).
 */
const LEN_CALLS: ReadonlySet<string> = new Set([
  "rho_array_len",
  "rho_array_len_b",
  "rho_bytes_len",
  "rho_bytes_len_b",
  "rho_str_len",
  "rho_str_len_b",
]);

/** Whether the site reads the length word (a checked access compares; a
 * `len` site returns it; unchecked get/set sites never touch it). */
function readsLen(func: string): boolean {
  return !func.includes("_unchecked") || func.includes("_len");
}

/** Whether the site reads the data pointer (`len` sites read only +12). */
function readsPtr(func: string): boolean {
  return !func.includes("_len");
}

/** The instruction kinds the loop scan admits as header-neutral: pure
 * scalar computation and plumbing, struct field traffic (a struct has no
 * collection header), the stage-B fresh-object shapes (a fresh object has
 * no aliases), and drops (a release writes the +0 strong count only).
 * Every other kind refuses the loop — the exhaustiveness law. */
const NEUTRAL_KINDS: ReadonlySet<IrInstr["k"]> = new Set([
  "const",
  "loadStaticString",
  "loadLocal",
  "storeLocal",
  "declareLocal",
  "binop",
  "unop",
  "convert",
  "convertInt",
  "reinterpret",
  "enumTag",
  "loadField",
  "loadPayload",
  "dup",
  "dupReg",
  "drop",
  "allocStruct",
  "allocEnum",
  "allocClosure",
  "concatN",
  "storeField",
  "dropField",
]);

/**
 * Runtime constructors whose result is always a FRESH object — the
 * alias judge's known roots (two distinct birth instructions name two
 * distinct objects). Carried from the stage-C scan: a call result the
 * module can name a fresh allocator for is as good as an `alloc*` birth.
 */
const FRESH_ALLOCATORS = /^(rho_array_new|rho_array_new_cap|rho_array_new_cap8|rho_array_new_cap8f|rho_array_new_cap1|rho_array_fill_val|rho_array_fill_val_h|rho_bytes_new|rho_bytes_new_cap|rho_str_concat|rho_str_concat_h|rho_map_new|rho_set_new|rho_bytes_from|rho_str_from)/;

const I32_ROW = (index: number): IrLocal => ({
  index,
  type: { kind: "prim", name: "i32", wasm: "i32", heap: false },
  wasm: "i32",
  heap: false,
  isParam: false,
  isTemp: false,
});

/**
 * Run the pass over the whole module: per function, convert to the SSA
 * form, judge on the form, apply to the MIR body — or, on a bail, keep
 * the original body and count the reason. Mutates the module in place;
 * the counters are the caller's diagnostics.
 */
export function oirHoistInvariantAccess(module: IrModule, analyses?: AnalysisCache): OirHoistResult {
  const result: OirHoistResult = {
    hoistedReceivers: 0,
    collapsedLens: 0,
    oirFuncs: 0,
    bailedFuncs: 0,
    bailReasons: {},
  };
  // A user function sharing a helper's name would make the scan treat a
  // mutating call as a header-neutral read; the judge routes such calls
  // through the facts queries instead (the scan's own law).
  const userFns = userFnNamesOf(module, analyses);
  const fnByName = new Map<string, IrFunc>(module.funcs.map((f) => [f.name, f]));
  // The facts face: built ONCE for the whole pass, not per function. The
  // face's construction materializes a module-wide name map (facts.ts's
  // fnByName) and its lazily-filled caches are fn-keyed, so one face shared
  // across the walk is the same answers at linear cost — a face per
  // function repeated that O(functions) materialization once per function
  // and read the pass quadratic in module size (lab/results/
  // hoistfacts-ab-2026-12-31.json). Function-invariance: the walk rewrites
  // bodies (prologue splices, annotations, len-call collapses) but never in
  // a shape the hoist's two queries read — `paramWrites`' fixpoint and its
  // alias chase scan storeField/dropField/call/callIndirect and the copy
  // kinds (the spliced `loadField` prologues and the fresh i32 rows are
  // invisible to both; the collapsed len calls were cellOnlyExtern, which
  // refuse nothing, and their `loadLocal` replacements likewise), and the
  // name map's membership never moves — so every query answer is identical
  // whether the face is built before or during the walk.
  const facts = oirFacts(module, analyses);
  for (const fn of module.funcs) {
    if (fn.extern !== undefined) continue; // no body to walk
    if (!bodyBearsWhile(fn.body)) continue; // no loop: the hoist has no target
    if (countBodyInstrs(fn.body) > SUBSTRATE_INSTR_CAP) {
      // The facts layer's own size law: the construction's per-join env
      // copies make a huge body's conversion cost O(body x env) — above
      // the cap the conversion declines (named in the tally; never an
      // unbounded conversion), and the function keeps its original body.
      result.bailReasons["substrate-cap"] = (result.bailReasons["substrate-cap"] ?? 0) + 1;
      result.bailedFuncs++;
      continue;
    }
    try {
      const oir = lowerToOir(fn);
      const plan = hoistOnForm(fn, oir, facts, fnByName, userFns);
      const applied = applyHoistPlan(fn, oir, plan);
      result.hoistedReceivers += applied.hoistedReceivers;
      result.collapsedLens += applied.collapsedLens;
      result.oirFuncs++;
    } catch (err) {
      if (!(err instanceof OirBail)) throw err; // a real bug is never a bail
      // The all-or-nothing law: keep the original body whole and count
      // the reason — never a half-converted shape, never a second hoist.
      result.bailReasons[err.reason] = (result.bailReasons[err.reason] ?? 0) + 1;
      result.bailedFuncs++;
    }
  }
  return result;
}

/** The substrate's size cap: the facts layer's own law (its per-function
 * gate answers conservatively above it for the same reason; raised with the
 * measured curve, lab/results/facts-cap-curve.json). */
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

/** One element-access site and the receiver operand it reads. */
interface Site {
  instr: OirInstr;
  recv: OirValue;
}

/** One judged call argument: the callee (undefined = unknown or extern,
 * whose summary answers "maybe") with the argument and its position —
 * the poisoning inputs. */
interface JudgedArg {
  callee: IrFunc | undefined;
  arg: OirValue;
  pos: number;
  /** The call's raw: its `args[pos]` names the MIR slot the argument was
   * spelled against — a locals-table row (the form's own value rows are
   * synthesized and may have no locals entry), which is where the
   * argument's static type reads from. */
  raw: Extract<IrInstr, { k: "call" }>;
}

/** One loop's hoist decision: the pinned receivers and the element sites
 * each pins, exactly as the form's proof established them. */
interface LoopPlan {
  loop: OirLoop;
  groups: { pinned: OirValue; sites: OirInstr[] }[];
}

interface HoistReport {
  plans: LoopPlan[];
}

/** The alias judge: the facts query first, then the fresh-birth refinement
 * the stage-C scan carried (both births statically known and distinct —
 * fresh-allocator call results included — cannot alias). */
function makeAliasJudge(facts: OirFacts): (a: OirValue, b: OirValue) => boolean {
  const birthFresh = (v: OirValue, depth: number): OirInstr | undefined => {
    if (depth > 16) return undefined;
    if (v.kind === "undef" || v.kind === "param") return undefined;
    const def = v.instr;
    if (def === undefined) return undefined;
    switch (def.raw.k) {
      case "allocStruct":
      case "allocEnum":
      case "allocClosure":
      case "allocDyn":
      case "enumInit":
      case "groupInit":
      case "concatN":
        return def;
      case "loadLocal":
      case "dup":
      // The form's other copy spellings: a heap `declareLocal init`
      // materializes the homing copy (the receiver local's own birth hop —
      // every construction result lands in its binding through one), and a
      // heap `storeLocal` materializes the move. Each mints its own value
      // from the source operand, so the SSA edge is the write-once hop the
      // MIR scan chased (`loadLocal`, `declareLocal` init, `storeLocal`
      // src); chasing it is the same one-hop-per-value walk.
      case "declareLocal":
      case "storeLocal": {
        const src = def.operands[0];
        return src !== undefined ? birthFresh(src, depth + 1) : undefined;
      }
      case "call":
        return FRESH_ALLOCATORS.test(def.raw.func) ? def : undefined;
      default:
        return undefined;
    }
  };
  return (a: OirValue, b: OirValue): boolean => {
    if (!facts.mayAlias(a, b)) return true;
    const ba = birthFresh(a, 0);
    if (ba === undefined) return false;
    const bb = birthFresh(b, 0);
    if (bb === undefined) return false;
    return ba !== bb;
  };
}

/** The whole-form judgment: per loop, which receivers' header words are
 * invariant and which sites name them. The form is read-only here — the
 * pass never legalizes a post-insert body back (see the header). The
 * facts face is the driver's, built once for the whole pass (its answers
 * are function-invariant across the walk — see the driver's comment). */
function hoistOnForm(
  fn: IrFunc,
  oir: OirFunc,
  facts: OirFacts,
  fnByName: Map<string, IrFunc>,
  userFns: Set<string>,
): HoistReport {
  const report: HoistReport = { plans: [] };
  const tree = loopTreeOf(oir);
  if (tree.loops.length === 0) return report;
  const mayNotAlias = makeAliasJudge(facts);
  const rowBySlot = new Map<number, IrLocal>();
  for (const l of fn.locals) rowBySlot.set(l.index, l);

  // Per-loop frame block sets, computed once (the per-iteration blocks the
  // scan and every def-location query read). The tree's own region and
  // body-frame sets include the loop's EXIT block (the parent-resolution
  // and homing walks need it there); the hoist's frame is the
  // per-iteration code only, so the exit is excluded — the legacy scan
  // read the condition instructions and the body, never the after-loop
  // code, and the function-end drops live there.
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

  // Loops innermost-first: an inner loop claims its sites before the outer
  // scan reaches them (the MIR pass's claiming order).
  const order = [...tree.loops].sort((a, b) => depthOf(b) - depthOf(a));
  for (const loop of order) {
    const plan = planLoop(oir, loop, frameOf(loop), facts, fnByName, userFns, rowBySlot, mayNotAlias);
    if (plan !== undefined) report.plans.push(plan);
  }
  void fn;
  return report;
}

/** One loop's judgment: the qualifying receiver groups, or undefined when
 * the scan refused the loop or no receiver qualified. */
function planLoop(
  oir: OirFunc,
  loop: OirLoop,
  frameIds: Set<number>,
  facts: OirFacts,
  fnByName: Map<string, IrFunc>,
  userFns: Set<string>,
  rowBySlot: Map<number, IrLocal>,
  mayNotAlias: (a: OirValue, b: OirValue) => boolean,
): LoopPlan | undefined {
  /** The receiver-value def-location law: a value whose def (for a param,
   * its block) sits inside the loop's per-iteration frame is loop-variant —
   * the object it names may change per iteration, so its header words
   * cannot be read before the loop. A function parameter rides the entry
   * (an `instr`-kind value with no defining instruction): never variant. */
  const defInFrame = (v: OirValue): boolean => {
    if (v.kind === "instr") {
      const def = v.instr;
      if (def === undefined) return false; // a function parameter
      return frameIds.has(def.block.id);
    }
    if (v.kind === "param") return frameIds.has(v.block.id);
    return true; // undef: refuse
  };

  // -- the scan. ----------------------------------------------------------
  const sites: Site[] = [];
  const judged: JudgedArg[] = [];
  const drops = new Set<OirValue>();
  const writtenSlots = new Set<number>();
  let clean = true;
  for (const block of oir.blocks) {
    if (!frameIds.has(block.id)) continue;
    for (const s of block.instrs) {
      if (s.dead) continue;
      if (s.dst !== null) writtenSlots.add(s.dst.slot);
      if (s.dst2 !== undefined) writtenSlots.add(s.dst2.slot);
      switch (s.raw.k) {
        case "call": {
          const name = s.raw.func;
          const uncheckedSet = name.includes("_unchecked") && name.includes("set") && s.raw.elided !== true;
          if (HEADER_NEUTRAL.has(name) && !userFns.has(name) && !uncheckedSet && s.raw.args.length > 0) {
            sites.push({ instr: s, recv: s.operands[0]! });
          } else {
            if (uncheckedSet) {
              // A wild unchecked store can land on any header in memory —
              // the one shape neither the family contract nor the per
              // -receiver judge can cover (the MIR scan's loop refusal).
              clean = false;
            }
            for (let a = 0; a < s.operands.length; a++) {
              const arg = s.operands[a]!;
              if (!arg.heap) continue; // scalars cannot alias
              judged.push({ callee: fnByName.get(s.raw.func), arg, pos: a, raw: s.raw });
            }
          }
          break;
        }
        case "callIndirect":
          // An indirect call can do anything to any object: loop refusal.
          clean = false;
          break;
        case "drop":
          drops.add(s.operands[0]!);
          break;
        default:
          // allocDyn, group member traffic, packed views, simd lanes, and
          // anything newer: refused wholesale (the exhaustiveness law).
          if (!NEUTRAL_KINDS.has(s.raw.k)) clean = false;
          break;
      }
      if (!clean) break;
    }
    if (!clean) break;
  }
  if (!clean || sites.length === 0) return undefined;

  // -- the sites, per receiver. -------------------------------------------
  const byPinned = new Map<OirValue, OirInstr[]>();
  for (const { instr: site, recv } of sites) {
    const raw = site.raw as Extract<IrInstr, { k: "call" }>;
    if (raw.hoistedLen !== undefined || raw.hoistedPtr !== undefined) continue; // an inner loop's claim
    let pinned = recv;
    if (defInFrame(recv)) {
      // The compound-index dup temp: the one-hop resolution reads the dup's
      // own operand — the form's def-use edge. Everything else variant dies.
      const def = recv.kind === "instr" ? recv.instr : undefined;
      if (def === undefined || def.raw.k !== "dup" || !frameIds.has(def.block.id)) continue;
      const src = def.operands[0]!;
      if (defInFrame(src)) continue;
      if (!src.heap) continue;
      if (writtenSlots.has(src.slot)) continue;
      if (drops.has(src)) continue;
      if (rowBySlot.get(src.slot)?.wasm === "none") continue;
      pinned = src;
    }
    if (writtenSlots.has(pinned.slot)) continue;
    if (drops.has(pinned)) continue;
    if (!pinned.heap) continue;
    if (rowBySlot.get(pinned.slot)?.wasm === "none") continue;
    if (raw.borrowRecv !== true && pinned === recv) continue;
    // The per-receiver judge: a judged argument poisons this receiver when
    // it may alias it and its callee may write through that parameter (an
    // unknown callee or extern counts as a write — the conservative
    // direction is always sound). The alias question carries the MIR scan's
    // type-compatibility law: an argument whose canonical alias key differs
    // from the receiver's cannot name the same object (a string argument
    // never aliases an Array[i32] receiver), and a wildcard-kind argument
    // (the error type) aliases everything.
    let poisoned = false;
    for (const { callee, arg, pos, raw: judgedCall } of judged) {
      // No same-value exemption: a judged call passing the receiver itself
      // (a push, a mutator, a hand-off) is exactly the poisoning case —
      // the element-access family never lands in `judged` at all.
      if (mayNotAlias(arg, pinned)) continue;
      const argLocal = rowBySlot.get(judgedCall.args[pos]!);
      const pinnedLocal = rowBySlot.get(pinned.slot);
      if (argLocal !== undefined && pinnedLocal !== undefined) {
        const argKey = aliasKey(argLocal.type);
        const pinnedKey = aliasKey(pinnedLocal.type);
        if (argKey !== WILDCARD_ALIAS_KEY && pinnedKey !== WILDCARD_ALIAS_KEY && argKey !== pinnedKey) {
          continue; // incompatible kinds: the types cannot alias
        }
      }
      const writes = callee === undefined ? "maybe" : facts.paramWrites(callee, pos);
      if (writes === "maybe") {
        poisoned = true;
        break;
      }
    }
    if (poisoned) continue;
    let list = byPinned.get(pinned);
    if (list === undefined) byPinned.set(pinned, (list = []));
    list.push(site);
  }
  if (byPinned.size === 0) return undefined;
  const groups = [...byPinned.entries()].map(([pinned, siteList]) => ({ pinned, sites: siteList }));
  return { loop, groups };
}

/** The MIR position of one instruction: its containing list and index. */
interface MirPos {
  list: IrInstr[];
  at: number;
}

/**
 * Apply a plan to the MIR body: annotate the sites (the raw IS the MIR
 * call instruction — the construction kept every raw by reference),
 * splice each loop's prologue loads before its `while` node, and fold the
 * annotated len-shaped calls into copies of the hoisted word. The fresh
 * rows append to `fn.locals` (the legacy pass's own convention — the
 * table here is the pipeline's live table, never re-legalized).
 */
function applyHoistPlan(
  fn: IrFunc,
  oir: OirFunc,
  plan: HoistReport,
): { hoistedReceivers: number; collapsedLens: number } {
  let hoistedReceivers = 0;
  let collapsedLens = 0;
  if (plan.plans.length === 0) return { hoistedReceivers, collapsedLens };

  // The form loop -> MIR `while` node match: the loop's branch condition's
  // defining instruction is the compare binop, and the construction kept
  // every raw by reference — the compare raw sits in exactly one `while`'s
  // condInstrs. A loop whose compare a rewrite moved out of the condition
  // region simply does not match and stands down (conservative).
  const whileByCondRaw = new Map<IrInstr, Extract<IrInstr, { k: "while" }>>();

  // One MIR walk: every call's position and every `while`'s position, and
  // the while's cond raws for the loop match. Explicit frame stack (the
  // lowered match arms nest one `if` per arm).
  const callPos = new Map<IrInstr, MirPos>();
  const whilePos = new Map<IrInstr, MirPos>();
  {
    const stack: IrInstr[][] = [fn.body];
    while (stack.length > 0) {
      const list = stack.pop()!;
      for (let at = 0; at < list.length; at++) {
        const instr = list[at]!;
        if (instr.k === "call") callPos.set(instr, { list, at });
        else if (instr.k === "while") {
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

  // -- annotate + decide the prologue loads. --------------------------------
  type Splice = { list: IrInstr[]; at: number; instrs: IrInstr[] };
  const splices: Splice[] = [];
  type Replace = { list: IrInstr[]; at: number; instr: IrInstr };
  const replaces: Replace[] = [];
  const newRow = (): number => {
    const slot = fn.locals.length;
    fn.locals.push(I32_ROW(slot));
    return slot;
  };
  for (const p of plan.plans) {
    let whileNode: Extract<IrInstr, { k: "while" }> | undefined;
    const term = p.loop.branch.term;
    if (term !== null && term.k === "branch" && term.shape === "while") {
      const condDef = term.cond.kind === "instr" ? term.cond.instr : undefined;
      if (condDef !== undefined) whileNode = whileByCondRaw.get(condDef.raw);
    }
    if (whileNode === undefined) continue; // the match stands down
    const pos = whilePos.get(whileNode);
    if (pos === undefined) continue;

    // The pinned value's MIR row: an instruction value names its defining
    // instruction's own row; a block argument carries the slot the body's
    // stores maintain (the row the pre-loop code holds the receiver in —
    // the enter hand-off store has not run yet at the splice point).
    const prologue: IrInstr[] = [];
    for (const { pinned, sites: groupSites } of p.groups) {
      const needsLen = groupSites.some((s) => readsLen((s.raw as Extract<IrInstr, { k: "call" }>).func));
      const needsPtr = groupSites.some((s) => readsPtr((s.raw as Extract<IrInstr, { k: "call" }>).func));
      if (!needsLen && !needsPtr) continue;
      const pinnedRow = pinned.kind === "param" ? pinned.carriedSlot! : pinned.slot;
      // The splice-point law: the prologue reads the pinned row BEFORE the
      // loop, so the row must already hold the loop-entry value there —
      // the pre-loop code wrote it (the enter hand-off, or the binding's
      // own store). A body-homed carrier — the guarded-rebind join's
      // spelling, whose carrier initializes inside the body's arms — has a
      // fresh row at the splice point, and the prologue would cache a zero
      // (the shape the RC balance verifier refused as dup-before-init).
      // The group stands down and its sites keep their per-access loads.
      if (!rowWrittenBefore(fn, whileNode, pinnedRow)) continue;
      let lenSlot: number | undefined;
      let ptrSlot: number | undefined;
      if (needsLen) {
        lenSlot = newRow();
        prologue.push({ k: "loadField", dst: lenSlot, local: pinnedRow, offset: 12, wasm: "i32", heap: false });
      }
      if (needsPtr) {
        ptrSlot = newRow();
        prologue.push({ k: "loadField", dst: ptrSlot, local: pinnedRow, offset: 20, wasm: "i32", heap: false });
      }
      for (const site of groupSites) {
        const raw = site.raw as Extract<IrInstr, { k: "call" }>;
        if (lenSlot !== undefined) raw.hoistedLen = lenSlot;
        if (ptrSlot !== undefined) raw.hoistedPtr = ptrSlot;
      }
      hoistedReceivers++;
      // The collapse: the annotated len-shaped calls fold into plain copies
      // of the hoisted word (the MIR pass's own replacement shape — the
      // call it replaces already read that exact word, and `borrowRecv`
      // guarantees the call carried no receiver drop to lose).
      for (const site of groupSites) {
        const raw = site.raw as Extract<IrInstr, { k: "call" }>;
        if (
          LEN_CALLS.has(raw.func) &&
          raw.borrowRecv === true &&
          raw.hoistedLen !== undefined &&
          raw.dst !== undefined
        ) {
          const cp = callPos.get(site.raw);
          if (cp === undefined) continue;
          replaces.push({
            list: cp.list,
            at: cp.at,
            instr: { k: "loadLocal", dst: raw.dst, src: raw.hoistedLen, wasm: "i32" },
          });
          collapsedLens++;
        }
      }
    }
    if (prologue.length > 0) splices.push({ list: pos.list, at: pos.at, instrs: prologue });
  }
  void oir;

  // -- land the edits. -------------------------------------------------------
  // Replacements are same-length: apply by index in any order. Splices
  // shift the tail, so each list's splices land back-to-front.
  for (const r of replaces) {
    r.list[r.at] = r.instr;
  }
  const byList = new Map<IrInstr[], Splice[]>();
  for (const s of splices) {
    let entries = byList.get(s.list);
    if (entries === undefined) byList.set(s.list, (entries = []));
    entries.push(s);
  }
  for (const [, entries] of byList) {
    entries.sort((a, b) => b.at - a.at);
    for (const e of entries) e.list.splice(e.at, 0, ...e.instrs);
  }
  return { hoistedReceivers, collapsedLens };
}

/** The alias-key law the judge reads (moved with the pass from the
 * pre-rewrite hoist module): two heap-typed locals may alias iff their
 * canonical keys are equal. */
type RhoType = IrLocal["type"];

/**
 * Whether two heap-typed locals could name the same object: only values of
 * compatible types can. The law is canonical-key equality — `aliasKey` below
 * spells it (an Array[i32] can never alias a string or an Array[f32];
 * structs and enums compare by their interned typeId; dyn by trait name; fn
 * structurally; the error kind is the one wildcard, conservatively aliasing
 * everything).
 */
const WILDCARD_ALIAS_KEY = "*";

/** Memoization for `aliasKey` (types are shared objects; the loop judge's
 * per-receiver reads hit the memo after each distinct type's first spell). */
const ALIAS_KEYS = new WeakMap<RhoType, string>();

/**
 * The canonical alias key of a type: two types may alias iff their keys are
 * equal, with the wildcard key (`*`) aliasing everything (the error kind and
 * anything newer — the conservative direction). Recursion is safe: a type
 * tree is inductive, no type contains itself.
 */
function aliasKey(type: RhoType): string {
  const hit = ALIAS_KEYS.get(type);
  if (hit !== undefined) return hit;
  let key: string;
  switch (type.kind) {
    case "prim":
      key = `p:${type.name}`;
      break;
    case "bytes":
      key = "bytes"; // Bytes is a singleton type: two Bytes locals may alias
      break;
    case "array":
      key = `[${aliasKey(type.elem)}]`;
      break;
    case "set":
      key = `s{${aliasKey(type.elem)}}`;
      break;
    case "map":
      key = `m{${aliasKey(type.key)}->${aliasKey(type.val)}}`;
      break;
    case "struct":
    case "enum":
      key = `t${type.def.typeId}`;
      break;
    case "weak":
      key = `w${aliasKey(type.inner)}`;
      break;
    case "dyn":
      key = `d${type.traitName}`;
      break;
    case "fn":
      key = `f(${type.params.map(aliasKey).join(",")})->${aliasKey(type.ret)}`;
      break;
    default:
      key = WILDCARD_ALIAS_KEY; // error and anything newer: conservative
      break;
  }
  ALIAS_KEYS.set(type, key);
  return key;
}
