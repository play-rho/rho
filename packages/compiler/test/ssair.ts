/**
 * The optimization-IR spike (dev-only, test tree — never ships in the
 * package surface and never wired into the production pipeline).
 *
 * This module is the shape evidence for the optimizer's architecture
 * decision record (`spec/internals/optimization-ir.md`, decision 1): a
 * structured-SSA form with explicit block arguments, built from one MIR
 * function body at a time, carrying the queries the dataflow passes
 * consume (dominance, use-def), a minimal declared-law rewrite demo
 * (constant folding + scoped GVN over pure scalar ops), and the
 * legalization back to the structured MIR the existing emitter already
 * spells.
 *
 * The laws the spike declares, clause by clause (the production
 * substrate widens them — see the record's decision 3):
 *
 * - Ownership: heap-typed slot traffic (`dup`, `drop`, heap
 *   `loadLocal`/`storeLocal`/`declareLocal`, and every call's heap
 *   arguments) materializes VERBATIM — the form never reorders,
 *   duplicates or deletes a move, a bump or a release, so the RC
 *   discipline of the input body is exactly the RC discipline of the
 *   legalized body (`verifyRcBalance` re-checks it in the test). Scalar
 *   slot plumbing (`loadLocal`/`storeLocal`/`declareLocal` over a
 *   non-heap slot) dissolves into def-use edges: a slot read becomes a
 *   direct data dependency on the value that wrote it, which is the
 *   whole point of the form.
 * - Effects: only the declared-pure ops rewrite — `binop` (never the
 *   trapping division/remainder shapes, never an overflow-checked
 *   spelling, never a narrow-masked result), `unop`, `convert`,
 *   `convertInt`, `reinterpret`, over non-heap operands only.
 *   Everything else is opaque to the rewrite and passes through once,
 *   in order.
 * - Float/order: the fold table folds integers (wrapping) and
 *   comparisons (0/1) only — never a float op (the NaN/-0 law keeps
 *   every float instruction), never a shift (the masking law), never a
 *   division or remainder (the trap law).
 * - Bails: conversion is all-or-nothing per function. An unsupported
 *   instruction kind, a slot read with no incoming definition, or a
 *   control shape outside `if`/`while`/`blockScope`/`break`/
 *   `continue`/`return` throws `Bail` and the caller keeps the original
 *   body. No partial conversion exists.
 *
 * Round-trip law: `legalize(toSsa(body))` re-materializes a structured
 * MIR body that answers identically — same stdout, same exit, same
 * leaks, same traps — through the REAL `emitWasm`, with fresh block
 * -argument slots appended to the local list. Byte identity is NOT the
 * law (the dissolved scalar plumbing alone changes the spelling); the
 * semantic parity plus the RC balance re-check is.
 */

import {
  IrFunc,
  IrInstr,
  IrLocal,
  isOverflowCheckedBinop,
} from "../src/ir.js";
import type { WasmVal } from "../src/types.js";
import { walkInstrs, writerOf } from "../src/irwalk.js";

/** Thrown by the construction on any shape the spike does not model. */
export class Bail extends Error {}

/* ------------------------------------------------------------------ */
/* The form                                                            */
/* ------------------------------------------------------------------ */

/** One SSA value: a def. `slot` is the MIR slot its legalized form
 * lives in — its defining instruction's own destination for instruction
 * values, a fresh slot for block arguments. Block arguments carry
 * `carriedSlot`: the MIR slot whose value they hold. */
export interface SsaValue {
  id: number;
  kind: "instr" | "param" | "undef";
  /** The owning block (the def's home). */
  block: SsaBlock;
  slot: number;
  type: WasmVal;
  heap: boolean;
  /** Block arguments only: the MIR slot whose value the argument carries. */
  carriedSlot?: number;
  instr?: SsaInstr;
}

/** One SSA instruction: a MIR instruction whose operand slots became
 * value edges. `raw` carries the original instruction verbatim; the
 * legalizer patches only the operand slots. `dead` marks a rewrite's
 * victim (a folded or commoned pure op) that legalization skips. */
export interface SsaInstr {
  id: number;
  k: IrInstr["k"];
  raw: IrInstr;
  operands: SsaValue[];
  dst: SsaValue | null;
  block: SsaBlock;
  dead: boolean;
}

/** One CFG edge: the predecessor's terminator hands `args` (parallel to
 * the successor's `params`) across; `env` is the slot-to-value map the
 * predecessor's side of the edge sees, snapshotted when the edge was
 * registered. `flow` records why the edge exists — the legalizer reads
 * it back into the structured spelling. */
