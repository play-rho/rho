/**
 * Shared IR walk helpers for the optimizer passes. Four passes (strength,
 * lcgunroll, unroll, coalesce) carry byte-identical copies of these — one
 * module keeps the browser bundle from shipping four of each.
 */
import { IrInstr } from "./ir.js";
/** The local this instruction writes, when it writes one. */
export declare function writerOf(instr: IrInstr): number | undefined;
/** The sub-lists one control instruction owns (its nested bodies). */
export declare function subLists(instr: IrInstr): IrInstr[][];
/** Walk every instruction with its containing list, nested flow included. */
export declare function walkInstrs(instrs: IrInstr[], visit: (instr: IrInstr, list: IrInstr[]) => void): void;
/** Collect every local written anywhere inside the given instructions. */
export declare function collectWrites(instrs: IrInstr[], into: Set<number>): void;
/** The instruction kinds a flat pure body may contain besides its calls. */
export declare function scalarKind(instr: IrInstr): boolean;
/** Reads of one local across the given instructions (nested flow included). */
export declare function readCount(instrs: IrInstr[], target: number): number;
//# sourceMappingURL=irwalk.d.ts.map