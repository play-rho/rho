/**
 * The optimization pass pipeline: the descriptors, the builder and the
 * manager that runs the sequence `compileChecked` spells.
 *
 * The three pieces:
 *
 * - `PassDescriptor` — one pass's identity: its stable name (the traces and
 *   remarks key on it), the pipeline phase it belongs to, the IR dialect it
 *   is defined against (the lowerer's pre-insert shapes or RC-bearing
 *   post-insert IR), the analyses it consumes and produces, the feature
 *   prerequisites it needs, and the work itself.
 * - `PIPELINE_PASSES` — the registry: the passes in their run order. The
 *   order IS the pipeline's correctness (a bounds elision before the
 *   constant fold that feeds it proves less; a borrow pass before rc-insert
 *   sees no sandwiches), so the builder validates the registry's phase
 *   monotonicity and a new pass registers by taking one entry in this array.
 * - `runPassPipeline` — the manager: builds the pipeline for a
 *   `PipelineConfig` (the opt level, the A/B switches, the build's target
 *   gates), runs the included passes in order over one `IrModule`, and
 *   returns the outputs the caller shapes its result from.
 *
 * The byte-identity law: at every level the manager runs exactly the
 * sequence the hand-unrolled body ran, in exactly that order, with exactly
 * the same arguments — `tools/byteidentity.test.mjs` holds the compiled
 * corpus's hashes to prove it. Adding a pass is a module + a descriptor +
 * one registry entry; `compileChecked`'s body never edits for it.
 */

import { AnalysisCache } from "./analyses.js";
import {
  checkControlShape,
  checkIrShape,
  dumpIr,
  moduleShapeSummary as devModuleShapeSummary,
  type PassDevController,
  summaryDelta,
} from "./pipeline-dev.js";
import type { FnDecl } from "./ast.js";
import { injectCanonicalThunks } from "./canonical.js";
import { injectComponentThunks } from "./componentthunks.js";
import type { ConstPropResult } from "./constprop.js";
import { coalesceTempLocals } from "./coalesce.js";
import { elideBoundsChecks } from "./bounds.js";
import { rewriteBulkCopies } from "./bulkcopy.js";
import { rewriteBulkFills } from "./bulkfill.js";
import { devirtualizeAcrossCalls } from "./devirt-inter.js";
import { devirtualizeCalls } from "./devirt.js";
import { promoteNonEscapingStructs } from "./escape.js";
import { simdSurfaceEnabled } from "./features.js";
import { hoistInvariantAccess } from "./hoist.js";
import { inlineFunctions } from "./inline.js";
import { unrollLcgRecurrences } from "./lcgunroll.js";
import { presizeComputedFills } from "./presize.js";
import { propagateConstants } from "./constprop.js";
import { oirConstprop } from "./oir/constprop.js";
import { oirBoundsElision } from "./oir/bounds.js";
import { oirHoistInvariantAccess } from "./oir/hoist.js";
import { oirReduceInductionAddresses } from "./oir/strength.js";
import { oirCountingUnrollLoops, oirLcgUnrollLoops } from "./oir/unroll.js";
import { insertRc, verifyRcBalance, type RcVerifyResult } from "./rc.js";
import {
  elideBorrowSandwiches,
  elideIndexedElementRetains,
  elideReadOnlyCallRetains,
  elideReadOnlyParamRetains,
} from "./rcborrow.js";
import { reduceInductionAddresses } from "./strength.js";
import { eliminateTailRecursion } from "./tailrec.js";
import { unrollCountingLoops } from "./unroll.js";
import { unswitchInvariantLoops } from "./unswitch.js";
import { buildUnwindPads, type UnwindPadResult } from "./unwind.js";
import type { EmitOptions } from "./wasm/emit.js";
import type { IrModule } from "./ir.js";
import { vectorizeElementwiseLoops, type VectorizeRemark } from "./vec.js";
import { vectorizeOnOir } from "./oir/vec.js";

/**
 * The pipeline's phases, in run order. The registry must visit them
 * monotonically — the builder asserts it, so a pass registered with the
 * wrong phase (a borrow rewrite under `pre-insert`, say) fails loudly
 * instead of silently reordering the sequence.
 */
type PassPhase =
  | "boundary" // the canonical/component thunk doors: post-lowering, pre-everything
  | "pre-insert" // the rewrites defined against the lowerer's shapes
  | "insert" // the deterministic RC insertion
  | "post-insert" // the passes over RC-bearing IR (hoist, strength, borrow rewrites)
  | "verify" // the balance verifier
  | "compose"; // the unwind landing pads, composed after the verifier held

const PHASE_RANK: Record<PassPhase, number> = {
  boundary: 0,
  "pre-insert": 1,
  insert: 2,
  "post-insert": 3,
  verify: 4,
  compose: 5,
};

/**
 * The pipeline configuration: everything the builder and the passes read.
 * `pipelineConfigOf` derives it from the compile options; the fields carry
 * the already-resolved switches (a false here means the pass does not run —
 * the mapping from the options' `!== false` spellings happens once, there).
 */
