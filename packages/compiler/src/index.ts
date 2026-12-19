/**
 * @play-rho/compiler — Public API entry point.
 * Pure TypeScript with zero Node-only dependencies for browser compatibility.
 */

import { parse, ParseResult } from "./parser.js";
import { checkModule, CheckResult } from "./checker.js";
import { lowerModule } from "./lower.js";
import { eliminateTailRecursion } from "./tailrec.js";
import { inlineFunctions } from "./inline.js";
import { devirtualizeCalls } from "./devirt.js";
import { propagateConstants } from "./constprop.js";
import { elideBoundsChecks } from "./bounds.js";
import { rewriteBulkFills } from "./bulkfill.js";
import { rewriteBulkCopies } from "./bulkcopy.js";
import { presizeComputedFills } from "./presize.js";
import { unrollLcgRecurrences } from "./lcgunroll.js";
import { unrollCountingLoops } from "./unroll.js";
import { hoistInvariantAccess } from "./hoist.js";
import { reduceInductionAddresses } from "./strength.js";
import { coalesceTempLocals } from "./coalesce.js";
import { insertRc, verifyRcBalance, RcVerifyResult } from "./rc.js";
import { emitWasm, EmitOptions } from "./wasm/emit.js";
import { Diagnostic, makeError, makeSpan } from "./span.js";
import { IrModule } from "./ir.js";
import {
  buildProject,
  locateDiagnostic,
  ProjectCheck,
  ProjectDependency,
  ProjectImportInfo,
  ProjectModuleInfo,
  ProjectOptions,
  ProjectScope,
  unitImportHints,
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
  ProjectDependency,
  ProjectScope,
};
export { locateDiagnostic, unitImportHints };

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
    // The build's feature gates ride the single-file check stage too:
    // `build.simd = false` rejects every SIMD builtin call at its site.
    // The unit hints ride as well, so an in-memory host that enumerates the
    // std units gets the forgotten-import diagnostic without a resolver.
    const moduleHints = unitImportHints(opts?.dependencyUnits);
    return checkModule(parsed.module, parsed.diagnostics, {
      simdDisabled: opts?.build?.simd === false,
      ...(moduleHints !== undefined ? { moduleHints } : {}),
    });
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
  return compileChecked(checked, { ...opts, source });
}

/**
 * The post-check tail shared by `compile` and `compileProject`: lower to IR,
 * tail-call optimize, inline the small user functions the budgets admit,
 * fold/propagate scalar constants, elide the bounds checks the range
 * analysis can prove, insert RC, verify the balance, emit Wasm. The
 * verifier must stay silent on anything that just went through `insertRc` —
 * its failure branch is the internal-bug tripwire that maps to E0900
 * diagnostics. Inlining sits after tailrec (rewritten tail-recursion loops
 * are never re-inlined through; see inline.ts) and before elision (inlined
 * loop bodies feed the range analysis) and rc-insert (the merged body
 * receives its RC operations like hand-written code, and the verifier
 * checks it like any other function). Constant folding sits after inlining
 * (inlining is what exposes callee constants as local dataflow; see
 * constprop.ts) and before elision (a folded index presents the range
 * analysis a plain `const` producer its chase already understands, so
 * folding only strengthens the proof).
 */
