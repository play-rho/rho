/**
 * @play-rho/compiler — Public API entry point.
 * Pure TypeScript with zero Node-only dependencies for browser compatibility.
 */

import { parse, ParseResult } from "./parser.js";
import { checkModule, CheckResult } from "./checker.js";
import { lowerModule } from "./lower.js";
import { eliminateTailRecursion } from "./tailrec.js";
import { insertRc, verifyRcBalance, RcVerifyResult } from "./rc.js";
import { emitWasm } from "./wasm/emit.js";
import { Diagnostic, makeError, makeSpan } from "./span.js";
import { IrModule } from "./ir.js";
import {
  buildProject,
  locateDiagnostic,
  ProjectCheck,
  ProjectImportInfo,
  ProjectModuleInfo,
  ProjectOptions,
} from "./project.js";

export const VERSION = "0.1.0";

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
export function rcBalanceDiagnostics(rcVerify: RcVerifyResult): Diagnostic[] {
  return rcVerify.diagnostics.map((d) =>
    // When the IR carried the function's declaration span, point at the
    // offending function; otherwise fall back to the file start.
    makeError(
      `internal RC balance error in '${d.func}': ${d.message}`,
      d.span ?? makeSpan(0, 0),
      "E0900",
    ),
  );
}

export type {
  ProjectOptions,
  ProjectCheck,
  ProjectModuleInfo,
  ProjectImportInfo,
};
export { locateDiagnostic };

/**
 * Type-check rho source code without emitting WebAssembly.
 *
 * With `opts.resolve` the source is compiled as a multi-file project:
 * `import "vector.rho";` declarations resolve through the callback and the
 * modules are checked together (see `compileProject`). Without it the source
 * is checked as a single file, exactly as before — imports are rejected.
 */
export function check(source: string, opts?: ProjectOptions): CheckResult {
  if (opts?.resolve === undefined) {
    const parsed = parse(source);
    return checkModule(parsed.module, parsed.diagnostics);
  }
  return buildProject(source, opts).check;
}

/**
 * Compile rho source code through the full pipeline:
 * Lexer -> Parser -> Type Checker -> IR Lowering -> RC Insert + Verify -> Wasm Binary.
 *
 * With `opts.resolve` imports resolve through the callback and the whole
 * project compiles (see `compileProject`); without `opts` the source is a
 * single file, exactly as before.
 */
export function compile(source: string, opts?: ProjectOptions): CompileResult {
  const checked = check(source, opts);
  if (!checked.ok) {
    return {
      ok: false,
      diagnostics: checked.diagnostics,
    };
  }
  return compileChecked(checked, opts);
}

/**
 * The post-check tail shared by `compile` and `compileProject`: lower to IR,
 * tail-call optimize, insert RC, verify the balance, emit Wasm. The verifier
 * must stay silent on anything that just went through `insertRc` — its failure
 * branch is the internal-bug tripwire that maps to E0900 diagnostics.
 */
function compileChecked(
  checked: CheckResult,
  opts: { tailCallOpt?: boolean } | undefined,
  forcedRcVerify?: RcVerifyResult, // test-only
): CompileResult {
  const ir = lowerModule(checked);
  if (opts?.tailCallOpt !== false) {
    eliminateTailRecursion(ir);
  }
  insertRc(ir);
  const rcVerify = forcedRcVerify ?? verifyRcBalance(ir);

  if (!rcVerify.ok) {
    return {
      ok: false,
      ir,
      rcVerify,
      diagnostics: [...checked.diagnostics, ...rcBalanceDiagnostics(rcVerify)],
    };
  }

  const wasm = emitWasm(ir);
  return {
    ok: true,
    wasm,
    ir,
    rcVerify,
    diagnostics: checked.diagnostics,
  };
}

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
export function compileWithForcedRcVerify(
  checked: CheckResult,
  forcedRcVerify: RcVerifyResult,
): CompileResult {
  return compileChecked(checked, undefined, forcedRcVerify);
}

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
export function compileProject(
  source: string,
  opts: ProjectOptions & { resolve: NonNullable<ProjectOptions["resolve"]> },
): ProjectCompileResult {
  const project = buildProject(source, opts);
  const checked = project.check;
  const result: CompileResult = checked.ok
    ? compileChecked(checked, opts)
    : { ok: false, diagnostics: checked.diagnostics };
  return { result, composite: project.composite, modules: project.modules };
}

/**
 * Check a multi-file project without emitting Wasm; returns the checker
 * result plus the composite source and module list for diagnostics printing.
 */
export function checkProject(
  source: string,
  opts: ProjectOptions & { resolve: NonNullable<ProjectOptions["resolve"]> },
): ProjectCheck {
  return buildProject(source, opts);
}

// Re-export pipeline stages and key types
export {
  tokenize,
  scanComments,
  splitInterpolation,
  unescapeStringLiteral,
  unescapeCharLiteral,
} from "./lexer.js";
export type { Token, TokenKind, LexResult, CommentToken, InterpPiece } from "./lexer.js";
export { parse } from "./parser.js";
export type { ParseResult };
export { format, formatResult } from "./format.js";
export type { FormatResult } from "./format.js";
export { checkModule } from "./checker.js";
export type { CheckResult, EnumCtorInfo, PatternInfo } from "./checker.js";
export { lowerModule } from "./lower.js";
export { eliminateTailRecursion } from "./tailrec.js";
export type { TailRecResult } from "./tailrec.js";
export { insertRc, verifyRcBalance } from "./rc.js";
export type { RcVerifyResult, RcVerifyDiagnostic } from "./rc.js";
export { emitWasm } from "./wasm/emit.js";
export { instantiateRho, wasiImports, RhoExit, RhoOOM } from "./host.js";
export type { WasiWrite, WasiRead } from "./host.js";
export {
  emitMinimalModule,
  encodeU32,
  encodeS32,
  encodeS64,
  encodeString,
  ValType,
} from "./wasm/encoder.js";
export {
  makeSpan,
  mergeSpans,
  makeError,
  makeWarning,
  offsetToLineCol,
  formatDiagnostic,
} from "./span.js";
export type { Span, LineCol, Severity, Diagnostic } from "./span.js";
export type * from "./ast.js";
export type {
  RhoType,
  PrimName,
  PrimType,
  StructDef,
  StructType,
  EnumDef,
  EnumType,
  FieldLayout,
  VariantLayout,
  VariantSlotLayout,
  FnSignature,
  FnType,
  ClosureDef,
  WasmVal,
} from "./types.js";
export type {
  ClosureCapture,
  ClosureInfo,
  FnValueInfo,
  FnCallInfo,
  MethodValueInfo,
} from "./checker.js";
export type { IrModule, IrFunc, IrInstr, IrLocal } from "./ir.js";
