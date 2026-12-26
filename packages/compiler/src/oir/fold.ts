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
 * integers wrap and fold; comparisons fold to 0/1; every float op stays
 * an instruction (the NaN/-0 law — the MIR table's finiteness proofs are
 * real, but step 2's gate measures parity first and strength second, so
 * the OIR table starts at the shapes the declared laws state outright);
 * shifts stay instructions (the masking law); division and remainder
 * stay instructions and never common (the trap law — the MIR pass's
 * block-local division CSE is not reproduced here until the trap-path
 * proof carries over). Widening the tables is the record's incremental
 * plan, each widening riding the same differential gate.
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

/** The wrap-safe, trap-free binops the fold table takes. Division,
 * remainder and the shifts stay instructions (the trap law and the
 * masking law); every float op stays an instruction (the NaN/-0 law);
 * a narrow-masked result stays an instruction (the byte masking law). */
const FOLDABLE_WRAP = new Set(["add", "sub", "mul", "and", "or", "xor"]);
const FOLDABLE_CMP = new Set(["eq", "ne", "lt", "le", "gt", "ge"]);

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
      default:
        return undefined;
    }
  }
  return undefined; // floats never fold (the NaN/-0 law)
}

function constOf(v: OirValue): { wasm: WasmVal; value: number | bigint } | undefined {
  if (v.heap || v.kind !== "instr" || v.instr === undefined || v.instr.dead) return undefined;
  const raw = v.instr.raw;
  if (raw.k !== "const") return undefined;
  return { wasm: raw.wasm, value: raw.value };
}

/** The pure, non-heap ops GVN may common, with their value key. */
function pureKey(s: OirInstr): string | undefined {
  const raw = s.raw;
  if (s.dst !== null && s.dst.heap) return undefined;
  if (s.operands.some((o) => o.heap)) return undefined;
  const operandIds = s.operands.map((o) => o.id).join(",");
  switch (raw.k) {
    case "const":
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
  // Scoped GVN over the dominator tree: a value commoned from an outer
  // scope dominates every inner scope by construction. The one boundary
  // the walk keeps: a loop BODY's scopes do not inherit the header's
  // own frame. The header's condition-defined values dominate the body
  // in the SSA sense, but the downstream loop rewrites own the loop
  // spelling — the counting-loop full unroll deletes the condition
  // instructions outright — and a body instruction reading a
  // condition-defined temp is a shape their contracts never held. Values
  // defined BEFORE the loop still reach the body (the rewrites keep
  // them); the header's frame is the one that stops.
  const bodyChains = new Map<number, Set<number>>();
  for (const b of oir.blocks) {
    if (b.term !== null && b.term.k === "branch" && b.term.shape === "while") {
      bodyChains.set(b.id, new Set(b.term.bodyChain?.map((x) => x.id) ?? []));
    }
  }
  const scopes: Map<string, OirValue>[] = [];
  const lookup = (key: string): OirValue | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const hit = scopes[i]!.get(key);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  const visit = (block: OirBlock): void => {
    const scope = new Map<string, OirValue>();
    scopes.push(scope);
    for (const s of block.instrs) {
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
      scope.set(key, s.dst);
    }
    const bodyChain = bodyChains.get(block.id);
    for (const child of oir.domChildren.get(block.id) ?? []) {
      if (bodyChain !== undefined && bodyChain.has(child.id)) {
        // The loop body starts without the header's frame.
        scopes.pop();
        visit(child);
        scopes.push(scope);
      } else {
        visit(child);
      }
    }
    scopes.pop();
  };
  visit(oir.entry);
  return report;
}