export interface SsaEdge {
  pred: SsaBlock;
  succ: SsaBlock;
  env: Map<number, SsaValue>;
  args: SsaValue[];
  flow: "fall" | "enter" | "latch" | "brk" | "continue" | "leave";
}

export type SsaEnter = { kind: "while"; header: SsaBlock } | { kind: "scope"; bodyChain: SsaBlock[] };

export type SsaTerm =
  | { k: "jump"; edge: SsaEdge; enter?: SsaEnter }
  | {
      k: "branch";
      shape: "if" | "while";
      cond: SsaValue;
      t: SsaEdge;
      f: SsaEdge;
      thenChain?: SsaBlock[];
      elseChain?: SsaBlock[];
      bodyChain?: SsaBlock[];
    }
  | { k: "return"; val: SsaValue | null }
  | { k: "unreachable" };

export interface SsaBlock {
  id: number;
  label: string;
  instrs: SsaInstr[];
  term: SsaTerm | null;
  /** The block arguments (the phi equivalent), in order. */
  params: SsaValue[];
  edgesIn: SsaEdge[];
  /** The slot map this block hands forward (a sealed join adopts it). */
  envOut: Map<number, SsaValue> | null;
}

export interface SsaFunc {
  entry: SsaBlock;
  /** The function body's chain — the block sequence the walk continues
   * through (joins, loop exits and scope continuations append here). */
  entryChain: SsaBlock[];
  blocks: SsaBlock[];
  /** Every value, in creation order. */
  values: SsaValue[];
  /** The MIR local table the construction read (params included). */
  locals: IrLocal[];
  /** Immediate dominators, keyed by block id (entry maps to itself). */
  idom: Map<number, SsaBlock>;
  /** Dominator-tree children, keyed by block id. */
  domChildren: Map<number, SsaBlock[]>;
}

/* ------------------------------------------------------------------ */
/* Construction: structured MIR -> SSA blocks with block arguments     */
/* ------------------------------------------------------------------ */

interface LoopCtx {
  header: SsaBlock;
  exit: SsaBlock;
}

class Builder {
  blocks: SsaBlock[] = [];
  values: SsaValue[] = [];
  env: Map<number, SsaValue> = new Map();
  cur: SsaBlock;
  chain: SsaBlock[];
  loops: LoopCtx[] = [];
  scopes: SsaBlock[] = [];
  closed = false;
  idom: Map<number, SsaBlock> = new Map();
  domChildren: Map<number, SsaBlock[]> = new Map();
  private vid = 0;
  private iid = 0;
  private fresh = 0;

  constructor(
    readonly slotTypes: Map<number, IrLocal>,
    readonly freshBase: number,
  ) {
    this.cur = this.newBlock("entry");
    this.chain = [this.cur];
  }

  newBlock(label: string): SsaBlock {
    const b: SsaBlock = {
      id: this.blocks.length,
      label,
      instrs: [],
      term: null,
      params: [],
      edgesIn: [],
      envOut: null,
    };
    this.blocks.push(b);
    return b;
  }

  newValue(block: SsaBlock, slot: number, type: WasmVal, heap: boolean, kind: SsaValue["kind"]): SsaValue {
    const v: SsaValue = { id: this.vid++, kind, block, slot, type, heap };
    this.values.push(v);
    return v;
  }

  /** The local table row for a slot (params included). */
  slotType(slot: number): IrLocal {
    const l = this.slotTypes.get(slot);
    if (l === undefined) throw new Bail(`slot ${slot} is not in the local table`);
    return l;
  }

  /** Read a slot through the environment — the def-use edge. */
  readSlot(slot: number): SsaValue {
    const v = this.env.get(slot);
    if (v === undefined) throw new Bail(`slot ${slot} read with no incoming definition`);
    if (v.kind === "undef") throw new Bail(`slot ${slot} read before any write`);
    return v;
  }

  /** A block argument for `slot`, living in a fresh MIR slot. */
  newParam(block: SsaBlock, slot: number): SsaValue {
    const l = this.slotType(slot);
    const width: WasmVal = l.wasm === "none" ? "i32" : l.wasm;
    const p = this.newValue(block, this.freshBase + this.fresh++, width, l.heap, "param");
    p.carriedSlot = slot;
    block.params.push(p);
    return p;
  }

