// The accumulator-chain and comparison-negation helpers — moved from
// plan.ts so the split's ceiling holds (the planner's own fragment law, the
// same move the reach walk's rooting made).

import { IrBinOp, IrInstr } from "../../ir.js";
import { WasmVal } from "../../types.js";

/** IR instructions that produce a value into `dst` and end with `local.set dst`. */
export function producerDst(instr: IrInstr): number | undefined {
  switch (instr.k) {
    case "const":
    case "loadLocal":
    case "binop":
    case "unop":
    case "convert":
    case "reinterpret":
    case "convertInt":
    case "enumTag":
    case "loadField":
    case "loadPayload":
    case "concatN":
    case "call":
      // A value-struct `mut self` call's writeback channel (`dst2`) is
      // never a fold producer: deferring it strands the extra members.
      if ("dst2" in instr && instr.dst2 !== undefined) return undefined;
      return instr.dst;
    case "simdSplat":
    case "simdExtractLane":
    case "simdReplaceLane":
    case "simdBitSelect":
    case "simdShuffle":
      return instr.dst;
    default:
      return undefined;
  }
}

/**
 * Whether this instruction reads `local` as an operand (the cleanup walk's
 * consumer boundary: an instruction reading the producer's value ends the
 * walk there). Heap-base operands are absent — a temp producer can never
 * name one.
 */
export function instrReadsLocal(instr: IrInstr, local: number): boolean {
  switch (instr.k) {
    case "loadLocal":
    case "storeLocal":
    case "unop":
    case "convert":
    case "reinterpret":
    case "convertInt":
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
    case "binop":
      return instr.lhs === local || instr.rhs === local;
    case "enumTag":
    case "loadField":
    case "loadPayload":
      return instr.local === local;
    case "loadPacked":
      return instr.addr === local;
    case "storePacked":
      return instr.addr === local || instr.src === local;
    case "call":
      return instr.args.includes(local);
    case "callIndirect":
      return instr.callee === local || instr.slot === local || instr.args.includes(local);
    case "if":
    case "while":
    case "switch":
      return instr.cond === local;
    case "return":
      return instr.src !== undefined && instr.src === local;
    case "declareLocal":
      return instr.init !== undefined && instr.init === local;
    case "concatN":
      return instr.pieces.includes(local);
    case "allocStruct":
      return instr.fields.some((f) => f.src === local);
    case "allocEnum":
      return instr.payloads.some((p) => p.src === local);
    case "enumInit":
      return instr.payloads.some((p) => p.src === local);
    case "allocClosure":
      return instr.captures.some((c) => c.src === local);
    case "allocDyn":
      return instr.payload === local;
    case "groupInit":
      return instr.fields.some((f) => f.src === local);
    case "groupGet":
      return instr.src === local;
    case "groupSet":
      return instr.src === local;
    case "storeField":
    case "closureKeepAlive":
      return instr.src === local;
    case "dupGuarded":
      // The MEMBER form reads the source group's tag word (the guard reads
      // the tag off the source's member 0 and bumps the freshly loaded word
      // in `reg`); the whole-group form reads nothing (its own slot's tag
      // is the emit's own read, not an operand).
      return instr.src !== undefined && instr.src === local;
    default:
      return false;
  }
}

/**
 * The locals this instruction reads as operands, in operand order — the
 * enumeration twin of `instrReadsLocal`'s predicate. The plan's reader index
 * is built from this enumeration, so the two must stay in step: a read the
 * enumeration misses but the predicate matches (or the reverse) makes the
 * index claim, or refuse, a reader the scan's own law disagrees with. The
 * deliberate absences mirror the predicate exactly: a `dup`/`dupReg` copy, a
 * `drop`/`dropField` disposal, and a `storeField`'s base (`local`) are not
 * operand reads here.
 */
