/**
 * One document analysis as a self-contained job: the project check, the
 * imported-file diagnostic grouping, and the single-file query analysis,
 * assembled into the exact shape the server's publish path consumes.
 *
 * The module is Node-free: it runs unchanged in the analysis worker thread
 * and inline on the server thread. It never touches the filesystem or the
 * protocol — the import resolution arrives as the caller's `resolve` hook
 * (the worker's snapshot resolver, the inline server's overlay-and-disk
 * resolver), the cancellation decision arrives as the `checkpoint` hook,
 * and everything the worker boundary must survive structured clone is
 * plain data plus the two class instances `reviveAnalysisState` rebuilds.
 */

import {
  checkProject,
  locateDiagnostic,
  scanComments,
  parse,
  check,
  tokenize,
  reviveCheckResult,
  type CheckResult,
  type Diagnostic,
  type ParsedModuleCache,
  type ParsedModuleEntry,
  type ProjectCheck,
  type ProjectOptions,
  type ProjectScope,
} from "@play-rho/compiler";
import {
  createAnalysisDoc,
  diagnosticToLsp,
  isLintDiagnostic,
  type AnalysisCompiler,
  type AnalysisDoc,
  type LspDiagnostic,
  type ProjectTables,
} from "./analysis/index.js";
import type { BlockExpr, Module, Span } from "./analysis/compiler-types.js";

/** The compiler entry points the single-file analysis needs. */
const COMPILER: AnalysisCompiler = { tokenize, check, parse, scanComments };

/** What one analysis run is asked about: the root file and its project facts. */
export interface AnalysisSpec {
  /** The root file's absolute path (null-path documents never reach a job). */
  rootPath: string;
  /** The root text: the open buffer's current text, never the disk's. */
  rootText: string;
  /** The manifest scopes the walk resolves imports against (may be empty). */
  scopes?: ProjectScope[];
  /** The dependency unit names the forgotten-import diagnostic reads. */
  dependencyUnits?: ReadonlyMap<string, readonly string[]>;
  /**
   * The build target the manifest's `[host].target` names — the selection
   * input the `#[cfg(target(…))]` arms read, exactly as the build selects.
   * Absent: the default target (`wasm`), the same default a manifest-less
   * build compiles under.
   */
  target?: string;
  /** The lint targets: the open buffer, exactly like `rho lint` names it. */
  lintAll?: boolean;
  /**
   * The deterministic failure seam: when set, the run fails without running
   * — the exact `{ status: "failed" }` shape a throwing analysis produces,
   * posted by the worker through its real failed path. The degrade laws'
   * tests drive it (the way the checkpoint-hold seam is the deterministic
   * hang), and a host may rehearse its degraded mode with it; production
   * dispatches never set it.
   */
  fault?: "throw";
}

/** The I/O and interruption hooks one run runs with. */
export interface AnalysisIo {
  /** The import resolver: the compiler's own callback shape. */
  resolve: NonNullable<ProjectOptions["resolve"]>;
  /**
   * The serve observer: fires once per import resolution with the file's
   * identity and where its text came from — the caller builds its
   * invalidation snapshot from these. `absent` records a failed candidate
   * so a same-text re-analysis can trust the absence until the file
   * appears; `buffer` records an open-document overlay entry, validated by
   * text; `disk` carries the mtime the text was read at.
   */
  onServe: (path: string, serve: ServedEntry) => void;
  /**
   * The host's parsed-module supply (the compiler's `parsedModules` option):
   * the per-session cache of imported units' parse results. The loader
   * consults it before it parses and records its own fresh parses into it,
   * so a unit whose text has not moved between analyses is re-checked but
   * never re-lexed or re-parsed — the remaining per-keystroke cost after the
   * CheckResult reuse below. The cache lives with the thread that runs the
   * analyses (the worker's own, the inline server's own — never across the
   * worker boundary, whose structured clone would flatten nothing the cache
   * needs but whose objects the other thread could never reach); it is
   * bounded (`createParsedModuleCache`'s capacity law) and the loader
   * validates every entry against the served text, so a stale entry costs a
   * fresh parse, never a wrong one. Absent: every unit parses fresh.
   */
  parsedModules?: ParsedModuleCache;
  /**
   * The cancellation checkpoint: the analysis abandons itself when this
   * throws (a superseding change landed, or the request that awaited this
   * run was cancelled). Called at the phase boundaries — before the project
   * check, between its module loads, before the query analysis — so an
   * abandoned run costs at most one module load past its supersede.
   */
  checkpoint: () => void;
}