  /** Append one leaf instruction, dissolving scalar slot plumbing. */
  leaf(raw: IrInstr): void {
    this.advanceIfClosed();
    const push = (operands: SsaValue[], dst: SsaValue | null): void => {
      const s: SsaInstr = { id: this.iid++, k: raw.k, raw, operands, dst, block: this.cur, dead: false };
      if (dst !== null) dst.instr = s;
      this.cur.instrs.push(s);
    };
    switch (raw.k) {
      case "loadLocal": {
        const src = this.readSlot(raw.src);
        if (src.heap) {
          // Heap slot plumbing materializes verbatim (an alias copy the
          // RC discipline sees): one SSA instruction, original slots.
          const l = this.slotType(raw.dst);
          const v = this.newValue(this.cur, raw.dst, l.wasm === "none" ? "i32" : l.wasm, true, "instr");
          push([src], v);
          this.env.set(raw.dst, v);
        } else {
          // Scalar plumbing dissolves: the read IS the value.
          this.env.set(raw.dst, src);
        }
        return;
      }
      case "declareLocal": {
        if (raw.init === undefined) {
          const l = this.slotType(raw.local);
          const v = this.newValue(this.cur, raw.local, l.wasm === "none" ? "i32" : l.wasm, l.heap, "undef");
          this.env.set(raw.local, v);
          return;
        }
        const src = this.readSlot(raw.init);
        if (src.heap) {
          const l = this.slotType(raw.local);
          const v = this.newValue(this.cur, raw.local, l.wasm === "none" ? "i32" : l.wasm, l.heap, "instr");
          push([src], v);
          this.env.set(raw.local, v);
        } else {
          this.env.set(raw.local, src);
        }
        return;
      }
      case "storeLocal": {
        const src = this.readSlot(raw.src);
        const l = this.slotType(raw.dst);
        if (l.heap) {
          // A move: the value now lives in the destination slot; the
          // source slot is consumed (a later read would be a
          // use-after-move — a shape the original body cannot contain).
          const v = this.newValue(this.cur, raw.dst, raw.wasm, true, "instr");
          push([src], v);
          this.env.set(raw.dst, v);
          this.env.delete(raw.src);
        } else {
          this.env.set(raw.dst, src);
        }
        return;
      }
      case "drop": {
        const v = this.readSlot(raw.local);
        push([v], null);
        this.env.delete(raw.local);
        return;
      }
      case "const": {
        const v = this.newValue(this.cur, raw.dst, raw.wasm, false, "instr");
        push([], v);
        this.env.set(raw.dst, v);
        return;
      }
      case "dup": {
        const src = this.readSlot(raw.src);
        const l = this.slotType(raw.dst);
        const width: WasmVal = l.wasm === "none" ? "i32" : l.wasm;
        const v = this.newValue(this.cur, raw.dst, width, true, "instr");
        push([src], v);
        this.env.set(raw.dst, v);
        return;
      }
      case "binop":
      case "unop":
      case "convert":
      case "convertInt":
      case "reinterpret": {
        const operands: SsaValue[] = [];
        for (const slot of leafOperandSlots(raw)) operands.push(this.readSlot(slot));
        const l = this.slotType(raw.dst);
        const v = this.newValue(this.cur, raw.dst, l.wasm === "none" ? "i32" : l.wasm, false, "instr");
        push(operands, v);
        this.env.set(raw.dst, v);
        return;
      }
      case "call": {
        const operands: SsaValue[] = [];
        for (const slot of raw.args) operands.push(this.readSlot(slot));
        let dst: SsaValue | null = null;
        if (raw.dst !== undefined) {
          const l = this.slotType(raw.dst);
          dst = this.newValue(this.cur, raw.dst, l.wasm === "none" ? "i32" : l.wasm, l.heap, "instr");
        }
        push(operands, dst);
        if (dst !== null && raw.dst !== undefined) this.env.set(raw.dst, dst);
        return;
      }
      default:
        throw new Bail(`unsupported instruction kind '${raw.k}'`);
    }
  }

  /** Convert a flat MIR instruction list into the current block/chain. */
  buildLinear(instrs: IrInstr[]): void {
    for (const raw of instrs) {
      switch (raw.k) {
        case "if":
          this.buildIf(raw);
          break;
        case "while":
          this.buildWhile(raw);
          break;
        case "blockScope":
          this.buildScope(raw);
          break;
        case "return": {
          this.advanceIfClosed();
          const val = raw.src !== undefined ? this.readSlot(raw.src) : null;
          this.cur.term = { k: "return", val };
          this.closed = true;
          break;
        }
        case "brk": {
          this.advanceIfClosed();
          const loop = this.loops[this.loops.length - 1];
          if (loop === undefined) throw new Bail("break outside a loop");
          this.closeJump(loop.exit, "brk");
          break;
        }
        case "continue": {
          this.advanceIfClosed();
          const loop = this.loops[this.loops.length - 1];
          if (loop === undefined) throw new Bail("continue outside a loop");
          this.closeJump(loop.header, "continue");
          break;
        }
        case "leaveBlock": {
          this.advanceIfClosed();
          const cont = this.scopes[this.scopes.length - 1];
          if (cont === undefined) throw new Bail("leaveBlock outside a blockScope");
          this.closeJump(cont, "leave");
          break;
        }
        case "unreachable": {
          this.advanceIfClosed();
          this.cur.term = { k: "unreachable" };
          this.closed = true;
          break;
        }
        default:
          this.leaf(raw);
          break;
      }
    }
  }

