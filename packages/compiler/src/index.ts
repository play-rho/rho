/**
 * @play-rho/compiler — Public API entry point.
 * Pure TypeScript with zero Node-only dependencies for browser compatibility.
 */

import { parse, ParseResult } from "./parser.js";
import { scanComments } from "./lexer.js";
import { attachedDocRun } from "./doc-text.js";
import { type FnDecl, type Item } from "./ast.js";
import { CORE_RAW_IMPORT_PATH } from "./core-raw.js";
import { checkModule, CheckResult } from "./checker.js";
import { lowerModule } from "./lower.js";
import { incrementalDebugLevel } from "./incremental.js";
import { eliminateTailRecursion } from "./tailrec.js";
import { inlineFunctions } from "./inline.js";
import { devirtualizeCalls } from "./devirt.js";
import { devirtualizeAcrossCalls } from "./devirt-inter.js";
import { propagateConstants } from "./constprop.js";
import type { ConstPropResult } from "./constprop.js";
import { elideBoundsChecks } from "./bounds.js";
import { rewriteBulkFills } from "./bulkfill.js";
import { rewriteBulkCopies } from "./bulkcopy.js";
import { presizeComputedFills } from "./presize.js";
import { unrollLcgRecurrences } from "./lcgunroll.js";
import { unrollCountingLoops } from "./unroll.js";
import { unswitchInvariantLoops } from "./unswitch.js";
import { vectorizeElementwiseLoops, VectorizeReport } from "./vec.js";
import { hoistInvariantAccess } from "./hoist.js";
import { reduceInductionAddresses } from "./strength.js";
import { coalesceTempLocals } from "./coalesce.js";
import {
  elideBorrowSandwiches,
  elideIndexedElementRetains,
  elideReadOnlyCallRetains,
  elideReadOnlyParamRetains,
} from "./rcborrow.js";
import { promoteNonEscapingStructs } from "./escape.js";
import { insertRc, verifyRcBalance, RcVerifyResult } from "./rc.js";
import { buildUnwindPads, UnwindPadResult } from "./unwind.js";
import { emitWasm, EmitOptions } from "./wasm/emit.js";
import { displayDirnameOf, displayPathRelativeTo } from "./wasm/emit/sourcemap.js";
import { simdSurfaceEnabled } from "./features.js";
import { attributesSelect, buildTarget, enabledFeatures, SHARED_REGION_ORPHAN_MESSAGE, firstFailingCfg } from "./capabilities.js";
import { injectCanonicalThunks } from "./canonical.js";
import { injectComponentThunks } from "./componentthunks.js";
import { Diagnostic, makeError, makeSpan, offsetToLineCol, Span } from "./span.js";
import {
  IrModule,
  TRAP_RECORD_ADDR,
  TRAP_ENTRY_LIVE,
  ALLOC_LOG_STATE_ADDR,
  ALLOC_LOG_ENTRY_SIZE,
  TRAP_KIND_NONE,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_OOM,
  TRAP_KIND_DIV_FAULT,
  TRAP_KIND_STACK,
  TRAP_KIND_ASSERT,
  TRAP_KIND_EXTERN,
  TRAP_KIND_EXTERN_BOUND,
  TRAP_KIND_OPTION_NONE,
  TRAP_KIND_RESULT_ERR,
  TRAP_KIND_INT_OVERFLOW,
  TRAP_KIND_NEG_LEN,
  TRAP_KIND_MAP_MUTATED,
  TRAP_KIND_BOUNDARY_SPAN,
  TRACE_ENTRY_BYTES,
  TRACE_STACK_BASE,
  TRACE_STACK_COUNT,
  TRACE_STACK_MAX_FRAMES,
} from "./ir.js";
import { instantiateRho, rhoClockGroupFor, RhoExit, RhoOOM, WasiWrite, readMemoryLimits } from "./host.js";
import { sha256Hex } from "./sha256.js";
import { contentIdentityInput } from "./checker/builddefine.js";
import { lintModule, redundantCastLints, lintVoiceFor, unwrapOrLints } from "./lints.js";
import { typedExternImports } from "./typedexterns.js";
import {
  attachDocRuns,
  buildProject,
  isUnderAny,
  locateDiagnostic,
  ParsedModuleCache,
  ParsedModuleEntry,
  ProjectCheck,
  ProjectDependency,
  ProjectImportInfo,
  ProjectModuleInfo,
  ProjectOptions,
  ProjectScope,
  LocatedSource,
  ResolvedModule,
  ResolvedModuleFile,
  unitImportHints,
} from "./project.js";

export { VERSION } from "./version.js";

export interface CompileResult {
  ok: boolean;
  wasm?: Uint8Array;
  ir?: IrModule;
  rcVerify?: RcVerifyResult;
  /**
   * The scalar constant-folding pass's own counts (constprop.ts), present on
   * optimized builds. `clonedEntries` counts constant-table entries COPIED
   * at control-flow splits and joins: the tables are shared copy-on-write
   * across arms, so it stays zero for every arm count — the arm-count
   * sharing law's pinnable number (constprop.test.ts).
   */
  constProp?: ConstPropResult;
  /**
   * The loop vectorizer's per-loop remarks (vec.ts), present when the caller
   * asked (`vectorizeReport`): every candidate loop's decision — the loops
   * that vectorized (window width, lane family, shape) and the loops that
   * stayed scalar with the reason. A diagnostic surface only: the compiled
   * bytes are identical with and without it.
   */
  vectorizeReport?: VectorizeReport;
  diagnostics: Diagnostic[];
  /**
   * The build's Source Map v3 JSON (`build.sourcemap`): the wasm debugging
   * dialect — one map per module, the generated column each mapping
   * instruction's module byte offset, the original side the site's
   * `file:line:column` over `sources`, `sourcesContent` embedded. The module
   * itself carries the `sourceMappingURL` custom section pointing at the
   * map (an external file the caller writes, or the embedded `data:` URL).
   * Present only on a build that asked for a map; the code bytes are the
   * plain build's either way.
   */
  sourceMap?: string;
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
  LocatedSource,
  ResolvedModule,
  ResolvedModuleFile,
  ParsedModuleCache,
  ParsedModuleEntry,
};
export { locateDiagnostic, unitImportHints };
export { sha256Hex, sha256BytesHex } from "./sha256.js";
export { moduleAtOffset } from "./project.js";
// core.builtins' display path: the one synthetic module the loader appends to
// every compile. Consumers that turn the loaded-module set
// into disk paths (the archive, the watch set, the build report's unit list,
// the web debug's module table) skip it — it rides the compiler embedded, no
// file backs it, and until the dispatch flip it contributes no bytes. The
// source text rides too, for the pins that read the composite's tail.
export { CORE_BUILTINS_ENTRY, CORE_BUILTINS_FILES } from "./core-builtins.js";
export { CORE_RAW_ENTRY, CORE_RAW_FILES, CORE_RAW_IMPORT_PATH } from "./core-raw.js";
export { CORE_BUILTINS_MOD_RHO } from "./core-builtins-src.js";
export { CORE_RAW_MOD_RHO } from "./core-raw-src.js";
export { CORE_NO_CORE_ENTRY, CORE_NO_CORE_FILES } from "./core-no-core.js";
export { CORE_NO_CORE_MOD_RHO } from "./core-no-core-src.js";

/**
 * Type-check rho source code without emitting WebAssembly.
 *
 * With `opts.resolve` the source is compiled as a multi-file project:
 * `import "vector";` declarations resolve through the callback and the
 * modules are checked together (see `compileProject`). Without it the source
 * is checked as a single file — imports are rejected.
 */
/**
 * The name a single-file selection decision keys: the item's declared name
 * when it has one (the mirror of the driver's selectionItemName; impl
 * blocks have none, their methods key through the target type at the drop
 * site).
 */
/** The target names one attribute run's `cfg(target(…))` selections spell. */
function targetArmsOf(attrs: Item["attributes"]): string[] {
  const out: string[] = [];
  for (const attr of attrs ?? []) {
    if (attr.attr === "cfg" && attr.isTarget === true && !out.includes(attr.name)) out.push(attr.name);
  }
  return out;
}

/** The declared name's span of a single-file item, for the coverage refusal. */
function singleFileItemSpan(item: Item): Span | undefined {
  switch (item.kind) {
    case "FnDecl":
    case "StructDecl":
    case "EnumDecl":
    case "TraitDecl":
    case "ConstDecl":
    case "ExternDecl":
      return item.nameSpan;
    default:
      return undefined;
  }
}

function singleFileItemName(item: Item): string | undefined {
  switch (item.kind) {
    case "FnDecl":
    case "StructDecl":
    case "EnumDecl":
    case "TraitDecl":
    case "ConstDecl":
    case "ExternDecl":
      return item.name;
    default:
      return undefined;
  }
}

/** The display path's directory segment directly above the file (`std/linalg/mod.rho` -> `linalg`). */
function dirSegmentAbove(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts.length >= 2 ? parts[parts.length - 2]! : path;
}

/** A path's file stem without directories (`std/hex.rho` -> `hex`). */
function stemOf(path: string): string {
  const stripped = path.split(/[\\/]/).pop() ?? path;
  const dot = stripped.lastIndexOf(".");
  return dot > 0 ? stripped.slice(0, dot) : stripped;
}