/** Where one served file's text came from, as the snapshot validates it. */
export type ServedEntry =
  | { kind: "disk"; mtimeMs: number }
  | { kind: "buffer" }
  | { kind: "absent" };

/** One imported file's diagnostics, in that file's own coordinates. */
export interface ImportedGroup {
  /** The module's absolute path; the caller maps it to a URI. */
  path: string;
  diagnostics: LspDiagnostic[];
}

/** A completed run: everything the publish path needs, transfer-ready. */
export interface AnalysisJobOk {
  status: "ok";
  /** The root file's publish: its own findings, the import-line remaps, the lints. */
  published: Diagnostic[];
  /** The imported files' own diagnostics, per file. */
  importedGroups: ImportedGroup[];
  /** The query state: tokens, AST, checker tables (classes revived on arrival). */
  state: AnalysisDoc;
  /**
   * True when the project check threw and the publish fell back to the
   * single-file analysis: the run publishes (the fallback's view) but the
   * caller memoizes nothing — the fresh path reruns a throwing check until
   * the compiler stops throwing.
   */
  projectCheckThrew: boolean;
}

/** The compiler threw inside the run: nothing is memoized, nothing publishes. */
export interface AnalysisJobFailed {
  status: "failed";
}

export type AnalysisJobResult = AnalysisJobOk | AnalysisJobFailed;

/**
 * Run one document analysis: the multi-file project check (its imports
 * through `io.resolve`), the imported diagnostics split into the root's
 * publish and the per-file groups, and the query analysis. The assembly is
 * the server's publish law, extracted whole — the inline path and the
 * worker path run this same function, so one behavior has one home.
 */