  /** A terminator is about to land on a block control already left —
   * start the fresh block the structured walk continues in. */
  private advanceIfClosed(): void {
    if (this.closed) {
      this.cur = this.newBlock(this.cur.label + "x");
      this.chain.push(this.cur);
      this.closed = false;
    }
  }

  registerEdge(pred: SsaBlock, succ: SsaBlock, flow: SsaEdge["flow"]): SsaEdge {
    const edge: SsaEdge = { pred, succ, env: new Map(this.env), args: [], flow };
    succ.edgesIn.push(edge);
    return edge;
  }

  /** Close the current block with a jump to `succ`. */
  closeJump(succ: SsaBlock, flow: SsaEdge["flow"], enter?: SsaEnter): void {
    this.advanceIfClosed();
    const edge = this.registerEdge(this.cur, succ, flow);
    this.cur.term = enter !== undefined ? { k: "jump", edge, enter } : { k: "jump", edge };
    this.closed = true;
  }

  /** Close the current block with a fall-through jump, unless control
   * already left it (a brk/continue/return ended the arm). */
  private closeFall(join: SsaBlock): void {
    if (this.closed) return;
    const edge = this.registerEdge(this.cur, join, "fall");
    this.cur.term = { k: "jump", edge };
    this.closed = true;
  }

  /** Run one arm's walk on a cloned builder state; `finish` closes the
   * arm's flow (its fall-through to the join) inside the arm. */
  private inArm(envAt: Map<number, SsaValue>, head: SsaBlock, chain: SsaBlock[], build: () => void): void {
    const savedEnv = this.env;
    const savedCur = this.cur;
    const savedChain = this.chain;
    const savedClosed = this.closed;
    this.env = new Map(envAt);
    this.cur = head;
    this.chain = chain;
    this.closed = false;
    build();
    this.env = savedEnv;
    this.cur = savedCur;
    this.chain = savedChain;
    this.closed = savedClosed;
  }

  buildIf(raw: Extract<IrInstr, { k: "if" }>): void {
    // The condition's instructions are the flat list's own prefix —
    // already walked into the current block; the `if` names the slot.
    const cond = this.readSlot(raw.cond);
    this.advanceIfClosed();
    const head = this.cur;
    const envAt = new Map(this.env);
    const join = this.newBlock("join");
    this.chain.push(join);
    const thenHead = this.newBlock("then");
    const elseHead = this.newBlock("else");
    const t: SsaEdge = { pred: head, succ: thenHead, env: new Map(envAt), args: [], flow: "fall" };
    const f: SsaEdge = { pred: head, succ: elseHead, env: new Map(envAt), args: [], flow: "fall" };
    thenHead.edgesIn.push(t);
    elseHead.edgesIn.push(f);
    // The chains live in ONE array each: the term records the same array
    // the arm's walk appends to, so every block the walk creates inside
    // the arm legalizes inside the arm.
    const thenChain: SsaBlock[] = [thenHead];
    const elseChain: SsaBlock[] = [elseHead];
    head.term = { k: "branch", shape: "if", cond, t, f, thenChain, elseChain };
    this.closed = true;
    // The then arm, on a clone of the head's slot map.
    this.inArm(envAt, thenHead, thenChain, () => {
      this.buildLinear(raw.then);
      this.closeFall(join);
    });
    // The else arm, on its own clone.
    this.inArm(envAt, elseHead, elseChain, () => {
      this.buildLinear(raw.else);
      this.closeFall(join);
    });
    // Both arms are in: the join's block arguments are final. The walk
    // continues in the join under its reconciled map.
    this.cur = join;
    this.seal();
    this.closed = false;
    this.env = new Map(join.envOut ?? envAt);
  }

