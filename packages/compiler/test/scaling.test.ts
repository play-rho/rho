import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { compile } from "../src/index.js";
import { performance } from "node:perf_hooks";
import { churnReading, skipOnLoadedMachine, skipWallPin } from "./wall-pins.js";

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
 * The wall-pin law (wall-pins.ts) applies in both of its guards: the min
 * estimator holds against spikes, not against a machine that never has a
 * free core, and the flat ceilings (600ms over ~77ms of quiet work, 5s over
 * ~1.2s) are ratio-free and do drift under sustained parallel builds. So
 * every wall-asserting test here opens with the CALIBRATION gate — a
 * fixed-instruction integer kernel timed against wall-pins.ts's quiet
 * anchor, BEFORE any compile, catching the uniform slowdown a spread probe
 * cannot see — then the churn probe (a cheap reference compile; on a
 * churning machine it skips cleanly and returns before timing anything).
 * `RHO_WALLPINS=1` (the explicit quiet leg) bypasses the churn probe and
 * always asserts on a calibrated-healthy machine; the calibration skip is
 * the one guard it cannot force past (see wall-pins.ts's header).
 */

const ABSOLUTE_CEILING_MS = 5_000;
const SCALE_FACTOR = 4;
const RATIO_LIMIT = 10;
const RATIO_SLACK_MS = 50;
const ROUNDS = 3;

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
 * The wall gate every wall-asserting test here opens with, in order:
 * calibration (the uniform-slowdown guard, timed on raw JS arithmetic
 * before this process compiles anything, so a compile regression cannot
 * reach it), then one warm-up compile (so the probe reps compare warm
 * costs), then the churn reading (the spread guard). Returns true when the
 * machine is loaded or churning and the pin was skipped — ALWAYS pair with
 * an immediate return: `if (scalingWallGate(t)) return;`
 */
function scalingWallGate(t: TestContext): boolean {
  if (skipOnLoadedMachine(t)) return true;
  const probe = () => {
    const r = compile(PROBE_SOURCE);
    assert.equal(r.ok, true, JSON.stringify(r.diagnostics));
  };
  probe();
  return skipWallPin(t, churnReading(probe));
}

/** Median full-compile wall time of `source` over `rounds` runs. */
function medianCompileMs(source: string, rounds = ROUNDS): number {
  const times: number[] = [];
  for (let i = 0; i < rounds; i++) {
    const start = performance.now();
    const result = compile(source);
    times.push(performance.now() - start);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.wasm !== undefined);
  }
  return times.sort((a, b) => a - b)[Math.floor(rounds / 2)]!;
}

function assertScalingCadence(name: string, make: (n: number) => string, base: number): void {
  const small = make(base);
  const large = make(base * SCALE_FACTOR);
  // Warm up JIT and module caches once per size before timing anything.
  medianCompileMs(small, 1);
  medianCompileMs(large, 1);
  const smallTimes: number[] = [];
  const largeTimes: number[] = [];
  for (let i = 0; i < ROUNDS; i++) {
    // Alternate so a load spike hits both sizes, not just one.
    smallTimes.push(medianCompileMs(small, 1));
    largeTimes.push(medianCompileMs(large, 1));
  }
  // The min of each set: load inflates readings, never deflates them, so
  // the fastest observed run is the closest to the true cost.
  const smallMs = Math.min(...smallTimes);
  const largeMs = Math.min(...largeTimes);
  assert.ok(largeMs < ABSOLUTE_CEILING_MS, `${name}: compile took ${largeMs.toFixed(0)}ms, over the ${ABSOLUTE_CEILING_MS}ms ceiling`);
  const limit = RATIO_LIMIT * smallMs + RATIO_SLACK_MS;
  assert.ok(
    largeMs <= limit,
    `${name}: compiling ${base * SCALE_FACTOR} units took ${largeMs.toFixed(0)}ms vs ${smallMs.toFixed(0)}ms at ${base} — that is ${(largeMs / smallMs).toFixed(1)}x for ${SCALE_FACTOR}x the size; a quadratic pass has slipped in`,
  );
}

describe("compile scaling cadence", () => {
  it("many-functions scales without a quadratic blowup", (t) => {
    if (scalingWallGate(t)) return;
    assertScalingCadence("many-functions", manyFunctions, 400);
  });

  it("big-match scales without a quadratic blowup", (t) => {
    if (scalingWallGate(t)) return;
    assertScalingCadence("big-match", bigMatch, 500);
  });

  it("a duplicated-arm match stays far under the ceiling", (t) => {
    // Every arm after the first fires the unreachable warning, so this fails
    // loudly if the warning pass degrades into per-arm prefix rescans.
    if (scalingWallGate(t)) return;
    const start = performance.now();
    const result = compile(duplicateMatch(2000));
    const ms = performance.now() - start;
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(
      ms < ABSOLUTE_CEILING_MS,
      `duplicated-arm match took ${ms.toFixed(0)}ms, over the ${ABSOLUTE_CEILING_MS}ms ceiling`,
    );
  });

  it("generic-heavy scales without a quadratic blowup", (t) => {
    if (scalingWallGate(t)) return;
    assertScalingCadence("generic-heavy", genericHeavy, 400);
  });

  it("string-heavy scales without a quadratic blowup", (t) => {
    if (scalingWallGate(t)) return;
    assertScalingCadence("string-heavy", stringHeavy, 400);
  });

  it("wide-struct literals scale without a quadratic blowup", (t) => {
    // The checker and the lowerer used to rescan the field list per written
    // field (O(F^2) per literal); both now use a name->index memo on the
    // struct def. Median at the 16000-field point for calibration: 77ms with
    // the memo, 938ms with the per-field scans (2026-12-13, best-of-5).
    if (scalingWallGate(t)) return;
    assertScalingCadence("wide-struct", wideStruct, 1000);
  });

  it("a 16000-field struct literal compiles well under a sixth of a second", (t) => {
    // Flat pin for the memo fix, tighter than the ratio alarm above: the
    // pre-fix build measured 938ms at this size (2026-12-13, best-of-5,
    // per-field `fields.find` scans); the memo build measures 77ms, so the
    // bound keeps ~7x headroom over current behavior while failing loudly if
    // the scans ever come back.
    if (scalingWallGate(t)) return;
    const start = performance.now();
    const result = compile(wideStruct(16000));
    const ms = performance.now() - start;
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(
      ms < 600,
      `16000-field struct literal took ${ms.toFixed(0)}ms; the pre-memo build measured ~938ms here`,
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
    // load even a healthy queue breaches it, so the churn guard runs
    // first and the pin skips-and-returns on a loaded machine
    // (RHO_WALLPINS=1 forces it on a quiet leg).
    if (scalingWallGate(t)) return;
    const start = performance.now();
    const result = compile(manyInstances(8000));
    const ms = performance.now() - start;
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(
      ms < ABSOLUTE_CEILING_MS,
      `24000-instance compile took ${ms.toFixed(0)}ms, over the ${ABSOLUTE_CEILING_MS}ms ceiling`,
    );
  });

  it("instance-heavy compiles scale without a quadratic blowup", (t) => {
    if (scalingWallGate(t)) return;
    assertScalingCadence("instance-heavy", manyInstances, 2000);
  });
});
