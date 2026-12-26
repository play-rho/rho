/**
 * The optimization IR: structured SSA with explicit block arguments, built
 * one MIR function body at a time (spec/internals/optimization-ir.md,
 * decisions 1 and 2). This module is the form itself: the construction
 * (`lowerToOir`), the dominance and use-def queries the dataflow passes
 * consume, and nothing else — the declared-law rewrites live in fold.ts,
 * the materialization back to MIR in legalize.ts, the pipeline pass in
 * constprop.ts.
 *
 * The laws the construction declares, clause by clause (the record's
 * decision 3, at step 2's modeled surface):
 *
 * - Ownership: heap-typed slot traffic (`dup`, `drop`, heap
 *   `loadLocal`/`storeLocal`/`declareLocal`, and every call's heap
 *   arguments) materializes VERBATIM — the form never reorders,
 *   duplicates or deletes a move, a bump or a release, so the RC
 *   discipline of the input body is exactly the RC discipline of the
 *   legalized body (`verifyRcBalance` re-checks it after the pass, like
 *   after every IR pass). Scalar slot plumbing
 *   (`loadLocal`/`storeLocal`/`declareLocal` over a non-heap slot)
 *   dissolves into def-use edges: a slot read becomes a direct data
 *   dependency on the value that wrote it, which is the whole point of
 *   the form — copy propagation stops being a pass and becomes the
 *   representation.
 * - Effects: only the declared-pure ops take part in rewrites — `binop`
 *   (never the trapping division/remainder shapes, never an
 *   overflow-checked spelling, never a narrow-masked result), `unop`,
 *   `convert`, `convertInt`, `reinterpret`, over non-heap operands only.
 *   Everything else is opaque to the rewrites and passes through once,
 *   in order.
 * - Traps: the modeled surface carries none — a trapping shape (division,
 *   remainder, an overflow check) is neither folded nor commoned (the
 *   fold and GVN tables refuse it), so a trap's path and record are the
 *   input body's own.
 * - Float and order: float arithmetic folds only by the fold table's
 *   finiteness law (every operand and the result finite; `-1.0 * 0.0`
 *   folds to `-0.0`; a NaN operand never folds through) and the
 *   order-sensitive float ops (`div`, `fmin`, `fmax`, `copysign`) never
 *   common (the NaN-payload law keeps every float answer bit-for-bit).
 * - Bails: conversion is all-or-nothing per function. An unsupported
 *   instruction kind, a slot read with no incoming definition, a control
 *   shape outside `if`/`while`/`blockScope`/`break`/`continue`/`return`,
 *   a loop condition that carries nested control, or a loop-carried
 *   borrowed receiver throws `OirBail` and the caller keeps the original
 *   body. No partial conversion ever reaches legalization. (The
 *   production pass declines `while`-bearing functions before attempting
 *   the conversion at all — the step-2 surface law at `oirConstprop`,
 *   a pass-level decision, not a form-level one.)
 *
 * Round-trip law: `legalizeOir(lowerToOir(fn))` re-materializes a
 * structured MIR body that answers identically — same stdout, same exit,
 * same leaks, same traps — through the REAL `emitWasm`, with fresh block
 * -argument slots appended to the local list. Byte identity is NOT the
 * law (the dissolved scalar plumbing alone changes the spelling); the
 * semantic parity plus the RC balance re-check is.
 */

import { IrFunc, IrInstr, IrLocal, isOverflowCheckedBinop } from "../ir.js";
import type { WasmVal } from "../types.js";
import { walkInstrs, writerOf } from "../irwalk.js";

/** Thrown by the construction on any shape the modeled surface does not carry. */
export class OirBail extends Error {}

/** Does the body (nested control included) carry a `while`? The step-2
 * pass's surface-law pre-scan — see `oirConstprop` for the law and its
 * measured evidence: the construction models the loop (this form's own
 * shape evidence and the migration's steps 3-6 stand on it), but the
 * production pass declines it while the downstream loop passes still
 * read the lowerer's loop spelling. */