  buildWhile(raw: Extract<IrInstr, { k: "while" }>): void {
    this.advanceIfClosed();
    const header = this.newBlock("header");
    const bodyHead = this.newBlock("body");
    const exit = this.newBlock("exit");
    this.chain.push(exit);
    // One array for the loop's body: the term records it, the walk below
    // appends to it.
    const bodyChain: SsaBlock[] = [bodyHead];
    this.closeJump(header, "enter", { kind: "while", header });
    const entryEnv = new Map(this.env);
    // The header: the condition's instructions run every iteration; the
    // slots the body writes are the loop-carried values — the header's
    // block arguments, pre-created so the body's reads see them.
    const carried = new Set<number>();
    walkInstrs(raw.body, (instr) => {
      const w = writerOf(instr);
      if (w !== undefined) carried.add(w);
    });
    const savedChain = this.chain;
    this.env = new Map(entryEnv);
    this.cur = header;
    this.chain = [header];
    this.closed = false;
    for (const slot of carried) {
      if (!this.env.has(slot)) continue;
      const p = this.newParam(header, slot);
      this.env.set(slot, p);
    }
    this.buildLinear(raw.condInstrs);
    const cond = this.readSlot(raw.cond);
    const headerEnv = new Map(this.env);
    const t: SsaEdge = { pred: header, succ: bodyHead, env: new Map(headerEnv), args: [], flow: "fall" };
    const f: SsaEdge = { pred: header, succ: exit, env: new Map(headerEnv), args: [], flow: "fall" };
    bodyHead.edgesIn.push(t);
    exit.edgesIn.push(f);
    header.term = { k: "branch", shape: "while", cond, t, f, bodyChain };
    // The body, inside the loop context (brk/continue resolve to it).
    this.env = new Map(headerEnv);
    this.cur = bodyHead;
    this.chain = bodyChain;
    this.closed = false;
    this.loops.push({ header, exit });
    this.buildLinear(raw.body);
    this.loops.pop();
    this.closeJump(header, "latch");
    // The back edges are in: fill the header's argument lists, then the
    // exit joins the false edge with every brk edge.
    this.sealPrecreated(header);
    this.cur = exit;
    this.seal();
    this.chain = savedChain;
    this.closed = false;
    this.env = new Map(exit.envOut ?? entryEnv);
  }

  buildScope(raw: Extract<IrInstr, { k: "blockScope" }>): void {
    this.advanceIfClosed();
    const cont = this.newBlock("cont");
    this.chain.push(cont);
    const bodyHead = this.newBlock("scope");
    const savedChain = this.chain;
    const scopeChain: SsaBlock[] = [bodyHead];
    this.closeJump(bodyHead, "enter", { kind: "scope", bodyChain: scopeChain });
    this.env = new Map(this.env);
    this.cur = bodyHead;
    this.chain = scopeChain;
    this.closed = false;
    this.scopes.push(cont);
    this.buildLinear(raw.body);
    this.scopes.pop();
    this.closeJump(cont, "leave");
    this.cur = cont;
    this.chain = savedChain;
    this.closed = false;
    this.seal();
    this.env = new Map(cont.envOut ?? this.env);
  }

  /** Seal the block `this.cur` names: reconcile its incoming edges into
   * block arguments and fill every edge's argument list. */
  private seal(): void {
    const block = this.cur;
    if (block.envOut !== null) throw new Bail(`block ${block.label} sealed twice`);
    const slots = new Set<number>();
    for (const e of block.edgesIn) for (const s of e.env.keys()) slots.add(s);
    const out = new Map<number, SsaValue>();
    for (const slot of slots) {
      const vals = block.edgesIn.map((e) => e.env.get(slot));
      const missing = vals.some((v) => v === undefined);
      const present = vals.filter((v) => v !== undefined) as SsaValue[];
      if (present.length === 0) continue;
      const agree = present.every((v) => v.id === present[0]!.id);
      if (!missing && agree) {
        out.set(slot, present[0]!);
        continue;
      }
      if (!missing) {
        // Genuinely different values across the edges: a block argument.
        const p = this.newParam(block, slot);
        out.set(slot, p);
        continue;
      }
      // Missing on some edge, present on the others: keep the common
      // value; disagreement with a missing edge is a read of a
      // never-defined slot on one path — refuse it.
      if (!agree) throw new Bail(`slot ${slot} joins defined and undefined paths`);
      out.set(slot, present[0]!);
    }
    this.fillArgs(block);
    block.envOut = out;
  }

