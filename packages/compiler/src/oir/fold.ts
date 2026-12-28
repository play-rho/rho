/**
 * The optimization IR's declared-law value rewrites: constant folding and
 * dominator-scoped GVN over the SSA form (form.ts). This is migration
 * step 2's rewrite (spec/internals/optimization-ir.md, decision 4): the
 * MIR constprop pass's per-region binding tables and block-local GVN-lite
 * become global value numbering over the def-use graph, with the
 * join-merge law (a binding either arm killed joins as killed) falling
 * out of block arguments instead of a special-case merge rule — the
 * construction's seal refuses a join whose edges disagree, so a value
 * used after a join is either the one value every arm holds or a block
 * argument, never a stale constant.
 *
 * The tables are deliberately the CONSERVATIVE subset of the MIR pass's:
 * integers wrap and fold; comparisons fold to 0/1; floats fold under the
 * MIR table's own finiteness law (every operand and the result finite, an
 * f32 answer rounded through `Math.fround`, `-1.0 * 0.0` folding to
 * `-0.0`, a NaN operand never folding through). The value keys stay
 * stricter than the fold table: the order-sensitive float ops (`div`,
 * `fmin`, `fmax`, `copysign` — the NaN-payload law) never common, while
 * the deterministic ones (`add`/`sub`/`mul`, the comparisons) common
 * bit-exactly; the shifts and rotates fold under wasm's own masked
 * semantics (the MIR table's law — never fold-weaker than the MIR one on
 * a converted function); integer
 * division and remainder stay instructions and never common (the trap
 * law — the MIR pass's block-local division CSE is not reproduced here
 * until the trap-path proof carries over). Widening the tables is the
 * record's incremental plan, each widening riding the same differential
 * gate.
 *
 * Everything here consumes the declared effects of form.ts's leaf set:
 * the GVN keys cover exactly the pure, non-heap, non-trapping ops, so a
 * commoned def dominates every one of its new uses by construction and
 * no effect ever moves.
 */

import { isOverflowCheckedBinop } from "../ir.js";
import type { WasmVal } from "../types.js";
import { replaceUses } from "./form.js";
import type { OirBlock, OirFunc, OirInstr, OirValue } from "./form.js";

/** The wrap-safe, trap-free binops the fold table takes — the shifts and
 * rotates fold under wasm's masked semantics exactly (a GVN-commoned shift
 * is pure, so it commons too). Division and remainder stay instructions
 * (the trap law); a narrow-masked result stays an instruction (the byte
 * masking law). */
const FOLDABLE_WRAP = new Set(["add", "sub", "mul", "and", "or", "xor", "shl", "shr_s", "shr_u", "rotl", "rotr"]);
const FOLDABLE_CMP = new Set(["eq", "ne", "lt", "le", "gt", "ge", "lt_u", "le_u", "gt_u", "ge_u"]);
/** The float arith the MIR table folds under the finiteness law. */
const FOLDABLE_FLOAT = new Set(["add", "sub", "mul", "div", "fmin", "fmax", "copysign"]);

