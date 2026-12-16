/**
 * @play-rho/compiler — Public API entry point.
 * Pure TypeScript with zero Node-only dependencies for browser compatibility.
 */
import { ParseResult } from "./parser.js";
import { CheckResult } from "./checker.js";
import { RcVerifyResult } from "./rc.js";
import { Diagnostic } from "./span.js";
import { IrModule } from "./ir.js";
import { locateDiagnostic, ProjectCheck, ProjectDependency, ProjectImportInfo, ProjectModuleInfo, ProjectOptions, ProjectScope } from "./project.js";
export declare const VERSION = "0.1.0";
export interface CompileResult {
    ok: boolean;
    wasm?: Uint8Array;
    ir?: IrModule;
    rcVerify?: RcVerifyResult;
    diagnostics: Diagnostic[];
}
/**
 * Map RC-balance verification failures to user-facing E0900 diagnostics.
 * A failure is an internal invariant break (the deterministic RC pass must
 * balance), so the diagnostic carries the IR function and the verifier's own
 * explanation, spanning the offending function's name when the IR was lowered
 * from a checked module.
 */
export declare function rcBalanceDiagnostics(rcVerify: RcVerifyResult): Diagnostic[];
export type { ProjectOptions, ProjectCheck, ProjectModuleInfo, ProjectImportInfo, ProjectDependency, ProjectScope, };
export { locateDiagnostic };
/**
 * Type-check rho source code without emitting WebAssembly.
 *
 * With `opts.resolve` the source is compiled as a multi-file project:
 * `import "vector.rho";` declarations resolve through the callback and the
 * modules are checked together (see `compileProject`). Without it the source
 * is checked as a single file, exactly as before — imports are rejected.
 */
export declare function check(source: string, opts?: ProjectOptions): CheckResult;
/**
 * Compile rho source code through the full pipeline:
 * Lexer -> Parser -> Type Checker -> IR Lowering -> RC Insert + Verify -> Wasm Binary.
 *
 * With `opts.resolve` imports resolve through the callback and the whole
 * project compiles (see `compileProject`); without `opts` the source is a
 * single file, exactly as before.
 */
export declare function compile(source: string, opts?: ProjectOptions): CompileResult;
/**
 * Run the lowering + RC + emit tail of `compile` on an already-checked module,
 * with the balance verifier's result replaced by `forcedRcVerify`.
 *
 * // test-only
 * No rho source can reach `compile`'s tripwire branch: the deterministic RC
 * pass must balance, so the verifier firing means a compiler bug. The test
 * suite drives the branch through this injection point instead, pinning the
 * failure shape (`ok: false`, E0900 diagnostics merged in). Not part of the
 * supported API; do not call from production code.
 */
export declare function compileWithForcedRcVerify(checked: CheckResult, forcedRcVerify: RcVerifyResult): CompileResult;
/** One multi-file compilation: the compile result plus project bookkeeping. */
export interface ProjectCompileResult {
    /** The merged-program result; diagnostics carry `file` per module. */
    result: CompileResult;
    /** Root source, then each imported file after a newline, in load order. */
    composite: string;
    /** Loaded modules in load order; index 0 is the root file. */
    modules: ProjectModuleInfo[];
}
/**
 * Compile a multi-file project: `import "vector.rho";` declarations resolve
 * through `opts.resolve` (return the imported file's source, or null when it
 * cannot be read), depth-first relative to the importing file. Modules are
 * flattened into one program: their items are used qualified (`vector::Item`,
 * `vector::fn(...)`), nothing is re-exported, cycles are errors, and only the
 * root file may define `main`. Diagnostics carry composite-source spans plus
 * a `file`; `composite` holds the joined sources for printing them.
 *
 * Single-file callers should stay on `compile(source)`, which rejects imports.
 */
export declare function compileProject(source: string, opts: ProjectOptions & {
    resolve: NonNullable<ProjectOptions["resolve"]>;
}): ProjectCompileResult;
/**
 * Check a multi-file project without emitting Wasm; returns the checker
 * result plus the composite source and module list for diagnostics printing.
 */
