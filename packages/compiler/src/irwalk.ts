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
      return instr.dst;
    case "declareLocal":
      return instr.local;
    case "call":
      return instr.dst;
    default:
      return undefined;
  }
}

/** The sub-lists one control instruction owns (its nested bodies). */
export function subLists(instr: IrInstr): IrInstr[][] {
  if (instr.k === "if") return [instr.then, instr.else];
  if (instr.k === "while") return [instr.condInstrs, instr.body];
  if (instr.k === "blockScope") return [instr.body];
  return [];
}

/** Walk every instruction with its containing list, nested flow included. */
export function walkInstrs(instrs: IrInstr[], visit: (instr: IrInstr, list: IrInstr[]) => void): void {
  const stack: IrInstr[][] = [instrs];
  while (stack.length > 0) {
    const list = stack.pop()!;
    for (const instr of list) {
      visit(instr, list);
      const subs = subLists(instr);
      for (const sub of subs) stack.push(sub);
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
    instr.k === "binop" ||
    instr.k === "unop" ||
    instr.k === "convert" ||
    instr.k === "convertInt" ||
    instr.k === "reinterpret"
  );
}
