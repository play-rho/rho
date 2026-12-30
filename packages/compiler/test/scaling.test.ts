import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { compile } from "../src/index.js";
import { performance } from "node:perf_hooks";
import {
  compileInflatedOverAnchor,
  compileInflationSkipMessage,
  churnReading,
  revalidateWallPin,
  skipOnLoadedMachine,
  skipOnReloadedMachine,
  skipOnSaturatedMachine,
  skipWallPin,
} from "./wall-pins.js";

/**
 * A cheap compile-time scaling guard, wired from `tools/compile-scaling.mjs`.
 * The probe measures shapes precisely; this test only asserts the cadence:
 * compiling a shape at size 4N must stay within a generous factor of size N,
 * so an accidental O(n^2) pass regression fails loudly in CI, while a shared
 * machine's noise cannot trip it. Bounds are deliberately loose — this is a
 * smoke alarm, not a benchmark. Every shape must also stay far under a flat
 * 5-second ceiling, catching constant-factor blowups regardless of ratios.
 *
 * Each shape is timed `ROUNDS` times, alternating sizes so one load spike
 * hits both, and the comparison uses the MINIMUM of each set: background
 * load only ever inflates a wall-clock reading, never deflates it below the
 * true cost, so the min of a few runs is the load-robust estimator (a median
 * still folds a spike that lands on the deciding round — this failed once
 * that way on a concurrently loaded machine).
 *
 * The wall-pin law (wall-pins.ts) applies in its guards: the min
 * estimator holds against spikes, not against a machine that never has a
 * free core, and the flat ceilings (600ms over ~77ms of quiet work, 5s over
 * ~1.2s) are ratio-free and do drift under sustained parallel builds. So
 * every wall-asserting test here opens with the CALIBRATION gate — a
 * fixed-instruction integer kernel timed against wall-pins.ts's quiet
 * anchor, BEFORE any compile, catching the uniform slowdown a spread probe
 * cannot see — then the churn probe (a cheap reference compile; on a
 * churning machine it skips cleanly and returns before timing anything),
 * and finally the COMPILE ANCHOR: the probe's fastest rep against its own
 * quiet reference (PROBE_QUIET_ANCHOR_MS, recorded below next to the
 * measurements it came from). The anchor is the guard for the shape the
 * kernel cannot see — same-priority load that leaves the kernel at ~1.0x
 * while every compile inflates uniformly (the darwin corner: no churn
 * spread, and the gate floor itself is inflated, so no floor drift either);
 * observed live, a probe compile read 8.4x its anchor while the kernel
 * held its quiet band. Like the kernel calibration it is calibration-class:
 * no force flag bypasses it.
 * Those verdicts are seconds stale by the time a pin here asserts (the
 * cadence pins compile for ten seconds and more between probe and bounds),
 * and a build burst landing inside that window inflates every deciding
 * round together — no spread for a probe to see, the gate long passed.
 * That failure was observed for real: the instance-heavy ceiling red at
 * 7567ms against its 5000ms bound while the same pin's gate probe read
 * quiet seconds earlier. So every pin re-validates the clock immediately
 * before it asserts (wall-pins.ts's revalidateWallPin: the 1-minute load
 * average against the saturation bar, a kernel re-read, the pin's own
 * round times spread-checked, the gate's probe re-run against its
 * gate-time floor), and a bound that BREACHES does not throw on the
 * first reading — it skips on load, or takes re-measure rounds on a
 * re-validated quiet clock (min across readings: load inflates a reading,
 * never deflates it) and throws only a breach that survives them. The
 * ceilings therefore still bite a real regression exactly as they did on
 * a quiet machine.
 * `RHO_WALLPINS=1` (the explicit quiet leg) bypasses the spread-class
 * guards and always asserts on a calibrated-healthy machine; the
 * calibration skips are the one guard class it cannot force past (see
 * wall-pins.ts's header).
 */

const ABSOLUTE_CEILING_MS = 5_000;
const SCALE_FACTOR = 4;
const RATIO_LIMIT = 10;
const RATIO_SLACK_MS = 50;
const ROUNDS = 3;