function foldBinop(op: string, wasm: WasmVal, a: number | bigint, b: number | bigint): number | bigint | undefined {
  if (wasm === "i32") {
    const x = BigInt.asIntN(32, BigInt(a));
    const y = BigInt.asIntN(32, BigInt(b));
    switch (op) {
      case "add":
        return Number(BigInt.asIntN(32, x + y));
      case "sub":
        return Number(BigInt.asIntN(32, x - y));
      case "mul":
        return Number(BigInt.asIntN(32, x * y));
      case "and":
        return Number(BigInt.asIntN(32, x & y));
      case "or":
        return Number(BigInt.asIntN(32, x | y));
      case "xor":
        return Number(BigInt.asIntN(32, x ^ y));
      case "eq":
        return x === y ? 1 : 0;
      case "ne":
        return x !== y ? 1 : 0;
      case "lt":
        return x < y ? 1 : 0;
      case "le":
        return x <= y ? 1 : 0;
      case "gt":
        return x > y ? 1 : 0;
      case "ge":
        return x >= y ? 1 : 0;
      // The shifts and rotates reproduce wasm's own masked semantics
      // exactly (the MIR table's law — the OIR table must never be
      // fold-weaker than the MIR one on a converted function); the
      // unsigned ordering views read the bit patterns.
      case "shl":
        return Number(BigInt.asIntN(32, x << (y & 31n)));
      case "shr_s":
        return Number(BigInt.asIntN(32, x >> (y & 31n)));
      case "shr_u":
        return Number(BigInt.asIntN(32, BigInt.asUintN(32, x) >> (y & 31n)));
      case "rotl": {
        const n = y & 31n;
        const u = BigInt.asUintN(32, x);
        return Number(BigInt.asIntN(32, (u << n) | (u >> (32n - n))));
      }
      case "rotr": {
        const n = y & 31n;
        const u = BigInt.asUintN(32, x);
        return Number(BigInt.asIntN(32, (u >> n) | (u << (32n - n))));
      }
      case "lt_u":
        return BigInt.asUintN(32, x) < BigInt.asUintN(32, y) ? 1 : 0;
      case "le_u":
        return BigInt.asUintN(32, x) <= BigInt.asUintN(32, y) ? 1 : 0;
      case "gt_u":
        return BigInt.asUintN(32, x) > BigInt.asUintN(32, y) ? 1 : 0;
      case "ge_u":
        return BigInt.asUintN(32, x) >= BigInt.asUintN(32, y) ? 1 : 0;
      default:
        return undefined;
    }
  }
  if (wasm === "i64") {
    const x = BigInt(a);
    const y = BigInt(b);
    switch (op) {
      case "add":
        return BigInt.asIntN(64, x + y);
      case "sub":
        return BigInt.asIntN(64, x - y);
      case "mul":
        return BigInt.asIntN(64, x * y);
      case "and":
        return BigInt.asIntN(64, x & y);
      case "or":
        return BigInt.asIntN(64, x | y);
      case "xor":
        return BigInt.asIntN(64, x ^ y);
      case "eq":
        return x === y ? 1 : 0;
      case "ne":
        return x !== y ? 1 : 0;
      case "lt":
        return x < y ? 1 : 0;
      case "le":
        return x <= y ? 1 : 0;
      case "gt":
        return x > y ? 1 : 0;
      case "ge":
        return x >= y ? 1 : 0;
      // The 64-bit shifts/rotates and the unsigned views, exactly as the
      // MIR table states them.
      case "shl":
        return BigInt.asIntN(64, x << (y & 63n));
      case "shr_s":
        return BigInt.asIntN(64, x >> (y & 63n));
      case "shr_u":
        return BigInt.asIntN(64, BigInt.asUintN(64, x) >> (y & 63n));
      case "rotl": {
        const n = y & 63n;
        const u = BigInt.asUintN(64, x);
        return BigInt.asIntN(64, (u << n) | (u >> (64n - n)));
      }
      case "rotr": {
        const n = y & 63n;
        const u = BigInt.asUintN(64, x);
        return BigInt.asIntN(64, (u >> n) | (u << (64n - n)));
      }
      case "lt_u":
        return BigInt.asUintN(64, x) < BigInt.asUintN(64, y) ? 1 : 0;
      case "le_u":
        return BigInt.asUintN(64, x) <= BigInt.asUintN(64, y) ? 1 : 0;
      case "gt_u":
        return BigInt.asUintN(64, x) > BigInt.asUintN(64, y) ? 1 : 0;
      case "ge_u":
        return BigInt.asUintN(64, x) >= BigInt.asUintN(64, y) ? 1 : 0;
      default:
        return undefined;
    }
  }
  if (wasm === "f32" || wasm === "f64") {
    const x = a as number;
    const y = b as number;
    // A comparison is exact for any known operands (its answer is a 0/1),
    // NaNs included — the MIR table's law verbatim.
    switch (op) {
      case "eq":
        return x === y ? 1 : 0;
      case "ne":
        return x !== y ? 1 : 0;
      case "lt":
        return x < y ? 1 : 0;
      case "le":
        return x <= y ? 1 : 0;
      case "gt":
        return x > y ? 1 : 0;
      case "ge":
        return x >= y ? 1 : 0;
      default:
        break;
    }
    if (!FOLDABLE_FLOAT.has(op)) return undefined;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined; // NaN/+-Infinity operands keep the instruction
    let r: number;
    switch (op) {
      case "add":
        r = x + y;
        break;
      case "sub":
        r = x - y;
        break;
      case "mul":
        r = x * y;
        break;
      case "div":
        r = x / y;
        break; // no trap: a non-finite answer is refused below
      // The wasm zero law is Math.min/max's own (fmin(+0,-0) = -0,
      // fmax(+0,-0) = +0); NaN operands never reach here.
      case "fmin":
        r = Math.min(x, y);
        break;
      case "fmax":
        r = Math.max(x, y);
        break;
      case "copysign":
        r = y < 0 || Object.is(y, -0) ? -Math.abs(x) : Math.abs(x);
        break;
      default:
        return undefined;
    }
    if (!Number.isFinite(r)) return undefined; // NaN/+-Infinity results keep the instruction
    return wasm === "f32" ? Math.fround(r) : r;
  }
  return undefined;
}

