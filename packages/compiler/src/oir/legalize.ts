/**
 * The optimization IR's materialization: SSA blocks back to the
 * structured MIR the existing emitter spells (spec/internals/
 * optimization-ir.md, decision 2). `legalizeOir` is the construction's
 * inverse plus the rewrites the passes made: block parameters become
 * fresh slots appended to the local table with one store per incoming
 * edge, values become their defining instructions or slot references,
 * and the structured nesting re-materializes from the skeleton the
 * construction preserved — a `while` spells its header's condition
 * instructions and body chain, an `if` spells its two arms, a
 * `blockScope` its body, and every jump outside the structured
 * constructs' own entry edges spells its hand-off stores right where the
 * terminator stood.
 *
 * The legalized body is ordinary MIR to everything downstream — rc-insert
 * and `verifyRcBalance` re-check it like any pass's output, and an OIR
 * pass that runs in the pre-insert window emits only shapes rc-insert
 * already sees (the same law the loop rewrites carry today).
 */

import type { IrInstr, IrLocal, IrFunc } from "../ir.js";
import { OirBail } from "./form.js";
import type { OirBlock, OirEdge, OirFunc, OirInstr } from "./form.js";

export interface LegalizedOirBody {
  body: IrInstr[];
  /** The original local table extended with the block arguments' slots. */
  locals: IrLocal[];
}

/** Legalize a converted (and possibly rewritten) body back to the
 * structured MIR. Block arguments become fresh slots; each incoming
 * edge stores its hand-off value into the argument's slot before the
 * edge's terminator; the structured nesting re-materializes from the
 * skeleton the construction preserved. */
export function legalizeOir(func: Pick<IrFunc, "locals" | "params">, oir: OirFunc): LegalizedOirBody {
  const locals = func.locals.slice();
  const localOf = new Map<number, IrLocal>();
  for (const l of [...func.params, ...func.locals]) localOf.set(l.index, l);
  for (const v of oir.values) {
    if (v.kind !== "param") continue;
    const from = localOf.get(v.carriedSlot!);
    if (from === undefined) throw new OirBail(`block argument slot ${v.carriedSlot} has no local table row`);
    // The fresh row copies the carried slot's type/heap facts, not its
    // ABI facts: a block argument is a compiler temporary the edges
    // store into, never a parameter (the `isParam` classifications the
    // downstream passes read would misfire on a copied row). It is NOT
    // a "temp" in the pipeline's vocabulary either — that word means
    // write-once, and an `isTemp` row here would let the cloning passes
    // (the unroller's per-copy temp renaming among them) treat the
    // carried storage as per-copy scratch and break the carry chain.
    locals.push({ ...from, index: v.slot, name: `oir$arg${v.id}`, isParam: false, isTemp: false });
  }
  const body = matInstrs(oir.entryChain);
  // Heap block-argument rows need their HOMING record before any edge
  // store. The edge stores are often the slot's first write, and when
  // the first write sits inside an if arm (or any nested frame) rc-insert
  // homes the slot in THAT frame and its frame-end drop releases the
  // carried value while the join still reads it — the contract the
  // inliner already obeys by declaring every region carrier before its
  // region. A function-entry uninitialized declare homes every heap
  // argument in the function frame: zero runtime code, and the value
  // then lives exactly as long as its last use says.
  const homes: IrInstr[] = [];
  for (const v of oir.values) {
    if (v.kind === "param" && v.heap) homes.push({ k: "declareLocal", local: v.slot });
  }
  return { body: [...homes, ...body], locals };
}

/** The slot stores one edge's hand-offs before its terminator: the
 * successor's block arguments, plus a brk edge's carrier spills (the
 * loop-exit values the brk path hands through the header's argument
 * rows — see the construction's exit routing in form.ts). */
function emitEdgeStores(edge: OirEdge, out: IrInstr[]): void {
  for (let i = 0; i < edge.succ.params.length; i++) {
    const p = edge.succ.params[i]!;
    const arg = edge.args[i]!;
    if (arg === p) continue; // the identity hand-off stores nothing
    out.push({ k: "storeLocal", dst: p.slot, src: arg.slot, wasm: p.type });
  }
  for (const s of edge.spill ?? []) {
    out.push({ k: "storeLocal", dst: s.dst.slot, src: s.src.slot, wasm: s.dst.type });
  }
}

/** Materialize one SSA instruction back to MIR: the original spelling
 * with the operand slots patched to the values' slots. */