export function runAnalysis(spec: AnalysisSpec, io: AnalysisIo): AnalysisJobResult {
  try {
    io.checkpoint();
    if (spec.fault === "throw") {
      // The fault seam: the infrastructure-failure shape, exactly as a
      // throwing analysis lands — nothing computed, nothing published,
      // nothing memoized by the caller.
      return { status: "failed" };
    }
    let published: Diagnostic[] = [];
    let importedGroups: ImportedGroup[] = [];
    let project: ProjectTables | undefined;
    let projectCheckThrew = false;
    // The project check, held past the try when it ran: the query analysis
    // below reuses its result instead of re-running the same load, and the
    // project tables are cut from it. The check result the queries ride is
    // the slimmed one (see `slimCheckResultForQueries`), so neither the
    // document state nor a worker post ever carries the lowerer-only tables.
    let projectCheck: ProjectCheck | undefined;
    let queryCheck: CheckResult | undefined;

    try {
      projectCheck = checkProject(spec.rootText, {
        path: spec.rootPath,
        resolve: io.resolve,
        ...(spec.scopes !== undefined && spec.scopes.length > 0 ? { scopes: spec.scopes } : {}),
        ...(spec.dependencyUnits !== undefined && spec.dependencyUnits.size > 0
          ? { dependencyUnits: spec.dependencyUnits }
          : {}),
        ...(spec.target !== undefined ? { build: { target: spec.target } } : {}),
        // The parsed-module supply: unchanged imports enter the check
        // pre-parsed (validated against the served text by the loader), and
        // the check's own fresh parses of moved units refill the cache.
        ...(io.parsedModules !== undefined ? { parsedModules: io.parsedModules } : {}),
        // The open buffer is the lint target here too, matching the
        // single-file analysis below: the documentation and style lints
        // publish with the checker's own diagnostics.
        lints: { targets: [spec.rootPath] },
      });
      queryCheck = slimCheckResultForQueries(projectCheck.check);
      published = projectCheck.diagnostics.filter(
        (d) => d.file === undefined || d.file === spec.rootPath,
      );
      const imported = projectCheck.diagnostics.filter(
        (d) => d.file !== undefined && d.file !== spec.rootPath,
      );
      // Per-imported-file groups, in the owning module's own coordinates:
      // locateDiagnostic maps the composite span back into the module's
      // file, and the group publishes under that file's own URI (the caller
      // maps `path` to it).
      const importedByPath = new Map<string, LspDiagnostic[]>();
      for (const d of imported) {
        const { module, local } = locateDiagnostic(d, projectCheck.modules);
        if (module.rootImportSpan !== undefined) {
          // The remap moves the span to the root's import line, so the note
          // spans (module-local offsets) cannot travel — the notes
          // stay on the module file's own grouped diagnostic below. The
          // span-free voice does travel: the help footer, the structured
          // did-you-mean and the quick-fix payload.
          const remapped: Diagnostic = {
            severity: d.severity,
            message: `${module.path}: ${d.message}`,
            start: module.rootImportSpan.start,
            end: module.rootImportSpan.end,
          };
          if (d.code !== undefined) remapped.code = d.code;
          if (d.help !== undefined) remapped.help = d.help;
          if (d.suggestion !== undefined) remapped.suggestion = d.suggestion;
          if (d.data !== undefined) remapped.data = d.data;
          published.push(remapped);
        }
        if (module === projectCheck.modules[0]) continue;
        const group = importedByPath.get(module.path);
        if (group !== undefined) {
          group.push(diagnosticToLsp(module.source, local));
        } else {
          importedByPath.set(module.path, [diagnosticToLsp(module.source, local)]);
        }
      }
      importedGroups = [...importedByPath].map(([path, diagnostics]) => ({
        path,
        diagnostics: diagnostics.sort(
          (a, b) =>
            a.range.start.line - b.range.start.line ||
            a.range.start.character - b.range.start.character,
        ),
      }));
      project = {
        modules: projectCheck.modules,
        functions: queryCheck.functions,
        overloads: queryCheck.overloads,
        consts: queryCheck.consts,
        ctx: queryCheck.ctx,
      };
    } catch {
      // A check that threw is not memoized: the fresh path reruns it until
      // the compiler stops throwing. The query analysis below still runs —
      // the single-file fallback fills the publish from its diagnostics.
      published = [];
      importedGroups = [];
      project = undefined;
      projectCheckThrew = true;
    }

    io.checkpoint();

    // The single-file analysis keeps powering hover, go-to-definition,
    // completion and document symbols — through the same import resolution
    // the project check ran, so a resolved document's tables carry the
    // merged program's types. Its "imports are a single file" rejection is
    // never published; the project check decides.
    //
    // When the project check ran, its result IS the analysis the call below
    // would recompute: the same loader over the same served text, the same
    // lint voice (`{ targets }` on both sides — the all-files voice, which
    // the project check never runs, falls through to the standalone call),
    // and the build target riding the project check's own selection, which
    // the standalone call never spelled. Handing the held result in skips
    // the second full load — the loader's re-parse of every unit and the
    // checker's whole second pass — so a keystroke pays the project check
    // once, not twice, and the doc's tables and the project tables are one
    // graph instead of two equal copies. A thrown check still falls
    // through: the standalone call is the single-file fallback whose
    // diagnostics the publish path reads, and its own catch keeps the
    // parse-only shape.
    const reuseProjectCheck = queryCheck !== undefined && spec.lintAll !== true;
    const state = createAnalysisDoc(COMPILER, spec.rootText, {
      path: spec.rootPath,
      resolve: io.resolve,
      ...(spec.scopes !== undefined && spec.scopes.length > 0 ? { scopes: spec.scopes } : {}),
      ...(spec.dependencyUnits !== undefined && spec.dependencyUnits.size > 0
        ? { dependencyUnits: spec.dependencyUnits }
        : {}),
      // The supply rides the standalone call too: the reuse path below
      // assembles from the project check and loads nothing, but a thrown
      // check falls through to this call — its own load then feeds on the
      // same cache the failed check filled, instead of re-parsing every
      // unchanged import the project check had already parsed once.
      ...(io.parsedModules !== undefined && !reuseProjectCheck
        ? { parsedModules: io.parsedModules }
        : {}),
      lints: spec.lintAll === true ? { all: true } : { targets: [spec.rootPath] },
      ...(reuseProjectCheck && queryCheck !== undefined ? { analysis: queryCheck } : {}),
    });
    // The reuse path assembles from the slimmed project check, so the
    // generator-only tables never enter the document state. The standalone
    // fallback's own check is slimmed here the same way: without it its
    // full result — the lowerer-only tables and the compiler's
    // thread-uncopyable `isRangeType` predicate closure — rides the state,
    // and in worker mode the job's post dies with a DataCloneError the
    // thread does not survive.
    const analyzed: AnalysisDoc =
      state.analysis !== undefined
        ? { ...state, analysis: slimCheckResultForQueries(state.analysis) }
        : state;

    // The language server's own lints (W0014 camelCase, W0015 discarded
    // results, W0016 float equality, W0017 direct reference cycles) are the
    // server's warning voice, computed over the open document's source
    // inside `createAnalysisDoc` — the checker's diagnostics above carry
    // none of them. Every publish joins the lints' warnings (they are
    // always this file's own) onto the phase's diagnostics; the
    // single-file fallback's list already holds them, so it is stripped
    // there first and joined back once below. A resolved analysis walks the
    // merged module, so both filters keep only diagnostics whose span is
    // inside the open file's text — an imported file's own findings publish
    // on their import line from the project check's mapping, never as
    // phantom positions here.
    const ownText = (d: Diagnostic): boolean =>
      d.start < spec.rootText.length && d.end <= spec.rootText.length;
    if (published.length === 0 && project === undefined) {
      published = state.diagnostics.filter((d) => !isLintDiagnostic(d.code) && ownText(d));
    }
    published = [
      ...published,
      ...state.diagnostics.filter((d) => isLintDiagnostic(d.code) && ownText(d)),
    ];

    const finalState: AnalysisDoc =
      project !== undefined ? { ...analyzed, project } : analyzed;
    return {
      status: "ok",
      published,
      importedGroups,
      state: pruneStateForQueries(finalState, spec.rootText.length),
      projectCheckThrew,
    };
  } catch (err) {
    // A checkpoint abort carries its own marker and is not a failure — the
    // caller dropped this run on purpose. Anything else is the failed shape.
    if (err instanceof AnalysisAborted) {
      throw err;
    }
    return { status: "failed" };
  }
}