/**
 * The gate probe's quiet anchor: how fast wideStruct(4000) compiles on the
 * reference machine class with nothing else running. Derived from this
 * file's own recorded measurements — the 16000-field point measures 77ms
 * best-of-5 (2026-12-13, post-memo) and this shape's compile cost is
 * linear in fields, so a quarter of the fields reads ~20ms; the anchor
 * carries ~1.5x cross-run headroom over that. When the machine class or
 * the compiler moves these numbers, re-measure and update this one line,
 * exactly like the calibration kernel's anchor in src/calibration.ts.
 */
const PROBE_QUIET_ANCHOR_MS = 30;

/**
 * The compile anchor's guard factor. The flat ceilings below carry ~8x
 * headroom over quiet work, so inflation up to ~4.7x (the anchor's
 * threshold, 3x over the ~1.5x-headroomed anchor) cannot manufacture a
 * false red and the pins keep running and biting; past it, every reading
 * is load's product and the gate skips. This is the guard for the shape
 * the calibration kernel cannot see: same-priority load that leaves the
 * kernel at ~1.0x while every compile inflates uniformly (the darwin
 * corner, observed live — a probe compile reading 8.4x its anchor while
 * the kernel held its quiet band).
 */
const PROBE_INFLATION_FACTOR = 3;

function manyFunctions(nFns: number): string {
  const parts: string[] = [];
  for (let i = 0; i < nFns; i++) {
    parts.push(`fn compute_${i}(a: i32, b: i32) -> i32 {
  let x = a * ${i + 1} + b;
  let y = x % 1000;
  let mut acc = 0;
  for j in 0..y {
    if j % 3 == 0 {
      acc += j;
    } else if j % 3 == 1 {
      acc -= j / 2;
    } else {
      acc += j * 2;
    }
  }
  return acc + x - y;
}`);
  }
  const calls = Array.from({ length: nFns }, (_, i) => `  total += compute_${i}(i, ${i});`).join("\n");
  parts.push(`fn main() -> i32 {
  let mut total = 0;
  for i in 0..${nFns} {
${calls}
  }
  return total;
}`);
  return parts.join("\n\n");
}

function bigMatch(nArms: number): string {
  const arms = Array.from({ length: nArms }, (_, i) => `    ${i} => { return ${i} * 3; }`).join("\n");
  return `fn classify(x: i32) -> i32 {
  match x {
${arms}
    _ => { return -1; }
  }
}
fn main() -> i32 { return classify(7); }`;
}

/** A dispatch whose arms all duplicate one literal, so every arm after the first warns. */
function duplicateMatch(nArms: number): string {
  const arms = Array.from({ length: nArms }, () => `    5 => { return 5; }`).join("\n");
  return `fn classify(x: i32) -> i32 {
  match x {
${arms}
    _ => { return -1; }
  }
}
fn main() -> i32 { return classify(5); }`;
}

function genericHeavy(nInstances: number): string {
  const parts = [`struct Box[T] { v: T }`, `impl Box[T] { fn get(self) -> T { return self.v; } }`];
  const calls: string[] = [];
  for (let i = 0; i < nInstances; i++) {
    parts.push(`fn wrap_${i}(x: i32) -> i32 {
  let b = Box[i32] { v: x + ${i} };
  let s = "v=${i}";
  return b.get() + s.len();
}`);
    calls.push(`  total += wrap_${i}(i);`);
  }
  parts.push(`fn main() -> i32 {
  let mut total = 0;
  for i in 0..${nInstances} {
${calls.join("\n")}
  }
  return total;
}`);
  return parts.join("\n\n");
}

function stringHeavy(nLines: number): string {
  const parts: string[] = [];
  for (let i = 0; i < nLines; i++) {
    // \${...} stays a rho interpolation inside the emitted program.
    parts.push(`fn greet_${i}(name: string) -> string {
  let n = name.len() + ${i};
  let line = "hello " + name + "!" + "x=" + "hey there \${n}";
  return line + line;
}`);
  }
  parts.push(`fn main() -> i32 { return greet_0("a").len(); }`);
  return parts.join("\n\n");
}