function constOf(v: OirValue): { wasm: WasmVal; value: number | bigint } | undefined {
  if (v.heap || v.kind !== "instr" || v.instr === undefined || v.instr.dead) return undefined;
  const raw = v.instr.raw;
  if (raw.k !== "const") return undefined;
  return { wasm: raw.wasm, value: raw.value };
}

/** The bit-exact key of a float constant. `String(-0.0)` is `"0"` and a
 * NaN's payload is invisible to `===`, so the plain-value key would
 * common a `-0.0` into a `+0.0` def (or one NaN payload into another)
 * and answer the wrong bits — a distinction the fold table itself can
 * now create (`-1.0 * 0.0` folds to `-0.0`). */
function floatConstBits(wasm: WasmVal, v: number): string {
  const dv = new DataView(new ArrayBuffer(8));
  if (wasm === "f32") {
    dv.setFloat32(0, v);
    return `${dv.getUint32(0)}`;
  }
  dv.setFloat64(0, v);
  return `${dv.getBigUint64(0)}`;
}

/** The pure, non-heap ops GVN may common, with their value key. */
function pureKey(s: OirInstr): string | undefined {
  const raw = s.raw;
  if (s.dst !== null && s.dst.heap) return undefined;
  if (s.operands.some((o) => o.heap)) return undefined;
  const operandIds = s.operands.map((o) => o.id).join(",");
  switch (raw.k) {
    case "const":
      if (raw.wasm === "f32" || raw.wasm === "f64") return `const|${raw.wasm}|${floatConstBits(raw.wasm, raw.value as number)}`;
      return `const|${raw.wasm}|${raw.value}`;
    case "binop":
      // Trapping (division, remainder), overflow-checked and
      // narrow-masked spellings are not pure under the declared laws.
      if (isOverflowCheckedBinop(raw) || raw.mask !== undefined) return undefined;
      if (!FOLDABLE_WRAP.has(raw.op) && !FOLDABLE_CMP.has(raw.op)) return undefined;
      return `binop|${raw.op}|${raw.wasm}|${operandIds}`;
    case "unop":
      return `unop|${raw.op}|${raw.wasm}|${operandIds}`;
    case "convert":
      return `convert|${JSON.stringify(raw.from)}|${JSON.stringify(raw.to)}|${operandIds}`;
    case "convertInt":
      return `convertInt|${raw.to}|${operandIds}`;
    case "reinterpret":
      return `reinterpret|${raw.wasm}|${operandIds}`;
    default:
      return undefined;
  }
}

export interface FoldGvnReport {
  /** Binops folded to constants. */
  folded: number;
  /** Pure computations commoned to a dominating def. */
  commoned: number;
}

/** The step-2 rewrite: fold the declared table's binops, then common pure
 * non-heap computations whose identical def dominates them. */
