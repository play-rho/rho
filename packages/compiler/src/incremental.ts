/**
 * Function-level incremental lowering: the reuse layer `lowerModule` consults
 * when the host hands a `FunctionReuseCache` in (`ProjectOptions.reuse`).
 *
 * The whole-compile cache (the hosts' `.rho-cache/`, `cache.ts` in the CLI)
 * answers a build whose inputs did not change at all. This layer answers the
 * case one step down: the build that DID change — a watch-mode rebuild after
 * one function's edit — still parses and checks the whole program (the
 * checker is a whole-program pass: monomorphization, trait resolution and the
 * merged namespace see every file), but the LOWERING stage re-lowers only the
 * functions whose lowering inputs moved, and replays every other function's
 * recorded lowering from this in-process cache.
 *
 * The law the layer lives by: **an incremental module must be byte-identical
 * to a from-scratch compile of the same sources** — pinned by a test that
 * compiles the same edited program both ways and compares the wasm bytes. A
 * stale hit is the worst bug here, so the layer is verify-then-use end to
 * end:
 *
 * - **Fingerprints.** Before reuse, each function's lowering inputs are
 *   hashed: the lowering options, the checked declaration AST (canonical,
 *   span-free), its signature, the checker's resolved view of the body (every
 *   `typeOf` entry and every resolution-map entry whose key sits in the
 *   body — method calls, generic instantiations, operator/cast overloads,
 *   closure captures, upcasts, default-argument clones, …), the function's
 *   own local start offset in its file (an edit above it in the same file
 *   moves every line/col-shaped input), and — recursively — the fingerprints
 *   of every resolved callee. The recursion is what makes an edit to one
 *   function re-emit that function AND ITS CALLERS: a caller's fingerprint
 *   names its callees' fingerprints, so any change under a call edge moves
 *   the caller. Identity-order numbers (`typeId`, extern `ordinal`) and
 *   spans are normalized out, so two compiles of the same program spell the
 *   same fingerprint regardless of what interned where between them.
 *
 * - **Deltas and replay.** A recorded function carries its lowered `IrFunc`
 *   plus the module-state delta its lowering produced: the string-pool
 *   strings its lowering interned (per call, in order), the funcref-table
 *   entries, the slot-map claims (fn-ref, method-value, variant-ctor, dyn
 *   vtable), the hoisted thunks, the pending-const mentions, the coverage
 *   sites, the closure sites it claimed (their hoisted bodies recorded
 *   beside them), and the state markers the lowering left (a rolling digest
 *   over the pool's internment sequence, the pool byte length, the table
 *   length, the closure counter). A replay re-applies the delta at the
 *   function's `fnOrder` position. Because every unit is either fresh
 *   (deterministic given the same inputs and prior state) or a replay of a
 *   unit whose fingerprint proves its inputs unchanged, the module state
 *   evolves exactly as a full recompile's would — the same pool layout, the
 *   same funcref numbering, the same closure names.
 *
 * - **Verification and rollback.** Each replay checks the recorded state
 *   markers against the running lowerer. Any mismatch — the prior state
 *   diverged from the compile that recorded the entry (an earlier function
 *   gained or lost a literal, a table claim moved) — rolls the replay's
 *   partial effects back and lowers the function fresh. Fresh lowering never
 *   consults the cache, so the fallback is always sound.
 *
 * - **Span rebasing.** A reused body's source spans sit in the composite
 *   coordinates of the compile that recorded it. Each unit records its
 *   owning file's composite base; on reuse the body's spans (and its
 *   coverage sites, and its recorded closure ASTs) shift by the base delta,
 *   so diagnostics, source maps and the Result-main epilogue read current
 *   line/col data.
 *
 * The cache is deliberately in-process only: it holds live IR objects and
 * recorded-compile AST references, and it serves one build process's rebuild
 * loop (the CLI's watch mode, a dev server's incremental rebuilds). Nothing
 * persists to `.rho-cache/`; a fresh process starts cold. Instrumented builds
 * (`build.debug === "full"`) never reuse — their lowering threads
 * module-global frame layouts through every body — and a cache whose options
 * key moved (any lowering flag changed) drops every entry.
 */

import type { CheckResult } from "./checker.js";
import { sha256Hex } from "./sha256.js";
import type { PendingClosure } from "./lower/shared.js";
import type { Lowerer } from "./lower/core.js";
import type { IrFunc } from "./ir.js";

/**
 * The incremental layer's debug trace knob (`RHO_INCREMENTAL_DEBUG`), read
 * through a guarded `globalThis` property: the compiler rides the site's
 * browser bundle, where no `process` global exists and a bare reference
 * would kill the bundle's load — the same realm law the shared-memory
 * decode checks live by. A Node host's environment answers unchanged.
 */
export function incrementalDebugLevel(): string {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return proc?.env?.RHO_INCREMENTAL_DEBUG ?? "";
}

/** One loaded file of the compile: its display path, composite base and text. */
export interface ReuseFile {
  path: string;
  base: number;
  source: string;
}

/** The lowering-input options a fingerprint binds (every flag lowerModule reads). */
export interface ReuseLowerOptions {
  debug?: boolean | "full";
  coverage?: boolean;
  overflow?: "wrap" | "trap";
  sourcemap?: boolean;
  poolBase?: number;
  strengthDivRem?: boolean;
}

/** Per-compile reuse counters: the pins read them, the CLI ignores them. */
export interface ReuseStats {
  /** Top-level functions the compile lowered fresh. */
  lowered: number;
  /** Top-level functions served from the cache (delta replayed, no lowering). */
  reused: number;
  /** Replays whose state verification failed and fell back to fresh lowering. */
  fellBack: number;
  /** Hoisted closure bodies lowered fresh / replayed, the same two counts. */
  closuresLowered: number;
  closuresReused: number;
}

/** The names a compile lowered or reused, collected when the host asks. */
export interface ReuseNameTrace {
  lowered: string[];
  reused: string[];
}