/** A string-scrutinee match whose every arm is a literal test: the wide
 * chain whose per-arm pattern literals are heap-typed temps riding the i32
 * lane — the shape the temp pool's heap gate and the repair's chain union
 * are pinned against (see the string-chain pin below). */
function stringChainMatch(nArms: number): string {
  const arms = Array.from({ length: nArms }, (_, i) => `    "${i}" => { sink += ${i}; }`).join("\n");
  return `fn main() -> i32 {
  let mut sink = 0;
  let nm = "7";
  match nm {
${arms}
    _ => { sink += 0; }
  }
  sink
}`;
}

/** A struct with n fields and one literal naming every field (plus 3 reads). */
function wideStruct(nFields: number): string {
  const decl = `struct S { ${Array.from({ length: nFields }, (_, i) => `f${i}: i32`).join(", ")} }`;
  const lit = `  let s = S { ${Array.from({ length: nFields }, (_, i) => `f${i}: ${i}`).join(", ")} };`;
  return `${decl}
fn main() -> i32 {
${lit}
  let mut acc = 0;
  acc += s.f0;
  acc += s.f1;
  acc += s.f${nFields - 1};
  acc
}`;
}

/**
 * One function holding many small loops over a wide fill/copy field. Each
 * block adds a fill loop (a local-bound store loop, the shape the unswitch
 * bound gate walks) and a copy/read loop (a get-only loop with a +2 step, so
 * the unroll step gate refuses it without consuming the per-function rewrite
 * cap). Both loops are rejected at candidate gates rather than rewritten, so
 * the field stays wide through the whole discovery walk.
 */
function wideFillCopyField(n: number): string {
  const parts = [
    "fn main() -> i32 {",
    "  let mut field: Array[i32] = Array.new(256, 0);",
    "  let mut acc = 0;",
    "  let fillSpan = 8;",
    "  let copySpan = 65;",
    "  let mut i = 0;",
    "  let mut j = 0;",
  ];
  for (let k = 0; k < n; k++) {
    parts.push(`  i = 0;
  while i < fillSpan {
    field[i] = ${k};
    i += 1;
  }
  j = 0;
  while j < copySpan {
    acc += field[j];
    j += 2;
  }`);
  }
  parts.push("  field[0] + acc", "}");
  return parts.join("\n");
}

/**
 * One monomorphized instance per distinct nominal struct: each `use_i` calls
 * the generic `wrap`, which calls the generic `id`, so checking enqueues ~3
 * bodies per function and the monomorphization queue drains tens of
 * thousands of instances.
 */
function manyInstances(nFns: number): string {
  const parts: string[] = [];
  for (let i = 0; i < nFns; i++) parts.push(`struct S${i} { v: i32 }`);
  parts.push(`fn id[T](x: T) -> T { return x; }`);
  for (let i = 0; i < nFns; i++) parts.push(`fn use${i}(s: S${i}) -> i32 { return wrap(s).v; }`);
  parts.push(`fn wrap[T](x: T) -> T { return id(x); }`);
  const calls = Array.from({ length: nFns }, (_, i) => `  total += use${i}(S${i} { v: ${i} });`).join("\n");
  parts.push(`fn main() -> i32 {
  let mut total = 0;
${calls}
  total
}`);
  return parts.join("\n\n");
}

/**
 * The churn-probe workload: a moderate compile (~20ms quiet) — big enough
 * that a scheduling gap shows in its spread, small enough that five runs
 * cost about a tenth of a second per test.
 */
const PROBE_SOURCE = wideStruct(4000);

/**
 * The gate's outcome: the machine read loaded and the pin skipped (the
 * caller returns at once — t.skip() does not stop a test body), or the
 * clock read quiet and `probeMinMs` is the gate probe's fastest rep, the
 * floor the pin's post-measurement re-validation compares against.
 */
type WallGate = { skipped: true } | { skipped: false; probeMinMs: number };

/** One warm probe compile; the churn probe's workload. */
function compileProbe(): void {
  const r = compile(PROBE_SOURCE);
  assert.equal(r.ok, true, JSON.stringify(r.diagnostics));
}

