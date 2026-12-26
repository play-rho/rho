/**
 * The shared analyses: the facts several passes read, computed once through
 * a cache the pass manager invalidates.
 *
 * The laws:
 *
 * - A pass's facts live in the `AnalysisCache` the manager hands every run
 *   context. `forFn`/`forModule` key on the function object and the name —
 *   within one pass, repeated asks answer from the cache; the manager
 *   invalidates the whole cache after every mutating pass (the
 *   descriptor's `mutating` field, default true), because a fact computed
 *   before a rewrite may name instructions the rewrite moved or deleted.
 *   A read-only pass (the balance verifier) declares `mutating: false` and
 *   the cache survives it.
 * - The facts here are exactly the shapes the passes computed themselves —
 *   a migration moves a scan verbatim or not at all. The pass-local scans
 *   that are NOT here (vec.ts's collect, bounds.ts's analyzeLoop, hoist.ts's
 *   scanLoop) are intertwined with their rewrites or carry visit orders and
 *   writer tables the passes define their proofs against; forcing them onto
 *   a shared shape would risk the bytes, so they stay put until a slice can
 *   migrate them mechanically.
 * - The interfaces are IR-shape-agnostic on purpose (facts in, facts out,
 *   keyed by function object and name): a later IR redesign re-implements
 *   the computes and keeps the cache contract.
 */

import type { IrFunc, IrInstr, IrModule } from "./ir.js";
import { walkInstrs, writerOf } from "./irwalk.js";

/**
 * The function-wide write facts the copy chases read (bulkfill, bulkcopy,
 * presize — the exact shape those passes computed inline): how many writes
 * each local slot carries (sparse), and the producer instruction of every
 * write-once local. A local written more than once has an ambiguous
 * producer and is never chased through.
 */
export interface WriteFacts {
  /** Write counts per local slot (index = slot; holes = never written). */
  counts: number[];
  /** The producer instruction of every write-once local. */
  producerOf: Map<number, IrInstr>;
}

/** The write facts, computed fresh — the passes' inline walk, verbatim. */
export function computeWriteFacts(fn: IrFunc): WriteFacts {
  const counts: number[] = [];
  walkInstrs(fn.body, (instr) => {
    const dst = writerOf(instr);
    if (dst !== undefined) counts[dst] = (counts[dst] ?? 0) + 1;
  });
  const producerOf = new Map<number, IrInstr>();
  walkInstrs(fn.body, (instr) => {
    const dst = writerOf(instr);
    if (dst !== undefined && counts[dst] === 1) producerOf.set(dst, instr);
  });
  return { counts, producerOf };
}

/** The function's write facts, through the cache when the caller carries one. */
export function writeFactsOf(fn: IrFunc, analyses: AnalysisCache | undefined): WriteFacts {
  return analyses
    ? analyses.forFn(fn, "write-facts", () => computeWriteFacts(fn))
    : computeWriteFacts(fn);
}

/**
 * The module's user-function names (hoist, bounds — the exact shape those
 * passes computed inline): a user function sharing a runtime helper's name
 * must make the scans treat a same-named call as mutating, so the set is
 * the guard both passes hand their inner scans.
 */
export function computeUserFnNames(module: IrModule): Set<string> {
  return new Set(module.funcs.map((fn) => fn.name));
}

/** The module's user-function names, through the cache when the caller carries one. */
export function userFnNamesOf(module: IrModule, analyses: AnalysisCache | undefined): Set<string> {
  return analyses
    ? analyses.forModule("user-fn-names", () => computeUserFnNames(module))
    : computeUserFnNames(module);
}

/**
 * The analysis cache the pass manager hands every run context. Facts are
 * computed lazily, keyed by function object and name within the module
 * (identity: the module's func array holds the same objects between passes;
 * a pass that clones a function — the inliner, the devirtualizer — gets
 * fresh keys for the clones), and dropped wholesale on invalidation.
 */
export class AnalysisCache {
  private byFn = new Map<IrFunc, Map<string, unknown>>();
  private byModule = new Map<string, unknown>();

  /** The named analysis of one function, computed on first ask, cached after. */
  forFn<T>(fn: IrFunc, name: string, compute: () => T): T {
    let facts = this.byFn.get(fn);
    if (facts === undefined) {
      facts = new Map();
      this.byFn.set(fn, facts);
    }
    const hit = facts.get(name);
    if (hit !== undefined) return hit as T;
    const value = compute();
    facts.set(name, value);
    return value;
  }

  /** The named module-level analysis, computed on first ask, cached after. */
  forModule<T>(name: string, compute: () => T): T {
    const hit = this.byModule.get(name);
    if (hit !== undefined) return hit as T;
    const value = compute();
    this.byModule.set(name, value);
    return value;
  }

  /**
   * The explicit invalidation: drop every cached fact. The manager calls
   * this after every mutating pass — a fact computed before a rewrite may
   * name instructions the rewrite moved or deleted, and a stale fact is a
   * wrong proof, not a slow compile.
   */
  invalidateAll(): void {
    this.byFn.clear();
    this.byModule.clear();
  }
}