interface PipelineConfig {
  /** The optimization level (see ProjectOptions.opt); the default is "speed". */
  level: "none" | "size" | "speed";
  /**
   * The optimizer's pipeline engine, per the optimizer ADR's gated
   * migration (spec/internals/optimization-ir.md, decision 4): "legacy"
   * (the default) runs the MIR passes exactly as they always ran;
   * "oir" swaps the constprop step for the structured-SSA rewrite
   * (`oir/constprop.ts`), which converts each function it can model,
   * folds and commons on the form, and legalizes back — a function the
   * conversion cannot model takes the MIR pass's own treatment inside
   * the OIR step (exactly one constprop path per function, never both).
   * The gate runs both engines behind this configuration until the
   * differential parity holds; the flip is a configuration change, not
   * a code event.
   */
  optPipeline: "legacy" | "oir";
  /** The self-tail-recursion rewrite's switch (default on; runs at every level). */
  tailCallOpt: boolean;
  /** The borrow-sandwich elision's switch (default on). */
  borrowSandwichOpt: boolean;
  /** The indexed-element read's retained-window elision's switch (default on). */
  elementGetBorrowOpt: boolean;
  /** The counting law's compound-condition match's switch (default on). */
  boundsCompoundOpt: boolean;
  /** The read-only user call's borrowed rewrite's switch (default on). */
  readOnlyCallOpt: boolean;
  /** The read-only heap parameters' borrowed rewrite's switch (default on). */
  readOnlyParamsOpt: boolean;
  /** The interprocedural devirtualization pass's switch (default on). */
  devirtInterOpt: boolean;
  /**
   * The field-path element-access binding's switch (default on): the
   * loop-preheader binder (lower/fieldbind.ts) that gives `y.data[i]` the
   * lowering of the local-binding spelling. The off value exists for the
   * field-path tax's A/B records (lab/taxes-ab.mjs), so both sides of the
   * field-path tax ride one compiler.
   */
  fieldPathBindOpt: boolean;
  /**
   * The monomorphized trait leaf's flat inline's switch (default on):
   * inline.ts's borrowed-ABI admission and no-frame substitution for
   * `d.load(a, i)`-shaped trait impl methods. The off value exists for
   * the trait-call tax's A/B records (lab/taxes-ab.mjs), so both sides
   * of the tax ride one compiler.
   */
  traitLeafInlineOpt: boolean;
  /**
   * The feature tiers the build carries (features.ts): the prerequisite
   * names a descriptor's `requires` names ("simd" among them). An included
   * pass with an unsatisfied prerequisite is a configuration error — the
   * builder rejects it, a stand-down is the `included` gate's own decision.
   */
  features: ReadonlySet<string>;
  /**
   * The canonical flat wire boundary (`build.canonical`): "flat" injects the
   * boundary thunks, absent (or "off") injects nothing.
   */
  canonical?: "flat";
  /** The component face's core exports (`build.component`), absent = no injection. */
  component?: {
    packageId: string;
    interfaceName: string;
    mainExportName?: string;
  };
  /** The panic mode (build.panic): the unwind build composes landing pads. */
  panic: "abort" | "unwind";
  /**
   * The checker's fn declarations, for the boundary injections' kind-13
   * records. The boundary passes build their own offset maps from it, only
   * when included — the pre-pipeline compile never pays for the walk.
   */
  fnDecls: ReadonlyMap<string, FnDecl>;
  /**
   * The vectorizer's remark sink (`vectorizeReport`): the caller allocates
   * it, the vectorizer pass fills it, the result attaches it. Absent = the
   * pass reports nothing.
   */
  vectorizeRemarks?: VectorizeRemark[];
}

/** Everything the manager hands a pass: the module, the config, the cache, the outputs bag. */
interface PassRunContext {
  /** The module the pass mutates in place — every pass's contract. */
  module: IrModule;
  /** The resolved configuration; a pass reads it, never writes it. */
  config: PipelineConfig;
  /**
   * The shared-analyses cache (analyses.ts): a pass reads its facts through
   * it; the manager invalidates it after every mutating pass, so a fact a
   * pass reads was computed against the module exactly as the pass sees it.
   */
  analyses: AnalysisCache;
  /**
   * The outputs bag: the passes whose results the caller's result carries
   * (the constant folder's counters, the balance verifier's verdict, the
   * unwind pads) record here. Anything left unset simply stays unset.
   */
  outputs: PassOutputs;
  /**
   * The pass remark stream (the dev instrumentation): a pass may note a
   * one-line fact about what it did — the stream lands on the dev record
   * when the dev switches are on and is a no-op when off.
   */
  remark: (text: string) => void;
}

/** The pipeline's carried outputs — the pieces `compileChecked` shapes its result from. */
interface PassOutputs {
  /** The constant folder's counters, when the pass ran (the none level never runs it). */
  constProp?: ConstPropResult;
  /** The balance verifier's verdict, once the verify pass ran. */
  rcVerify?: RcVerifyResult;
  /** The unwind build's landing pads, when the compose pass ran. */
  unwindPads?: UnwindPadResult;
}

/**
 * One pass's identity and work. All the descriptive fields are documentation
 * the manager and the dev instrumentation read; `run` is the only field the
 * bytes depend on.
 */
export interface PassDescriptor {
  /** The pass's stable name — the traces, dumps, remarks and tests key on it. */
  readonly name: string;
  /** The phase the pass belongs to; the registry must stay phase-ordered. */
  readonly phase: PassPhase;
  /**
   * The IR dialect the pass is defined against: `"pre-insert"` — the
   * lowerer's shapes (the pass sits before rc-insert), `"post-insert"` —
   * RC-bearing IR (the pass sits after), `"any"` — both sides (the boundary
   * doors, the verifier).
   */
  readonly dialect: "pre-insert" | "post-insert" | "any";
  /** The analyses the pass reads (analysis names, see analyses.ts). */
  readonly consumes?: readonly string[];
  /** The analyses the pass computes and publishes for the passes after it. */
  readonly produces?: readonly string[];
  /**
   * The feature prerequisites the pass needs from `config.features`. The
   * builder rejects an included pass with an unsatisfied prerequisite —
   * the `included` gate decides stand-downs, this field states the contract
   * the gate must honor (the vectorizer requires "simd" AND its `included`
   * checks the same tier, so a gate that forgets the tier fails the build).
   */
  readonly requires?: readonly string[];
  /** The configuration gate: absent = the pass runs at every level. */
  readonly included?: (config: PipelineConfig) => boolean;
  /**
   * Whether the pass mutates the module (default true — every rewrite
   * does). The manager invalidates the whole analysis cache after every
   * mutating pass: a fact computed before a rewrite may name instructions
   * the rewrite moved or deleted, and a stale fact is a wrong proof. A
   * read-only pass (the balance verifier) declares false and the cache
   * survives it.
   */
  readonly mutating?: boolean;
  /**
   * Whether the pass rewrites control flow (splices, duplicates or
   * dissolves loop/branch/dispatch lists). Verify-each runs the
   * control-shape check after these passes — the loop-completeness law on
   * top of the base shape invariants — because a control-flow rewrite that
   * dropped a loop's condition would still walk.
   */
  readonly rewritesControlFlow?: boolean;
  /** The pass's own work: mutate `ctx.module` in place, record outputs. */
  readonly run: (ctx: PassRunContext) => void;
}

/** The pass's run level helper: "none" skips every optimizing pass. */
function levelRunsOptimizing(config: PipelineConfig): boolean {
  return config.level !== "none";
}

/** The pass's run level helper: the growth passes run at "speed" alone. */
function levelRunsGrowth(config: PipelineConfig): boolean {
  return config.level === "speed";
}

/**
 * The registry: the passes in their run order. The order IS the pipeline —
 * each entry's position encodes the ordering obligations the hand-unrolled
 * body documented in prose (inline after tailrec and before elision, the
 * bulk rewrites between bounds elision and rc-insert, the growth passes in
 * their window, the borrow rewrites over post-insert IR) — and the builder
 * re-derives the phase law from it on every build.
 */