/**
 * The wall gate every wall-asserting test here opens with, in order:
 * calibration (the uniform-slowdown guard, timed on raw JS arithmetic
 * before this process compiles anything, so a compile regression cannot
 * reach it), then one warm-up compile (so the probe reps compare warm
 * costs), then the churn reading (the spread guard).
 */
function scalingWallGate(t: TestContext): WallGate {
  if (skipOnLoadedMachine(t)) return { skipped: true };
  if (skipOnSaturatedMachine(t)) return { skipped: true };
  compileProbe();
  const reading = churnReading(compileProbe);
  if (skipWallPin(t, reading)) return { skipped: true };
  // The compile anchor (a calibration-class guard — the forced leg cannot
  // bypass it): the gate probe's fastest rep against its quiet reference.
  // The kernel above can hold its quiet band under same-priority load
  // while every compile inflates uniformly (the darwin corner — no churn
  // spread, and the floor this gate hands the pins is inflated too, so no
  // drift either); the compile workload's own anchor is the signal.
  if (compileInflatedOverAnchor(PROBE_QUIET_ANCHOR_MS, PROBE_INFLATION_FACTOR, reading.min)) {
    t.skip(compileInflationSkipMessage(PROBE_QUIET_ANCHOR_MS, PROBE_INFLATION_FACTOR, reading.min));
    return { skipped: true };
  }
  return { skipped: false, probeMinMs: reading.min };
}

/** One timed full compile of `source`; asserts the compile succeeded. */
function timedCompileMs(source: string): number {
  const start = performance.now();
  const result = compile(source);
  const ms = performance.now() - start;
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.wasm !== undefined);
  return ms;
}

/**
 * The post-measurement re-validation, run immediately before a pin
 * asserts, is wall-pins.ts's revalidateWallPin — the shared kit every
 * timed pin in the suites uses (the gate's verdict is seconds stale by
 * then, and a burst that lands inside the pin's measurement window is
 * invisible to it). This file hands it the gate's probe workload and its
 * gate-time floor, plus the pin's own round times to spread-check.
 */

/**
 * The single-reading ceiling pin's law: the bound throws only after the
 * clock re-validates quiet AND the re-measure rounds stay over it (min
 * across readings — load inflates a reading, never deflates it). A
 * first-reading breach is load's signature as often as a regression's;
 * a breach that survives quiet re-measures is neither, and throws.
 *
 * One re-measure round is the minimum the min estimator needs, not the
 * whole answer: on the CI runner class (the burst residual's measured
 * history lives in wall-pins.ts's header)
 * the ceiling's headroom over the class's quiet cost is ~2.2x, the leg runs
 * test files in parallel, and a same-priority contention burst lasting tens
 * of seconds spans the measurement AND the first re-measure with the same
 * inflation — ending before the next re-validation reads it. That red was
 * observed live (5,693ms against this 5,000ms bound with the gate and the
 * first re-validation green, 2026-12-26). So the re-measure continues while
 * the clock re-validates quiet and the min still breaches, up to
 * BREACH_REMEASURE_ROUNDS extra readings; the min across them is the
 * verdict. A real regression inflates every reading unconditionally, so
 * the min holds the breach and still throws — the ceiling bites exactly as
 * it did, the burst-shaped false red gets the extra chances the machine
 * needed.
 */
const BREACH_REMEASURE_ROUNDS = 2;

function assertSingleCeiling(
  t: TestContext,
  gate: Extract<WallGate, { skipped: false }>,
  ms: number,
  boundMs: number,
  remeasure: () => number,
  message: (finalMs: number) => string,
): void {
  if (revalidateWallPin(t, compileProbe, gate.probeMinMs)) return;
  if (ms < boundMs) return;
  const readings = [ms];
  for (let i = 0; i < BREACH_REMEASURE_ROUNDS; i++) {
    readings.push(remeasure());
    if (skipOnReloadedMachine(t)) return;
    if (Math.min(...readings) < boundMs) return;
    if (i + 1 < BREACH_REMEASURE_ROUNDS && revalidateWallPin(t, compileProbe, gate.probeMinMs)) return;
  }
  const finalMs = Math.min(...readings);
  assert.ok(finalMs < boundMs, message(finalMs));
}

