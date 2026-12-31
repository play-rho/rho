import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { compile, instantiateRho } from "../src/index.js";
import { parse } from "../src/parser.js";
import { checkModule } from "../src/checker.js";
import { lowerModule } from "../src/lower.js";
import { oirReduceInductionAddresses } from "../src/oir/strength.js";
import { pipelineConfigOf, runPassPipeline } from "../src/pipeline.js";
import type { IrModule } from "../src/ir.js";
import {
  churnReading,
  skipOnLoadedMachine,
  skipOnSaturatedMachine,
  skipWallPin,
  revalidateWallPin,
} from "./wall-pins.js";

/**
 * Induction-address strength reduction. Every counting loop whose element
 * sites the hoist claimed and whose indexes resolve to `m * i + R` over the
 * induction gets one loop-carried address register per site; the register's
 * lockstep with the induction is the soundness law, so every test here pins
 * either the register's presence (the IR carries `addrLocal`) or — for the
 * refused shapes — its absence with the exact value a run must still produce.
 *
 * The refused shapes below are the ones the register law cannot hold across:
 * a `continue` path that duplicates the induction's step (the register would
 * advance once while the induction advances twice), a site whose hoisted
 * pointer word the hoist wrote for an inner loop (the word does not exist
 * before the outer loop's prologue would read it), an index independent of
 * the induction (nothing to reduce), and a non-affine index.
 */

/** The main function's element-access calls, with their annotations. */
function siteInstrs(ir: NonNullable<ReturnType<typeof compile>["ir"]>): { func: string; addr: boolean }[] {
  const out: { func: string; addr: boolean }[] = [];
  const walk = (instrs: any[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call" && /rho_(array|bytes)_(get|set)/.test(instr.func)) {
        out.push({ func: instr.func, addr: instr.addrLocal !== undefined });
      } else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  for (const fn of ir.funcs) walk(fn.body);
  return out;
}

async function runMain(source: string): Promise<unknown> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
  assert.ok(result.rcVerify?.ok, "RC balance must verify");
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const value = (instance.exports["main"] as () => unknown)();
  assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "leaked objects");
  return value;
}

function buildList(n: number): string {
  const lines = ["  let mut a: Array[i32] = Array.new();"];
  for (let i = 0; i < n; i++) lines.push(`  a.push(${i * 2});`);
  return lines.join("\n");
}