export function foldAndGvn(oir: OirFunc): FoldGvnReport {
  const report: FoldGvnReport = { folded: 0, commoned: 0 };
  // Constant folding, one pass over every instruction.
  for (const b of oir.blocks) {
    for (const s of b.instrs) {
      if (s.dead || s.dst === null) continue;
      const raw = s.raw;
      if (raw.k !== "binop") continue;
      if (isOverflowCheckedBinop(raw) || raw.mask !== undefined) continue;
      if (s.operands.length !== 2) continue;
      const a = constOf(s.operands[0]!);
      const c = constOf(s.operands[1]!);
      if (a === undefined || c === undefined) continue;
      if (a.wasm !== raw.wasm || c.wasm !== raw.wasm) continue;
      const folded = foldBinop(raw.op, raw.wasm, a.value, c.value);
      if (folded === undefined) continue;
      // The folded constant rides the DESTINATION's width, not the
      // operands': a comparison folds to a 0/1 bool (i32) whatever the
      // compared widths, and the emitter's const would otherwise spell
      // an i64 value into an i32 slot.
      s.raw = { k: "const", dst: raw.dst, wasm: s.dst.type, value: folded };
      s.operands = [];
      s.dst.instr = s;
      report.folded++;
    }
  }
  // Scoped GVN over the dominator tree, walked on an explicit frame
  // stack (the deep match chains make a recursive walk overflow). A
  // value commoned from an outer scope dominates every inner scope by
  // construction. The one boundary the walk keeps: a loop BODY's scopes
  // do not inherit ANY loop's condition region — the region's
  // condition-defined values dominate the body in the SSA sense, but
  // the downstream loop rewrites own the loop spelling — the
  // counting-loop full unroll deletes the condition instructions
  // outright — and a body instruction reading a condition-defined temp
  // is a shape their contracts never held. Values defined BEFORE the
  // loop still reach the body (the rewrites keep them); the region
  // frames are the ones that stop. Each frame carries the set of block
  // ids whose scopes it must skip, so the body's subtree — its nested
  // blocks and its own nested loops' bodies included — never sees a
  // region scope.
  const regionOfBody = new Map<number, boolean>(); // body-chain child block id -> the descent excludes the regions
  const allRegionIds = new Set<number>();
  const collectRegion = (blocks: OirBlock[], into: Set<number>): void => {
    for (const b of blocks) {
      if (into.has(b.id)) continue;
      into.add(b.id);
      const t = b.term;
      if (t === null) continue;
      if (t.k === "branch") {
        if (t.shape === "if") {
          collectRegion(t.thenChain, into);
          collectRegion(t.elseChain, into);
        } else if (t.shape === "switch") {
          for (const c of t.caseChains) collectRegion(c, into);
          collectRegion(t.fallbackChain, into);
        }
        // A `while` inside a condition region contributes its whole
        // region — a loop nested in a condition is still the region's
        // own machinery.
        else if (t.shape === "while") {
          collectRegion(t.condChain, into);
        }
      } else if (t.k === "jump" && t.enter !== undefined) {
        collectRegion(t.enter.bodyChain, into);
      }
    }
  };
  for (const b of oir.blocks) {
    if (b.term !== null && b.term.k === "branch" && b.term.shape === "while") {
      const region = new Set<number>();
      collectRegion(b.term.condChain, region);
      for (const id of region) allRegionIds.add(id);
      for (const child of b.term.bodyChain) regionOfBody.set(child.id, true);
    }
  }
  interface GvnFrame {
    block: OirBlock;
    scope: Map<string, OirValue>;
    childIdx: number;
    /** Block ids whose scopes are invisible here — the loop regions
     * every body subtree excludes. */
    exclude: Set<number>;
  }
  const frames: GvnFrame[] = [];
  const lookup = (key: string): OirValue | undefined => {
    const top = frames[frames.length - 1]!;
    for (let i = frames.length - 1; i >= 0; i--) {
      const fr = frames[i]!;
      if (i < frames.length - 1 && top.exclude.has(fr.block.id)) continue;
      const hit = fr.scope.get(key);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  // The materializer spells reads by SLOT (the value's slot names the row
  // the defining instruction writes), so a representative is legal only
  // while its row still holds its value. A row the MIR reused for a later
  // def breaks that: commoning a loop site to an entry-block constant
  // whose slot the entry block redefines afterwards would spell the loop's
  // read at the reused row and read the wrong constant. The legacy pass's
  // value-number check (`tables.get(hit.local) === hit.vnum`) guarded the
  // same hazard; over the SSA form the equivalent, checked once per slot:
  // a representative's row must have exactly one defining instruction in
  // the whole function. Rows written several times by path-disjoint
  // writers (the block-argument rows: one edge store per incoming edge)
  // keep the discipline and stay eligible; GVN only ever records
  // instruction values as representatives, never parameters.
  const slotDefs = new Map<number, number>();
  for (const b of oir.blocks) {
    for (const s of b.instrs) {
      if (s.dst === null) continue;
      slotDefs.set(s.dst.slot, (slotDefs.get(s.dst.slot) ?? 0) + 1);
    }
  }
  const repSafe = (hit: OirValue): boolean =>
    hit.kind === "instr" && slotDefs.get(hit.slot) === 1;
  frames.push({ block: oir.entry, scope: new Map(), childIdx: 0, exclude: new Set() });
  while (frames.length > 0) {
    const fr = frames[frames.length - 1]!;
    if (fr.childIdx === 0) {
      fr.childIdx = 1;
      for (const s of fr.block.instrs) {
        if (s.dead || s.dst === null) continue;
        const key = pureKey(s);
        if (key === undefined) continue;
        const hit = lookup(key);
        if (hit !== undefined) {
          replaceUses(oir, s.dst, hit);
          s.dead = true;
          report.commoned++;
          continue;
        }
        // A reused row cannot serve as a representative: record only a
        // single-def site, so a later lookup never repoints a read at a
        // row a redefinition may have taken in between.
        if (repSafe(s.dst)) fr.scope.set(key, s.dst);
      }
      continue;
    }
    const children = oir.domChildren.get(fr.block.id) ?? [];
    const ci = fr.childIdx - 1;
    if (ci >= children.length) {
      frames.pop();
      continue;
    }
    fr.childIdx++;
    const child = children[ci]!;
    // The loop body starts without ANY loop region's frames; every
    // other descent inherits the enclosing exclusions unchanged.
    const exclude = regionOfBody.get(child.id) === true ? new Set<number>(allRegionIds) : fr.exclude;
    frames.push({ block: child, scope: new Map(), childIdx: 0, exclude });
  }
  return report;
}
