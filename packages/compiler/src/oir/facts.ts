/**
 * The facts layer: the cross-pass facts computed ONCE over the
 * structured-SSA substrate, behind one query interface every pass reads
 * (numeric-surface.md §4, "The compiler's facts").
 *
 * The design law states three facts and one discipline. The discipline:
 * no pass assumes two parameters, two handles or a handle and a slice
 * name different storage — there is no `noalias`, and every proof a pass
 * makes about distinct objects comes from `mayAlias` here. The facts:
 *
 * - **The callee summary** (`paramWrites`) — this function writes nothing
 *   through this parameter that its consumers cannot already excuse,
 *   proved from its body and the bodies it calls, an unknown callback
 *   counting as a write. The fixed point runs over the call graph: a
 *   hand-off of the parameter to a callee position is safe exactly when
 *   the callee's summary at that position is also "never"; an indirect
 *   call or any callee the module cannot name is a write, and among the
 *   externs only the runtime's cell-access family is exempt
 *   (`cellOnlyExtern` below — the same declared facet the consuming
 *   passes state for themselves), every other extern counting as a write
 *   (the conservative direction is always sound).
 * - **The call-free region** (`callFreeBetween`) — no call and no store
 *   through a possibly-aliasing reference intervenes between two
 *   instructions.
 * - **The contiguity fact** (`accessShape`) — this access walks contiguous
 *   cells, as the third fact of the same kind on the same interface.
 *
 * Beside them live the two summaries the RC-facing passes read and the
 * range facts the elision proofs compose:
 *
 * - `paramBorrowable` — the parameter's REFERENCE never moves: every
 *   mention of the slot in the body rides a borrow position, a dup bump or
 *   one of the ABI's own releases (the classifier `paramMentionsAreBorrow`
 *   enumerates the roles; the flag checks read the callee ABI's marks).
 *   This is the escape analysis the borrow-sandwich passes proved per
 *   candidate; here it is computed once per function and cached. It is a
 *   DIFFERENT question from `paramWrites` — a mut method writes through
 *   its borrowed receiver by design, and a function that hands its
 *   parameter to a mut method keeps the reference read-only — so the two
 *   summaries deliberately do not share a fixpoint. The RC elisions need
 *   the reference never to move; the numeric-surface consumers need the
 *   through-write closure; each reads its own summary.
 * - `rangeOf` / `boundedByLen` — the value's interval (symbolic linear
 *   endpoints over OIR value atoms, the algebra bounds.ts states) and the
 *   dominating-condition length relations. The elision proofs compose
 *   them; a conservative answer (undefined, or a wider interval) never
 *   proves a violation, so a consumer that refuses on a proven violation
 *   only ever loses an optimization, never a check.
 *
 * Everything is computed over the OIR form (`lowerToOir` per function,
 * cached through the AnalysisCache; a function the conversion bails on
 * answers conservatively from the MIR lists where the query's law allows
 * it and undefined where it does not). The manager's invalidation law
 * (every mutating pass drops the cache) keeps a fact from outliving the
 * rewrite that would move its instructions; the facts are keyed by the
 * function object, so an inliner clone gets fresh keys by identity.
 *
 * The instruction-role enumeration at the bottom of this file is the raw
 * layer's role law — the same per-kind classes the borrow passes spelled,
 * moved here so every scanner and every fact reads ONE enumeration. The
 * param summaries walk the MIR lists (`allLists`), not the OIR blocks:
 * the conversion dissolves scalar plumbing, drops and dups into the value
 * edges (their raws do not survive), and a mention walk must see every
 * raw the body spells. The value-graph queries (rangeOf, mayAlias,
 * accessShape) run over the OIR form, where the operand layer IS the
 * value graph.
 */

import type { IrFunc, IrInstr, IrModule } from "../ir.js";
import type { AnalysisCache } from "../analyses.js";
import { parseFixArrayHelper } from "../grouparray.js";
import { lowerToOir, OirBail, dominates } from "./form.js";
import type { OirBlock, OirFunc, OirInstr, OirValue } from "./form.js";
import { loopTreeOf } from "./looptree.js";
import type { LoopTree, OirLoop } from "./looptree.js";

// ---------------------------------------------------------------------------
// The summary's extern facets. The callee summary's extern rule names the
// runtime's declared effect facets: the element-access family reads and
// writes ELEMENT cells and reads the length word — never the header, never
// the identity, never a hand-off to code the module cannot see. The same
// facet bounds.ts's stability walk and hoist.ts's stage-C judge each state
// for themselves (SAFE_CALLS / HEADER_NEUTRAL — deliberately private
// copies, each pass's own declared law); this is the summary's own copy,
// so a callee whose body touches its parameter only through this family
// keeps its "never" answer. Every extern outside the family counts as a
// write.
// ---------------------------------------------------------------------------

const CELL_ONLY_BASES: ReadonlySet<string> = new Set([
  "rho_array_get",
  "rho_array_get8",
  "rho_array_get8f",
  "rho_array_get1",
  "rho_array_get2",
  "rho_array_set",
  "rho_array_set8",
  "rho_array_set8f",
  "rho_array_set1",
  "rho_array_set2",
  "rho_bytes_get",
  "rho_bytes_set",
  "rho_array_len",
  "rho_bytes_len",
  // String length: the same count-at-+12 read, and a string's header is
  // immutable (concat allocates fresh), so the call writes nothing through
  // its argument. No `_unchecked` spelling exists; the phantom names the
  // flatMap generates never match a real call site.
  "rho_str_len",
  // SIMD window accesses (std/simd): the same cells-only law as the scalar
  // accesses — every family's array windows, the Bytes reinterpret windows
  // and the extended loads.
  ...["f32x4", "i32x4", "f64x2", "i64x2", "i16x8"].flatMap((l) => [`rho_simd_load_${l}`, `rho_simd_store_${l}`]),
    ...["f64x2_gdd", "i64x2_gjj", "f32x4_gff", "i32x4_gii"].flatMap((l) => [`rho_simd_load_${l}`, `rho_simd_store_${l}`]),
  ...["f32x4", "i32x4", "f64x2", "i64x2", "i16x8", "i8x16"].flatMap((l) => [
    `rho_simd_bytes_load_${l}`,
    `rho_simd_bytes_store_${l}`,
  ]),
  ...["ext8x8_s", "ext8x8_u", "ext16x4_s", "ext16x4_u", "ext32x2_s", "ext32x2_u"].map((e) => `rho_simd_bytes_load_${e}`),
  // The typed scalar loads/stores over byte storage: the same cells-only
  // law (the +12/+20 reads are the whole receiver use).
  ...["i8", "u8", "i16", "u16", "i32", "u32", "i64", "f32", "f64"].flatMap((f) => [
    `rho_bytes_load_${f}`,
    `rho_bytes_store_${f}`,
  ]),
]);

/** The summary's extern rule: true when the named helper writes only
 * element cells (or reads) — never a header word, never the object's
 * identity. The suffix twins ride the same law (`_b`, `_unchecked`,
 * `_unchecked_b`), and the fixed-array helpers are cells at a static
 * length by construction. */
const cellOnlyExtern = (func: string): boolean => {
  if (CELL_ONLY_BASES.has(func)) return true;
  let stem = func;
  if (stem.endsWith("_b")) stem = stem.slice(0, -2);
  if (stem.endsWith("_unchecked")) stem = stem.slice(0, -"_unchecked".length);
  if (CELL_ONLY_BASES.has(stem)) return true;
  return parseFixArrayHelper(func) !== undefined;
};