/** Thrown by a checkpoint when the run is to be abandoned. Never escapes
 * `runAnalysis` to a caller that did not ask for it — the runner sees it
 * through `AnalysisAborted` rethrow. */
export class AnalysisAborted extends Error {
  constructor() {
    super("analysis aborted at a checkpoint");
    this.name = "AnalysisAborted";
  }
}

/**
 * The check-result fields no query reads. The compiler's tables serve two
 * consumers — the editor queries and the code generator — and the fields
 * below exist only for the generator (lowering records: resolved calls,
 * casts, frames, widening decisions). A document state holds its tables for
 * the server's whole query life and, in worker mode, carries them across
 * the thread boundary per keystroke, so the generator-only fields never
 * enter either: the slim result keeps the query surface (name-keyed tables,
 * node-keyed resolutions, the flow and context records the hover,
 * completion, references, rename and highlight walks read) and drops the
 * rest. Every dropped field is dead weight by construction — the analysis
 * modules read none of them — and the compiler's own interfaces are
 * untouched.
 */
const QUERY_UNREAD_CHECK_FIELDS: readonly string[] = [
  "fnOrder",
  "constUses",
  "loopValueTypes",
  "isRangeType",
  "externClasses",
  "handleCalls",
  "handlePropReads",
  "handlePropWrites",
  "viewCreations",
  "indexSites",
  "userIndexCalls",
  "userIndexAssignCalls",
  "castCalls",
  "dynamicAsCasts",
  "labelTargets",
  "forIndexNames",
  "tryInfos",
  "closureSites",
  "fnValues",
  "boxedLocals",
  "asyncFrames",
  "futureStructs",
  "legalAwaits",
  "awaitInfos",
  "dynUpcasts",
  "dynReboxes",
  "collectionEqs",
  "collectionCmps",
  "showCalls",
  "keyHelpers",
  "mainErrShow",
  "defaultArgs",
  "widenings",
  "redundantCasts",
  "unwrapOrMatches",
];

