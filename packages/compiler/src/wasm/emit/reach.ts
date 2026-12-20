// The reachability scans feeding emitWasm's demand-driven inclusion, moved verbatim from wasm/emit.ts.

import { InlineAccess } from "./plan.js";
import { InterpPieceKind, IrInstr } from "../../ir.js";
import { TypeTable } from "./typetable.js";
import { ValType, valTypeByte } from "../encoder.js";

/**
 * Emit a complete standard WebAssembly binary for `module`.
 */

/** One pending step of emitList's work stack. */
export type EmitStep =
  /** Emit `instrs[i..]`, then pop. */
  | { kind: "list"; instrs: IrInstr[]; i: number }
  /** Emit the `else` opcode between an if's branches. */
  | { kind: "elseMark" }
  /** Close an `if` block. */
  | { kind: "endIf" }
  /** Emit an `if`-less while's condition test and conditional break; `eqz`
   *  false when the condition producer was emitted inverted (invertCmp). */
  | { kind: "condTest"; cond: number; eqz: boolean }
  /** Emit the while body's back-edge. */
  | { kind: "brCont" }
  /** Close a `while`'s loop and block. */
  | { kind: "endWhile" }
  /** Close the inliner's `blockScope` region. */
  | { kind: "endScope" };

/**
 * Every runtime helper a function calls, directly or from a nested block. A
 * call site whose plan expands in place contributes the helpers its inline
 * sequence reaches (heap-element dup, receiver or overwritten-element drop)
 * instead of the element-access helper itself — the helper then stays out of
 * the module unless some other site still calls it.
 */
export function collectCalled(instrs: IrInstr[], called: Set<string>, elementInline?: Map<IrInstr, InlineAccess>): void {
  // Explicit stack: lowered match arms nest one `if` per arm, so a recursive
  // walk would overflow the compiler stack on very large matches.
  const stack: IrInstr[][] = [instrs];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (instr.k === "call") {
        const inline = elementInline?.get(instr);
        if (inline !== undefined) {
          if (inline.dup) called.add("rho_dup");
          if (inline.drop) called.add("rho_drop");
          // A checked inlined site carries its own compare-and-trap path.
          if (inline.checked) called.add("__rho_trap");
          // The push fast path keeps the runtime call for its grow path.
          if (inline.shape.kind === "push") called.add(instr.func);
        } else {
          called.add(instr.func);
        }
      } else if (instr.k === "if") {
        stack.push(instr.else, instr.then);
      } else if (instr.k === "while") {
        stack.push(instr.body, instr.condInstrs);
      } else if (instr.k === "blockScope") {
        stack.push(instr.body);
      }
    }
  }
}

/**
 * Intern the wasm signature of every call_indirect in the function (env
 * parameter first). Must run before the type section payload is serialized.
 */
export function collectIndirectSigs(instrs: IrInstr[], types: TypeTable): void {
  // Explicit stack, like collectCalled.
  const stack: IrInstr[][] = [instrs];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (instr.k === "callIndirect") {
        const params = [ValType.I32, ...instr.paramWasm.map((t) => valTypeByte(t))];
        // The same result list the body's own site derives (retWasmList for a
        // value-struct result, the single width otherwise), so both ends
        // intern one signature.
        const results = instr.retWasmList !== undefined
          ? instr.retWasmList.map((t) => valTypeByte(t))
          : instr.retWasm === "none"
            ? []
            : [valTypeByte(instr.retWasm)];
        types.intern(params, results);
      } else if (instr.k === "if") {
        stack.push(instr.else, instr.then);
      } else if (instr.k === "while") {
        stack.push(instr.body, instr.condInstrs);
      } else if (instr.k === "blockScope") {
        stack.push(instr.body);
      }
    }
  }
}

/**
 * The shape of one `concatN`: its piece count plus each piece's kind. A body
 * exists per shape — a scalar piece rides a raw value into the concat and is
 * formatted straight into the result buffer, so `2:str,i32` and `2:str,str`
 * are different runtime functions.
 */
export function concatShapeKey(kinds: InterpPieceKind[]): string {
  return `${kinds.length}:${kinds.join(",")}`;
}

export function concatShapeKinds(instr: Extract<IrInstr, { k: "concatN" }>): InterpPieceKind[] {
  return instr.pieceKinds ?? instr.pieces.map(() => "str" as const);
}

/** Collect the shape key (and kinds) of every `concatN`, through nesting. */
export function collectConcatNShapes(instrs: IrInstr[], into: Map<string, InterpPieceKind[]>): void {
  // Explicit stack, like collectCalled.
  const stack: IrInstr[][] = [instrs];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      switch (instr.k) {
        case "concatN": {
          const kinds = concatShapeKinds(instr);
          into.set(concatShapeKey(kinds), kinds);
          break;
        }
        case "if":
          stack.push(instr.else, instr.then);
          break;
        case "while":
          stack.push(instr.body, instr.condInstrs);
          break;
        case "blockScope":
          stack.push(instr.body);
          break;
      }
    }
  }
}