  /** The loop header's seal: the parameters were pre-created before the
   * body walk (the body's reads had to see them); the reconciliation
   * adopts them and fills the argument lists. */
  private sealPrecreated(header: SsaBlock): void {
    if (header.envOut !== null) throw new Bail(`block ${header.label} sealed twice`);
    const carried = new Map<number, SsaValue>();
    for (const p of header.params) carried.set(p.carriedSlot!, p);
    const slots = new Set<number>();
    for (const e of header.edgesIn) for (const s of e.env.keys()) slots.add(s);
    const out = new Map<number, SsaValue>();
    for (const slot of slots) {
      const pre = carried.get(slot);
      if (pre !== undefined) {
        out.set(slot, pre);
        continue;
      }
      const vals = header.edgesIn.map((e) => e.env.get(slot));
      const present = vals.filter((v) => v !== undefined) as SsaValue[];
      if (present.length === 0) continue;
      const missing = vals.some((v) => v === undefined);
      const agree = present.every((v) => v.id === present[0]!.id);
      if (!missing && agree) out.set(slot, present[0]!);
      else if (!missing) throw new Bail(`slot ${slot} joins a loop without a header argument`);
      else if (!agree) throw new Bail(`slot ${slot} joins defined and undefined paths`);
      else out.set(slot, present[0]!);
    }
    this.fillArgs(header);
    header.envOut = out;
  }

  /** Each edge hands over one value per block argument: the edge's own
   * map's value for the slot the argument carries. */
  private fillArgs(block: SsaBlock): void {
    for (const edge of block.edgesIn) {
      edge.args = block.params.map((p) => {
        const v = edge.env.get(p.carriedSlot!);
        if (v === undefined) throw new Bail(`block argument for slot ${p.carriedSlot} missing on an edge`);
        return v;
      });
    }
  }
}

/** The slot numbers a leaf instruction reads, in operand order. */
function leafOperandSlots(raw: IrInstr): number[] {
  switch (raw.k) {
    case "binop":
      return [raw.lhs, raw.rhs];
    case "unop":
    case "convert":
    case "convertInt":
    case "reinterpret":
      return [raw.src];
    default:
      return [];
  }
}

/** Convert one MIR function body to the SSA form. Throws `Bail` on any
 * shape the spike does not model — the caller keeps the original body. */
export function toSsa(func: Pick<IrFunc, "locals" | "params" | "body">): SsaFunc {
  const slotTypes = new Map<number, IrLocal>();
  let maxSlot = -1;
  for (const l of [...func.params, ...func.locals]) {
    slotTypes.set(l.index, l);
    if (l.index > maxSlot) maxSlot = l.index;
  }
  const b = new Builder(slotTypes, maxSlot + 1);
  for (const p of func.params) {
    const v = b.newValue(b.cur, p.index, p.wasm === "none" ? "i32" : p.wasm, p.heap, "instr");
    b.env.set(p.index, v);
  }
  b.buildLinear(func.body);
  if (!b.closed) {
    // The original body always ends in an explicit return; a fall-off
    // tail keeps an open block whose legalized form is its instructions.
    b.cur.term = { k: "unreachable" };
    b.closed = true;
  }
  const entry = b.blocks[0]!;
  computeDominance(b, entry);
  return {
    entry,
    entryChain: b.chain,
    blocks: b.blocks,
    values: b.values,
    locals: func.locals,
    idom: b.idom,
    domChildren: b.domChildren,
  };
}

/* ------------------------------------------------------------------ */
/* Dominance (Cooper-Harvey-Kennedy over reverse postorder)            */
/* ------------------------------------------------------------------ */

function succsOf(b: SsaBlock): SsaBlock[] {
  if (b.term === null) return [];
  switch (b.term.k) {
    case "jump":
      return [b.term.edge.succ];
    case "branch":
      return [b.term.t.succ, b.term.f.succ];
    default:
      return [];
  }
}

function computeDominance(b: Builder, entry: SsaBlock): void {
  const visited = new Set<number>([entry.id]);
  const post: SsaBlock[] = [];
  const dfs = (x: SsaBlock): void => {
    for (const s of succsOf(x)) {
      if (!visited.has(s.id)) {
        visited.add(s.id);
        dfs(s);
      }
    }
    post.push(x);
  };
  dfs(entry);
  const rpo = post.slice().reverse();
  const rpoIndex = new Map(rpo.map((x, i) => [x.id, i]));
  const idom = new Map<number, SsaBlock>([[entry.id, entry]]);
  const intersect = (a: SsaBlock, c: SsaBlock): SsaBlock => {
    let x = a;
    let y = c;
    while (x.id !== y.id) {
      while (rpoIndex.get(x.id)! > rpoIndex.get(y.id)!) x = idom.get(x.id)!;
      while (rpoIndex.get(y.id)! > rpoIndex.get(x.id)!) y = idom.get(y.id)!;
    }
    return x;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const x of rpo) {
      if (x.id === entry.id) continue;
      let next: SsaBlock | undefined;
      for (const e of x.edgesIn) {
        if (!idom.has(e.pred.id)) continue;
        next = next === undefined ? e.pred : intersect(next, e.pred);
      }
      if (next !== undefined && idom.get(x.id) !== next) {
        idom.set(x.id, next);
        changed = true;
      }
    }
  }
  const domChildren = new Map<number, SsaBlock[]>(rpo.map((x) => [x.id, []]));
  for (const [id, dom] of idom) {
    if (id === entry.id) continue;
    domChildren.get(dom.id)!.push(b.blocks[id]!);
  }
  b.idom = idom;
  b.domChildren = domChildren;
}