/**
 * `check` with the lowering-only tables removed (see the field list above).
 * The surviving table references are shared, not copied — the slimming
 * costs one object spread and never duplicates a map.
 */
export function slimCheckResultForQueries(check: CheckResult): CheckResult {
  const slim: Record<string, unknown> = { ...check };
  for (const field of QUERY_UNREAD_CHECK_FIELDS) delete slim[field];
  return slim as unknown as CheckResult;
}

// ---------------------------------------------------------------------------
// The query-surface prune, round two: imported bodies and foreign table
// entries leave the retained state.
// ---------------------------------------------------------------------------

/**
 * The check-result fields the prune never rebuilds. Two families live here:
 * the name-keyed tables (`functions`, `fnDecls`, `consts`, `overloads` and
 * the four default-impl sets) hold the header-shaped records the signature,
 * hover, completion and go-to-definition surfaces render from — their keys
 * are strings, so the span law cannot select within them and nothing in
 * them is dead weight; and the fields below the tables (`module`, `ctx`,
 * `flow`, `diagnostics`) are either the graph itself, the one context the
 * queries share, or too small to be worth a walk. Everything else the slim
 * result carries whose keys (or elements) are AST nodes gets the foreign
 * cut.
 */
const PRUNE_KEEP_CHECK_FIELDS: ReadonlySet<string> = new Set([
  "ok",
  "diagnostics",
  "module",
  "ctx",
  "flow",
  "functions",
  "fnDecls",
  "consts",
  "overloads",
  "showDefaults",
  "eqDefaults",
  "cmpDefaults",
  "cloneDefaults",
]);

/**
 * True when `span` sits past the root text's end — the composite-span law's
 * exact foreign test. The project loader clones every imported unit into the
 * run at a base of (previous base + that unit's text length + 1), so the
 * first import's nodes start one past the root text's end and every later
 * unit's start further; root-file nodes always carry spans inside the root
 * text. A span starting at or past `rootTextLength` is therefore an imported
 * node, deterministically, for every node of every merged program.
 */
function isForeignSpan(span: Span | undefined, rootTextLength: number): boolean {
  return span !== undefined && span.start >= rootTextLength;
}

/**
 * True when `key` is an AST node carrying a foreign span — the generic test
 * that separates the node-keyed tables from every other field a check
 * result carries. A non-node key (a string, a number) has no span and never
 * selects as foreign, so the walk is safe over any field it meets.
 */
function isForeignTableKey(key: unknown, rootTextLength: number): boolean {
  const span = (key as { span?: Span } | null | undefined)?.span;
  return isForeignSpan(span, rootTextLength);
}