export const PIPELINE_PASSES: readonly PassDescriptor[] = [
  {
    name: "canonical-thunks",
    phase: "boundary",
    dialect: "any",
    // The canonical-flat thunk doors (canonical.ts): injected right after
    // lowering and BEFORE the escape pass, so the whole pass chain and the
    // RC balance check see ordinary IR. The thunk's kind-13 record names the
    // boundary declaration (the export fn's own), read off the checker's fn
    // declarations.
    included: (config) => config.canonical === "flat",
    run: (ctx) => {
      const declOffsets = new Map<string, number>();
      for (const [name, decl] of ctx.config.fnDecls) declOffsets.set(name, decl.span.start);
      injectCanonicalThunks(ctx.module, "flat", declOffsets);
    },
  },
  {
    name: "component-thunks",
    phase: "boundary",
    dialect: "any",
    // The component face's core exports (componentthunks.ts): the canonical
    // lift/lower adapters, injected at the same pre-pass position the flat
    // wire's thunks take — the whole pass chain and the RC balance check see
    // ordinary IR. The kind-13 records name the boundary declarations; the
    // core export names spell the build's WIT identity.
    included: (config) => config.component !== undefined,
    run: (ctx) => {
      const declOffsets = new Map<string, number>();
      for (const [name, decl] of ctx.config.fnDecls) declOffsets.set(name, decl.span.start);
      injectComponentThunks(ctx.module, {
        packageId: ctx.config.component!.packageId,
        interfaceName: ctx.config.component!.interfaceName,
        ...(ctx.config.component!.mainExportName !== undefined
          ? { mainExportName: ctx.config.component!.mainExportName }
          : {}),
        declOffsets,
      });
    },
  },
  {
    name: "tailrec",
    phase: "pre-insert",
    rewritesControlFlow: true,
    dialect: "pre-insert",
    // The tail-call rewrite runs at EVERY level: the language's
    // constant-stack recursion law — deep tail recursion is guaranteed to
    // run, and at none the loop is the only shape that holds it. This is
    // semantics, not an optimization.
    included: (config) => config.tailCallOpt,
    run: (ctx) => {
      eliminateTailRecursion(ctx.module);
    },
  },
  {
    name: "inline",
    phase: "pre-insert",
    rewritesControlFlow: true,
    dialect: "pre-insert",
    // User-function inlining: see inline.ts for the eligibility/budget laws.
    // The size level runs the same pass with the global instruction budget at
    // half; the per-caller growth caps stay at the unscaled constant. It sits
    // after tailrec (rewritten tail-recursion loops are never re-inlined
    // through) and before elision (inlined loop bodies feed the range
    // analysis) and rc-insert (the merged body receives its RC operations
    // like hand-written code, and the verifier checks it like any other
    // function).
    included: (config) => levelRunsOptimizing(config),
    run: (ctx) => {
      inlineFunctions(ctx.module, ctx.config.level === "size" ? 0.5 : 1, ctx.config.traitLeafInlineOpt);
    },
  },
  {
    name: "devirt",
    phase: "pre-insert",
    rewritesControlFlow: true,
    dialect: "pre-insert",
    // Closure devirtualization: see devirt.ts for the position argument (the
    // inliner's argument transfers expose caller-created closure objects as
    // the inlined bodies' plain locals, whose indirect calls are then
    // statically dispatchable) and the loop-stability/slot-shape laws.
    included: (config) => levelRunsOptimizing(config),
    run: (ctx) => {
      devirtualizeCalls(ctx.module);
    },
  },
  {
    name: "devirt-inter",
    phase: "pre-insert",
    rewritesControlFlow: true,
    dialect: "pre-insert",
    // Interprocedural devirtualization: see devirt-inter.ts for the position
    // argument (after the inliner, whose flattened construction chains give
    // a caller-side walk the argument identities, and after the same-frame
    // pass, whose rewrites took every dispatch provable inside the caller)
    // and the specialization/instance-budget laws. On dispatch-heavy code
    // the pair is net-shrink (the dead originals and collapsed dispatch
    // frames outweigh the clone copies — the corpus leg holds size no larger
    // than speed only with the pair running at both levels), so it rides the
    // inliner's own size treatment: both levels run it, the size level at
    // the halved budgets. One descriptor runs the pair, because the
    // specialization's direct calls were created after the first inline
    // round ran — the motivating gap is exactly that a callee whose concrete
    // argument flows in from a caller could not inline. The second round
    // gives the proven dispatches (this pass's rewrites and the same-frame
    // pass's alike) the same compiler-side inlining every hand-written call
    // gets: the hoisted closure bodies splice into the specialized loops
    // under the same budgets and eligibility laws, and the constant pass
    // then folds what the spliced frames expose.
    included: (config) => levelRunsOptimizing(config) && config.devirtInterOpt,
    run: (ctx) => {
      devirtualizeAcrossCalls(ctx.module, ctx.config.level === "size" ? 0.5 : 1);
      inlineFunctions(ctx.module, ctx.config.level === "size" ? 0.5 : 1, ctx.config.traitLeafInlineOpt);
    },
  },
  {
    name: "constprop",
    phase: "pre-insert",
    dialect: "pre-insert",
    produces: ["constprop-counters"],
    // Scalar constant folding/propagation + block-local GVN: see constprop.ts
    // for the position argument (after inlining exposed the constants, before
    // the range analysis that reads folded producers) and the safety laws
    // (trap shapes never fold; only non-heap scalars are rewritten; the
    // balance verifier re-checks the module after it, like after every IR
    // pass). The result's counters ride the compile result. The OIR engine
    // (`optPipeline: "oir"`, the ADR's gated migration) stands this pass
    // down wholesale — the oir-constprop descriptor below takes the slot
    // and runs the MIR treatment itself for the functions its conversion
    // bails on, so exactly one constprop path ever touches a function.
    included: (config) => levelRunsOptimizing(config) && config.optPipeline !== "oir",
    run: (ctx) => {
      ctx.outputs.constProp = propagateConstants(ctx.module);
    },
  },
  {
    name: "oir-constprop",
    phase: "pre-insert",
    dialect: "pre-insert",
    produces: ["constprop-counters"],
    // The optimizer ADR's migration step 2 (spec/internals/
    // optimization-ir.md): constant propagation + GVN over the
    // structured-SSA form. Per function: lowerToOir -> foldAndGvn ->
    // legalizeOir, the legalized body spliced back in place of the
    // original; a function the conversion bails on (an unmodeled kind,
    // a control shape outside if/blockScope, a while-bearing body — the
    // loop rewrites own the loop spelling until they migrate onto the
    // form, the ADR's steps 3-6) takes the MIR constprop pass's own
    // per-function treatment inside this pass — the ADR's
    // all-or-nothing law, and exactly one constprop path per function.
    // Pure value rewrites only: the legalize re-materializes the same
    // structured nesting the conversion preserved (no splice, no
    // duplication, no dissolution of a construct), so this is NOT a
    // control-flow rewriter — the shape check that runs after it is the
    // base IR-shape law. The balance verifier re-checks the module
    // after rc-insert, like after every pre-insert pass. Registered
    // directly after the MIR constprop so the stable phase sort lands
    // it in exactly the slot it replaces; the default configuration
    // ("legacy") never includes it and resolves byte-identically.
    included: (config) => levelRunsOptimizing(config) && config.optPipeline === "oir",
    run: (ctx) => {
      const result = oirConstprop(ctx.module);
      ctx.outputs.constProp = {
        folded: result.folded,
        cse: result.cse,
        clonedEntries: result.clonedEntries,
        oirFuncs: result.oirFuncs,
        bailedFuncs: result.bailedFuncs,
        bailReasons: result.bailReasons,
      };
      const reasons = Object.entries(result.bailReasons)
        .map(([k, v]) => `${k} ${v}`)
        .join(", ");
      ctx.remark(
        `oir: ${result.oirFuncs} function(s) converted, ${result.bailedFuncs} bailed to the MIR pass${reasons.length > 0 ? ` (${reasons})` : ""}`,
      );
    },
  },
  {
    name: "bounds",
    phase: "pre-insert",
    dialect: "pre-insert",
    consumes: ["bounds-facts", "oir-facts"],
    // Bounds elision runs before rc-insert: the shapes it matches are the
    // lowerer's, and rc-insert treats the renamed `*_unchecked` calls like
    // any other element access when picking borrowed variants. The compound
    // switch feeds the counting law's condition match (bounds.ts). The OIR
    // engine (`optPipeline: "oir"`) stands this pass down wholesale — the
    // oir-bounds descriptor below takes the slot and runs the legacy
    // treatment itself for the functions its conversion bails on, so
    // exactly one bounds path ever touches a function.
    included: (config) => levelRunsOptimizing(config) && config.optPipeline !== "oir",
    run: (ctx) => {
      elideBoundsChecks(ctx.module, ctx.config.boundsCompoundOpt, ctx.analyses);
    },
  },
  {
    name: "oir-bounds",
    phase: "pre-insert",
    dialect: "pre-insert",
    consumes: ["bounds-facts", "oir-facts"],
    // The optimizer ADR's migration step 3 (spec/internals/
    // optimization-ir.md, decision 4): bounds and range elision over the
    // structured-SSA form. The facts layer's one query interface supplies
    // every proof — the intervals, the induction records, the length
    // receivers, the callee summaries, the alias answers — and the pass
    // adds no recognizer of its own: the counting proof, the one-time
    // loop prelude (the per-element tax, the first-trapping-site law
    // preserved record for record), the dominating-condition route, the
    // fixed arrays' static lengths and the slice views' check-group
    // deletions all compose those queries. Per function: the face's own
    // substrate (facts.formOf, whose decline reason the driver reads
    // instead of ever constructing a refused form) -> prove and rewrite
    // on the form -> legalizeOir; a
    // function the conversion bails on takes the legacy bounds pass's own
    // per-function treatment inside this step (the `only` set) — the
    // ADR's all-or-nothing law, exactly one bounds path per function.
    // Registered directly after the bounds step so the stable phase sort
    // lands it in exactly the slot it replaces; the default configuration
    // ("legacy") never includes it.
    included: (config) => levelRunsOptimizing(config) && config.optPipeline === "oir",
    run: (ctx) => {
      const result = oirBoundsElision(ctx.module, ctx.analyses, ctx.config.boundsCompoundOpt);
      ctx.remark(
        `oir-bounds: ${result.renamed} renamed, ${result.sliceChecksDeleted} slice checks deleted, ` +
          `${result.fixChecksDropped} fixed checks dropped, ${result.preludes} prelude(s); ` +
          `${result.oirFuncs} converted, ${result.bailedFuncs} bailed to the legacy pass`,
      );
    },
  },
  {
    name: "bulkfill",
    phase: "pre-insert",
    dialect: "pre-insert",
    // The bulk-fill rewrite also matches lowerer shapes and produces an
    // ordinary heap-producing call for rc-insert to see, so it sits between
    // the bounds elision and rc-insert for the same reason.
    consumes: ["write-facts"],
    included: (config) => levelRunsOptimizing(config),
    run: (ctx) => {
      rewriteBulkFills(ctx.module, ctx.analyses);
    },
  },
  {
    name: "bulkcopy",
    phase: "pre-insert",
    dialect: "pre-insert",
    // The bulk copy/fill rewrite matches post-elision shapes (the
    // `_unchecked` names ARE its bounds proof) and emits an ordinary
    // borrowed runtime call for rc-insert, so it sits in the same window as
    // the bulk-fill rewrite.
    consumes: ["write-facts"],
    included: (config) => levelRunsOptimizing(config),
    run: (ctx) => {
      rewriteBulkCopies(ctx.module, ctx.analyses);
    },
  },
  {
    name: "presize",
    phase: "pre-insert",
    dialect: "pre-insert",
    // Computed-fill pre-sizing trades a counting push loop's doubling
    // sequence for one exact-capacity constructor plus bounds-proven element
    // stores (see presize.ts). It runs AFTER the bulk-fill rewrite (a
    // uniform-constant fill keeps its one-instruction memory.fill; the
    // computed shapes this pass takes are exactly the ones bulkfill refuses)
    // and BEFORE rc-insert, whose borrowed-call fold treats the rewritten
    // stores like any elided set.
    consumes: ["write-facts"],
    included: (config) => levelRunsOptimizing(config),
    run: (ctx) => {
      presizeComputedFills(ctx.module, ctx.analyses);
    },
  },
  {
    name: "lcgunroll",
    phase: "pre-insert",
    rewritesControlFlow: true,
    dialect: "pre-insert",
    // The growth passes (the LCG rewrite, the unswitch, the vectorizer, the
    // counting-loop unroll) are the size level's casualties: each duplicates
    // code for speed, so a size build runs without them.
    included: (config) => levelRunsGrowth(config) && config.optPipeline !== "oir",
    run: (ctx) => {
      unrollLcgRecurrences(ctx.module);
    },
  },
  {
    name: "oir-lcgunroll",
    phase: "pre-insert",
    rewritesControlFlow: true,
    dialect: "pre-insert",
    // The optimizer ADR's migration step 6, the LCG recurrence rewrite's
    // half: the growth window's first rewrite, registered at the MIR
    // pass's own slot (before the unswitch and the vectorizer, which meet
    // the rewritten spelling exactly as the legacy pipeline spelled).
    // Recognition on the structured-SSA form (the recurrence chain reads
    // off the header arguments and the latch hand-offs); a bail takes the
    // MIR pass's own per-function treatment. The default configuration
    // ("legacy") never includes it.
    included: (config) => levelRunsGrowth(config) && config.optPipeline === "oir",
    run: (ctx) => {
      oirLcgUnrollLoops(ctx.module);
    },
  },
  {
    name: "unswitch",
    phase: "pre-insert",
    rewritesControlFlow: true,
    dialect: "pre-insert",
    // Loop unswitching sits before rc-insert (like the loop rewrites it
    // neighbors): the two specialized copies it emits are ordinary code to
    // rc-insert, and the hoist, strength-reduction and coalescing passes
    // annotate and fold each copy independently afterwards.
    included: (config) => levelRunsGrowth(config),
    run: (ctx) => {
      unswitchInvariantLoops(ctx.module);
    },
  },
  {
    name: "vectorize",
    phase: "pre-insert",
    rewritesControlFlow: true,
    dialect: "pre-insert",
    requires: ["simd"],
    // Element-wise loop vectorization rides the SIMD tier's own emitter
    // machinery (the std/simd window calls and v128 lane ops are ordinary IR
    // to everything downstream), so it runs only where the tier is on — an
    // off-tier build is untouched, byte for byte. Its rewrite (a windowed
    // main loop plus the original scalar body as the tail) is ordinary code
    // to rc-insert like the rewrites above; see vec.ts for the firing law.
    // The on-request remarks ride the config's sink; a size/none build
    // reports nothing (the pass stood down with the other growth passes).
    // The vectorizer's migration slice (the optimization record's
    // decision 4, step 7): under the gated `optPipeline: "oir"` engine
    // this descriptor stands down wholesale — the oir-vectorize descriptor below
    // takes the slot (the legality half runs on the structured-SSA form;
    // functions the conversion bails on take this pass's own module walk
    // inside that step), so exactly one vectorizer path ever touches a
    // function.
    included: (config) =>
      levelRunsGrowth(config) && config.features.has("simd") && config.optPipeline !== "oir",
    run: (ctx) => {
      vectorizeElementwiseLoops(ctx.module, true, ctx.config.vectorizeRemarks);
      // The remark stream's pass-level summary; the per-loop detail rides
      // the public vectorizeReport (the config's sink), never the stream.
      if (ctx.config.vectorizeRemarks !== undefined) {
        const vectorized = ctx.config.vectorizeRemarks.filter((r) => r.vectorized).length;
        ctx.remark(
          `vectorized ${vectorized} loop(s), ${ctx.config.vectorizeRemarks.length - vectorized} stayed scalar`,
        );
      }
    },
  },
  {
    name: "oir-vectorize",
    phase: "pre-insert",
    rewritesControlFlow: true,
    dialect: "pre-insert",
    requires: ["simd"],
    // The vectorizer's migration slice (spec/internals/optimization-ir.md,
    // decision 4, step 7): the vectorizer's legality half moved onto the
    // structured-SSA substrate. Per function: lowerToOir -> the loop tree and the def-use
    // graph decide (dependence distance + alias facts + ranges — the unit-
    // stride walk, the flat body, the (write, op) distance law over
    // may-alias receivers, the per-receiver range conjuncts; the legal
    // scalar fallback always emitted) -> the windowed main loop spliced
    // before the original loop as the tail. A function the conversion
    // bails on takes the legacy vectorizer's own module walk INSIDE this
    // pass — the all-or-nothing law, exactly one vectorizer path per
    // function. Registered directly after the legacy vectorize so the
    // stable phase sort lands it in exactly the slot it replaces; the
    // default configuration ("legacy") never includes it and resolves
    // byte-identically. The remarks ride the same vectorizeReport sink.
    included: (config) =>
      levelRunsGrowth(config) && config.features.has("simd") && config.optPipeline === "oir",
    run: (ctx) => {
      vectorizeOnOir(ctx.module, ctx.config.vectorizeRemarks);
      if (ctx.config.vectorizeRemarks !== undefined) {
        const vectorized = ctx.config.vectorizeRemarks.filter((r) => r.vectorized).length;
        ctx.remark(
          `vectorized ${vectorized} loop(s), ${ctx.config.vectorizeRemarks.length - vectorized} stayed scalar`,
        );
      }
    },
  },
  {
    name: "unroll",
    phase: "pre-insert",
    rewritesControlFlow: true,
    dialect: "pre-insert",
    // The counting-loop 2x unroll sits before rc-insert (like the LCG
    // rewrite): the two body copies are ordinary code to rc-insert, and the
    // hoist, strength-reduction and coalescing passes annotate and fold each
    // copy independently afterwards.
    included: (config) => levelRunsGrowth(config) && config.optPipeline !== "oir",
    run: (ctx) => {
      unrollCountingLoops(ctx.module);
    },
  },
  {
    name: "oir-unroll",
    phase: "pre-insert",
    rewritesControlFlow: true,
    dialect: "pre-insert",
    // The optimizer ADR's migration step 6, the counting-loop 2x/full
    // unroll's half, registered at the MIR pass's own slot — AFTER the
    // vectorizer, whose candidates must meet the step-+1 spelling the
    // counting law reads (an unroll-first order re-spells the step, and
    // every vectorization declines; the differential gate's vectier legs
    // pin the order). Recognition on the structured-SSA form (the counter
    // is a header block argument; the trip reads off the bound value; the
    // clone laws answer by use enumeration); a bail takes the MIR pass's
    // own per-function treatment. The default configuration ("legacy")
    // never includes it.
    included: (config) => levelRunsGrowth(config) && config.optPipeline === "oir",
    run: (ctx) => {
      oirCountingUnrollLoops(ctx.module);
    },
  },
  {
    name: "escape",
    phase: "pre-insert",
    dialect: "pre-insert",
    consumes: ["escape-facts"],
    // Escape promotion dissolves every non-escaping struct constructor into
    // plain frame slots before rc-insert runs: the allocation and the
    // whole-object drop disappear, the fields become ordinary locals whose
    // reads, overwrites and frame-end releases ride the standard RC
    // discipline rc-insert applies to any user local. The rewrite is defined
    // against the lowerer's pre-insert shapes (see escape.ts for the
    // qualification law), so it sits in the pre-insert window like the loop
    // rewrites above it.
    included: (config) => levelRunsOptimizing(config),
    run: (ctx) => {
      promoteNonEscapingStructs(ctx.module);
    },
  },
  {
    name: "rc-insert",
    phase: "insert",
    dialect: "pre-insert",
    produces: ["rc-annotations"],
    // The deterministic RC insertion — the memory model, not an
    // optimization: every level runs it, none included. Everything before
    // this point is defined against the lowerer's shapes; everything after
    // it sees RC-bearing IR.
    run: (ctx) => {
      insertRc(ctx.module);
    },
  },
  {
    name: "hoist",
    phase: "post-insert",
    dialect: "post-insert",
    // The loop hoist reads `borrowRecv`, so it sits after rc-insert and
    // before the balance verifier, which re-checks the module including the
    // hoists' two plain non-heap field loads per receiver.
    consumes: ["user-fn-names"],
    included: (config) => levelRunsOptimizing(config) && config.optPipeline !== "oir",
    run: (ctx) => {
      hoistInvariantAccess(ctx.module, ctx.analyses);
    },
  },
  {
    name: "oir-hoist",
    phase: "post-insert",
    dialect: "post-insert",
    consumes: ["user-fn-names"],
    // The optimizer ADR's migration step 4 (spec/internals/
    // optimization-ir.md): the hoist's JUDGMENT on the structured-SSA
    // form. Per function: lowerToOir (the form is the analysis substrate
    // — a post-insert body is never re-legalized, the homing law's drop
    // planning belongs to rc-insert, which has already run), the proof
    // computed over the value graph and the facts queries, and the
    // rewrite applied to the MIR body in the shapes rc-insert already
    // saw. A function the conversion bails on takes the MIR hoist's own
    // per-function treatment — the all-or-nothing law, exactly one hoist
    // path per function. Registered directly after the MIR hoist so the
    // stable phase sort lands it in exactly the slot it replaces; the
    // default configuration ("legacy") never includes it.
    included: (config) => levelRunsOptimizing(config) && config.optPipeline === "oir",
    run: (ctx) => {
      oirHoistInvariantAccess(ctx.module, ctx.analyses);
    },
  },
  {
    name: "strength",
    phase: "post-insert",
    dialect: "post-insert",
    // Strength reduction reads the hoist's annotations as its loop
    // qualification and adds only plain non-heap i32 computation, so the
    // same verifier re-check covers it.
    included: (config) => levelRunsOptimizing(config) && config.optPipeline !== "oir",
    run: (ctx) => {
      reduceInductionAddresses(ctx.module);
    },
  },
  {
    name: "oir-strength",
    phase: "post-insert",
    dialect: "post-insert",
    // The optimizer ADR's migration step 5: induction-variable strength
    // reduction with its judgment on the structured-SSA form (the
    // induction is a header block argument with a uniform affine latch
    // step; the frozen-value law dissolves into SSA identity). Same
    // driver law as oir-hoist: per function, the proof on the form, the
    // rewrite on the MIR body (a post-insert body is never re-legalized),
    // and a bail takes the MIR pass's own treatment. Registered directly
    // after the MIR strength so the stable phase sort lands it in exactly
    // the slot it replaces; the default configuration ("legacy") never
    // includes it.
    included: (config) => levelRunsOptimizing(config) && config.optPipeline === "oir",
    run: (ctx) => {
      oirReduceInductionAddresses(ctx.module);
    },
  },
  {
    name: "coalesce",
    phase: "post-insert",
    dialect: "post-insert",
    // Temp-local coalescing folds the lowerer's write-once copy chains at
    // the IR level (non-heap operands only, so no RC interaction); the
    // balance verifier re-checks the module after it, like after every IR
    // pass.
    included: (config) => levelRunsOptimizing(config),
    run: (ctx) => {
      coalesceTempLocals(ctx.module);
    },
  },
  {
    name: "borrow-sandwich",
    phase: "post-insert",
    dialect: "post-insert",
    // Borrow-sandwich elision deletes the paired dup/drop around borrow-only
    // reads of heap locals (field/tag reads, storeField bases, borrowed call
    // arguments) — pure RC traffic the read never needed. The balance
    // verifier re-checks the module after it, like after every IR pass.
    included: (config) => levelRunsOptimizing(config) && config.borrowSandwichOpt,
    run: (ctx) => {
      elideBorrowSandwiches(ctx.module);
    },
  },
  {
    name: "element-get-borrow",
    phase: "post-insert",
    dialect: "post-insert",
    // The indexed-element read's retained window (the sandwich's shape over
    // the element slot) rides the same position: the get call is marked
    // borrowResult and the read temp's drop is deleted where the window law
    // pins the array slot.
    included: (config) => levelRunsOptimizing(config) && config.elementGetBorrowOpt,
    run: (ctx) => {
      elideIndexedElementRetains(ctx.module);
    },
  },
  {
    name: "read-only-call",
    phase: "post-insert",
    dialect: "post-insert",
    // The read-only user call's borrowed rewrite rides the same position:
    // the callee's escape analysis and the sites' sandwich law judge the
    // whole module at once (the parameter's ABI is shared, so the rewrite is
    // all-or-nothing per callee). The balance verifier re-checks the module
    // after it — a borrowed parameter is its existing borrowed-receiver law.
    consumes: ["oir-facts"],
    included: (config) => levelRunsOptimizing(config) && config.readOnlyCallOpt,
    run: (ctx) => {
      elideReadOnlyCallRetains(ctx.module, ctx.analyses);
    },
  },
  {
    name: "read-only-params",
    phase: "post-insert",
    dialect: "post-insert",
    // The read-only heap parameters above position 0 ride the same position
    // and the same verdict law, generalized to every parameter: the callee's
    // candidate heap params enter `borrowedRecv` and each direct site marks
    // the fully-borrowed call (`borrowArgs` — the ABI is all-or-nothing per
    // callee, so the verdict and every site's window law judge the whole
    // module at once). The balance verifier re-checks the module after it —
    // a `borrowArgs` call's "every heap argument holds a live reference"
    // law is its existing borrowed-arguments rule.
    consumes: ["oir-facts"],
    included: (config) => levelRunsOptimizing(config) && config.readOnlyParamsOpt,
    run: (ctx) => {
      elideReadOnlyParamRetains(ctx.module, ctx.analyses);
    },
  },
  {
    name: "rc-verify",
    phase: "verify",
    dialect: "any",
    // The balance verifier — the internal-bug tripwire: every level runs it
    // over whatever shape its passes left, and its failure branch maps to
    // the E0900 diagnostics. A failed verdict stops the pipeline (the
    // manager's law): nothing downstream may run on unbalanced IR.
    mutating: false,
    run: (ctx) => {
      ctx.outputs.rcVerify = verifyRcBalance(ctx.module);
    },
  },
  {
    name: "unwind-pads",
    phase: "compose",
    dialect: "post-insert",
    // The unwind build's landing pads: composed after the balance verifier
    // (the pad's drop walk is the recorded frames' walk; the pad's defer
    // bodies were rc-inserted as a second body) and verified — the
    // composition's own law, E0901. An abort build never reaches this: no
    // function carries pad facts.
    included: (config) => config.panic === "unwind",
    run: (ctx) => {
      ctx.outputs.unwindPads = buildUnwindPads(ctx.module);
    },
  },
];