/* ------------------------------------------------------------------ *
 * Canonical hashing
 * ------------------------------------------------------------------ */

/**
 * A `{ start, end }` pair of numbers is a source span everywhere in the
 * compiler's data — the one shape the canonical hash must skip. Nothing else
 * carries exactly those two numeric keys.
 */
function isSpanObject(value: object): boolean {
  const keys = Object.keys(value);
  if (keys.length !== 2) return false;
  const a = (value as Record<string, unknown>).start;
  const b = (value as Record<string, unknown>).end;
  return keys.includes("start") && keys.includes("end") && typeof a === "number" && typeof b === "number";
}

/** Object keys the canonical hash normalizes away: internment-order identity. */
const VOLATILE_KEYS = new Set(["typeId", "ordinal"]);

const MAX_CANONICAL_DEPTH = 80;

/**
 * Canonical, deterministic serialization for fingerprinting: object keys
 * sorted, spans skipped, volatile identity numbers skipped, cycles guarded,
 * Maps and Sets folded in iteration order. Two compiles of the same program
 * spell the same string for the same logical input regardless of what
 * interned where between them.
 */
function canonical(value: unknown, out: string[], seen: Set<object>, depth: number): void {
  if (depth > MAX_CANONICAL_DEPTH) {
    out.push("~depth");
    return;
  }
  if (value === null) {
    out.push("null");
    return;
  }
  switch (typeof value) {
    case "undefined":
      out.push("undefined");
      return;
    case "number":
    case "boolean":
    case "string":
    case "bigint":
      out.push(`${typeof value}:${String(value)}`);
      return;
    case "function":
      out.push("~fn");
      return;
    case "object":
      break;
    default:
      out.push(`~${typeof value}`);
      return;
  }
  const obj = value as object;
  if (seen.has(obj)) {
    out.push("~cycle");
    return;
  }
  if (Array.isArray(obj)) {
    seen.add(obj);
    out.push("[");
    for (const item of obj) canonical(item, out, seen, depth + 1);
    out.push("]");
    seen.delete(obj);
    return;
  }
  if (obj instanceof Set) {
    seen.add(obj);
    out.push("set(");
    for (const item of obj) canonical(item, out, seen, depth + 1);
    out.push(")");
    seen.delete(obj);
    return;
  }
  if (obj instanceof Map) {
    seen.add(obj);
    out.push("map{");
    for (const [k, v] of obj) {
      canonical(k, out, seen, depth + 1);
      out.push("=>");
      canonical(v, out, seen, depth + 1);
    }
    out.push("}");
    seen.delete(obj);
    return;
  }
  if (isSpanObject(obj)) return; // spans are coordinates, not content
  seen.add(obj);
  const entries = Object.entries(obj as Record<string, unknown>)
    .filter(([key, v]) => v !== undefined && !VOLATILE_KEYS.has(key) && typeof v !== "function")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  out.push("{");
  for (const [key, v] of entries) {
    out.push(`${key}:`);
    canonical(v, out, seen, depth + 1);
  }
  out.push("}");
  seen.delete(obj);
}

function canonicalOf(value: unknown): string {
  const out: string[] = [];
  canonical(value, out, new Set(), 0);
  return out.join("");
}

/* ------------------------------------------------------------------ *
 * Per-compile resolution index
 * ------------------------------------------------------------------ */

/**
 * Every CheckResult map whose keys are AST nodes the lowering reads, with the
 * value shape each fingerprint needs. `fnName` values are resolved mangled
 * callee names — their fingerprints ride the referencing function's
 * fingerprint (that is the caller-invalidation edge). `node` values are
 * synthesized AST the walk must descend into (the user-index `get`/`set`
 * calls, the cloned default-argument expressions). Everything else hashes
 * canonically — the checker's resolved answer at the site, which is exactly
 * what the lowering consumes.
 */
interface NodeMapSpec {
  // biome-ignore lint/suspicious/noExplicitAny: the checker's node-keyed maps share only their key discipline
  map: Map<any, any> | Set<any>;
  kind: "hash" | "fnName" | "fnInfo" | "node" | "mut";
}

function nodeMapSpecs(check: CheckResult): NodeMapSpec[] {
  return [
    { map: check.typeOf, kind: "hash" },
    { map: check.constUses, kind: "hash" },
    { map: check.localTypes, kind: "hash" },
    { map: check.forVarTypes, kind: "hash" },
    { map: check.forZipTypes, kind: "hash" },
    { map: check.loopValueTypes, kind: "hash" },
    { map: check.enumCtors, kind: "hash" },
    { map: check.patternInfo, kind: "hash" },
    { map: check.methodCalls, kind: "fnName" },
    { map: check.genericCalls, kind: "fnName" },
    { map: check.operatorCalls, kind: "fnName" },
    { map: check.castCalls, kind: "fnName" },
    { map: check.compoundAssignCalls, kind: "fnName" },
    { map: check.overloadCalls, kind: "fnName" },
    { map: check.mutMethodCalls, kind: "mut" },
    { map: check.builtinCalls, kind: "hash" },
    { map: check.indexSites, kind: "hash" },
    { map: check.userIndexCalls, kind: "node" },
    { map: check.userIndexAssignCalls, kind: "node" },
    { map: check.labelTargets, kind: "hash" },
    { map: check.variadicCalls, kind: "fnInfo" },
    { map: check.closureSites, kind: "hash" },
    { map: check.fnValues, kind: "fnInfo" },
    { map: check.fnCalls, kind: "hash" },
    { map: check.methodValues, kind: "fnInfo" },
    { map: check.variantCtorValues, kind: "hash" },
    { map: check.boxedLocals, kind: "hash" },
    { map: check.dynUpcasts, kind: "hash" },
    { map: check.dynReboxes, kind: "hash" },
    { map: check.dynMethodCalls, kind: "hash" },
    { map: check.collectionEqs, kind: "hash" },
    { map: check.collectionCmps, kind: "hash" },
    { map: check.showCalls, kind: "hash" },
    { map: check.tryInfos, kind: "hash" },
    { map: check.widenings, kind: "hash" },
    { map: check.defaultArgs, kind: "node" },
  ];
}

