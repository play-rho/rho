/**
 * `rc-insert` pass: makes reference-count ownership explicit in the IR by
 * inserting `Dup` / `Drop` style instructions for heap-allocated values
 * (structs, enums, strings), plus `verifyRcBalance`, a static IR balance
 * checker that validates ownership discipline after insertion.
 *
 * Ownership model:
 *  - Every heap-typed local slot holds at most one owned reference.
 *  - Reading a heap local bumps the refcount (`dup`) and yields a new owned slot.
 *  - Consuming instructions (call args, stores, returns, field/payload writes)
 *    take ownership (the source slot is zeroed at emission after the move).
 *  - Every slot initialized within a scope is dropped exactly once at scope end
 *    (or earlier on reassignment / return / break / continue).
 *  - Drops are null-safe at runtime (rho_drop(0) is a no-op), so conservative
 *    insertions on partially-initialized paths remain correct.
 *
 * Heap object header (8 bytes as per spec): strong_rc: u32, weak_rc: u32,
 * followed by a u32 runtime type tag used by rho_drop for field disposal.
 */
import { IrModule } from "./ir.js";
import { EnumDef } from "./types.js";
import { Span } from "./span.js";
export interface RcVerifyDiagnostic {
    func: string;
    message: string;
    /** Span of the offending function's name, when the IR carried one. */
    span?: Span;
}
export interface RcVerifyResult {
    ok: boolean;
    diagnostics: RcVerifyDiagnostic[];
}
/**
 * Insert explicit RC management instructions into every function of the module.
 * Mutates function bodies in place (replaces each `body` with the transformed list).
 */
export declare function insertRc(module: IrModule): IrModule;
/**
 * Statically verify RC balance of a (post-insert) IR module.
 * Returns per-function diagnostics; ok === true when every function is balanced.
 */
export declare function verifyRcBalance(module: IrModule): RcVerifyResult;
export type { EnumDef };
//# sourceMappingURL=rc.d.ts.map