/** The pass-ordering law the registry must hold: phases never go backwards. */
function assertPhaseOrdered(passes: readonly PassDescriptor[]): void {
  let rank = -1;
  for (const pass of passes) {
    const passRank = PHASE_RANK[pass.phase];
    if (passRank < rank) {
      throw new Error(
        `internal: pass '${pass.name}' (phase '${pass.phase}') sits after a later phase in the registry — the pipeline's phases must never go backwards`,
      );
    }
    rank = passRank;
  }
}

/**
 * The resolved pipeline: the included passes, in run order. `extra`
 * descriptors (the tests' no-op demonstration, an experimental pass) splice
 * in at their phase position — a stable phase sort keeps the built-ins'
 * registry order exactly and lands each extra after the built-ins of its own
 * and earlier phases — and an unsatisfied prerequisite in an included pass
 * (built-in or extra) is a configuration error the builder names.
 */
export function buildPipeline(
  config: PipelineConfig,
  extra?: readonly PassDescriptor[],
): PassDescriptor[] {
  assertPhaseOrdered(PIPELINE_PASSES);
  const merged =
    extra === undefined || extra.length === 0
      ? PIPELINE_PASSES
      : // The stable phase sort: equal ranks keep their input order, so the
        // built-ins' registry order survives the merge and the extras ride
        // after their phase's built-ins.
        [...PIPELINE_PASSES, ...extra].sort(
          (a, b) => PHASE_RANK[a.phase] - PHASE_RANK[b.phase],
        );
  const included = merged.filter((pass) => pass.included?.(config) ?? true);
  for (const pass of included) {
    for (const requirement of pass.requires ?? []) {
      if (!config.features.has(requirement)) {
        throw new Error(
          `internal: pass '${pass.name}' requires the '${requirement}' tier and the configuration does not carry it — the pass's own 'included' gate must stand it down instead`,
        );
      }
    }
  }
  return included;
}