interface NodeResolution {
  hash: string;
  fns: string[];
  nodes: object[];
}

/**
 * The compile-wide resolution index: one lookup per AST node answers with
 * everything the checker recorded at it — the type, the resolved callee, the
 * capture layout, whichever map spoke. Built once per compile, walked once
 * per function's declaration.
 */
class ResolutionIndex {
  readonly globalDigest: string;
  private readonly data = new Map<object, NodeResolution>();

  constructor(check: CheckResult) {
    for (const spec of nodeMapSpecs(check)) {
      for (const [key, value] of spec.map instanceof Set ? Array.from(spec.map, (v) => [v, "~mut"] as const) : spec.map) {        if (key === null || typeof key !== "object") continue;
        let entry = this.data.get(key);
        if (entry === undefined) {
          entry = { hash: "", fns: [], nodes: [] };
          this.data.set(key, entry);
        }
        switch (spec.kind) {
          case "fnName":
            entry.fns.push(value as string);
            break;
          case "fnInfo": {
            // First-class fn references and variadic targets: the info's
            // mangled callee name rides the fingerprint as a callee edge.
            const info = value as { fnName?: string; target?: string };
            const name = info.fnName ?? info.target;
            if (typeof name === "string") entry.fns.push(name);
            entry.hash += canonicalOf(value);
            break;
          }
          case "node":
            entry.nodes.push(value as object);
            break;
          case "mut":
            entry.hash += "~mut";
            break;
          case "hash":
            entry.hash += canonicalOf(value);
            break;
        }
      }
    }
    // The name-keyed tables the lowering consults wholesale (composite-key
    // helpers, the Show/Eq/Cmp/Clone default sets, the Result-main printer):
    // a change anywhere in them invalidates conservatively. They are small,
    // and their misses are exactly the staleness this layer must never serve.
    this.globalDigest = sha256Hex(
      [check.keyHelpers, check.overloads, check.showDefaults, check.eqDefaults, check.cmpDefaults, check.cloneDefaults, check.mainErrShow]
        .map((table) => canonicalOf(table))
        .join("\u0000"),
    );
  }

  lookup(node: object): NodeResolution | undefined {
    return this.data.get(node);
  }
}

/* ------------------------------------------------------------------ *
 * Fingerprints
 * ------------------------------------------------------------------ */

/** The file whose composite range holds a span start (files are base-sorted). */
function fileForSpan(files: ReuseFile[], start: number): { path: string; base: number } | undefined {
  let found: { path: string; base: number } | undefined;
  for (const file of files) {
    if (file.base <= start) found = { path: file.path, base: file.base };
    else break;
  }
  return found;
}

/** The lexical parent directory of a display path (the compiler is Node-free). */
function dirnameLexical(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut > 0 ? path.slice(0, cut) : "";
}

/** `path` as it reads under `rootDir` (a lexical prefix strip). */
function relativeLexical(path: string, rootDir: string): string {
  if (rootDir !== "" && path.startsWith(rootDir)) return path.slice(rootDir.length);
  return path;
}

/**
 * The lowering-input options hash: every flag `lowerModule` reads, folded
 * once per compile. A flag change moves every fingerprint — the cache drops
 * its entries wholesale on a mismatched key (the flag-change invalidation
 * the item's soundness law names beside content and manifest changes).
 */
export function reuseOptionsKey(options: ReuseLowerOptions): string {
  return canonicalOf({
    debug: options.debug ?? false,
    coverage: options.coverage === true,
    overflow: options.overflow ?? "wrap",
    sourcemap: options.sourcemap === true,
    poolBase: options.poolBase ?? 4096,
    strengthDivRem: options.strengthDivRem !== false,
  });
}

/**
 * The fingerprint of one function's lowering inputs (see the module header).
 * `visiting` breaks the callee recursion on self- and mutual recursion — a
 * cycle contributes a marker instead of recursing forever. Memoized per
 * compile in the session.
 */
function fingerprintOf(
  check: CheckResult,
  index: ResolutionIndex,
  files: ReuseFile[],
  fnName: string,
  visiting: Set<string>,
  memo: Map<string, string>,
): string {
  const cached = memo.get(fnName);
  if (cached !== undefined) return cached;
  const sig = check.functions.get(fnName);
  const decl = check.fnDecls.get(fnName);
  if (sig === undefined || decl === undefined) {
    // No body (an extern — externs are never reused) or no signature (the
    // function does not lower in this program at all): the name is the answer.
    const fp = `nobody:${fnName}`;
    memo.set(fnName, fp);
    return fp;
  }
  if (visiting.has(fnName)) return `self:${fnName}`;
  visiting.add(fnName);
  try {
    const home = fileForSpan(files, decl.span.start);
    // The file identity rides every fingerprint as the path RELATIVE to the
    // project root (the loaded-file table's first entry): a checkout moved to
    // another directory keeps its fingerprints, a renamed module does not.
    // The LOCAL start rides only `main`'s: the Result-main epilogue bakes
    // `file:line:col` strings computed from the root text, so an edit above
    // main in its own file must re-lower it — no other lowering reads
    // line/col, and binding every function to its within-file position would
    // re-lower a whole file for an edit at its top.
    const rootDir = dirnameLexical(files[0]?.path ?? "");
    const place =
      home === undefined
        ? "nofile"
        : fnName === "main"
          ? `${relativeLexical(home.path, rootDir)}:${decl.span.start - home.base}`
          : relativeLexical(home.path, rootDir);
    const parts: string[] = [
      index.globalDigest,
      place,
      canonicalOf(sig),
      walkBody(check, index, files, decl, visiting, memo, fnName),
    ];
    const fp = sha256Hex(parts.join("\u0000"));
    memo.set(fnName, fp);
    return fp;
  } finally {
    visiting.delete(fnName);
  }
}

