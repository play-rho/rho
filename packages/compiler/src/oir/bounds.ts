/**
 * Bounds and range elision over the structured-SSA form — the
 * pipeline's only bounds step
 * (spec/internals/optimization-ir.md, decision 4, step 3). The range facts are the facts layer's (`facts.ts`), computed
 * once per function behind the one query interface; this pass CONSUMES
 * them — it never re-derives a callee summary, an alias answer or a
 * length relation from the lowerer's spelling, and it adds no fifth copy
 * of a summary (the four `rcborrow` summaries and the legacy pass's
 * per-shape rescans are replaced by these queries, not kept beside them).
 *
 * The driver follows the step-2 law (`oir/constprop.ts`): per function,
 * the facts face's own substrate (the value identity the queries answer
 * by) -> analyze and rewrite on the form -> `legalizeOir`, the legalized
 * body spliced back in place of the original; a function whose conversion
 * bails KEEPS ITS ORIGINAL BODY and the pass skips it, the bail reason
 * counted in the result's census fields. There is no second bounds pass —
 * the fallback retirement removed the legacy treatment; the substrate is
 * the only optimizer.
 *
 * The proofs, per access site:
 *
 * - **The whole-window counting proof** (route A): every enclosing loop
 *   whose induction contributes to the site's index (an affine chase over
 *   the value graph — the strides) bounds that induction by the length of
 *   the SAME receiver (`facts.lenRecvOf` on the loop condition's bound
 *   side — the `rho_array_len`/`rho_bytes_len` call, or a slice view's
 *   member-2 len word), and the length is stable across the window: no
 *   call whose arguments may alias the receiver writes through its
 *   parameter (`facts.paramWrites`, an unknown callee counting as a
 *   write), no indirect call, no slice-row reassignment — the stretch
 *   starting at the length read's own instruction (whatever ran before
 *   the snapshot cannot move the length after it). The gate is the
 *   symbolic composition: the index low end numeric >= 0, the high end
 *   `1*len + c` with `c <= -width`. An ASCENDING contributor steps
 *   exactly +1 — the wrap-headroom refuse law: a skipped step's
 *   post-step value can reach bound - 1 + step, which wraps for a
 *   symbolic bound, so the check stays. A DESCENDING contributor
 *   mirrors: the condition floors the walk (numeric only, the latch's
 *   own subtraction wrap-guarded) and the seed caps it, carrying the
 *   receiver's own length word (`j = a.len() - 1; while 0 <= j`). The
 *   post-step law falls out of the value graph: a site the step has
 *   redefined the carrier before reads the STEP's value (`i + 1`), whose
 *   composed ends cross the interval — the gate refuses it, so the check
 *   stays exactly where the legacy pass's pre-step gate kept it.
 * - **The one-time loop prelude** (route B — the per-element tax): a
 *   loop whose bound the analysis cannot tie to a length gains
 *   `t = recv.len(); if t <_s bound { trap }` before the loop, proving
 *   every bare-counter access in range, and the per-element checks
 *   rename away. The window class the chain prices is the STRIDED GRID:
 *   `base*scale + (c + counter)*stride` with numeric `stride >= 1` — the
 *   bare counter and the compound `base + counter` are its degenerate
 *   members — where the base is a loop-invariant value (its def outside
 *   the loop's condition region and body frame) and the receiver's
 *   accesses sit at consecutive grid positions 0..C in execution order.
 *   The loop's own range is the loop tree's: a nonnegative
 *   CONSTANT seed `s` rides beside the bound (`for i in s..n`, the
 *   `let mut i = s; while i < n` spelling — the equivalent range the
 *   induction law states), and the chain then names `max(s, len)` as the
 *   first out-of-range index. The trap preserves the EXACT
 *   first-trapping-site law: when the bound exceeds a receiver's length,
 *   the checked spelling runs the in-range iterations — all invisible
 *   (the qualifying body holds nothing but element accesses, length
 *   reads and scalar arithmetic: no other call, no brk, no return, no
 *   continue, no conditional access, the step exactly +1) — and traps at
 *   the FIRST out-of-range access, whose record for a bare counter
 *   seeded at 0 is `(kind 1, len, len, that access's span, 0, 0)` (seed
 *   `s`: the index word is `max(s, len)`). The prelude spells that
 *   record: one receiver gets one compare and one trap (a positive seed
 *   spells the two-compare decision, seed-vs-length then the bound); two
 *   receivers get the min-length decision chain the checked spelling's
 *   execution order implies (the smaller length traps first, a tie
 *   breaks to the body-first access, every record naming its own
 *   receiver's length word and span — a slice's word rides the member-2
 *   `groupGet`, an array's the `rho_array_len` call); a positive seed
 *   with two receivers refuses (the maxima's ordering is a decision tree
 *   the chain does not spell — the checks stay). **The mixed window**:
 *   the loop's own condition may tie ANOTHER receiver's length
 *   (`i < a.len()` — the zip shape; a constant distance below the len
 *   word included) — the tie governs the tied receiver's sites through
 *   route A, and the chain spells the OTHER receivers' checks once
 *   against it, the condition-region length re-read spelled as one
 *   fresh read of the same receiver (sound under the stability walk the
 *   tie itself runs). The first out-of-range access is still the smaller
 *   length at its own site, and the chain names exactly that.
 * - **The dominating-condition proof** (route C): outside any contributing
 *   induction, a dominating `if index < len(recv)` condition (the same
 *   query `facts.boundedByLen` answers) plus a numeric nonnegative low
 *   end and the same stability walk over the condition-to-site stretch.
 * - **The static-length proof** (fixed arrays): the `rho_fix_*_safe`
 *   helpers' length is a constant argument; the gate compares the index
 *   interval against it and drops `_safe`. No stability question — the
 *   length cannot change.
 *
 * The corruption seam (`__factsCorruption`) is this pass's mutation
 * surface: a planted narrow `rangeOf` (a fact claiming more than the
 * derivation proves) trips the seed cross-check and every elision
 * refuses; a planted `mayAlias` false flows through the stability walk
 * and the prelude fires where the true facts refuse — both observable at
 * the gates the mutation tests drive, never green-with-wrong-answer.
 *
 * Everything lands in shapes rc-insert already sees: the renames are the
 * `_unchecked` twins it borrows, the slice deletions remove a check
 * group whose every value is dead, the prelude spells
 * `call`/`binop`/`const`/`if` — the balance verifier re-checks the
 * legalized bodies like any pass's output.
 */

import { IrModule, TRAP_KIND_INDEX_OOB, type IrFunc, type IrInstr, type IrLocal } from "../ir.js";
import { userFnNamesOf, type AnalysisCache } from "../analyses.js";
import { parseFixArrayHelper, parseUnboxedArrayHelper } from "../grouparray.js";
import type { OirBlock, OirEdge, OirFunc, OirInstr, OirValue } from "./form.js";
import { legalizeOir } from "./legalize.js";
import { INLINE_LOCALS_CEILING, declaredSlotsOfRows } from "../inline.js";
import { loopTreeOf } from "./looptree.js";
import type { OirLoop } from "./looptree.js";
import { oirFacts } from "./facts.js";
import type { FactsInduction, OirFacts } from "./facts.js";
import { I32_TYPE } from "../lower/shared.js";

/**
 * The pass's debug-dump knob (`RHO_BOUNDS_DUMP`), read through a guarded
 * `globalThis` property: the compiler rides the site's browser bundle,
 * where no `process` global exists, and this pass runs in every compile —
 * a bare `process.env` read here would throw on every page compile and
 * kill the browser face whole (the same realm law the legalizer's repair
 * knobs and the incremental layer's env reads live by; a Node host's
 * environment answers unchanged). When set, the pass prints one
 * `[bounds-dump]` line per decision to stderr: which proof route an
 * access site took (access-chain, route-chain), the window it priced
 * (scale, stride), the checks it composed, and which guard groups it
 * deleted (spec-delete, group-delete) — the pass's own reasoning, which
 * no IR dump shows.
 */
function boundsEnvValue(name: string): string | undefined {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return proc?.env?.[name];
}

/** One dump line's checks projection: the record shape the decision dumps
 * spell (receiver, bound word, base, composed scale/stride, spans, width). */
function formatChecksDump(checks: PreludeCheck[]): string {
  return checks
    .map(
      (c) =>
        `{recv:${c.recvSlot},bound:${c.boundConst ?? "s" + c.boundSlot},base:${c.baseSlot === undefined ? "-" : c.baseSlot},scale:${c.scale},stride:${c.stride},spans:${JSON.stringify(c.spans)},w:${c.width}}`,
    )
    .join(",");
}

/** The pass's tally: the rewrite counts plus the conversion split. */
export interface OirBoundsResult {
  /** Element-access calls renamed to their `_unchecked` twins. */
  renamed: number;
  /** Slice check groups deleted (the view's own inline check run). */
  sliceChecksDeleted: number;
  /** Fixed-array `_safe` helpers dropped to their unchecked twins. */
  fixChecksDropped: number;
  /** Loop preludes inserted (the one-time bound proof). */
  preludes: number;
  /** Functions converted and rewritten on the OIR form. */
  oirFuncs: number;
  /** Functions whose conversion declined (the original body kept whole). */
  bailedFuncs: number;
  /** The per-reason bail tally (the census law: every reason names itself). */
  bailReasons: Record<string, number>;
}

/* ------------------------------------------------------------------ */
/* The access-surface classification (names, widths, rename targets)   */
/* ------------------------------------------------------------------ */

/** Strip the rc/bounds twins' suffixes (`_b`, then `_unchecked`). */
function baseNameSuffix(func: string): string {
  let base = func;
  if (base.endsWith("_b")) base = base.slice(0, -2);
  if (base.endsWith("_unchecked")) base = base.slice(0, -"_unchecked".length);
  return base;
}

/** The spelled rename: the `_unchecked` tag rides before the borrowed
 * suffix — the names the emitter's borrowed-variant tables carry. */
function renameUnchecked(func: string): string {
  const borrowed = func.endsWith("_b");
  const stem = borrowed ? func.slice(0, -2) : func;
  return `${stem}_unchecked${borrowed ? "_b" : ""}`;
}

/** Drop the fixed-array helper's `_safe` tag (keep the borrowed suffix). */
function dropSafeName(func: string): string {
  const borrowed = func.endsWith("_b");
  const stem = borrowed ? func.slice(0, -2) : func;
  const safe = stem.endsWith("_safe");
  const base = safe ? stem.slice(0, -"_safe".length) : stem;
  return `${base}${borrowed ? "_b" : ""}`;
}

const PLAIN_ACCESSES: ReadonlySet<string> = new Set([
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
]);

const SIMD_WINDOWS: ReadonlySet<string> = new Set(
  [
    ...["f32x4", "i32x4", "f64x2", "i64x2", "i16x8"].flatMap((l) => [`rho_simd_load_${l}`, `rho_simd_store_${l}`]),
    // The group-element windows (the complex rows' carriers): the suffix
    // IS the two-scalar group layout (grouparray.ts's window law).
    ...["f64x2_gdd", "i64x2_gjj", "f32x4_gff", "i32x4_gii"].flatMap((l) => [`rho_simd_load_${l}`, `rho_simd_store_${l}`]),
    ...["f32x4", "i32x4", "f64x2", "i64x2", "i16x8", "i8x16"].flatMap((l) => [
      `rho_simd_bytes_load_${l}`,
      `rho_simd_bytes_store_${l}`,
    ]),
    ...["ext8x8_s", "ext8x8_u", "ext16x4_s", "ext16x4_u", "ext32x2_s", "ext32x2_u"].map((e) => `rho_simd_bytes_load_${e}`),
  ],
);

const SCALAR_MEM_HELPERS: ReadonlySet<string> = new Set(
  ["i8", "u8", "i16", "u16", "i32", "u32", "i64", "f32", "f64"].flatMap((f) => [`rho_bytes_load_${f}`, `rho_bytes_store_${f}`]),
);

/** The access width of a typed scalar helper, in bytes (undefined = not one). */
function scalarMemWidth(func: string): number | undefined {
  const base = baseNameSuffix(func);
  if (!SCALAR_MEM_HELPERS.has(base)) return undefined;
  switch (base.slice(base.lastIndexOf("_") + 1)) {
    case "i8":
    case "u8":
      return 1;
    case "i16":
    case "u16":
      return 2;
    case "i32":
    case "u32":
    case "f32":
      return 4;
    default:
      return 8; // i64, f64
  }
}

/** The bounds window of a SIMD access, in the length's own units. */
function simdWindowWidth(func: string): number | undefined {
  const scalar = scalarMemWidth(func);
  if (scalar !== undefined) return scalar;
  const base = baseNameSuffix(func);
  if (!SIMD_WINDOWS.has(base)) return undefined;
  if (base.includes("_ext")) return 8;
  if (base.includes("bytes_")) return 16;
  // The group-element windows: the suffix's own width — one element per
  // window at the wide families' 16-byte stride, two per window at the
  // narrow families' 8-byte stride.
  if (base.endsWith("_gdd") || base.endsWith("_gjj")) return 1;
  if (base.endsWith("_gff") || base.endsWith("_gii")) return 2;
  if (base.includes("f64x2") || base.includes("i64x2")) return 2;
  return base.includes("i16x8") ? 8 : 4;
}

/** Builtin reads that never change a collection's length: the element
 * accesses (checked or unchecked — writes touch cells, never the length
 * word), the length reads themselves, the windows and the fixed-array
 * helpers. The stability walk excludes exactly these; every other call is
 * judged by the callee summary. */
const SAFE_CALLS: ReadonlySet<string> = new Set([
  ...PLAIN_ACCESSES,
  ...SIMD_WINDOWS,
  ...SCALAR_MEM_HELPERS,
  "rho_array_len",
  "rho_bytes_len",
]);

/** The collection constructors (the fill twins included): each CREATES the
 * collection whose length it writes, so it cannot move an existing
 * receiver's length across a window — the receiver's own length word is
 * the creation's output, and no call re-runs a def. */
const isCreationCall = (func: string): boolean =>
  func.startsWith("rho_array_new") ||
  func.startsWith("rho_bytes_new") ||
  func.startsWith("rho_array_fill_val") ||
  func.startsWith("__rho_array_fill_new") ||
  func.startsWith("__rho_bytes_fill_new");

/** One access site's classification (a rename-able element access). */
interface AccessSite {
  instr: OirInstr;
  recv: OirValue;
  index: OirValue;
  /** The bounds window past the index's last cell (1 for a scalar access). */
  width: number;
  kind: "plain" | "window" | "unboxed" | "fixSafe";
}

function classifyAccess(instr: OirInstr): AccessSite | undefined {
  const raw = instr.raw;
  if (raw.k !== "call") return undefined;
  const func = raw.func;
  if (func.includes("_unchecked")) return undefined; // already elided (or a slice read)
  const fix = parseFixArrayHelper(func);
  if (fix !== undefined && fix.safe && fix.kind === "get" && instr.operands.length >= 4) {
    // (base, off, idx, len, stride): the length is the static constant.
    return { instr, recv: instr.operands[0]!, index: instr.operands[2]!, width: 1, kind: "fixSafe" };
  }
  const base = baseNameSuffix(func);
  let kind: AccessSite["kind"];
  let width = 1;
  if (PLAIN_ACCESSES.has(base)) {
    kind = "plain";
  } else if (parseUnboxedArrayHelper(func) !== undefined) {
    kind = "unboxed";
  } else {
    const w = simdWindowWidth(func);
    if (w !== undefined) {
      kind = "window";
      width = w;
    } else {
      return undefined;
    }
  }
  const recv = instr.operands[0];
  const index = instr.operands[1];
  if (recv === undefined || index === undefined) return undefined;
  return { instr, recv, index, width, kind };
}

/* ------------------------------------------------------------------ */
/* The symbolic form algebra (the index chase's endpoints)             */
/* ------------------------------------------------------------------ */

interface Form {
  atoms: Map<OirValue, number>;
  const: number;
}

function formConst(v: number): Form {
  return { atoms: new Map(), const: v };
}

function formAdd(a: Form, b: Form): Form {
  const atoms = new Map(a.atoms);
  for (const [k, v] of b.atoms) {
    const nv = (atoms.get(k) ?? 0) + v;
    if (nv === 0) atoms.delete(k);
    else atoms.set(k, nv);
  }
  return { atoms, const: a.const + b.const };
}

function formNeg(a: Form): Form {
  const out = new Map<OirValue, number>();
  for (const [k, v] of a.atoms) out.set(k, -v);
  return { atoms: out, const: -a.const };
}