/**
 * Run the pipeline over one module: build the resolved order for `config`
 * (plus any `extra` descriptors), run each pass in order, and return the
 * outputs bag. The module mutates in place — the caller holds the same
 * reference it passed.
 *
 * The stop law: once the balance verifier's verdict is in and failed, no
 * further pass runs — nothing downstream may operate on unbalanced IR, and
 * the caller maps the verdict to its own failure result.
 *
 * `selection.only` narrows the resolved pipeline to the named passes (order
 * preserved) — the single-pass drive the pass tests use instead of
 * hand-rolled sequences. A selected name the resolved pipeline does not
 * carry is a named error.
 */
export function runPassPipeline(
  module: IrModule,
  config: PipelineConfig,
  extra?: readonly PassDescriptor[],
  dev?: PassDevController,
  selection?: { only?: readonly string[] },
): PassOutputs {
  let passes = buildPipeline(config, extra);
  if (selection?.only !== undefined) {
    // The single-pass/single-subset drive (the tests' law: a pass test runs
    // its registered pass through the manager, never a hand-rolled sequence):
    // select by name out of the resolved pipeline, order preserved. A name
    // the resolved pipeline does not carry — unknown, or stood down by the
    // level's gates — is a named error, never a silent skip.
    const wanted = new Set(selection.only);
    const missing = selection.only.filter((name) => !passes.some((pass) => pass.name === name));
    if (missing.length > 0) {
      throw new Error(
        `the selected pass(es) are not in the resolved pipeline (${config.level} level): ${missing.join(", ")}`,
      );
    }
    passes = passes.filter((pass) => wanted.has(pass.name));
  }
  const outputs: PassOutputs = {};
  const analyses = new AnalysisCache();
  // The dev instrumentation is an optional argument: no controller, no
  // records, no checks — the remark stream is the no-op. The zero-cost-off
  // law lives here: the production compile builds no controller.
  const ctx: PassRunContext = {
    module,
    config,
    analyses,
    outputs,
    remark: dev === undefined ? () => {} : (text) => dev.remark(text),
  };
  // Once the insertion phase ran, the module carries RC operations — the
  // balance must hold after every pass that touches it, verify-each's core.
  let insertionRan = false;
  for (const pass of passes) {
    const timed = dev?.options.timing === true;
    const summarize = dev?.options.changed === true;
    const t0 = timed ? performance.now() : 0;
    const before = summarize ? devModuleShapeSummary(module) : undefined;
    dev?._begin(pass.name);
    pass.run(ctx);
    if (dev !== undefined) {
      const ms = timed ? performance.now() - t0 : undefined;
      const changed = before !== undefined ? summaryDelta(before, devModuleShapeSummary(module)) : undefined;
      dev._end({
        ...(ms !== undefined ? { ms } : {}),
        ...(changed !== undefined ? { changed } : {}),
        ...(dev.options.dumps === true ? { dump: dumpIr(module) } : {}),
      });
      if (dev.options.verifyEach === true) {
        // The shape invariants after every pass; the control-shape law after
        // the control-flow rewriters; the balance once insertion ran.
        const shape = pass.rewritesControlFlow === true ? checkControlShape(module) : checkIrShape(module);
        if (shape !== undefined) {
          throw new Error(`verify-each: pass '${pass.name}' failed the shape check: ${shape}`);
        }
        if (insertionRan && pass.phase !== "verify") {
          const balance = verifyRcBalance(module);
          if (!balance.ok) {
            const first = balance.diagnostics[0];
            throw new Error(
              `verify-each: pass '${pass.name}' left the module RC-unbalanced${
                first !== undefined ? ` (${first.func}: ${first.message})` : ""
              }`,
            );
          }
        }
      }
    }
    if (pass.phase === "insert") insertionRan = true;
    // The invalidation law: a mutating pass drops every cached fact — a
    // fact computed before the rewrite may name instructions the rewrite
    // moved or deleted. A read-only pass leaves the cache standing.
    if (pass.mutating !== false) analyses.invalidateAll();
    if (outputs.rcVerify !== undefined && !outputs.rcVerify.ok) break;
  }
  return outputs;
}