/**
 * Walk one declaration's AST depth-first, hashing every node's resolved view
 * and collecting the resolved callees whose fingerprints ride along.
 * Reflection over `kind`-tagged objects — the AST, the patterns, the
 * synthesized nodes the resolution maps carry — so a checker-side desugar or
 * clone is hashed as what it IS, never as what the source spelled.
 */
function walkBody(
  check: CheckResult,
  index: ResolutionIndex,
  files: ReuseFile[],
  root: object,
  visiting: Set<string>,
  memo: Map<string, string>,
  ownerName?: string,
): string {
  const out: string[] = [];
  const seen = new Set<object>();
  // Plain-call callee edges: the checker resolves a plain call at the call
  // site without recording it in any map (the lowerer looks the callee up in
  // `functions` by name at lowering time), so the walk resolves the spelling
  // itself — the local name under its own module's merged prefix, or the
  // qualified spelling as written. A miss (a local variable, a builtin) is
  // no edge at all.
  const modulePrefix = ownerName !== undefined && ownerName.includes(".") ? ownerName.slice(0, ownerName.lastIndexOf(".")) : "";
  const calleeNames = (callee: unknown): string[] => {
    if (callee === null || typeof callee !== "object") return [];
    const c = callee as Record<string, unknown>;
    if (c.kind === "IdentExpr" && typeof c.name === "string") {
      return modulePrefix !== "" ? [`${modulePrefix}.${c.name}`, c.name] : [c.name];
    }
    if (c.kind === "PathExpr" && Array.isArray(c.segments)) {
      return [c.segments.filter((s) => typeof s === "string").join(".")];
    }
    return [];
  };
  const walkValue = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    if (isSpanObject(value)) return;
    if (value instanceof Map || value instanceof Set) return;
    if (Array.isArray(value)) {
      for (const item of value) walkValue(item);
      return;
    }
    const obj = value as Record<string, unknown>;
    if (typeof obj.kind === "string") {
      visitNode(obj);
      return;
    }
    // A plain container (a wrapper without a kind): descend.
    visitNode(obj);
  };
  const visitNode = (obj: object): void => {
    if (seen.has(obj)) return;
    seen.add(obj);
    const resolved = index.lookup(obj);
    if (resolved !== undefined) {
      out.push(resolved.hash);
      for (const fnName of resolved.fns) {
        out.push(fingerprintOf(check, index, files, fnName, visiting, memo));
      }
      for (const extra of resolved.nodes) walkValue(extra);
    }
    if ((obj as Record<string, unknown>).kind === "CallExpr") {
      for (const name of calleeNames((obj as Record<string, unknown>).callee)) {
        if (check.functions.has(name)) {
          out.push(fingerprintOf(check, index, files, name, visiting, memo));
        }
      }
    }
    for (const value of Object.values(obj)) walkValue(value);
  };
  // The declaration's own content — identifiers, literal values, operators,
  // the AST's shape — hashed span-free; the per-node resolved views above
  // then carry what the checker answered at each node.
  out.push(canonicalOf(root));
  visitNode(root);
  return sha256Hex(out.join("\u0001"));
}

/* ------------------------------------------------------------------ *
 * Deltas, replay, the session
 * ------------------------------------------------------------------ */

/** The lowerer's module-level mutable state a delta must capture. */
interface LowererJournal {
  /** Strings interned while the unit lowered, per addPoolString call. */
  poolNew: string[];
  /** Funcref-table names pushed while the unit lowered. */
  tableNew: string[];
}

/** The slot-map claims one unit made, keyed by their string keys. */
interface SlotDelta {
  fnRef: [string, { slot: number; name: string }][];
  fnRefConsumed: [string, { slot: number; name: string }][];
  methodValue: [string, { slot: number; name: string }][];
  variantCtor: [string, { slot: number; name: string }][];
  dynVtable: [string, { slot: number; count: number }][];
}

interface CaptureWindow {
  journal: LowererJournal;
  hoistedLen: number;
  mentionsLen: number;
  coverageLen: number;
  closuresLen: number;
  slotSizes: { fnRef: number; fnRefConsumed: number; methodValue: number; variantCtor: number; dynVtable: number };
}

/** One recorded lowering unit: a function body plus its state delta. */
interface RecordedUnit {
  fn: IrFunc;
  /** The fingerprint that admitted this recording ("" for a closure body). */
  fp: string;
  /** The owning file's display path and composite base at record time. */
  file: string;
  /**
   * The unit's declaration's composite start at record time — the anchor the
   * replay's span rebase measures against. Every span in the body moves by
   * exactly the movement of this number (an edit above the function in its
   * file, or a file-base movement, shifts the unit's whole span range
   * uniformly; an edit inside it moves the fingerprint, not the delta).
   */
  declStart: number;
  poolNew: string[];
  /** Rolling pool-internment digest after this unit's lowering ran. */
  digestAfter: string;
  poolLenAfter: number;
  tableLenAfter: number;
  closureCounterAfter: number;
  tableNew: string[];
  slots: SlotDelta;
  hoistedAdded: IrFunc[];
  constMentionsAdded: { instr: unknown; name: string }[];
  coverageAdded: { start: number; end: number }[];
  /** The closure sites this unit claimed, in claim order. */
  closures: PendingClosure[];
  /** The hoisted bodies of `closures`, filled at hoist time (parallel). */
  closureBodies: (RecordedUnit | undefined)[];
}