function compileChecked(
  checked: CheckResult,
  opts: {
    tailCallOpt?: boolean;
    path?: string;
    modulePath?: string;
    build?: EmitOptions;
    /** The root source, for the Result-main Err site suffix (see lowerModule). */
    source?: string;
  } | undefined,
  forcedRcVerify?: RcVerifyResult, // test-only
): CompileResult {
  // The build's debug flag decides whether debug_assert checks lower at all
  // (off: the call compiles to nothing, its condition never evaluated).
  const ir = lowerModule(checked, {
    debug: opts?.build?.debug === true,
    ...(opts?.source !== undefined ? { source: opts.source } : {}),
    ...(opts?.path !== undefined ? { path: opts.path } : {}),
  });
  if (opts?.tailCallOpt !== false) {
    eliminateTailRecursion(ir);
  }
  // User-function inlining: see inline.ts for the pipeline-position argument
  // and the eligibility/budget laws.
  inlineFunctions(ir);
  // Closure devirtualization: see devirt.ts for the position argument (the
  // inliner's argument transfers expose caller-created closure objects as the
  // inlined bodies' plain locals, whose indirect calls are then statically
  // dispatchable) and the loop-stability/slot-shape laws.
  devirtualizeCalls(ir);
  // Scalar constant folding/propagation + block-local GVN: see constprop.ts
  // for the position argument (after inlining exposed the constants, before
  // the range analysis that reads folded producers) and the safety laws
  // (trap shapes never fold; only non-heap scalars are rewritten; the
  // balance verifier re-checks the module after it, like after every IR pass).
  propagateConstants(ir);
  // Elision runs before rc-insert: the shapes it matches are the lowerer's,
  // and rc-insert treats the renamed `*_unchecked` calls like any other
  // element access when picking borrowed variants. The bulk-fill rewrite
  // also matches lowerer shapes and produces an ordinary heap-producing call
  // for rc-insert to see, so it sits between the two for the same reason.
  elideBoundsChecks(ir);
  rewriteBulkFills(ir);
  // The bulk copy/fill rewrite matches post-elision shapes (the `_unchecked`
  // names ARE its bounds proof) and emits an ordinary borrowed runtime call
  // for rc-insert, so it sits in the same window as the bulk-fill rewrite.
  rewriteBulkCopies(ir);
  // Computed-fill pre-sizing trades a counting push loop's doubling sequence
  // for one exact-capacity constructor plus bounds-proven element stores
  // (see presize.ts). It runs AFTER the bulk-fill rewrite (a uniform-constant
  // fill keeps its one-instruction memory.fill; the computed shapes this pass
  // takes are exactly the ones bulkfill refuses) and BEFORE rc-insert, whose
  // borrowed-call fold treats the rewritten stores like any elided set.
  presizeComputedFills(ir);
  unrollLcgRecurrences(ir);
  // The counting-loop 2x unroll sits before rc-insert (like the LCG rewrite):
  // the two body copies are ordinary code to rc-insert, and the hoist,
  // strength-reduction and coalescing passes annotate and fold each copy
  // independently afterwards.
  unrollCountingLoops(ir);
  insertRc(ir);
  // The loop hoist reads `borrowRecv`, so it sits after rc-insert and before
  // the balance verifier, which re-checks the module including the hoists'
  // two plain non-heap field loads per receiver. Strength reduction reads the
  // hoist's annotations as its loop qualification and adds only plain non-heap
  // i32 computation, so the same verifier re-check covers it.
  hoistInvariantAccess(ir);
  reduceInductionAddresses(ir);
  // Temp-local coalescing folds the lowerer's write-once copy chains at the
  // IR level (non-heap operands only, so no RC interaction); the balance
  // verifier re-checks the module after it, like after every IR pass.
  coalesceTempLocals(ir);
  const rcVerify = forcedRcVerify ?? verifyRcBalance(ir);

  if (!rcVerify.ok) {
    return {
      ok: false,
      ir,
      rcVerify,
      diagnostics: [...checked.diagnostics, ...rcBalanceDiagnostics(rcVerify)],
    };
  }

  const wasm = emitWasm(ir, opts?.modulePath ?? opts?.path, opts?.build);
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
    ? compileChecked(checked, { ...opts, source })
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
export { pubOverloadMessage } from "./checker.js";
export type { CheckResult, ConstDef, EnumCtorInfo, PatternInfo } from "./checker.js";
export { lowerModule } from "./lower.js";
export { eliminateTailRecursion } from "./tailrec.js";
export type { TailRecResult } from "./tailrec.js";
export { inlineFunctions } from "./inline.js";
export type { InlineResult } from "./inline.js";
export { devirtualizeCalls } from "./devirt.js";
export { insertRc, verifyRcBalance } from "./rc.js";
export type { RcVerifyResult, RcVerifyDiagnostic } from "./rc.js";
export { emitWasm } from "./wasm/emit.js";
export type { EmitOptions } from "./wasm/emit.js";
export { instantiateRho, wasiImports, RhoExit, RhoOOM, RhoAbiMismatch, RhoSimdUnsupported, simdSupported, readRhoAbiVersion, RHO_ABI_VERSION, RHO_CLOCK_NAMESPACE, rhoClockImports, rhoClockGroupFor } from "./host.js";
export type { WasiWrite, WasiRead, HostImports } from "./host.js";
export { readRhoAbi, RHO_SCALAR_TS_TYPES, RHO_RICH_TS_TYPES, RHO_ARRAY_TS_TYPES, rhoValueTsType, boundaryAbiValue, ABI_VALUE_KIND_CODES, isObjectValue, isArrayValue } from "./abi.js";
export type { RhoAbi, RhoAbiExport, RhoAbiImport, RhoAbiValueType, RhoAbiValueKind, RhoAbiStructField, RhoAbiEnumVariant, RhoAbiObjectKind, RhoAbiArrayKind } from "./abi.js";
export { generateDeclarations, walkDeclarableMethods, tsParamName, TS_IDENTIFIER, TS_RESERVED, rhoTsNames, rhoTsPrefix } from "./dts.js";
export type { DeclarationResult, DeclarationOptions, DeclarationWalkOptions, DeclaredMethodShape, RhoTsNames } from "./dts.js";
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
export {
  STRING_POOL_BASE,
  TRAP_RECORD_ADDR,
  TRAP_KIND_NONE,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_OOM,
  TRAP_KIND_DIV_FAULT,
  TRAP_KIND_DEPTH,
  TRAP_KIND_ASSERT,
  TRAP_KIND_EXTERN,
  TRAP_KIND_RESULT_ERR,
  TRAP_KIND_OPTION_NONE,
  OPTION_NONE_TRAP_MESSAGE,
  TRAP_SOURCE_NAME,
  TRAP_SOURCE_NAME_CAPACITY,
} from "./ir.js";
export type { IrModule, IrFunc, IrInstr, IrLocal } from "./ir.js";
// builtins-doc.ts is deliberately NOT re-exported into this barrel: the barrel rides every browser bundle of the compiler, and the builtin doc tables are pure data — consumers (lsp analysis, `rho doc`, the api page) import the zero-dependency subpath `@play-rho/compiler/builtins-doc` directly.
// The barrel was swept for orphaned value re-exports on 2026-12-18 (the cov4 dead-code audit's last item): `checkModule`, `AssignmentFlow`, `elideBoundsChecks`, `hoistInvariantAccess`, `FORMAT_WIDTH`, `DEFAULT_DEPTH_LIMIT` and `TRAP_RECORD_SIZE` had no consumer outside their defining module (a word-boundary grep over packages, tools — the sweep predates the probe harnesses' move into tools, which it also covered — demo and examples), so their barrel lines are gone — each symbol stays exported from its own module for internal cross-file use. The pass-level exports that remain (`lowerModule`, `eliminateTailRecursion`, `inlineFunctions`, `insertRc`, `verifyRcBalance`, `emitWasm`, `emitMinimalModule`, the encoder encodings) are alive: single-pass tests drive them through this public surface.