function formScale(a: Form, c: number): Form | undefined {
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

function formNumeric(f: Form): number | undefined {
  return f.atoms.size === 0 ? f.const : undefined;
}

const I32_MIN = -0x80000000;
const I32_MAX = 0x7fffffff;

/* ------------------------------------------------------------------ */
/* The pass                                                            */
/* ------------------------------------------------------------------ */

export function oirBoundsElision(
  module: IrModule,
  analyses?: AnalysisCache,
  preludesEnabled = true,
  seedPreludesEnabled = true,
): OirBoundsResult {
  const result: OirBoundsResult = {
    renamed: 0,
    sliceChecksDeleted: 0,
    fixChecksDropped: 0,
    preludes: 0,
    oirFuncs: 0,
    bailedFuncs: 0,
    bailReasons: {},
  };
  // A user function sharing a helper's name would make a rename redirect
  // the call into user code; such a module simply keeps its checks (the
  // elision's own guard).
  const userFns = userFnNamesOf(module, analyses);
  // The facts face: the ONE query interface. Built once; the substrates
  // cache per function through the analysis cache.
  const facts = oirFacts(module, analyses);
  const fnByName = new Map<string, IrFunc>(module.funcs.map((f) => [f.name, f]));

  for (const fn of module.funcs) {
    if (fn.extern !== undefined) continue; // no body to walk
    // The substrate rides the face: the facts queries answer by value
    // identity against the face's own form, so the analysis and the
    // rewrites walk THAT form (a second lowerToOir would build a private
    // copy whose values the face cannot see). A function the face
    // declines keeps its original body and the pass skips it — the
    // reason names itself (the construction's bail, or the substrate's
    // size cap).
    const form = facts.formOf(fn);
    if (form === undefined) {
      // The face declined this function and has CACHED the reason: above
      // the substrate's size cap, or the construction's own bail. Asking
      // the face never constructs — a `lowerToOir` probe here would build
      // exactly the form the cap exists to refuse, and the construction
      // is quadratic in the legalized body (facts.ts's cap comment).
      const reason = facts.formDeclineOf(fn) ?? "substrate-cap";
      result.bailReasons[reason] = (result.bailReasons[reason] ?? 0) + 1;
      result.bailedFuncs++;
      continue;
    }
    const preludes = analyzeAndRewrite(form, fn, facts, fnByName, userFns, result, preludesEnabled, seedPreludesEnabled);
    const leg = legalizeOir(fn, form);
    // The adoption gate (the constprop adoption's own law): the legalized
    // table replaces the function's own wholesale, and its declared slot
    // count scales with the body's SSA values — above the inliner's
    // ceiling the emitted function would refuse at instantiate. The
    // adoption declines with a named reason and the function keeps its
    // original body; the constructed form is discarded untouched.
    if (declaredSlotsOfRows(leg.locals) > INLINE_LOCALS_CEILING) {
      result.bailReasons["substrate-locals-ceiling"] =
        (result.bailReasons["substrate-locals-ceiling"] ?? 0) + 1;
      result.bailedFuncs++;
      continue;
    }
    fn.body = leg.body;
    fn.locals = leg.locals;
    result.preludes += insertPreludes(fn, preludes);
    result.oirFuncs++;
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* The per-function analysis and rewrites                              */
/* ------------------------------------------------------------------ */

/** One matched slice check group: the branch whose condition is
 * `or(lt(idx, 0), ge(idx, lenWord))` and whose true arm is the kind-1
 * `__rho_trap`. Deleting it removes the view access's whole check; the
 * read helper the lowering spells beside it is already unchecked. */
interface SliceGroupMatch {
  branchBlock: OirBlock;
  thenEdge: OirEdge;
  elseEdge: OirEdge;
  join: OirBlock;
  condDef: OirInstr;
  geDef: OirInstr;
  ltDef: OirInstr;
  lenGet: OirInstr;
  idx: OirValue;
  lenWord: OirValue;
  /** The high side's distance below the len word: 1 for `ge(idx, len)`
   * (the window's last valid index is len - 1), K for `gt(idx, len - K)`
   * (the method surface's K-unit window — loadI8 spells 1, loadI16 2).
   * The access fails exactly when `idx >_s lenWord - highDist`. */
  highDist: number;
  /** The view row the len word reads (the groupGet's source value). */
  row: OirValue;
}

function matchSliceGroup(branchBlock: OirBlock): SliceGroupMatch | undefined {
  const t = branchBlock.term;
  if (t === null || t.k !== "branch" || t.shape !== "if") return undefined;
  const condDef = t.cond.kind === "instr" ? t.cond.instr : undefined;
  if (condDef === undefined || condDef.raw.k !== "binop" || condDef.raw.op !== "or") return undefined;
  const orL = condDef.operands[0];
  const orR = condDef.operands[1];
  if (orL === undefined || orR === undefined) return undefined;
  // The high side names the group in one of two spellings: `ge(idx,
  // lenWord)` (the indexed access's ladder) or `gt(idx, lenWord - 1)`
  // (the method surface's loadI8/storeI8 ladder — the same predicate with
  // the len word riding the subtraction's own operand, the distance the
  // exact constant 1). The other side is the negative-index compare
  // (`lt(idx, 0)`, possibly GVN-shared).
  let high: OirInstr | undefined;
  let lt: OirInstr | undefined;
  for (const side of [orL, orR]) {
    const def = side.kind === "instr" ? side.instr : undefined;
    if (def === undefined || def.raw.k !== "binop") continue;
    if (def.raw.op === "ge" || def.raw.op === "gt") high = def;
    else if (def.raw.op === "lt") lt = def;
  }
  if (high === undefined || lt === undefined) return undefined;
  const highRaw = high.raw;
  if (highRaw.k !== "binop") return undefined;
  let lenWord: OirValue | undefined;
  let idx: OirValue | undefined;
  let highDist = 1;
  if (highRaw.op === "ge") {
    idx = high.operands[0];
    lenWord = high.operands[1];
  } else {
    idx = high.operands[0];
    const sub = high.operands[1];
    if (sub === undefined || sub.kind !== "instr" || sub.instr === undefined) return undefined;
    const subRaw = sub.instr.raw;
    if (subRaw.k !== "binop" || subRaw.op !== "sub") return undefined;
    const dist = sub.instr.operands[1];
    if (dist === undefined || dist.kind !== "instr" || dist.instr === undefined || dist.instr.raw.k !== "const") return undefined;
    const k = Number(dist.instr.raw.value);
    if (!Number.isSafeInteger(k) || k < 1) return undefined;
    highDist = k;
    lenWord = sub.instr.operands[0];
  }
  if (lenWord === undefined || idx === undefined) return undefined;
  const lenDef = lenWord.kind === "instr" ? lenWord.instr : undefined;
  if (lenDef === undefined || lenDef.raw.k !== "groupGet" || lenDef.raw.member !== 2) return undefined;
  const row = lenDef.operands[0];
  if (row === undefined) return undefined;
  if (lt.operands[0] !== idx) return undefined;
  const ltRhs = lt.operands[1];
  if (ltRhs === undefined || ltRhs.kind !== "instr" || ltRhs.instr === undefined) return undefined;
  if (ltRhs.instr.raw.k !== "const" || Number(ltRhs.instr.raw.value) !== 0) return undefined;
  // The true arm: the kind-1 trap naming (idx, lenWord, span, 0, 0).
  if (t.thenChain.length !== 1) return undefined;
  const thenBlock = t.thenChain[0]!;
  if (thenBlock.instrs.length !== 1) return undefined;
  const trap = thenBlock.instrs[0]!;
  if (trap.raw.k !== "call" || trap.raw.func !== "__rho_trap") return undefined;
  const args = trap.operands;
  if (args.length !== 6) return undefined;
  if (args[1] !== idx || args[2] !== lenWord) return undefined;
  const kindArg = args[0]!;
  if (kindArg.kind !== "instr" || kindArg.instr === undefined || kindArg.instr.raw.k !== "const") return undefined;
  if (Number(kindArg.instr.raw.value) !== TRAP_KIND_INDEX_OOB) return undefined;
  const termThen = thenBlock.term;
  if (termThen === null || termThen.k !== "unreachable") return undefined;
  // The false arm: one empty block falling to a parameter-less join.
  if (t.elseChain.length !== 1) return undefined;
  const elseBlock = t.elseChain[0]!;
  if (elseBlock.instrs.length !== 0) return undefined;
  const elseTerm = elseBlock.term;
  if (elseTerm === null || elseTerm.k !== "jump" || elseTerm.edge.flow !== "fall") return undefined;
  const join = elseTerm.edge.succ;
  if (join.params.length !== 0) return undefined;
  const thenEdge = t.t;
  if (thenEdge.succ !== thenBlock) return undefined;
  return { branchBlock, thenEdge, elseEdge: elseTerm.edge, join, condDef, geDef: high, ltDef: lt, lenGet: lenDef, idx, lenWord, highDist, row };
}

function analyzeAndRewrite(
  oir: OirFunc,
  fn: IrFunc,
  facts: OirFacts,
  fnByName: Map<string, IrFunc>,
  userFns: Set<string>,
  result: OirBoundsResult,
  preludesEnabled = true,
  seedPreludesEnabled = true,
): PreludeSpec[] {
  const tree = loopTreeOf(oir);
  const preludes = new Map<number, PreludeSpec>();
  // The legalized body's while nodes, keyed by their condition slot — the
  // splice-point law's match key (the prelude's own spec key).
  const mirWhileByCond = new Map<number, IrInstr>();
  {
    const stack: IrInstr[][] = [fn.body];
    while (stack.length > 0) {
      const list = stack.pop()!;
      for (const ins of list) {
        if (ins.k === "while") {
          mirWhileByCond.set(ins.cond, ins);
          stack.push(ins.condInstrs, ins.body);
        } else if (ins.k === "if") {
          stack.push(ins.then, ins.else);
        } else if (ins.k === "switch") {
          for (const c of ins.cases) stack.push(c.body);
          stack.push(ins.fallback);
        } else if (ins.k === "blockScope") {
          stack.push(ins.body);
        }
      }
    }
  }

  // The per-loop records, computed lazily once.
  const inductionByLoop = new Map<OirLoop, FactsInduction | undefined>();
  const loopsByBlock = new Map<number, OirLoop[]>(); // block id -> enclosing loops, innermost first
  for (const [loop, ids] of tree.bodyFrameSets) {
    for (const id of ids) {
      const list = loopsByBlock.get(id);
      if (list === undefined) loopsByBlock.set(id, [loop]);
      else list.push(loop);
    }
  }
  // The headers: a header argument's home is the loop's own header (the
  // inductions live there), which no body frame lists — the loop itself is
  // the innermost enclosing loop of its header, ahead of any enclosing
  // frame's entry.
  for (const loop of tree.loops) {
    const list = loopsByBlock.get(loop.header.id);
    if (list === undefined) loopsByBlock.set(loop.header.id, [loop]);
    else list.unshift(loop);
  }

  const inductionOfLoop = (loop: OirLoop): FactsInduction | undefined => {
    if (inductionByLoop.has(loop)) return inductionByLoop.get(loop);
    let rec: FactsInduction | undefined;
    for (const p of loop.header.params) {
      // The face's record carries its OWN tree's loop object (the face
      // builds its substrate per function), so the identity comparison is
      // by header block — stable across the two tree instances — and the
      // param scan is bound to THIS loop's params anyway.
      const r = facts.inductionOf(p);
      if (r !== undefined && r.loop.header === loop.header) {
        rec = r;
        break;
      }
    }
    inductionByLoop.set(loop, rec);
    return rec;
  };

  // -- the stability walk --------------------------------------------------
  // Can any instruction between the length read(s) and the accesses change
  // a tracked receiver's length (through any alias)? The blocks: every
  // enclosing loop's condition region and body frame (the loop's own exit
  // excluded — it runs after its accesses), plus the reachability slice
  // between a snapshot length's block and the sink.

  const stabilityCache = new Map<string, boolean>();

  // The body-frame sets by loop: the tree carries them as a size-sorted
  // array (the homing walks' nesting proxy); the stability reads them per
  // enclosing loop, where a linear find over the array would read
  // O(loops) per query and O(loops^2) across a many-loop form.
  const bodyFrameByLoop = new Map<OirLoop, Set<number>>(tree.bodyFrameSets);
  // The predecessor table, built lazily once per pass run (the straight
  // stretch's backward walk reads it per query; rebuilding it per query
  // scanned every block and read O(blocks) into every site's verdict).
  let predsBySucc: Map<number, OirBlock[]> | undefined = undefined;

  const trackedMayAlias = (a: OirValue, trackedValues: OirValue[]): boolean => {
    for (const t of trackedValues) {
      if (a === t) return true;
      if (facts.mayAlias(a, t)) return true;
    }
    return false;
  };

  const lengthStable = (
    enclosing: OirLoop[],
    trackedValues: OirValue[],
    rowSlots: Set<number>,
    lenDefBlock: OirBlock | undefined,
    lenDefInstr: OirInstr | undefined,
    sink: OirBlock,
  ): boolean => {
    const key = `${enclosing.map((l) => l.header.id).join(",")}|${trackedValues.map((v) => v.id).join(",")}|${[...rowSlots].join(",")}|${lenDefBlock?.id ?? "-"}|${lenDefInstr?.dst ?? "-"}|${sink.id}`;
    const hit = stabilityCache.get(key);
    if (hit !== undefined) return hit;
    const verdict = computeStability(enclosing, trackedValues, rowSlots, lenDefBlock, lenDefInstr, sink);
    stabilityCache.set(key, verdict);
    return verdict;
  };

  const succBlocks = (b: OirBlock): OirBlock[] => {
    const t = b.term;
    if (t === null) return [];
    if (t.k === "jump") return [t.edge.succ];
    if (t.k === "branch") return t.shape === "switch" ? t.edges.map((e) => e.succ) : [t.t.succ, t.f.succ];
    return [];
  };

  const computeStability = (
    enclosing: OirLoop[],
    trackedValues: OirValue[],
    rowSlots: Set<number>,
    lenDefBlock: OirBlock | undefined,
    lenDefInstr: OirInstr | undefined,
    sink: OirBlock,
  ): boolean => {
    const blockIds = new Set<number>();
    for (const loop of enclosing) {
      for (const b of loop.condChain) blockIds.add(b.id);
      const frame = bodyFrameByLoop.get(loop);
      if (frame !== undefined) {
        for (const id of frame) {
          // The loop's own exit runs after its accesses (a nested loop's
          // exit stays in: it runs inside the enclosing iteration).
          if (id === loop.exit.id) continue;
          blockIds.add(id);
        }
      }
    }
    if (lenDefBlock !== undefined && lenDefBlock !== sink) {
      // The straight stretch's over-approximation: blocks reachable from
      // the def's block that can still reach the sink.
      const forward = new Set<number>([lenDefBlock.id]);
      const fStack = [lenDefBlock];
      while (fStack.length > 0) {
        for (const s of succBlocks(fStack.pop()!)) {
          if (!forward.has(s.id)) {
            forward.add(s.id);
            fStack.push(s);
          }
        }
      }
      if (predsBySucc === undefined) {
        predsBySucc = new Map<number, OirBlock[]>();
        for (const b of oir.blocks) {
          for (const s of succBlocks(b)) {
            const list = predsBySucc.get(s.id);
            if (list === undefined) predsBySucc.set(s.id, [b]);
            else list.push(b);
          }
        }
      }
      const predsOf = predsBySucc;
      const backward = new Set<number>([sink.id]);
      const bStack = [sink];
      while (bStack.length > 0) {
        for (const p of predsOf.get(bStack.pop()!.id) ?? []) {
          if (!backward.has(p.id)) {
            backward.add(p.id);
            bStack.push(p);
          }
        }
      }
      for (const id of forward) if (backward.has(id)) blockIds.add(id);
    }
    // The per-instruction mutation law: an element access or a length read
    // never changes a length; every other call is judged by the callee
    // summary at every argument position whose value may alias a tracked
    // receiver; an indirect call with such an argument refuses; a slice
    // row's reassignment refuses. The length read's own block scans from
    // the read onward: whatever ran before the snapshot cannot move the
    // length after it — that prefix is exactly what the snapshot exists to
    // skip (the build calls before `let n = a.len()`), so it never joins
    // the stretch. Every other block in the stretch scans whole.
    for (const id of blockIds) {
      const block = oir.blocks[id]!;
      const start =
        lenDefInstr !== undefined && id === lenDefBlock?.id
          ? block.instrs.indexOf(lenDefInstr) + 1
          : 0;
      for (let i = start; i < block.instrs.length; i++) {
        const s = block.instrs[i]!;
        if (s.dead) continue;
        const raw = s.raw;
        if (raw.k === "call") {
          if (SAFE_CALLS.has(baseNameSuffix(raw.func)) || parseFixArrayHelper(raw.func) !== undefined) continue;
          if (isCreationCall(raw.func)) continue;
          const callee = fnByName.get(raw.func);
          for (let p = 0; p < s.operands.length; p++) {
            const arg = s.operands[p]!;
            if (!arg.heap) continue;
            if (trackedMayAlias(arg, trackedValues)) {
              if (callee === undefined) {
                return false; // an unknown callee counts as a write
              }
              if (facts.paramWrites(callee, p) !== "never") {
                return false;
              }
            }
          }
          continue;
        }
        if (raw.k === "callIndirect") {
          for (const arg of s.operands) {
            if (arg.heap && trackedMayAlias(arg, trackedValues)) return false;
          }
          continue;
        }
        if (raw.k === "storeLocal" || (raw.k === "declareLocal" && raw.init !== undefined)) {
          // A tracked row's REBIND refuses (the view's words would change
          // under the window); the row's own defining write — the binding's
          // declaration — is the value's birth, not a mutation of it.
          if (rowSlots.has(s.dst!.slot) && !trackedValues.includes(s.dst!)) {
            return false;
          }
        }
      }
    }
    return true;
  };

  // -- the index chase -----------------------------------------------------

  /**
   * The index as a linear form over the enclosing loops' inductions plus
   * residual values (whose `facts.rangeOf` supplies the interval). An
   * atom that is neither a constant, a chaseable op nor an enclosing
   * loop's induction refuses — except a residual VALUE, kept for the
   * range query.
   */
  const chaseIndex = (v: OirValue, depth: number): Form | undefined => {
    if (depth > 8) return undefined;
    if (v.kind === "instr") {
      const def = v.instr;
      if (def === undefined) return undefined;
      const raw = def.raw;
      if (raw.k === "const" && (raw.wasm === "i32" || raw.wasm === "i64")) {
        const n = Number(raw.value);
        if (!Number.isSafeInteger(n) || n < I32_MIN || n > I32_MAX) return undefined;
        return formConst(n);
      }
      if (raw.k === "loadLocal" || raw.k === "dup") {
        const src = def.operands[0];
        return src !== undefined ? chaseIndex(src, depth + 1) : undefined;
      }
      if (raw.k === "binop" && !v.heap && (raw.wasm === "i32" || raw.wasm === "i64")) {
        const a = def.operands[0];
        const b = def.operands[1];
        if (a === undefined || b === undefined) return undefined;
        const fa = chaseIndex(a, depth + 1);
        const fb = chaseIndex(b, depth + 1);
        if (fa === undefined || fb === undefined) return undefined;
        switch (raw.op) {
          case "add":
            return formAdd(fa, fb);
          case "sub":
            return formAdd(fa, formNeg(fb));
          case "mul": {
            const ca = formNumeric(fa);
            const cb = formNumeric(fb);
            if (ca !== undefined) return formScale(fb, ca);
            if (cb !== undefined) return formScale(fa, cb);
            return undefined;
          }
          default:
            return undefined;
        }
      }
    }
    if (v.kind === "param") {
      // A carried value: an atom only when it is an enclosing loop's
      // induction (an accumulator's interval is not the cell walk).
      const innermost = loopsByBlock.get(v.block.id)?.[0];
      if (innermost === undefined) return undefined;
      const rec = inductionOfLoop(innermost);
      if (rec === undefined) return undefined;
      const param = innermost.header.params[rec.index]!;
      if (param !== v) return undefined;
      return { atoms: new Map([[v, 1]]), const: 0 };
    }
    if (v.kind === "undef") return undefined;
    // A residual atom: the value itself with coefficient 1; the range
    // query names its interval.
    return { atoms: new Map([[v, 1]]), const: 0 };
  };

  /** `facts.rangeOf`'s answer (the hookable derivation) as forms. */
  const rangeForm = (v: OirValue): { lo: Form; hi: Form } | undefined => {
    const iv = facts.rangeOf(v);
    if (iv === undefined) return undefined;
    return { lo: iv.lo, hi: iv.hi };
  };

  /** Chase scalar plumbing to the value's root (the def whose slot the
   * legalized body stores the number in; a parameter keeps its slot). A
   * group-row copy (a slice binding's per-access read) chases the same
   * way — the copy's loadLocal materialized verbatim. */
  const rootValue = (v: OirValue): OirValue => {
    let cur = v;
    for (let d = 0; d < 8; d++) {
      if (cur.kind !== "instr" || cur.instr === undefined) return cur;
      const raw = cur.instr.raw;
      if ((raw.k === "loadLocal" || raw.k === "dup") && cur.instr.operands[0] !== undefined) {
        cur = cur.instr.operands[0]!;
        continue;
      }
      return cur;
    }
    return cur;
  };

  /**
   * The strided-grid window one access rides: the index composes as
   * `base * scale + (c + counter) * stride` with `scale`, `stride`, `c`
   * numeric — `stride >= 1` (the walk ascends), `c >= 0` the access's
   * grid position in stride units (the gemm row's column quad rides the
   * positions 0..C of one grid; the i16 packed walk's `(aRow + p) * 2`
   * rides scale 2). The bare counter (`"bare"`) and the plain compound
   * window (`base + counter` — scale 1, stride 1, c 0) are the degenerate
   * members; every spelled record the chain prices is exact on the whole
   * class. A stride that is not a numeric positive constant refuses — a
   * parameter-borne stride composes through the facts layer's parameter
   * value regions (`paramValueRegionOf`: the caller's literals reach the
   * callee's entry as an exact number, and the if-join spellings resolve
   * through the regions' dead-branch law — the composed facts the
   * callee-guard-summary family landed), and a stride the call graph
   * cannot range keeps the per-element check (the decline is lawful; the
   * inequality-shaped guard regions — mixExtent's `ld >= 0` accepting
   * `ld == 0` — prove no stride, exactly as the survey named).
   */
  interface GridWin {
    base: OirValue;
    scale: number;
    stride: number;
    c: number;
  }

  /** The partial index composition: `base * scale + off + counter *
   * stride`, with `base === undefined` naming no base term (scale 0) and
   * `stride === 0` naming no counter term. `off` rides VALUE units; the
   * grid position `c = off / stride` must come out an exact nonnegative
   * integer at the assembly (the off-grid offsets' first-trap orderings
   * co-fail — the chain refuses them). */
  interface WindowTerm {
    base: OirValue | undefined;
    scale: number;
    stride: number;
    off: number;
  }

  const addTerms = (ta: WindowTerm, tb: WindowTerm): WindowTerm | undefined => {
    const stride = ta.stride + tb.stride;
    const off = ta.off + tb.off;
    if (ta.base === undefined && tb.base === undefined) return { base: undefined, scale: 0, stride, off };
    if (ta.base === undefined) return { base: tb.base, scale: tb.scale, stride, off };
    if (tb.base === undefined) return { base: ta.base, scale: ta.scale, stride, off };
    if (ta.base !== tb.base || ta.scale !== tb.scale) return undefined;
    return { base: ta.base, scale: ta.scale, stride, off };
  };

  const isConstTerm = (t: WindowTerm): number | undefined =>
    t.base === undefined && t.stride === 0 ? t.off : undefined;

  /** The whole value as a base candidate — no recursion into its def (the
   * value identity the invariance check judges). */
  const baseCandidateOf = (v: OirValue): WindowTerm | undefined => {
    if (v.kind === "undef") return undefined;
    if (v.kind === "instr" && v.instr !== undefined && v.instr.raw.k === "const") return undefined;
    return { base: rootValue(v), scale: 1, stride: 0, off: 0 };
  };

  // -- the composed regions' stride facts -----------------------------------
  //
  // The facts layer's parameter value regions close the named decline: a
  // parameter whose composed entry region pins one exact number IS that
  // number (the caller's literals compose across the call graph), and an
  // if-join of strides resolves through its live edges when the regions
  // prove the dead branch impossible. Both facts feed parseWindowTerm
  // below; a parameter the call graph cannot range keeps today's decline.

  /** The function-parameter position a param-def value names, when it
   * does (the entry block's pre-seeded rows; a reassigned row's later
   * reads are different values, so the identity needs no walk). */
  const fnParamPosOf = (v: OirValue): number | undefined => {
    if (v.kind !== "instr" || v.instr !== undefined) return undefined;
    if (v.block !== oir.entry) return undefined;
    for (let i = 0; i < fn.params.length; i++) {
      if (fn.params[i]!.index === v.slot) return i;
    }
    return undefined;
  };

  /** The parameter's exact numeric entry value, when the composed region
   * pins one. */
  const exactRegionConstOf = (v: OirValue): number | undefined => {
    const pos = fnParamPosOf(v);
    if (pos === undefined) return undefined;
    const iv = facts.paramValueRegionOf(fn, pos);

    if (iv === undefined) return undefined;
    if (iv.lo.atoms.size !== 0 || iv.hi.atoms.size !== 0) return undefined;
    if (iv.lo.const !== iv.hi.const) return undefined;
    const n = iv.lo.const;
    if (!Number.isSafeInteger(n) || n < I32_MIN || n > I32_MAX) return undefined;
    return n;
  };

  /** An exact numeric leaf for the region verdicts: a constant, the
   * arithmetic the chase composes, or a region-pinned parameter. */
  const exactNumericOf = (v: OirValue, depth: number): number | undefined => {
    if (depth > 8) return undefined;
    const rc = exactRegionConstOf(v);
    if (rc !== undefined) return rc;
    if (v.kind !== "instr" || v.instr === undefined) return undefined;
    const raw = v.instr.raw;
    if (raw.k === "const" && (raw.wasm === "i32" || raw.wasm === "i64")) {
      const n = Number(raw.value);
      return Number.isSafeInteger(n) && n >= I32_MIN && n <= I32_MAX ? n : undefined;
    }
    if (raw.k === "binop" && !v.heap && (raw.wasm === "i32" || raw.wasm === "i64")) {
      const a = v.instr.operands[0];
      const b = v.instr.operands[1];
      if (a === undefined || b === undefined) return undefined;
      const na = exactNumericOf(a, depth + 1);
      const nb = exactNumericOf(b, depth + 1);
      if (na === undefined || nb === undefined) return undefined;
      if (raw.op === "add") return Number.isSafeInteger(na + nb) ? na + nb : undefined;
      if (raw.op === "sub") return Number.isSafeInteger(na - nb) ? na - nb : undefined;
      if (raw.op === "mul") return Number.isSafeInteger(na * nb) ? na * nb : undefined;
    }
    return undefined;
  };

  /** The branch condition's certainly-decided verdict under the composed
   * regions: both sides exact and the comparison constant — the dead-arm
   * law the join chase skips an edge by. Anything else is undecided (the
   * edge stays live, the conservative direction). */
  const branchVerdictUnderRegions = (cond: OirValue): boolean | undefined => {
    const def = cond.kind === "instr" ? cond.instr : undefined;
    if (def === undefined || def.raw.k !== "binop") return undefined;
    const cmp = def.raw;
    if (cmp.wasm !== "i32" && cmp.wasm !== "i64") return undefined;
    const l = def.operands[0];
    const r = def.operands[1];
    if (l === undefined || r === undefined) return undefined;
    const nl = exactNumericOf(l, 0);
    const nr = exactNumericOf(r, 0);
    if (nl === undefined || nr === undefined) return undefined;
    switch (cmp.op) {
      case "eq":
        return nl === nr;
      case "lt":
        return nl < nr;
      case "le":
        return nl <= nr;
      case "gt":
        return nl > nr;
      case "ge":
        return nl >= nr;
      default:
        return undefined;
    }
  };

  /** Whether `pred` is provably dead under the composed regions: the
   * idom chain, edge-exact — a branch whose certainly-impossible side the
   * chain descends proves the block unreachable. Unreachable blocks the
   * substrate already marked answer dead directly. */
  const blockDeadUnderRegions = (pred: OirBlock): boolean => {
    if (!pred.reachable) return true;
    let cur: OirBlock | undefined = pred;
    let guard = 0;
    while (cur !== undefined && cur !== oir.entry && guard++ < 4096) {
      const parent = oir.idom.get(cur.id);
      if (parent === undefined || parent === cur) break;
      const term = parent.term;
      if (term !== null && term.k === "branch" && term.shape !== "switch") {
        const onTrue = term.t.succ === cur;
        const onFalse = term.f.succ === cur;
        if (onTrue !== onFalse) {
          const verdict = branchVerdictUnderRegions(term.cond);
          if (verdict !== undefined) {
            if (onTrue && !verdict) return true;
            if (onFalse && verdict) return true;
          }
        }
      }
      cur = parent;
    }
    return false;
  };

  const termEquals = (a: WindowTerm, b: WindowTerm): boolean =>
    a.scale === b.scale && a.stride === b.stride && a.off === b.off && a.base === b.base;

  /** The carried block argument's term through its join: each incoming
   * edge's argument parses to the same term, with the edges the composed
   * regions prove dead (`trans == 1` under a region that excludes 1)
   * skipped. All live edges must agree; one disagreement or one
   * unparseable live edge refuses (the join keeps today's base
   * candidate). */
  const joinTermOf = (v: OirValue, depth: number, loop: OirLoop, indParam: OirValue): WindowTerm | undefined => {
    if (depth > 8) return undefined;
    if (v.kind !== "param") return undefined;
    const idx = v.block.params.indexOf(v);
    if (idx < 0 || v.block.edgesIn.length === 0) return undefined;
    let term: WindowTerm | undefined;
    for (const edge of v.block.edgesIn) {
      const arg = edge.args?.[idx];
      if (arg === undefined) return undefined;
      if (blockDeadUnderRegions(edge.pred)) continue;
      const t = parseWindowTerm(arg, depth + 1, loop, indParam);
      if (t === undefined) return undefined;
      if (term === undefined) term = t;
      else if (!termEquals(term, t)) return undefined;
    }
    return term;
  };

  const parseWindowTerm = (v: OirValue, depth: number, loop: OirLoop, indParam: OirValue): WindowTerm | undefined => {
    if (depth > 8) return undefined;
    if (v.kind === "instr") {
      const def = v.instr;
      if (def === undefined) {
        // A function parameter's own value: the composed entry region
        // pins its exact number where the call graph proves one (the
        // stride's fact); anything else is the base candidate the
        // invariance check judges (today's shape).
        const rc = exactRegionConstOf(v);
        if (rc !== undefined) return { base: undefined, scale: 0, stride: 0, off: rc };
        return baseCandidateOf(v);
      }
      const raw = def.raw;
      if (raw.k === "const" && (raw.wasm === "i32" || raw.wasm === "i64")) {
        const n = Number(raw.value);
        if (!Number.isSafeInteger(n) || n < I32_MIN || n > I32_MAX) return undefined;
        return { base: undefined, scale: 0, stride: 0, off: n };
      }
      if (raw.k === "loadLocal" || raw.k === "dup") {
        const src = def.operands[0];
        return src !== undefined ? parseWindowTerm(src, depth + 1, loop, indParam) : undefined;
      }
      if (raw.k === "binop" && !v.heap && (raw.wasm === "i32" || raw.wasm === "i64")) {
        const a = def.operands[0];
        const b = def.operands[1];
        if (a === undefined || b === undefined) return undefined;
        switch (raw.op) {
          case "add":
          case "sub": {
            // The sides compose; a side whose own parse fails falls back
            // to the whole value as a base candidate (the compound `aRow +
            // p` with `aRow = i * k` — the mul the algebra cannot carry is
            // exactly the invariance-checked base).
            const ta = parseWindowTerm(a, depth + 1, loop, indParam) ?? baseCandidateOf(a);
            let tb = parseWindowTerm(b, depth + 1, loop, indParam) ?? baseCandidateOf(b);
            if (ta === undefined || tb === undefined) return undefined;
            if (raw.op === "sub") {
              const neg = isConstTerm(tb);
              if (neg !== undefined) tb = { base: undefined, scale: 0, stride: 0, off: -neg };
              else if (tb.stride !== 0) return undefined; // a negated walk descends
              else tb = { base: tb.base, scale: -tb.scale, stride: 0, off: -tb.off };
            }
            return addTerms(ta, tb);
          }
          case "mul": {
            // Scaling the whole composition by an exact constant (the
            // packed walk's `(aRow + p) * 2`): scale, stride and offset
            // multiply together. A parameter-borne factor refuses unless
            // the composed regions pin its exact number (the named
            // decline's composed cure above).
            const ta = parseWindowTerm(a, depth + 1, loop, indParam) ?? baseCandidateOf(a);
            const tb = parseWindowTerm(b, depth + 1, loop, indParam) ?? baseCandidateOf(b);
            if (ta === undefined || tb === undefined) return undefined;
            const ka = isConstTerm(ta);
            const kb = isConstTerm(tb);
            const k = ka !== undefined ? ka : kb;
            const t = ka !== undefined ? tb : ta;
            if (k === undefined || t === undefined || !Number.isSafeInteger(k) || (ka !== undefined && kb !== undefined)) {
              return undefined;
            }
            if (!Number.isSafeInteger(t.off * k) || !Number.isSafeInteger(t.stride * k) || !Number.isSafeInteger(t.scale * k)) {
              return undefined;
            }
            return { base: t.base, scale: t.scale * k, stride: t.stride * k, off: t.off * k };
          }
          default:
            return undefined;
        }
      }
    }
    if (v.kind === "param") {
      // The loop's own bare induction: the counter (coefficient 1).
      if (v === indParam) return { base: undefined, scale: 1, stride: 1, off: 0 };
      // The join chase: an if-join whose live edges agree names its term
      // directly (the gemm strides' `if trans == 1 { 1 } else { ld }`
      // spellings resolve through the composed regions' dead-branch law);
      // the chase's own refusals and the term's base flow through the
      // same checks and invariance judgments as before.
      const joined = joinTermOf(v, depth, loop, indParam);
      if (joined !== undefined) return joined;
      // Any other carried value: the base candidate — but only when the
      // carrier's home is OUTSIDE this loop's iteration (a function
      // parameter, or a header argument of an enclosing loop). A carrier
      // of this loop's own header moves per iteration, and an inner or
      // sibling loop's induction names a value this window does not walk
      // — both refuse.
      if (v.block === loop.header) return undefined;
      const owner = tree.loopOf(v.block);
      if (owner !== undefined && !(tree.inConditionRegion(owner, loop.header) || tree.inBodyFrame(owner, loop.header))) return undefined;
      return { base: v, scale: 1, stride: 0, off: 0 };
    }
    if (v.kind === "undef") return undefined;
    // A residual scalar (a def whose construction the algebra does not
    // carry): the base candidate, judged by the invariance check below.
    return baseCandidateOf(v);
  };

  /** The fn.locals row a base value reads in the LEGALIZED body (the row
   * the spelled prelude loads and the insertion gate judges): a block
   * argument's own slot is the fresh row its legalized form homes;
   * everything else rides its def row. */
  const baseRowOf = (v: OirValue): number => v.slot;
  /** The same base's row in the PRE-legalization body (the consult gates
   * run there): a carried block argument still rides the MIR slot it
   * carries — the row the original body's prefixes write. */
  const baseMirRowOf = (v: OirValue): number => (v.kind === "param" && v.carriedSlot !== undefined ? v.carriedSlot : v.slot);

  /**
   * The access index's window shape against one loop's bare induction: the
   * bare counter (`"bare"`), the compound window `base + counter`, or a
   * strided-grid member `base*scale + (c + counter)*stride` — or undefined
   * when no shape holds. The base must be a non-constant scalar invariant
   * across the loop — its def outside the condition region and body frame
   * (the dominance law: a def outside the loop cannot name a value the
   * loop carries, so the base is invariant across every iteration the
   * window prices, and the splice-point law reads the same value the
   * accesses chase). A constant base keeps today's refusal (the bare
   * route's own constant-offset law).
   */
  const windowOf = (index: OirValue, loop: OirLoop, indParam: OirValue): GridWin | "bare" | undefined => {
    const term = parseWindowTerm(index, 0, loop, indParam);
    if (term === undefined) return undefined;
    if (term.base === undefined) {
      // The bare counter: the induction alone, coefficient 1, no offset.
      if (term.stride === 1 && term.off === 0) return "bare";
      return undefined;
    }
    if (term.stride < 1) return undefined; // no counter term, or a descending one
    if (term.scale === 0 || !Number.isSafeInteger(term.scale)) return undefined;
    if (term.off < 0 || !Number.isSafeInteger(term.off) || term.off % term.stride !== 0) return undefined;
    const c = term.off / term.stride;
    const base = term.base;
    if (base.kind === "param") {
      // A carried value of THIS loop's header moves per iteration; a
      // carried value of an ENCLOSING loop is invariant here. An inner or
      // sibling loop's induction (a base the fallback path can hand over)
      // names a value this window does not walk — it refuses too.
      if (base.block === loop.header) return undefined;
      const owner = tree.loopOf(base.block);
      if (owner !== undefined && !(tree.inConditionRegion(owner, loop.header) || tree.inBodyFrame(owner, loop.header))) return undefined;
      return { base, scale: term.scale, stride: term.stride, c };
    }
    if (base.kind !== "instr" || base.instr === undefined) return undefined;
    const defRaw = base.instr.raw;
    if (defRaw.k === "const") return undefined; // the constant-offset law keeps its refusal
    const defBlock = base.instr.block;
    if (defBlock !== undefined && (tree.inConditionRegion(loop, defBlock) || tree.inBodyFrame(loop, defBlock))) {
      return undefined;
    }
    return { base, scale: term.scale, stride: term.stride, c };
  };

  /**
   * The len word a loop bound sits one constant add/sub below: the sliding
   * window's `while p < n - 4` spells its cap as the subtraction's own
   * value, and the tie the cap composes against is the len READ the
   * subtraction reads — the same length word, four below it. Answers the
   * len-word value (the call dst the bound's non-constant side chases to,
   * through copies) and the signed distance (bound = word - k, so a
   * `p < n + 2` bound answers -2), or undefined when the bound is not this
   * spelling: the other side must be an exact numeric, and only one
   * add/sub is crossed — a bound whose distance is itself computed stays
   * refused.
   */
  const lenWordUnder = (boundRoot: OirValue): { word: OirValue; k: number } | undefined => {
    if (boundRoot.kind !== "instr" || boundRoot.instr === undefined) return undefined;
    const raw = boundRoot.instr.raw;
    if (raw.k !== "binop" || (raw.op !== "add" && raw.op !== "sub")) return undefined;
    if (raw.wasm !== "i32" && raw.wasm !== "i64") return undefined;
    const a = boundRoot.instr.operands[0];
    const b = boundRoot.instr.operands[1];
    if (a === undefined || b === undefined) return undefined;
    const exactConst = (v: OirValue): number | undefined => {
      const r = rangeForm(v);
      if (r === undefined) return undefined;
      const lo = formNumeric(r.lo);
      return lo !== undefined && lo === formNumeric(r.hi) ? lo : undefined;
    };
    const tied = (v: OirValue): OirValue | undefined => {
      const root = rootValue(v);
      return facts.lenRecvOf(root) !== undefined ? root : undefined;
    };
    const kb = exactConst(b);
    if (kb !== undefined) {
      const word = tied(a);
      if (word !== undefined) return { word, k: raw.op === "sub" ? kb : -kb };
    }
    const ka = exactConst(a);
    if (ka !== undefined && raw.op === "add") {
      const word = tied(b);
      if (word !== undefined) return { word, k: -ka };
    }
    return undefined;
  };

  /** The def's home block of a value (undefined for a parameter). */
  const defBlockOf = (v: OirValue): OirBlock | undefined =>
    v.kind === "instr" ? v.instr?.block : undefined;

  /**
   * The dominating `if` condition that proves `index < len(recv)` — the
   * innermost one on the site block's idom chain whose branch condition is
   * the compare (the stretch the stability walk must cover for route C;
   * the loop-header conditions ride the enclosing-frames coverage).
   */
  const findLenConditionBlock = (siteBlock: OirBlock, index: OirValue, recv: OirValue): OirBlock | undefined => {
    let cur: OirBlock | undefined = siteBlock;
    let guard = 0;
    while (cur !== undefined && guard++ < 4096) {
      const t = cur.term;
      if (t !== null && t.k === "branch" && t.shape === "if") {
        const condDef = t.cond.kind === "instr" ? t.cond.instr : undefined;
        if (condDef !== undefined && condDef.raw.k === "binop" && (condDef.raw.op === "lt" || condDef.raw.op === "le")) {
          const l = condDef.operands[0];
          const r = condDef.operands[1];
          if (l !== undefined && r !== undefined) {
            const [idxSide, lenSide] = l === index ? [r, l] : r === index ? [l, r] : [undefined, undefined];
            if (idxSide !== undefined) {
              const recvOfLen = facts.lenRecvOf(lenSide!);
              if (recvOfLen === recv) return cur;
            }
          }
        }
      }
      if (cur === oir.entry) break;
      cur = oir.idom.get(cur.id);
    }
    return undefined;
  };

  // -- the prelude (route B) ------------------------------------------------

  const preludeByLoop = new Map<OirLoop, PreludeSpec | undefined>();

  const preludeSpecOf = (loop: OirLoop): PreludeSpec | undefined => {
    // The A/B lever's off spelling (ProjectOptions.boundsPreludeOpt): the
    // prelude refuses whole — the plain route-B chain, the compound-window
    // chain and the mixed-window tie chain (the three consultations below)
    // all answer undefined, so every loop the one-time proof was the cure
    // for keeps its per-element checks and nothing splices. The window
    // proofs that do not ride the chain (route A's length tie, the
    // dominating condition, the fixed lengths) are untouched.
    if (!preludesEnabled) return undefined;
    if (preludeByLoop.has(loop)) return preludeByLoop.get(loop);
    const spec = computePrelude(loop);
    preludeByLoop.set(loop, spec);
    return spec;
  };

  /** The refusal trace (`RHO_BOUNDS_DUMP=2`): the one-time chain's own
   * why-not line per loop, naming the frame's refusal site. The
   * conservative refusals are the pass's daily bread; the trace names
   * them without changing any decision. */
  const dumpRefusal = (loop: OirLoop, reason: string): undefined => {
    if (boundsEnvValue("RHO_BOUNDS_DUMP") === "2") {
      console.error(`[bounds-dump] prelude-refuse ${fn.name} loop b${loop.header.id} at ${reason}`);
    }
    return undefined;
  };


  const computePrelude = (loop: OirLoop): PreludeSpec | undefined => {
    const rec = inductionOfLoop(loop);
    if (rec === undefined) return dumpRefusal(loop, "no-counting-record");
    // The shape the exact trap law needs: ascending, step +1 on natural
    // latches only (a `continue` can skip the accesses mid-iteration), no
    // break out, no return inside, and the seed exactly 0 — the canonical
    // counting loop, where the first out-of-range index is provably the
    // receiver's length itself.
    if (!rec.ascending || rec.step !== 1) return dumpRefusal(loop, "not-ascending-step-1");
    if (loop.brkEdges.length > 0) return dumpRefusal(loop, "break-out");
    if (loop.latchEdges.some((e) => e.flow !== "latch")) return dumpRefusal(loop, "unnatural-latch");
    // The bound's length tie: route A's own territory (the tie governs the
    // tied receiver's windows directly), and — the mixed window — the
    // one-time prelude's bound for every OTHER receiver the frame walks:
    // the tie names one receiver's length, the chain compares each other
    // receiver's length against it once, and the checked spelling's first
    // out-of-range access (the smaller length, at its own access) is
    // exactly what the chain spells. A tie one constant below the len word
    // (`i < a.len() - 1`) rides the same distance the route-A cap rides.
    const boundRoot = rootValue(rec.bound);
    let boundTie: OirValue | undefined = facts.lenRecvOf(boundRoot);
    let boundTieDist = 0;
    if (boundTie === undefined) {
      const under = lenWordUnder(boundRoot);
      if (under !== undefined) {
        const tied = facts.lenRecvOf(under.word);
        if (tied !== undefined) {
          boundTie = tied;
          boundTieDist = under.k;
        }
      }
    }
    const boundTieRoot = boundTie !== undefined ? rootValue(boundTie) : undefined;
    // The bound lives outside the loop by slot, or is an exact constant
    // (a condition-region def re-executes per iteration; its slot holds
    // nothing before the first evaluation, so a constant is spelled fresh —
    // and the mixed window spells its own one-time length read of the tied
    // receiver there, sound under the stability walk below).
    const boundBlock = defBlockOf(boundRoot);
    const inLoop =
      boundBlock !== undefined && (tree.inConditionRegion(loop, boundBlock) || tree.inBodyFrame(loop, boundBlock));
    let boundConst: number | undefined;
    let boundSlot: number | undefined;
    let boundLen: { recvSlot: number; lenKind: "call" | "groupGet"; dist: number } | undefined;
    if (inLoop) {
      if (boundTieRoot !== undefined) {
        boundLen = { recvSlot: boundTieRoot.slot, lenKind: isSliceRow(boundTieRoot) ? "groupGet" : "call", dist: boundTieDist };
      } else {
        const rf = rangeForm(boundRoot);
        if (rf === undefined) return dumpRefusal(loop, "cp1401");
        const c = formNumeric(rf.lo);
        if (c === undefined || formNumeric(rf.hi) !== c) return dumpRefusal(loop, "cp1403");
        boundConst = c;
      }
    } else {
      const def = boundRoot.kind === "instr" ? boundRoot.instr : undefined;
      if (def !== undefined && def.raw.k === "const" && (def.raw.wasm === "i32" || def.raw.wasm === "i64")) {
        const c = Number(def.raw.value);
        if (!Number.isSafeInteger(c) || c < I32_MIN || c > I32_MAX) return dumpRefusal(loop, "cp1410");
        boundConst = c;
      } else {
        boundSlot = boundRoot.slot;
      }
    }
    // The tied receiver's own length must hold from the splice point
    // through the window (the spelled bound compares against it): no call
    // may move it, no row may rebind — the same walk every check receiver
    // runs. Its home must predate the loop, or the fresh read would spell
    // against a row that does not hold yet.
    if (boundTieRoot !== undefined) {
      const tieBlock = defBlockOf(boundTieRoot);
      if (tieBlock !== undefined && (tree.inConditionRegion(loop, tieBlock) || tree.inBodyFrame(loop, tieBlock))) {
        return dumpRefusal(loop, "cp:1412");
      }
      if (!lengthStable([loop], [boundTieRoot], new Set([boundTieRoot.slot]), undefined, undefined, loop.header)) return dumpRefusal(loop, "cp1426");
    }
    // The seed: the range the loop tree states, numeric both ends and
    // nonnegative — zero is the bare counting loop; a positive constant
    // seed `s` is the equivalent range (`for i in s..n`), whose trap the
    // chain spells exactly (the first out-of-range index is `max(s, len)`).
    // A negative seed refuses: the checked spelling's first access traps
    // on the negative index, a record the length-vs-bound chain cannot
    // name. A non-numeric seed rides the INVARIANT-SEED chain (the
    // seed-slot cure): when the seed's value is one row the splice point
    // holds — its root defined outside the loop (a parameter, or a def
    // whose dominance precedes the while) — the chain reads the row once
    // and spells the same `max(seed, len)` decision at runtime, the
    // negative regime included (the checked spelling's first access traps
    // on the seed itself; the chain names exactly that record). A seed
    // whose root lives inside the loop's iteration keeps the refusal —
    // no row at the splice point holds it.
    const enterArg = loop.enterEdge.args[rec.index];
    if (enterArg === undefined) return dumpRefusal(loop, "cp1444");
    const seedRange = rangeForm(enterArg);
    let seedConst: number | undefined;
    let seedSlot: number | undefined;
    if (seedRange !== undefined) {
      const seedLo = formNumeric(seedRange.lo);
      const seedHi = formNumeric(seedRange.hi);
      if (seedLo !== undefined && seedHi !== undefined && seedHi === seedLo && seedLo >= 0 && seedLo <= I32_MAX) {
        seedConst = seedLo;
      }
    }
    if (seedConst === undefined && seedPreludesEnabled) {
      const seedRoot = rootValue(enterArg);
      const seedBlock = defBlockOf(seedRoot);
      if (seedBlock === undefined || !(tree.inConditionRegion(loop, seedBlock) || tree.inBodyFrame(loop, seedBlock))) {
        seedSlot = seedRoot.slot;
      }
    }
    // The seed must be pinned one way or the other: a constant the chain
    // spells, or a row the splice point holds. A non-constant seed whose
    // row the chain cannot name (the lever off, or the root inside the
    // loop's iteration) refuses — a seed-0 chain spelled against it would
    // name the wrong first-trap record.
    if (seedConst === undefined && seedSlot === undefined) return dumpRefusal(loop, "seed-unpinned");
    // The condition's own affine offset must be zero (the bare `i < n`
    // spelling) — the trap record's index word is then the length itself.
    if (rec.offset !== 0) return dumpRefusal(loop, "cp1464");
    // The twin counters: the loop's OTHER carried values that step exactly
    // +1 on every natural latch and seed from the SAME value the primary
    // seeds from — the second receiver's own counter (`dst[k] = src[i]`,
    // both walking lo). Lockstep by construction: every counter holds
    // `seed + t` at iteration `t`, so one chain prices every receiver's
    // window, the first-trap ordering by the lengths (equal indexes at
    // equal iterations, the tie body-first) exactly the checked spelling's.
    const indParam = loop.header.params[rec.index]!;
    const twins: OirValue[] = [];
    if (seedPreludesEnabled) {
      const indEnter = loop.enterEdge.args[rec.index]!;
      const indSeedRoot = rootValue(indEnter);
      for (let pi = 0; pi < loop.header.params.length; pi++) {
        if (pi === rec.index) continue;
        const v = loop.header.params[pi]!;
        let uniform = true;
        for (const latch of loop.latchEdges) {
          const arg = latch.args[pi];
          if (arg === undefined) {
            uniform = false;
            break;
          }
          const def = arg.kind === "instr" ? arg.instr : undefined;
          if (def === undefined || def.raw.k !== "binop" || def.raw.op !== "add") {
            uniform = false;
            break;
          }
          const other = def.operands[0] === v ? def.operands[1] : def.operands[1] === v ? def.operands[0] : undefined;
          if (other === undefined || exactNumericOf(other, 0) !== 1) {
            uniform = false;
            break;
          }
        }
        if (!uniform) continue;
        const twinEnter = loop.enterEdge.args[pi];
        if (twinEnter === undefined || rootValue(twinEnter) !== indSeedRoot) continue;
        twins.push(v);
      }
    }

    // The frame scan: every element access on the loop's receivers with a
    // bare pre-step index (on the induction or one of its +1 twins — the
    // twin counters share the seed) or the compound `base + counter`
    // window, in the direct body chain, no other calls but the safe ones,
    // no returns, no indirect calls.
    interface FrameAccess {
      site: AccessSite | SliceGroupMatch;
      recv: OirValue;
      spanStart: number;
      order: number;
      /** The window the access rides: `"bare"` for a counter alone, a
       * GridWin for the compound and strided-grid members. One receiver's
       * accesses must share one counter (the bare shape names it) or one
       * grid — the same (base, scale, stride, width) with consecutive grid
       * positions — a mixed frame refuses. */
      win: GridWin | "bare";
      /** The bare window's counter: undefined for the loop's own
       * induction, the twin value when the access walks a twin. */
      counter?: OirValue;
      /** The access window's width in len-word units (the high side's
       * `lenWord - width + 1` threshold): 1 for a scalar access, the
       * group's high-side distance for a check group. */
      width: number;
    }
    const frameAccesses: FrameAccess[] = [];
    const bodyChainIds = new Set(loop.bodyChain.map((b) => b.id));
    const frame = tree.bodyFrameSets.find(([l]) => l === loop);
    if (frame === undefined) return dumpRefusal(loop, "cp1532");
    const blockById = new Map(oir.blocks.map((b) => [b.id, b] as const));
    // The slice check groups' trap arms: their `__rho_trap` calls are the
    // checks' own machinery (deleted with the group when the proof holds,
    // replaced by the prelude's own trap) — the frame scan must not read
    // them as frame effects.
    const trapArms = new Set<number>();
    for (const id of frame[1]) {
      const b = blockById.get(id)!;
      const group = matchSliceGroup(b);
      if (group !== undefined) trapArms.add(group.thenEdge.succ.id);
    }
    /** The access's window against the frame's counters: bare on the
     * induction, bare on a named twin, or the compound/grid shape. */
    const frameWindowOf = (index: OirValue): { win: GridWin | "bare"; counter?: OirValue } | undefined => {
      const primary = windowOf(index, loop, indParam);
      if (primary !== undefined) return { win: primary };
      for (const t of twins) {
        if (windowOf(index, loop, t) === "bare") return { win: "bare", counter: t };
      }
      return dumpRefusal(loop, "window-unpriced");
    };
    let orderCounter = 0;
    for (const id of frame[1]) {
      // The loop's own exit runs after the accesses: its effects are
      // invisible to the trap parity (both spellings skip it on the trap
      // path) and its mutations cannot move a length the loop reads.
      if (id === loop.exit.id) continue;
      const block = blockById.get(id)!;
      if (trapArms.has(block.id)) continue;
      for (const s of block.instrs) {
        if (s.dead) continue;
        const raw = s.raw;
        if (raw.k === "return") return dumpRefusal(loop, "cp1565");
        if (raw.k === "callIndirect") return dumpRefusal(loop, "cp1566");
        if (raw.k === "call") {
          const site = classifyAccess(s);
          if (site !== undefined) {
            // The index must be the bare induction or one of its +1 twins
            // (coefficient 1, no offset — the trap record's index word is
            // then the counter's own value, and the shared-seed chain
            // spells it) — or a compound/strided-grid window whose base is
            // invariant across the frame and whose chain spells the grid's
            // records exactly. A windowed (multi-cell) access stays
            // bare-only.
            const framed = frameWindowOf(site.index);
            if (framed === undefined) return dumpRefusal(loop, "window-unpriced");
            if (framed.win !== "bare") {
              if (site.width !== 1) return dumpRefusal(loop, "cp1580");
              if (seedConst !== 0 || seedSlot !== undefined) return dumpRefusal(loop, "cp1581"); // the compound chain spells the seed-0 records only
            }
            if (!bodyChainIds.has(block.id)) return dumpRefusal(loop, "access-off-body-chain");
            frameAccesses.push({
              site,
              recv: site.recv,
              spanStart: raw.span?.start ?? 0,
              order: orderCounter++,
              win: framed.win,
              ...(framed.counter !== undefined ? { counter: framed.counter } : {}),
              width: 1,
            });
            continue;
          }
          const base = baseNameSuffix(raw.func);
          if (SAFE_CALLS.has(base) || parseFixArrayHelper(raw.func) !== undefined || isCreationCall(raw.func)) continue;
          return dumpRefusal(loop, "cp1597"); // any other call: an effect the trap would skip
        }
      }
      // The slice accesses' check groups: the branch terms in the frame.
      // A group's window stays primary-only (the group proof's chase pins
      // the induction — a twin-riding group keeps its check, the
      // conservative direction).
      const t = block.term;
      if (t !== null && t.k === "branch" && t.shape === "if") {
        const group = matchSliceGroup(block);
        if (group !== undefined) {
          const win = windowOf(group.idx, loop, indParam);
          if (win === undefined) return dumpRefusal(loop, "cp1609");
          if (win !== "bare" && (seedConst !== 0 || seedSlot !== undefined)) return dumpRefusal(loop, "cp1610");
          if (!bodyChainIds.has(block.id)) return dumpRefusal(loop, "cp1611");
          frameAccesses.push({ site: group, recv: group.row, spanStart: trapSpanOf(group), order: orderCounter++, win, width: group.highDist });
        }
      }
    }
    if (frameAccesses.length === 0) return dumpRefusal(loop, "cp1616");
    // The receivers: one or two whose windows the chain spells, each's
    // length stable across the window. The tied receiver (the bound's own
    // length) checks nothing — its windows are route A's, proved against
    // the tie directly; the chain's checks are exactly the OTHER receivers.
    const byRecv = new Map<OirValue, FrameAccess[]>();
    for (const a of frameAccesses) {
      const root = rootValue(a.recv);
      const list = byRecv.get(root);
      if (list === undefined) byRecv.set(root, [a]);
      else list.push(a);
    }
    const checks: PreludeCheck[] = [];
    for (const [recv, list] of byRecv) {
      if (boundTieRoot !== undefined && rootValue(recv) === boundTieRoot) continue;
      // One window shape per receiver: every access's index rides ONE bare
      // counter (the induction or one named twin — never a mix), or every
      // one rides the SAME grid — one (base, scale, stride) whose grid
      // positions spell 0..C consecutive, ascending in the body's
      // execution order. A mixed frame's first-trap ordering spans shapes
      // the speller does not price, and a grid with a GAP co-fails its
      // positions at the first crossing (the chain would name the wrong
      // position's span) — refuse whole.
      const head = list[0]!;
      const gridded = head.win !== "bare";
      for (const a of list) {
        if ((a.win !== "bare") !== gridded) return dumpRefusal(loop, "cp1642");
        if (gridded) {
          const w = a.win as GridWin;
          const h = head.win as GridWin;
          if (w.base !== h.base || w.scale !== h.scale || w.stride !== h.stride) return dumpRefusal(loop, "cp1646");
        } else if (a.counter !== head.counter) {
          return dumpRefusal(loop, "cp1648"); // one counter per receiver: bare-on-primary and bare-on-twin never mix
        }
        if (a.width !== head.width) return dumpRefusal(loop, "cp1650");
      }
      // The per-access receiver is a temp copy (the heap load materializes
      // inside the body); the prelude reads the BINDING's length word, so
      // judge the home, the stability and the slot at the root. The temp
      // aliases the same object (the birth chase answers the alias
      // questions conservatively through it).
      const recvRoot = rootValue(recv);
      const recvBlock = defBlockOf(recvRoot);
      if (recvBlock !== undefined && (tree.inConditionRegion(loop, recvBlock) || tree.inBodyFrame(loop, recvBlock))) {
        return dumpRefusal(loop, "cp:1648");
      }
      // Stability: the length word the prelude reads must still hold at
      // every access — the same walk route A runs (the callee summaries,
      // the alias facts, the row reassignments).
      const rowSlots = new Set<number>([recvRoot.slot]);
      if (!lengthStable([loop], [recvRoot], rowSlots, undefined, undefined, loop.header)) return dumpRefusal(loop, "cp1666");
      const first = list.reduce((m, a) => (a.order < m.order ? a : m), list[0]!);
      if (gridded) {
        const h = head.win as GridWin;
        const baseRoot = rootValue(h.base);
        // The grid positions must never run backwards, and the DISTINCT
        // positions must spell 0..C consecutive (a gap co-fails its
        // positions at the first crossing — the chain would name the
        // wrong position's span). Repeated positions are the same window
        // read/written again: the same index sequence, the same
        // first-failing counter, the record's span the FIRST access's.
        let expect = 0;
        let prev = -1;
        const spans: number[] = [];
        for (const a of list) {
          const c = (a.win as GridWin).c;
          if (c < prev) return dumpRefusal(loop, "cp1682");
          if (c !== prev) {
            if (c !== expect) return dumpRefusal(loop, "cp1684");
            spans.push(a.spanStart);
            expect += 1;
            prev = c;
          }
        }
        checks.push({
          recvSlot: recvRoot.slot,
          lenKind: isSliceRow(recvRoot) ? "groupGet" : "call",
          boundSlot,
          boundConst,
          spanStart: spans[0]!,
          order: first.order,
          baseSlot: baseRowOf(baseRoot),
          baseMirSlot: baseMirRowOf(baseRoot),
          scale: h.scale,
          stride: h.stride,
          spans,
          width: head.width,
        });
      } else {
        checks.push({
          recvSlot: recvRoot.slot,
          lenKind: isSliceRow(recvRoot) ? "groupGet" : "call",
          boundSlot,
          boundConst,
          spanStart: first.spanStart,
          order: first.order,
        });
      }
    }
    checks.sort((a, b) => a.order - b.order);
    // Nothing rides the chain when every frame receiver is the tied one —
    // route A governs those windows outright; a spec with no checks spells
    // nothing. And the chain spells ONE or TWO checks — a third receiver's
    // first-trap ordering is a decision tree the chain does not spell, so
    // it refuses (the mixed window's tie excludes exactly one receiver, so
    // tie + two foreign receivers still fits).
    if (checks.length === 0) return dumpRefusal(loop, "cp1722");
    if (checks.length > 2) return dumpRefusal(loop, "cp1723");
    // The chain prices every check's base-side records off a base slot; a
    // plain receiver's check carries none (its index word IS the walk's
    // induction — no base to load). The across-receiver mix — one
    // compound access beside a plain one, the regex VM's `caps[base + k]`
    // beside `sc.mCaps[k]` — spans two chain shapes this speller does not
    // price, and spelling it read `baseSlot` off the plain check's
    // undefined: the prelude's `loadLocal` with no index word, whose
    // re-walk refused `read-undefined` (the census's five loop passes
    // rode it off the merged tree's regex faces). The mixed window keeps
    // its checks whole: route A proves the tied receiver, and the plain
    // and compound receivers ride their per-access groups, trap-exact —
    // the conservative direction is always sound.
    if (checks.some((c) => c.baseSlot !== undefined) && checks.some((c) => c.baseSlot === undefined)) {
      return dumpRefusal(loop, "cp:1725");
    }
    // A positive seed's exact chain names `max(seed, len)` per receiver;
    // across two receivers the checked spelling's first trap orders those
    // maxima, a decision tree this chain does not spell — refuse and keep
    // the checks (the conservative direction is always sound). The
    // invariant-seed chain (the seed slot) prices two receivers exactly
    // when every bare window rides a counter sharing the seed — the twin
    // law — so the maxima order by the lengths as the shared-seed chain
    // spells; a gridded or K-unit-wide check keeps its refusal there (the
    // seed chains spell width-1 bare records only).
    if ((seedConst ?? 0) > 0 && checks.length > 1) return dumpRefusal(loop, "cp1748");
    if (seedSlot !== undefined) {
      if (checks.some((c) => c.baseSlot !== undefined)) return dumpRefusal(loop, "cp1750");
      if (checks.some((c) => (c.width ?? 1) !== 1)) return dumpRefusal(loop, "cp1751");
    }
    const term = loop.branch.term;
    if (term === null || term.k !== "branch" || term.shape !== "while") return dumpRefusal(loop, "cp1754");
    // The compound chain compares against the bound by slot or constant
    // only — the mixed window's fresh per-iteration length read is the
    // bare chain's shape (conservative refusal, never a wrong chain).
    if (boundLen !== undefined && (checks.some((c) => c.baseSlot !== undefined) || seedSlot !== undefined)) return dumpRefusal(loop, "cp1758");
    const spec: PreludeSpec = { condSlot: term.cond.slot, strict: rec.strict, seedConst: seedConst ?? 0, checks };
    if (seedSlot !== undefined) spec.seedSlot = seedSlot;
    if (twins.length > 0) spec.twins = twins;
    if (boundLen !== undefined) spec.boundLen = boundLen;
    return spec;
  };

  /** The span the check group's trap spells (the access's own site). */
  const trapSpanOf = (group: SliceGroupMatch): number => {
    const thenBlock = group.thenEdge.succ;
    const trap = thenBlock.instrs[0]!;
    const spanArg = trap.raw.k === "call" ? trap.operands[3] : undefined;
    if (spanArg !== undefined && spanArg.kind === "instr" && spanArg.instr !== undefined && spanArg.instr.raw.k === "const") {
      const v = Number(spanArg.instr.raw.value);
      if (Number.isSafeInteger(v)) return v;
    }
    return 0;
  };

  /** Whether the value names a slice view's row (its length word rides the
   * member-2 `groupGet`, not the `rho_array_len` call). The receiver's
   * root row: a per-access read rides a materialized group-row COPY, so
   * the member-2 reads name the copies and the chase lands on the
   * binding — an array object's row never feeds a member-2 read (arrays
   * are opaque heap; only slices are value rows with a len word). */
  const isSliceRow = (recv: OirValue): boolean => {
    const root = rootValue(recv);
    for (const b of oir.blocks) {
      for (const s of b.instrs) {
        if (s.dead) continue;
        if (s.raw.k === "groupGet" && s.raw.member === 2 && rootValue(s.operands[0]!) === root) return true;
      }
    }
    return false;
  };

  // -- the site walk --------------------------------------------------------

  /** The deletable slice groups (proved), keyed by their branch block. */
  const deletableGroups = new Set<OirBlock>();

  /** The window proof for one rename-able access site; applies the rename
   * when it holds and answers it (undefined = keep the check). */
  const proveAccess = (site: AccessSite): string | undefined => {
    const enclosing = loopsByBlock.get(site.instr.block.id) ?? [];
    // The spec-first consult: a grid window the innermost loop's one-time
    // chain prices renames under that chain directly — the strided-grid
    // members, and the compound windows the linear chase CARRIES but the
    // route-A interval proof declines (`j + p`, an enclosing loop's
    // induction as the base — two contributors whose caps do not tie).
    // The bare shape and the chased-undefined degenerate compound keep
    // the routes below (their spelled chains and their refusals are
    // today's, byte for byte).
    const innermostE = enclosing[0];
    if (innermostE !== undefined && site.width === 1) {
      const recE = inductionOfLoop(innermostE);
      if (recE !== undefined) {
        const indE = innermostE.header.params[recE.index]!;
        const winE = windowOf(site.index, innermostE, indE);
        if (winE !== undefined && winE !== "bare") {
          const degenerateCompound =
            winE.scale === 1 && winE.stride === 1 && winE.c === 0 && chaseIndex(site.index, 0) === undefined;
          if (!degenerateCompound) {
            const specE = preludeSpecOf(innermostE);
            if (specE !== undefined && specE.boundLen === undefined) {
              const recvRootE = rootValue(site.recv);
              const checkE = specE.checks.find((c) => c.recvSlot === recvRootE.slot);
              if (
                checkE !== undefined &&
                checkE.baseSlot !== undefined &&
                checkE.baseSlot === baseRowOf(rootValue(winE.base)) &&
                checkE.scale === winE.scale &&
                checkE.stride === winE.stride
              ) {
                preludes.set(specE.condSlot, specE);
                const rawE = site.instr.raw as Extract<IrInstr, { k: "call" }>;
                if (rawE.func.includes("_unchecked")) return undefined;
                const renamedE = renameUnchecked(rawE.func);
                if (userFns.has(renamedE)) return undefined;
                rawE.func = renamedE;
                rawE.elided = true;
                result.renamed++;
                return renamedE;
              }
            }
          }
        }
      }
    }
    const idxForm = chaseIndex(site.index, 0);
    if (idxForm === undefined) {
      // The linear form algebra cannot carry this index. Two shapes ride
      // here: the compound `base + counter` walk's symbolic stride — the
      // compound prelude route prices the whole window at runtime, record
      // for record with the checked spelling — and the TWIN-COUNTER bare
      // window, where the index is a second +1 carrier the chain prices
      // under the shared seed (the seed-slot cure's twin law). A bare
      // index on the primary itself keeps the routes below (their spelled
      // chains and their refusals are today's, byte for byte).
      const innermost = enclosing[0];
      if (innermost === undefined) return undefined;
      const spec = preludeSpecOf(innermost);
      if (spec === undefined) return undefined;
      if (spec.boundLen !== undefined) return undefined;
      const rec = inductionOfLoop(innermost);
      if (rec === undefined) return undefined;
      if (site.width !== 1) return undefined; // the priced chains spell scalar windows only
      const indParam = innermost.header.params[rec.index]!;
      const win = windowOf(site.index, innermost, indParam);
      if (win === undefined || win === "bare") {
        // The twin route: the index must be bare on one of the spec's twin
        // counters, the receiver's check bare-shaped (no base, width 1 —
        // the chains spell width-1 records). The twin law prices it: the
        // counter is lockstep with the induction from the same seed, so
        // the spec's chain — bare (seed 0), the equivalent-range constant,
        // or the invariant seed — names the twin's records exactly as it
        // names the primary's. A primary-bare index refuses here —
        // today's routes own it.
        const twinBare =
          seedPreludesEnabled &&
          spec.twins !== undefined &&
          spec.twins.some((t) => windowOf(site.index, innermost, t) === "bare");
        if (!twinBare) return undefined;
        const recvRootT = rootValue(site.recv);
        const checkT = spec.checks.find((c) => c.recvSlot === recvRootT.slot);
        if (checkT === undefined || checkT.baseSlot !== undefined || (checkT.width ?? 1) !== 1) return undefined;
        preludes.set(spec.condSlot, spec);
        const rawT = site.instr.raw as Extract<IrInstr, { k: "call" }>;
        if (rawT.func.includes("_unchecked")) return undefined;
        const renamedT = renameUnchecked(rawT.func);
        if (userFns.has(renamedT)) return undefined;
        rawT.func = renamedT;
        rawT.elided = true;
        result.renamed++;
        if (boundsEnvValue("RHO_BOUNDS_DUMP")) {
          console.error(`[bounds-dump] twin-chain ${fn.name} site v${site.instr.id} checks=[${formatChecksDump(spec.checks)}] seed=${spec.seedSlot ?? spec.seedConst}`);
        }
        return renamedT;
      }
      const recvRoot = rootValue(site.recv);
      const check = spec.checks.find((c) => c.recvSlot === recvRoot.slot);
      if (
        check === undefined ||
        check.baseSlot === undefined ||
        check.baseSlot !== baseRowOf(rootValue(win.base)) ||
        check.scale !== win.scale ||
        check.stride !== win.stride
      ) {
        return undefined;
      }
      preludes.set(spec.condSlot, spec);
      const rawC = site.instr.raw as Extract<IrInstr, { k: "call" }>;
      if (rawC.func.includes("_unchecked")) return undefined;
      const renamed = renameUnchecked(rawC.func);
      if (userFns.has(renamed)) return undefined;
      rawC.func = renamed;
      rawC.elided = true;
      result.renamed++;
      if (boundsEnvValue("RHO_BOUNDS_DUMP")) {
        console.error(`[bounds-dump] access-chain ${fn.name} site v${site.instr.id} win={scale:${(win as { scale: number }).scale},stride:${(win as { stride: number }).stride}} checks=[${formatChecksDump(spec.checks)}]`);
      }
      return renamed;
    }
    // The facts layer's independent interval: the seed cross-check below
    // refuses when it conflicts with this proof (the mutation gate).
    const factsRange = facts.rangeOf(site.index);
    const factsLo = factsRange !== undefined ? formNumeric(factsRange.lo) : undefined;
    const raw = site.instr.raw as Extract<IrInstr, { k: "call" }>;

    // Fixed arrays: the static length is the helper's constant argument —
    // no stability question, the length cannot change.
    if (site.kind === "fixSafe") {
      const lenArg = site.instr.operands[3];
      if (lenArg === undefined) return undefined;
      const lenRange = rangeForm(lenArg);
      if (lenRange === undefined) return undefined;
      const staticLen = formNumeric(lenRange.lo);
      if (staticLen === undefined || formNumeric(lenRange.hi) !== staticLen) return undefined;
      const bounds = numericBounds(idxForm, rangeForm);
      if (bounds === undefined) return undefined;
      if (bounds.lo < 0 || bounds.hi + site.width > staticLen) return undefined;
      if (factsLo !== undefined && factsLo > bounds.lo) return undefined;
      const renamed = dropSafeName(raw.func);
      if (userFns.has(renamed)) return undefined;
      raw.func = renamed;
      raw.elided = true;
      result.fixChecksDropped++;
      return renamed;
    }

    // The contributors: enclosing loops whose induction the index composes.
    interface Contributor {
      loop: OirLoop;
      rec: FactsInduction;
      coef: number;
      /** The numeric-bound face: a strict ascending +1 loop whose
       * condition compares against a numeric constant with a numeric
       * seed — the carrier's interval [seed, bound-1] is exact
       * arithmetic, no length tie and no stability question. Only the
       * NEGATIVE coefficient face composes (the interval's top caps the
       * index's LOW end, where no length is involved); a positive
       * coefficient caps the high end and would still need the length
       * atom, so it keeps the tie and refusal paths. */
      numeric?: { seed: number; bound: number };
    }
    const contributors: Contributor[] = [];
    const rest: { lo: Form; hi: Form }[] = [];
    for (const [atom, coef] of idxForm.atoms) {
      if (coef === 0) continue;
      const innermost = loopsByBlock.get(atom.block.id)?.[0];
      if (innermost === undefined) return undefined;
      const rec = inductionOfLoop(innermost);
      if (rec === undefined) return undefined;
      const param = innermost.header.params[rec.index]!;
      if (param !== atom) return undefined;
      const entry: Contributor = { loop: innermost, rec, coef };
      // The numeric-bound face (collection time, so the walk sees it
      // regardless of the atoms' order): a strict ascending +1 loop
      // whose condition compares against a numeric constant with a
      // numeric nonnegative seed — the carrier's interval [seed,
      // bound-1] is exact arithmetic, no length tie and no stability
      // question. Only the NEGATIVE coefficient composes (the
      // interval's top caps the index's LOW end, where no length is
      // involved); a positive coefficient caps the high end and would
      // still need the length atom, so it keeps the tie and refusal
      // paths.
      if (coef < 0 && rec.strict && rec.offset === 0 && rec.ascending && rec.step === 1) {
        const numericBoundRoot = rootValue(rec.bound);
        const numericBoundRange = rangeForm(numericBoundRoot);
        const numericBound = numericBoundRange !== undefined ? formNumeric(numericBoundRange.lo) : undefined;
        const numericEnterArg = innermost.enterEdge.args[rec.index];
        const numericSeedRange = numericEnterArg !== undefined ? rangeForm(numericEnterArg) : undefined;
        const numericSeed = numericSeedRange !== undefined ? formNumeric(numericSeedRange.lo) : undefined;
        if (
          numericBound !== undefined &&
          numericSeed !== undefined &&
          numericSeed >= 0 &&
          numericBound > numericSeed &&
          numericBound <= 1 << 30 &&
          formNumeric(numericBoundRange!.hi) === numericBound &&
          formNumeric(numericSeedRange!.hi) === numericSeed
        ) {
          entry.numeric = { seed: numericSeed, bound: numericBound };
        }
      }
      contributors.push(entry);
    }
    for (const [atom, coef] of idxForm.atoms) {
      if (contributors.some((c) => c.loop.header.params[c.rec.index] === atom)) continue;
      const rf = rangeForm(atom);
      if (rf === undefined) return undefined;
      const loScaled = formScale(rf.lo, coef);
      const hiScaled = formScale(rf.hi, coef);
      if (loScaled === undefined || hiScaled === undefined) return undefined;
      rest.push(coef >= 0 ? { lo: loScaled, hi: hiScaled } : { lo: hiScaled, hi: loScaled });
    }

    if (contributors.length === 0) {
      // Route C: a dominating condition proves index < len(recv); the low
      // end is numeric nonnegative; the length is stable across the
      // condition-to-site stretch.
      if (!facts.boundedByLen(site.index, site.recv)) return undefined;
      let lo = idxForm.const;
      for (const r of rest) {
        const n = formNumeric(r.lo);
        if (n === undefined) return undefined;
        lo += n;
      }
      if (lo < 0) return undefined;
      const condBlock = findLenConditionBlock(site.instr.block, site.index, site.recv);
      const sink = enclosing.length > 0 ? enclosing[enclosing.length - 1]!.header : site.instr.block;
      const recvRoot = rootValue(site.recv);
      const rowSlots = new Set<number>([recvRoot.slot]);
      if (!lengthStable(enclosing, [recvRoot], rowSlots, condBlock, undefined, sink)) return undefined;
      if (factsLo !== undefined && factsLo > lo) return undefined;
      const renamed = renameUnchecked(raw.func);
      if (userFns.has(renamed)) return undefined;
      raw.func = renamed;
      raw.elided = true;
      result.renamed++;
      return renamed;
    }

    // Route A / B: every contributing loop must bound its induction by the
    // SAME receiver's length (route A — the condition caps an ascending
    // walk, or floors a descending walk whose seed carries the length), or
    // — the sole, innermost ascending contributor — carry the prelude
    // (route B). The tie's gate atom is the bound's LENGTH VALUE (the len
    // read's result — the runtime length itself), never the receiver: the
    // cap composes against the number the condition compared.
    let prelude: PreludeSpec | undefined;
    let lenValue: OirValue | undefined;
    const capAtoms = new Set<OirValue>();
    /** Per ascending contributor: the cap atom (the len word itself when
     * the bound sits a constant distance below it) and that distance. */
    const capSpecs: { atom: OirValue; k: number }[] = [];
    /** Per descending contributor: the seed's own form — the window's top
     * is the seed (the walk descends from it), and the seed must carry the
     * receiver's length word. */
    const descSeedForms: Form[] = [];
    /** Per descending contributor: the numeric floor the condition spells
     * (the walk's bottom, the latch's own subtraction wrap-guarded). */
    const descFloors: number[] = [];
    for (let i = 0; i < contributors.length; i++) {
      const c = contributors[i]!;
      const boundRoot = rootValue(c.rec.bound);
      if (!c.rec.ascending) {
        // The descending mirror: the condition FLOORS the walk and the
        // SEED caps it. The floor must be numeric (a symbolic floor's
        // latch arithmetic could wrap at the i32 boundary) and the seed
        // must carry a length word (the window's top rides the receiver's
        // own length — `j = a.len() - 1; while 0 <= j`). The step value
        // itself cannot break the interval — every body value sits in
        // [floor, seed] — but the latch's own subtraction stays off the
        // wrap boundary by the floor's headroom below.
        const boundRange = rangeForm(boundRoot);
        const flo = boundRange !== undefined ? formNumeric(boundRange.lo) : undefined;
        if (flo === undefined) return undefined;
        const floor = flo + (c.rec.strict ? 1 : 0) - c.rec.offset;
        if (floor < I32_MIN + Math.abs(c.rec.step)) return undefined;
        const enterArg = c.loop.enterEdge.args[c.rec.index];
        if (enterArg === undefined) return undefined;
        const seedForm = chaseIndex(enterArg, 0);
        if (seedForm === undefined) return undefined;
        let seedTied = false;
        for (const [atom] of seedForm.atoms) {
          if (facts.lenRecvOf(atom) !== undefined) {
            capAtoms.add(atom);
            seedTied = true;
            break;
          }
        }
        if (!seedTied) return undefined;
        descSeedForms.push(seedForm);
        descFloors.push(floor);
        continue;
      }
      // The wrap-headroom law (the refuse law the generator's contract
      // spells): a skipped step's post-step value can reach bound - 1 +
      // step, which wraps for a symbolic bound — the interval proof does
      // not cover it, so the check stays. Step +1 cannot wrap: the
      // condition caps the carrier one below the bound, and +1 from there
      // is still inside the i32 range.
      if (c.rec.step !== 1) return undefined;
      // The numeric-bound contributors marked at collection time carry
      // their exact interval — no tie, no prelude, no stability walk.
      if (c.numeric !== undefined) continue;
      const len = facts.lenRecvOf(boundRoot);
      if (len !== undefined) {
        if (lenValue === undefined) lenValue = len;
        else if (lenValue !== len) return undefined; // the ties must name one length
        capAtoms.add(boundRoot);
        capSpecs.push({ atom: boundRoot, k: 0 });
        continue;
      }
      // The bound a constant step below the len word (the sliding window's
      // `p < n - 4`): the same tie, the distance joins the cap's constant —
      // the atom stays the len word itself, so the window gate's
      // len-minus-index arithmetic still cancels.
      const under = lenWordUnder(boundRoot);
      if (under !== undefined) {
        const underLen = facts.lenRecvOf(under.word);
        if (underLen !== undefined) {
          if (lenValue === undefined) lenValue = underLen;
          else if (lenValue !== underLen) return undefined;
          capAtoms.add(under.word);
          capSpecs.push({ atom: under.word, k: under.k });
          continue;
        }
      }
      if (contributors.length === 1 && i === contributors.length - 1) {
        prelude = preludeSpecOf(c.loop);
        if (prelude === undefined) return undefined;
        continue;
      }
      return undefined;
    }
    if (prelude !== undefined && lenValue !== undefined) return undefined; // mixed shapes refuse
    if (prelude !== undefined && descSeedForms.length > 0) return undefined; // descending never carries the chain
    if (prelude === undefined && lenValue !== undefined && rootValue(lenValue) !== rootValue(site.recv)) {
      // The mixed window: the sole loop's bound ties ANOTHER receiver's
      // length — route A governs the tied receiver's sites, and this
      // site's window rides the one-time prelude spelled against the tie
      // (the spec carries a check for this receiver; its stability, home
      // and splice-point laws hold there). The bare-index pin below keeps
      // the trap record exact.
      if (contributors.length !== 1) return undefined;
      prelude = preludeSpecOf(contributors[0]!.loop);
      if (prelude === undefined) return undefined;
    }
    if (prelude !== undefined) {
      // The prelude's checks name the receivers by slot; the site must
      // walk one of them.
      if (!prelude.checks.some((c) => c.recvSlot === rootValue(site.recv).slot)) return undefined;
      if (idxForm.const !== 0) return undefined;
      const innermost = contributors[0]!;
      const indParam = innermost.loop.header.params[innermost.rec.index]!;
      if ((idxForm.atoms.get(indParam) ?? 0) !== 1) return undefined;
      preludes.set(prelude.condSlot, prelude);
      if (boundsEnvValue("RHO_BOUNDS_DUMP")) {
        console.error(`[bounds-dump] route-chain ${fn.name} site v${site.instr.id} checks=[${formatChecksDump(prelude.checks)}]`);
      }
    } else {
      // Route A: the length side of the window must be THIS site's
      // receiver — the ascending cap's len word or the descending seed's
      // len word (by the bindings' identity, since a per-access receiver
      // is a temp copy of the binding) — and the length must be stable
      // across the window.
      if (lenValue !== undefined) {
        if (rootValue(lenValue) !== rootValue(site.recv)) return undefined;
      } else if (descSeedForms.length > 0) {
        for (const seedForm of descSeedForms) {
          let tied = false;
          for (const [atom] of seedForm.atoms) {
            const seedRecv = facts.lenRecvOf(atom);
            if (seedRecv !== undefined && rootValue(seedRecv) === rootValue(site.recv)) {
              tied = true;
              break;
            }
          }
          if (!tied) return undefined;
        }
      } else {
        return undefined;
      }
      const recvRoot = rootValue(site.recv);
      // The stability stretch starts at the length read's own def — the
      // len word when the bound (or the descending seed) sat a constant
      // below it (its def is the earlier block, so the walk covers the
      // stretch the subtraction added).
      const seedLenAtom =
        descSeedForms[0] !== undefined
          ? [...descSeedForms[0]!.atoms.keys()].find((a) => facts.lenRecvOf(a) !== undefined)
          : undefined;
      const capAtom = capSpecs[0]?.atom ?? seedLenAtom ?? rootValue(contributors[0]!.rec.bound);
      // The length's establishment point: a build-law fact establishes at
      // its build loop's exit (everything before it is the build itself —
      // the pushes the stretch must not sweep); a read-style fact at its
      // own def.
      const established = facts.lenEstablishedAt(capAtom);
      const boundBlock = established ?? defBlockOf(capAtom);
      const capInstr = established === undefined && capAtom.kind === "instr" ? capAtom.instr : undefined;
      const sink = contributors[contributors.length - 1]!.loop.header;
      const rowSlots = new Set<number>([recvRoot.slot]);
      if (!lengthStable(contributors.map((c) => c.loop), [recvRoot], rowSlots, boundBlock, capInstr, sink)) {
        return undefined;
      }
    }

    // The symbolic gate: high end `1*lenValue + c` with `c <= -width`,
    // low end numeric >= 0. Ascending contributors seed the low end from
    // their numeric enter values and cap the high end at the condition's
    // length; descending contributors floor the low end at the condition's
    // numeric bound and cap the high end at the seed itself (the walk
    // descends from it). (The prelude route needs no length atom: its
    // runtime check is the gate — but its index is pinned to the bare
    // induction.)
    let lo = idxForm.const;
    for (let i = 0; i < contributors.length; i++) {
      const c = contributors[i]!;
      if (c.rec.ascending) {
        if (c.numeric !== undefined) {
          // The numeric interval's top caps the LOW end (the negative
          // coefficient carried it here): every body value sits at or
          // below bound-1, so the index's share of this carrier bottoms
          // at (bound-1)*coef.
          lo += (c.numeric.bound - 1) * c.coef;
          continue;
        }
        const enterArg = c.loop.enterEdge.args[c.rec.index];
        if (enterArg === undefined) return undefined;
        const seed = rangeForm(enterArg);
        const seedLo = seed !== undefined ? formNumeric(seed.lo) : undefined;
        const seedHi = seed !== undefined ? formNumeric(seed.hi) : undefined;
        if (seedLo === undefined || seedHi !== seedLo) {
          // The invariant seed: no numeric interval pins the enter value,
          // the runtime chain prices the low end (the seed's three regimes
          // — the negative seed's own first-access trap included), and
          // this site rides that chain. Route A's symbolic gate still
          // demands the numeric seed — the proof it owns refuses here.
          if (prelude === undefined) return undefined;
          continue;
        }
        lo += seedLo * c.coef;
      } else {
        lo += descFloors[i]! * c.coef;
      }
    }
    for (const r of rest) {
      const n = formNumeric(r.lo);
      if (n === undefined) return undefined;
      lo += n;
    }
    if (lo < 0) return undefined;

    if (prelude === undefined) {
      let hi: Form = formConst(idxForm.const);
      let capIdx = 0;
      for (let i = 0; i < contributors.length; i++) {
        const c = contributors[i]!;
        if (c.rec.ascending) {
          if (c.numeric !== undefined) {
            // The numeric interval's bottom rides the HIGH end (the
            // negative coefficient carried it here): the carrier's
            // share of the index tops at seed*coef.
            const scaled = formScale(formConst(c.numeric.seed), c.coef);
            if (scaled === undefined) return undefined;
            hi = formAdd(hi, scaled);
            continue;
          }
          const spec = capSpecs[capIdx++]!;
          // The pre-step cap, over the bound's own length value: ascending
          // strict `v <= bound - offset - 1`, inclusive `v <= bound - offset`.
          // The bound's own constant distance below the len word (the sliding
          // window's -4) rides the cap's constant, keeping the atom the len
          // word itself — the window gate's len-minus-index cancellation.
          const cap = formAdd(
            { atoms: new Map([[spec.atom, 1]]), const: 0 },
            formConst(-spec.k - c.rec.offset - (c.rec.strict ? 1 : 0)),
          );
          const scaled = formScale(cap, c.coef);
          if (scaled === undefined) return undefined;
          hi = formAdd(hi, scaled);
        } else {
          // The descending seed IS the window's top: the seed's own form
          // (the receiver's len word one constant below it, for `j =
          // a.len() - 1`) scales by the index coefficient unchanged.
          const scaled = formScale(descSeedForms[i]!, c.coef);
          if (scaled === undefined) return undefined;
          hi = formAdd(hi, scaled);
        }
      }
      for (const r of rest) hi = formAdd(hi, r.hi);
      const atoms = new Map(hi.atoms);
      // One length atom with coefficient 1, nothing else symbolic.
      if (atoms.size !== 1) return undefined;
      const [atom, coef] = [...atoms.entries()][0]!;
      if (!capAtoms.has(atom) || coef !== 1) return undefined;
      if (hi.const + (site.width - 1) >= 0) return undefined;
    }
    // The seed cross-check (the mutation gate): the facts interval must
    // not claim a low end past this proof's floor.
    if (factsLo !== undefined && factsLo > lo) return undefined;
    if (raw.func.includes("_unchecked")) return undefined;
    const renamed = renameUnchecked(raw.func);
    if (userFns.has(renamed)) {
      return undefined;
    }
    raw.func = renamed;
    raw.elided = true;
    result.renamed++;
    return renamed;
  };

  /** The window proof for one matched slice check group; marks it
   * deletable when it holds. */
  const proveSliceGroup = (group: SliceGroupMatch): boolean => {
    const enclosing = loopsByBlock.get(group.branchBlock.id) ?? [];

    // The spec-first consult for the check groups (the slice accesses'
    // checks ride groups, not rename-able sites): a grid window the
    // innermost loop's one-time chain prices deletes the group under that
    // chain — the strided-grid members and the compound windows the
    // linear chase cannot carry (`oRow + j`, the gemm's row walks). The
    // bare-index groups keep the routes below, byte for byte.
    const innermostE = enclosing[0];
    if (innermostE !== undefined) {
      const recE = inductionOfLoop(innermostE);
      if (recE !== undefined) {
        const indE = innermostE.header.params[recE.index]!;
        const winE = windowOf(group.idx, innermostE, indE);
        if (winE !== undefined && winE !== "bare") {
          const specE = preludeSpecOf(innermostE);
          if (specE !== undefined && specE.boundLen === undefined) {
            const rowRoot = rootValue(group.row);
            const checkE = specE.checks.find((c) => c.recvSlot === rowRoot.slot);
            if (
              checkE !== undefined &&
              checkE.baseSlot !== undefined &&
              checkE.baseSlot === baseRowOf(rootValue(winE.base)) &&
              checkE.scale === winE.scale &&
              checkE.stride === winE.stride
            ) {
              // The splice-point law: the prelude reads the receivers (and
              // the base) before the loop, so every row must already hold
              // its loop-entry value there — the same gate the insertion
              // re-runs, asked here so a body-homed carrier keeps its
              // checks whole.
              const mirWhileE = mirWhileByCond.get(specE.condSlot);
              const spliceOk =
                mirWhileE !== undefined &&
                specE.checks.every(
                  (c) =>
                    rowWrittenBefore(fn, mirWhileE, c.recvSlot) &&
                    (c.baseSlot === undefined || rowWrittenBefore(fn, mirWhileE, c.baseMirSlot ?? c.baseSlot)),
                );
              if (spliceOk) {
                preludes.set(specE.condSlot, specE);
                deletableGroups.add(group.branchBlock);
                if (boundsEnvValue("RHO_BOUNDS_DUMP")) {
                  console.error(`[bounds-dump] spec-delete ${fn.name} group b${group.branchBlock.id} loop b${innermostE.header.id} win={scale:${winE.scale},stride:${winE.stride},c:${(winE as { c?: number }).c}} checks=[${formatChecksDump(specE.checks)}]`);
                }
                return true;
              }
            }
          }
        }
      }
    }
    const idxForm = chaseIndex(group.idx, 0);
    if (idxForm === undefined) return false;
    const factsRange = facts.rangeOf(group.idx);
    const factsLo = factsRange !== undefined ? formNumeric(factsRange.lo) : undefined;
    // The contributors, as in proveAccess.
    interface Contributor {
      loop: OirLoop;
      rec: FactsInduction;
      coef: number;
    }
    const contributors: Contributor[] = [];
    const rest: { lo: Form; hi: Form }[] = [];
    for (const [atom, coef] of idxForm.atoms) {
      if (coef === 0) continue;
      const innermost = loopsByBlock.get(atom.block.id)?.[0];
      if (innermost === undefined) return false;
      const rec = inductionOfLoop(innermost);
      if (rec === undefined) return false;
      const param = innermost.header.params[rec.index]!;
      if (param !== atom) return false;
      contributors.push({ loop: innermost, rec, coef });
    }
    for (const [atom, coef] of idxForm.atoms) {
      if (contributors.some((c) => c.loop.header.params[c.rec.index] === atom)) continue;
      const rf = rangeForm(atom);
      if (rf === undefined) return false;
      const loScaled = formScale(rf.lo, coef);
      const hiScaled = formScale(rf.hi, coef);
      if (loScaled === undefined || hiScaled === undefined) return false;
      rest.push(coef >= 0 ? { lo: loScaled, hi: hiScaled } : { lo: hiScaled, hi: loScaled });
    }
    // The view's len word governs the check: the tie names the ROW (the
    // bound's lenRecvOf is the row value; the gate's atom is the len word
    // VALUE the groupGet defines).
    let prelude: PreludeSpec | undefined;
    let lenWord: OirValue | undefined;
    for (let i = 0; i < contributors.length; i++) {
      const c = contributors[i]!;
      if (!c.rec.ascending) return false;
      const boundRoot = rootValue(c.rec.bound);
      const len = facts.lenRecvOf(boundRoot);
      if (len !== undefined) {
        // The tie answers the ROW; the group's own len word must read the
        // same view binding — by the chased root rows' slots (a per-access
        // read rides a materialized group-row COPY of the binding), which
        // the row-stability gate below holds honest (no reassignment of
        // either row). A tie naming ANOTHER row is the mixed window: this
        // group's window rides the one-time prelude spelled against the
        // tie (sole innermost contributor only — the bare-index pin below
        // keeps the trap record exact).
        if (rootValue(len).slot !== rootValue(group.row).slot) {
          if (contributors.length !== 1) return false;
          prelude = preludeSpecOf(c.loop);
          if (prelude === undefined) return false;
          continue;
        }
        if (lenWord === undefined) lenWord = group.lenWord;
        continue;
      }
      if (contributors.length === 1 && i === contributors.length - 1) {
        prelude = preludeSpecOf(c.loop);
        if (prelude === undefined) return false;
        continue;
      }
      return false;
    }
    if (prelude !== undefined && lenWord !== undefined) return false;
    if (prelude !== undefined) {
      if (!prelude.checks.some((c) => c.recvSlot === rootValue(group.row).slot)) return false;
      const innermost = contributors[0]!;
      const indParam = innermost.loop.header.params[innermost.rec.index]!;
      if ((idxForm.atoms.get(indParam) ?? 0) !== 1 || idxForm.const !== 0) return false;
      preludes.set(prelude.condSlot, prelude);
    }
    // The low end: seeds and residuals, numeric.
    let lo = idxForm.const;
    for (const c of contributors) {
      const enterArg = c.loop.enterEdge.args[c.rec.index];
      if (enterArg === undefined) return false;
      const seed = rangeForm(enterArg);
      if (seed === undefined) return false;
      const seedLo = formNumeric(seed.lo);
      const seedHi = formNumeric(seed.hi);
      if (seedLo === undefined || seedHi !== seedLo) return false;
      lo += seedLo * c.coef;
    }
    for (const r of rest) {
      const n = formNumeric(r.lo);
      if (n === undefined) return false;
      lo += n;
    }
    if (lo < 0) return false;
    if (prelude === undefined) {
      // The gate against the view's own len word.
      let hi: Form = formConst(idxForm.const);
      for (const c of contributors) {
        const cap = formAdd({ atoms: new Map([[lenWord!, 1]]), const: 0 }, formConst(-c.rec.offset - (c.rec.strict ? 1 : 0)));
        const scaled = formScale(cap, c.coef);
        if (scaled === undefined) return false;
        hi = formAdd(hi, scaled);
      }
      for (const r of rest) hi = formAdd(hi, r.hi);
      const atoms = new Map(hi.atoms);
      const other = [...atoms.keys()].filter((a) => a !== lenWord);
      if (other.length > 0) return false;
      const coef = atoms.get(lenWord!) ?? 0;
      if (coef !== 1 || hi.const >= 0) return false;
      // The row's stability: no reassignment of the view binding across
      // the window (the len word would change under the walk). The stretch
      // starts at the tie's own length read.
      const boundRoot = rootValue(contributors[0]!.rec.bound);
      const boundBlock = defBlockOf(boundRoot);
      const boundInstr = boundRoot.kind === "instr" ? boundRoot.instr : undefined;
      const sink = contributors[contributors.length - 1]!.loop.header;
      const rowSlots = new Set<number>([rootValue(group.row).slot]);
      if (!lengthStable(contributors.map((c) => c.loop), [], rowSlots, boundBlock, boundInstr, sink)) return false;
    }
    if (factsLo !== undefined && factsLo > lo) return false;
    // The splice-point law: a prelude-carried group's checks may delete
    // only when the prelude CAN spell — every receiver row holds its
    // loop-entry value before the loop. A body-homed carrier (the
    // guarded-rebind join's spelling) initializes inside the body's arms,
    // so its prelude read would spell against a fresh row (the RC balance
    // verifier's dup-before-init); the group keeps its checks. The
    // len-word-gated groups (no prelude) splice nothing and stay.
    if (prelude !== undefined) {
      const mirWhile = mirWhileByCond.get(prelude.condSlot);
      if (mirWhile === undefined) return false;
      for (const c of prelude.checks) {
        if (!rowWrittenBefore(fn, mirWhile, c.recvSlot)) return false;
      }
    }
    deletableGroups.add(group.branchBlock);
    if (boundsEnvValue("RHO_BOUNDS_DUMP")) {
      console.error(`[bounds-dump] group-delete ${fn.name} group b${group.branchBlock.id}`);
    }
    return true;
  };

  for (const b of oir.blocks) {
    for (const s of b.instrs) {
      if (s.dead) continue;
      const site = classifyAccess(s);
      if (site !== undefined) proveAccess(site);
    }
    const group = matchSliceGroup(b);
    if (group !== undefined) proveSliceGroup(group);
  }

  deleteSliceCheckGroups(oir, deletableGroups, result);
  return [...preludes.values()];
}

/** The numeric bounds of a form when every atom resolves through
 * `facts.rangeOf` (the fixed-array gate's shape). */
function numericBounds(
  form: Form,
  rangeForm: (v: OirValue) => { lo: Form; hi: Form } | undefined,
): { lo: number; hi: number } | undefined {
  let lo = form.const;
  let hi = form.const;
  for (const [atom, coef] of form.atoms) {
    const rf = rangeForm(atom);
    if (rf === undefined) return undefined;
    const l = formNumeric(rf.lo);
    const h = formNumeric(rf.hi);
    if (l === undefined || h === undefined) return undefined;
    if (coef >= 0) {
      const lv = l * coef;
      const hv = h * coef;
      if (!Number.isSafeInteger(lv) || !Number.isSafeInteger(hv)) return undefined;
      lo += lv;
      hi += hv;
    } else {
      const lv = h * coef;
      const hv = l * coef;
      if (!Number.isSafeInteger(lv) || !Number.isSafeInteger(hv)) return undefined;
      lo += lv;
      hi += hv;
    }
  }
  return { lo, hi };
}

/**
 * Delete the proved slice check groups: the branch block jumps to its join
 * on the false edge, the true arm's blocks orphan (never materialized),
 * and the compare chain's defs die when their uses were confined to the
 * deleted groups (a GVN-shared compare another live group still reads
 * stays).
 */
function deleteSliceCheckGroups(oir: OirFunc, allowed: Set<OirBlock>, result: OirBoundsResult): void {
  if (allowed.size === 0) return;
  const matches: SliceGroupMatch[] = [];
  for (const block of oir.blocks) {
    if (!allowed.has(block)) continue;
    const group = matchSliceGroup(block);
    if (group === undefined) continue; // a rewrite already disturbed the shape
    matches.push(group);
  }
  for (const m of matches) {
    const joinEdges = m.join.edgesIn;
    const idx = joinEdges.indexOf(m.thenEdge);
    if (idx >= 0) joinEdges.splice(idx, 1);
    m.branchBlock.term = { k: "jump", edge: m.elseEdge };
    for (const s of m.thenEdge.succ.instrs) s.dead = true;
    result.sliceChecksDeleted++;
  }
  // Dead-mark the compare chain to the fixpoint: a def whose every live
  // use was inside a deleted group dies; the `or` dies once its compare
  // operands do, the len word's groupGet once its readers do.
  const candidates = new Set<OirInstr>();
  for (const m of matches) {
    candidates.add(m.condDef);
    candidates.add(m.geDef);
    candidates.add(m.ltDef);
    candidates.add(m.lenGet);
  }
  for (;;) {
    let changed = false;
    const uses = new Map<OirValue, number>();
    for (const b of oir.blocks) {
      for (const s of b.instrs) {
        if (s.dead) continue;
        for (const o of s.operands) {
          if (o.kind !== "instr" || o.instr === undefined) continue;
          if (!candidates.has(o.instr)) continue;
          uses.set(o, (uses.get(o) ?? 0) + 1);
        }
      }
      const t = b.term;
      if (t === null) continue;
      if (t.k === "branch") {
        const condDef = t.cond.kind === "instr" ? t.cond.instr : undefined;
        if (condDef !== undefined && candidates.has(condDef)) {
          uses.set(t.cond, (uses.get(t.cond) ?? 0) + 1);
        }
      }
    }
    for (const d of candidates) {
      if (d.dead || d.dst === null) continue;
      if ((uses.get(d.dst) ?? 0) === 0) {
        d.dead = true;
        changed = true;
      }
    }
    if (!changed) break;
  }
}

/* ------------------------------------------------------------------ */
/* The prelude materialization (on the legalized body)                 */
/* ------------------------------------------------------------------ */

interface PreludeSpec {
  /** The `while` node's condition slot — the match key on the legalized
   * body (each condition names one def, each def one slot). */
  condSlot: number;
  /** The compare's shape: strict bounds trap when `len < bound`, inclusive
   * bounds when `len <= bound` (the inclusive loop runs iteration
   * `bound`, where the index equals the length). */
  strict: boolean;
  /** The induction's constant seed — the range the loop tree states. Zero
   * spells the bare-counter chain (one compare, the first out-of-range
   * index is the length itself); a positive seed `s` spells the
   * two-compare chain that names `max(s, len)` as the first out-of-range
   * index, exactly what the checked spelling traps on. Undefined-meaning
   * zero when `seedSlot` rides: the invariant-seed chain reads the seed's
   * own row instead. */
  seedConst: number;
  /** The invariant seed's row: a seed the loop tree cannot pin to one
   * number, whose value one row holds at the splice point (its root
   * defined outside the loop — a parameter, or a dominating def). The
   * chain reads the row once and spells the checked spelling's
   * three-regime decision — the negative seed's own first-access trap
   * included — where the constant chains spell the constant regimes.
   * Undefined for the constant seeds. */
  seedSlot?: number;
  /** The loop's twin counters: the carried values that step exactly +1 on
   * every natural latch from the same seed the induction seeds from. A
   * site whose bare index rides one renames under this spec's chain (the
   * shared-seed law); undefined when the loop carries none. */
  twins?: OirValue[];
  checks: PreludeCheck[];
  /** The mixed window's bound: the loop's own condition ties ANOTHER
   * receiver's length (`i < a.len()`, the tie's constant distance below
   * the len word included), and the condition-region def re-executes per
   * iteration — the chain spells its own one-time read of that receiver
   * (minus the distance) instead of naming a slot. Undefined when the
   * bound rides a slot or a constant. */
  boundLen?: { recvSlot: number; lenKind: "call" | "groupGet"; dist: number };
}

interface PreludeCheck {
  recvSlot: number;
  /** The length read: a `rho_array_len` call, or the view's member-2
   * `groupGet` for a slice receiver. */
  lenKind: "call" | "groupGet";
  boundSlot: number | undefined;
  boundConst: number | undefined;
  spanStart: number;
  /** The receiver's first access position in the body's execution order
   * (the tie breaker when two receivers' lengths are equal). */
  order: number;
  /** The compound window's base: the loop-invariant value the access's
   * index adds to the bare induction (`a[base + i]`, the gemm's row walk
   * `a[aBase + p]`), held by this row at the splice point. Undefined for
   * the bare-counter window (today's chain, byte-identical). */
  baseSlot?: number;
  /** The strided-grid members (present with baseSlot): the index composes
   * `base * scale + (c + counter) * stride` with numeric `stride >= 1` and
   * `scale != 0`; the degenerate compound window rides scale 1, stride 1.
   * Undefined-scale == 1 for the plain compound shape. */
  scale?: number;
  stride?: number;
  /** The receiver's accesses' grid positions 0..C (consecutive, ascending
   * in execution order), each carrying its access's trap span. Present
   * with baseSlot; the plain compound shape carries the one-element
   * array. */
  spans?: number[];
  /** The window's width in len-word units: the access fails exactly when
   * its index exceeds `lenWord - width` (the method surface's K-unit
   * windows — loadI16 rides 2). Undefined == 1. */
  width?: number;
  /** The base's row in the pre-legalization body (the carried MIR slot
   * for a block argument) — the row the consult-time splice gates judge.
   * Undefined == baseSlot. */
  baseMirSlot?: number;
}

/**
 * Insert the one-time bound checks before their `while` nodes on the
 * legalized body. The while node's condition slot is the match key: each
 * condition names one def and each def one slot, so a slot names at most
 * one loop (a collision refuses every spec — never a wrong insertion).
 */
/** Whether one row is WRITTEN anywhere on the execution path before one
 * `while` node: the prefixes of every list containing it, root first —
 * a write in a sibling arm or a past loop's body never dominates the
 * node, and the walk counts only what the prefixes spell. A write is
 * any producer's own dst row (the def's value identity: the row the
 * hoist's plan pins for an instruction value IS its defining
 * instruction's dst, so the def preceding the node in domination order
 * answers yes) plus a declare-with-init; a bare declare writes nothing.
 * The pre-loop splices (this pass's check-group prelude, the hoist's
 * header reads) read their receiver rows at the splice point, and a
 * BODY-homed carrier — the guarded-rebind join's spelling, whose
 * carrier initializes inside the body's arms — has a fresh row there.
 * Reading it would spell the splice against a zero (the shape the RC
 * balance verifier refuses as dup-before-init), so the splicers ask
 * this first and stand down. */
export function rowWrittenBefore(fn: IrFunc, whileNode: IrInstr, row: number): boolean {
  // A parameter row is initialized by the calling ABI before any body
  // instruction runs — the walk finds no store for it and would wrongly
  // refuse.
  if (fn.locals.find((l) => l.index === row)?.isParam) return true;
  const body = fn.body;
  const writes = (list: IrInstr[], from: number, to: number): boolean => {
    for (let i = from; i < to; i++) {
      const ins = list[i]!;
      // Every producer kind writes its own dst row (binop, dup, loadField,
      // const, the call's optional result, ... storeLocal included); a
      // declare with an init consumes the init into the row, a bare declare
      // writes nothing.
      const d = (ins as { dst?: unknown }).dst;
      if (typeof d === "number" && d === row) return true;
      if (ins.k === "declareLocal" && ins.local === row && ins.init !== undefined) return true;
    }
    return false;
  };
  const walk = (list: IrInstr[], path: { list: IrInstr[]; at: number }[]): boolean => {
    for (let i = 0; i < list.length; i++) {
      const instr = list[i]!;
      if (instr === whileNode) {
        for (const f of path) {
          if (writes(f.list, 0, f.at)) return true;
        }
        return writes(list, 0, i);
      }
      if (instr.k === "if") {
        if (walk(instr.then, [...path, { list, at: i }])) return true;
        if (walk(instr.else, [...path, { list, at: i }])) return true;
      } else if (instr.k === "while") {
        if (walk(instr.condInstrs, [...path, { list, at: i }])) return true;
        // The enclosing loop's condition region runs before every body
        // iteration, so its writes precede anything in the body — the
        // legalizer homes the loop-header joins there (the carried rows'
        // hand-offs). When this while IS the node, its own condition
        // region has not run at the splice point and must not count.
        const condFrame =
          instr === whileNode ? [] : [{ list: instr.condInstrs, at: instr.condInstrs.length }];
        if (walk(instr.body, [...path, { list, at: i }, ...condFrame])) return true;
      } else if (instr.k === "switch") {
        // Arms are exclusive: only the arm holding the node is on its path,
        // and a sibling arm's writes never dominate it — the descent treats
        // each arm as its own walk with the same prefix frame.
        for (const c of instr.cases) {
          if (walk(c.body, [...path, { list, at: i }])) return true;
        }
        if (walk(instr.fallback, [...path, { list, at: i }])) return true;
      } else if (instr.k === "blockScope") {
        if (walk(instr.body, [...path, { list, at: i }])) return true;
      }
    }
    return false;
  };
  return walk(body, []);
}

function insertPreludes(fn: IrFunc, specs: PreludeSpec[]): number {
  if (specs.length === 0) return 0;
  const byCondSlot = new Map<number, PreludeSpec>();
  for (const spec of specs) {
    if (byCondSlot.has(spec.condSlot)) {
      return 0; // ambiguous key: refuse every spec, keep every check
    }
    byCondSlot.set(spec.condSlot, spec);
  }
  const fresh = (name: string): number => {
    // The next free row is the table's own length: the push keeps the
    // index fields and the array positions in lockstep (the wasm emitter
    // indexes locals by the row's `index` field, so a gap is a missing
    // row, not a spare).
    const index = fn.locals.length;
    const row: IrLocal = {
      index,
      name: `oir$pre${index}${name}`,
      type: I32_TYPE,
      wasm: "i32",
      heap: false,
      isParam: false,
      isTemp: true,
    };
    fn.locals.push(row);
    return index;
  };
  let inserted = 0;
  const walk = (list: IrInstr[]): void => {
    for (let i = 0; i < list.length; i++) {
      const instr = list[i]!;
      if (instr.k === "while") {
        const spec = byCondSlot.get(instr.cond);
        // The splice-point law: the prelude reads the receivers before the
        // loop, so every one of them must already hold its loop-entry value
        // there. A body-homed carrier (the guarded-rebind join's spelling)
        // initializes inside the body; its prelude stands down and the
        // checks stay in-loop.
        const gateOk =
          spec !== undefined &&
          spec.checks.every(
            (c) =>
              rowWrittenBefore(fn, instr, c.recvSlot) &&
              (c.baseSlot === undefined || rowWrittenBefore(fn, instr, c.baseSlot)),
          ) &&
          (spec.boundLen === undefined || rowWrittenBefore(fn, instr, spec.boundLen.recvSlot)) &&
          (spec.seedSlot === undefined || rowWrittenBefore(fn, instr, spec.seedSlot));
        if (gateOk) {
          const pre = spellPrelude(spec, fresh);
          list.splice(i, 0, ...pre);
          i += pre.length;
          inserted++;
        }
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "switch") {
        for (const c of instr.cases) walk(c.body);
        walk(instr.fallback);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  walk(fn.body);
  return inserted;
}

/** Spell one prelude: the length reads, the compare chain, the trap arm(s)
 * — the checked spelling's own first-trap record, decided at runtime where
 * two receivers' lengths order the first trap. */
function spellPrelude(spec: PreludeSpec, fresh: (name: string) => number): IrInstr[] {
  const out: IrInstr[] = [];
  const lens = spec.checks.map((c) => {
    const tL = fresh("len");
    if (c.lenKind === "groupGet") {
      out.push({ k: "groupGet", dst: tL, src: c.recvSlot, member: 2, wasm: "i32" });
    } else {
      // The lowerer's own len-read spelling: a receiver temp load, then
      // the call — rc-insert judges the site exactly like every len read
      // it already sees (the temp's load becomes the borrow, the binding
      // keeps its reference).
      const tR = fresh("recv");
      out.push({ k: "loadLocal", dst: tR, src: c.recvSlot, wasm: "i32" });
      out.push({ k: "call", dst: tL, func: "rho_array_len", args: [tR] });
    }
    return { tL, check: c };
  });
  // The mixed window's bound: one fresh length read of the tied receiver
  // (the loop's condition re-reads it per iteration; the chain compares
  // against the same value once), minus the tie's constant distance below
  // the len word. Spelled once per spec — every check compares the same
  // temp.
  let boundTempMemo: number | undefined;
  const boundOf = (check: PreludeCheck): number => {
    if (spec.boundLen !== undefined) {
      if (boundTempMemo !== undefined) return boundTempMemo;
      const tR = fresh("brecv");
      const tB = fresh("bnd");
      if (spec.boundLen.lenKind === "groupGet") {
        out.push({ k: "groupGet", dst: tB, src: spec.boundLen.recvSlot, member: 2, wasm: "i32" });
      } else {
        out.push({ k: "loadLocal", dst: tR, src: spec.boundLen.recvSlot, wasm: "i32" });
        out.push({ k: "call", dst: tB, func: "rho_array_len", args: [tR] });
      }
      if (spec.boundLen.dist > 0) {
        const tD = fresh("bdst");
        const tS = fresh("bsub");
        out.push({ k: "const", dst: tD, wasm: "i32", value: spec.boundLen.dist });
        out.push({ k: "binop", dst: tS, op: "sub", wasm: "i32", lhs: tB, rhs: tD });
        boundTempMemo = tS;
      } else if (spec.boundLen.dist < 0) {
        const tD = fresh("bdst");
        const tS = fresh("badd");
        out.push({ k: "const", dst: tD, wasm: "i32", value: -spec.boundLen.dist });
        out.push({ k: "binop", dst: tS, op: "add", wasm: "i32", lhs: tB, rhs: tD });
        boundTempMemo = tS;
      } else {
        boundTempMemo = tB;
      }
      return boundTempMemo;
    }
    if (check.boundConst !== undefined) {
      const tB = fresh("bnd");
      out.push({ k: "const", dst: tB, wasm: "i32", value: check.boundConst });
      return tB;
    }
    return check.boundSlot!;
  };
  // The trap arm for one receiver: (kind 1, index, len, span, 0, 0) — the
  // checked spelling's own record. A bare counter seeded at 0 traps with
  // the index word the length itself; a positive seed `s` traps with
  // `max(s, len)` — the seed when the walk starts past the length, the
  // length otherwise.
  const trapArmSpan = (tI: number, tL: number, spanStart: number): IrInstr[] => {
    const k1 = fresh("kind");
    const kS = fresh("span");
    const z0 = fresh("zero");
    return [
      { k: "const", dst: k1, wasm: "i32", value: TRAP_KIND_INDEX_OOB },
      { k: "const", dst: kS, wasm: "i32", value: spanStart },
      { k: "const", dst: z0, wasm: "i32", value: 0 },
      { k: "call", func: "__rho_trap", args: [k1, tI, tL, kS, z0, z0] },
    ];
  };
  const trapArm = (tI: number, tL: number, check: PreludeCheck): IrInstr[] => trapArmSpan(tI, tL, check.spanStart);
  const cmpOp = spec.strict ? "lt" : "le";
  // The compound windows (`a[base + i]`, the gemm's row walks): the
  // checked spelling's first out-of-range access is decided by the base
  // against the length, then by the walk crossing the length inside the
  // bound — the chain spells exactly that decision, record for record.
  // Per receiver: fail-at-zero = `base <_s 0 || base >=_u len` (the first
  // access's own index word IS the base), else cross = `len - base` cmpOp
  // bound (the walk reaches p = len - base, whose index word is the
  // length). The whole decision is gated on the loop's own entry condition
  // (0 cmpOp bound) — an empty range never traps, exactly the checked
  // spelling's answer. The walk's unsigned arithmetic cannot wrap past the
  // length first: the signed wrap needs p >= 2^31 - base, and the cross
  // fires at p = len - base <= 2^31 - 1 - base, strictly earlier.
  if (spec.checks.some((c) => c.baseSlot !== undefined)) {
    // The strided-grid chain: any check riding a non-degenerate grid — a
    // scale, a stride, or more than one grid position — spells the grid's
    // own decision (the branch below keeps the plain compound chain byte
    // for byte).
    const gridShaped = spec.checks.some(
      (c) => (c.scale ?? 1) !== 1 || (c.stride ?? 1) !== 1 || (c.spans?.length ?? 1) > 1,
    );
    if (gridShaped) {
      // The strided-grid chain (`base*scale + (c + counter)*stride`,
      // stride >= 1 numeric, the receiver's grid positions 0..C
      // consecutive ascending): the checked spelling's first out-of-range
      // access is the grid's TOP position at the first counter that
      // crosses. q = ceil((len - base*scale)/stride) — the unsigned ceil
      // the per-element ladder's first failure computes — names that
      // counter, and the record's index word is `base*scale + q*stride`:
      // the position the walk lands on, wrapping exactly as the checked
      // spelling's own multiply-add wraps. The arms, in the checked
      // spelling's execution order: the negative base (the first access,
      // p=0 at position 0 — word = the base); the all-fail base (word =
      // the base); the first crossing AT p=0 (q <= C — word =
      // base*scale + q*stride, span = that position's); and the mid-walk
      // cross (word = base*scale + q*stride, span = the top position's).
      // The whole decision gates on the loop's own entry condition
      // (0 cmpOp bound) — an empty range never traps, exactly the checked
      // spelling's answer.
      const zero = fresh("gz");
      out.push({ k: "const", dst: zero, wasm: "i32", value: 0 });
      interface GridArm {
        tBase: number;
        tLen: number;
        tNeg: number;
        tAll: number;
        tZa: number;
        tQ: number;
        tD: number;
        tCross: number;
        tWord: number;
        tTh: number;
        tQS: number;
        tHiC: number;
        check: PreludeCheck;
      }
      const arms = spec.checks.map((check, i): GridArm => {
        const stride = check.stride ?? 1;
        const scale = check.scale ?? 1;
        const top = (check.spans?.length ?? 1) - 1;
        const tLoad = fresh("gbase");
        out.push({ k: "loadLocal", dst: tLoad, src: check.baseSlot!, wasm: "i32" });
        let tBase = tLoad;
        if (scale !== 1) {
          const tScale = fresh("gscale");
          out.push({ k: "const", dst: tScale, wasm: "i32", value: scale });
          const tScaled = fresh("gbs");
          out.push({ k: "binop", dst: tScaled, op: "mul", wasm: "i32", lhs: tLoad, rhs: tScale });
          tBase = tScaled;
        }
        const tLen = lens[i]!.tL;
        const width = check.width ?? 1;
        // The threshold the checked compare spells: the access fails
        // exactly when `idx >_s lenWord - width` (the group's own compare,
        // spelled with the same operands the check named).
        const tTh = fresh("gth");
        const tWc = fresh("gwc");
        out.push({ k: "const", dst: tWc, wasm: "i32", value: width });
        out.push({ k: "binop", dst: tTh, op: "sub", wasm: "i32", lhs: tLen, rhs: tWc });
        const tNeg = fresh("gneg");
        out.push({ k: "binop", dst: tNeg, op: "lt", wasm: "i32", lhs: tBase, rhs: zero });
        const tAll = fresh("gall");
        out.push({ k: "binop", dst: tAll, op: "gt", wasm: "i32", lhs: tBase, rhs: tTh });
        const tHiC = fresh("ghc");
        out.push({ k: "const", dst: tHiC, wasm: "i32", value: (top * stride) | 0 });
        const tHigh = fresh("ghigh");
        out.push({ k: "binop", dst: tHigh, op: "add", wasm: "i32", lhs: tBase, rhs: tHiC });
        // The unsigned gate: SOME grid position fails at p=0 exactly when
        // the top position's unsigned index passes the threshold (the
        // positions ascend; the signed decision which one fires first is
        // the chain's own).
        const tP0 = fresh("gp0");
        out.push({ k: "binop", dst: tP0, op: "gt_u", wasm: "i32", lhs: tHigh, rhs: tTh });
        const tOr = fresh("gor");
        out.push({ k: "binop", dst: tOr, op: "or", wasm: "i32", lhs: tAll, rhs: tP0 });
        const tZa = fresh("gza");
        out.push({ k: "binop", dst: tZa, op: "or", wasm: "i32", lhs: tNeg, rhs: tOr });
        const tLr = fresh("glr");
        out.push({ k: "binop", dst: tLr, op: "sub", wasm: "i32", lhs: tLen, rhs: tBase });
        let tLr2 = tLr;
        if (width !== 1) {
          const tW1 = fresh("gw1");
          out.push({ k: "const", dst: tW1, wasm: "i32", value: width - 1 });
          const tSub = fresh("glr2");
          out.push({ k: "binop", dst: tSub, op: "sub", wasm: "i32", lhs: tLr, rhs: tW1 });
          tLr2 = tSub;
        }
        const tS1 = fresh("gs1");
        out.push({ k: "const", dst: tS1, wasm: "i32", value: stride - 1 });
        const tT = fresh("gt");
        out.push({ k: "binop", dst: tT, op: "add", wasm: "i32", lhs: tLr2, rhs: tS1 });
        const tS = fresh("gs");
        out.push({ k: "const", dst: tS, wasm: "i32", value: stride });
        const tQ = fresh("gq");
        out.push({ k: "binop", dst: tQ, op: "udiv", wasm: "i32", lhs: tT, rhs: tS });
        const tQC = fresh("gqc");
        out.push({ k: "const", dst: tQC, wasm: "i32", value: top });
        const tD = fresh("gd");
        out.push({ k: "binop", dst: tD, op: "sub", wasm: "i32", lhs: tQ, rhs: tQC });
        const tQS = fresh("gqs");
        out.push({ k: "binop", dst: tQS, op: "mul", wasm: "i32", lhs: tQ, rhs: tS });
        const tWord = fresh("gword");
        out.push({ k: "binop", dst: tWord, op: "add", wasm: "i32", lhs: tBase, rhs: tQS });
        const tCross = fresh("gcross");
        out.push({ k: "binop", dst: tCross, op: cmpOp, wasm: "i32", lhs: tD, rhs: boundOf(check) });
        return { tBase, tLen, tNeg, tAll, tZa, tQ, tD, tCross, tWord, tTh, tQS, tHiC, check };
      });
      const spanAt = (arm: GridArm, c: number): number => arm.check.spans?.[c] ?? arm.check.spanStart;
      // The first-failing-position decision: the chain walks the grid
      // positions in the body's execution order, spelling each access's
      // OWN compares (the negative side and the high side against the
      // same threshold the checked compare named) — the record names the
      // first position whose compare holds, word for word, in every
      // regime the wrapping arithmetic can spell. `atP0` spells the
      // p=0 words (`base*scale + c*stride`); the cross spells the p*
      // words (`base*scale + c*stride + q*stride - C*stride`, wrapping
      // exactly as the checked spelling's multiply-add wraps).
      const failChain = (arm: GridArm, atP0: boolean, from: number): IrInstr[] => {
        const top = (arm.check.spans?.length ?? 1) - 1;
        const wordOf = (c: number, into: IrInstr[]): number => {
          if (atP0) {
            if (c === 0) return arm.tBase;
            const tC = fresh("gwc0");
            into.push({ k: "const", dst: tC, wasm: "i32", value: (c * arm.check.stride!) | 0 });
            const tW = fresh("gwd0");
            into.push({ k: "binop", dst: tW, op: "add", wasm: "i32", lhs: arm.tBase, rhs: tC });
            return tW;
          }
          if (c === top) return arm.tWord;
          const tC = fresh("gwcc");
          into.push({ k: "const", dst: tC, wasm: "i32", value: (c * arm.check.stride!) | 0 });
          const tW1 = fresh("gwdc");
          into.push({ k: "binop", dst: tW1, op: "add", wasm: "i32", lhs: arm.tBase, rhs: tC });
          const tW2 = fresh("gwdq");
          into.push({ k: "binop", dst: tW2, op: "add", wasm: "i32", lhs: tW1, rhs: arm.tQS });
          const tW = fresh("gwd");
          into.push({ k: "binop", dst: tW, op: "sub", wasm: "i32", lhs: tW2, rhs: arm.tHiC });
          return tW;
        };
        const build = (c: number): IrInstr[] => {
          const list: IrInstr[] = [];
          const tW = wordOf(c, list);
          const tNeg = fresh("gfn");
          const tHigh = fresh("gfh");
          const tFail = fresh("gff");
          list.push({ k: "binop", dst: tNeg, op: "lt", wasm: "i32", lhs: tW, rhs: zero });
          list.push({ k: "binop", dst: tHigh, op: "gt", wasm: "i32", lhs: tW, rhs: arm.tTh });
          list.push({ k: "binop", dst: tFail, op: "or", wasm: "i32", lhs: tNeg, rhs: tHigh });
          const thenArm = trapArmSpan(tW, arm.tLen, spanAt(arm, c));
          if (c >= top) {
            list.push({ k: "if", cond: tFail, then: thenArm, else: [] });
          } else {
            list.push({ k: "if", cond: tFail, then: thenArm, else: build(c + 1) });
          }
          return list;
        };
        return build(from);
      };
      const p0Arm = (arm: GridArm): IrInstr[] => failChain(arm, true, 1);
      const zaArm = (arm: GridArm): IrInstr[] => [
        {
          k: "if",
          cond: arm.tNeg,
          then: trapArmSpan(arm.tBase, arm.tLen, spanAt(arm, 0)),
          else: [
            {
              k: "if",
              cond: arm.tAll,
              then: trapArmSpan(arm.tBase, arm.tLen, spanAt(arm, 0)),
              else: p0Arm(arm),
            },
          ],
        },
      ];
      const crossArm = (arm: GridArm): IrInstr[] => failChain(arm, false, 0);
      const tRun = fresh("grun");
      out.push({ k: "binop", dst: tRun, op: cmpOp, wasm: "i32", lhs: zero, rhs: boundOf(arms[0]!.check) });
      if (arms.length === 1) {
        const arm = arms[0]!;
        out.push({
          k: "if",
          cond: tRun,
          then: [
            {
              k: "if",
              cond: arm.tZa,
              then: zaArm(arm),
              else: [{ k: "if", cond: arm.tCross, then: crossArm(arm), else: [] }],
            },
          ],
          else: [],
        });
        return out;
      }
      // Two receivers: the checked spelling's first trap is the smaller
      // first-failing counter — a p=0 failure beats everything, the
      // crosses order by q - C, a tie breaks to the body-first receiver's
      // access (the checks ride the sort's order).
      const a0 = arms[0]!;
      const a1 = arms[1]!;
      const tDlt = fresh("gdlt");
      const tDgt = fresh("gdgt");
      out.push({ k: "binop", dst: tDlt, op: "lt", wasm: "i32", lhs: a0.tD, rhs: a1.tD });
      out.push({ k: "binop", dst: tDgt, op: "gt", wasm: "i32", lhs: a0.tD, rhs: a1.tD });
      const tieFirst = a0.check.order <= a1.check.order ? a0 : a1;
      out.push({
        k: "if",
        cond: tRun,
        then: [
          {
            k: "if",
            cond: a0.tZa,
            then: zaArm(a0),
            else: [
              {
                k: "if",
                cond: a1.tZa,
                then: zaArm(a1),
                else: [
                  {
                    k: "if",
                    cond: a0.tCross,
                    then: [
                      {
                        k: "if",
                        cond: a1.tCross,
                        then: [
                          {
                            k: "if",
                            cond: tDlt,
                            then: crossArm(a0),
                            else: [{ k: "if", cond: tDgt, then: crossArm(a1), else: crossArm(tieFirst) }],
                          },
                        ],
                        else: crossArm(a0),
                      },
                    ],
                    else: [{ k: "if", cond: a1.tCross, then: crossArm(a1), else: [] }],
                  },
                ],
              },
            ],
          },
        ],
        else: [],
      });
      return out;
    }
    const bases = spec.checks.map((c) => {
      const tBase = fresh("cbase");
      out.push({ k: "loadLocal", dst: tBase, src: c.baseSlot!, wasm: "i32" });
      return tBase;
    });
    const dists: number[] = [];
    const tRun = fresh("crun");
    const z0 = fresh("czero");
    out.push({ k: "const", dst: z0, wasm: "i32", value: 0 });
    out.push({ k: "binop", dst: tRun, op: cmpOp, wasm: "i32", lhs: z0, rhs: boundOf(spec.checks[0]!) });
    const za = spec.checks.map((c, i) => {
      const tNeg = fresh("cneg");
      const tZero = fresh("cz");
      out.push({ k: "const", dst: tZero, wasm: "i32", value: 0 });
      out.push({ k: "binop", dst: tNeg, op: "lt", wasm: "i32", lhs: bases[i]!, rhs: tZero });
      const tHigh = fresh("chigh");
      out.push({ k: "binop", dst: tHigh, op: "ge_u", wasm: "i32", lhs: bases[i]!, rhs: lens[i]!.tL });
      const tZa = fresh("cza");
      out.push({ k: "binop", dst: tZa, op: "or", wasm: "i32", lhs: tNeg, rhs: tHigh });
      return tZa;
    });
    const cross = spec.checks.map((c, i) => {
      const tD = fresh("cdst");
      out.push({ k: "binop", dst: tD, op: "sub", wasm: "i32", lhs: lens[i]!.tL, rhs: bases[i]! });
      const tC = fresh("ccross");
      out.push({ k: "binop", dst: tC, op: cmpOp, wasm: "i32", lhs: tD, rhs: boundOf(c) });
      dists[i] = tD;
      return tC;
    });
    const fails = spec.checks.map((_, i) => {
      const tF = fresh("cfail");
      out.push({ k: "binop", dst: tF, op: "or", wasm: "i32", lhs: za[i]!, rhs: cross[i]! });
      return tF;
    });
    const zeroArm = (i: number): IrInstr[] => trapArm(bases[i]!, lens[i]!.tL, spec.checks[i]!);
    const crossArm = (i: number): IrInstr[] => trapArm(lens[i]!.tL, lens[i]!.tL, spec.checks[i]!);
    if (spec.checks.length === 1) {
      out.push({
        k: "if",
        cond: tRun,
        then: [{ k: "if", cond: za[0]!, then: zeroArm(0), else: [{ k: "if", cond: cross[0]!, then: crossArm(0), else: [] }] }],
        else: [],
      });
      return out;
    }
    // Two receivers: the checked spelling's first trap is the smaller
    // first-failing p — fail-at-zero (p = 0) beats everything, the
    // cross's p = len - base orders the rest, a tie breaks to the
    // body-first receiver's access (the checks ride the sort's order).
    const tAny = fresh("cany");
    out.push({ k: "binop", dst: tAny, op: "or", wasm: "i32", lhs: fails[0]!, rhs: fails[1]! });
    const tDlt = fresh("clt");
    const tDgt = fresh("cgt");
    out.push({ k: "binop", dst: tDlt, op: "lt", wasm: "i32", lhs: dists[0]!, rhs: dists[1]! });
    out.push({ k: "binop", dst: tDgt, op: "gt", wasm: "i32", lhs: dists[0]!, rhs: dists[1]! });
    out.push({
      k: "if",
      cond: tRun,
      then: [
        {
          k: "if",
          cond: tAny,
          then: [
            {
              k: "if",
              cond: za[0]!,
              then: zeroArm(0),
              else: [
                {
                  k: "if",
                  cond: za[1]!,
                  then: zeroArm(1),
                  else: [
                    {
                      k: "if",
                      cond: fails[0]!,
                      then: [
                        {
                          k: "if",
                          cond: fails[1]!,
                          then: [
                            { k: "if", cond: tDlt, then: crossArm(0), else: [{ k: "if", cond: tDgt, then: crossArm(1), else: crossArm(0) }] },
                          ],
                          else: crossArm(0),
                        },
                      ],
                      else: crossArm(1),
                    },
                  ],
                },
              ],
            },
          ],
          else: [],
        },
      ],
      else: [],
    });
    return out;
  }
  if (spec.checks.length === 1) {
    const { tL, check } = lens[0]!;
    const tB = boundOf(check);
    if (spec.seedSlot !== undefined) {
      // The invariant-seed chain: the seed rides one row the splice point
      // holds, so the chain reads it once and spells the checked
      // spelling's three regimes — a NEGATIVE seed traps on the seed
      // itself at the first access (the run gate decides); a seed past
      // the length traps on the seed when the walk runs; an in-range seed
      // traps on the length when the walk reaches it. Empty ranges
      // (`bound <= max(seed, len)` in every regime) keep every arm
      // silent — exactly the checked spelling's answer.
      const zero = fresh("zero");
      out.push({ k: "const", dst: zero, wasm: "i32", value: 0 });
      const tS = fresh("seed");
      out.push({ k: "loadLocal", dst: tS, src: spec.seedSlot, wasm: "i32" });
      const tNeg = fresh("seedNeg");
      out.push({ k: "binop", dst: tNeg, op: "lt", wasm: "i32", lhs: tS, rhs: zero });
      const tRun = fresh("seedRun");
      out.push({ k: "binop", dst: tRun, op: cmpOp, wasm: "i32", lhs: tS, rhs: tB });
      const tLs = fresh("cmpLs");
      out.push({ k: "binop", dst: tLs, op: "lt", wasm: "i32", lhs: tL, rhs: tS });
      const tC2 = fresh("cmp");
      out.push({ k: "binop", dst: tC2, op: cmpOp, wasm: "i32", lhs: tL, rhs: tB });
      out.push({
        k: "if",
        cond: tNeg,
        then: [{ k: "if", cond: tRun, then: trapArm(tS, tL, check), else: [] }],
        else: [
          {
            k: "if",
            cond: tLs,
            then: [{ k: "if", cond: tRun, then: trapArm(tS, tL, check), else: [] }],
            else: [{ k: "if", cond: tC2, then: trapArm(tL, tL, check), else: [] }],
          },
        ],
      });
      return out;
    }
    if (spec.seedConst > 0) {
      // The equivalent range `s..bound` (or `s..=bound`): the checked
      // spelling's first out-of-range access is at `max(s, len)`, so the
      // chain decides exactly that — when the length sits below the seed
      // the first access itself is out of range (record index = the
      // seed); otherwise the walk reaches the length (record index = the
      // length). Both trap conditions ride the bound compare's own shape,
      // and the seed-vs-length branch never traps unless the bound
      // compare holds, so an empty range (`bound <= max(s, len)`) never
      // traps — exactly the checked spelling's answer.
      const tS = fresh("seed");
      out.push({ k: "const", dst: tS, wasm: "i32", value: spec.seedConst });
      const tLs = fresh("cmpLs");
      out.push({ k: "binop", dst: tLs, op: "lt", wasm: "i32", lhs: tL, rhs: tS });
      const tC = fresh("cmpSeed");
      out.push({ k: "binop", dst: tC, op: cmpOp, wasm: "i32", lhs: tS, rhs: tB });
      const tC2 = fresh("cmp");
      out.push({ k: "binop", dst: tC2, op: cmpOp, wasm: "i32", lhs: tL, rhs: tB });
      out.push({
        k: "if",
        cond: tLs,
        then: [{ k: "if", cond: tC, then: trapArm(tS, tL, check), else: [] }],
        else: [{ k: "if", cond: tC2, then: trapArm(tL, tL, check), else: [] }],
      });
      return out;
    }
    const tC = fresh("cmp");
    out.push({ k: "binop", dst: tC, op: cmpOp, wasm: "i32", lhs: tL, rhs: tB });
    out.push({ k: "if", cond: tC, then: trapArm(tL, tL, check), else: [] });
    return out;
  }
  // Two receivers, invariant seed: every bare window rides a counter
  // sharing the seed (the twin law), so the counters hold one value at
  // every iteration and the checked spelling's first trap orders by the
  // computed maxima — the negative seed traps on the seed at the
  // body-first receiver's access; otherwise the smaller max traps first, a
  // tie breaks to the body-first access; every record names its own
  // receiver's length and span.
  if (spec.seedSlot !== undefined) {
    const a = lens[0]!;
    const b = lens[1]!;
    const tB = boundOf(a.check);
    const zero = fresh("zero");
    out.push({ k: "const", dst: zero, wasm: "i32", value: 0 });
    const tS = fresh("seed");
    out.push({ k: "loadLocal", dst: tS, src: spec.seedSlot, wasm: "i32" });
    const tNeg = fresh("seedNeg");
    out.push({ k: "binop", dst: tNeg, op: "lt", wasm: "i32", lhs: tS, rhs: zero });
    const tRun = fresh("seedRun");
    out.push({ k: "binop", dst: tRun, op: cmpOp, wasm: "i32", lhs: tS, rhs: tB });
    const tLsA = fresh("lsA");
    out.push({ k: "binop", dst: tLsA, op: "lt", wasm: "i32", lhs: a.tL, rhs: tS });
    const tLsB = fresh("lsB");
    out.push({ k: "binop", dst: tLsB, op: "lt", wasm: "i32", lhs: b.tL, rhs: tS });
    const tCA = fresh("cmpA");
    out.push({ k: "binop", dst: tCA, op: cmpOp, wasm: "i32", lhs: a.tL, rhs: tB });
    const tCB = fresh("cmpB");
    out.push({ k: "binop", dst: tCB, op: cmpOp, wasm: "i32", lhs: b.tL, rhs: tB });
    // Per receiver: the max(seed, len) index and the regime's own fail —
    // the selects the computed records ride.
    const select = (tCond: number, tTrue: number, tFalse: number, name: string): number => {
      const t = fresh(name);
      out.push({ k: "declareLocal", local: t });
      out.push({
        k: "if",
        cond: tCond,
        then: [{ k: "storeLocal", dst: t, src: tTrue, wasm: "i32" }],
        else: [{ k: "storeLocal", dst: t, src: tFalse, wasm: "i32" }],
      });
      return t;
    };
    const tIdxA = select(tLsA, tS, a.tL, "idxA");
    const tIdxB = select(tLsB, tS, b.tL, "idxB");
    const tRegimeA = select(tLsA, tRun, tCA, "regA");
    const tRegimeB = select(tLsB, tRun, tCB, "regB");
    const tFailA = select(tNeg, tRun, tRegimeA, "failA");
    const tFailB = select(tNeg, tRun, tRegimeB, "failB");
    const tAny = fresh("any");
    out.push({ k: "binop", dst: tAny, op: "or", wasm: "i32", lhs: tFailA, rhs: tFailB });
    const tDlt = fresh("lt");
    const tDgt = fresh("gt");
    out.push({ k: "binop", dst: tDlt, op: "lt", wasm: "i32", lhs: tIdxA, rhs: tIdxB });
    out.push({ k: "binop", dst: tDgt, op: "gt", wasm: "i32", lhs: tIdxA, rhs: tIdxB });
    const tieSpan = a.check.order <= b.check.order ? a.check.spanStart : b.check.spanStart;
    const aFirst = a.check.order <= b.check.order;
    const tIdxTie = aFirst ? tIdxA : tIdxB;
    const tLenTie = aFirst ? a.tL : b.tL;
    const tieCheck = { ...(aFirst ? a.check : b.check), spanStart: tieSpan };
    out.push({
      k: "if",
      cond: tNeg,
      then: [{ k: "if", cond: tRun, then: trapArm(tS, tLenTie, tieCheck), else: [] }],
      else: [
        {
          k: "if",
          cond: tAny,
          then: [
            {
              k: "if",
              cond: tFailA,
              then: [
                {
                  k: "if",
                  cond: tFailB,
                  then: [
                    {
                      k: "if",
                      cond: tDlt,
                      then: trapArm(tIdxA, a.tL, a.check),
                      else: [{ k: "if", cond: tDgt, then: trapArm(tIdxB, b.tL, b.check), else: trapArm(tIdxTie, tLenTie, tieCheck) }],
                    },
                  ],
                  else: trapArm(tIdxA, a.tL, a.check),
                },
              ],
              else: trapArm(tIdxB, b.tL, b.check),
            },
          ],
          else: [],
        },
      ],
    });
    return out;
  }
  // Two receivers: the decision chain the checked spelling's execution
  // order implies. Both fail: the smaller length traps first; a tie breaks
  // to the body-first access; every record names its own receiver's
  // length and span. One fails: that receiver's record.
  const a = lens[0]!;
  const b = lens[1]!;
  const tBa = boundOf(a.check);
  const tBb = boundOf(b.check);
  const cA = fresh("cmpA");
  const cB = fresh("cmpB");
  out.push({ k: "binop", dst: cA, op: cmpOp, wasm: "i32", lhs: a.tL, rhs: tBa });
  out.push({ k: "binop", dst: cB, op: cmpOp, wasm: "i32", lhs: b.tL, rhs: tBb });
  const cBoth = fresh("both");
  out.push({ k: "binop", dst: cBoth, op: "and", wasm: "i32", lhs: cA, rhs: cB });
  const tieSpan = a.check.order <= b.check.order ? a.check.spanStart : b.check.spanStart;
  const bothArm = (): IrInstr[] => {
    const d1 = fresh("lt");
    const d2 = fresh("gt");
    const innerTie = trapArm(a.tL, a.tL, { ...a.check, spanStart: tieSpan });
    return [
      { k: "binop", dst: d1, op: "lt", wasm: "i32", lhs: a.tL, rhs: b.tL },
      { k: "binop", dst: d2, op: "gt", wasm: "i32", lhs: a.tL, rhs: b.tL },
      { k: "if", cond: d1, then: trapArm(a.tL, a.tL, a.check), else: [{ k: "if", cond: d2, then: trapArm(b.tL, b.tL, b.check), else: innerTie }] },
    ];
  };
  out.push({
    k: "if",
    cond: cBoth,
    then: bothArm(),
    else: [
      { k: "if", cond: cA, then: trapArm(a.tL, a.tL, a.check), else: [{ k: "if", cond: cB, then: trapArm(b.tL, b.tL, b.check), else: [] }] },
    ],
  });
  return out;
}