/**
 * The retained-element-get facet, the runtime ABI's own declaration: the
 * heap-word element get returns the element RETAINED — the callee (or the
 * emitter's inline expansion) bumps the element's strong count before
 * returning it, and the caller's release drops the copy. Only the word-slot
 * spelling qualifies — the `8`/`8f`/`1` widths carry scalar elements (no
 * bump exists to save) and a non-word result never rides the window. The
 * bounds-elided names are the same sites (the range analysis renames them
 * before rc-insert runs) and the borrowed-receiver suffix composes with the
 * unchecked twin, so the facet answers all four spellings
 * (`rho_array_get`, `_b`, `_unchecked`, `_unchecked_b`). Declared here
 * beside the family's other facets so every consumer reads the one
 * declaration — the element-window elision's window opener is this fact,
 * not a pass-local name list.
 */
export const retainedElementGet = (func: string): boolean => {
  let stem = func;
  if (stem.endsWith("_b")) stem = stem.slice(0, -2);
  if (stem.endsWith("_unchecked")) stem = stem.slice(0, -"_unchecked".length);
  return stem === "rho_array_get";
};

// ---------------------------------------------------------------------------
// The test-only corruption seam. The mutation tests plant a wrong fact
// through it and the consuming gates must red (or the byte-level effect
// must name itself) — never green-with-wrong-answer. Never set outside a
// test; every query checks its hook first and the hooks are per-facet so a
// test corrupts exactly the fact it is proving load-bearing.
// ---------------------------------------------------------------------------

export const __factsCorruption: {
  /** Force `paramWrites`'s answer for every (fn, position). */
  paramWrites?: () => "never" | "maybe" | undefined;
  /** Force `paramBorrowable`'s answer for every (fn, position). */
  paramBorrowable?: () => "never" | "maybe" | undefined;
  /** Lie about every interval: the hook's answer replaces `rangeOf`'s. */
  rangeOf?: () => FactsInterval | undefined;
  /** Force `boundedByLen`'s answer for every (value, receiver). */
  boundedByLen?: () => boolean | undefined;
  /** Force `mayAlias`'s answer for every pair. */
  mayAlias?: () => boolean | undefined;
  /** Force `callFreeBetween`'s answer for every pair. */
  callFreeBetween?: () => boolean | undefined;
  /** Force `accessShape`'s answer for every (loop, receiver). */
  accessShape?: () => "contiguous" | { stride: number } | "unknown" | undefined;
} = {};

// ---------------------------------------------------------------------------
// The instruction-role enumeration (the raw layer's roles). Moved verbatim
// from the borrow pass so the facts and the windows read one law.
// ---------------------------------------------------------------------------

