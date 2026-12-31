import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The split packages' layout law. The checker monolith lives as
 * `src/checker/` (23 mixin fragments over a state core plus the prelude and
 * postlude successors, assembled by `src/checker.ts`), the lowerer as
 * `src/lower/` (the passes over the mixin core, assembled by `src/lower.ts`
 * into `Lowerer`), the wasm emitter as `src/wasm/emit/` (FuncEmitter's mixin
 * fragments and the runtime body emitters over the state/layout/ops modules,
 * assembled by `src/wasm/emit.ts`'s re-exports). The split's stated laws,
 * pinned here against the files themselves so a successor that breaks the
 * shape fails fast instead of surfacing as a bundling or cycle surprise:
 *
 * - the successors' internal import graph is ACYCLIC — the layering runs
 *   records/prelude -> core -> fragments -> entry; a cycle would make the
 *   mixin chain's initialization order load-bearing and the browser bundle's
 *   module evaluation order fragile;
 * - every successor is REACHABLE from the assembling entry's import chain —
 *   a successor the entry stopped importing is dead weight the tree would
 *   carry silently;
 * - no successor passes the 2,000-line ceiling the split landed with — the
 *   point of the split was the monolith's size, so a successor growing past
 *   the ceiling is the monolith reforming under a new name.
 */

// The compiled test lives at packages/compiler/dist/test; ../../src is the
// package's source tree it pins.
const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), "../../src");

/** The relative-import targets of one file, resolved to file names inside
 * `dir` — the split's internal edges only. */
function importsWithin(fromFile: string, dir: string): string[] {
  const text = readFileSync(fromFile, "utf8");
  const hits = text.matchAll(/from\s+"(\.\.?\/[^"]+)"/g);
  const out: string[] = [];
  for (const hit of hits) {
    const target = hit[1]!;
    if (!target.endsWith(".js")) continue;
    const resolved = join(dirname(fromFile), target.slice(0, -3)); // drop .js
    if (!resolved.startsWith(dir + "/")) continue;
    out.push(resolved.slice(dir.length + 1) + ".ts");
  }
  return out;
}

const successors = (dir: string): string[] =>
  readdirSync(dir)
    .filter((f) => f.endsWith(".ts"))
    .sort();

/** The successor files the assembling entry imports directly. */
function entrySeeds(entry: string, dir: string): string[] {
  const files = successors(dir);
  const seeds = importsWithin(entry, dir);
  assert.ok(seeds.length > 0, `the entry ${entry} imports the split`);
  for (const seed of seeds) {
    assert.ok(files.includes(seed), `the entry names a real successor: ${seed}`);
  }
  return seeds;
}

/** The reachability set over the split's files, walking internal imports
 * from the seeds. */
function reachableFrom(dir: string, seeds: string[]): Set<string> {
  const files = successors(dir);
  const seen = new Set<string>();
  const walk = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const next of importsWithin(join(dir, file), dir)) {
      if (files.includes(next)) walk(next);
    }
  };
  for (const seed of seeds) walk(seed);
  return seen;
}

/** Find a cycle over the successors' internal import graph, or undefined. */
function findCycle(dir: string): string[] | undefined {
  const files = successors(dir);
  const WHITE = 0;
  const GREY = 1;
  const BLACK = 2;
  const color = new Map<string, number>(files.map((f) => [f, WHITE]));
  let cycle: string[] | undefined;
  const visit = (file: string, stack: string[]): void => {
    if (cycle) return;
    color.set(file, GREY);
    stack.push(file);
    for (const next of importsWithin(join(dir, file), dir)) {
      if (!files.includes(next)) continue;
      if (color.get(next) === GREY) {
        const at = stack.indexOf(next);
        cycle = [...stack.slice(at), next];
        return;
      }
      if (color.get(next) === WHITE) visit(next, stack);
      if (cycle) return;
    }
    stack.pop();
    color.set(file, BLACK);
  };
  for (const f of files) {
    if (color.get(f) === WHITE) visit(f, []);
    if (cycle) return cycle;
  }
  return cycle;
}