function assertScalingCadence(
  t: TestContext,
  gate: Extract<WallGate, { skipped: false }>,
  name: string,
  make: (n: number) => string,
  base: number,
): void {
  const small = make(base);
  const large = make(base * SCALE_FACTOR);
  // Warm up JIT and module caches once per size before timing anything.
  timedCompileMs(small);
  timedCompileMs(large);
  const smallTimes: number[] = [];
  const largeTimes: number[] = [];
  for (let i = 0; i < ROUNDS; i++) {
    // Alternate so a load spike hits both sizes, not just one.
    smallTimes.push(timedCompileMs(small));
    largeTimes.push(timedCompileMs(large));
  }
  // The min of each set: load inflates readings, never deflates them, so
  // the fastest observed run is the closest to the true cost.
  const mins = () => ({ smallMs: Math.min(...smallTimes), largeMs: Math.min(...largeTimes) });
  let { smallMs, largeMs } = mins();
  // The re-validation runs before every assertion, passing or not: the
  // rounds were measured on whatever the machine did during them, and the
  // gate's verdict is minutes stale by here.
  if (revalidateWallPin(t, compileProbe, gate.probeMinMs, smallTimes, largeTimes)) return;
  const overLimit = () => largeMs >= ABSOLUTE_CEILING_MS || largeMs > RATIO_LIMIT * smallMs + RATIO_SLACK_MS;
  if (overLimit()) {
    // One more alternating round on a re-validated quiet clock, then the
    // bounds throw on the min across rounds.
    smallTimes.push(timedCompileMs(small));
    largeTimes.push(timedCompileMs(large));
    if (skipOnReloadedMachine(t)) return;
    ({ smallMs, largeMs } = mins());
  }
  assert.ok(largeMs < ABSOLUTE_CEILING_MS, `${name}: compile took ${largeMs.toFixed(0)}ms, over the ${ABSOLUTE_CEILING_MS}ms ceiling`);
  assert.ok(
    largeMs <= RATIO_LIMIT * smallMs + RATIO_SLACK_MS,
    `${name}: compiling ${base * SCALE_FACTOR} units took ${largeMs.toFixed(0)}ms vs ${smallMs.toFixed(0)}ms at ${base} — that is ${(largeMs / smallMs).toFixed(1)}x for ${SCALE_FACTOR}x the size; a quadratic pass has slipped in`,
  );
}