/** The lowerer's mutable internals, as the session reads them. */
interface LowererInternals {
  poolBytes: number[];
  poolEntries: Map<string, unknown>;
  table: string[];
  closureCounter: number;
  hoistedFuncs: IrFunc[];
  pendingConstMentions: { instr: unknown; name: string }[];
  coverageSites: { start: number; end: number }[];
  pendingClosures: PendingClosure[];
  fnRefSlots: Map<string, { slot: number; name: string }>;
  fnRefSlotsConsumed: Map<string, { slot: number; name: string }>;
  methodValueSlots: Map<string, { slot: number; name: string }>;
  variantCtorSlots: Map<string, { slot: number; name: string }>;
  dynVtables: Map<string, { slot: number; count: number }>;
  addPoolString(value: string): { offset: number; len: number };
}

function internalsOf(lowerer: Lowerer): LowererInternals {
  return lowerer as unknown as LowererInternals;
}

/**
 * Deep-copy an IR value. The pass pipeline MUTATES the module's functions in
 * place (the inliner splices callee bodies into callers, rc-insert annotates,
 * the rewrites duplicate), so a recorded unit must hold a pristine copy of
 * the lowering's output — never the object the module went on to pass over —
 * and a replay must hand out a fresh copy of the copy. Cycles are guarded
 * (recursive type defs share objects), bigints (i64 const values) preserved.
 */
function cloneDeep<T>(value: T, seen?: Map<object, object>): T {
  return cloneDeepTracked(value, seen).copy;
}

/** `cloneDeep` plus the original→copy object map, for reference re-pointing. */
function cloneDeepTracked<T>(value: T, seen?: Map<object, object>): { copy: T; map: Map<object, object> } {
  const map = seen ?? new Map<object, object>();
  const walk = (v: unknown): unknown => {
    if (v === null || typeof v !== "object") return v;
    const obj = v as object;
    const existing = map.get(obj);
    if (existing !== undefined) return existing;
    if (Array.isArray(obj)) {
      const copy: unknown[] = [];
      map.set(obj, copy);
      for (const item of obj) copy.push(walk(item));
      return copy;
    }
    if (obj instanceof Map) {
      const copy = new Map();
      map.set(obj, copy);
      for (const [k, val] of obj) copy.set(walk(k), walk(val));
      return copy;
    }
    if (obj instanceof Set) {
      const copy = new Set();
      map.set(obj, copy);
      for (const item of obj) copy.add(walk(item));
      return copy;
    }
    const copy: Record<string, unknown> = {};
    map.set(obj, copy);
    for (const [key, val] of Object.entries(obj)) {
      if (val !== undefined) copy[key] = walk(val);
    }
    return copy;
  };
  return { copy: walk(value) as T, map };
}

/**
 * The `constAddr` instrs of a body, in emission order (a depth-first walk in
 * field order reproduces the lowering's push order: the lowerer emits nested
 * arrays before the enclosing composite instr, and the field order spells
 * that order). `buildConstPool` patches the pushed records' instr objects in
 * place, so a replay must push THE COPY'S instr objects — collected from the
 * cloned body, matched by name against the recorded sequence.
 */
function collectConstAddrs(fn: IrFunc): { instr: unknown; name: string }[] {
  const out: { instr: unknown; name: string }[] = [];
  const seen = new Set<object>();
  const walkValue = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) walkValue(item);
      return;
    }
    const obj = value as Record<string, unknown>;
    if (seen.has(obj)) return;
    seen.add(obj);
    if (obj.k === "constAddr" && typeof obj.name === "string") {
      out.push({ instr: obj, name: obj.name });
      return;
    }
    for (const item of Object.values(obj)) walkValue(item);
  };
  walkValue(fn.body);
  return out;
}

function slotSizesOf(l: LowererInternals): CaptureWindow["slotSizes"] {
  return {
    fnRef: l.fnRefSlots.size,
    fnRefConsumed: l.fnRefSlotsConsumed.size,
    methodValue: l.methodValueSlots.size,
    variantCtor: l.variantCtorSlots.size,
    dynVtable: l.dynVtables.size,
  };
}

function tailEntries<V>(map: Map<string, V>, beyond: number): [string, V][] {
  const out: [string, V][] = [];
  let i = 0;
  for (const entry of map) {
    if (i >= beyond) out.push(entry);
    i++;
  }
  return out;
}

/**
 * The per-compile session `lowerModule` drives. Created by
 * `FunctionReuseCache.open`; every lookup/record/replay runs through it.
 */
export class ReuseSession {
  readonly stats: ReuseStats = { lowered: 0, reused: 0, fellBack: 0, closuresLowered: 0, closuresReused: 0 };
  readonly names: ReuseNameTrace = { lowered: [], reused: [] };
  private readonly index: ResolutionIndex;
  private readonly memo = new Map<string, string>();
  /** Rolling digest over the pool's internment CALL sequence (order-sensitive). */
  private poolDigest = "";
  private window: CaptureWindow | null = null;
  /** Recorded hoisted bodies by their pending-closure record object. */
  private readonly bodyBySite = new Map<PendingClosure, RecordedUnit>();
  /** Where a site's freshly hoisted body is stored (its owner's slot). */
  private readonly siteSlot = new Map<PendingClosure, { unit: RecordedUnit; index: number }>();

  constructor(
    private readonly cache: FunctionReuseCache,
    private readonly check: CheckResult,
    private readonly files: ReuseFile[],
    private readonly optionsKey: string,
    private readonly collectNames: boolean,
  ) {
    this.index = new ResolutionIndex(check);
  }

  /**
   * Install the observation hooks on the fresh lowerer: the string pool's
   * interning advances the rolling digest on every call and journals the
   * unit window's strings; the funcref table's pushes journal their names.
   * The pool hook wraps `addString` — every interning site in the lowering
   * funnels through it (`addPoolString` delegates to it).
   */
  attach(lowerer: Lowerer): void {
    const l = internalsOf(lowerer);
    const self = this;
    const host = lowerer as unknown as {
      addString: (value: string) => { offset: number; len: number; idxOff?: number };
    };
    const originalAdd = host.addString.bind(lowerer);
    host.addString = (value: string): { offset: number; len: number; idxOff?: number } => {
      const entry = originalAdd(value);
      self.poolDigest = sha256Hex(self.poolDigest + `\u0000${value}`);
      self.window?.journal.poolNew.push(value);
      return entry;
    };
    const originalPush = l.table.push.bind(l.table);
    l.table.push = (...items: string[]): number => {
      const result = originalPush(...items);
      if (this.window !== null) this.window.journal.tableNew.push(...items);
      return result;
    };
  }