/** Does block `a` dominate block `b`? Walks `b`'s dominator chain up to
 * the entry (whose immediate dominator is itself, so the chain walk
 * stops there). */
export function dominates(ssa: SsaFunc, a: SsaBlock, b: SsaBlock): boolean {
  if (ssa.idom.get(a.id) === undefined) return false; // `a` is unreachable
  let cur: SsaBlock = b;
  for (;;) {
    if (cur === a) return true;
    if (cur === ssa.entry) return false;
    const next = ssa.idom.get(cur.id);
    if (next === undefined) return false;
    cur = next;
  }
}

/** The immediate dominator of a block (the entry maps to itself). */
export function immediateDominator(ssa: SsaFunc, b: SsaBlock): SsaBlock | undefined {
  return ssa.idom.get(b.id);
}

/** One use of a value: an instruction operand, a branch condition, a
 * block-argument hand-off, or a return source. */
export type SsaUse =
  | { kind: "operand"; instr: SsaInstr; index: number }
  | { kind: "cond"; block: SsaBlock }
  | { kind: "arg"; block: SsaBlock; edge: SsaEdge; index: number }
  | { kind: "return"; block: SsaBlock };

/** Every use of a value, across the whole converted body. */
export function usesOf(ssa: SsaFunc, v: SsaValue): SsaUse[] {
  const uses: SsaUse[] = [];
  for (const b of ssa.blocks) {
    for (const s of b.instrs) {
      if (s.dead) continue;
      for (let i = 0; i < s.operands.length; i++) {
        if (s.operands[i] === v) uses.push({ kind: "operand", instr: s, index: i });
      }
    }
    if (b.term === null) continue;
    if (b.term.k === "branch") {
      if (b.term.cond === v) uses.push({ kind: "cond", block: b });
      for (const edge of [b.term.t, b.term.f]) {
        for (let i = 0; i < edge.args.length; i++) {
          if (edge.args[i] === v) uses.push({ kind: "arg", block: b, edge, index: i });
        }
      }
    }
    if (b.term.k === "jump") {
      for (let i = 0; i < b.term.edge.args.length; i++) {
        if (b.term.edge.args[i] === v) uses.push({ kind: "arg", block: b, edge: b.term.edge, index: i });
      }
    }
    if (b.term.k === "return" && b.term.val === v) uses.push({ kind: "return", block: b });
  }
  return uses;
}

/** Replace every use of `v` with `r` (a commoning rewrite's fixup). */
function replaceUses(ssa: SsaFunc, v: SsaValue, r: SsaValue): void {
  for (const b of ssa.blocks) {
    for (const s of b.instrs) {
      if (s.dead) continue;
      for (let i = 0; i < s.operands.length; i++) {
        if (s.operands[i] === v) s.operands[i] = r;
      }
    }
    if (b.term === null) continue;
    if (b.term.k === "branch") {
      if (b.term.cond === v) b.term.cond = r;
      for (const edge of [b.term.t, b.term.f]) {
        for (let i = 0; i < edge.args.length; i++) {
          if (edge.args[i] === v) edge.args[i] = r;
        }
      }
    }
    if (b.term.k === "jump") {
      for (let i = 0; i < b.term.edge.args.length; i++) {
        if (b.term.edge.args[i] === v) b.term.edge.args[i] = r;
      }
    }
    if (b.term.k === "return" && b.term.val === v) b.term.val = r;
  }
}

/* ------------------------------------------------------------------ */
/* The declared-law rewrites: constant folding + scoped GVN            */
/* ------------------------------------------------------------------ */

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

function constOf(v: SsaValue): { wasm: WasmVal; value: number | bigint } | undefined {
  if (v.heap || v.kind !== "instr" || v.instr === undefined || v.instr.dead) return undefined;
  const raw = v.instr.raw;
  if (raw.k !== "const") return undefined;
  return { wasm: raw.wasm, value: raw.value };
}