export function check(source: string, opts?: ProjectOptions): CheckResult {
  if (opts?.resolve === undefined) {
    // The project features' declared names join the cfg vocabulary here
    // exactly as the project driver's parse does (the same selection law,
    // the single-file spelling of it).
    const parsed = parse(source, opts?.unitFeatures?.declared);
    // The reserved intrinsic module resolves on the single-file path too:
    // the compiler supplies `core/raw` to every compile shape. A single
    // file whose imports are all the reserved spelling routes through the
    // project driver (the loader answers the import from the embedded
    // source and marks the module), so the same law holds byte-for-byte
    // with a manifest and without one; every other import keeps the
    // single-file behavior below untouched.
    const importPaths = parsed.module.items.flatMap((item) =>
      item.kind === "ImportDecl" ? [item.path] : [],
    );
    if (importPaths.length > 0 && importPaths.every((p) => p === CORE_RAW_IMPORT_PATH)) {
      return buildProject(source, opts).check;
    }
    // The doc attach pass, the single-file twin of the project driver's
    // (the loader's): each top-level declaration's `///` run rides the AST,
    // so a documented export's doc reaches the section's docs record on
    // this path too.
    attachDocRuns(source, parsed.module.items);    // The build's selection law rides the single-file path exactly as the
    // project driver applies it: a `#![requires(name)]` contract the build
    // does not provide refuses the file (E0213 at the attribute), and a
    // cfg'd-out item drops before anything type-checks, its name joining
    // the dropped table so a use is the ordinary undefined-name error
    // naming the variant.
    // The selection set joins the enabled project features, exactly the
    // project driver's law (a `requires` contract still spells a tier — the
    // parser refused a project name there).
    const features = [...enabledFeatures(opts?.build), ...(opts?.unitFeatures?.enabled ?? [])];
    const target = buildTarget(opts?.build);
    const cfgDropped = new Map<string, string>();
    let fileRefused = false;
    // The shared region's build contract (E0256): the manifest loader
    // passes `shared-region-bytes` through on purpose (a profile may layer
    // the feature in), so the check judges the pairing here — the orphan
    // build refuses before anything type-checks, with the cure named. The
    // project driver's twin sits in buildProject; the emitter keeps its own
    // refusal as the direct-API backstop.
    if (opts?.build?.sharedRegionBytes !== undefined && !features.includes("threads")) {
      parsed.diagnostics.push(makeError(SHARED_REGION_ORPHAN_MESSAGE, makeSpan(0, 0), "E0256"));
      fileRefused = true;
    }
    const unmetContractNames: string[] = [];
    for (const attr of parsed.module.attributes ?? []) {
      if (attr.attr !== "requires") continue;
      if (!features.includes(attr.name)) {
        parsed.diagnostics.push(
          makeError(
            `this module states #![requires(${attr.name})] and this build does not provide it — add "${attr.name}" to the build's [build].features list, or drop the contract`,
            attr.span,
            "E0213",
          ),
        );
        fileRefused = true;
        if (!unmetContractNames.includes(attr.name)) unmetContractNames.push(attr.name);
      }
    }
    const selectedItems: Item[] = [];
    if (fileRefused) {
      const note = `#![requires(${unmetContractNames.join(" ")})]`;
      for (const item of parsed.module.items) {
        const name = singleFileItemName(item);
        if (name !== undefined) cfgDropped.set(name, note);
      }
    } else {
      // The target-arm coverage law (E0239), the single-file twin of the
      // project driver's pass: one file is one module, so the same groups
      // answer — a name armed with `cfg(target(…))` declarations keeps at
      // least one surviving arm or an unconditional fallback, or the build
      // refuses by name.
      const armed = new Map<string, { span: Span; targets: string[] }>();
      const keptNames = new Set<string>();
      for (const item of parsed.module.items) {
        if (item.kind === "ImplDecl" || item.kind === "ExtDecl") {
          const target = item.targetType.kind === "NamedType" ? item.targetType.name : undefined;
          // The impl's own run decides first: a cfg'd-out impl is the
          // dropped variant of the whole block, and every method it carries
          // joins the dropped table (keyed `T.m`) before the block
          // disappears.
          const implVariant = firstFailingCfg(item.attributes, features, target);
          if (implVariant !== undefined) {
            if (target !== undefined) {
              for (const method of item.methods) {
                cfgDropped.set(`${target}.${method.name}`, implVariant);
              }
            }
            continue;
          }
          // A kept impl's methods select individually: a dropped method is
          // the variant of `Type.method`.
          const keptMethods: FnDecl[] = [];
          for (const method of item.methods) {
            if (!attributesSelect(method.attributes, features, target)) {
              const variant = firstFailingCfg(method.attributes, features, target);
              if (variant !== undefined && target !== undefined) {
                cfgDropped.set(`${target}.${method.name}`, variant);
              }
              continue;
            }
            keptMethods.push(method);
          }
          item.methods = keptMethods;
          selectedItems.push(item);
          continue;
        }
        if (!attributesSelect(item.attributes, features, target)) {
          const variant = firstFailingCfg(item.attributes, features, target);
          const name = singleFileItemName(item);
          if (variant !== undefined && name !== undefined) cfgDropped.set(name, variant);
          const droppedArms = targetArmsOf(item.attributes);
          if (droppedArms.length > 0 && name !== undefined) {
            const entry = armed.get(name) ?? { span: singleFileItemSpan(item) ?? item.span, targets: [] };
            entry.targets = [...new Set([...entry.targets, ...droppedArms])];
            armed.set(name, entry);
          }
          continue;
        }
        const keptArms = targetArmsOf(item.attributes);
        const keptName = singleFileItemName(item);
        if (keptName !== undefined) {
          if (keptArms.length > 0) {
            const entry = armed.get(keptName) ?? { span: singleFileItemSpan(item) ?? item.span, targets: [] };
            entry.targets = [...new Set([...entry.targets, ...keptArms])];
            armed.set(keptName, entry);
          }
          keptNames.add(keptName);
        }
        selectedItems.push(item);
      }
      for (const [name, entry] of armed) {
        if (keptNames.has(name)) continue;
        parsed.diagnostics.push(
          makeError(
            `no arm of '${name}' survives this build: its declarations are target-selected (${entry.targets.map((t) => `target(${t})`).join(", ")}) and the build's target is '${target}' — add an unconditional fallback declaration, or an arm for target '${target}' (the manifest's [host].target names the build's target)`,
            entry.span,
            "E0239",
          ),
        );
      }
      parsed.module.items = selectedItems;
    }
    // The build's feature gates ride the single-file check stage too:
    // a build whose `features` list omits "simd" rejects every SIMD
    // builtin call at its site. The unit hints ride as well, so an
    // in-memory host that enumerates the std units gets the
    // forgotten-import diagnostic without a resolver.
    const moduleHints = unitImportHints(opts?.dependencyUnits);
    // No root path grants anything on this shape either: the primitive
    // vocabulary resolves only through the reserved `core/raw` import (the
    // delegation above), and no std root, directory or route name turns a
    // lint on.
    const path = opts?.path ?? "<root>";
    const checked = checkModule(parsed.module, parsed.diagnostics, {
      simdDisabled: !simdSurfaceEnabled(opts?.build),
      features,
      ...(opts?.build?.define !== undefined ? { define: opts.build.define } : {}),
      // The host-surface gate rides the single-file path exactly as the
      // project driver applies it: the build's `[host] wasi` setting gates
      // the WASI needs at their sites. (A single file is a program build —
      // a status-returning main carries the `_start` wrapper.)
      ...(opts?.build?.host?.wasi !== undefined ? { hostWasi: opts.build.host.wasi } : {}),
      // The comptime budgets ride the single-file path exactly as the
      // project driver applies them.
      ...(opts?.build?.comptime !== undefined ? { comptime: opts.build.comptime } : {}),
      ...(opts?.build?.libInstantiate !== undefined ? { libInstantiate: opts.build.libInstantiate } : {}),
      // The flat-boundary policy rides the same way: `[abi] canonical =
      // "flat"` lifts the inline-group refusal at the export/extern
      // signatures, and the flat thunks below carry the wire.
      ...(opts?.build?.canonical === "flat" ? { canonicalFlat: true } : {}),
      ...(cfgDropped.size > 0 ? { cfgDropped } : {}),
      ...(moduleHints !== undefined ? { moduleHints } : {}),
    });
    // The lint voice rides the single-file check exactly as the project
    // driver runs it: a caller that asked for lints gets the doc lints (and
    // the lint-voice caller the style lints) over this file, with the std
    // profile's module-example lint riding the explicit profile roots. A
    // compile that already failed stays as it is.
    if (
      opts?.lints !== undefined &&
      !checked.diagnostics.some((d) => d.severity === "error")
    ) {
      const voice = lintVoiceFor(opts?.lints, {
        path,
        isRoot: true,
        isDependency: false,
      });
      const profileRoots = opts.lints.stdProfile ?? [];
      const isProfiledUnit = isUnderAny(path, profileRoots);
      checked.diagnostics.push(
        ...lintModule({
          source,
          module: parsed.module,
          base: 0,
          path,
          isProfiledUnit,
          // The file module `<root>/<unit>.rho`, or a directory module's
          // entry `<root>/<unit>/mod.rho` (the single-file path compiles the
          // entry as the root, so it IS the module entry) — the same law the
          // project driver applies.
          isTopLevelProfiledUnit:
            isProfiledUnit &&
            profileRoots.some(
              (root) =>
                path === `${root}/${stemOf(path)}.rho` ||
                (path.endsWith("/mod.rho") &&
                  path === `${root}/${dirSegmentAbove(path)}/mod.rho`),
            ),
          voice,
        }),
      );
      if (voice.indexLoop) {
        checked.diagnostics.push(...redundantCastLints(checked.redundantCasts, { source, base: 0 }));
      }
      if (voice.unwrapOr) {
        checked.diagnostics.push(...unwrapOrLints(checked.unwrapOrMatches, { source, base: 0 }));
      }
    }
    return checked;
  }
  return buildProject(source, opts).check;
}

/**
 * Compile rho source code through the full pipeline:
 * Lexer -> Parser -> Type Checker -> IR Lowering -> RC Insert + Verify -> Wasm Binary.
 *
 * With `opts.resolve` imports resolve through the callback and the whole
 * project compiles (see `compileProject`); without `opts` the source is a
 * single file.
 */