  /**
   * Lower or reuse one top-level function at its `fnOrder` position. Returns
   * the IrFunc to push: the replayed, span-rebased COPY on a hit; on a miss,
   * the fresh lowering itself — whose PRISTINE COPY went into the cache while
   * the module keeps the original (the pass pipeline mutates the module's
   * functions in place, and a stored record must never be that object).
   */
  lowerOrReuse(lowerer: Lowerer, fnName: string, fresh: () => IrFunc): IrFunc {
    const sig = this.check.functions.get(fnName);
    const decl = this.check.fnDecls.get(fnName);
    if (sig === undefined || decl === undefined) return fresh();
    const home = fileForSpan(this.files, decl.span.start);
    const fp = fingerprintOf(this.check, this.index, this.files, fnName, new Set(), this.memo);
    const entry = this.cache.entries.get(fnName);
    if (incrementalDebugLevel() === "3") {
      console.error(`[incremental] fp ${fnName} new=${fp.slice(0, 10)} old=${entry?.fp.slice(0, 10)}`);
    }
    // The fingerprint is the whole admission gate: it binds the declaration's
    // content, its signature, the checker's resolved view, and — recursively —
    // every callee's fingerprint. The composite offset the unit recorded is
    // the span anchor only; a different absolute path with the same content
    // (a moved checkout) replays with the composite-layout delta computed
    // from the recorded start, which is what the rebase wants.
    if (entry !== undefined && entry.fp === fp) {
      const replayed = this.replayUnit(internalsOf(lowerer), entry, decl.span.start - entry.declStart);
      if (replayed !== null) {
        this.stats.reused++;
        if (this.collectNames) this.names.reused.push(fnName);
        return replayed;
      }
      this.stats.fellBack++;
    }
    const l = internalsOf(lowerer);
    const window = this.beginWindow(l);
    const fn = fresh();
    const unit = this.endWindowIntoUnit(l, window, fn, fp, home?.path ?? "", decl.span.start);
    this.cache.entries.set(fnName, unit);
    this.stats.lowered++;
    if (this.collectNames) this.names.lowered.push(fnName);
    return fn;
  }

  /** True when the hoist loop must serve this site from a recorded body. */
  hasRecordedBody(pc: PendingClosure): boolean {
    return this.bodyBySite.has(pc);
  }

  /**
   * The hoisting loop's per-site step: replay a recorded body or lower fresh
   * (recording the body into its owner's slot for the next compile). A body
   * replays at its owner's span delta — recorded in the same compile-1 base
   * coordinates as the owner's unit, so the same file-base movement applies.
   * A fresh fallback after the owner replayed lowers over the recorded
   * closure AST (compile-1 coordinates too) and is rebased by the same delta.
   */
  closureOrReuse(lowerer: Lowerer, pc: PendingClosure, fresh: () => IrFunc): IrFunc {
    const l = internalsOf(lowerer);
    const recorded = this.bodyBySite.get(pc);
    const delta = this.siteDelta.get(pc) ?? 0;
    if (recorded !== undefined) {
      const replayed = this.replayUnit(l, recorded, delta);
      if (replayed !== null) {
        this.stats.closuresReused++;
        return replayed;
      }
      this.stats.fellBack++;
    }
    // Fresh hoist: capture the delta and store the body where the site's
    // owner keeps its bodies, so a later compile can replay it. The stored
    // base is the owner file's CURRENT composite base, so a later delta
    // computes against real coordinates.
    this.stats.closuresLowered++;
    const window = this.beginWindow(l);
    const fn = fresh();
    if (delta !== 0) shiftFnSpans(fn, delta);
    const slot = this.siteSlot.get(pc);
    const file = slot?.unit.file ?? "";
    const declStart = (slot?.unit.declStart ?? 0) + delta;
    this.endWindowIntoUnit(l, window, fn, "", file, declStart);
    return fn;
  }

  /** The span delta each replayed site's fresh fallback must apply. */
  private readonly siteDelta = new Map<PendingClosure, number>();

  /** Begin the capture window around one unit's lowering. */
  private beginWindow(l: LowererInternals): CaptureWindow {
    this.window = {
      journal: { poolNew: [], tableNew: [] },
      hoistedLen: l.hoistedFuncs.length,
      mentionsLen: l.pendingConstMentions.length,
      coverageLen: l.coverageSites.length,
      closuresLen: l.pendingClosures.length,
      slotSizes: slotSizesOf(l),
    };
    return this.window;
  }