/** The options `pipelineConfigOf` reads: the compile options' pipeline-relevant slice. */
interface PipelineOptions {
  opt?: "none" | "size" | "speed";
  /** The internal A/B bag: the switches' one spelling (see PipelineOverrides). */
  switches?: PipelineOverrides;
  vectorizeReport?: boolean;
  build?: EmitOptions;
  /** The checker's fn declarations (CheckResult.fnDecls), for the boundary doors. */
  fnDecls?: ReadonlyMap<string, FnDecl>;
}

/**
 * The A/B switches' internal bag — the pipeline's configuration, spelled
 * with the names the public options carry. The public option names keep
 * working (the compile entry maps each into this bag), so the lab A/B
 * harness's records and the off-build pins ride one compiler exactly as
 * they did; the bag is what the pipeline (and the lowering's division
 * lever) actually reads. Every switch defaults on: an absent field is the
 * pass running, `false` stands it down — the same `!== false` spellings the
 * hand-unrolled body held, resolved once in `pipelineConfigOf`.
 */
export interface PipelineOverrides {
  /**
   * The self-tail-recursion IR pass (tailrec.ts): the language's
   * constant-stack recursion law runs it at every level, none included.
   */
  tailCallOpt?: boolean;
  /**
   * The borrow-sandwich elision (rcborrow.ts): the paired dup/drop deletion
   * around borrow-only reads of heap locals.
   */
  borrowSandwichOpt?: boolean;
  /**
   * The indexed-element read's retained-window elision (rcborrow.ts): the
   * element get marked `borrowResult`, the read temp's drop deleted where
   * the window law pins the array slot.
   */
  elementGetBorrowOpt?: boolean;
  /**
   * The counting law's compound condition (bounds.ts): a `while` whose
   * condition is `counter < end && REST` — the filter, take and search
   * spellings, std/iter's terminals among them — matches the counting proof
   * when the REST is a pure scalar spine.
   */
  boundsCompoundOpt?: boolean;
  /**
   * The read-only user call's borrowed rewrite (rcborrow.ts): the callee
   * whose first parameter the escape analysis proves never stored enters
   * `borrowedRecv`, every dup-shaped call site names the source local under
   * `borrowRecv`.
   */
  readOnlyCallOpt?: boolean;
  /**
   * The read-only heap parameters' borrowed rewrite above position 0
   * (rcborrow.ts): the callee whose every heap parameter the escape
   * analysis proves never stored enters `borrowedRecv` on all of them.
   */
  readOnlyParamsOpt?: boolean;
  /**
   * The interprocedural devirtualization pass (devirt-inter.ts, with its
   * paired second inline round). Both levels run the pair — it rides the
   * inliner's own size treatment, the size level at the halved budgets —
   * so the switch is the lab A/B harness's and the byte-identity pins', not
   * a level dial.
   */
  devirtInterOpt?: boolean;
  /**
   * The division-by-constant strength reduction (lower/binary.ts) — the
   * lowering-side lever, carried here so one bag holds every switch the
   * compile reads. The lowering builds with it, the pipeline does not.
   */
  strengthDivRemOpt?: boolean;
  /**
   * The field-path element-access binding (lower/fieldbind.ts) — the
   * lowering-side lever, carried here so one bag holds every switch the
   * compile reads: the off value lowers every field-path element access
   * through the ordinary owned walk, the pre-cure shape the field-path
   * tax's A/B baseline records.
   */
  fieldPathBindOpt?: boolean;
  /**
   * The monomorphized trait leaf's flat inline (inline.ts): the off value
   * refuses the borrowed-ABI admission and the no-frame substitution, so
   * every trait-method site keeps its call — the pre-cure shape the
   * trait-call tax's A/B baseline records.
   */
  traitLeafInlineOpt?: boolean;
  /**
   * The optimizer's pipeline engine (the ADR's gated-migration lever,
   * see PipelineConfig.optPipeline): "legacy" is the default and the
   * byte-identity baseline; "oir" swaps the constprop step for the
   * structured-SSA rewrite. Internal configuration of the pass manager
   * — the differential gate and the lab A/B harness drive it; it is not
   * a public flag and the CLI and the docs never name it.
   */
  optPipeline?: "legacy" | "oir";
}

