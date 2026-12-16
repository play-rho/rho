/**
 * Lowering: checked AST -> mid-level IR.
 *
 * Expressions are evaluated into fresh local slots; heap-typed temporaries hold
 * owned references. The RC pass (`rc.ts`) later makes ownership transfers and
 * scope-end releases explicit by inserting Dup/Drop instructions.
 */
import { MatchArm, Pattern } from "./ast.js";
import { CheckResult } from "./checker.js";
import { IrModule, STRING_POOL_BASE } from "./ir.js";
/**
 * Lower a checked module into IR.
 */
export declare function lowerModule(check: CheckResult, opts?: {
    debug?: boolean;
}): IrModule;
export type { IrModule, IrFunc, IrInstr, IrLocal } from "./ir.js";
export { STRING_POOL_BASE };
export type { Pattern, MatchArm };
//# sourceMappingURL=lower.d.ts.map