export function bodyBearsWhile(body: IrInstr[]): boolean {
  let found = false;
  walkInstrs(body, (instr) => {
    if (instr.k === "while") found = true;
  });
  return found;
}

/* ------------------------------------------------------------------ */
/* The form                                                            */
/* ------------------------------------------------------------------ */

/** One SSA value: a def. `slot` is the MIR slot its legalized form
 * lives in — its defining instruction's own destination for instruction
 * values, a fresh slot for block arguments. Block arguments carry
 * `carriedSlot`: the MIR slot whose value they hold. */
export interface OirValue {
  id: number;
  kind: "instr" | "param" | "undef";
  /** The owning block (the def's home). */
  block: OirBlock;
  slot: number;
  type: WasmVal;
  heap: boolean;
  /** Block arguments only: the MIR slot whose value the argument carries. */
  carriedSlot?: number;
  instr?: OirInstr;
}

/** One SSA instruction: a MIR instruction whose operand slots became
 * value edges. `raw` carries the original instruction verbatim; the
 * legalizer patches only the operand slots. `dead` marks a rewrite's
 * victim (a folded or commoned pure op) that legalization skips. */
export interface OirInstr {
  id: number;
  k: IrInstr["k"];
  raw: IrInstr;
  operands: OirValue[];
  dst: OirValue | null;
  block: OirBlock;
  dead: boolean;
}

/** One CFG edge: the predecessor's terminator hands `args` (parallel to
 * the successor's `params`) across; `env` is the slot-to-value map the
 * predecessor's side of the edge sees, snapshotted when the edge was
 * registered. `flow` records why the edge exists — the legalizer reads
 * it back into the structured spelling. */
export interface OirEdge {
  pred: OirBlock;
  succ: OirBlock;
  env: Map<number, OirValue>;
  args: OirValue[];
  flow: "fall" | "enter" | "latch" | "brk" | "continue" | "leave";
  /** A brk edge's hand-offs into the loop's carrier slots: one store of
   * the brk path's own value into the header argument's row, for every
   * slot the loop's exit reads whose brk value differs from the carrier.
   * The values are references so the rewrites (GVN among them) keep the
   * stores' operands current; the legalize spells them right before the
   * brk — exactly where the legacy spelling writes a break arm's
   * hand-off. */
  spill?: Array<{ dst: OirValue; src: OirValue }>;
}

export type OirEnter = { kind: "while"; header: OirBlock } | { kind: "scope"; bodyChain: OirBlock[] };

export type OirTerm =
  | { k: "jump"; edge: OirEdge; enter?: OirEnter }
  | {
      k: "branch";
      shape: "if" | "while";
      cond: OirValue;
      t: OirEdge;
      f: OirEdge;
      thenChain?: OirBlock[];
      elseChain?: OirBlock[];
      bodyChain?: OirBlock[];
    }
  | { k: "return"; val: OirValue | null }
  | { k: "unreachable" };

export interface OirBlock {
  id: number;
  label: string;
  instrs: OirInstr[];
  term: OirTerm | null;
  /** The block arguments (the phi equivalent), in order. */
  params: OirValue[];
  edgesIn: OirEdge[];
  /** The slot map this block hands forward (a sealed join adopts it). */
  envOut: Map<number, OirValue> | null;
}

export interface OirFunc {
  entry: OirBlock;
  /** The function body's chain — the block sequence the walk continues
   * through (joins, loop exits and scope continuations append here). */
  entryChain: OirBlock[];
  blocks: OirBlock[];
  /** Every value, in creation order. */
  values: OirValue[];
  /** The MIR local table the construction read (params included). */
  locals: IrLocal[];
  /** Immediate dominators, keyed by block id (entry maps to itself). */
  idom: Map<number, OirBlock>;
  /** Dominator-tree children, keyed by block id. */
  domChildren: Map<number, OirBlock[]>;
}