/**
 * Derive the pipeline configuration from the compile options: the switches'
 * `!== false` spellings resolve once, here, into the config's booleans; the
 * build's target gates (the canonical/component faces, the panic mode, the
 * SIMD tier) ride along. The only mapping from public option spellings to
 * pass switches — everything downstream reads the config.
 */
export function pipelineConfigOf(opts: PipelineOptions | undefined): PipelineConfig {
  const build = opts?.build;
  const vectorizeReport = opts?.vectorizeReport === true || build?.vectorizeReport === true;
  const features = new Set<string>();
  if (simdSurfaceEnabled(build)) features.add("simd");
  const switches = opts?.switches;
  return {
    level: opts?.opt ?? "speed",
    // The optimizer's engine: "legacy" unless the internal configuration
    // named the ADR's gated migration engine explicitly.
    optPipeline: switches?.optPipeline === "oir" ? "oir" : "legacy",
    tailCallOpt: switches?.tailCallOpt !== false,
    borrowSandwichOpt: switches?.borrowSandwichOpt !== false,
    elementGetBorrowOpt: switches?.elementGetBorrowOpt !== false,
    boundsCompoundOpt: switches?.boundsCompoundOpt !== false,
    readOnlyCallOpt: switches?.readOnlyCallOpt !== false,
    readOnlyParamsOpt: switches?.readOnlyParamsOpt !== false,
    devirtInterOpt: switches?.devirtInterOpt !== false,
    fieldPathBindOpt: switches?.fieldPathBindOpt !== false,
    traitLeafInlineOpt: switches?.traitLeafInlineOpt !== false,
    features,
    ...(build?.canonical === "flat" ? { canonical: "flat" as const } : {}),
    ...(build?.component === true &&
    build.componentPackageId !== undefined &&
    build.componentInterface !== undefined
      ? {
          component: {
            packageId: build.componentPackageId,
            interfaceName: build.componentInterface,
            ...(build.componentMainName !== undefined
              ? { mainExportName: build.componentMainName }
              : {}),
          },
        }
      : {}),
    panic: build?.panic === "unwind" ? "unwind" : "abort",
    fnDecls: opts?.fnDecls ?? new Map<string, FnDecl>(),
    ...(vectorizeReport ? { vectorizeRemarks: [] as VectorizeRemark[] } : {}),
  };
}