/** The pure, non-heap ops GVN may common, with their value key. */
function pureKey(s: SsaInstr): string | undefined {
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

/** The demo rewrite: fold the declared table's binops, then common pure
 * non-heap computations whose identical def dominates them. */
export function foldAndGvn(ssa: SsaFunc): FoldGvnReport {
  const report: FoldGvnReport = { folded: 0, commoned: 0 };
  // Constant folding, one pass over every instruction.
  for (const b of ssa.blocks) {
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
      s.raw = { k: "const", dst: raw.dst, wasm: raw.wasm, value: folded };
      s.operands = [];
      s.dst.instr = s;
      report.folded++;
    }
  }
  // Scoped GVN over the dominator tree: a value commoned from an outer
  // scope dominates every inner scope by construction.
  const scopes: Map<string, SsaValue>[] = [];
  const lookup = (key: string): SsaValue | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const hit = scopes[i]!.get(key);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  const visit = (block: SsaBlock): void => {
    const scope = new Map<string, SsaValue>();
    scopes.push(scope);
    for (const s of block.instrs) {
      if (s.dead || s.dst === null) continue;
      const key = pureKey(s);
      if (key === undefined) continue;
      const hit = lookup(key);
      if (hit !== undefined) {
        replaceUses(ssa, s.dst, hit);
        s.dead = true;
        report.commoned++;
        continue;
      }
      scope.set(key, s.dst);
    }
    for (const child of ssa.domChildren.get(block.id) ?? []) visit(child);
    scopes.pop();
  };
  visit(ssa.entry);
  return report;
}

/* ------------------------------------------------------------------ */
/* Legalization: SSA blocks -> structured MIR the existing emitter spells */
/* ------------------------------------------------------------------ */

export interface LegalizedBody {
  body: IrInstr[];
  /** The original local table extended with the block arguments' slots. */
  locals: IrLocal[];
}

/** Legalize a converted (and possibly rewritten) body back to the
 * structured MIR. Block arguments become fresh slots; each incoming
 * edge stores its hand-off value into the argument's slot before the
 * edge's terminator; the structured nesting re-materializes from the
 * skeleton the construction preserved. */
export function legalize(func: Pick<IrFunc, "locals" | "params">, ssa: SsaFunc): LegalizedBody {
  const locals = func.locals.slice();
  const localOf = new Map<number, IrLocal>();
  for (const l of [...func.params, ...func.locals]) localOf.set(l.index, l);
  for (const v of ssa.values) {
    if (v.kind !== "param") continue;
    const from = localOf.get(v.carriedSlot!);
    if (from === undefined) throw new Bail(`block argument slot ${v.carriedSlot} has no local table row`);
    locals.push({ ...from, index: v.slot, name: `ssa$arg${v.id}`, isTemp: true });
  }
  const body = matInstrs(ssa.entryChain);
  return { body, locals };
}

/** The slot stores one edge's hand-offs before its terminator. */
function emitEdgeStores(edge: SsaEdge, out: IrInstr[]): void {
  for (let i = 0; i < edge.succ.params.length; i++) {
    const p = edge.succ.params[i]!;
    const arg = edge.args[i]!;
    if (arg === p) continue; // the identity hand-off stores nothing
    out.push({ k: "storeLocal", dst: p.slot, src: arg.slot, wasm: p.type });
  }
}

/** Materialize one SSA instruction back to MIR: the original spelling
 * with the operand slots patched to the values' slots. */
function matInstr(s: SsaInstr): IrInstr | null {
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
      return { ...raw, local: s.dst!.slot, init: s.operands[0]!.slot };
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
      throw new Bail(`legalize: unsupported instruction kind '${raw.k}'`);
  }
}

function matInstrs(chain: SsaBlock[]): IrInstr[] {
  const out: IrInstr[] = [];
  for (const b of chain) matBlock(b, out);
  return out;
}

function matBlock(b: SsaBlock, out: IrInstr[]): void {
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
      if (t.shape !== "if") throw new Bail("legalize: a loop condition branch outside its while emission");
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

function emitWhile(header: SsaBlock, out: IrInstr[]): void {
  const term = header.term;
  if (term === null || term.k !== "branch" || term.shape !== "while") {
    throw new Bail("legalize: a loop header without its condition branch");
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
  // The false edge's hand-offs land right after the loop, where the
  // exit block's own instructions read them.
  emitEdgeStores(term.f, out);
}

/** Full round trip: convert, legalize. With no rewrite between the two,
 * the legalized body answers the original's every observable. */
export function roundTrip(func: IrFunc): LegalizedBody {
  const ssa = toSsa(func);
  return legalize(func, ssa);
}