function matInstr(s: OirInstr): IrInstr | null {
  if (s.dead) return null;
  const raw = s.raw;
  switch (raw.k) {
    case "binop":
      return { ...raw, dst: s.dst!.slot, lhs: s.operands[0]!.slot, rhs: s.operands[1]!.slot };
    case "unop":
    case "convert":
    case "convertInt":
    case "reinterpret":
    case "loadLocal":
      return { ...raw, dst: s.dst === null ? raw.dst : s.dst.slot, src: s.operands[0]!.slot };
    case "dup":
      return { ...raw, dst: s.dst!.slot, src: s.operands[0]!.slot };
    case "storeLocal":
      return { ...raw, dst: s.dst!.slot, src: s.operands[0]!.slot };
    case "declareLocal":
      // The uninitialized spelling carries no init operand (the slot's
      // homing record); the initialized one is the move.
      return s.operands.length > 0
        ? { ...raw, local: s.dst!.slot, init: s.operands[0]!.slot }
        : { ...raw, local: s.dst!.slot };
    case "drop":
      return { ...raw, local: s.operands[0]!.slot };
    case "const":
      return { ...raw, dst: s.dst!.slot };
    case "call": {
      const patched = { ...raw, args: s.operands.map((o) => o.slot) };
      if (s.dst !== null) patched.dst = s.dst.slot;
      return patched;
    }
    default:
      throw new OirBail(`legalize: unsupported instruction kind '${raw.k}'`);
  }
}

function matInstrs(chain: OirBlock[]): IrInstr[] {
  const out: IrInstr[] = [];
  for (const b of chain) matBlock(b, out);
  return out;
}

function matBlock(b: OirBlock, out: IrInstr[]): void {
  for (const s of b.instrs) {
    const m = matInstr(s);
    if (m !== null) out.push(m);
  }
  const t = b.term;
  if (t === null) return;
  switch (t.k) {
    case "jump": {
      // The structured constructs' entry edges store their hand-offs
      // inside the construct's emission (emitWhile and the blockScope
      // emission); every other edge stores right here.
      if (t.enter === undefined) emitEdgeStores(t.edge, out);
      if (t.enter?.kind === "while") {
        emitWhile(t.enter.header, out);
      } else if (t.enter?.kind === "scope") {
        out.push({ k: "blockScope", body: matInstrs(t.enter.bodyChain) });
      } else if (t.edge.flow === "brk") {
        out.push({ k: "brk" });
      } else if (t.edge.flow === "continue") {
        out.push({ k: "continue" });
      } else if (t.edge.flow === "leave") {
        out.push({ k: "leaveBlock" });
      }
      // "fall" and "latch" spell nothing: the structured flow continues
      // (or loops back) by construction.
      return;
    }
    case "branch": {
      if (t.shape !== "if") throw new OirBail("legalize: a loop condition branch outside its while emission");
      out.push({
        k: "if",
        cond: t.cond.slot,
        then: matInstrs(t.thenChain!),
        else: matInstrs(t.elseChain!),
      });
      return;
    }
    case "return": {
      out.push(t.val !== null ? { k: "return", src: t.val.slot } : { k: "return" });
      return;
    }
    case "unreachable": {
      out.push({ k: "unreachable" });
      return;
    }
  }
}

function emitWhile(header: OirBlock, out: IrInstr[]): void {
  const term = header.term;
  if (term === null || term.k !== "branch" || term.shape !== "while") {
    throw new OirBail("legalize: a loop header without its condition branch");
  }
  // The entry edge stores the block arguments' initial values; the
  // condition reads them; the latch (inside the body) stores the
  // back-edge values.
  const preEdge = header.edgesIn.find((e) => e.flow === "enter")!;
  emitEdgeStores(preEdge, out);
  out.push({
    k: "while",
    condInstrs: header.instrs.map((s) => matInstr(s)).filter((m): m is IrInstr => m !== null),
    cond: term.cond.slot,
    body: matInstrs(term.bodyChain!),
  });
  // The false edge spells NO stores here. Instructions after the `while`
  // run on brk exits too, so a hand-off placed after the loop would
  // clobber the break arms' own stores. A brk-bearing exit takes no
  // block arguments at all — its values route through the loop's carrier
  // slots, which the brk edges spill before their brk and the enter and
  // latch edges already maintain — and a brk-free exit has a single
  // inflow, so the seal never gave it arguments to store.
}