export declare function checkProject(source: string, opts: ProjectOptions & {
    resolve: NonNullable<ProjectOptions["resolve"]>;
}): ProjectCheck;
export { tokenize, scanComments, splitInterpolation, unescapeStringLiteral, unescapeCharLiteral, } from "./lexer.js";
export type { Token, TokenKind, LexResult, CommentToken, InterpPiece } from "./lexer.js";
export { parse } from "./parser.js";
export type { ParseResult };
export { format, formatResult, FORMAT_WIDTH } from "./format.js";
export type { FormatResult } from "./format.js";
export { checkModule, AssignmentFlow, pubOverloadMessage } from "./checker.js";
export type { CheckResult, EnumCtorInfo, PatternInfo } from "./checker.js";
export { lowerModule } from "./lower.js";
export { eliminateTailRecursion } from "./tailrec.js";
export type { TailRecResult } from "./tailrec.js";
export { inlineFunctions } from "./inline.js";
export type { InlineResult } from "./inline.js";
export { insertRc, verifyRcBalance } from "./rc.js";
export type { RcVerifyResult, RcVerifyDiagnostic } from "./rc.js";
export { emitWasm } from "./wasm/emit.js";
export type { EmitOptions } from "./wasm/emit.js";
export { instantiateRho, wasiImports, RhoExit, RhoOOM, RhoAbiMismatch, RhoSimdUnsupported, simdSupported, readRhoAbiVersion, RHO_ABI_VERSION } from "./host.js";
export type { WasiWrite, WasiRead, HostImports } from "./host.js";
export { readRhoAbi, RHO_SCALAR_TS_TYPES, RHO_RICH_TS_TYPES, rhoValueTsType, boundaryAbiValue, ABI_VALUE_KIND_CODES, isObjectValue } from "./abi.js";
export type { RhoAbi, RhoAbiExport, RhoAbiImport, RhoAbiValueType, RhoAbiValueKind, RhoAbiStructField, RhoAbiEnumVariant, RhoAbiObjectKind } from "./abi.js";
export { generateDeclarations, walkDeclarableMethods, TS_IDENTIFIER, TS_RESERVED } from "./dts.js";
export type { DeclarationResult, DeclarationOptions, DeclarationWalkOptions, DeclaredMethodShape } from "./dts.js";
export { emitMinimalModule, encodeU32, encodeS32, encodeS64, encodeString, ValType, } from "./wasm/encoder.js";
export { makeSpan, mergeSpans, makeError, makeWarning, offsetToLineCol, formatDiagnostic, } from "./span.js";
export type { Span, LineCol, Severity, Diagnostic } from "./span.js";
export type * from "./ast.js";
export type { RhoType, PrimName, PrimType, StructDef, StructType, EnumDef, EnumType, FieldLayout, VariantLayout, VariantSlotLayout, FnSignature, FnType, ClosureDef, WasmVal, } from "./types.js";
export type { ClosureCapture, ClosureInfo, FnValueInfo, FnCallInfo, MethodValueInfo, } from "./checker.js";
export { elideBoundsChecks } from "./bounds.js";
export { hoistInvariantAccess } from "./hoist.js";
export { STRING_POOL_BASE, TRAP_RECORD_ADDR, TRAP_RECORD_SIZE, TRAP_KIND_NONE, TRAP_KIND_INDEX_OOB, TRAP_KIND_OOM, TRAP_KIND_DIV_FAULT, TRAP_KIND_DEPTH, TRAP_KIND_ASSERT, TRAP_KIND_EXTERN, TRAP_SOURCE_NAME, TRAP_SOURCE_NAME_CAPACITY, } from "./ir.js";
export { DEFAULT_DEPTH_LIMIT } from "./wasm/emit.js";
export type { IrModule, IrFunc, IrInstr, IrLocal } from "./ir.js";
//# sourceMappingURL=index.d.ts.map