/**
 * One imported declaration's body, replaced by the empty block that keeps
 * its span. The cut is what the queries' license buys: every body read in
 * the analysis modules is offset-gated by the composite-span law (a
 * cursor-anchored walk descends only when the cursor is inside the span,
 * and the cursor is always inside the root text), so no query ever descends
 * into an imported body — the mass below the header is dead weight in the
 * retained state, ~76% of it per the retention audit. The empty block (not
 * `undefined`) keeps the AST's declared shape: a hypothetical reader sees
 * an empty body, never a missing one. `ConstDecl.init` keeps its literal —
 * the checker's const-initializer law caps every initializer at one scalar
 * literal node, so there is no mass to cut and no honest empty shape to
 * fabricate into the required field.
 */
function prunedBody(body: BlockExpr): BlockExpr {
  const empty: BlockExpr = { ...body, stmts: [] };
  delete empty.tail;
  return empty;
}

/** The body cut over one module's top-level items: fns, trait defaults,
 * impl and ext methods — everything the merged program carries as a body. */
function pruneModuleBodies(module: Module, rootTextLength: number): number {
  let cut = 0;
  for (const item of module.items) {
    if (item.kind === "FnDecl") {
      if (isForeignSpan(item.span, rootTextLength)) {
        item.body = prunedBody(item.body);
        cut++;
      }
    } else if (item.kind === "TraitDecl") {
      for (const method of item.methods) {
        if (method.body !== undefined && isForeignSpan(method.span, rootTextLength)) {
          method.body = prunedBody(method.body);
          cut++;
        }
      }
    } else if (item.kind === "ImplDecl" || item.kind === "ExtDecl") {
      for (const method of item.methods) {
        if (isForeignSpan(method.span, rootTextLength)) {
          method.body = prunedBody(method.body);
          cut++;
        }
      }
    }
  }
  return cut;
}

/**
 * The retained state cut to what the queries can observe: imported function
 * bodies leave the merged AST (and every per-module view of it), and every
 * node-keyed table entry whose key sits past the root text's end leaves the
 * check result. One deterministic cut per analysis, run at the end of
 * `runAnalysis` — after the publish assembly, before the state is stored or
 * posted — so the document store, the analysis memo and the worker wire all
 * ride the same pruned graph.
 *
 * What the cut must never touch, and why it cannot:
 *
 * - The parsed-module supplies (the inline server's and the worker's) hold
 *   each imported unit's PRISTINE parse. The loader consumes a supply entry
 *   only as a pristine object and clones it into the run (`shiftSpans` — a
 *   structural copy per `project.ts`), and a fresh root parse is never
 *   recorded to the supply at all, so every node this walk mutates is the
 *   run's own object. The cut is one more downstream mutation of the class
 *   the merge's own name rewrites already perform — no cache sees it.
 * - The name-keyed tables stay whole (see `PRUNE_KEEP_CHECK_FIELDS`): their
 *   values are the header-only declarations and signatures the query
 *   surfaces render from, and `fnDecls`' values are the same header nodes
 *   the body cut already slimmed.
 * - The maps are REBUILT, never filtered in place: the slim result shares
 *   its table references with the project check's own result, and the
 *   original tables die with that local — nothing else holds them, so the
 *   rebuild releases the foreign entries (the mass) without writing through
 *   to any object another consumer could read.
 *
 * Observable answers are preserved by the same law that licenses the cut:
 * the surfaces that render imported symbols read the kept headers, the
 * cursor-anchored walks never match a foreign span, and the project-wide
 * walks (references, rename, call hierarchy's reverse half) run their own
 * fresh candidate checks, which are full unpruned graphs.
 */
