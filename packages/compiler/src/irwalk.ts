/**
 * Shared IR walk helpers for the optimizer passes. Four passes (strength,
 * lcgunroll, unroll, coalesce) carry byte-identical copies of these — one
 * module keeps the browser bundle from shipping four of each.
 */

import { IrInstr } from "./ir.js";

/** The local this instruction writes, when it writes one. */
export function writerOf(instr: IrInstr): number | undefined {
  switch (instr.k) {
    case "const":
    case "loadStaticString":
    case "loadLocal":
    case "storeLocal":
    case "dup":
    case "binop":
    case "unop":
    case "simdSplat":
    case "simdExtractLane":
    case "simdReplaceLane":
    case "simdBitSelect":
    case "simdShuffle":
    case "convert":
    case "reinterpret":
    case "convertInt":
    case "enumTag":
    case "loadField":
    case "loadPayload":
    case "concatN":
    case "allocStruct":
    case "allocEnum":
    case "allocClosure":
    case "allocDyn":
    case "enumInit":
    case "groupInit":
    case "groupGet":
    case "groupSet":
      return instr.dst;
    case "declareLocal":
      return instr.local;
    case "call":
      return instr.dst;
    default:
      return undefined;
  }
}

/** Walk every instruction with its containing list, nested flow included. */
export function walkInstrs(instrs: IrInstr[], visit: (instr: IrInstr, list: IrInstr[]) => void): void {
  const stack: IrInstr[][] = [instrs];
  while (stack.length > 0) {
    const list = stack.pop()!;
    for (const instr of list) {
      visit(instr, list);
      // Each nested body pushed element by element, in list order — the pop
      // order (and so the visit order over nested bodies) is the walk's
      // contract — but no per-instruction array is built: a match-lowered
      // body meets this walk millions of times per compile, and a fresh
      // array per control instruction was pure young-gen garbage.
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
}

/** Collect every local written anywhere inside the given instructions. */
export function collectWrites(instrs: IrInstr[], into: Set<number>): void {
  walkInstrs(instrs, (instr) => {
    const dst = writerOf(instr);
    if (dst !== undefined) into.add(dst);
  });
}

/** The instruction kinds a flat pure body may contain besides its calls. */
export function scalarKind(instr: IrInstr): boolean {
  return (
    instr.k === "const" ||
    instr.k === "loadLocal" ||
    instr.k === "storeLocal" ||
    instr.k === "declareLocal" ||
    instr.k === "groupInit" ||
    instr.k === "groupGet" ||
    instr.k === "groupSet" ||
    instr.k === "binop" ||
    instr.k === "unop" ||
    instr.k === "convert" ||
    instr.k === "convertInt" ||
    instr.k === "reinterpret"
  );
}

/** Reads of one local across the given instructions (nested flow included). */
export function readCount(instrs: IrInstr[], target: number): number {
  let n = 0;
  const note = (l: number | undefined): void => {
    if (l === target) n++;
  };
  walkInstrs(instrs, (instr) => {
    switch (instr.k) {
      case "loadLocal":
      case "storeLocal":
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
      case "declareLocal":
        note(instr.init);
        break;
      case "binop":
        note(instr.lhs);
        note(instr.rhs);
        break;
      case "call":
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
      case "concatN":
        for (const p of instr.pieces) note(p);
        break;
      case "callIndirect":
        note(instr.callee);
        note(instr.slot);
        for (const a of instr.args) note(a);
        break;
      case "groupInit":
        for (const f of instr.fields) note(f.src);
        break;
      case "groupGet":
        note(instr.src);
        break;
      case "groupSet":
        note(instr.src);
        break;
      default:
        break;
    }
  });
  return n;
}