describe("compile scaling cadence", () => {
  it("many-functions scales without a quadratic blowup", (t) => {
    const gate = scalingWallGate(t);
    if (gate.skipped) return;
    assertScalingCadence(t, gate, "many-functions", manyFunctions, 400);
  });

  it("big-match scales without a quadratic blowup", (t) => {
    const gate = scalingWallGate(t);
    if (gate.skipped) return;
    assertScalingCadence(t, gate, "big-match", bigMatch, 500);
  });

  it("a duplicated-arm match stays far under the ceiling", (t) => {
    // Every arm after the first fires the unreachable warning, so this fails
    // loudly if the warning pass degrades into per-arm prefix rescans.
    const gate = scalingWallGate(t);
    if (gate.skipped) return;
    const ms = timedCompileMs(duplicateMatch(2000));
    assertSingleCeiling(
      t,
      gate,
      ms,
      ABSOLUTE_CEILING_MS,
      () => timedCompileMs(duplicateMatch(2000)),
      (finalMs) => `duplicated-arm match took ${finalMs.toFixed(0)}ms, over the ${ABSOLUTE_CEILING_MS}ms ceiling`,
    );
  });

  it("generic-heavy scales without a quadratic blowup", (t) => {
    const gate = scalingWallGate(t);
    if (gate.skipped) return;
    assertScalingCadence(t, gate, "generic-heavy", genericHeavy, 400);
  });

  it("string-heavy scales without a quadratic blowup", (t) => {
    const gate = scalingWallGate(t);
    if (gate.skipped) return;
    assertScalingCadence(t, gate, "string-heavy", stringHeavy, 400);
  });

  it("wide-struct literals scale without a quadratic blowup", (t) => {
    // Without a memo the checker and the lowerer rescan the field list per written
    // field (O(F^2) per literal); both use a name->index memo on the
    // struct def. Median at the 16000-field point for calibration: 77ms with
    // the memo, 938ms with the per-field scans (2026-12-13, best-of-5).
    const gate = scalingWallGate(t);
    if (gate.skipped) return;
    assertScalingCadence(t, gate, "wide-struct", wideStruct, 1000);
  });

  it("a wide fill/copy loop field scales without a quadratic blowup", (t) => {
    const gate = scalingWallGate(t);
    if (gate.skipped) return;
    assertScalingCadence(t, gate, "wide-fill-copy-field", wideFillCopyField, 25);
  });

  it("a 16000-field struct literal compiles well under a sixth of a second", (t) => {
    // Flat pin for the memo fix, tighter than the ratio alarm above: the
    // pre-fix build measured 938ms at this size (2026-12-13, best-of-5,
    // per-field `fields.find` scans); the memo build measures 77ms, so the
    // bound keeps ~7x headroom over current behavior while failing loudly if
    // the scans ever come back.
    const gate = scalingWallGate(t);
    if (gate.skipped) return;
    const ms = timedCompileMs(wideStruct(16000));
    assertSingleCeiling(
      t,
      gate,
      ms,
      600,
      () => timedCompileMs(wideStruct(16000)),
      (finalMs) => `16000-field struct literal took ${finalMs.toFixed(0)}ms; the pre-memo build measured ~938ms here`,
    );
  });

  it("tens of thousands of monomorphized instances stay under the ceiling", (t) => {
    // Safety pin for the instance queue: the checker drains pending
    // instances once per module, and `shift()` made that O(I^2). At ~96k
    // instances the drain cost ~2.9s; the head-cursor FIFO removed it
    // (7518ms -> 4589ms at 32000 use-functions, 2026-12-13). This shape at
    // 8000 use-functions (~24k instances) checks the queue machinery at a
    // size where a re-introduced quadratic would still be visible.
    // The absolute ceiling is a wall claim like any other: under parallel
    // load even a healthy queue breaches it, so the wall gates run first
    // and the pin skips-and-returns on a loaded machine, re-validating
    // before any bound throws (RHO_WALLPINS=1 forces the spread guards on
    // a quiet leg; the calibration skips fire regardless).
    const gate = scalingWallGate(t);
    if (gate.skipped) return;
    const ms = timedCompileMs(manyInstances(8000));
    assertSingleCeiling(
      t,
      gate,
      ms,
      ABSOLUTE_CEILING_MS,
      () => timedCompileMs(manyInstances(8000)),
      (finalMs) => `24000-instance compile took ${finalMs.toFixed(0)}ms, over the ${ABSOLUTE_CEILING_MS}ms ceiling`,
    );
  });

  it("instance-heavy compiles scale without a quadratic blowup", (t) => {
    const gate = scalingWallGate(t);
    if (gate.skipped) return;
    assertScalingCadence(t, gate, "instance-heavy", manyInstances, 2000);
  });

  it("a 300-arm string-match chain compiles whole", () => {
    // The wide string chain's law, not a wall claim: the chain's per-arm
    // temps pool by wasm class, and `string` rides the i32 lane — the pool's
    // mint must read the prim table's heap flag ("heap temps never pool" is
    // the law's own letter), because a pooled heap row is re-minted per arm
    // and the substrate then reconciles one multi-def heap slot at every
    // join of the 300-deep chain. The pre-cure build compiled this shape to
    // a repair whose chain merge doubled per join (2^depth site refs) —
    // an OOM past the V8 default heap, measured 2026-12-31: 254 arms
    // compiled in 215 MiB, 255 arms crossed 10.5 GiB. Completion itself is
    // the assertion: any return of the doubling or the pooled heap row
    // fails loudly here (the compile OOMs or the repair refuses), and the
    // compile stays a fraction of a second on the cured build.
    const result = compile(stringChainMatch(300));
    assert.equal(result.ok, true, `compile failed:\n${result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`);
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
  });
});