export function pruneStateForQueries(state: AnalysisDoc, rootTextLength: number): AnalysisDoc {
  if (rootTextLength <= 0) return state;
  pruneModuleBodies(state.module, rootTextLength);
  const project = state.project;
  if (project !== undefined) {
    // The per-module ASTs are (near-entirely) the same objects the merged
    // module carries — the walk is idempotent, so covering both views costs
    // one pass over already-cut items and keeps the law independent of the
    // merge's sharing shape.
    for (const module of project.modules) pruneModuleBodies(module.ast, rootTextLength);
  }
  const analysis = state.analysis as unknown as Record<string, unknown> | undefined;
  if (analysis !== undefined) {
    for (const field of Object.keys(analysis)) {
      if (PRUNE_KEEP_CHECK_FIELDS.has(field)) continue;
      const value = analysis[field];
      if (value instanceof Map) {
        let hasForeign = false;
        for (const key of value.keys()) {
          if (isForeignTableKey(key, rootTextLength)) {
            hasForeign = true;
            break;
          }
        }
        if (hasForeign) {
          const kept = new Map();
          for (const [key, entry] of value) {
            if (!isForeignTableKey(key, rootTextLength)) kept.set(key, entry);
          }
          analysis[field] = kept;
        }
      } else if (value instanceof Set) {
        let hasForeign = false;
        for (const entry of value) {
          if (isForeignTableKey(entry, rootTextLength)) {
            hasForeign = true;
            break;
          }
        }
        if (hasForeign) {
          analysis[field] = new Set(
            [...value].filter((entry) => !isForeignTableKey(entry, rootTextLength)),
          );
        }
      } else if (Array.isArray(value)) {
        // The span-bearing record arrays (the associated-member uses): one
        // entry per site, the site's span the identity a references/rename
        // answer reads — foreign sites are occurrences in imported bodies,
        // which no cursor in the root text can reach.
        if (value.some((entry) => isForeignTableKey(entry, rootTextLength))) {
          analysis[field] = value.filter((entry) => !isForeignTableKey(entry, rootTextLength));
        }
      }
    }
  }
  return state;
}

/**
 * Rebuild the two class instances a structured clone flattens after the
 * state crossed the worker boundary: the checker context and the
 * definite-assignment table. The clone preserves cross-references (the
 * project tables' context IS the analysis' context), so reviving the
 * analysis' tables once and re-pointing the project tables at them keeps
 * the graph's identity intact.
 */
export function reviveAnalysisState(state: AnalysisDoc): AnalysisDoc {
  if (state.analysis === undefined) return state;
  const revived: CheckResult = reviveCheckResult(state.analysis);
  state.analysis = revived;
  if (state.project !== undefined) {
    state.project.ctx = revived.ctx;
  }
  return state;
}

/**
 * The parsed-module supply's capacity: the same bound every session cache
 * here carries (the project file text cache, the directory listings, the
 * analysis memo) — a big project's whole import closure fits many times
 * over, and a hostile session evicts by insertion order instead of growing
 * without one.
 */
export const PARSED_MODULE_CACHE_CAPACITY = 256;

/**
 * The bounded parsed-module cache the two analysis runners hold: one entry
 * per display path (a re-parsed unit overwrites its own entry), insertion
 * order evicting past the capacity — the same law the server's other caps
 * spell. The entries are the loader's own objects, stored verbatim and
 * never mutated (the loader hands a fresh parse over on exactly that law,
 * and every consumed AST enters a run as a structural copy). `size` is the
 * tests' and ops' observability over the bound; the compiler's
 * `ParsedModuleCache` interface needs only the two verbs, so the extra
 * member rides harmlessly.
 */
export function createParsedModuleCache(
  capacity: number = PARSED_MODULE_CACHE_CAPACITY,
): ParsedModuleCache & { readonly size: number } {
  const entries = new Map<string, ParsedModuleEntry>();
  return {
    get(path: string): ParsedModuleEntry | undefined {
      return entries.get(path);
    },
    put(path: string, entry: ParsedModuleEntry): void {
      // Re-inserting moves the path to the end of the eviction order: the
      // entry a keystroke just refreshed is the one still wanted.
      entries.delete(path);
      entries.set(path, entry);
      while (entries.size > capacity) {
        const oldest = entries.keys().next();
        if (oldest.done) break;
        entries.delete(oldest.value);
      }
    },
    get size(): number {
      return entries.size;
    },
  };
}