  /**
   * Close the window into a unit record around the body the lowering
   * produced. The body and the hoisted thunks are stored as PRISTINE DEEP
   * COPIES — the module's own objects go on through the pass pipeline, which
   * mutates them in place, and a later replay must answer the lowering's
   * output, not the passes'. The const-mention records are rebuilt from the
   * copies, so a replay can push instr objects that patch the copy.
   */
  private endWindowIntoUnit(l: LowererInternals, window: CaptureWindow, fn: IrFunc, fp: string, file: string, declStart: number): RecordedUnit {
    this.window = null;
    const closures = l.pendingClosures.slice(window.closuresLen);
    const liveMentions = l.pendingConstMentions.slice(window.mentionsLen);
    const { copy: fnCopy, map: copied } = cloneDeepTracked(fn);
    const hoistedCopy: IrFunc[] = [];
    for (const thunk of l.hoistedFuncs.slice(window.hoistedLen)) {
      hoistedCopy.push(cloneDeep(thunk, copied));
    }
    // The mention records re-point at the COPIES' instr objects (same order,
    // same names — the clone map answers each live instr with its twin), so a
    // replay pushes records `buildConstPool` patches into the copy.
    const mentions: { instr: unknown; name: string }[] = [];
    for (const mention of liveMentions) {
      const instrCopy = copied.get(mention.instr as object);
      if (instrCopy === undefined) {
        // A mention outside the copied bodies cannot be re-pointed; the unit
        // records nothing for it and never replays (fp cleared below).
        return this.unreplayableRecord(l, window, fnCopy, hoistedCopy, fp, file, declStart, closures);
      }
      mentions.push({ instr: instrCopy, name: mention.name });
    }
    const unit: RecordedUnit = {
      fn: fnCopy,
      fp,
      file,
      declStart,
      poolNew: window.journal.poolNew,
      digestAfter: this.poolDigest,
      poolLenAfter: l.poolBytes.length,
      tableLenAfter: l.table.length,
      closureCounterAfter: l.closureCounter,
      tableNew: window.journal.tableNew,
      slots: {
        fnRef: tailEntries(l.fnRefSlots, window.slotSizes.fnRef),
        fnRefConsumed: tailEntries(l.fnRefSlotsConsumed, window.slotSizes.fnRefConsumed),
        methodValue: tailEntries(l.methodValueSlots, window.slotSizes.methodValue),
        variantCtor: tailEntries(l.variantCtorSlots, window.slotSizes.variantCtor),
        dynVtable: tailEntries(l.dynVtables, window.slotSizes.dynVtable),
      },
      hoistedAdded: hoistedCopy,
      constMentionsAdded: mentions,
      coverageAdded: l.coverageSites.slice(window.coverageLen).map((site) => ({ ...site })),
      closures,
      closureBodies: new Array(closures.length),
    };
    // Register this unit's claims: where their bodies will be stored at hoist
    // time, and (on a later replay) where those bodies come from.
    closures.forEach((pc, index) => {
      this.siteSlot.set(pc, { unit, index });
    });
    return unit;
  }

  /**
   * A unit whose delta cannot be re-pointed at its copies (a mention outside
   * the copied bodies): record it with an empty replayable delta and a
   * never-matching fingerprint, so it always lowers fresh. Soundness first —
   * the fallback is a plain compile.
   */
  private unreplayableRecord(
    l: LowererInternals,
    window: CaptureWindow,
    fnCopy: IrFunc,
    hoistedCopy: IrFunc[],
    fp: string,
    file: string,
    declStart: number,
    closures: PendingClosure[],
  ): RecordedUnit {
    const unit: RecordedUnit = {
      fn: fnCopy,
      fp: `\u0000unreplayable:${fp}`,
      file,
      declStart,
      poolNew: [],
      digestAfter: this.poolDigest,
      poolLenAfter: l.poolBytes.length,
      tableLenAfter: l.table.length,
      closureCounterAfter: l.closureCounter,
      tableNew: [],
      slots: { fnRef: [], fnRefConsumed: [], methodValue: [], variantCtor: [], dynVtable: [] },
      hoistedAdded: hoistedCopy,
      constMentionsAdded: [],
      coverageAdded: [],
      closures: [],
      closureBodies: [],
    };
    void window;
    return unit;
  }

  /**
   * Replay one recorded unit into the live lowerer: apply the delta, verify
   * the state markers, re-push the unit's closure claims with their recorded
   * bodies. Answers a FRESH COPY of the recorded body, span-rebased for this
   * compile — the stored record stays pristine (the module's copy goes on
   * through the pass pipeline, which mutates in place) — or null on any
   * mismatch, with every partial effect rolled back.
   */
  private replayUnit(l: LowererInternals, unit: RecordedUnit, spanDelta: number): IrFunc | null {
    const saved = {
      poolLen: l.poolBytes.length,
      poolKeyCount: l.poolEntries.size,
      tableLen: l.table.length,
      counter: l.closureCounter,
      hoistedLen: l.hoistedFuncs.length,
      mentionsLen: l.pendingConstMentions.length,
      coverageLen: l.coverageSites.length,
      closuresLen: l.pendingClosures.length,
    };
    // Copy the record's bodies: this compile mutates its own instances.
    const { copy: fnCopy, map: copied } = cloneDeepTracked(unit.fn);
    const hoistedCopy: IrFunc[] = [];
    for (const thunk of unit.hoistedAdded) hoistedCopy.push(cloneDeep(thunk, copied));
    const mentions: { instr: unknown; name: string }[] = [];
    for (const mention of unit.constMentionsAdded) {
      const instrCopy = copied.get(mention.instr as object);
      if (instrCopy === undefined) return null; // un-repointable: lower fresh
      mentions.push({ instr: instrCopy, name: mention.name });
    }
    const coverageCopy = unit.coverageAdded.map((site) => ({ ...site }));
    // Apply the delta. New pool entries append in insertion order, so the
    // replay's additions are the tail beyond the saved count.
    for (const value of unit.poolNew) l.addPoolString(value);
    const addedPoolKeys = [...tailEntries(l.poolEntries, saved.poolKeyCount).map(([key]) => key)];
    l.table.push(...unit.tableNew);
    const addedSlotKeys = applySlots(l, unit.slots);
    l.hoistedFuncs.push(...hoistedCopy);
    l.pendingConstMentions.push(...mentions);
    l.coverageSites.push(...coverageCopy);
    unit.closures.forEach((pc, index) => {
      l.pendingClosures.push(pc);
      const recorded = unit.closureBodies[index];
      if (recorded !== undefined) {
        this.bodyBySite.set(pc, recorded);
        this.siteSlot.set(pc, { unit, index });
        this.siteDelta.set(pc, spanDelta);
      }
    });
    l.closureCounter = unit.closureCounterAfter;
    // Verify the state markers.
    if (this.poolDigest !== unit.digestAfter || l.poolBytes.length !== unit.poolLenAfter || l.table.length !== unit.tableLenAfter) {
      this.rollback(l, saved, addedPoolKeys, addedSlotKeys, unit);
      return null;
    }
    if (spanDelta !== 0) {
      shiftFnSpans(fnCopy, spanDelta);
      for (const thunk of hoistedCopy) shiftFnSpans(thunk, spanDelta);
      for (const site of coverageCopy) {
        site.start += spanDelta;
        site.end += spanDelta;
      }
    }
    return fnCopy;
  }