export function instrReadLocals(instr: IrInstr): number[] {
  switch (instr.k) {
    case "loadLocal":
    case "storeLocal":
    case "unop":
    case "convert":
    case "reinterpret":
    case "convertInt":
    case "simdSplat":
    case "simdExtractLane":
    case "groupGet":
    case "groupSet":
    case "storeField":
    case "closureKeepAlive":
      return [instr.src];
    case "simdReplaceLane":
      return [instr.src, instr.value];
    case "simdBitSelect":
      return [instr.a, instr.b, instr.mask];
    case "simdShuffle":
      return [instr.a, instr.b];
    case "binop":
      return [instr.lhs, instr.rhs];
    case "enumTag":
    case "loadField":
    case "loadPayload":
      return [instr.local];
    case "loadPacked":
      return [instr.addr];
    case "storePacked":
      return [instr.addr, instr.src];
    case "call":
      return instr.args;
    case "callIndirect":
      return [instr.callee, instr.slot, ...instr.args];
    case "if":
    case "while":
    case "switch":
      return [instr.cond];
    case "return":
      return instr.src !== undefined ? [instr.src] : [];
    case "declareLocal":
      return instr.init !== undefined ? [instr.init] : [];
    case "concatN":
      return instr.pieces;
    case "allocStruct":
    case "groupInit":
      return instr.fields.map((f) => f.src);
    case "allocEnum":
    case "enumInit":
      return instr.payloads.map((p) => p.src);
    case "allocClosure":
      return instr.captures.map((c) => c.src);
    case "allocDyn":
      return [instr.payload];
    case "dupGuarded":
      // The member form's one read: the source group whose tag the guard
      // reads (the twin of instrReadsLocal's dupGuarded arm).
      return instr.src !== undefined ? [instr.src] : [];
    default:
      return [];
  }
}

/**
 * The float-to-narrow casts: every `f32`/`f64` -> `byte`/`i8`/`i16`/`u16`
 * row of the convert emit (fe-instr.ts's convert switch, the rows that set
 * `saturated = true`). Their two-`select` clamp uses `dst` as scratch and
 * ends with the clamped value IN the local — the operand stack is empty
 * behind them — so no stack-shape fold may claim one as a producer or a
 * link: a skipped consumer read would pop nothing and the module would not
 * validate. Keep the row list in lockstep with the emit switch.
 */
export function isSaturatedNarrowCast(instr: IrInstr): boolean {
  return (
    instr.k === "convert" &&
    instr.from.kind === "prim" &&
    (instr.from.name === "f32" || instr.from.name === "f64") &&
    instr.to.kind === "prim" &&
    (instr.to.name === "byte" || instr.to.name === "i8" || instr.to.name === "i16" || instr.to.name === "u16")
  );
}

/** Whether `instr` writes `local` (the accumulator-chain span checks). */
export function writesLocal(instr: IrInstr, local: number): boolean {
  switch (instr.k) {
    case "storeLocal":
      return instr.dst === local;
    case "declareLocal":
      return instr.local === local;
    case "allocStruct":
    case "allocEnum":
    case "allocClosure":
    case "allocDyn":
    case "dup":
      return instr.dst === local;
    default:
      return producerDst(instr) === local;
  }
}

/**
 * Whether one chain-span instruction is emission-neutral for the fused
 * accumulator: its emission neither opens a control frame (an `if`/`while`
 * block starts with an empty operand frame and could not carry the parked
 * value), jumps (a `return`/`leaveBlock` ends the straight-line span), nor
 * touches `acc` (reads would see the stale local; writes would clobber the
 * chain). Every other kind's straight-line emission is push/pop balanced.
 */
export function chainSpanNeutral(instr: IrInstr, acc: number): boolean {
  if (instr.k === "if" || instr.k === "while" || instr.k === "switch" || instr.k === "blockScope" || instr.k === "return" || instr.k === "leaveBlock") {
    return false;
  }
  return !instrReadsLocal(instr, acc) && !writesLocal(instr, acc);
}

/**
 * Whether `op`/`wasm` negates into a single wasm comparison. Float `lt` and
 * `ge` disagree on NaN operands (both false), so floats only ever invert
 * equality; integer comparisons — signed and unsigned — negate exactly
 * (`ult(x, y)` is the exact negation of `uge(x, y)`, and so around).
 */
export function isInvertibleComparison(op: IrBinOp, wasm: WasmVal): boolean {
  if (wasm === "f32" || wasm === "f64") return op === "eq" || op === "ne";
  return op === "lt" || op === "le" || op === "gt" || op === "ge" || op === "eq" || op === "ne" || op === "lt_u" || op === "le_u" || op === "gt_u" || op === "ge_u";
}

/** The negation table for `isInvertibleComparison` ops. */
export const INVERT_CMP: ReadonlyMap<IrBinOp, IrBinOp> = new Map([
  ["lt", "ge"],
  ["le", "gt"],
  ["gt", "le"],
  ["ge", "lt"],
  ["eq", "ne"],
  ["ne", "eq"],
  ["lt_u", "ge_u"],
  ["le_u", "gt_u"],
  ["gt_u", "le_u"],
  ["ge_u", "lt_u"],
]);
