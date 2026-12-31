// The reachability scans feeding emitWasm's demand-driven inclusion.

import { InlineAccess } from "./plan.js";
import { InterpPieceKind, IrFunc, IrInstr } from "../../ir.js";
import { isWeak, RhoType, StructDef } from "../../types.js";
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
  /**
   * One `switch` dispatch step: close one `block`, emit its arm's body, and
   * branch to the dispatch's shared exit (`end` + body + `br`, in emit
   * order). `brDepth` is the branch depth to the exit block from the arm's
   * own position; `undefined` on the fallback arm, which falls through the
   * exit block's end instead of branching.
   */
  | { kind: "switchArm"; body: IrInstr[]; brDepth: number | undefined }
  /** One arm-completion branch to the `switch` dispatch's exit block. */
  | { kind: "brExit"; depth: number }
  /** Close the `switch`'s exit block (the dispatch's last `end`). */
  | { kind: "switchEnd" }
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
      } else if (instr.k === "switch") {
        stack.push(...instr.cases.map((c) => c.body), instr.fallback);
      } else if (instr.k === "while") {
        stack.push(instr.body, instr.condInstrs);
      } else if (instr.k === "blockScope") {
        stack.push(instr.body);
      }
    }
  }
}

/**
 * The helpers a kept function's own instructions call for directly — the
 * allocation, dup and drop sites the demand-driven inclusion must seed
 * before the reachability walk runs (an inlined element-access site
 * contributes through `collectCalled` instead, by what its expansion
 * reaches). `staticClosuresOn` names the build whose non-capturing
 * allocClosure sites fold to their pool address, contributing no
 * `rho_alloc`. Moved verbatim from module.ts when the switch dispatch's
 * walk lines pushed the emitter's assembling entry past the split's
 * 2,000-line ceiling.
 */
export function collectDirectHelpers(fn: IrFunc, called: Set<string>, staticClosuresOn: boolean): void {
  const stack: IrInstr[][] = [fn.body];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      switch (instr.k) {
        case "allocStruct":
        case "allocEnum":
        case "allocDyn":
          called.add("rho_alloc");
          break;
        case "allocClosure":
          // A static-closures build folds a non-capturing site to its pool
          // address (no rho_alloc call in the emitted body), so the helper
          // is only seeded when this site still allocates.
          if (!(staticClosuresOn && instr.captures.length === 0)) called.add("rho_alloc");
          break;
        case "dup":
          called.add(isWeak(fn.locals[instr.src!]!.type) ? "rho_weak_dup" : "rho_dup");
          break;
        case "dupReg":
          called.add(isWeak(fn.locals[instr.reg!]!.type) ? "rho_weak_dup" : "rho_dup");
          break;
        case "dupGuarded":
          // The guarded word op expands to the plain rho_dup/rho_drop pair
          // under the tag guard (emitGuardedWordOp), so the demand-driven
          // inclusion must seed both helpers exactly like the plain ops —
          // a module whose only heap traffic is guarded (build a guarded
          // enum, pass it, drop it) excludes the pair and the emitter's
          // `rt` lookup refuses the reference.
          called.add("rho_dup");
          break;
        case "dropField":
          called.add(instr.weak ? "rho_weak_drop" : "rho_drop");
          break;
        case "dropFieldGuarded":
          // The guarded field release expands to rho_drop under the tag
          // guard (the dropGuarded law at a field offset).
          called.add("rho_drop");
          break;
        case "drop":
          called.add(isWeak(fn.locals[instr.local!]!.type) ? "rho_weak_drop" : "rho_drop");
          break;
        case "dropGuarded":
          called.add("rho_drop");
          break;
        case "if":
          stack.push(instr.else, instr.then);
          break;
        case "switch":
          stack.push(...instr.cases.map((c) => c.body), instr.fallback);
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
      } else if (instr.k === "switch") {
        stack.push(...instr.cases.map((c) => c.body), instr.fallback);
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
        case "switch":
          stack.push(...instr.cases.map((c) => c.body), instr.fallback);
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

/**
 * Whether a kept function's type surface reaches `def`, directly or through
 * a struct field, enum payload, array element or function signature. The
 * compiler-provided Range def materializes the moment a range value is
 * checked (even inside a dead function); the emitter keeps its exported
 * ABI row only when some reachable function still names it.
 */
export function funcMentionsStructDef(fn: IrFunc, def: StructDef): boolean {
  const seen = new Set<object>();
  const mentions = (type: RhoType): boolean => {
    switch (type.kind) {
      case "struct": {
        if (type.def === def) return true;
        if (seen.has(type.def)) return false;
        seen.add(type.def);
        if (type.def.fixArray !== undefined && mentions(type.def.fixArray.elem)) return true;
        if (type.def.slice !== undefined && mentions(type.def.slice.elem)) return true;
        if (type.def.view !== undefined && mentions(type.def.view.elem)) return true;
        if (type.def.future !== undefined && mentions(type.def.future.result)) return true;
        return type.def.fields.some((f) => mentions(f.type));
      }
      case "enum": {
        if (seen.has(type.def)) return false;
        seen.add(type.def);
        return type.def.variants.some((v) => v.payloads.some((p) => mentions(p)));
      }
      case "array":
        return mentions(type.elem);
      case "weak":
        return mentions(type.inner);
      case "map":
        return mentions(type.key) || mentions(type.val);
      case "set":
        return mentions(type.elem);
      case "fn":
        return type.params.some((p) => mentions(p)) || mentions(type.ret);
      default:
        return false;
    }
  };
  return (
    fn.params.some((p) => mentions(p.type)) ||
    fn.locals.some((l) => mentions(l.type)) ||
    mentions(fn.retType)
  );
}