  /** Undo a replay's partial effects before the fresh fallback lowers. */
  private rollback(
    l: LowererInternals,
    saved: {
      poolLen: number;
      poolKeyCount: number;
      tableLen: number;
      counter: number;
      hoistedLen: number;
      mentionsLen: number;
      coverageLen: number;
      closuresLen: number;
    },
    addedPoolKeys: string[],
    addedSlotKeys: string[],
    unit: RecordedUnit,
  ): void {
    for (const key of addedPoolKeys) l.poolEntries.delete(key);
    l.poolBytes.length = saved.poolLen;
    l.table.length = saved.tableLen;
    for (const key of addedSlotKeys) {
      l.fnRefSlots.delete(key);
      l.fnRefSlotsConsumed.delete(key);
      l.methodValueSlots.delete(key);
      l.variantCtorSlots.delete(key);
      l.dynVtables.delete(key);
    }
    l.hoistedFuncs.length = saved.hoistedLen;
    l.pendingConstMentions.length = saved.mentionsLen;
    l.coverageSites.length = saved.coverageLen;
    l.pendingClosures.length = saved.closuresLen;
    for (const pc of unit.closures) {
      this.bodyBySite.delete(pc);
      this.siteSlot.delete(pc);
      this.siteDelta.delete(pc);
    }
    l.closureCounter = saved.counter;
  }
}

function applySlots(l: LowererInternals, slots: SlotDelta): string[] {
  const added: string[] = [];
  const apply = <V>(map: Map<string, V>, entries: [string, V][]): void => {
    for (const [key, value] of entries) {
      if (!map.has(key)) added.push(key);
      map.set(key, value);
    }
  };
  apply(l.fnRefSlots, slots.fnRef);
  apply(l.fnRefSlotsConsumed, slots.fnRefConsumed);
  apply(l.methodValueSlots, slots.methodValue);
  apply(l.variantCtorSlots, slots.variantCtor);
  apply(l.dynVtables, slots.dynVtable);
  return added;
}

/**
 * The RhoType discriminants. A type object's embedded `def` spans are
 * interned-metadata coordinates (the checker nulls synthesized defs to
 * `{0,0}`), not composite coordinates of the unit's own file — the span
 * rebase must not descend into a type, or it moves a sentinel and the
 * module diverges from a full recompile by exactly that metadata.
 */
const RHO_TYPE_KINDS = new Set(["prim", "struct", "enum", "weak", "array", "bytes", "map", "set", "fn", "dyn", "error"]);

/**
 * Shift every span-shaped `{ start, end }` object reachable from one body by
 * `delta` — the owning file's composite-base movement between the recording
 * compile and this one. Applied to a per-replay COPY; the stored record keeps
 * its recorded coordinates, so the next compile recomputes the same delta.
 * Type objects (RhoType) are skipped wholesale: their spans are interned
 * metadata, not the unit's coordinates.
 */
function shiftFnSpans(root: unknown, delta: number): void {
  const seen = new Set<object>();
  const walk = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    const obj = value as object;
    if (seen.has(obj)) return;
    seen.add(obj);
    if (isSpanObject(obj)) {
      const span = obj as unknown as { start: number; end: number };
      span.start += delta;
      span.end += delta;
      return;
    }
    if (Array.isArray(obj)) {
      for (const item of obj) walk(item);
      return;
    }
    // Allocation instrs bake their source offset as a bare number (`site`,
    // the alloc-log/trap-record coordinate the host resolves against the
    // composite) — the same rebasing a `{start,end}` span gets.
    const rec = obj as Record<string, unknown>;
    if (typeof rec.k === "string" && typeof rec.site === "number") {
      rec.site = (rec.site as number) + delta;
    }
    if (RHO_TYPE_KINDS.has(rec.kind as string)) return;
    for (const item of Object.values(obj)) walk(item);
  };
  walk(root);
}

/* ------------------------------------------------------------------ *
 * The public cache
 * ------------------------------------------------------------------ */

/**
 * The host-held function-reuse cache: one per project context, living across
 * rebuilds (the watch loop, a dev server's recompiles). Create it once, pass
 * it as `ProjectOptions.reuse` on every compile of that project, and the
 * lowering stage reuses what the fingerprints prove unchanged. Nothing here
 * crosses a process boundary and nothing persists — a fresh process compiles
 * cold.
 */
export class FunctionReuseCache {
  /** The options key the recorded entries answer to (null: nothing recorded). */
  key: string | null = null;
  /** The recorded units, by mangled function name. */
  entries = new Map<string, RecordedUnit>();
  /** The session of the most recent compile (its stats and name trace). */
  last: ReuseSession | null = null;
  private collect = false;

  /** Entries held (the pins' sanity check). */
  get size(): number {
    return this.entries.size;
  }

  /** Ask the sessions to collect lowered/reused names (tests set this). */
  collectNames(): void {
    this.collect = true;
  }

  /**
   * Open a compile's session. Disables reuse for instrumented builds
   * (`debug: "full"`), whose lowering threads module-global state through
   * every body, and drops every entry when the options key moved (the
   * flag-change invalidation).
   */
  open(check: CheckResult, files: ReuseFile[], options: ReuseLowerOptions): ReuseSession | null {
    if (options.debug === "full") return null;
    const key = reuseOptionsKey(options);
    if (this.key !== key) {
      this.key = key;
      this.entries.clear();
    }
    this.last = new ReuseSession(this, check, files, key, this.collect);
    return this.last;
  }
}