/** The sub-lists of one control instruction, in execution order. */
export function subListsOf(instr: IrInstr): IrInstr[][] {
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
export function allLists(fn: IrFunc): IrInstr[][] {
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

/** Whether the instruction is one the flat-window law refuses outright. */
export function isControl(instr: IrInstr): boolean {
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

/** Whether any operand of the instruction names `local` (borrow or not). */
export function mentionsLocal(instr: IrInstr, local: number): boolean {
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

/** Whether `instr` WRITES `local` (the slot's value changes). */
export function writesLocal(instr: IrInstr, local: number): boolean {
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

/**
 * Whether `instr` CONSUMES `local` — takes or releases the reference the
 * slot holds. Mirrors rc-insert's consumption sites (and the emitter's
 * slot zeroing that follows them).
 */
export function consumesLocal(instr: IrInstr, local: number): boolean {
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

/**
 * Whether EVERY mention of `local` in `instr` rides a BORROW position — a
 * position that only reads through the reference without consuming or
 * releasing it. The enumeration mirrors rc-insert's (and the verifier's)
 * use roles exactly; a missing kind here refuses a valid sandwich (cheap),
 * while a wrong one would mis-elide a real transfer (fatal). A single
 * instruction can name a temp twice (`f(t, t)`, `t.f = t`), so the answer
 * is per-instruction, not per-position.
 */
export function allMentionsAreBorrow(instr: IrInstr, local: number): boolean {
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
 * Whether `instr` mentions `param` ONLY in roles the borrowed ABI can honor:
 * borrow positions (field/payload/tag reads, storeField and dropField bases,
 * borrowed call operands), a dup bump (an owned COPY leaving for a consumer
 * — the copy's own count is what transfers, the slot keeps its reference),
 * or a borrowing loadLocal. Any consuming, writing or dropping role refuses.
 */
export function paramMentionsAreBorrow(instr: IrInstr, param: number): boolean {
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
 * Whether `instr`'s mention of `param` rides a borrow position whose INNER
 * call the borrowed ABI can actually honor: the mention law, plus the flag
 * checks — a `borrowRecv` mention needs the inner callee's own first
 * parameter borrowed, a `borrowArgs` mention needs its every heap parameter
 * borrowed. A module body's flags are read; an extern or a runtime helper is
 * trusted (the host boundary and the `_b`/`_borrow` twins borrow by
 * contract — the same trust the receiver rewrite's unconditional admission
 * already carries, narrowed to checkable bodies).
 */
export function paramMentionAbiChecked(
  instr: IrInstr,
  param: number,
  fnByName: Map<string, IrFunc>,
): boolean {
  if (!paramMentionsAreBorrow(instr, param)) return false;
  if (instr.k !== "call") return true;
  if (instr.borrowRecv === true && instr.args[0] === param) {
    const callee = fnByName.get(instr.func);
    if (callee !== undefined && callee.extern === undefined) {
      const p0 = callee.params[0];
      if (p0 === undefined || p0.borrowedRecv !== true) return false;
    }
  }
  if (instr.borrowArgs === true && instr.args.includes(param)) {
    const callee = fnByName.get(instr.func);
    if (callee !== undefined && callee.extern === undefined) {
      for (const p of callee.params) {
        if (p.heap && p.borrowedRecv !== true) return false;
      }
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// The region walk: the call-free fact's machinery, one implementation for
// the face and for the passes' declared stability questions. The FACE's
// fact fixes its own blocker (`storeThrough` — the possibly-aliasing
// store/call law above); a pass with a narrower declared effect facet (the
// vectorizer's length law, say) names its own predicate and walks the same
// machinery — no pass re-derives the region scan beside it.
// ---------------------------------------------------------------------------

/**
 * Whether NO instruction `moves` names true intervenes between `a` and `b`
 * (every path the program can take from one to the other). `a` must
 * dominate `b`'s block — a dominated pair only; any other question is open
 * and refuses. The interval: `a`'s block's suffix, then every block
 * reachable from it WITHOUT passing b's block (each scanned whole), then
 * b's block's prefix up to b. The reachable-without-b walk
 * over-approximates the interval (a block that cannot reach b does not
 * intervene but is scanned anyway) — conservative, never unsound.
 */
export function regionWalkBetween(
  form: OirFunc,
  a: OirInstr,
  b: OirInstr,
  moves: (s: OirInstr) => boolean,
): boolean {
  if (a.block === b.block) {
    // The same block: the straight stretch between the two.
    let between = false;
    for (const s of a.block.instrs) {
      if (s === a) {
        between = true;
        continue;
      }
      if (s === b) return between; // b must follow a
      if (between && moves(s)) return false;
    }
    return false;
  }
  if (!dominates(form, a.block, b.block)) {
    // Not a dominated pair: every path question is open — refuse.
    return false;
  }
  const seen = new Set<number>();
  const stack: OirBlock[] = [];
  const pushBlocks = (edges: { succ: OirBlock }[]): void => {
    for (const e of edges) {
      if (e.succ.id === b.block.id) continue; // the interval's end
      if (!seen.has(e.succ.id)) {
        seen.add(e.succ.id);
        stack.push(e.succ);
      }
    }
  };
  let pastA = false;
  for (const s of a.block.instrs) {
    if (s === a) {
      pastA = true;
      continue;
    }
    if (pastA && moves(s)) return false;
  }
  pushBlocks(termEdgesOf(a.block));
  while (stack.length > 0) {
    const block = stack.pop()!;
    for (const s of block.instrs) {
      if (moves(s)) return false;
    }
    const term = block.term;
    if (term !== null && term.k === "jump") pushBlocks([term.edge]);
    else if (term !== null && term.k === "branch") {
      if (term.shape === "switch") pushBlocks(term.edges);
      else pushBlocks([term.t, term.f]);
    }
    // return/unreachable end their path: nothing to push.
  }
  // b's block's prefix up to b.
  for (const s of b.block.instrs) {
    if (s === b) return true;
    if (moves(s)) return false;
  }
  return true;
}

/** The terminator's successor edges (return/unreachable end their path). */
function termEdgesOf(block: OirBlock): { succ: OirBlock }[] {
  const term = block.term;
  if (term === null) return [];
  if (term.k === "jump") return [term.edge];
  if (term.k === "branch") {
    if (term.shape === "switch") return term.edges;
    return [term.t, term.f];
  }
  return [];
}

// ---------------------------------------------------------------------------
// The interval algebra (rangeOf's endpoints). Symbolic linear forms over
// OIR value atoms — the same exact algebra bounds.ts states, with the atom
 // identity the substrate gives: an OIR value names one runtime number, so
// two forms cancel an atom only when both name the same value.
// ---------------------------------------------------------------------------

/** A symbolic linear form: sum(coef * atom) + const, over OIR values. */
export interface FactsForm {
  atoms: Map<OirValue, number>;
  const: number;
}

/**
 * The loop-carried induction record: the derivation behind a header
 * argument's counting-loop range, exposed so the elision proofs compose the
 * PRE-STEP cap (the values the induction holds inside the body, before the
 * latch's step) instead of rangeOf's post-step over-interval. `offset` is
 * the affine offset the condition's induction side carries (`lhs = v +
 * offset`), so the body values satisfy `v <_s bound - offset` ascending
 * strict, and the mirrors for the other three shapes.
 */
export interface FactsInduction {
  loop: OirLoop;
  /** The argument's position in the header's carried list. */
  index: number;
  /** The condition's bound side (the operand compared against). */
  bound: OirValue;
  offset: number;
  ascending: boolean;
  strict: boolean;
  /** The uniform latch step (its sign agrees with `ascending`). */
  step: number;
}

/** An interval with symbolic endpoints; `undefined` = unknown. */
export interface FactsInterval {
  lo: FactsForm;
  hi: FactsForm;
}

function fConst(v: number): FactsForm {
  return { atoms: new Map(), const: v };
}

function fAdd(a: FactsForm, b: FactsForm): FactsForm {
  const atoms = new Map(a.atoms);
  for (const [k, v] of b.atoms) {
    const nv = (atoms.get(k) ?? 0) + v;
    if (nv === 0) atoms.delete(k);
    else atoms.set(k, nv);
  }
  return { atoms, const: a.const + b.const };
}

function fNeg(a: FactsForm): FactsForm {
  const out = new Map<OirValue, number>();
  for (const [k, v] of a.atoms) out.set(k, -v);
  return { atoms: out, const: -a.const };
}

function fSub(a: FactsForm, b: FactsForm): FactsForm {
  return fAdd(a, fNeg(b));
}

function fScale(a: FactsForm, c: number): FactsForm | undefined {
  if (!Number.isInteger(c)) return undefined;
  const out = new Map<OirValue, number>();
  for (const [k, v] of a.atoms) {
    const nv = v * c;
    if (nv === 0) continue;
    if (!Number.isSafeInteger(nv)) return undefined;
    out.set(k, nv);
  }
  if (!Number.isSafeInteger(a.const * c)) return undefined;
  return { atoms: out, const: a.const * c };
}

/** The form's numeric value when it names no atom (an exact constant). */
function fNumeric(f: FactsForm): number | undefined {
  return f.atoms.size === 0 ? f.const : undefined;
}

const I32_MAX = 0x7fffffff;
const I32_MIN = -0x80000000;

// ---------------------------------------------------------------------------
// The per-function substrate: the OIR form, its loop tree and the raw
// identity bridge, computed once and cached per function object.
// ---------------------------------------------------------------------------

interface FnSubstrate {
  form: OirFunc;
  tree: LoopTree;
  /** The OIR instruction wrapping each raw — the identity bridge the MIR
   * passes cross with (the construction keeps every raw by reference). */
  byRaw: Map<IrInstr, OirInstr>;
}

/** The per-function facts the summary walks produce, cached as one record. */
interface FnParamFacts {
  /** `paramBorrowable`'s verdict per parameter position (true = never). */
  borrowable: boolean[];
  /** The ABI releases per parameter slot, for the pass's drop deletion. */
  drops: { list: IrInstr[]; at: number }[][];
}

export interface OirFacts {
  /**
   * The callee summary: "never" = the function writes nothing through the
   * parameter at `position` beyond what the consumers' own declared facets
   * already excuse — no header/length-moving through-write in its own
   * body, and no hand-off of the parameter to a callee position that may
   * write through (the fixpoint over the call graph; an unknown callee,
   * an indirect call, and every extern outside the runtime's cell-access
   * family — `cellOnlyExtern` — count as a write; a row the parameter's
   * handle reaches, heap-typed or a plain i32 temp, joins the parameter's
   * alias set).
   */
  paramWrites(fn: IrFunc, position: number): "never" | "maybe";
  /**
   * The reference summary the borrow passes read: "never" = the parameter's
   * reference never moves — every mention rides a borrow position, a dup
   * bump or the ABI's own release, with the inner-call flag checks holding.
   */
  paramBorrowable(fn: IrFunc, position: number): "never" | "maybe";
  /** The ABI's own releases of the parameter's slot (for drop deletion). */
  paramDropsOf(fn: IrFunc, position: number): { list: IrInstr[]; at: number }[];
  /**
   * The call-free region: no call and no store through a possibly-aliasing
   * reference intervenes between `a` and `b` (every path the program can
   * take from one to the other).
   */
  callFreeBetween(a: OirInstr, b: OirInstr): boolean;
  /**
   * The alias fact: false only when the two values' birth instructions are
   * both statically known allocations and they differ. Never false across
   * parameters, handles or anything whose birth the walk cannot name.
   */
  mayAlias(a: OirValue, b: OirValue): boolean;
  /** The value's interval; undefined when nothing derives it. */
  rangeOf(v: OirValue): FactsInterval | undefined;
  /**
   * The counting-loop induction record behind a header argument (the
   * derivation `rangeOf` composes its carried intervals from): undefined
   * when the value is not a stepped, condition-bounded carrier.
   */
  inductionOf(v: OirValue): FactsInduction | undefined;
  /**
   * The receiver a length-read value reads: the `rho_array_len` /
   * `rho_bytes_len` call's receiver operand, or — for a `Slice[T]` view's
   * len word — the `groupGet` of member 2's row value. A member-2 read of a
   * USER value-struct would masquerade, but it cannot fire: a tie names the
   * same value an element access reads its cells through, and no access
   * call walks a user struct's row.
   */
  lenRecvOf(v: OirValue): OirValue | undefined;
  /**
   * Whether a dominating condition proves `v < len(recv)` (or the
   * inclusive spelling against len - 1): the idom chain's conditions walk.
   */
  boundedByLen(v: OirValue, recv: OirValue): boolean;
  /** How the loop's accesses of `recv` walk the cells. */
  accessShape(loop: OirLoop, recv: OirValue): "contiguous" | { stride: number } | "unknown";
  /** The loop whose header is `header` (slice 1's tree, over the form). */
  loopOf(header: OirBlock): OirLoop | undefined;
  /** The substrate form of `fn`; undefined when the conversion bails. */
  formOf(fn: IrFunc): OirFunc | undefined;
  /** Why the face declines this function's substrate: `"substrate-cap"`
   * (the size gate answered before any construction), the construction's
   * own bail reason, or undefined when the substrate builds. The decline
   * is already cached — asking never constructs. */
  formDeclineOf(fn: IrFunc): string | undefined;
  /** The OIR instruction wrapping `raw` in `fn`'s form (the identity
   * bridge: the construction keeps every raw by reference, so a MIR
   * pass's own instruction object finds its OIR value graph directly).
   * Building the form on first ask; undefined when the conversion bails
   * or the raw is not `fn`'s. */
  oirOf(fn: IrFunc, raw: IrInstr): OirInstr | undefined;
}

/** Build the facts face over one module. `analyses` caches everything; the
 * face is cheap to construct and the facts are computed lazily per query. */
export function oirFacts(module: IrModule, analyses?: AnalysisCache): OirFacts {
  const fnByName = new Map<string, IrFunc>(module.funcs.map((f) => [f.name, f]));

  // The per-fn caches. Through the AnalysisCache when one is carried (the
  // manager invalidates after every mutating pass); a private Map otherwise
  // (the face is per-pass then, and the pass's lifetime bounds it).
  const substrates = new Map<IrFunc, FnSubstrate | undefined>();
  const paramFacts = new Map<IrFunc, FnParamFacts>();
  const blocks = new Map<OirBlock, FnSubstrate>();
  const writeStates = new Map<IrFunc, boolean[]>();
  const loopsByHeader = new Map<OirBlock, OirLoop>();
  const rawIndex = new Map<IrInstr, OirInstr>();

  const rawIndexBuilt = new Set<IrFunc>();
  const rawIndexHas = (fn: IrFunc): boolean => rawIndexBuilt.has(fn);

  /** The body's instruction count, capped early (the substrate's size
   * gate). */
  const countBodyInstrs = (fn: IrFunc): number => {
    let n = 0;
    const stack: IrInstr[][] = [fn.body];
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
  };

  const declines = new Map<IrFunc, string>();
  const cachedSubstrate = (fn: IrFunc): FnSubstrate | undefined => {
    if (analyses !== undefined) {
      return analyses.forFn(fn, "oir-facts-substrate", () => buildSubstrate(fn));
    }
    if (!substrates.has(fn)) substrates.set(fn, buildSubstrate(fn));
    return substrates.get(fn);
  };

  // The substrate's size gate: a deterministic bound, not a measured knee — the construction ran near-linear through 262144 instrs (lab/results/facts-cap-curve.json), admitting every body the pipeline lowers while keeping the walk bounded.
  const SUBSTRATE_INSTR_CAP = 131072;

  const buildSubstrate = (fn: IrFunc): FnSubstrate | undefined => {
    if (fn.extern !== undefined) return undefined;
    if (countBodyInstrs(fn) > SUBSTRATE_INSTR_CAP) {
      rawIndexBuilt.add(fn); // the cap is the answer: do not re-walk per query
      declines.set(fn, "substrate-cap");
      return undefined;
    }
    let form: OirFunc;
    try {
      form = lowerToOir(fn);
    } catch (err) {
      if (!(err instanceof OirBail)) throw err; // a real bug is never a bail
      rawIndexBuilt.add(fn);
      declines.set(fn, err.reason);
      return undefined; // the all-or-nothing bail: the facts answer undefined
    }
    const byRaw = new Map<IrInstr, OirInstr>();
    for (const b of form.blocks) {
      for (const s of b.instrs) {
        byRaw.set(s.raw, s);
        rawIndex.set(s.raw, s);
      }
    }
    const tree = loopTreeOf(form);
    for (const loop of tree.loops) loopsByHeader.set(loop.header, loop);
    const sub: FnSubstrate = { form, tree, byRaw };
    for (const b of form.blocks) blocks.set(b, sub);
    rawIndexBuilt.add(fn);
    return sub;
  };

  const cachedParamFacts = (fn: IrFunc): FnParamFacts => {
    if (analyses !== undefined) {
      return analyses.forFn(fn, "oir-facts-params", () => computeParamFacts(fn));
    }
    if (!paramFacts.has(fn)) paramFacts.set(fn, computeParamFacts(fn));
    return paramFacts.get(fn)!;
  };

  /**
   * One walk over the body's raw instruction lists classifying every
   * parameter position at once: the mention law per position, the ABI
   * releases collected for the deletion. The walk is the borrow passes'
   * scanner, computed once per function instead of once per candidate.
   */
  const computeParamFacts = (fn: IrFunc): FnParamFacts => {
    const positions = fn.params.length;
    const borrowable: boolean[] = new Array(positions).fill(true);
    const drops: { list: IrInstr[]; at: number }[][] = fn.params.map(() => []);
    const heapSlots: (number | undefined)[] = fn.params.map((p) => (p.heap ? p.index : undefined));
    for (const list of allLists(fn)) {
      for (let i = 0; i < list.length; i++) {
        const instr = list[i]!;
        if (instr.k === "drop") {
          // Every release of a parameter slot is one the owned ABI added
          // (rho spells no local drop); the passes delete them together.
          for (let pos = 0; pos < positions; pos++) {
            if (heapSlots[pos] === instr.local) drops[pos]!.push({ list, at: i });
          }
          continue;
        }
        for (let pos = 0; pos < positions; pos++) {
          if (!borrowable[pos]) continue;
          const slot = heapSlots[pos];
          if (slot === undefined) continue;
          if (mentionsLocal(instr, slot) && !paramMentionAbiChecked(instr, slot, fnByName)) {
            borrowable[pos] = false;
          }
        }
      }
    }
    return { borrowable, drops };
  };

  // -- paramWrites: the through-write fixpoint over the call graph. --------
  //
  // State per (fn, position): true = provisionally "never". One sweep
  // recomputes every function's row from its body's primitives and the
  // CURRENT states of its hand-off targets; only true-to-false flips
  // happen, so the sweep terminates. A cycle adds no through-write
  // primitive of its own, so mutual recursion stays "never" when no body
  // in the cycle writes through — the exact answer.

  const writeStateOf = (fn: IrFunc): boolean[] => {
    let state = writeStates.get(fn);
    if (state === undefined) {
      state = fn.params.map(() => true);
      writeStates.set(fn, state);
    }
    return state;
  };

  // The per-fn heap slots, memoized in a tiny map (the scan reads it per
  // instruction).
  const heapSlotCache = new Map<IrFunc, (number | undefined)[]>();
  const heapSlotsOf = (fn: IrFunc): (number | undefined)[] => {
    let slots = heapSlotCache.get(fn);
    if (slots === undefined) {
      slots = fn.params.map((p) => (p.heap ? p.index : undefined));
      heapSlotCache.set(fn, slots);
    }
    return slots;
  };

  // The per-fn body lists, memoized beside the substrate caches (the
  // through-write sweep re-walks every partially-true function once per
  // round, and the collection is a pure function of the body the face's
  // freshness contract already bounds — a face lives one pass, and the
  // manager invalidates it after every mutating pass).
  const allListsCache = new Map<IrFunc, IrInstr[][]>();
  const allListsOf = (fn: IrFunc): IrInstr[][] => {
    let lists = allListsCache.get(fn);
    if (lists === undefined) {
      lists = allLists(fn);
      allListsCache.set(fn, lists);
    }
    return lists;
  };

  // The per-fn alias closure, memoized for the same contract the list
  // cache rides: the chase is flow-insensitive and reads only the body,
  // never a write state, so one computation per function per face is the
  // exact answer the per-round recomputation spelled.
  const aliasCache = new Map<IrFunc, Set<number>[]>();
  const aliasSetsOf = (fn: IrFunc): Set<number>[] => {
    let aliasSets = aliasCache.get(fn);
    if (aliasSets !== undefined) return aliasSets;
    // The alias closure per position: the parameter's handle reaches fresh
    // rows and every row a handle-defining op fills from an aliasing row
    // carries the handle too — the reference moves (`storeLocal`, a
    // declare-with-init), the plain copies (`loadLocal` — the read EVERY
    // builtin call lowers its receiver through, borrowed or not — and
    // rc-insert's `dup`). The row's own heapness plays no part: a plain
    // i32 temp the receiver read fills holds the same word a heap row
    // would, and a closure that skipped the non-heap rows once converged
    // whole summaries to "never" over bodies that pop/push through the
    // parameter — the bounds-time face answered the wrong fact and the
    // stability walk renamed a loop past a shrinking callee
    // (oir-mutation.test.ts's finding pin guards the cure). The chase is
    // flow-insensitive — a row EVER assigned from an alias stays in the
    // set — the conservative direction is always sound.
    const paramSlots = heapSlotsOf(fn);
    aliasSets = paramSlots.map((s) => (s !== undefined ? new Set([s]) : new Set()));
    if (aliasSets.some((s) => s.size > 0)) {
      const bodies = fn.extern === undefined ? allListsOf(fn) : [];
      for (;;) {
        let grew = false;
        for (const list of bodies) {
          for (const instr of list) {
            let src: number | undefined;
            let dst: number | undefined;
            if (instr.k === "storeLocal" || instr.k === "loadLocal" || instr.k === "dup") {
              src = instr.src;
              dst = instr.dst;
            } else if (instr.k === "declareLocal" && instr.init !== undefined) {
              src = instr.init;
              dst = instr.local;
            }
            if (src === undefined || dst === undefined) continue;
            for (let pos = 0; pos < aliasSets.length; pos++) {
              if (aliasSets[pos]!.has(src) && !aliasSets[pos]!.has(dst)) {
                aliasSets[pos]!.add(dst);
                grew = true;
              }
            }
          }
        }
        if (!grew) break;
      }
    }
    aliasCache.set(fn, aliasSets);
    return aliasSets;
  };

  const throughWriteScan = (fn: IrFunc, state: boolean[]): boolean => {
    // Returns whether any position flipped false during this scan.
    let flipped = false;
    const refuse = (pos: number): void => {
      if (state[pos]) {
        state[pos] = false;
        flipped = true;
      }
    };
    const aliasSets = aliasSetsOf(fn);
    // Every refusal path answers through an alias-set membership: a
    // function whose every set is empty (no heap parameters) can never
    // flip, so its body walk is a no-op this scan skips.
    let anyAlias = false;
    for (const s of aliasSets) {
      if (s.size > 0) {
        anyAlias = true;
        break;
      }
    }
    if (!anyAlias) return false;
    const bodies = fn.extern === undefined ? allListsOf(fn) : [];
    for (const list of bodies) {
      for (const instr of list) {
        switch (instr.k) {
          case "storeField":
          case "dropField": {
            // A store (or destructive release) THROUGH the base: the
            // object the parameter names mutates.
            for (let pos = 0; pos < aliasSets.length; pos++) {
              if (aliasSets[pos]!.has(instr.local)) refuse(pos);
            }
            break;
          }
          case "call": {
            if (instr.args === undefined) break;
            const callee = fnByName.get(instr.func);
            for (let a = 0; a < instr.args.length; a++) {
              const slot = instr.args[a]!;
              for (let pos = 0; pos < aliasSets.length; pos++) {
                if (!aliasSets[pos]!.has(slot)) continue;
                if (callee !== undefined && callee.extern === undefined) {
                  if (!writeStateOf(callee)[a]) {
                    refuse(pos); // the callee may write through its parameter
                  }
                } else {
                  // No IrFunc callee: an emit-plan builtin (the runtime's
                  // own helpers carry no declaration at the OIR stages) or
                  // an unknown callback. The declared facets decide: the
                  // cell-access family touches cells and reads the length
                  // word — never the header, never the identity; every
                  // other extern, and any name the facets do not cover,
                  // counts as a write. Without the exemption the closure's
                  // receiver rows would flip every read-only callee to
                  // "maybe" wholesale.
                  if (!cellOnlyExtern(instr.func)) refuse(pos);
                }
              }
            }
            break;
          }
          case "callIndirect": {
            // The target's ABI is not statically known: a write. The set
            // walks directly — a spread per instruction per position was
            // pure young-gen garbage on callIndirect-heavy bodies.
            for (let pos = 0; pos < aliasSets.length; pos++) {
              let hit = false;
              for (const slot of aliasSets[pos]!) {
                if (instr.args.includes(slot)) {
                  hit = true;
                  break;
                }
              }
              if (hit) refuse(pos);
            }
            break;
          }
          default:
            break;
        }
      }
    }
    return flipped;
  };

  let writesFixed = false;
  const paramWritesFixed = (): void => {
    // Iterate to the fixpoint once: any flip re-queues the whole sweep (the
    // module's call graph is small; the sweep is linear in its size). A row
    // already false can never flip again (refuse fires on a true row only),
    // and a function without heap parameters has empty alias sets, so a
    // converged or heap-less function leaves the sweep — the rounds after
    // the first walk only the functions that can still move.
    if (writesFixed) return;
    for (;;) {
      let changed = false;
      for (const fn of module.funcs) {
        if (fn.extern !== undefined) continue;
        const state = writeStateOf(fn);
        if (!state.includes(true)) continue;
        if (!heapSlotsOf(fn).some((s) => s !== undefined)) continue;
        if (throughWriteScan(fn, state)) changed = true;
      }
      if (!changed) break;
    }
    writesFixed = true;
  };

  // -- rangeOf: the OIR-form interval derivation. --------------------------

  const rangeOfValue = (sub: FnSubstrate, v: OirValue, depth: number): FactsInterval | undefined => {
    if (depth > 8) return undefined;
    if (v.kind === "undef") return undefined;
    if (v.kind === "instr") {
      const def = v.instr;
      if (def === undefined) return undefined;
      const raw = def.raw;
      if (raw.k === "const") {
        if (raw.wasm !== "i32" && raw.wasm !== "i64") return undefined;
        const n = Number(raw.value);
        if (!Number.isSafeInteger(n) || n < I32_MIN || n > I32_MAX) return undefined;
        const c = fConst(n);
        return { lo: c, hi: c };
      }
      if (raw.k === "loadLocal" || raw.k === "dup") {
        // Plumbing: the value IS the source's (the operand layer holds it).
        const src = def.operands[0];
        return src !== undefined ? rangeOfValue(sub, src, depth + 1) : undefined;
      }
      if (raw.k === "binop" && !v.heap && (raw.wasm === "i32" || raw.wasm === "i64")) {
        const a = def.operands[0];
        const b = def.operands[1];
        if (a === undefined || b === undefined) return undefined;
        const ia = rangeOfValue(sub, a, depth + 1);
        const ib = rangeOfValue(sub, b, depth + 1);
        if (ia === undefined || ib === undefined) return undefined;
        switch (raw.op) {
          case "add":
            return { lo: fAdd(ia.lo, ib.lo), hi: fAdd(ia.hi, ib.hi) };
          case "sub":
            return { lo: fSub(ia.lo, ib.hi), hi: fSub(ia.hi, ib.lo) };
          case "mul": {
            // Multiplication by an exact constant only: one side's
            // interval must be a single number.
            const ca = fNumeric(ia.lo) !== undefined && ia.lo.const === ia.hi.const ? ia.lo.const : undefined;
            const cb = fNumeric(ib.lo) !== undefined && ib.lo.const === ib.hi.const ? ib.lo.const : undefined;
            if (ca !== undefined) {
              const lo = fScale(ib.lo, ca);
              const hi = fScale(ib.hi, ca);
              if (lo === undefined || hi === undefined) return undefined;
              return ca >= 0 ? { lo, hi } : { lo: hi, hi: lo };
            }
            if (cb !== undefined) {
              const lo = fScale(ia.lo, cb);
              const hi = fScale(ia.hi, cb);
              if (lo === undefined || hi === undefined) return undefined;
              return cb >= 0 ? { lo, hi } : { lo: hi, hi: lo };
            }
            return undefined;
          }
          default:
            return undefined;
        }
      }
      return undefined;
    }
    // A block argument: the loop-carried derivation (the inductions).
    if (v.kind === "param") return rangeOfCarried(sub, v, depth);
    return undefined;
  };

  /** The value's affine form over the carried value `v`: coef * v + offset.
   * The loop rewrites spell their conditions and steps through temp rows
   * (the group counter `i + 4`), so both the condition side and the latch
   * hand-off chase the affine form instead of demanding operand identity.
   * Coefficients other than 1 refuse (the interval algebra declines a
   * division). */
  const affineOf = (sub: FnSubstrate, x: OirValue, v: OirValue, depth: number): { coef: number; offset: number } | undefined => {
    if (depth > 8) return undefined;
    if (x === v) return { coef: 1, offset: 0 };
    if (x.kind !== "instr" || x.instr === undefined) return undefined;
    const raw = x.instr.raw;
    if (raw.k === "loadLocal" || raw.k === "dup") {
      const src = x.instr.operands[0];
      return src !== undefined ? affineOf(sub, src, v, depth + 1) : undefined;
    }
    if (raw.k === "binop" && !x.heap && (raw.wasm === "i32" || raw.wasm === "i64")) {
      const a = x.instr.operands[0];
      const b = x.instr.operands[1];
      if (a === undefined || b === undefined) return undefined;
      const fa = affineOf(sub, a, v, depth + 1);
      const fb = affineOf(sub, b, v, depth + 1);
      if (raw.op === "add") {
        if (fa !== undefined && fb !== undefined) return { coef: fa.coef + fb.coef, offset: fa.offset + fb.offset };
        if (fa !== undefined) {
          const k = numericValue(sub, b, depth + 1);
          return k !== undefined ? { coef: fa.coef, offset: fa.offset + k } : undefined;
        }
        if (fb !== undefined) {
          const k = numericValue(sub, a, depth + 1);
          return k !== undefined ? { coef: fb.coef, offset: fb.offset + k } : undefined;
        }
        return undefined;
      }
      if (raw.op === "sub") {
        if (fa !== undefined && fb !== undefined) return { coef: fa.coef - fb.coef, offset: fa.offset - fb.offset };
        if (fa !== undefined) {
          const k = numericValue(sub, b, depth + 1);
          return k !== undefined ? { coef: fa.coef, offset: fa.offset - k } : undefined;
        }
        return undefined;
      }
      if (raw.op === "mul") {
        if (fa !== undefined && fb !== undefined) return undefined;
        const side = fa !== undefined ? fa : fb;
        const other = fa !== undefined ? b : a;
        const k = numericValue(sub, other, depth + 1);
        if (side === undefined || k === undefined) return undefined;
        return { coef: side.coef * k, offset: side.offset * k };
      }
    }
    return undefined;
  };

  /** The counting-loop induction record: the condition bounds the carried
   * value (directly or through the rewrites' affine spelling, coefficient 1
   * only) and every latch hands the same step. The shape detection
   * `rangeOfCarried` composes its interval from, exposed once so the
   * elision proofs read the PRE-STEP cap instead of re-deriving the loop
   * shape per site. */
  const inductionRecordOf = (sub: FnSubstrate, v: OirValue, depth: number): FactsInduction | undefined => {
    // The depth bound is the mutual recursion's only terminator: the
    // affine chase below can reach a value whose interval derivation
    // re-enters this very record (numericValue -> rangeOfValue ->
    // rangeOfCarried -> here), and every lap must budget less than the
    // last. Depth 0 is the face's own ask; the carried-interval
    // derivation re-enters at its own depth.
    if (depth > 8) return undefined;
    const loop = sub.tree.loopOf(v.block);
    if (loop === undefined) return undefined;
    const term = loop.branch.term;
    if (term === null || term.k !== "branch" || term.shape !== "while") return undefined;
    const condDef = term.cond.kind === "instr" ? term.cond.instr : undefined;
    if (condDef === undefined || condDef.raw.k !== "binop") return undefined;
    const cmp = condDef.raw;
    if (cmp.wasm !== "i32" && cmp.wasm !== "i64") return undefined;
    if (cmp.op !== "lt" && cmp.op !== "le" && cmp.op !== "gt" && cmp.op !== "ge") return undefined;
    const lhs = condDef.operands[0];
    const rhs = condDef.operands[1];
    if (lhs === undefined || rhs === undefined) return undefined;
    // The induction side: the carried value, directly or through the
    // rewrites' affine spelling (coefficient 1 only).
    const lhsAffine = affineOf(sub, lhs, v, depth);
    const rhsAffine = affineOf(sub, rhs, v, depth);
    let ascending: boolean;
    let bound: OirValue;
    let offset = 0;
    if (lhsAffine !== undefined && lhsAffine.coef === 1) {
      ascending = cmp.op === "lt" || cmp.op === "le";
      bound = rhs;
      offset = lhsAffine.offset;
    } else if (rhsAffine !== undefined && rhsAffine.coef === 1) {
      ascending = cmp.op === "gt" || cmp.op === "ge";
      bound = lhs;
      offset = rhsAffine.offset;
    } else {
      return undefined;
    }
    // The step: every latch's hand-off for this value must spell the same
    // `v = v + s` — directly, or through the affine chase (the group
    // counter's hand-off composes temps the same way).
    const idx = loop.header.params.indexOf(v);
    if (idx < 0) return undefined;
    let step: number | undefined;
    for (const latch of loop.latchEdges) {
      const arg = latch.args[idx];
      if (arg === undefined) return undefined;
      const aff = affineOf(sub, arg, v, depth);
      if (aff === undefined || aff.coef !== 1) return undefined;
      const s = aff.offset;
      if (s === 0) return undefined;
      if (!ascending && s > 0) return undefined;
      if (ascending && s < 0) return undefined;
      if (step !== undefined && step !== s) return undefined;
      step = s;
    }
    if (step === undefined) return undefined;
    return { loop, index: idx, bound, offset, ascending, strict: cmp.op === "lt" || cmp.op === "gt", step };
  };

  /** The loop-carried value's interval: the condition bounds it, the latch
   * steps it, the enter edge seeds it — the counting-loop derivation over
   * the substrate's own structure, for both condition spellings (the
   * operand layer's identity makes the loads invisible either way) and for
   * the loop rewrites' affine spellings (the group counter's guard). */
  const rangeOfCarried = (sub: FnSubstrate, v: OirValue, depth: number): FactsInterval | undefined => {
    const rec = inductionRecordOf(sub, v, depth);
    if (rec === undefined) return undefined;
    const { loop, index: idx, bound, offset, ascending, strict, step } = rec;
    const enterArg = loop.enterEdge.args[idx];
    if (enterArg === undefined) return undefined;
    const seed = rangeOfValue(sub, enterArg, depth + 1);
    if (seed === undefined) return undefined;
    const boundRange = rangeOfValue(sub, bound, depth + 1);
    // The interval. Ascending: the seed's low end bounds every value (the
    // step never crosses it) and the condition's bound caps the high end,
    // one step past it for the body's post-step sites; the condition's own
    // affine offset shifts the cap (the guard compares v + c). Descending
    // mirrors: the seed caps the top, the bound's low end floors the
    // bottom, one step below it post-step. Where the bound's range is
    // unknown the i32 limits stand in — a sound over-approximation, never
    // a false violation.
    const capStep = fConst(Math.abs(step));
    const offForm = fConst(offset);
    if (ascending) {
      const rawCap = boundRange !== undefined
        ? strict
          ? fSub(boundRange.hi, fConst(1))
          : boundRange.hi
        : fConst(I32_MAX);
      const cap = offset !== 0 ? fSub(rawCap, offForm) : rawCap;
      return { lo: seed.lo, hi: fAdd(cap, capStep) };
    }
    const rawFloor = boundRange !== undefined
      ? strict
        ? fAdd(boundRange.lo, fConst(1))
        : boundRange.lo
      : fConst(I32_MIN);
    const floor = offset !== 0 ? fSub(rawFloor, offForm) : rawFloor;
    return { lo: fSub(floor, capStep), hi: seed.hi };
  };

  /** The exact numeric value of a constant-producing value. */
  const numericValue = (sub: FnSubstrate, v: OirValue, depth: number): number | undefined => {
    const iv = rangeOfValue(sub, v, depth);
    if (iv === undefined) return undefined;
    return fNumeric(iv.lo) !== undefined && iv.lo.const === iv.hi.const ? iv.lo.const : undefined;
  };

  // -- boundedByLen: the dominating-condition length relations. ------------

  const lenOfValue = (sub: FnSubstrate, v: OirValue): OirValue | undefined => {
    // The length read of `recv`: the rho_array_len / rho_bytes_len call
    // whose receiver operand is `recv` by identity — under any of the
    // runtime's borrowed-twin suffixes the insert phase renames onto it
    // (`_b`, `_borrow`).
    if (v.kind !== "instr") return undefined;
    const def = v.instr;
    if (def === undefined) return undefined;
    if (def.raw.k === "call") {
      let name = def.raw.func;
      if (name.endsWith("_borrow")) name = name.slice(0, -"_borrow".length);
      if (name.endsWith("_b")) name = name.slice(0, -"_b".length);
      if (name !== "rho_array_len" && name !== "rho_bytes_len") return undefined;
      return def.operands[0];
    }
    // A `Slice[T]` view's len word: the `groupGet` of member 2 over the
    // view's three-word row. A member-2 read of a user value-struct
    // masquerades here, but a tie built on it cannot fire: the tie names
    // the same value an element access walks its cells through, and no
    // access call reads a user struct's row.
    if (def.raw.k === "groupGet" && def.raw.member === 2 && def.raw.wasm === "i32") {
      return def.operands[0];
    }
    return undefined;
  };

  const boundedByLenOf = (sub: FnSubstrate, v: OirValue, recv: OirValue): boolean => {
    // The conditions governing a use of `v`: the loop header's OWN
    // condition when v.block is one (the condition governs every body
    // block the accesses live in — the header's own instruction list is
    // the condition's machinery, so no access reads there), then the
    // strict dominator chain's conditions.
    const candidates: OirBlock[] = [];
    const ownLoop = sub.tree.loopOf(v.block);
    if (ownLoop !== undefined) candidates.push(v.block);
    let cur: OirBlock | undefined = sub.form.idom.get(v.block.id);
    let guard = 0;
    while (cur !== undefined && guard++ < 4096) {
      candidates.push(cur);
      if (cur === sub.form.entry) break;
      cur = sub.form.idom.get(cur.id);
    }
    for (const block of candidates) {
      const term = block.term;
      if (term === null || term.k !== "branch") continue;
      const condDef = term.cond.kind === "instr" ? term.cond.instr : undefined;
      if (condDef === undefined || condDef.raw.k !== "binop") continue;
      const cmp = condDef.raw;
      const lhs = condDef.operands[0];
      const rhs = condDef.operands[1];
      if (lhs === undefined || rhs === undefined) continue;
      // v < len(recv) / v <= len(recv) - 1, either operand order.
      const vSide = lhs === v ? rhs : rhs === v ? lhs : undefined;
      if (vSide === undefined) continue;
      const op = lhs === v ? cmp.op : flipCmp(cmp.op);
      const lenRecv = lenOfValue(sub, vSide);
      if (lenRecv === recv && (op === "lt" || op === "le")) return true;
      // v <= len(recv) - 1: the bound side is a sub of the length.
      if (op === "le" && vSide.kind === "instr") {
        const boundDef = vSide.instr;
        if (boundDef !== undefined && boundDef.raw.k === "binop" && boundDef.raw.op === "sub") {
          const lenVal = boundDef.operands[0];
          const one = boundDef.operands[1];
          if (
            lenVal !== undefined &&
            one !== undefined &&
            lenOfValue(sub, lenVal) === recv &&
            numericValue(sub, one, 0) === 1
          ) {
            return true;
          }
        }
      }
    }
    return false;
  };

  const flipCmp = (op: string): string =>
    op === "lt" ? "gt" : op === "gt" ? "lt" : op === "le" ? "ge" : op === "ge" ? "le" : op;

  // -- mayAlias: the birth chase. ------------------------------------------

  /** The value's birth: a statically known allocation instruction, or
   * undefined when the value's root is a parameter, a call result or
   * anything the walk cannot name. */
  const birthOf = (sub: FnSubstrate, v: OirValue, depth: number): OirInstr | undefined => {
    if (depth > 16) return undefined;
    if (v.kind === "param") return undefined; // never "never" across params
    if (v.kind === "undef") return undefined;
    const def = v.instr;
    if (def === undefined) return undefined;
    switch (def.raw.k) {
      case "allocStruct":
      case "allocEnum":
      case "allocClosure":
      case "allocDyn":
      case "enumInit":
      case "groupInit":
        return def; // a unique birth: the allocation itself
      case "loadLocal":
      case "dup": {
        // Plumbing: chase the source value.
        const src = def.operands[0];
        return src !== undefined ? birthOf(sub, src, depth + 1) : undefined;
      }
      default:
        return undefined; // a call result, a field read, arithmetic: unknown
    }
  };

  const mayAliasOf = (sub: FnSubstrate, a: OirValue, b: OirValue): boolean => {
    const ba = birthOf(sub, a, 0);
    if (ba === undefined) return true;
    const bb = birthOf(sub, b, 0);
    if (bb === undefined) return true;
    return ba === bb;
  };

  // -- accessShape: the loop's cell walk over one receiver. ----------------

  const accessShapeOf = (sub: FnSubstrate, loop: OirLoop, recv: OirValue): "contiguous" | { stride: number } | "unknown" => {
    // The loop body frame's blocks: the body chain plus every nested
    // construct's chains — the tree's membership set over the blocks.
    const frame = sub.tree.bodyFrameSets.find(([l]) => l === loop);
    if (frame === undefined) return "unknown";
    const blockById = new Map(sub.form.blocks.map((b) => [b.id, b] as const));
    let stride: number | undefined;
    for (const id of frame[1]) {
      const block = blockById.get(id);
      if (block === undefined) continue;
      for (const s of block.instrs) {
        if (s.raw.k !== "call" || s.raw.args === undefined || s.raw.args.length < 2) continue;
        if (!isElementAccess(s.raw.func)) continue;
        if (s.operands[0] !== recv) continue;
        const index = s.operands[1];
        if (index === undefined) return "unknown";
        const coef = linearCoefOf(sub, loop, index, 0);
        if (coef === undefined) return "unknown";
        const s2 = coef;
        if (stride === undefined) stride = s2;
        else if (stride !== s2) return "unknown";
      }
    }
    if (stride === undefined) return "unknown";
    return stride === 1 ? "contiguous" : { stride };
  };

  const isElementAccess = (func: string): boolean =>
    func.startsWith("rho_array_get") ||
    func.startsWith("rho_array_set") ||
    func.startsWith("rho_bytes_get") ||
    func.startsWith("rho_bytes_set");

  /** The index's coefficient on the loop's inductions: the linear chase
   * `index = c * ind + rest` over one induction (the single-induction law
   * the contiguity fact states; a multi-induction index answers unknown).
   * An exact constant rides as coefficient 0. */
  const linearCoefOf = (sub: FnSubstrate, loop: OirLoop, v: OirValue, depth: number): number | undefined => {
    if (depth > 8) return undefined;
    if (numericValue(sub, v, depth) !== undefined) return 0; // an exact constant
    if (v.kind === "param") {
      // The loop's own carried value: coefficient 1 when this is the
      // induction (a stepped value), undefined for other carriers (the
      // accumulator's coefficient is not the cell walk).
      const step = inductionStepOf(sub, loop, v);
      return step === undefined ? undefined : 1;
    }
    if (v.kind !== "instr") return undefined;
    const def = v.instr;
    if (def === undefined) return undefined;
    const raw = def.raw;
    if (raw.k === "loadLocal" || raw.k === "dup") {
      const src = def.operands[0];
      return src !== undefined ? linearCoefOf(sub, loop, src, depth + 1) : undefined;
    }
    if (raw.k === "binop" && (raw.wasm === "i32" || raw.wasm === "i64")) {
      const a = def.operands[0];
      const b = def.operands[1];
      if (a === undefined || b === undefined) return undefined;
      if (raw.op === "add" || raw.op === "sub") {
        const ca = linearCoefOf(sub, loop, a, depth + 1);
        const cb = linearCoefOf(sub, loop, b, depth + 1);
        // An unknown side could carry the induction: refuse.
        if (ca === undefined || cb === undefined) return undefined;
        return raw.op === "add" ? ca + cb : ca - cb;
      }
      if (raw.op === "mul") {
        const ca = linearCoefOf(sub, loop, a, depth + 1);
        const cb = linearCoefOf(sub, loop, b, depth + 1);
        if (ca === undefined || cb === undefined) return undefined;
        if (ca !== 0 && cb !== 0) return undefined; // ind * ind: not linear
        const constSide = ca === 0 ? a : b;
        const k = numericValue(sub, constSide, depth + 1);
        if (k === undefined) return undefined;
        return (ca !== 0 ? ca : cb) * k;
      }
    }
    return undefined;
  };

  /** The induction's step (+/-c) when `v` is the loop's stepped carrier. */
  const inductionStepOf = (sub: FnSubstrate, loop: OirLoop, v: OirValue): number | undefined => {
    const idx = loop.header.params.indexOf(v);
    if (idx < 0) return undefined;
    let step: number | undefined;
    for (const latch of loop.latchEdges) {
      const arg = latch.args[idx];
      if (arg === undefined) return undefined;
      const def = arg.kind === "instr" ? arg.instr : undefined;
      if (def === undefined || def.raw.k !== "binop") return undefined;
      const bin = def.raw;
      if (bin.op !== "add" && bin.op !== "sub") return undefined;
      const other = def.operands[0] === v ? def.operands[1] : def.operands[1] === v ? def.operands[0] : undefined;
      if (other === undefined) return undefined;
      // A fresh budget: the operand is a plain binop arm, not the carried
      // value, so this ask cannot re-enter the record (the cycle's guard
      // lives in the record itself).
      const c = numericValue(sub, other, 0);
      if (c === undefined) return undefined;
      const s = bin.op === "add" ? c : -c;
      if (step !== undefined && step !== s) return undefined;
      step = s;
    }
    return step;
  };

  // -- callFreeBetween: the region walk. -----------------------------------

  const callFreeBetweenOf = (sub: FnSubstrate, a: OirInstr, b: OirInstr): boolean => {
    const storeThrough = (s: OirInstr): boolean => {
      // A call of any kind, a field store, a destructive field release, a
      // group member write: everything that may reach the receiver through
      // an alias the walk cannot name.
      if (s.raw.k === "call" || s.raw.k === "callIndirect") return true;
      if (s.raw.k === "storeField" || s.raw.k === "dropField") return true;
      if (s.raw.k === "groupSet") return true;
      return false;
    };
    return regionWalkBetween(sub.form, a, b, storeThrough);
  };

  // -- the face. -----------------------------------------------------------

  const corruption = __factsCorruption;

  const face: OirFacts = {
    paramWrites(fn, position) {
      const planted = corruption.paramWrites?.();
      if (planted !== undefined) return planted;
      if (fn.extern !== undefined) return "maybe";
      if (position >= fn.params.length) return "maybe";
      if (!fn.params[position]!.heap) return "never"; // a scalar param's row is never written through
      paramWritesFixed();
      return writeStateOf(fn)[position] ? "never" : "maybe";
    },
    paramBorrowable(fn, position) {
      const planted = corruption.paramBorrowable?.();
      if (planted !== undefined) return planted;
      if (position >= fn.params.length) return "maybe";
      return cachedParamFacts(fn).borrowable[position] ? "never" : "maybe";
    },
    paramDropsOf(fn, position) {
      if (position >= fn.params.length) return [];
      return cachedParamFacts(fn).drops[position]!;
    },
    callFreeBetween(a, b) {
      const planted = corruption.callFreeBetween?.();
      if (planted !== undefined) return planted;
      const sub = blocks.get(a.block);
      if (sub === undefined || blocks.get(b.block) !== sub) return false;
      return callFreeBetweenOf(sub, a, b);
    },
    mayAlias(a, b) {
      const planted = corruption.mayAlias?.();
      if (planted !== undefined) return planted;
      const sub = blocks.get(a.block);
      if (sub === undefined || blocks.get(b.block) !== sub) return true;
      return mayAliasOf(sub, a, b);
    },
    rangeOf(v) {
      const planted = corruption.rangeOf?.();
      if (planted !== undefined) return planted;
      const sub = blocks.get(v.block);
      if (sub === undefined) return undefined;
      return rangeOfValue(sub, v, 0);
    },
    inductionOf(v) {
      const sub = blocks.get(v.block);
      if (sub === undefined) return undefined;
      return inductionRecordOf(sub, v, 0);
    },
    lenRecvOf(v) {
      const sub = blocks.get(v.block);
      if (sub === undefined) return undefined;
      return lenOfValue(sub, v);
    },
    boundedByLen(v, recv) {
      const planted = corruption.boundedByLen?.();
      if (planted !== undefined) return planted;
      const sub = blocks.get(v.block);
      if (sub === undefined || blocks.get(recv.block) !== sub) return false;
      return boundedByLenOf(sub, v, recv);
    },
    accessShape(loop, recv) {
      const planted = corruption.accessShape?.();
      if (planted !== undefined) return planted;
      const sub = blocks.get(loop.header);
      if (sub === undefined) return "unknown";
      return accessShapeOf(sub, loop, recv);
    },
    loopOf(header) {
      return loopsByHeader.get(header);
    },
    formOf(fn) {
      return cachedSubstrate(fn)?.form;
    },
    formDeclineOf(fn) {
      if (cachedSubstrate(fn) !== undefined) return undefined;
      return declines.get(fn);
    },
    oirOf(fn, raw) {
      // Build the substrate on first ask: the raw index fills lazily.
      if (!rawIndexHas(fn)) cachedSubstrate(fn);
      return rawIndex.get(raw);
    },
  };
  return face;
}
