/**
 * Type checker for rho.
 * Supports Wasm primitives, structs, enums, local type inference, mandatory
 * top-level signatures, if/else expression typing, and match exhaustiveness.
 * Produces span-backed diagnostics and never throws on type errors.
 */


// The checker's successors live in checker/: the phase fragments assemble below into the class
// `checkModule` drives, and the moved prelude/postlude modules keep their names by concern. This
// file keeps the module path every compiler import site uses.

import { Module } from "./ast.js";
import type { RhoType } from "./types.js";
import type { WasiSetting } from "./capabilities.js";
import { Checker } from "./checker/core.js";
import { collectBoundaryEnumsFromAst } from "./checker/exportlaw.js";
import { hoistAsyncAwaits } from "./await-hoist.js";
import { CheckResult } from "./checker/records.js";
import { DIAGNOSTIC_LIMIT_CODE, Diagnostic, diagnosticLimitNote } from "./span.js";
import { WithEnv } from "./checker/env.js";
import { WithItems } from "./checker/items.js";
import { WithSliceViews } from "./checker/sliceviews.js";
import { WithMono } from "./checker/mono.js";
import { WithExternClass } from "./checker/extern-class.js";
import { WithDynamic } from "./checker/dynamic.js";
import { WithConstArgs } from "./checker/const-args.js";
import { WithComptime } from "./checker/comptime.js";
import { WithGenMethods } from "./checker/genmethods.js";
import { WithVariadics } from "./checker/variadics.js";
import { WithDefaults } from "./checker/defaults.js";
import { WithImpls } from "./checker/impls.js";
import { WithAssoc } from "./checker/assoc.js";
import { WithTypes } from "./checker/types.js";
import { WithExpressions } from "./checker/expressions.js";
import { WithShow } from "./checker/show.js";
import { WithEqCmp } from "./checker/eqcmp.js";
import { WithPacked } from "./checker/packed.js";
import { WithClone } from "./checker/clone.js";
import { WithPrimOperatorTraits } from "./checker/prim-traits.js";
import { WithKeys } from "./checker/keys.js";
import { WithJson } from "./checker/json.js";
import { WithOperators } from "./checker/operators.js";
import { WithCalls } from "./checker/calls.js";
import { WithOverloads } from "./checker/overloads.js";
import { WithIndexing } from "./checker/indexing.js";
import { WithMethods } from "./checker/methods.js";
import { WithHandleMethods } from "./checker/methods-handles.js";
import { WithEnumMethods } from "./checker/methods-enum.js";
import { WithRange } from "./checker/range.js";
import { WithReceiverPlaceLaws } from "./checker/methods-receivers.js";
import { WithUnitMethodSugar } from "./checker/methods-sugar.js";
import { WithBuiltinCalls } from "./checker/builtin-calls.js";
import { WithTypeargs } from "./checker/typeargs.js";
import { WithMethodValues } from "./checker/method-values.js";
import { WithLiterals } from "./checker/literals.js";
import { WithClosureInference } from "./checker/closure-infer.js";
import { WithClosures } from "./checker/closures.js";
import { WithBlocks } from "./checker/blocks.js";
import { WithPatterns } from "./checker/patterns.js";
import { WithStatements } from "./checker/statements.js";
import { WithAsync } from "./checker/async.js";
import { WithRealtime } from "./checker/realtime.js";

export type {
  AssocUse,
  TryInfo,
  OptionResultMethod,
  BuiltinCallInfo,
  ClosureCapture,
  ClosureInfo,
  FnValueInfo,
  MethodValueInfo,
  VariantCtorValueInfo,
  FnCallInfo,
  DynVtableEntry,
  DynUpcastInfo,
  DynReboxInfo,
  DynMethodInfo,
  ShowCallSite,
  KeyHelperSet,
  CheckResult,
  RedundantCast,
  UnwrapOrMatch,
  WideningInfo,
  EnumCtorInfo,
  PatternInfo,
  ForIteratorRecord,
  LoopBreakRecord,
  ValueStructCarrier,
  SliceCarrier,
  ConstDef,
} from "./checker/records.js";
export type {
  SimdOp,
  FloatMathOp,
  FloatClassOp,
  CheckedArithOp,
  IntBitOp,
} from "./checker/surfaces.js";
export { AssignmentFlow, reviveCheckResult } from "./checker/records.js";
export { pubOverloadMessage } from "./checker/names.js";
export { SIMD_SURFACE_METHOD_NAMES } from "./checker/surfaces.js";
export { resultMainShape } from "./checker/coverage.js";
export { blockDiverges } from "./checker/diverges.js";