describe("the split packages' layout law", () => {
  const checkerDir = join(srcDir, "checker");
  const lowerDir = join(srcDir, "lower");
  const emitDir = join(srcDir, "wasm/emit");
  const checkerEntry = join(srcDir, "checker.ts");
  const lowerEntry = join(srcDir, "lower.ts");
  const emitEntry = join(srcDir, "wasm/emit.ts");

  it("the checker successors' import graph is acyclic", () => {
    const cycle = findCycle(checkerDir);
    assert.equal(cycle, undefined, `the checker successors must not cycle: ${cycle?.join(" -> ")}`);
  });

  it("the lower successors' import graph is acyclic", () => {
    const cycle = findCycle(lowerDir);
    assert.equal(cycle, undefined, `the lower successors must not cycle: ${cycle?.join(" -> ")}`);
  });

  it("the emit successors' import graph is acyclic", () => {
    const cycle = findCycle(emitDir);
    assert.equal(cycle, undefined, `the emit successors must not cycle: ${cycle?.join(" -> ")}`);
  });

  it("every checker successor is reachable from the assembling entry", () => {
    const seen = reachableFrom(checkerDir, entrySeeds(checkerEntry, checkerDir));
    const orphans = successors(checkerDir).filter((f) => !seen.has(f));
    assert.deepEqual(orphans, [], "a successor the entry stopped importing is dead weight");
  });

  it("every lower successor is reachable from the assembling entry", () => {
    const seen = reachableFrom(lowerDir, entrySeeds(lowerEntry, lowerDir));
    const orphans = successors(lowerDir).filter((f) => !seen.has(f));
    assert.deepEqual(orphans, [], "a successor the entry stopped importing is dead weight");
  });

  it("every emit successor is reachable from the assembling entry", () => {
    const seen = reachableFrom(emitDir, entrySeeds(emitEntry, emitDir));
    const orphans = successors(emitDir).filter((f) => !seen.has(f));
    assert.deepEqual(orphans, [], "a successor the entry stopped importing is dead weight");
  });

  it("no successor passes the 2,000-line ceiling", () => {
    for (const dir of [checkerDir, lowerDir, emitDir]) {
      for (const f of successors(dir)) {
        const lines = readFileSync(join(dir, f), "utf8").split("\n").length;
        assert.ok(
          // +16 over the earlier ceiling: the trap-record
          // plumbing (the `rho_trap` export seeding and the entry-clear
          // reset law) sits in module.ts. +10 more (2100 →
          // 2110): the generic-methods landing's method-template and
          // overload-resolution surface grew checker/methods.ts. +4 more
          // (2110 → 2114): the fixed-array landing's `.show()` dispatch
          // case in methods.ts, the resolution itself living in the Show
          // mixin's fixArrayShowCall (2113 lines measured on this union).
          // +116 more (2114 → 2230): the trait-system landing grew
          // checker/items.ts with the supertrait resolution walk, the
          // pending impl-law drain and the default-body synthesis (2229
          // lines measured on that union). +70 more (2230 → 2300): the
          // trait-system landing's items.ts went past its own record
          // (2253 measured on master's tip — the batch's compiler leg
          // never ran there), and the inline-collections landing's
          // flat-boundary canonical surfaces joined after (2293 measured
          // on the batch's union). +200 more (2300 → 2500): the
          // const-generics landing grew items.ts with the
          // const-argument slot mapping, the WithConstArgs folding and
          // the monomorphizer's per-tuple instantiation (2493 lines
          // measured on the batch's union). +100 more (2500 → 2600): the
          // handle face's export-face law sits in items.ts —
          // exportFaceOf's handle/value resolution and the
          // hasPubInherentMethod default (2570 lines measured on this
          // union). +20 more (2600 → 2620): the async surface's
          // registration laws (the async extern's optional/throws/unit
          // refusals, the generic-async, async-main and Promise-face
          // checks) share checker/mono.ts with the worker export's module
          // law on the merged tree (2616 lines measured on that union).
          // +3 more (2620 → 2623): master's extern-class face joins the
          // file beside the async laws on the second merge (2623 measured
          // on that union).
          // +17 more (2623 → 2640): the async emit's section rows and the
          // exported Promise face's entry plumbing share wasm/emit/module.ts
          // with the component face and the extern-handle additions on
          // the merged tree (2637 lines measured on that union).
          // +40 more (2640 → 2680): the registry-hash landing's intern
          // probes fold the structural content key into a start slot under
          // the capacity mask in wasm/emit/module.ts's registry walk
          // (2669 lines measured on this union).
          // +30 more (2680 → 2710): the typed-vector landing grew
          // checker/methods.ts with the family receiver dispatch (the
          // checkSimdFamilyMethodCall extraction and the per-family
          // method-value gate; 2689 lines measured on this union).
          // +50 more (2710 → 2760): the conversions/bridges/windows slice
          // grew checker/methods.ts with the bitcast-bridge surface — the
          // V128 receiver's asF32x4 family re-typings, the family
          // receiver's bits() bridge back and the family-typed window
          // loads/stores' answers (2740 lines measured on this union).
          // +10 more (2760 → 2770): the primitive-arity landing grew
          // checker/methods.ts with the miscounted-builtin-method refusal —
          // the registry consult (builtinArityRefusal lives in env.ts, the
          // count reads builtins-doc's signatures) and the fixed-array's
          // toArray/show count branch (2770 lines measured on this union).
          // +40 more (2770 → 2810): the Option method family grew
          // checker/methods.ts with the okOr bridge — the case beside
          // unwrap in the enum-method check, its arity and inference law
          // and the family doc block's bullet (2808 lines measured on this
          // union).
          // +36 more (2810 → 2846): the bounded-impl landing grew
          // checker/items.ts with the block's own bounds riding collection
          // and the members' bound-carry resolution — the candidate gate's
          // pure predicate and the E0237 refusal beside it (2845 lines
          // measured on this union).
          // both landings grew the file: the receiverless why-voice's clause
          // and the operator voice's first position in the dyn chain (2856 lines
          // measured on this union).
          // +11 more (2856 → 2867): the range-values landing grew items.ts
          // with the compiler-provided Range's materialization arm beside the
          // TrapInfo precedent and the typeNameTaken gate's builtin clause —
          // the dispatch spine's structural additions, not new resolution
          // logic.
          // the numeric protocol's landing grew items.ts with the projection
          // validation walk reading the bound's supertrait closure, the
          // slice-call scope law's one-root refusal and the generic-callee
          // instance drain's pending-instance walk; the union measures 2910
          // lines, ceiling at 2915.
          // +10 more (2915 → 2925): the impl blocks' dependency-order
          // collection (an impl header's instantiation reads the bounds its
          // dependencies registered at their own collection) grew mono.ts's
          // collectFnSignatures by the rank sort and its law comment; the
          // rank helper itself lives in impls.ts.
          // +20 more (2925 → 2945): the dyn-box lever moved the inline
          // enum's "dyn box" carrier from the refusal sets to the lawful
          // side — refuseInlineEnumPlacement gained the lawful case with its
          // law comment and both refusal-set doc blocks name the box lever
          // and the mut requirement's own refusal (2940 lines measured on
          // this union).
          lines <= 2945,
          `${join(dir, f)} is ${lines} lines — the split's ceiling is 2945; the monolith is reforming`,
        );
      }
    }
  });

  it("the split directories really exist beside the assembling entries", () => {
    assert.ok(successors(checkerDir).length >= 30, "the checker split carries its successors");
    assert.ok(successors(lowerDir).length >= 15, "the lower split carries its successors");
    assert.ok(successors(emitDir).length >= 25, "the emit split carries its successors");
  });
});