/* ------------------------------------------------------------------ */
/* Construction: structured MIR -> SSA blocks with block arguments     */
/* ------------------------------------------------------------------ */

interface LoopCtx {
  header: OirBlock;
  exit: OirBlock;
}

class Builder {
  blocks: OirBlock[] = [];
  values: OirValue[] = [];
  env: Map<number, OirValue> = new Map();
  cur: OirBlock;
  chain: OirBlock[];
  loops: LoopCtx[] = [];
  scopes: OirBlock[] = [];
  closed = false;
  idom: Map<number, OirBlock> = new Map();
  domChildren: Map<number, OirBlock[]> = new Map();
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

  newBlock(label: string): OirBlock {
    const b: OirBlock = {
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

  newValue(block: OirBlock, slot: number, type: WasmVal, heap: boolean, kind: OirValue["kind"]): OirValue {
    const v: OirValue = { id: this.vid++, kind, block, slot, type, heap };
    this.values.push(v);
    return v;
  }

  /** The local table row for a slot (params included). */
  slotType(slot: number): IrLocal {
    const l = this.slotTypes.get(slot);
    if (l === undefined) throw new OirBail(`slot ${slot} is not in the local table`);
    return l;
  }

  /** Read a slot through the environment — the def-use edge. */
  readSlot(slot: number): OirValue {
    const v = this.env.get(slot);
    if (v === undefined) throw new OirBail(`slot ${slot} read with no incoming definition`);
    if (v.kind === "undef") throw new OirBail(`slot ${slot} read before any write`);
    return v;
  }

  /** A block argument for `slot`, living in a fresh MIR slot. */
  newParam(block: OirBlock, slot: number): OirValue {
    const l = this.slotType(slot);
    // A borrowed receiver's slot is initialized to its borrowed state by
    // rc-insert off its own table row; a fresh block-argument row copied
    // from it would inherit that state for a slot whose edge stores are
    // ordinary owned moves. Loop-carried borrowed receivers are outside
    // step 2's modeled surface — refuse the function (all-or-nothing).
    if (l.borrowedRecv === true) {
      throw new OirBail(`slot ${slot} carries a borrowed-receiver mark a block argument would copy`);
    }
    const width: WasmVal = l.wasm === "none" ? "i32" : l.wasm;
    const p = this.newValue(block, this.freshBase + this.fresh++, width, l.heap, "param");
    p.carriedSlot = slot;
    block.params.push(p);
    return p;
  }

  /** Append one leaf instruction, dissolving scalar slot plumbing. */
  leaf(raw: IrInstr): void {
    this.advanceIfClosed();
    const push = (operands: OirValue[], dst: OirValue | null): void => {
      const s: OirInstr = { id: this.iid++, k: raw.k, raw, operands, dst, block: this.cur, dead: false };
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
          if (l.heap) {
            // A heap slot's uninitialized declaration is the slot's HOMING
            // record — the inliner declares every call-site carrier before
            // its region exactly so the RC pass homes it outside the
            // region's frame (the region exit's drop walk reads it). Heap
            // traffic materializes verbatim, homing included; only a
            // scalar declaration dissolves (a scalar owns nothing).
            push([], v);
          }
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
        const operands: OirValue[] = [];
        for (const slot of leafOperandSlots(raw)) operands.push(this.readSlot(slot));
        const l = this.slotType(raw.dst);
        const v = this.newValue(this.cur, raw.dst, l.wasm === "none" ? "i32" : l.wasm, false, "instr");
        push(operands, v);
        this.env.set(raw.dst, v);
        return;
      }
      case "call": {
        // The extra-results channel (`dst2`, the value-struct `mut self`
        // method's writeback) is outside the modeled surface: its slot
        // write is invisible to the slot map, so refuse the function.
        if (raw.dst2 !== undefined) throw new OirBail("a call site with an extra-results channel");
        const operands: OirValue[] = [];
        for (const slot of raw.args) operands.push(this.readSlot(slot));
        let dst: OirValue | null = null;
        if (raw.dst !== undefined) {
          const l = this.slotType(raw.dst);
          dst = this.newValue(this.cur, raw.dst, l.wasm === "none" ? "i32" : l.wasm, l.heap, "instr");
        }
        push(operands, dst);
        if (dst !== null && raw.dst !== undefined) this.env.set(raw.dst, dst);
        return;
      }
      default:
        throw new OirBail(`unsupported instruction kind '${raw.k}'`);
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
          if (loop === undefined) throw new OirBail("break outside a loop");
          this.closeJump(loop.exit, "brk");
          break;
        }
        case "continue": {
          this.advanceIfClosed();
          const loop = this.loops[this.loops.length - 1];
          if (loop === undefined) throw new OirBail("continue outside a loop");
          this.closeJump(loop.header, "continue");
          break;
        }
        case "leaveBlock": {
          this.advanceIfClosed();
          const cont = this.scopes[this.scopes.length - 1];
          if (cont === undefined) throw new OirBail("leaveBlock outside a blockScope");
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

  registerEdge(pred: OirBlock, succ: OirBlock, flow: OirEdge["flow"]): OirEdge {
    const edge: OirEdge = { pred, succ, env: new Map(this.env), args: [], flow };
    succ.edgesIn.push(edge);
    return edge;
  }

  /** Close the current block with a jump to `succ`. */
  closeJump(succ: OirBlock, flow: OirEdge["flow"], enter?: OirEnter): void {
    this.advanceIfClosed();
    const edge = this.registerEdge(this.cur, succ, flow);
    this.cur.term = enter !== undefined ? { k: "jump", edge, enter } : { k: "jump", edge };
    this.closed = true;
  }

  /** Close the current block with a fall-through jump, unless control
   * already left it (a brk/continue/return ended the arm). */
  private closeFall(join: OirBlock): void {
    if (this.closed) return;
    const edge = this.registerEdge(this.cur, join, "fall");
    this.cur.term = { k: "jump", edge };
    this.closed = true;
  }

  /** Run one arm's walk on a cloned builder state; `finish` closes the
   * arm's flow (its fall-through to the join) inside the arm. */
  private inArm(envAt: Map<number, OirValue>, head: OirBlock, chain: OirBlock[], build: () => void): void {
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
    const t: OirEdge = { pred: head, succ: thenHead, env: new Map(envAt), args: [], flow: "fall" };
    const f: OirEdge = { pred: head, succ: elseHead, env: new Map(envAt), args: [], flow: "fall" };
    thenHead.edgesIn.push(t);
    elseHead.edgesIn.push(f);
    // The chains live in ONE array each: the term records the same array
    // the arm's walk appends to, so every block the walk creates inside
    // the arm legalizes inside the arm.
    const thenChain: OirBlock[] = [thenHead];
    const elseChain: OirBlock[] = [elseHead];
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
    // The header's condition instructions are walked straight into the
    // header block, whose terminator the loop's own branch then writes —
    // a condition carrying nested control (the short-circuit `&&`/`||`
    // spelling among others) would have its arm blocks orphaned by that
    // write, so it is outside the modeled surface. Refuse the function.
    if (hasControlFlow(raw.condInstrs)) {
      throw new OirBail("a loop condition carrying nested control flow");
    }
    this.advanceIfClosed();
    const header = this.newBlock("header");
    const bodyHead = this.newBlock("body");
    const exit = this.newBlock("exit");
    this.chain.push(exit);
    // One array for the loop's body: the term records it, the walk below
    // appends to it.
    const bodyChain: OirBlock[] = [bodyHead];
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
    const t: OirEdge = { pred: header, succ: bodyHead, env: new Map(headerEnv), args: [], flow: "fall" };
    const f: OirEdge = { pred: header, succ: exit, env: new Map(headerEnv), args: [], flow: "fall" };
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
    // A body that can break joins the exit block from the false edge AND
    // every brk edge. The false edge's hand-off has no path-local
    // spelling position in structured MIR — the instructions after the
    // `while` run on brk exits too, so stores placed there would clobber
    // the break arms' own hand-offs. The exit therefore takes NO block
    // arguments: every value the exit reads routes through a loop
    // carrier slot — the header's argument for the slot, whose row the
    // enter/latch stores already maintain on the non-brk paths — and
    // each brk edge records a spill of its own value into that carrier
    // right before the brk. A slot the loop does not carry (the body
    // writes it only on brk paths) gains a trivial carrier argument so
    // a dedicated row exists to spill into.
    const brkEdges = exit.edgesIn.filter((e) => e.flow === "brk");
    if (brkEdges.length > 0) {
      const slots = new Set<number>();
      for (const e of exit.edgesIn) for (const s of e.env.keys()) slots.add(s);
      for (const slot of slots) {
        const vals = exit.edgesIn.map((e) => e.env.get(slot));
        if (vals.some((v) => v === undefined)) continue; // the seal's own law judges these
        const distinct = new Set(vals.map((v) => v!.id));
        if (distinct.size < 2) continue;
        let carrier = header.params.find((p) => p.carriedSlot === slot);
        if (carrier === undefined) {
          carrier = this.newParam(header, slot);
          header.envOut!.set(slot, carrier);
          this.fillArgs(header);
        }
        for (const e of exit.edgesIn) {
          const own = e.env.get(slot)!;
          e.env.set(slot, carrier);
          if (e.flow !== "brk" || own.id === carrier.id) continue;
          (e.spill ??= []).push({ dst: carrier, src: own });
        }
      }
    }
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
    const scopeChain: OirBlock[] = [bodyHead];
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
    if (block.envOut !== null) throw new OirBail(`block ${block.label} sealed twice`);
    const slots = new Set<number>();
    for (const e of block.edgesIn) for (const s of e.env.keys()) slots.add(s);
    const out = new Map<number, OirValue>();
    for (const slot of slots) {
      const vals = block.edgesIn.map((e) => e.env.get(slot));
      const missing = vals.some((v) => v === undefined);
      const present = vals.filter((v) => v !== undefined) as OirValue[];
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
      if (!agree) throw new OirBail(`slot ${slot} joins defined and undefined paths`);
      out.set(slot, present[0]!);
    }
    this.fillArgs(block);
    block.envOut = out;
  }

  /** The loop header's seal: the parameters were pre-created before the
   * body walk (the body's reads had to see them); the reconciliation
   * adopts them and fills the argument lists. */
  private sealPrecreated(header: OirBlock): void {
    if (header.envOut !== null) throw new OirBail(`block ${header.label} sealed twice`);
    const carried = new Map<number, OirValue>();
    for (const p of header.params) carried.set(p.carriedSlot!, p);
    const slots = new Set<number>();
    for (const e of header.edgesIn) for (const s of e.env.keys()) slots.add(s);
    const out = new Map<number, OirValue>();
    for (const slot of slots) {
      const pre = carried.get(slot);
      if (pre !== undefined) {
        out.set(slot, pre);
        continue;
      }
      const vals = header.edgesIn.map((e) => e.env.get(slot));
      const present = vals.filter((v) => v !== undefined) as OirValue[];
      if (present.length === 0) continue;
      const missing = vals.some((v) => v === undefined);
      const agree = present.every((v) => v.id === present[0]!.id);
      if (!missing && agree) out.set(slot, present[0]!);
      else if (!missing) throw new OirBail(`slot ${slot} joins a loop without a header argument`);
      else if (!agree) throw new OirBail(`slot ${slot} joins defined and undefined paths`);
      else out.set(slot, present[0]!);
    }
    this.fillArgs(header);
    header.envOut = out;
  }

  /** Each edge hands over one value per block argument: the edge's own
   * map's value for the slot the argument carries. */
  private fillArgs(block: OirBlock): void {
    for (const edge of block.edgesIn) {
      edge.args = block.params.map((p) => {
        const v = edge.env.get(p.carriedSlot!);
        if (v === undefined) throw new OirBail(`block argument for slot ${p.carriedSlot} missing on an edge`);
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

/** The control kinds a flat list may not carry when the walk's caller
 * writes the containing block's terminator afterward (the loop header's
 * condition instructions): any of these would orphan their blocks. */
function hasControlFlow(instrs: IrInstr[]): boolean {
  let found = false;
  walkInstrs(instrs, (instr) => {
    switch (instr.k) {
      case "if":
      case "while":
      case "blockScope":
      case "switch":
      case "return":
      case "brk":
      case "continue":
      case "leaveBlock":
      case "unreachable":
        found = true;
        break;
      default:
        break;
    }
  });
  return found;
}

/** Convert one MIR function body to the SSA form. Throws `OirBail` on any
 * shape the modeled surface does not carry — the caller keeps the original
 * body and runs it through the ordinary (legacy) treatment. */
export function lowerToOir(func: IrFunc): OirFunc {
  // The function-level guards: shapes whose out-of-body machinery the
  // conversion cannot see. An extern has no body; the extra-results
  // channel rewrites returns; the guarded-defer replays reference body
  // slots from outside the body (the dissolution would strand them).
  if (func.extern !== undefined) throw new OirBail("an extern declaration has no body");
  if (func.extraResult !== undefined) throw new OirBail("a value-struct writeback the form does not model");
  if (func.padDefers !== undefined) throw new OirBail("guarded defers reference the body from outside it");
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
  // A fall-off tail is the unit function's own spelling: the original
  // body ends without a `return` (the emitter's epilogue does the
  // returning), so the last open block keeps NO terminator — the
  // legalized body spells the same fall-off. Materializing anything here
  // (the spike's unreachable) would turn every converted unit function
  // into a trap at its end.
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

function succsOf(b: OirBlock): OirBlock[] {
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

function computeDominance(b: Builder, entry: OirBlock): void {
  const visited = new Set<number>([entry.id]);
  const post: OirBlock[] = [];
  const dfs = (x: OirBlock): void => {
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
  const idom = new Map<number, OirBlock>([[entry.id, entry]]);
  const intersect = (a: OirBlock, c: OirBlock): OirBlock => {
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
      let next: OirBlock | undefined;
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
  const domChildren = new Map<number, OirBlock[]>(rpo.map((x) => [x.id, []]));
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
export function dominates(oir: OirFunc, a: OirBlock, b: OirBlock): boolean {
  if (oir.idom.get(a.id) === undefined) return false; // `a` is unreachable
  let cur: OirBlock = b;
  for (;;) {
    if (cur === a) return true;
    if (cur === oir.entry) return false;
    const next = oir.idom.get(cur.id);
    if (next === undefined) return false;
    cur = next;
  }
}

/** The immediate dominator of a block (the entry maps to itself). */
export function immediateDominator(oir: OirFunc, b: OirBlock): OirBlock | undefined {
  return oir.idom.get(b.id);
}

/** One use of a value: an instruction operand, a branch condition, a
 * block-argument hand-off, or a return source. */
export type OirUse =
  | { kind: "operand"; instr: OirInstr; index: number }
  | { kind: "cond"; block: OirBlock }
  | { kind: "arg"; block: OirBlock; edge: OirEdge; index: number }
  | { kind: "return"; block: OirBlock };

/** Every use of a value, across the whole converted body. */
export function usesOf(oir: OirFunc, v: OirValue): OirUse[] {
  const uses: OirUse[] = [];
  for (const b of oir.blocks) {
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
export function replaceUses(oir: OirFunc, v: OirValue, r: OirValue): void {
  for (const b of oir.blocks) {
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
      for (const s of b.term.edge.spill ?? []) {
        if (s.src === v) s.src = r;
      }
    }
    if (b.term.k === "return" && b.term.val === v) b.term.val = r;
  }
}