const CheckerFull =
  WithEnv(
  WithItems(
  WithSliceViews(
  WithMono(
  WithExternClass(
  WithDynamic(
  WithComptime(
  WithConstArgs(
  WithGenMethods(
  WithVariadics(
  WithDefaults(
  WithImpls(
  WithAssoc(
  WithTypes(
  WithExpressions(
  WithShow(
  WithEqCmp(
  WithPacked(
  WithClone(
  WithPrimOperatorTraits(
  WithKeys(
  WithJson(
  WithOperators(
  WithCalls(
  WithOverloads(
  WithIndexing(
  WithMethods(
  WithHandleMethods(
  WithEnumMethods(
  WithRange(
  WithReceiverPlaceLaws(
  WithUnitMethodSugar(
  WithBuiltinCalls(
  WithTypeargs(
  WithMethodValues(
  WithLiterals(
  WithClosureInference(
  WithClosures(
  WithBlocks(
  WithPatterns(
  WithStatements(
  WithAsync(
  WithRealtime(
    Checker,
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  )
  );


/**
 * Type check a parsed module. Never throws; collects diagnostics.
 */
export function checkModule(
  module: Module,
  parseDiagnostics: Diagnostic[] = [],
  opts?: {
    simdDisabled?: boolean;
    moduleHints?: ReadonlyMap<string, string>;
    features?: readonly string[];
    cfgDropped?: ReadonlyMap<string, string>;
    /**
     * The mint alias classes the project driver attested: a minted module
     * internal name -> the stem's first registration, recorded only when the
     * two entries' bytes are equal (one module resolved through two install
     * roots). The method-call sugar's fallback collapses alias-equal
     * candidates into one — the search reads the two registrations of the
     * same function as one candidate instead of refusing the call as
     * ambiguous. Absent: the search runs as before.
     */
    mintAliases?: ReadonlyMap<string, string>;
    /**
     * The composite-source ranges of the compiler's reserved intrinsic
     * module (core.raw) — the same table the project driver builds from the
     * load's intrinsic mark and hands the checker. The raw vocabulary's gate
     * (RAW_PRIMITIVES) consults it: the bare snake_case primitives resolve
     * only inside these ranges, so a caller checking a module outside the
     * project driver marks its intrinsic files here. Absent: the compile
     * carries no intrinsic module, and no primitive resolves.
     */
    rawRanges?: readonly { start: number; end: number }[];
    /** The build's constant overrides (`EmitOptions.define`); see checker/builddefine.ts. */
    define?: Readonly<Record<string, string>>;
    /** The build's `[host] wasi` setting (EmitOptions.host.wasi; absent = "full") — the E0320 host-surface gate. */
    hostWasi?: WasiSetting;
    /** Whether the build is a library build (`EmitOptions.library`) — a library's main has no `_start` wrapper. */
    libraryBuild?: boolean;
    /** The comptime evaluation budgets (`EmitOptions.comptime`); absent: the defaults. */
    comptime?: { maxSteps?: number; maxDepth?: number };
    /**
     * The library build's `[lib.instantiate]` keys (the manifest's table):
     * each names a generic item instantiation compiled into the module
     * without a call site, owning a `$name` door in the section's link
     * record. Seeded after the module's own bodies check, before the
     * monomorphization drain.
     */
    libInstantiate?: readonly string[];
    /**
     * The link dependencies' generic items, by the surface modules' internal
     * names: the inventory the unknown-name diagnostics consult for the
     * E0204 refusal (an unlisted instantiation of a binary dependency's
     * generic item names the two fixes instead of a plain undefined name).
     */
    linkDepGenericItems?: ReadonlyMap<string, readonly string[]>;
    /**
     * The project's modules in dependency order (each module's internal name
     * listed after every module it imports; the root last), built by the
     * project driver from the load's import graph. The impl blocks collect
     * in this order — a module's impl headers instantiate the generic types
     * whose bounds read the impls its dependencies registered at their own
     * collection, so the load order (which interleaves siblings) must never
     * decide whose impls answer. Absent: the single-file path, whose order
     * is the file's own.
     */
    implCollectionOrder?: readonly string[];
    /** The build's `[abi] canonical = "flat"` policy — the flat wire carries the inline groups at the boundary. */
    canonicalFlat?: boolean;
  },
): CheckResult {
  // The await position law's value-expression hoister: lift every legal
  // await-bearing value expression into the enclosing block's statement
  // shapes before the checker and the async walker see the body.
  hoistAsyncAwaits(module);
  const checker = new CheckerFull(opts);
  checker.diagnostics.push(...parseDiagnostics);

  // `pub` has one meaning on every kind of item: it marks the item as its
  // module's surface — visible to importers, listed by `rho doc`. It is
  // accepted on a struct, an enum, a trait and a constant in every file.
  // Only a root-module export additionally crosses to the host (the export
  // law rides `collectFnSignatures` below): the root file's `pub fn`s under
  // the default rule, or the `#[export]`-annotated items in explicit mode.
  // An imported module's items carry the `module.` prefix from the
  // flattener, so their `pub` (and their `#[export]`, which names that
  // module's own surface) keeps only the library role here and the importing
  // program decides what is reachable.

  // The stated #[requires] contracts on the TYPE items (a struct, an enum,
  // a trait, an impl block) evaluate at the declaration: a type contract
  // this build's features do not meet refuses once, at the item, naming the
  // capability and the flag — every use of the type would be a use of the
  // capability, and one pointed report beats a cascade. (Functions and
  // constants keep the use-site law: the declaration compiles under every
  // build, the build lacking the capability refuses at each call.)
  checker.checkTypeItemContracts(module);
  checker.collectTypeNames(module);
  // The boundary carve-out's set fills FIRST: the enum layout sweeps inside
  // collectTypeBodies read it (a boundary-named enum keeps the boxed
  // layout), so the raw signature ASTs walk before any type body lays out.
  collectBoundaryEnumsFromAst(checker, module);
  checker.collectTypeBodies(module);
  // The `#[export]`-annotated types' own closure law, before the signatures
  // register: an annotated type is a host-surface export in both modes, and
  // its fields walk the same boundary the exported signatures walk.
  checker.checkExportedTypeClosures(module);
  checker.collectFnSignatures(module);
  // The supertrait impl laws drain here: every impl of a trait with
  // supertraits must come with an impl (or the matching template) of each
  // transitive supertrait, and the answer reads the FULL impl registry —
  // the file's impl order never turns a later `impl Show for Circle` into
  // a false refusal.
  checker.checkPendingSupertraitImpls();
  // Constants register before any body checks, so every function body (and
  // every initializer's own literals) resolves against the full table.
  checker.collectConsts(module);
  // Default parameter values validate after the constants register (a
  // default may name one) and before any body check (a call site's fill
  // reads the declaration's validated shape).
  checker.checkParamDefaults(module);

  // Top-level bodies, in the slice-return law's TWO-PHASE order. Registration
  // puts every free function before every impl block (the textual loops in
  // `collectFnSignatures`), but the body pass checks each impl-method body
  // FIRST (`isImplMethod`), each free-function body after: a method call from
  // a free-function body then reads the callee's exact
  // `sliceReturnOwnerParams` — recorded when its body ended — and the
  // caller-half freeze names exactly the owner arguments. Under the textual
  // order every such call hit the fallback, which freezes every owner-capable
  // parameter including the receiver, falsely refusing a post-call field read
  // or a second call when the view actually rooted at another parameter. The
  // snapshot keeps monomorphized instances on the queue afterwards; the
  // residual fallback (an impl body calling a not-yet-checked free function,
  // or an instance calling a later-drained instance) keeps the sound
  // over-approximation — it only ever refuses more, never less.
  const bodyOrder = [...checker.fnOrder];
  const implBodies = bodyOrder.filter((n) => checker.functions.get(n)?.isImplMethod === true);
  const freeBodies = bodyOrder.filter((n) => checker.functions.get(n)?.isImplMethod !== true);
  for (const name of [...implBodies, ...freeBodies]) {
    const sig = checker.functions.get(name)!;
    const decl = checker.fnDecls.get(name);
    if (decl !== undefined) {
      checker.checkFnBody(decl, sig);
    }
  }
  // The Result-main epilogue's Show need fires last (a user impl registered
  // anywhere in the file must win over the synthesized default), and the
  // printer bodies it queued check with everything else in this drain.
  checker.ensureMainErrShow();
  // The `[lib.instantiate]` doors: seeded after the module's own bodies
  // check (the generic decls are all registered), before the drain — the
  // seeded instances check in it exactly once.
  if (opts?.libInstantiate !== undefined && opts.libInstantiate.length > 0) {
    checker.seedLinkInstantiations(opts.libInstantiate);
  }
  checker.processPendingInstances();
  // The comptime family: every body (and every queued instance) has checked,
  // so the queued `comptime f(args)` calls evaluate now — each callee's
  // checked types and resolution records are complete, and the constants
  // registered before them carry their final values. A refusal is this
  // compile's error (the E0212 family); a success fills the def's `value`,
  // which the lowering reads exactly as the aggregate family's.
  checker.runComptimeEvals();
  // The variadic refinement: every body (and every queued instance) has
  // checked, so the per-callee "never stores rest" fact is complete and the
  // refined signatures' rest rows flip to the borrowing view the lowering
  // reads.
  checker.refineVariadicRests();
  // The declaration-level lints that need every resolved layout: the
  // struct-reference-cycle check reads the final field types of the whole
  // (merged) module's concrete structs.
  checker.lintStructReferenceCycles(module);
  // The #[real_time] law: every marked function's transitive allocation
  // proof — the call-graph fixpoint over the checked bodies' records (a
  // compile that already failed is skipped inside; a body that errored has
  // no trustworthy records to prove over).
  checker.checkRealTimeFunctions(module);
  // The worker export's discarded-output warning (W0006): the print-family
  // calls the builtin-call records resolved, judged against the
  // worker-marked bodies — the same post-body hook the real-time proof
  // rides, and skipped by the same a-compile-already-failed law inside.
  checker.warnWorkerExports(module);

  if (
    checker.truncated &&
    !checker.diagnostics.some((d) => d.code === DIAGNOSTIC_LIMIT_CODE)
  ) {
    checker.diagnostics.push(diagnosticLimitNote());
  }

  const overloads = checker.overloadSignatures();

  return {
    ok: !checker.diagnostics.some((d) => d.severity === "error"),
    diagnostics: checker.diagnostics,
    module,
    ctx: checker.ctx,
    functions: checker.functions,
    overloads,
    fnOrder: checker.fnOrder,
    fnDecls: checker.fnDecls,
    consts: checker.consts,
    constUses: checker.constUses,
    typeOf: checker.typeOf,
    localTypes: checker.localTypes,
    forVarTypes: checker.forVarTypes,
    forIterators: checker.forIterators,
    enumCtors: checker.enumCtors,
    patternInfo: checker.patternInfo,
    methodCalls: checker.methodCalls,
    externClasses: checker.externClasses,
    handleCalls: checker.handleCalls,
    handlePropReads: checker.handlePropReads,
    handlePropWrites: checker.handlePropWrites,
    assocUses: checker.assocUses,
    mutMethodCalls: checker.mutMethodCalls,
    rangeWalkFns: checker.rangeWalkFns,
    isRangeType: (type: RhoType) => checker.isRangeType(type),
    builtinCalls: checker.builtinCalls,
    viewCreations: checker.viewCreations,
    trapRaises: checker.trapRaises,
    indexSites: checker.indexSites,
    userIndexCalls: checker.userIndexCalls,
    userSliceIndexCalls: checker.userSliceIndexCalls,
    userIndexAssignCalls: checker.userIndexAssignCalls,
    castCalls: checker.castCalls,
    dynamicAsCasts: checker.dynamicAsCasts,
    labelTargets: checker.labelTargets,
    forIndexNames: checker.forIndexNames,
    forZipTypes: checker.forZipTypes,
    loopValueTypes: checker.loopValueTypes,
    tryInfos: checker.tryInfos,
    genericCalls: checker.genericCalls,
    variadicCalls: checker.variadicCalls,
    closureSites: checker.closureSites,
    fnValues: checker.fnValues,
    fnCalls: checker.fnCalls,
    methodValues: checker.methodValues,
    variantCtorValues: checker.variantCtorValues,
    assocConstReads: checker.assocConstReads,
    boxedLocals: checker.boxedLocals,
    asyncFrames: checker.asyncFrames,
    futureStructs: checker.futureStructs,
    legalAwaits: checker.legalAwaits,
    awaitInfos: checker.awaitInfos,
    dynUpcasts: checker.dynUpcasts,
    dynReboxes: checker.dynReboxes,
    dynMethodCalls: checker.dynMethodCalls,
    operatorCalls: checker.operatorCalls,
    showCalls: checker.showCalls,
    showDefaults: checker.showDefaults,
    eqDefaults: checker.eqDefaults,
    cmpDefaults: checker.cmpDefaults,
    cloneDefaults: checker.cloneDefaults,
    keyHelpers: checker.keyHelpersMap,
    mainErrShow: checker.mainErrShow,
    compoundAssignCalls: checker.compoundAssignCalls,
    overloadCalls: checker.overloadCalls,
    defaultArgs: checker.defaultArgs,
    widenings: checker.widenings,
    redundantCasts: checker.redundantCasts,
    unwrapOrMatches: checker.unwrapOrMatches,
    collectionEqs: checker.collectionEqs,
    collectionCmps: checker.collectionCmps,
    flow: checker.flow,
  };
}