export function compile(source: string, opts?: ProjectOptions): CompileResult {
  const checked = check(source, opts);
  if (!checked.ok) {
    return {
      ok: false,
      diagnostics: checked.diagnostics,
    };
  }
  return compileChecked(checked, {
    ...opts,
    source,
    // The source map's one-file table (a single-file compile's `sources`
    // carries the root path exactly as the caller spelled it).
    sourceFiles: [{ path: opts?.path ?? "<root>", base: 0, source }],
  });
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
    borrowSandwichOpt?: boolean;
    /**
     * Internal switch for the indexed-element read's retained-window elision
     * (default on): the element get marked `borrowResult` and the read temp's
     * drop deleted where the window law pins the array slot (rcborrow.ts).
     * Test code and the lab A/B harness pass false to keep the get's
     * retain/release pair, so both sides of the record ride one compiler.
     */
    elementGetBorrowOpt?: boolean;
    /**
     * Internal switch for the counting law's compound condition (default on):
     * a `while` whose condition is `counter < end && REST` — the filter, take
     * and search spellings, std/iter's terminals among them — matches the
     * counting proof when the REST is a pure scalar spine (bounds.ts). Test
     * code and the lab A/B harness pass false to keep those loops' per-element
     * checks, so both sides of the record ride one compiler.
     */
    boundsCompoundOpt?: boolean;
    /**
     * Internal switch for the read-only user call's borrowed rewrite (default
     * on): the callee whose first parameter the escape analysis proves never
     * stored enters `borrowedRecv` and every dup-shaped call site names the
     * source local under `borrowRecv` (rcborrow.ts) — `self.report()` inside
     * a mut body costs no retain/release pair. Test code and the lab A/B
     * harness pass false to keep the owned pairs, so both sides of the record
     * ride one compiler.
     */
    readOnlyCallOpt?: boolean;
    /**
     * Internal switch for the read-only heap parameters' borrowed rewrite
     * above position 0 (default on): the callee whose every heap parameter
     * the escape analysis proves never stored enters `borrowedRecv` on all
     * of them and every dup-shaped call site names the source locals under
     * `borrowArgs` (rcborrow.ts) — a read-only cross-call parameter costs no
     * retain/release pair. Test code and the lab A/B harness pass false to
     * keep the owned pairs, so both sides of the record ride one compiler.
     */
    readOnlyParamsOpt?: boolean;
    /**
     * Internal switch for the interprocedural devirtualization pass (default
     * on): the callee whose provable arguments the caller-side facts carry is
     * specialized per argument set and the clone's dispatches rewrite direct
     * (devirt-inter.ts, immediately after the same-frame devirt pass). Test
     * code and the lab A/B harness pass false to keep the indirect form, so
     * both sides of the record ride one compiler; the off build is the
     * pass's byte-identity baseline. A size build stands down with the other
     * growth passes regardless of the switch.
     */
    devirtInterOpt?: boolean;
    path?: string;
    modulePath?: string;
    /**
     * The base the source map's `"paths"` spelling (`build.sourcemapSources`)
     * makes `sources` relative to; absent, the root path's own directory.
     * See ProjectOptions.sourcemapSourcesRoot.
     */
    sourcemapSourcesRoot?: string;
    build?: EmitOptions;
    /** The optimization level (see ProjectOptions.opt); the default is "speed". */
    opt?: "none" | "size" | "speed";
    /** The division-by-constant strength reduction's switch (default on). */
    strengthDivRemOpt?: boolean;
    /**
     * Collect the loop vectorizer's per-loop remarks (vec.ts) onto the
     * result's `vectorizeReport`. Diagnostic only — the compiled bytes are
     * identical with and without it.
     */
    vectorizeReport?: boolean;
    /**
     * The composite source's files, for a source-map build's `sources` and
     * `sourcesContent`: the root file first (base 0), each imported file at
     * its composite offset. `compileProject` passes its module list,
     * `compile` the one root file; absent, a source-map build's map carries
     * no sources.
     */
    sourceFiles?: { path: string; base: number; source: string }[];
    /** The root source, for the Result-main Err site suffix (see lowerModule). */
    source?: string;
    /**
     * The host's function-reuse cache (`ProjectOptions.reuse`): with the
     * compile's loaded-file table (the existing `sourceFiles`), the
     * incremental-lowering session's inputs. Absent: every compile lowers
     * everything.
     */
    reuse?: ProjectOptions["reuse"];
  } | undefined,
  forcedRcVerify?: RcVerifyResult, // test-only
): CompileResult {
  // The level law: "speed" (absent) runs every pass — the release bytes;
  // "size" keeps the shrink passes and drops the growth passes (the unrolls,
  // the unswitch, the vectorizer) with the inline budgets at half;
  // "none" keeps only the semantically required shape — the lowering, the
  // tail-call rewrite (the language's constant-stack recursion law: deep
  // tail recursion is guaranteed to run, and at none the loop is the only
  // shape that holds it), the deterministic RC insertion and the balance
  // verifier — because the RC discipline is the memory model, not an
  // optimization. Every level runs the verifier over whatever shape its
  // passes left.
  const opt = opts?.opt ?? "speed";
  const skipOpts = opt === "none";
  const sizeMode = opt === "size";
  // The build's debug flag decides whether debug_assert checks lower at all
  // (off: the call compiles to nothing, its condition never evaluated). The
  // instrumented `"full"` spelling implies the plain debug instruments and
  // adds the step hook (the lowering inserts the rho_debug.step sites).
  const lowerOpts = {
    ...(opts?.build?.debug !== undefined ? { debug: opts.build.debug } : {}),
    ...(opts?.build?.coverage !== undefined ? { coverage: opts.build.coverage } : {}),
    ...(opts?.build?.overflow !== undefined ? { overflow: opts.build.overflow } : {}),
    ...(opts?.build?.sourcemap !== undefined ? { sourcemap: true } : {}),
    // The panic mode: the unwind build allocates the defer
    // registrations' pad flags and records the landing-pad facts. Abort
    // (the default) carries no pad facts.
    ...(opts?.build?.panic === "unwind" ? { panic: true as const } : {}),
    // The static data's base: the dynamic-core shape's relocated pool rides
    // the same build options the emitter reads — one value, two sides (the
    // lowering bakes every literal address with it; the emitter segments and
    // lays out the heap with the same number).
    ...(opts?.build?.poolBase !== undefined ? { poolBase: opts.build.poolBase } : {}),
    ...(opts?.strengthDivRemOpt !== undefined ? { strengthDivRem: opts.strengthDivRemOpt } : {}),
    ...(opts?.source !== undefined ? { source: opts.source } : {}),
    ...(opts?.path !== undefined ? { path: opts.path } : {}),
    ...(opts?.reuse !== undefined && opts?.sourceFiles !== undefined
      ? { reuse: opts.reuse, files: opts.sourceFiles }
      : {}),
  };
  const ir = lowerModule(checked, lowerOpts);
  if (incrementalDebugLevel()) {
    // The incremental layer's own trace: the finished build's counters, one
    // line per compile (the reuse decisions themselves trace under the same
    // env in incremental.ts; a cache the host asked to collect names prints
    // them beside the counts).
    const finished = opts?.reuse?.last;
    const lowered = finished?.names.lowered ?? [];
    const reused = finished?.names.reused ?? [];
    console.error(
      `[incremental] lowered ${finished?.stats.lowered ?? 0} reused ${finished?.stats.reused ?? 0} fellBack ${finished?.stats.fellBack ?? 0}${lowered.length > 0 ? ` lowered=${JSON.stringify(lowered)}` : ""}${reused.length > 0 ? ` reused=${JSON.stringify(reused)}` : ""}`,
    );
  }
  // The canonical-flat thunk doors (canonical.ts): the flat wire form's
  // boundary — injected right after lowering and BEFORE the escape pass, so
  // the whole pass chain and the RC balance check see ordinary IR. The
  // thunk's kind-13 record names the boundary declaration (the export fn's
  // own), read off the checker's fn declarations.
  if (opts?.build?.canonical === "flat") {
    const declOffsets = new Map<string, number>();
    for (const [name, decl] of checked.fnDecls) declOffsets.set(name, decl.span.start);
    injectCanonicalThunks(ir, "flat", declOffsets);
  }
  // The component face's core exports (componentthunks.ts): the canonical
  // lift/lower adapters, injected at the same pre-pass position the flat
  // wire's thunks take — the whole pass chain and the RC balance check see
  // ordinary IR. The kind-13 records name the boundary declarations; the
  // core export names spell the build's WIT identity.
  if (opts?.build?.component === true && opts.build.componentPackageId !== undefined && opts.build.componentInterface !== undefined) {
    const declOffsets = new Map<string, number>();
    for (const [name, decl] of checked.fnDecls) declOffsets.set(name, decl.span.start);
    injectComponentThunks(ir, {
      packageId: opts.build.componentPackageId,
      interfaceName: opts.build.componentInterface,
      ...(opts.build.componentMainName !== undefined ? { mainExportName: opts.build.componentMainName } : {}),
      declOffsets,
    });
  }
  if (opts?.tailCallOpt !== false) {
    eliminateTailRecursion(ir);
  }
  // User-function inlining: see inline.ts for the pipeline-position argument
  // and the eligibility/budget laws. The size level runs the same pass with
  // the budgets at half (the item's "inline budgets down" — the per-caller
  // growth cap floors to 1, the global budget to half).
  if (!skipOpts) {
    inlineFunctions(ir, sizeMode ? 0.5 : 1);
  }
  // Closure devirtualization: see devirt.ts for the position argument (the
  // inliner's argument transfers expose caller-created closure objects as the
  // inlined bodies' plain locals, whose indirect calls are then statically
  // dispatchable) and the loop-stability/slot-shape laws.
  if (!skipOpts) {
    devirtualizeCalls(ir);
  }
  // Interprocedural devirtualization: see devirt-inter.ts for the position
  // argument (after the inliner, whose flattened construction chains give a
  // caller-side walk the argument identities, and after the same-frame pass,
  // whose rewrites took every dispatch provable inside the caller) and the
  // specialization/instance-budget laws. On dispatch-heavy code the pair is
  // net-shrink (the dead originals and collapsed dispatch frames outweigh
  // the clone copies — the corpus leg holds size no larger than speed only
  // with the pair running at both levels), so it rides the inliner's own
  // size treatment: both levels run it, the size level at the halved
  // budgets. The explicit off switch exists for the lab A/B harness and the
  // byte-identity pins.
  if (!skipOpts && opts?.devirtInterOpt !== false) {
    devirtualizeAcrossCalls(ir, sizeMode ? 0.5 : 1);
    // The specialization's direct calls were created after the first inline
    // round ran — the item's motivating gap is exactly that a callee whose
    // concrete argument flows in from a caller could not inline. The second
    // round gives the proven dispatches (this pass's rewrites and the
    // same-frame pass's alike) the same compiler-side inlining every
    // hand-written call gets: the hoisted closure bodies splice into the
    // specialized loops under the same budgets and eligibility laws, and the
    // constant pass then folds what the spliced frames expose.
    inlineFunctions(ir, sizeMode ? 0.5 : 1);
  }
  // Scalar constant folding/propagation + block-local GVN: see constprop.ts
  // for the position argument (after inlining exposed the constants, before
  // the range analysis that reads folded producers) and the safety laws
  // (trap shapes never fold; only non-heap scalars are rewritten; the
  // balance verifier re-checks the module after it, like after every IR pass).
  const constProp = skipOpts ? undefined : propagateConstants(ir);
  // Elision runs before rc-insert: the shapes it matches are the lowerer's,
  // and rc-insert treats the renamed `*_unchecked` calls like any other
  // element access when picking borrowed variants. The bulk-fill rewrite
  // also matches lowerer shapes and produces an ordinary heap-producing call
  // for rc-insert to see, so it sits between the two for the same reason.
  if (!skipOpts) {
    elideBoundsChecks(ir, opts?.boundsCompoundOpt !== false);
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
  }
  // The growth passes (the LCG rewrite, the unswitch, the vectorizer, the
  // counting-loop unroll) are the size level's casualties: each duplicates
  // code for speed, so a size build runs without them and a none build with
  // none of the passes above.
  // The vectorizer's on-request remarks: the sink lives at the function's
  // scope so the result attaches it; a size/none build reports nothing (the
  // pass stood down with the other growth passes).
  const vecReport =
    opts?.vectorizeReport === true || opts?.build?.vectorizeReport === true
      ? ([] as import("./vec.js").VectorizeRemark[])
      : undefined;
  if (!skipOpts && !sizeMode) {
    unrollLcgRecurrences(ir);
    // Loop unswitching sits before rc-insert (like the loop rewrites it
    // neighbors): the two specialized copies it emits are ordinary code to
    // rc-insert, and the hoist, strength-reduction and coalescing passes
    // annotate and fold each copy independently afterwards.
    unswitchInvariantLoops(ir);
    // Element-wise loop vectorization rides the SIMD tier's own emitter
    // machinery (the std/simd window calls and v128 lane ops are ordinary IR
    // to everything downstream), so it runs only where the tier is on — an
    // off-tier build is untouched, byte for byte. Its rewrite (a windowed main
    // loop plus the original scalar body as the tail) is ordinary code to
    // rc-insert like the rewrites above; see vec.ts for the firing law.
    vectorizeElementwiseLoops(ir, simdSurfaceEnabled(opts?.build), vecReport);
    // The counting-loop 2x unroll sits before rc-insert (like the LCG rewrite):
    // the two body copies are ordinary code to rc-insert, and the hoist,
    // strength-reduction and coalescing passes annotate and fold each copy
    // independently afterwards.
    unrollCountingLoops(ir);
  }
  // Escape promotion dissolves every non-escaping struct constructor into
  // plain frame slots before rc-insert runs: the allocation and the
  // whole-object drop disappear, the fields become ordinary locals whose
  // reads, overwrites and frame-end releases ride the standard RC
  // discipline rc-insert applies to any user local. The rewrite is defined
  // against the lowerer's pre-insert shapes (see escape.ts for the
  // qualification law), so it sits in the pre-insert window like the loop
  // rewrites above it.
  if (!skipOpts) {
    promoteNonEscapingStructs(ir);
  }
  insertRc(ir);
  // The loop hoist reads `borrowRecv`, so it sits after rc-insert and before
  // the balance verifier, which re-checks the module including the hoists'
  // two plain non-heap field loads per receiver. Strength reduction reads the
  // hoist's annotations as its loop qualification and adds only plain non-heap
  // i32 computation, so the same verifier re-check covers it.
  if (!skipOpts) {
    hoistInvariantAccess(ir);
    reduceInductionAddresses(ir);
    // Temp-local coalescing folds the lowerer's write-once copy chains at the
    // IR level (non-heap operands only, so no RC interaction); the balance
    // verifier re-checks the module after it, like after every IR pass.
    coalesceTempLocals(ir);
  }
  // Borrow-sandwich elision deletes the paired dup/drop around borrow-only
  // reads of heap locals (field/tag reads, storeField bases, borrowed call
  // arguments) — pure RC traffic the read never needed. The balance
  // verifier re-checks the module after it, like after every IR pass.
  // Default on; the off switch exists for the lab A/B harness and the
  // off-build pin (rcborrow.test.ts), not as a user feature.
  if (!skipOpts && opts?.borrowSandwichOpt !== false) {
    elideBorrowSandwiches(ir);
  }
  // The indexed-element read's retained window (the sandwich's shape over
  // the element slot) rides the same position: the get call is marked
  // borrowResult and the read temp's drop is deleted where the window law
  // pins the array slot. Default on; the off switch exists for the lab A/B
  // harness and the byte-identity pins (element-read-elision.test.ts), not
  // as a user feature.
  if (!skipOpts && opts?.elementGetBorrowOpt !== false) {
    elideIndexedElementRetains(ir);
  }
  // The read-only user call's borrowed rewrite rides the same position: the
  // callee's escape analysis and the sites' sandwich law judge the whole
  // module at once (the parameter's ABI is shared, so the rewrite is
  // all-or-nothing per callee). The balance verifier re-checks the module
  // after it — a borrowed parameter is its existing borrowed-receiver law.
  // Default on; the off switch exists for the lab A/B harness and the
  // off-build pin (rcborrow.test.ts), not as a user feature.
  if (!skipOpts && opts?.readOnlyCallOpt !== false) {
    elideReadOnlyCallRetains(ir);
  }
  // The read-only heap parameters above position 0 ride the same position
  // and the same verdict law, generalized to every parameter: the callee's
  // candidate heap params enter `borrowedRecv` and each direct site marks
  // the fully-borrowed call (`borrowArgs` — the ABI is all-or-nothing per
  // callee, so the verdict and every site's window law judge the whole
  // module at once). The balance verifier re-checks the module after it —
  // a `borrowArgs` call's "every heap argument holds a live reference"
  // law is its existing borrowed-arguments rule. Default on; the off
  // switch exists for the lab A/B harness and the off-build pins
  // (borrow-params.test.ts), not as a user feature.
  if (!skipOpts && opts?.readOnlyParamsOpt !== false) {
    elideReadOnlyParamRetains(ir);
  }
  const rcVerify = forcedRcVerify ?? verifyRcBalance(ir);

  if (!rcVerify.ok) {
    return {
      ok: false,
      ir,
      rcVerify,
      diagnostics: [...checked.diagnostics, ...rcBalanceDiagnostics(rcVerify)],
    };
  }

  // The unwind build's landing pads: composed after the balance
  // verifier (the pad's drop walk is the recorded frames' walk; the pad's
  // defer bodies were rc-inserted as a second body) and verified — the
  // composition's own law, E0901. An abort build never reaches this: no
  // function carries pad facts.
  let unwindPads: UnwindPadResult | undefined;
  if (opts?.build?.panic === "unwind") {
    unwindPads = buildUnwindPads(ir);
    if (!unwindPads.ok) {
      return {
        ok: false,
        ir,
        rcVerify,
        diagnostics: [
          ...checked.diagnostics,
          ...unwindPads.diagnostics.map((d) =>
            makeError(`unwind landing pad in '${d.func}': ${d.message}`, makeSpan(0, 0), "E0901"),
          ),
        ],
      };
    }
  }

  // The `content` build-id mode resolves here, where the compile's own
  // inputs are in hand: the composite source plus the defines (the identity
  // inputs, contentIdentityInput's framing) digest to the recorded string.
  // `module-hash` resolves inside the section writer — the only place the
  // module's pre-section bytes exist. A literal id passes through.
  let build = opts?.build;
  if (build?.buildId === "content") {
    build = { ...build, buildId: sha256Hex(contentIdentityInput(opts?.source ?? "", build.define)) };
  }
  // The source map's JSON: the emitter calls the sink after the module's
  // bytes are complete; the result carries it beside the wasm, the way the
  // CLI's `--sourcemap` writes `<out>.wasm.map` and the playground hands it
  // to its error panel. No sink call and no field on a build that did not
  // ask for a map.
  let sourceMap: string | undefined;
  if (build?.sourcemap !== undefined) {
    // The `"paths"` spelling's source names: the files' display paths made
    // relative to the caller's package root (`sourcemapSourcesRoot`, the
    // root file's own directory by default), so a published map names
    // `src/main.rho` and never an absolute or machine-shaped path. The
    // mapping data is untouched — the map's original sides resolve through
    // the composite bases and the source texts, both unchanged.
    let mapFiles = opts?.sourceFiles;
    if (build.sourcemapSources === "paths" && mapFiles !== undefined) {
      const base = opts?.sourcemapSourcesRoot ?? displayDirnameOf(opts?.path ?? "");
      mapFiles = mapFiles.map((file) => ({ ...file, path: displayPathRelativeTo(base, file.path) }));
    }
    build = {
      ...build,
      ...(mapFiles !== undefined ? { sourceFiles: mapFiles } : {}),
      onSourceMap: (map) => {
        sourceMap = map;
      },
    };
  }
  const wasm = emitWasm(ir, opts?.modulePath ?? opts?.path, build);
  return {
    ok: true,
    wasm,
    ir,
    rcVerify,
    ...(constProp !== undefined ? { constProp } : {}),
    ...(vecReport !== undefined ? { vectorizeReport: { remarks: vecReport } } : {}),
    diagnostics: checked.diagnostics,
    ...(sourceMap !== undefined ? { sourceMap } : {}),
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

/**
 * Run the lowering stage alone on an already-checked module — the
 * incremental-lowering pins read the PRE-pass module this way: they compare a
 * replayed unit's lowering against the same program's fresh lowering before
 * any optimizing pass can touch either. Not part of the supported API; do
 * not call from production code.
 */
export function lowerCheckedForTest(
  checked: CheckResult,
  opts?: {
    reuse?: ProjectOptions["reuse"];
    sourceFiles?: { path: string; base: number; source: string }[];
  },
): IrModule {
  return lowerModule(checked, {
    ...(opts?.reuse !== undefined && opts?.sourceFiles !== undefined
      ? { reuse: opts.reuse, files: opts.sourceFiles }
      : {}),
  });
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
 * Compile a multi-file project: `import "vector";` declarations resolve
 * through `opts.resolve` (return the imported file's source, or null when it
 * cannot be read), depth-first relative to the importing file. Modules are
 * flattened into one program: their items are used qualified (`vector.Item`,
 * `vector.fn(...)`), nothing is re-exported, cycles are errors, and only the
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
    ? compileChecked(checked, {
        ...opts,
        source,
        // The source map's file table: every loaded file at its composite
        // offset, root first — the same order the composite joins.
        sourceFiles: project.modules.map((module) => ({
          path: module.path,
          base: module.base,
          source: module.source,
        })),
      })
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

/**
 * The one-call run helper: compile rho source, instantiate the module with
 * the full host, call `main()`, and report what the program did — the same
 * shape a shell sees from `rho run`, without the caller ever touching the
 * wasm bytes, the WASI shims, the import object or the exit-status relay.
 *
 * ```js
 * const ran = await run('fn main() -> i32 { println("hi"); 7 }');
 * ran.exit;   // 7
 * ran.stdout; // "hi\n"
 * ```
 *
 * The host law is `rho run`'s: the WASI preview1 shims (fd_write, fd_read,
 * proc_exit), the built-in `rho_clock` clock bound exactly when the module
 * declares it (`rhoClockGroupFor`), the `rho.oom` hook bound when the source
 * was built with `build: { oom: "hook" }`, and `readLine()` input served
 * from `stdin` — a string (UTF-8) or bytes, handed out as one chunk followed
 * by end of input; with no `stdin` the program reads from an empty input.
 * Extern declarations resolve through `typedImports` — the host functions
 * receive natural JS values (a decoded string, a copied buffer, a JS
 * boolean), never a linear-memory address — or through the raw `imports`
 * object, keyed as the import section names them (`env.now_ms` for `extern
 * "env" fn now_ms()`); the built-in namespaces merge UNDER it, so naming
 * `rho_clock` replaces the default clock wholesale, exactly like `rho run
 * --extern`. Everything `compile`
 * accepts rides too: `resolve` makes it a multi-file run, `build` carries
 * the emit gates.
 *
 * The result's law:
 *
 * - `ok: true` — the program completed: `main()` returned (or the program
 *   ended itself through `proc_exit`). `exit` is the status a surrounding
 *   process exits with, `main()`'s return truncated to the low byte
 *   (0..255, unit main → 0) — the same relay the generated `_start` wrapper
 *   hands to WASI. `value` is the untruncated return (`number` for i32/f32/
 *   f64-status mains, `bigint` for i64, undefined for a unit main), and
 *   `instance` hands back the live module for callers that go on to call its
 *   exports (a fresh `run` per scenario, the instance contract says).
 * - `ok: false` — the run never happened or the program failed:
 *   compilation errors surface as `diagnostics` alone; a module without
 *   `main`, a missing extern neither `typedImports` nor `imports` covers, an
 *   out of memory, or a checked runtime failure (an out-of-bounds access, a
 *   division fault, a depth overflow, an assertion, a Result main's Err, an
 *   extern host function that answered the boundary's null allocation-failure
 *   report)
 *   surface as `error`, a one-line reason carrying the same text and
 *   `line:col` location `rho run` prints. `exit` is 1 there — the status
 *   `rho run` exits with — and undefined only when compilation failed,
 *   because nothing ran. `stdout`/`stderr` carry what the program wrote
 *   before failing; a Result main's Err line the module printed itself is
 *   in `stderr` already, so `error` adds only the family.
 *
 * Traps that the compiler did not instrument (the trap record's kind word
 * is zero — a stack overflow with the depth check off) surface with the
 * engine's own message as `error`. The instance a failed run leaves behind
 * is reusable but never pristine (see the safety notes); `run` returns it
 * so a host can inspect the memory, and every clean scenario should start
 * from a fresh `run`.
 */
export interface RhoRunOptions extends ProjectOptions {
  /**
   * The whole of the program's stdin: a string (encoded UTF-8) or raw bytes.
   * Served as one chunk followed by end of input — `readLine()` hands it out
   * line by line, and a chunk cut mid-line keeps its remainder for the next
   * read. Default: the program reads from an empty input.
   */
  stdin?: string | Uint8Array;
  /**
   * The extern host functions, keyed as the import section names them (see
   * HostImports). Built-in namespaces (the WASI shims, `rho.oom` under a
   * hook build, the default `rho_clock` clock) merge UNDER this object, so a
   * group named here replaces that built-in wholesale — `rho_clock` behaves
   * exactly like `rho run --extern rho_clock=<module>`.
   */
  imports?: WebAssembly.Imports;
  /**
   * The extern host functions in their TYPED form: the same keying as
   * `imports`, but each function the module's `rho_abi` section declares and
   * this table covers is wrapped so the callback sees natural JS values — a
   * rich `string`/`Bytes`/`Array[byte]` parameter arrives decoded or copied,
   * never as a linear-memory address, `bool` crosses as a JS boolean both
   * ways, and a rich result may be a plain `string` or `Uint8Array` (the
   * wrapper allocates through the module's own `rho_abi_alloc`) or null, the
   * allocation-failure report the call traps on. See `typedExternImports`
   * for the full law, and `imports` for the raw form — which wins a
   * (module, field) pair both options name. A declared extern this table
   * covers nowhere stays unbound, surfacing as the usual named
   * missing-import error.
   */
  typedImports?: WebAssembly.Imports;
  /**
   * Extra observer of the program's decoded writes, called for every chunk
   * with its fd (1 stdout, 2 stderr) as the module writes it — a streaming
   * UI rides this while `stdout`/`stderr` accumulate as usual.
   */
  write?: WasiWrite;
  /**
   * The instrumented build's step hook (`build: { debug: "full" }`): the
   * host function each `rho_debug.step` call reaches — one event per
   * statement boundary executed, carrying the frame and statement ids and
   * the instance's memory. The callback may block (a debugger pausing on a
   * breakpoint: `Atomics.wait` in a worker) — the module cannot run on
   * until it returns. Without an observer the import still binds as a
   * no-op, so an instrumented module runs like any other; a module whose
   * import is NOT covered (a prebuilt one, or a source-declared extern of
   * the same name) follows the ordinary missing-import law.
   */
  debug?: {
    step?: (event: DebugStepEvent) => void;
  };
}

/**
 * One step-hook event the instrumented build (`build: { debug: "full" }`)
 * hands the host: the executing frame's id and the statement boundary's id,
 * as the module's `rho_debug` custom section spells them, plus the
 * instance's exported memory so a debugger can read the frame's spilled
 * locals out of the shadow block the layout describes. `memory` is
 * undefined on the odd module that exports none.
 */
export interface DebugStepEvent {
  frame: number;
  stmt: number;
  memory: WebAssembly.Memory | undefined;
}

/** What one `run` of a rho program did. See `run` for the field law. */
export interface RhoRunResult {
  /** True when the program completed; false when it failed or never ran. */
  ok: boolean;
  /**
   * The process exit status: `main()`'s return truncated to the low byte on
   * `ok`, 1 on a failed run, undefined only when compilation failed.
   */
  exit?: number;
  /**
   * `main()`'s untruncated return — `number` or `bigint`, undefined for a
   * unit main and for every failure.
   */
  value?: number | bigint;
  /** What the program wrote to stdout (fd 1), in order. */
  stdout: string;
  /** What the program wrote to stderr (fd 2), in order. */
  stderr: string;
  /** The compile's diagnostics (errors when the source does not compile; warnings ride a good one). */
  diagnostics: Diagnostic[];
  /** The compiled module, so a caller that wants the bytes need not recompile. */
  wasm?: Uint8Array;
  /**
   * The live instance, whenever instantiation succeeded — for follow-up
   * export calls and post-mortem memory reads. A failed run's instance is
   * reusable but never pristine (the trap record stays pending).
   */
  instance?: WebAssembly.Instance;
  /**
   * The failure's one-line reason when `ok` is false and the source
   * compiled: no `main`, an uncovered extern import, out of memory, or the
   * checked runtime failure with its `line:col`. Undefined when
   * compilation failed (the diagnostics are the story) and absent on `ok`.
   */
  error?: string;
  /**
   * The debug build's shadow-call-stack trace, composed when a run trapped
   * with frames still in flight: `at <fn> (<file>:<line>:<col>) ← ...`,
   * innermost first, capped at TRACE_STACK_MAX_FRAMES with `... N more`,
   * sites resolved like `error`'s. Undefined on every other run — a release
   * build pushes no entries and a finished run pops them all.
   */
  trace?: string;
}

/** `main()`'s return as the process status: the low byte, exactly as the generated `_start` wrapper hands it to `proc_exit`. */
function runExitStatus(ret: unknown): number {
  if (typeof ret === "number") return ret & 255;
  if (typeof ret === "bigint") return Number(ret & 255n);
  return 0;
}

/** The namespaces `run` binds itself, for the missing-import message. */
function runProvidedNamespaces(oomHook: boolean, clock: boolean, stepHook = false): ReadonlySet<string> {
  const provided = new Set(["wasi_snapshot_preview1"]);
  if (oomHook) provided.add("rho");
  if (clock) provided.add("rho_clock");
  if (stepHook) provided.add("rho_debug");
  return provided;
}

/**
 * The friendly missing-import message when instantiation failed on an
 * uncovered extern: the module's declared function imports outside the
 * namespaces `run` binds itself and not covered by a caller group, the same
 * list `rho run` prints. Undefined when the error is not a missing-import
 * link error (the engine's own message is the honest report then).
 */
function runMissingImports(
  err: unknown,
  wasm: Uint8Array,
  provided: ReadonlySet<string>,
  covered: ReadonlySet<string>,
): string | undefined {
  const text = err instanceof Error ? err.message : String(err);
  if (!/Import #\d+/.test(text)) return undefined;
  let mod: WebAssembly.Module;
  try {
    mod = new WebAssembly.Module(wasm.slice());
  } catch {
    return undefined;
  }
  const needs = WebAssembly.Module.imports(mod)
    .filter(
      (imp) =>
        imp.kind === "function" &&
        !provided.has(imp.module) &&
        !covered.has(`${imp.module}.${imp.name}`),
    )
    .map((imp) => `${imp.module}.${imp.name}`);
  if (needs.length === 0) return undefined;
  return `the module imports host functions (${needs.join(", ")}) the supplied imports object does not cover — pass them through the imports option`;
}

/** The exported memory's typed window, or undefined when the module exports none. */
function runMemory(instance: WebAssembly.Instance): { view: DataView; bytes: Uint8Array } | undefined {
  const memory = instance.exports["memory"];
  if (!(memory instanceof WebAssembly.Memory)) return undefined;
  const buffer = memory.buffer;
  return { view: new DataView(buffer), bytes: new Uint8Array(buffer) };
}

/**
 * The text of the trap record's assert-family payloads: the assertion
 * message read from the module's string pool at the record's pointer.
 * Undefined when the memory is gone or the span lies outside it — a host
 * never reads past the memory's end on a record the module itself wrote.
 */
function runPoolString(instance: WebAssembly.Instance, ptr: number, len: number): string | undefined {
  if (ptr <= 0 || len <= 0) return undefined;
  const mem = runMemory(instance);
  if (mem === undefined || ptr + len > mem.bytes.length) return undefined;
  return new TextDecoder("utf-8", { fatal: false }).decode(mem.bytes.subarray(ptr, ptr + len));
}

/**
 * The Err payload of a Result main's kind-7 record: a rho string OBJECT whose
 * pointer the record carries — length in the header at +12, bytes inline at
 * +20 (the same layout `rho run` reads). Undefined on any out-of-range span.
 */
function runResultErrPayload(instance: WebAssembly.Instance, ptr: number): string | undefined {
  if (ptr <= 0) return undefined;
  const mem = runMemory(instance);
  if (mem === undefined) return undefined;
  const len = mem.view.getUint32(ptr + 12, true);
  if (len <= 0 || ptr + 24 + len > mem.bytes.length) return undefined;
  return new TextDecoder("utf-8", { fatal: false }).decode(mem.bytes.subarray(ptr + 24, ptr + 24 + len));
}

/** One shadow-stack frame a debug build left behind: the calling function's name and the call site's source offset. */
export interface TraceStackFrame {
  /** The CALLER function's UTF-8 name (the frame was executing it), decoded from the static pool. */
  name: string;
  /** The call site's 0-based composite-source offset — the trap record's own resolution law applies. */
  offset: number;
}

/**
 * The shadow call stack a debug build left in linear memory, read after a
 * trap (or after any run): innermost frame first, one entry per call still
 * in flight when the run ended. A release build never writes the cells, and
 * a finished run pops every entry, so an empty module (no memory export, no
 * reservation) and a clean run both read the same: an empty array. The bytes
 * survive the trap the way the trap record's do — linear memory outlives the
 * unwound wasm stack — which is what makes the trace engine-independent by
 * construction.
 */
export function readTraceStack(instance: WebAssembly.Instance): TraceStackFrame[] {
  const mem = runMemory(instance);
  if (mem === undefined) return [];
  const base = mem.view.getUint32(TRACE_STACK_BASE, true);
  const count = mem.view.getUint32(TRACE_STACK_COUNT, true);
  if (base === 0 || count === 0) return [];
  const frames: TraceStackFrame[] = [];
  // Walk top-down (innermost first). A corrupt count (a hostile or broken
  // module) can only cost reads the memory bounds-check refuses below.
  for (let i = count - 1; i >= 0; i--) {
    const entry = base + i * TRACE_ENTRY_BYTES;
    if (entry + TRACE_ENTRY_BYTES > mem.bytes.length) break;
    const ptr = mem.view.getUint32(entry, true);
    const len = mem.view.getUint32(entry + 4, true);
    const offset = mem.view.getUint32(entry + 8, true);
    let name = "";
    if (ptr > 0 && len > 0 && ptr + len <= mem.bytes.length) {
      name = new TextDecoder("utf-8", { fatal: false }).decode(mem.bytes.subarray(ptr, ptr + len));
    }
    frames.push({ name, offset });
  }
  return frames;
}

/**
 * The `at ... ← ...` line a host prints under a trap's own line: the
 * innermost frame as `at <fn> (<location>)`, then one `<fn> (<location>)`
 * per outer frame joined by ` ← `, capped at TRACE_STACK_MAX_FRAMES frames
 * with `... N more` naming the rest. `location` renders one frame's
 * parenthesized site (or returns undefined for a frame with no resolvable
 * location — the frame then renders by its name alone). Undefined when
 * there is nothing to show.
 */
export function formatTraceLine(
  frames: readonly TraceStackFrame[],
  location: (frame: TraceStackFrame) => string | undefined,
): string | undefined {
  if (frames.length === 0) return undefined;
  const shown = frames.slice(0, TRACE_STACK_MAX_FRAMES);
  const rendered = shown.map((frame, i) => {
    const name = frame.name || "?";
    const at = location(frame);
    const body = at === undefined ? name : `${name} (${at})`;
    return i === 0 ? `at ${body}` : body;
  });
  const rest = frames.length - shown.length;
  if (rest > 0) rendered.push(`... ${rest} more`);
  return rendered.join(" ← ");
}

/**
 * The `file:line:col` half of a failure's location, resolved against the
 * composite source the same way compile diagnostics are: the offending
 * offset lands in the module whose base precedes it (one module for a
 * single-file run), and the root file prints under the display path the
 * caller gave. No offset, or one past the source's end — an allocation made
 * inside a shared runtime helper reads that way — no location at all.
 */
function runSiteLabel(
  offset: number,
  composite: string,
  modules: ProjectModuleInfo[] | undefined,
  path: string | undefined,
): string | undefined {
  if (offset <= 0 || offset >= composite.length) return undefined;
  if (modules === undefined) {
    const at = offsetToLineCol(composite, offset);
    return path === undefined ? `${at.line}:${at.col}` : `${path}:${at.line}:${at.col}`;
  }
  const { module, local } = locateDiagnostic(
    { severity: "error", message: "", start: offset, end: offset },
    modules,
  );
  const at = offsetToLineCol(module.source, local.start);
  const label = module.base === 0 ? path : module.path;
  return label === undefined ? `${at.line}:${at.col}` : `${label}:${at.line}:${at.col}`;
}

/**
 * The ` (pages X/Y)` suffix an out-of-memory report carries: X, the pages the
 * run's memory reached when the failure surfaced; Y, the module's declared
 * maximum — or wasm32's 65,536-page ceiling when the build declared none,
 * which is exactly the number the manifest docs warn about (the default
 * maximum is the ceiling, so a program without a `max-pages` runs until it
 * exhausts 4 GiB).
 */
function runPagesSuffix(
  instance: WebAssembly.Instance,
  limits: { initial: number; maximum?: number } | undefined,
): string {
  const memory = instance.exports["memory"];
  const current =
    memory instanceof WebAssembly.Memory ? memory.buffer.byteLength / 65536 : (limits?.initial ?? 1);
  const max = limits?.maximum ?? 65536;
  return ` (pages ${current}/${max})`;
}

/**
 * The one-line reason a completed-instantiation run failed on: the checked
 * trap record's own text (the words `rho run` prints) located against the
 * source, the hook's out of memory — the refused bytes, the allocation site
 * and the pages against the maximum, the same shape the record's branch
 * renders — or the engine's message for a trap the compiler did not
 * instrument. `main`'s own return path never reaches here — `proc_exit`
 * inside the program reads as a completed run, not an error.
 */
function runFailureReason(
  err: unknown,
  instance: WebAssembly.Instance,
  composite: string,
  modules: ProjectModuleInfo[] | undefined,
  path: string | undefined,
  limits: { initial: number; maximum?: number } | undefined,
): string {
  if (err instanceof RhoOOM) {
    // The hook path: the module's allocator called rho.oom(bytes, site), so
    // the error carries what the trap-mode record carries. The site resolves
    // against the source the same way a record offset does.
    const what = err.bytes !== undefined ? `out of memory (${err.bytes} bytes)` : "out of memory";
    const site = err.site !== undefined ? runSiteLabel(err.site, composite, modules, path) : undefined;
    return `${what}${site === undefined ? "" : ` at ${site}`}${runPagesSuffix(instance, limits)}`;
  }
  if (err instanceof WebAssembly.RuntimeError) {
    const mem = runMemory(instance);
    const kind = mem === undefined ? TRAP_KIND_NONE : mem.view.getUint32(TRAP_RECORD_ADDR, true);
    if (kind !== TRAP_KIND_NONE) {
      const index = mem!.view.getInt32(TRAP_RECORD_ADDR + 4, true);
      const length = mem!.view.getUint32(TRAP_RECORD_ADDR + 8, true);
      const offset = mem!.view.getUint32(TRAP_RECORD_ADDR + 12, true);
      let what: string;
      let pages = false; // an out-of-memory report appends the pages it died at
      switch (kind) {
        case TRAP_KIND_INDEX_OOB:
          what = `index ${index} out of bounds (length ${length})`;
          break;
        case TRAP_KIND_OOM:
          what = `out of memory (${index} bytes)`;
          pages = true;
          break;
        case TRAP_KIND_DIV_FAULT:
          what = `integer division fault (divisor ${index})`;
          break;
        case TRAP_KIND_INT_OVERFLOW:
          // A debug build's overflow check on a source-level + - * fired
          // before the wrapped value could carry on: the operands' low 32
          // bits ride the record's index/length words (the division fault's
          // shape), and the site offset resolves to file:line:col below.
          what = "integer overflow";
          break;
                case TRAP_KIND_STACK:
          what = `stack budget exceeded (used ${length} of ${index} bytes)`;
          break;
        case TRAP_KIND_ASSERT: {
          const message = runPoolString(
            instance,
            mem!.view.getUint32(TRAP_RECORD_ADDR + 16, true),
            mem!.view.getUint32(TRAP_RECORD_ADDR + 20, true),
          );
          what = `assertion failed: ${message ?? "<unreadable message>"}`;
          break;
        }
        case TRAP_KIND_OPTION_NONE:
          what = "unwrap on None";
          break;
        case TRAP_KIND_NEG_LEN:
          // A negative constructor count (Array.new(count, fill) / Bytes.new
          // (count, fill)): the length the program computed rides `index`.
          what = `negative length (count ${index})`;
          break;
        case TRAP_KIND_MAP_MUTATED:
          // The fail-fast iteration trap: a `for` over a Map/Set found its
          // table's modification counter past the generation it recorded at
          // entry. `offset` names the LOOP — the iteration check that
          // discovered the change, the same where-the-check-ran law every
          // record kind follows; `index`/`length` the recorded generation
          // and the counter the check read.
          what = "map changed during iteration";
          break;
        case TRAP_KIND_RESULT_ERR: {
          const payload = runResultErrPayload(instance, index);
          what = payload !== undefined ? `main returned Err('${payload}')` : "main returned Err";
          break;
        }
        case TRAP_KIND_EXTERN:
          // The module's zero-check on a rich extern result fired: the host
          // function answered the boundary's allocation-failure report (see
          // wasm/abiwrappers.ts). `offset` names the call site; `index` and
          // `length` stay 0 on this record.
          what = "the extern host function returned no result (null)";
          break;
        case TRAP_KIND_EXTERN_BOUND: {
          // The unbound-call guard of an OPTIONAL extern fired: the slot in
          // the module's exported `rho_optional` table was still null — the
          // host bound none, or no loader ran. `offset` names the call site;
          // the record's message words carry the declaration's own pool
          // literal ("unbound optional extern 'ns.name'"), which the run
          // renderer quotes.
          const message = runPoolString(
            instance,
            mem!.view.getUint32(TRAP_RECORD_ADDR + 16, true),
            mem!.view.getUint32(TRAP_RECORD_ADDR + 20, true),
          );
          what = message ?? "unbound optional extern";
          break;
        }
        case TRAP_KIND_BOUNDARY_SPAN:
          // The boundary span's deterministic trap: a crossing handed the
          // module a pointer and a length whose span runs past linear
          // memory. `index` carries the span's start, `length` the refused
          // byte count, `offset` the boundary declaration the crossing rode.
          what = `invalid boundary span (start ${index >>> 0}, length ${length >>> 0})`;
          break;
        default:
          return err.message;
      }
      const site = runSiteLabel(offset, composite, modules, path);
      const located = site === undefined ? what : `${what} at ${site}`;
      return pages ? `${located}${runPagesSuffix(instance, limits)}` : located;
    }
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * Compile rho source and run its `main()` with the full host in one call.
 * See `RhoRunOptions` and `RhoRunResult` for the option and result laws.
 */
export async function run(source: string, opts?: RhoRunOptions): Promise<RhoRunResult> {
  // A resolved project reports per-module diagnostics and carries the
  // composite source the trap offsets are stamped against; a single file is
  // its own composite.
  const project =
    opts?.resolve !== undefined
      ? compileProject(source, { ...opts, resolve: opts.resolve })
      : undefined;
  const compiled = project !== undefined ? project.result : compile(source, opts);
  const composite = project !== undefined ? project.composite : source;
  const stdoutParts: string[] = [];
  const stderrParts: string[] = [];
  if (!compiled.ok || compiled.wasm === undefined) {
    return { ok: false, stdout: "", stderr: "", diagnostics: compiled.diagnostics };
  }
  const write: WasiWrite = (text, fd) => {
    (fd === 2 ? stderrParts : stdoutParts).push(text);
    opts?.write?.(text, fd);
  };
  // stdin is one chunk then end of input; with none given the program reads
  // an empty input instead of failing to instantiate.
  let stdinServed = false;
  const stdinBytes =
    opts?.stdin === undefined
      ? undefined
      : typeof opts.stdin === "string"
        ? new TextEncoder().encode(opts.stdin)
        : opts.stdin;
  const read = (): Uint8Array | null => {
    if (stdinServed || stdinBytes === undefined) return null;
    stdinServed = true;
    return stdinBytes;
  };
  const oomHook = opts?.build?.oom === "hook";
  const clock = rhoClockGroupFor(compiled.wasm);
  // The instrumented build's step hook: the import binds whenever the
  // module carries step sites (an observer when one was given, a no-op
  // otherwise), under the caller's own groups exactly like the clock's.
  const stepNeeded = compiled.ir?.debugInfo !== undefined;
  const stepObserver = opts?.debug?.step;
  let stepBox: { instance?: WebAssembly.Instance } | undefined;
  const stepGroup = stepNeeded
    ? {
        rho_debug: {
          step: (frame: number, stmt: number): void => {
            if (stepObserver === undefined) return;
            const memoryExport = stepBox?.instance?.exports["memory"];
            stepObserver({
              frame,
              stmt,
              memory: memoryExport instanceof WebAssembly.Memory ? memoryExport : undefined,
            });
          },
        },
      }
    : undefined;
  // The user's groups merge OVER the built-ins, per (module, field) — the
  // wasiImports spread order keeps the WASI shims themselves unoverridable.
  const imports =
    clock === undefined && stepGroup === undefined && opts?.imports === undefined
      ? undefined
      : { ...(clock ?? {}), ...(stepGroup ?? {}), ...opts?.imports };
  const provided = runProvidedNamespaces(oomHook, clock !== undefined, stepGroup !== undefined);
  let instance: WebAssembly.Instance;
  try {
    instance = await instantiateRho(compiled.wasm, write, read, {
      ...(oomHook ? { oomHook: true } : {}),
      ...(imports !== undefined ? { imports } : {}),
      ...(opts?.typedImports !== undefined ? { typedImports: opts.typedImports } : {}),
    });
    if (stepNeeded) stepBox = { instance };
  } catch (err) {
    return {
      ok: false,
      exit: 1,
      stdout: stdoutParts.join(""),
      stderr: stderrParts.join(""),
      diagnostics: compiled.diagnostics,
      wasm: compiled.wasm,
      error:
        runMissingImports(
          err,
          compiled.wasm,
          provided,
          new Set(
            opts?.typedImports !== undefined
              ? typedExternImports(compiled.wasm, opts.typedImports).covered
              : [],
          ),
        ) ?? (err instanceof Error ? err.message : String(err)),
    };
  }
  const main = instance.exports["main"];
  if (typeof main !== "function") {
    return {
      ok: false,
      exit: 1,
      stdout: stdoutParts.join(""),
      stderr: stderrParts.join(""),
      diagnostics: compiled.diagnostics,
      wasm: compiled.wasm,
      instance,
      error: "the module does not define a 'main' function",
    };
  }
  try {
    const ret = (main as () => unknown)();
    return {
      ok: true,
      exit: runExitStatus(ret),
      ...(typeof ret === "number" || typeof ret === "bigint" ? { value: ret } : {}),
      stdout: stdoutParts.join(""),
      stderr: stderrParts.join(""),
      diagnostics: compiled.diagnostics,
      wasm: compiled.wasm,
      instance,
    };
  } catch (err) {
    // The program ended itself through proc_exit (a WASI extern re-declaring
    // the shim's name): a completed run whose status is the relayed code.
    if (err instanceof RhoExit) {
      return {
        ok: true,
        exit: err.code & 255,
        stdout: stdoutParts.join(""),
        stderr: stderrParts.join(""),
        diagnostics: compiled.diagnostics,
        wasm: compiled.wasm,
        instance,
      };
    }
    // The debug build's shadow frames, composed only when the run actually
    // left some: a release module's cells read 0 and a finished run pops
    // everything, so ordinary failures carry no trace field.
    const trace = formatTraceLine(readTraceStack(instance), (frame) =>
      runSiteLabel(frame.offset, composite, project?.modules, opts?.path),
    );
    return {
      ok: false,
      exit: 1,
      stdout: stdoutParts.join(""),
      stderr: stderrParts.join(""),
      diagnostics: compiled.diagnostics,
      wasm: compiled.wasm,
      instance,
      error: runFailureReason(err, instance, composite, project?.modules, opts?.path, readMemoryLimits(compiled.wasm)),
      ...(trace !== undefined ? { trace } : {}),
    };
  }
}

// Re-export pipeline stages and key types
export {
  tokenize,
  scanComments,
  splitInterpolation,
  unescapeStringLiteral,
  unescapeBytesLiteral,
  unescapeCharLiteral,
  rawStringLiteralValue,
  rawStringParts,
} from "./lexer.js";
export type { Token, TokenKind, LexResult, CommentToken, InterpPiece, RawStringLayoutError } from "./lexer.js";
export { parse } from "./parser.js";
// The incremental-lowering cache: a host holds one across rebuilds
// and passes it as `ProjectOptions.reuse`; the lowering stage re-lowers only
// the functions whose lowering inputs moved and replays the rest, verified.
export { FunctionReuseCache, reuseOptionsKey } from "./incremental.js";
export type { ReuseBuildSummary, ReuseFile, ReuseLowerOptions, ReuseStats, ReuseNameTrace } from "./incremental.js";
export type { ParseResult };
export { format, formatResult, formatConstDefault, formatConstArgExpr } from "./format.js";
export type { FormatResult } from "./format.js";
export { pubOverloadMessage } from "./checker.js";
export type { AssocUse, CheckResult, ConstDef, EnumCtorInfo, PatternInfo, RedundantCast, UnwrapOrMatch } from "./checker.js";
export { reviveCheckResult } from "./checker.js";
export { lowerModule } from "./lower.js";
export { eliminateTailRecursion } from "./tailrec.js";
export type { TailRecResult } from "./tailrec.js";
export { inlineFunctions } from "./inline.js";
export type { InlineResult } from "./inline.js";
export { devirtualizeCalls } from "./devirt.js";
export { devirtualizeAcrossCalls } from "./devirt-inter.js";
export { insertRc, verifyRcBalance } from "./rc.js";
export { elideReadOnlyCallRetains, elideReadOnlyParamRetains } from "./rcborrow.js";
export type { RcVerifyResult, RcVerifyDiagnostic } from "./rc.js";
export { emitWasm } from "./wasm/emit.js";
export type { EmitOptions, EmitReport, ReportFunction } from "./wasm/emit.js";
export { instantiateRho, wasiImports, RhoExit, RhoOOM, RhoRefused, RhoAbiMismatch, RhoSimdUnsupported, RhoFeatureUnsupported, RhoFsUnavailable, RhoPollUnavailable, simdSupported, readSharedMemoryImport, readMemoryLimits, trapState, RHO_CLOCK_NAMESPACE, RHO_DEBUG_NAMESPACE, rhoClockImports, rhoClockGroupFor } from "./host.js";
export type { WasiWrite, WasiRead, HostImports, RhoTrapState } from "./host.js";
export { RHO_CANVAS_NAMESPACE, CANVAS_MAX_SIDE, CANVAS_MAX_AREA, SoftwareCanvas, rhoCanvasGroupFor, softwareCanvasMaker, canvasRegionBytes } from "./canvas.js";
export type { CanvasSurface, CanvasSurfaceMaker } from "./canvas.js";
export { RHO_ENV_NAMESPACE, rhoEnvGroupFor, emptyEnvSnapshot } from "./env.js";
export { RHO_PROCESS_NAMESPACE, rhoProcessGroupFor, INTERRUPT_REFUSAL_MESSAGE } from "./process.js";
export type { RhoProcessOptions } from "./process.js";
export type { RhoEnvSnapshot } from "./env.js";
export { RHO_WEBAUDIO_NAMESPACE, AUDIO_MIN_RATE, AUDIO_MAX_RATE, AUDIO_MAX_FRAMES, RENDER_QUANTUM, OfflineAudio, rhoWebAudioGroupFor, offlineAudioMaker, audioRegionBytes, webaudioWorkletProcessorSource } from "./webaudio.js";
export type { AudioEngine, AudioEngineMaker } from "./webaudio.js";
export { RHO_SERIAL_NAMESPACE, SERIAL_MIN_BAUD, PARITY_NONE, PARITY_EVEN, PARITY_ODD, FLOW_NONE, FLOW_HARDWARE, SERIAL_ENOENT, SERIAL_EBUSY, SERIAL_EBADF, SERIAL_EINVAL, SERIAL_EIO, SERIAL_EWOULDBLOCK, SerialReplay, rhoSerialGroupFor, replayDeviceMaker, emptyDeviceMaker, parseSerialTranscript, legalOpenRequest } from "./serial.js";
export type { SerialExchange, SerialTranscript, SerialSettings, SerialDevice, SerialDeviceMaker } from "./serial.js";
export type { MidiExchange, MidiTranscript, MidiDevice, MidiDeviceMaker } from "./midi.js";
export { RHO_WEBCODECS_NAMESPACE, PIXELFORMAT_RGBA, PIXELFORMAT_BGRA, PIXELFORMAT_I420, WC_EBADF, WC_ENOENT, WC_EINVAL, WC_E2BIG, WC_ECANVAS, WC_EKEY, WC_EEOF, WC_EBUSY, rhoWebcodecsGroupFor, replayEncoderMaker, emptyEncoderMaker, parseWebcodecsTranscript, legalFrameLayout, packedLayout, frameLayoutBytes, framePlaneBytes, chromaSize } from "./webcodecs.js";
export type { RecordedChunk, EncoderTranscript, FrameLayout, EncoderTranscriptMaker } from "./webcodecs.js";
export { RHO_WEBGL_NAMESPACE, WEBGL_MAX_SIDE, WEBGL_MAX_AREA, WEBGL_ENOENT, WEBGL_EBUSY, WEBGL_EBADF, WEBGL_EINVAL, WEBGL_EIO, GL_VERTEX_SHADER, GL_FRAGMENT_SHADER, GL_ARRAY_BUFFER, GL_ELEMENT_ARRAY_BUFFER, GL_TEXTURE_2D, GL_FLOAT, GL_UNSIGNED_BYTE, GL_UNSIGNED_SHORT, GL_DEPTH_TEST, GL_BLEND, GL_CULL_FACE, GL_SCISSOR_TEST, GL_COLOR_BUFFER_BIT, GL_DEPTH_BUFFER_BIT, GL_STENCIL_BUFFER_BIT, GL_COLOR_CLEAR_VALUE, GL_VIEWPORT, WebglReplay, rhoWebglGroupFor, replayContextMaker, emptyContextMaker, parseWebglTranscript, legalCreateRequest, webglRegionBytes } from "./webgl.js";
export type { RecordedCall, WebglTranscript, WebglContext, WebglContextMaker } from "./webgl.js";
export { RHO_MIDI_NAMESPACE, MIDI_ENOENT, MIDI_EBADF, MIDI_EINVAL, MIDI_EIO, MIDI_EWOULDBLOCK, MidiReplay, rhoMidiGroupFor, replayDeviceMakerForMidi, emptyMidiDeviceMaker, parseMidiTranscript } from "./midi.js";
export { RHO_WEBGPU_NAMESPACE, WEBGPU_ENOENT, WEBGPU_EBUSY, WEBGPU_EBADF, WEBGPU_ESTATE, WEBGPU_EINVAL, WEBGPU_EIO, WEBGPU_ADAPTER_VENDOR, WEBGPU_ADAPTER_ARCHITECTURE, WEBGPU_ADAPTER_DEVICE, WEBGPU_ADAPTER_DESCRIPTION, WEBGPU_LIMIT_MAX_BUFFER_SIZE, WEBGPU_LIMIT_MAX_STORAGE_BINDING, WEBGPU_LIMIT_MAX_WORKGROUPS, WEBGPU_FEATURE_SHADER_F16, WEBGPU_FEATURE_TIMESTAMP_QUERY, WEBGPU_FEATURE_NAMES, WEBGPU_USAGE_MAP_READ, WEBGPU_USAGE_MAP_WRITE, WEBGPU_USAGE_COPY_SRC, WEBGPU_USAGE_COPY_DST, WEBGPU_USAGE_INDEX, WEBGPU_USAGE_VERTEX, WEBGPU_USAGE_UNIFORM, WEBGPU_USAGE_STORAGE, WEBGPU_USAGE_INDIRECT, WEBGPU_USAGE_QUERY_RESOLVE, WEBGPU_USAGE_TEXTURE_BINDING, WEBGPU_USAGE_STORAGE_BINDING, WEBGPU_USAGE_RENDER_ATTACHMENT, WEBGPU_BUFFER_USAGES, WEBGPU_TEXTURE_USAGES, WEBGPU_MAP_READ, WEBGPU_MAP_WRITE, WEBGPU_TEXEL_BYTES, WEBGPU_MAX_TEXTURE_SIDE, WEBGPU_MAX_TEXTURE_AREA, WEBGPU_BYTES_PER_ROW_ALIGN, WebgpuReplay, rhoWebgpuGroupFor, replayDeviceMakerForWebgpu, emptyWebgpuDeviceMaker, parseWebgpuTranscript, layoutBytes } from "./webgpu.js";
export type { RecordedWebgpuCommand, WebgpuTranscript, WebgpuDevice, WebgpuDeviceMaker } from "./webgpu.js";
export { WASM_FEATURES, isWasmFeatureName, wasmFeatureTier, wasmFeatureProbe, missingWasmFeatures, simdSurfaceEnabled, recordedWasmFeatures } from "./features.js";
export type { VectorizeRemark, VectorizeReport } from "./vec.js";
export { HOST_GROUP_NAMES, WASI_TIERS, isWasiTierName, wasiTierForFunction, WASI_SETTINGS, DEFAULT_WASI_SETTING, isWasiSettingName, wasiSettingAllows, isHostGroupName, hostGroupLabel, BUILD_POLICY_NAMES, ALLOW_LEAKS_POLICY, OVERFLOW_TRAP_POLICY, OPTIONAL_EXTERNS_POLICY, enabledFeatures, DEFAULT_FEATURES, BUILD_TARGETS, DEFAULT_BUILD_TARGET, isBuildTargetName, buildTarget, buildTargetPolicyName, BUILD_TARGET_POLICY_PREFIX, attributeSelects, attributesSelect, firstFailingCfg, statedRequires, cfgVariantSpelling, inferSourceCapabilities, recordedCapabilities, isCapabilityName } from "./capabilities.js";
export type { HostGroupName, BuildPolicyName, WasiTierName, WasiSetting, BuildTargetName } from "./capabilities.js";
export { SIMD_SURFACE_METHOD_NAMES } from "./checker.js";
export type { WasmFeatureName, WasmFeatureTier } from "./features.js";
export { typedExternImports } from "./typedexterns.js";
export { readRhoAbi, RHO_ABI_MAJOR, RHO_ABI_MINOR, ABI_RECORD, ABI_VALUE_KIND_CODES, RHO_SCALAR_TS_TYPES, RHO_RICH_TS_TYPES, RHO_ARRAY_TS_TYPES, rhoValueTsType, boundaryAbiValue, isObjectValue, isArrayValue, isCollectionValue, invokeSlotWidth, INVOKE_AREA_BYTES, fnInvokeLayout } from "./abi.js";
export { doorNameOf, linkImportModule, signatureContentHash, structuralSpelling, fnv1a64Hex, pruneLinkedModule, verifyLinkDoors, registerLinkTypes } from "./link.js";
export type { LinkTypeRegistration } from "./link.js";
export type { RhoAbiLink, RhoAbiLinkDoor, RhoAbiLinkFuncEdges, RhoAbiCoreRequires } from "./abi.js";
export { hostFunctionBridge, bridgeValType } from "./hostbridge.js";
export { OPTIONAL_TABLE_EXPORT } from "./wasm/emit/exportsurface.js";
export type { BridgeValType } from "./hostbridge.js";
export type { RhoAbi, RhoAbiExport, RhoAbiImport, RhoAbiValueType, RhoAbiValueKind, RhoAbiStructField, RhoAbiEnumVariant, RhoAbiObjectKind, RhoAbiArrayKind, RhoAbiCollectionKind } from "./abi.js";
export { generateAbiJson } from "./abijson.js";
export type { AbiJsonOptions, AbiJsonDynamic } from "./abijson.js";
export { DYNAMIC_POOL_BASE, RHO_CORE_MODULE, CORE_GLOBAL_NAMES, CORE_VERSION_EXPORT, CORE_REGISTRY_EXPORT, CORE_TYPE_ID_BASE, CORE_REGISTRY_MAX_ENTRIES, CORE_REGISTRY_ENTRIES_ADDR, CORE_REGISTRY_COUNT_ADDR, RHO_CORE_MAJOR, RHO_CORE_MINOR, coreVersionPair, packedCoreVersion, unpackedCoreVersion } from "./wasm/emit/dynamiccore.js";
export { generateDeclarations, walkDeclarableMethods, tsParamName, TS_IDENTIFIER, TS_RESERVED, rhoTsNames, rhoTsPrefix, jsDocComment } from "./dts.js";
export type { DeclarationResult, DeclarationOptions, DeclarationWalkOptions, DeclaredMethodShape, RhoTsNames } from "./dts.js";
export { generateWit, toWitName, isWitName, WIT_KEYWORDS } from "./wit.js";
export type { WitOptions, WitGeneration } from "./wit.js";
export { injectComponentThunks } from "./componentthunks.js";
export type { ComponentThunkOptions, ComponentInjection } from "./componentthunks.js";
export { planSignature, memLayout, variantLayout, flattenType, discriminantSize, componentRefusal, MAX_FLAT_PARAMS } from "./componentabi.js";
export type { CoreSig, CVal, ComponentRefusal } from "./componentabi.js";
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
export type { Span, LineCol, Severity, Diagnostic, DiagnosticFix, DiagnosticEdit, DiagnosticNote, DiagnosticData, DiagnosticExtra } from "./span.js";
export {
  MISSING_DOC_LINT_CODE,
  MISSING_MODULE_EXAMPLE_LINT_CODE,
  MANUAL_INDEX_LOOP_LINT_CODE,
  REDUNDANT_CAST_LINT_CODE,
  UNWRAP_OR_LINT_CODE,
  lintModule,
  lintVoiceFor,
  missingDocSkeleton,
} from "./lints.js";
export type { LintOptions, LintVoice, LintModuleInput } from "./lints.js";
export {
  DIAGNOSTIC_CODES,
  DIAGNOSTIC_BLOCKS,
  ERRORS_PAGE,
  ERRORS_PAGE_URL,
  errorsAnchor,
  errorsUrl,
  registryEntry,
} from "./diagnostics.js";
export type {
  DiagnosticCodeInfo,
  DiagnosticBlockInfo,
  DiagnosticRepro,
} from "./diagnostics.js";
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
  FnParamSig,
  ParamDefault,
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
  TRAP_ENTRY_LIVE,
  ALLOC_LOG_STATE_ADDR,
  ALLOC_LOG_ENTRY_SIZE,
  TRAP_KIND_NONE,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_OOM,
  TRAP_KIND_DIV_FAULT,
  TRAP_KIND_STACK,
  TRAP_KIND_ASSERT,
  TRAP_KIND_EXTERN,
  TRAP_KIND_EXTERN_BOUND,
  TRAP_KIND_RESULT_ERR,
  TRAP_KIND_OPTION_NONE,
  TRAP_KIND_INT_OVERFLOW,
  TRAP_KIND_NEG_LEN,
  OPTION_NONE_TRAP_MESSAGE,
  TRAP_KIND_MAP_MUTATED,
  MAP_MUTATED_TRAP_MESSAGE,
  TRAP_KIND_BOUNDARY_SPAN,
  TRAP_SOURCE_NAME,
  TRAP_SOURCE_NAME_CAPACITY,
  TRACE_STACK_BASE,
  TRACE_STACK_COUNT,
  TRACE_STACK_CAPACITY,
  TRACE_ENTRY_BYTES,
  TRACE_STACK_MAX_FRAMES,
} from "./ir.js";
export type { IrModule, IrFunc, IrInstr, IrLocal, CoverageInfo, CoverageSite } from "./ir.js";
// builtins-doc.ts is deliberately NOT re-exported into this barrel: the barrel rides every browser bundle of the compiler, and the builtin doc tables are pure data — consumers (lsp analysis, `rho doc`, the api page) import the zero-dependency subpath `@play-rho/compiler/builtins-doc` directly.
// The barrel carries only re-exports with a consumer outside their defining module: `checkModule`, `AssignmentFlow`, `elideBoundsChecks`, `hoistInvariantAccess`, `FORMAT_WIDTH`, `DEFAULT_STACK_BUDGET` and `TRAP_RECORD_SIZE` keep no barrel line — each symbol stays exported from its own module for internal cross-file use, and consumers import it there. The pass-level exports that remain (`lowerModule`, `eliminateTailRecursion`, `inlineFunctions`, `insertRc`, `verifyRcBalance`, `emitWasm`, `emitMinimalModule`, the encoder encodings) are alive: single-pass tests drive them through this public surface.