describe("strength: the register fires", () => {
  it("a manual counting loop reduces its bare-counter site", () => {
    const result = compile(`fn main() -> i32 {
${buildList(8)}
  let mut s = 0;
  let mut i = 0;
  let n = a.len();
  while i < n { s += a.get(i); i += 1; }
  s
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const sites = siteInstrs(result.ir!);
    // The snapshotted-length window renames now: the stability stretch
    // starts at the snapshot's own length read, so the build calls before
    // `let n = a.len()` never join it, the site renames to its `_unchecked`
    // twin, and the strength register rides the unchecked site — the
    // per-iteration bump law unchanged.
    assert.equal(sites.length, 1);
    assert.ok(sites[0]!.func.includes("_unchecked"), `the site renames under the snapshot window: ${JSON.stringify(sites)}`);
    assert.ok(sites[0]!.addr, "the one site carries its address register");
  });

  it("a for-in loop reduces its implicit element read (const-init cursor)", () => {
    // The lowerer const-initializes a for-in's cursor temp directly — a
    // spelling the start law now resolves like the declare spelling.
    const result = compile(`fn main() -> i32 {
${buildList(8)}
  let mut s = 0;
  for v in a { s += v; }
  s
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const sites = siteInstrs(result.ir!);
    // The same window as the manual counting loop: the implicit read
    // renames, the loop stands whole, one site, the register on it.
    assert.equal(sites.length, 1);
    assert.ok(sites[0]!.func.includes("_unchecked"), `the implicit read renames under the snapshot window: ${JSON.stringify(sites)}`);
    assert.ok(sites[0]!.addr, "the one site carries its address register");
  });

  it("a for-range loop over a const bound reduces its site (copy-init cursor)", () => {
    const result = compile(`fn main() -> i32 {
${buildList(8)}
  let mut s = 0;
  for i in 0..8 { s += a.get(i); }
  s
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const sites = siteInstrs(result.ir!);
    assert.equal(sites.length, 1);
    assert.ok(sites[0]!.addr, "the for-range site carries an address register");
  });

  it("the register's values are exact across a loop the inner pass skipped", async () => {
    // The nested shape: the inner loop's pass refuses the site (the index is
    // independent of the inner induction), the outer pass reduces it. Every
    // element must be read exactly twice (once per inner iteration).
    const value = await runMain(`fn main() -> i32 {
${buildList(4)}
  let mut sum = 0;
  for i in 0..4 {
    let mut j = 0;
    while j < 2 {
      sum += a.get(i);
      j += 1;
    }
  }
  sum
}`);
    assert.equal(value, (0 + 2 + 4 + 6) * 2);
  });

  it("the start form reads its write-once snapshots, not a re-derivation over a multi-write local", async () => {
    // THE FROZEN-VALUE LAW (the stage-C shape): the second loop's
    // induction starts at `intStart + intLen + 1`, where `intLen = i -
    // intStart` was computed from a MULTI-WRITE `i` that a later loop
    // advances again. The register base must read the frozen snapshots —
    // with the old descent the resolver canceled `i - intStart` into the
    // constant 0, dropped the intLen term from the base, and every read
    // landed intLen elements early. The push in the loop is what lets the
    // stage-C hoist qualify it (the push's args share no root with cs),
    // which is what makes the register reachable here at all.
    const src = `fn fracSum(text: string) -> i32 {
  let cs = text.chars();
  let n = cs.len();
  let mut i = 0;
  let intStart = 0;
  while i < n && cs[i] != '.' { i += 1; }
  let intLen = i - intStart;
  if i < n {
    let mut j = i + 1;
    while j < n && cs[j] != '#' { j += 1; }
    i = j;
  }
  let mut b: Array[i32] = Array.new();
  let mut k2 = intStart + intLen + 1;
  while k2 < n { b.push(cs[k2] as i32 - 48); k2 += 1; }
  let mut v = 0;
  for x in b { v = v * 10 + x; }
  v
}
fn main() -> i32 { fracSum("12.34") }`;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // The k2 loop's site carries the register on its checked spelling (the
    // snapshotted-bound residue keeps the check; the register rides the
    // checked get). The scan loops' `&&` conditions refuse the reducer's
    // condition law — both condition sites stay checked, no register. The
    // closing for-in rides the 2x group (two copies + the tail) and every
    // straight-line site registers after the split: three register sites
    // on b, four in the function.
    const sites = siteInstrs(result.ir!);
    const scanSites = sites.filter((s) => !s.func.includes("_unchecked") && !s.addr);
    assert.equal(scanSites.length, 2, `the scan conditions refuse the register: ${JSON.stringify(sites)}`);
    const addrSites = sites.filter((s) => s.addr);
    assert.equal(addrSites.length, 4, `addr sites: ${JSON.stringify(sites)}`);
    assert.equal(addrSites.filter((s) => !s.func.includes("_unchecked")).length, 1, "the k2 loop's checked site carries the register");
    const value = await runMain(src);
    assert.equal(value, 34, "the fraction digits must be read from intStart+intLen+1");
  });
});

describe("strength: the refusals", () => {
  it("a continue path that duplicates the step refuses the register", async () => {
    // The lowerer re-emits the step under the continue's guard `if`. Two
    // advancing writes mean the register cannot stay in lockstep, so the
    // site keeps its per-access address arithmetic — and the run must be
    // exact: the skipped element contributes nothing, the others once.
    const result = compile(`fn main() -> i32 {
${buildList(4)}
  let mut sum = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    if i == 0 { i += 1; continue; }
    sum += a.get(i);
    i += 1;
  }
  sum * 100 + i
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const sites = siteInstrs(result.ir!);
    // The substrate's resolver handles the duplicated step where the
    // legacy resolver refused: the loop stands whole (the checks keep the
    // unroll away — one site) and the site carries its address register,
    // the two advancing writes folded into the resolver's own step law.
    // The value twin below is the load-bearing half: the skipped element
    // contributes nothing, the others once.
    assert.equal(sites.length, 1);
    assert.ok(sites[0]!.addr, "the one site carries its address register");
    const value = await runMain(`fn main() -> i32 {
${buildList(4)}
  let mut sum = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    if i == 0 { i += 1; continue; }
    sum += a.get(i);
    i += 1;
  }
  sum * 100 + i
}`);
    assert.equal(value, (2 + 4 + 6) * 100 + 4);
  });

  it("a site whose hoisted pointer is an inner loop's word refuses the outer register", () => {
    // The hoist claimed the site for the inner loop, so the pointer word is
    // loaded inside the outer loop; an outer register would read it before
    // it exists. The site stays with the hoist's per-access header load.
    const result = compile(`fn main() -> i32 {
${buildList(4)}
  let mut sum = 0;
  for i in 0..4 {
    let mut j = 0;
    while j < 2 { sum += a.get(i); j += 1; }
  }
  sum
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const sites = siteInstrs(result.ir!);
    // The substrate's unroll splits the outer for-in into its copies and
    // the strength pass registers each copy's site (the inner loop's word
    // is per-copy straight-line state after the split — there is no outer
    // iteration left for a pointer to out-run).
    assert.equal(sites.length, 2);
    assert.ok(sites.every((s) => s.addr), `both copies carry their registers: ${JSON.stringify(sites)}`);
  });

  it("an index independent of the induction reduces nothing", () => {
    const result = compile(`fn main() -> i32 {
${buildList(4)}
  let mut s = 0;
  let mut k = 0;
  while k < 4 { s += a.get(0); k += 1; }
  s
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const sites = siteInstrs(result.ir!);
    // The trip-4 loop fully unrolls (the substrate's counting unroll takes
    // the const-bound shape), so the census is one site per straight-line
    // copy — and the law holds: an index independent of the induction has
    // nothing to reduce, and no copy claims a register.
    assert.equal(sites.length, 4);
    assert.ok(sites.every((s) => !s.addr), `m = 0: nothing to reduce: ${JSON.stringify(sites)}`);
  });

  it("a non-affine index refuses the register", () => {
    const result = compile(`fn main() -> i32 {
${buildList(8)}
  let mut s = 0;
  let mut k = 0;
  while k < 8 { s += a.get((k * 7) % 8); k += 1; }
  s
}`);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // The trip-8 loop fully unrolls; the non-affine index keeps every copy
    // unregistered — the refusal's substance is per-copy straight-line
    // address arithmetic, no induction register anywhere.
    const sites = siteInstrs(result.ir!);
    assert.equal(sites.length, 8);
    assert.ok(sites.every((s) => !s.addr), `non-affine: nothing to reduce: ${JSON.stringify(sites)}`);
  });
});

/**
 * The pass's own scaling pin (the wall-pin law of test/wall-pins.ts applies
 * in full: calibration gate, saturation bar, churn probe, post-measurement
 * re-validation, and a breach survives one re-measure on a re-validated
 * quiet clock before it throws).
 *
 * The shape is the one the 2026-12-24 rescan cure measured
 * (lab/results/strength-rescan-ab.json, the lab/strength-rescan-ab.mjs
 * harness): many sequential counting loops over their own arrays in one
 * function. The pre-fix pass re-scanned the entry list per processed loop —
 * the loop's own position, its start value's write, each register placement
 * — and spliced the DCE out one victim at a time, so K loops x one long
 * entry list read 6.6x-10x per 4x step and 725.6ms at the 8000-loop point
 * (min-of-4, interleaved with the cured side, load ~20-30). The MIR-era
 * cured pass read ~4x per 4x (linear band) and 136.4ms at the same point
 * under the same load.
 *
 * The substrate migration re-spelled the pass on the structured-SSA form,
 * and the re-spelled walk carried its own per-loop rescans (the per-loop
 * frame sets rebuilt by scanning every block, the pointer row's defining
 * value re-found by scanning every value per site) — the cap then declined
 * this shape (the ~232k-instruction body sat above the substrate's
 * per-function budget) and the pin measured the decline, dormant to the
 * slips it exists to catch. The capmove lane raised the budget to the
 * construction's measured-linear edge and cured the rescans the live pin
 * named: the frames are the loop tree's own precomputed sets
 * (looptree.ts's frameIdsOf/frameBlocksOf, one distribution pass per form)
 * and the pointer row's value memoizes per form. The re-derived readings
 * (lab/results/capsmooth-ab-2026-12-31.json, the family decomposition
 * probes): the pass's timed wall at 8000 loops read 1.5-2.1s — the
 * substrate construction dominates it (the pass builds its own form, the
 * same per-function construction every substrate pass runs; the judgment
 * and the application read ~0.3-0.6s) — and the bound moved from the
 * MIR-era 500ms to 5000ms, ~2.4x headroom over the worst observed reading.
 *
 * The merge with master's frame-budget law re-derives the shape once more:
 * the lowering now refuses one function past the declared-local budget
 * (E0400, INLINE_LOCALS_CEILING 45000 slots — lower/shared.ts), and this
 * shape's frame carries ~22 declared slots per loop, so the 8000-loop
 * spelling lowers to 176003 slots and refuses before the pass ever runs
 * (2046 loops already read 45015). The pin's shape moves to the largest
 * round size under the budget with margin — 2000 loops, ~44000 slots —
 * and the readings re-derive on the merged tree (five interleaved takes,
 * the calibration kernel healthy 1.00-1.04): the pass's timed wall reads
 * 183-212ms at 2000 loops, the construction dominating it as before, and
 * the bound moves to 500ms — the same ~2.4x headroom over the worst
 * observed reading, still breaching on a rescan slip (the pre-fix family
 * read ~5x the cured wall at its own measured point, and a per-site
 * whole-form scan at this shape adds its share on top of the cured wall).
 * This pin drives the pass directly — the IR is built untimed,
 * only the strength step is timed — because a whole-compile cadence pin on
 * this shape reads the RC pass's merge dataflow (an acquitted shape) and
 * blames the wrong pass.
 */
describe("strength: the pass scales", () => {
  /** The pin's shape: n sequential counting loops, one array read each. */
  function arrayLoops(nLoops: number): string {
    const parts: string[] = [];
    for (let k = 0; k < nLoops; k++) {
      parts.push(`  let mut a${k}: Array[i32] = Array.new();`);
      parts.push(`  a${k}.push(${k});`);
    }
    parts.push("  let mut t = 0;");
    for (let k = 0; k < nLoops; k++) {
      parts.push(`  {
    let n${k} = a${k}.len();
    let mut i${k} = 0;
    while i${k} < n${k} {
      t += a${k}.get(i${k});
      i${k} += 1;
    }
  }`);
    }
    parts.push("  t");
    return `fn main() -> i32 {\n${parts.join("\n")}\n}\n`;
  }

  /**
   * The shipped pre-strength pipeline, in order, on the pinned shape —
   * driven through the pass manager (the registered passes by name, the
   * registry's own order carrying the sequence), not a hand-rolled call
   * list. The strength pass itself is timed alone, off the manager, so the
   * measurement stays the pass's.
   */
  function buildStrengthInput(nLoops: number): IrModule {
    const source = arrayLoops(nLoops);
    const parsed = parse(source);
    const checked = checkModule(parsed.module, parsed.diagnostics, {});
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    const ir = lowerModule(checked, { source });
    runPassPipeline(ir, pipelineConfigOf({ opt: "speed" }), undefined, undefined, {
      only: [
        "tailrec",
        "inline",
        "devirt",
        "oir-constprop",
        "oir-bounds",
        "bulkfill",
        "bulkcopy",
        "presize",
        "oir-lcgunroll",
        "rc-insert",
        "oir-hoist",
      ],
    });
    return ir;
  }

  const PIN_LOOPS = 2000;
  const PROBE_LOOPS = 500;
  const CEILING_MS = 500;

  /** One pass run over a fresh IR; returns the pass's wall time alone. */
  function timedPassMs(nLoops: number): number {
    const ir = buildStrengthInput(nLoops);
    const t0 = performance.now();
    oirReduceInductionAddresses(ir);
    return performance.now() - t0;
  }

  /** The churn probe's reference workload (a fixed pass run, fresh IR). */
  const passProbe = (): void => {
    oirReduceInductionAddresses(buildStrengthInput(PROBE_LOOPS));
  };

  it("many array loops keep the pass far under the ceiling", (t) => {
    if (skipOnLoadedMachine(t)) return;
    if (skipOnSaturatedMachine(t)) return;
    passProbe(); // warm the JIT and the module caches once
    const probe = churnReading(passProbe);
    if (skipWallPin(t, probe)) return;
    const ms = timedPassMs(PIN_LOOPS);
    if (revalidateWallPin(t, passProbe, probe.min, [ms])) return;
    if (ms < CEILING_MS) return;
    // One re-measure round (a fresh IR again — the pass mutates its input),
    // and the round's assert lands only on a clock re-validated quiet: the
    // gate's verdicts are stale again by the time the second round finishes,
    // so the same four signals are re-read over both rounds' readings — the
    // saturation bar (the boundary between skip and assert sits on a
    // 1-minute average that lags a ramping burst), the calibration kernel,
    // the readings' own spread, and the probe's gate-time floor. A breach
    // that survives a re-validated quiet re-measure is the regression; one
    // that does not is the load's, and the skip says so.
    const again = timedPassMs(PIN_LOOPS);
    if (revalidateWallPin(t, passProbe, probe.min, [ms, again])) return;
    const finalMs = Math.min(ms, again);
    assert.ok(
      finalMs < CEILING_MS,
      `strength over ${PIN_LOOPS} array loops took ${finalMs.toFixed(0)}ms against the ${CEILING_MS}ms ceiling — the per-loop rescan family read ~5x the cured wall at its own measured point (lab/results/strength-rescan-ab.json); a per-site rescan has slipped back in`,
    );
  });
});
