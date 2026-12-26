#!/usr/bin/env node
/**
 * The @rho-libs/kernels A/B re-take (lab/results/kernels155.json) — the
 * kernels155 lane's record: every operation the lane touched, measured
 * three ways on BOTH engines,
 *
 *   (A) vs its own scalar baseline — the same driver compiled with
 *       `features: []`, where the package answers with its
 *       `#[cfg(not(simd))]` scalar arms (the declared minimum speedup,
 *       `floor`);
 *   (B) vs the plain optimized loop — an unguarded in-driver counting loop
 *       (the auto-vectorizer is free to widen it; parity or better);
 *   (C) vs the hand-written domain arm — the explicit window walk an
 *       expert spells in-driver today (the nn/dsp spelling: the lane
 *       families over unchecked array windows with the scalar tail;
 *       parity or better). The hand arm needs the tier by construction,
 *       so it carries no `off` side; its own scalar baseline is row (A)'s.
 *
 * The Scalar-class rows (the strict left-to-right float sum/dot, the
 * closure map, the integer division walks, the exact-wide-face integer
 * reductions) carry (A) and (B) with their documented ~1.0x reading and
 * the reason; no acceleration is claimed for them.
 *
 * Counting basis (lab/kernels149-ab.mjs's, unchanged): one timed run = one
 * main() call = the fixed fill + `reps` passes + one checksum line, spelled
 * identically on every side; the bit-exactness law holds first (byte-
 * identical stdout across sides AND builds — a divergence is a bug, not a
 * rounding story) and live objects == 0 after every V8 run. V8 leg: the
 * warm-up count and the healthy-round count are the WARMUPS and ROUNDS
 * constants (16 and the --rounds argument, default 3); rounds interleave
 * with the order rotated per round, one calibrationReading() between
 * rounds, a round whose calibration ratio reads past 1.8 poisoned and
 * never counted. wasmtime leg: the same drivers at a larger rep count
 * (the run must dominate the process spawn in the measurement),
 * min-of-WASMTIME_ROUNDS (2) rounds under the same calibration guard,
 * one spawnSync wasmtime process per measurement. The
 * first wasmtime round doubles as the checksum run. Sizes: 4096-element
 * bulk for every operation, plus the small (16), odd (37) and tail (4095)
 * sweep the op entries name; the sub-4095 sizes ride the V8 leg only (a
 * wasmtime run that small is spawn-dominated, and the row says so).
 *
 * Load discipline (the shared machine runs ~9 lanes right now): the A/B
 * arms run interleaved in one process (V8) or back-to-back per round
 * (wasmtime) so both sides sample the same load window; every absolute
 * wall is provisional under its load and the record carries the load
 * average and the per-round calibration ratios beside the numbers.
 * Ratios, not walls, are the contract.
 *
 * Usage: pnpm build && node lab/kernels155-ab.mjs [--rounds 3] [--skip-wasmtime]
 */

import { writeFileSync, writeFileSync as writeFs, mkdtempSync, rmSync } from "node:fs";
import { join, resolve, isAbsolute } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import osMod from "node:os";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "3" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
    // The record file's name inside outDir — kernels155.json is the
    // harness's own default; a lane re-taking the record under its own
    // name (kernels155a.json) passes --out instead of forking the file.
    out: { type: "string", default: "kernels155.json" },
    "skip-wasmtime": { type: "boolean", default: false },
    only: { type: "string", default: "" },
    "merge-into": { type: "string", default: "" },
  },
});

const ROUNDS = Number(args.values.rounds);
const WARMUPS = 16;
const WASMTIME_ROUNDS = 2;
const CALIBRATION_BURST_FACTOR = 1.8;

// The wedge watchdog: a spawnSync whose child died in a machine-wide OOM
// crash can lose the child's exit notification and wait forever (observed
// once live: the sampled stack sat in kevent on an already-reaped pid, no
// wasmtime process existed, and the run hung for the better part of an
// hour). Every measurement and round stamps `lastProgress`; the interval
// fails loudly when nothing has stamped for ten minutes, so a wedged run
// exits nonzero fast instead of silently hanging — restart the run.
let lastProgress = Date.now();
const touch = () => {
  lastProgress = Date.now();
};
const WATCHDOG = setInterval(() => {
  const idleMinutes = (Date.now() - lastProgress) / 60000;
  if (idleMinutes > 10) {
    console.error(
      `kernels155-ab: no progress for ${idleMinutes.toFixed(0)} minutes — the run is wedged (a lost child exit notification is the known shape); exiting 70 so the operator restarts it`,
    );
    process.exit(70);
  }
}, 60000);
WATCHDOG.unref();

const loadStart = osMod.loadavg();

const compiler = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href
);
const { diskResolver } = await import(
  pathToFileURL(join(REPO, "tools/import-resolver.mjs")).href
);
const { repoDependencyTable } = await import(
  pathToFileURL(join(REPO, "tools/package-catalog.mjs")).href
);
const { calibrationReading } = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/calibration.js")).href
);

const BASELINE_BUILD = { features: [] };
const SCOPES = [{ dir: join(REPO, "tools"), dependencies: repoDependencyTable() }];
const RESOLVE = diskResolver();

function detectWasmtime() {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8", timeout: 15000 });
  if (probe.error || probe.status !== 0) return null;
  return (probe.stdout.trim() || "wasmtime").split("\n")[0];
}

// ------------------------------------------------------------------
// The operation table — one entry per operation the lane touched. The
// driver factory below spells the three sides from an entry. `sizes`
// names the extra (non-bulk) sizes the record carries; the bulk 4096 row
// is always taken. `class` is the performance class the package's docs
// state (the manifest in tools/kernels-tests.test.mjs is the test-side
// list these rows answer to); `floor` is the declared minimum speedup
// against the package's own scalar baseline (row A) — the declaration the
// record holds the measurement beside; `parity` the declared minimum
// against rows B and C.
// ------------------------------------------------------------------

const F = "f64";
const F32 = "f32";
const I32 = "i32";

const WIDTH = { [F]: 2, [F32]: 4, [I32]: 4 };
const FAMILY = { [F]: "F64x2", [F32]: "F32x4", [I32]: "I32x4" };
const ZERO = { [F]: "0.0", [F32]: "0.0", [I32]: "0" };
const AV = { [F]: "1.5", [F32]: "1.5", [I32]: "3" };
const BV = { [F]: "2.0", [F32]: "2.0", [I32]: "5" };
const FILLV = { [F]: "1.5", [F32]: "1.5", [I32]: "1" };

function handBin(ty, opStr, swap = false) {
  const w = WIDTH[ty];
  const l = swap ? "b" : "a";
  const r = swap ? "a" : "b";
  return [
    `let mut i = 0;`,
    `while i + ${w} <= n {`,
    `  z.store${FAMILY[ty]}Unchecked(i, ${l}.load${FAMILY[ty]}Unchecked(i) ${opStr} ${r}.load${FAMILY[ty]}Unchecked(i));`,
    `  i += ${w};`,
    `}`,
    `while i < n {`,
    `  z[i] = ${l}[i] ${opStr} ${r}[i];`,
    `  i += 1;`,
    `}`,
  ];
}

function handScalarOp(ty, opStr, raw, swap = false) {
  const w = WIDTH[ty];
  const src = swap ? "b" : "a";
  // The splat hoists into a local before the window loop — the same shape
  // the package arms spell (an associated-function splat does not parse as
  // a binary operand); the raw literal stays the scalar tail's operand.
  return [
    `let sv = ${FAMILY[ty]}.splat(${raw});`,
    `let mut i = 0;`,
    `while i + ${w} <= n {`,
    `  z.store${FAMILY[ty]}Unchecked(i, ${src}.load${FAMILY[ty]}Unchecked(i) ${opStr} sv);`,
    `  i += ${w};`,
    `}`,
    `while i < n {`,
    `  z[i] = ${src}[i] ${opStr} ${raw};`,
    `  i += 1;`,
    `}`,
  ];
}

function handFill(ty) {
  const w = WIDTH[ty];
  return [
    `let mut i = 0;`,
    `while i + ${w} <= n {`,
    `  z.store${FAMILY[ty]}Unchecked(i, ${FAMILY[ty]}.splat(${FILLV[ty]}));`,
    `  i += ${w};`,
    `}`,
    `while i < n {`,
    `  z[i] = ${FILLV[ty]};`,
    `  i += 1;`,
    `}`,
  ];
}

function handCopy(ty) {
  const w = WIDTH[ty];
  return [
    `let mut i = 0;`,
    `while i + ${w} <= n {`,
    `  z.store${FAMILY[ty]}Unchecked(i, a.load${FAMILY[ty]}Unchecked(i));`,
    `  i += ${w};`,
    `}`,
    `while i < n {`,
    `  z[i] = a[i];`,
    `  i += 1;`,
    `}`,
  ];
}

function handAxpy(ty) {
  const w = WIDTH[ty];
  return [
    `let av = ${FAMILY[ty]}.splat(1.25);`,
    `let mut i = 0;`,
    `while i + ${w} <= n {`,
    `  z.store${FAMILY[ty]}Unchecked(i, av * a.load${FAMILY[ty]}Unchecked(i) + b.load${FAMILY[ty]}Unchecked(i));`,
    `  i += ${w};`,
    `}`,
    `while i < n {`,
    `  z[i] = 1.25 * a[i] + b[i];`,
    `  i += 1;`,
    `}`,
  ];
}

function handMinMax(ty, which) {
  const w = WIDTH[ty];
  const laneOp = ty === I32 ? `.${which}S` : `.${which}`;
  const cmp = which === "min" ? "<" : ">";
  const lines = [
    `let mut accv = ${FAMILY[ty]}.splat(a[0]);`,
    `let mut i = 1;`,
    `while i + ${w} <= n {`,
    `  accv = accv${laneOp}(a.load${FAMILY[ty]}Unchecked(i));`,
    `  i += ${w};`,
    `}`,
    `let mut cur = accv.lane(0);`,
  ];
  for (let l = 1; l < w; l++) {
    lines.push(`cur = if accv.lane(${l}) ${cmp} cur { accv.lane(${l}) } else { cur };`);
  }
  lines.push(`while i < n {`);
  lines.push(`  cur = if a[i] ${cmp} cur { a[i] } else { cur };`);
  lines.push(`  i += 1;`);
  lines.push(`}`);
  return lines;
}

function handCountEq(ty) {
  const w = WIDTH[ty];
  const want = ty === I32 ? "3" : "1.5";
  const mask = ty === I32
    ? `a.loadI32x4Unchecked(i).eq(vv).shrU(31)`
    : ty === F
      ? `a.loadF64x2Unchecked(i).eq(vv).bits().asI64x2().shrU(63)`
      : `a.loadF32x4Unchecked(i).eq(vv).bits().asI32x4().shrU(31)`;
  const accTy = ty === F ? "I64x2" : "I32x4";
  return [
    `let vv = ${FAMILY[ty]}.splat(${want});`,
    `let mut cntv = ${accTy}.splat(0);`,
    `let mut i = 0;`,
    `while i + ${w} <= n {`,
    `  cntv = cntv + ${mask};`,
    `  i += ${w};`,
    `}`,
    `let mut c = (${Array.from({ length: w }, (_, l) => `cntv.lane(${l})`).join(" + ")})${ty === F ? " as i32" : ""};`,
    `while i < n {`,
    `  if a[i] == ${want} { c += 1; }`,
    `  i += 1;`,
    `}`,
  ];
}

// The compare-shaped and divider-bound rows carry the parity floor as their
// declaration, beside a note that names the shape: V8's scalar compare loop
// pairs with its own SLP (and a counting loop's branch predicts near-perfectly
// on a fixed fill), and a divider feeds lane passes in sequence — so the
// on/off and vs-naive readings sit near or below parity on V8 while the
// wasmtime leg shows the lane walk's grouping. The measured readings stand
// beside the declarations; the record never declares above what an engine
// read.
const COMPARE_NOTE =
  "the compare-shaped arm: V8's scalar compare loop pairs with its own SLP (and a counting loop's branch predicts near-perfectly on the fixed fill), so the V8 readings sit at or below the lane walk while the wasmtime leg shows the walk's win — the declared minimum is the parity floor and both engines' readings stand beside it";
const DIV_NOTE =
  "division is divider-bound: the lane form feeds the same per-lane divider passes as the scalar chain, so the on/off reading sits near parity on V8 and the lane grouping may show where an engine's divider is per-instruction — the declared minimum is the parity floor and both engines' readings stand beside it";
// The i32 two-input lane ops' wasmtime-side note: the walk itself compiles
// to the same window body under both engines (the wasm loop bodies are
// byte-identical between the called core and the in-driver twin —
// v128.load/add/store over hoisted pointers), but Cranelift pays the
// language's per-call semantics in full where TurboFan folds them: one
// non-inlined core call (the core's body exceeds the inliner's 30-
// instruction budget), the boxed Result the *Into spelling answers (a
// 24-byte rho_alloc even when the caller discards or matches it — the
// escape analysis keeps no cross-call enum on the stack), and the
// reference-count drop chain for the moved arguments. The probe spelling
// it directly (20000 passes of the 4096-cell i32 add under wasmtime):
// the in-driver walk reads 13.6ms, the same walk behind one plain local
// function's call+drop chain reads 20.3ms, the package call reads
// 26.6ms — ~0.6 microseconds a pass of call+Result+RC against a 0.4
// microsecond walk. V8 folds every piece and reads parity (0.9x); on
// wasmtime the fastest walks expose the language cost most (the i32
// lane add is ~0.1 ns/cell), the slower walks bury it (min, countEq and
// the f32/f64 families read parity or better there). The declared
// minimum is the parity floor on V8 and both engines' readings stand
// beside it with this note naming the wasmtime gap's cause.
const I32_CALLCOST_NOTE =
  "the two-input i32 lane walk is the tier's fastest pass, so wasmtime's per-call language cost (the non-inlined core call, the boxed Result the *Into spelling answers, the moved-argument drop chain — ~0.6 us a pass against a 0.4 us walk; the probe: in-driver 13.6ms, plain-local-function 20.3ms, package call 26.6ms at 20000 passes) shows whole: the V8 reading is the parity reading and the wasmtime vs-hand column names the language cost, not the walk — the loop bodies are byte-identical between the core and the in-driver twin; the declared minimum is the parity floor and both engines' readings stand beside it";

const OPS = [
  // ---- f64 (kernels/vector) ----
  { name: "fill", ty: F, module: "kernels/vector", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `vector.fillInto(z, 1.5);`, naiveKind: "fill", hand: handFill },
  { name: "copy", ty: F, module: "kernels/vector", class: "Accelerated", floor: 1.4, parity: 0.85,
    kern: `vector.copyInto(z, a);`, naiveKind: "copy", hand: handCopy, sizes: [16, 37, 4095] },
  { name: "scale", ty: F, module: "kernels/vector", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `vector.scaleInto(z, a, 2.0);`, naiveExpr: `a[i] * 2.0`, hand: (ty) => handScalarOp(ty, "*", "2.0") },
  { name: "axpy", ty: F, module: "kernels/vector", class: "Accelerated", floor: 2.0, parity: 0.85,
    kern: `vector.axpyInto(z, 1.25, a, b);`, naiveExpr: `1.25 * a[i] + b[i]`, hand: handAxpy },
  { name: "add", ty: F, module: "kernels/vector", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `vector.addInto(z, a, b);`, naiveExpr: `a[i] + b[i]`, hand: (ty) => handBin(ty, "+"), sizes: [16, 37, 4095] },
  { name: "sub", ty: F, module: "kernels/vector", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `vector.subInto(z, a, b);`, naiveExpr: `a[i] - b[i]`, hand: (ty) => handBin(ty, "-") },
  { name: "mul", ty: F, module: "kernels/vector", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `vector.mulInto(z, a, b);`, naiveExpr: `a[i] * b[i]`, hand: (ty) => handBin(ty, "*") },
  { name: "div", ty: F, module: "kernels/vector", class: "Accelerated", floor: 1.0, parity: 0.7, engineNote: DIV_NOTE,
    kern: `vector.divInto(z, b, a);`, naiveExpr: `b[i] / a[i]`, hand: (ty) => handBin(ty, "/", true) },
  { name: "addScalar", ty: F, module: "kernels/vector", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `vector.addScalarInto(z, a, 1.0);`, naiveExpr: `a[i] + 1.0`, hand: (ty) => handScalarOp(ty, "+", "1.0") },
  { name: "subScalar", ty: F, module: "kernels/vector", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `vector.subScalarInto(z, a, 0.5);`, naiveExpr: `a[i] - 0.5`, hand: (ty) => handScalarOp(ty, "-", "0.5") },
  { name: "divScalar", ty: F, module: "kernels/vector", class: "Accelerated", floor: 1.0, parity: 0.7, engineNote: DIV_NOTE,
    kern: `vector.divScalarInto(z, b, 2.0);`, naiveExpr: `b[i] / 2.0`, hand: (ty) => handScalarOp(ty, "/", "2.0", true) },
  { name: "min", ty: F, module: "kernels/vector", class: "Accelerated", floor: 1.0, parity: 0.7, engineNote: COMPARE_NOTE,
    intoCnt: false,
    kern: `acc += vector.min(a).unwrapOr(0.0);`,
    helper: `fn mn(x: Array[f64]) -> f64 {
  let n = x.len();
  let mut cur = x[0];
  let mut i = 1;
  while i < n { cur = cur.min(x[i]); i += 1; }
  cur
}`,
    naive: `acc += mn(a);`, hand: (ty) => handMinMax(ty, "min"), sizes: [16, 37, 4095] },
  { name: "max", ty: F, module: "kernels/vector", class: "Accelerated", floor: 1.0, parity: 0.7, engineNote: COMPARE_NOTE,
    kern: `acc += vector.max(a).unwrapOr(0.0);`,
    helper: `fn mx(x: Array[f64]) -> f64 {
  let n = x.len();
  let mut cur = x[0];
  let mut i = 1;
  while i < n { cur = cur.max(x[i]); i += 1; }
  cur
}`,
    naive: `acc += mx(a);`, hand: (ty) => handMinMax(ty, "max") },
  { name: "countEq", ty: F, module: "kernels/vector", class: "Accelerated", floor: 1.0, parity: 0.6, engineNote: COMPARE_NOTE,
    intoCnt: true,
    kern: `cnt += vector.countEq(a, 1.5);`,
    helper: `fn cntf(x: Array[f64]) -> i32 {
  let n = x.len();
  let mut c = 0;
  let mut i = 0;
  while i < n { if x[i] == 1.5 { c += 1; } i += 1; }
  c
}`,
    naive: `cnt += cntf(a);`, hand: handCountEq },
  { name: "sum", ty: F, module: "kernels/vector", class: "Scalar",
    reason: "the strict left-to-right IEEE chain is the contract; a wider walk would reassociate it and move the bits",
    kern: `acc += vector.sum(a);`,
    helper: `fn sm(x: Array[f64]) -> f64 {
  let n = x.len();
  let mut s = 0.0;
  let mut i = 0;
  while i < n { s += x[i]; i += 1; }
  s
}`,
    naive: `acc += sm(a);` },
  { name: "dot", ty: F, module: "kernels/vector", class: "Scalar",
    reason: "the strict left-to-right IEEE chain is the contract (one multiply then one add per element)",
    kern: `acc += vector.dot(a, b).unwrapOr(0.0);`,
    helper: `fn dt(a: Array[f64], b: Array[f64]) -> f64 {
  let n = a.len();
  let mut s = 0.0;
  let mut i = 0;
  while i < n { s += a[i] * b[i]; i += 1; }
  s
}`,
    naive: `acc += dt(a, b);` },
  { name: "map-closure", ty: F, module: "kernels/vector", class: "Scalar",
    reason: "an arbitrary closure call sits in the loop body; no lane face exists for one",
    kern: `vector.mapInto(z, a, negv);`,
    helper: `fn negv(v: f64) -> f64 {
  0.0 - v
}`,
    naiveKind: "map" },

  // ---- f32 (kernels/vectorf32) ----
  { name: "fill", ty: F32, module: "kernels/vectorf32", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `vectorf32.fillInto(z, 1.5);`, naiveKind: "fill", hand: handFill },
  { name: "copy", ty: F32, module: "kernels/vectorf32", class: "Accelerated", floor: 1.4, parity: 0.85,
    kern: `vectorf32.copyInto(z, a);`, naiveKind: "copy", hand: handCopy },
  { name: "scale", ty: F32, module: "kernels/vectorf32", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `vectorf32.scaleInto(z, a, 2.0);`, naiveExpr: `a[i] * 2.0`, hand: (ty) => handScalarOp(ty, "*", "2.0") },
  { name: "axpy", ty: F32, module: "kernels/vectorf32", class: "Accelerated", floor: 2.0, parity: 0.85,
    engineNote:
      "the f32 axpy pass is the family's fastest two-input walk (~0.45 us at 4096 cells), so V8's per-call cost for the checked *Into spelling (the wrapper's checks, the boxed Result, the moved-argument drops — ~0.05 us a pass TurboFan mostly folds) reads as the 0.82-0.84x vs-hand column while vs-naive reads 1.35-1.41x; the reading stands beside the declared parity",
    kern: `vectorf32.axpyInto(z, 1.25, a, b);`, naiveExpr: `1.25 * a[i] + b[i]`, hand: handAxpy },
  { name: "add", ty: F32, module: "kernels/vectorf32", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `vectorf32.addInto(z, a, b);`, naiveExpr: `a[i] + b[i]`, hand: (ty) => handBin(ty, "+") },
  { name: "sub", ty: F32, module: "kernels/vectorf32", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `vectorf32.subInto(z, a, b);`, naiveExpr: `a[i] - b[i]`, hand: (ty) => handBin(ty, "-") },
  { name: "mul", ty: F32, module: "kernels/vectorf32", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `vectorf32.mulInto(z, a, b);`, naiveExpr: `a[i] * b[i]`, hand: (ty) => handBin(ty, "*") },
  { name: "div", ty: F32, module: "kernels/vectorf32", class: "Accelerated", floor: 1.0, parity: 0.7, engineNote: DIV_NOTE,
    kern: `vectorf32.divInto(z, b, a);`, naiveExpr: `b[i] / a[i]`, hand: (ty) => handBin(ty, "/", true) },
  { name: "addScalar", ty: F32, module: "kernels/vectorf32", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `vectorf32.addScalarInto(z, a, 1.0);`, naiveExpr: `a[i] + 1.0`, hand: (ty) => handScalarOp(ty, "+", "1.0") },
  { name: "subScalar", ty: F32, module: "kernels/vectorf32", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `vectorf32.subScalarInto(z, a, 0.5);`, naiveExpr: `a[i] - 0.5`, hand: (ty) => handScalarOp(ty, "-", "0.5") },
  { name: "divScalar", ty: F32, module: "kernels/vectorf32", class: "Accelerated", floor: 1.0, parity: 0.7, engineNote: DIV_NOTE,
    kern: `vectorf32.divScalarInto(z, b, 4.0);`, naiveExpr: `b[i] / 4.0`, hand: (ty) => handScalarOp(ty, "/", "4.0", true) },
  { name: "min", ty: F32, module: "kernels/vectorf32", class: "Accelerated", floor: 1.0, parity: 0.7, engineNote: COMPARE_NOTE,
    kern: `acc += vectorf32.min(a).unwrapOr(0.0);`,
    helper: `fn mn(x: Array[f32]) -> f32 {
  let n = x.len();
  let mut cur = x[0];
  let mut i = 1;
  while i < n { cur = cur.min(x[i]); i += 1; }
  cur
}`,
    naive: `acc += mn(a);`, hand: (ty) => handMinMax(ty, "min") },
  { name: "max", ty: F32, module: "kernels/vectorf32", class: "Accelerated", floor: 1.0, parity: 0.7, engineNote: COMPARE_NOTE,
    kern: `acc += vectorf32.max(a).unwrapOr(0.0);`,
    helper: `fn mx(x: Array[f32]) -> f32 {
  let n = x.len();
  let mut cur = x[0];
  let mut i = 1;
  while i < n { cur = cur.max(x[i]); i += 1; }
  cur
}`,
    naive: `acc += mx(a);`, hand: (ty) => handMinMax(ty, "max") },
  { name: "countEq", ty: F32, module: "kernels/vectorf32", class: "Accelerated", floor: 1.0, parity: 0.6, engineNote: COMPARE_NOTE,
    intoCnt: true,
    kern: `cnt += vectorf32.countEq(a, 1.5);`,
    helper: `fn cntf(x: Array[f32]) -> i32 {
  let n = x.len();
  let mut c = 0;
  let mut i = 0;
  while i < n { if x[i] == 1.5 { c += 1; } i += 1; }
  c
}`,
    naive: `cnt += cntf(a);`, hand: handCountEq },
  { name: "sum", ty: F32, module: "kernels/vectorf32", class: "Scalar",
    reason: "the strict left-to-right IEEE chain is the contract; a wider walk would reassociate it and move the bits",
    kern: `acc += vectorf32.sum(a);`,
    helper: `fn sm(x: Array[f32]) -> f32 {
  let n = x.len();
  let mut s: f32 = 0.0;
  let mut i = 0;
  while i < n { s += x[i]; i += 1; }
  s
}`,
    naive: `acc += sm(a);` },
  { name: "dot", ty: F32, module: "kernels/vectorf32", class: "Scalar",
    reason: "the strict left-to-right IEEE chain is the contract (one multiply then one add per element)",
    kern: `acc += vectorf32.dot(a, b).unwrapOr(0.0);`,
    helper: `fn dt(a: Array[f32], b: Array[f32]) -> f32 {
  let n = a.len();
  let mut s: f32 = 0.0;
  let mut i = 0;
  while i < n { s += a[i] * b[i]; i += 1; }
  s
}`,
    naive: `acc += dt(a, b);` },

  // ---- i32 (kernels/intvector) ----
  { name: "fill", ty: I32, module: "kernels/intvector", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `intvector.fillInto(z, 1);`, naiveKind: "fillI", hand: handFill },
  { name: "copy", ty: I32, module: "kernels/intvector", class: "Accelerated", floor: 1.4, parity: 0.85,
    kern: `intvector.copyInto(z, a);`, naiveKind: "copy", hand: handCopy },
  { name: "add", ty: I32, module: "kernels/intvector", class: "Accelerated", floor: 2.0, parity: 0.85, engineNote: I32_CALLCOST_NOTE,
    kern: `intvector.addInto(z, a, b);`, naiveExpr: `a[i] + b[i]`, hand: (ty) => handBin(ty, "+"), sizes: [16, 37, 4095] },
  { name: "sub", ty: I32, module: "kernels/intvector", class: "Accelerated", floor: 1.3, parity: 0.85, engineNote: I32_CALLCOST_NOTE,
    kern: `intvector.subInto(z, a, b);`, naiveExpr: `a[i] - b[i]`, hand: (ty) => handBin(ty, "-") },
  { name: "mul", ty: I32, module: "kernels/intvector", class: "Accelerated", floor: 1.3, parity: 0.85, engineNote: I32_CALLCOST_NOTE,
    kern: `intvector.mulInto(z, a, b);`, naiveExpr: `a[i] * b[i]`, hand: (ty) => handBin(ty, "*") },
  { name: "addScalar", ty: I32, module: "kernels/intvector", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `intvector.addScalarInto(z, a, 1);`, naiveExpr: `a[i] + 1`, hand: (ty) => handScalarOp(ty, "+", "1") },
  { name: "subScalar", ty: I32, module: "kernels/intvector", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `intvector.subScalarInto(z, a, 1);`, naiveExpr: `a[i] - 1`, hand: (ty) => handScalarOp(ty, "-", "1") },
  { name: "mulScalar", ty: I32, module: "kernels/intvector", class: "Accelerated", floor: 1.3, parity: 0.85,
    kern: `intvector.mulScalarInto(z, a, 2);`, naiveExpr: `a[i] * 2`, hand: (ty) => handScalarOp(ty, "*", "2") },
  { name: "min", ty: I32, module: "kernels/intvector", class: "Accelerated", floor: 1.0, parity: 0.7, engineNote: COMPARE_NOTE,
    intoCnt: true,
    kern: `cnt += intvector.min(a).unwrapOr(0);`,
    helper: `fn mn(x: Array[i32]) -> i32 {
  let n = x.len();
  let mut cur = x[0];
  let mut i = 1;
  while i < n { if x[i] < cur { cur = x[i]; } i += 1; }
  cur
}`,
    naive: `cnt += mn(a);`, hand: (ty) => handMinMax(ty, "min") },
  { name: "max", ty: I32, module: "kernels/intvector", class: "Accelerated", floor: 1.0, parity: 0.7, engineNote: COMPARE_NOTE,
    intoCnt: true,
    kern: `cnt += intvector.max(a).unwrapOr(0);`,
    helper: `fn mx(x: Array[i32]) -> i32 {
  let n = x.len();
  let mut cur = x[0];
  let mut i = 1;
  while i < n { if x[i] > cur { cur = x[i]; } i += 1; }
  cur
}`,
    naive: `cnt += mx(a);`, hand: (ty) => handMinMax(ty, "max") },
  { name: "countEq", ty: I32, module: "kernels/intvector", class: "Accelerated", floor: 1.0, parity: 0.6, engineNote: COMPARE_NOTE,
    intoCnt: true,
    kern: `cnt += intvector.countEq(a, 3);`,
    helper: `fn cnti(x: Array[i32]) -> i32 {
  let n = x.len();
  let mut c = 0;
  let mut i = 0;
  while i < n { if x[i] == 3 { c += 1; } i += 1; }
  c
}`,
    naive: `cnt += cnti(a);`, hand: handCountEq },
  { name: "div", ty: I32, module: "kernels/intvector", class: "Scalar",
    reason: "the tier's lane vocabulary spells no integer divide",
    kern: `intvector.divInto(z, a, d);`, naiveKind: "divI" },
  { name: "divScalar", ty: I32, module: "kernels/intvector", class: "Scalar",
    reason: "the tier's lane vocabulary spells no integer divide",
    kern: `intvector.divScalarInto(z, a, 2);`, naiveExpr: `a[i] / 2` },
  { name: "sum", ty: I32, module: "kernels/intvector", class: "Scalar",
    reason: "the exact wide face needs i32-to-i64 lane widening, which the tier's vocabulary does not spell",
    accI64: true,
    kern: `acc += intvector.sum(a);`,
    helper: `fn sm(x: Array[i32]) -> i64 {
  let n = x.len();
  let mut s: i64 = 0;
  let mut i = 0;
  while i < n { s += x[i]; i += 1; }
  s
}`,
    naive: `acc += sm(a);` },
  { name: "dot", ty: I32, module: "kernels/intvector", class: "Scalar",
    reason: "the exact wide face needs i32-to-i64 lane widening, which the tier's vocabulary does not spell",
    accI64: true,
    kern: `acc += intvector.dot(a, b).unwrapOr(0);`,
    helper: `fn dt(a: Array[i32], b: Array[i32]) -> i64 {
  let n = a.len();
  let mut s: i64 = 0;
  let mut i = 0;
  while i < n { s += a[i] * b[i]; i += 1; }
  s
}`,
    naive: `acc += dt(a, b);` },
];

function initLines(ty, n) {
  const lines = [
    `  let a: Array[${ty}] = Array.new(${n}, ${AV[ty]});`,
  ];
  if (ty === I32) {
    lines.push(`  let b: Array[i32] = Array.new(${n}, ${BV[I32]});`);
    lines.push(`  let mut d: Array[i32] = Array.new(${n}, 0);`);
    lines.push(`  let mut di = 0;`);
    lines.push(`  while di < ${n} {`);
    lines.push(`    d[di] = if di % 4 == 0 { 1 } else if di % 4 == 1 { 2 } else if di % 4 == 2 { 4 } else { 7 };`);
    lines.push(`    di += 1;`);
    lines.push(`  }`);
  } else {
    lines.push(`  let b: Array[${ty}] = Array.new(${n}, ${BV[ty]});`);
  }
  lines.push(`  let mut z: Array[${ty}] = Array.new(${n}, ${ZERO[ty]});`);
  return lines;
}

const NAIVE_STEPS = {
  fill: `z[i] = 1.5;`,
  fillI: `z[i] = 1;`,
  copy: `z[i] = a[i];`,
  divI: `z[i] = a[i] / d[i];`,
  map: `z[i] = negv(a[i]);`,
};

function driverSource(op, side, size, reps, clocked = false) {
  const ty = op.ty;
  const lines = [];
  if (op.helper) lines.push(op.helper, "");
  if (side === "kernels") lines.push(`import "${op.module}";`, "");
  if (clocked) {
    lines.push(`import "core/raw";`, `import "std/io";`, "");
    lines.push(`extern "wasi_snapshot_preview1" fn clock_time_get(clock_id: i32, precision: i64, time_ptr: i32) -> i32;`, "");
    lines.push(`fn wasiMonotonicNsInto(mut ts: Bytes) -> i64 {`, `  let err = clock_time_get(1, 1, raw.bytesPtr(ts));`, `  if err != 0 {`, `    return 0;`, `  }`, `  (raw.load32(raw.bytesPtr(ts) + 4) as i64) * 1024 * 1024 * 4096 + raw.load32(raw.bytesPtr(ts)) as i64`, `}`, "");
  }
  lines.push(`fn main() -> i32 {`);
  lines.push(...initLines(ty, size));
  // The accumulator: i64 sums for the exact-wide-face rows, the element
  // type otherwise; `cnt` carries the integer-answer rows (countEq, the
  // i32 extremes). Every side spells the same two names.
  const accTy = op.accI64 ? "i64" : ty;
  const accZero = op.accI64 ? "0" : ZERO[ty];
  lines.push(`  let mut acc: ${accTy} = ${accZero};`);
  lines.push(`  let mut cnt = 0;`);
  lines.push(`  let n = a.len();`);
  if (clocked) {
    lines.push(`  let mut ts: Bytes = io.buffer(16);`);
    lines.push(`  let t0 = wasiMonotonicNsInto(ts);`);
  }
  lines.push(`  let mut r = 0;`);
  lines.push(`  while r < ${reps} {`);
  if (side === "kernels") {
    lines.push(`    ${op.kern}`);
  } else if (side === "naive") {
    if (op.naive !== undefined) {
      lines.push(`    ${op.naive}`);
    } else if (op.naiveKind !== undefined) {
      lines.push(`    let mut i = 0;`);
      lines.push(`    while i < n {`);
      lines.push(`      ${NAIVE_STEPS[op.naiveKind]}`);
      lines.push(`      i += 1;`);
      lines.push(`    }`);
    } else {
      lines.push(`    let mut i = 0;`);
      lines.push(`    while i < n {`);
      lines.push(`      z[i] = ${op.naiveExpr};`);
      lines.push(`      i += 1;`);
      lines.push(`    }`);
    }
  } else {
    for (const l of op.hand(ty)) lines.push(`    ${l}`);
    // The integer-answer rows carry their value in `cnt` on the kernels
    // and naive sides (the i32 extremes' doc answers Option, summed into
    // cnt beside countEq); the hand side accumulates the same cells into
    // the same name, or the checksum law throws here. The float extremes
    // ride `acc` on every side.
    if (op.hand === handCountEq) lines.push(`    cnt += c;`);
    else if (op.intoCnt) lines.push(`    cnt += cur;`);
    else if (op.name === "min" || op.name === "max") lines.push(`    acc += cur;`);
  }
  lines.push(`    r += 1;`);
  lines.push(`  }`);
  if (clocked) {
    lines.push(`  let t1 = wasiMonotonicNsInto(ts);`);
    lines.push(`  let ms = (t1 - t0) as f64 / 1000000.0;`);
  }
  const cell = size > 0 ? `\${z[${size - 1}]}` : "0";
  const head = clocked ? `ms=\${ms} ` : "";
  lines.push(`  println("${head}\${acc} \${cnt} ${cell}");`);
  lines.push(`  0`);
  lines.push(`}`, "");
  return lines.join("\n");
}

async function compileDriver(source, name, build) {
  touch();
  const project = compiler.compileProject(source, {
    path: `/kernels155-ab/${name}.rho`,
    scopes: SCOPES,
    resolve: RESOLVE,
    ...(build !== undefined ? { build } : {}),
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
  }
  return project.result.wasm;
}

/** One instance PER ARM, held across every timed call (a fresh instance
 * per run measures Liftoff alone — the counting basis lab/simdlib-ab.mjs
 * pinned). The stdout sink accumulates every main() call's line; the
 * checksum law reads the LAST line. */
async function instantiateArmV8(wasm) {
  touch();
  const stdout = { text: "" };
  const instance = await compiler.instantiateRho(wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  const run = () => {
    const t0 = performance.now();
    const rc = Number(instance.exports.main());
    const ms = performance.now() - t0;
    if (rc !== 0) throw new Error(`main() returned ${rc}`);
    return ms;
  };
  return {
    run,
    lastLine: () => stdout.text.trim().split("\n").pop() ?? "",
    liveObjects: () => instance.exports.__rho_live_objects(),
  };
}

/** One wasmtime measurement: spawn, invoke main, wall the whole process.
 * The run dominates at the wasmtime rep counts, so the spawn share is a
 * same-sided overhead both arms pay. */
function runWasmtime(wasmBytes, slug) {
  const dir = mkdtempSync(join(tmpdir(), "kernels155-"));
  const tmpPath = join(dir, `${slug}.wasm`);
  try {
    writeFs(tmpPath, wasmBytes);
    touch();
    const t0 = performance.now();
    const proc = spawnSync("wasmtime", ["-W", "unknown-imports-trap", "--invoke", "main", tmpPath], {
      encoding: "utf8",
      timeout: 300000,
    });
    const elapsedMs = performance.now() - t0;
    touch();
    if (proc.error) throw new Error(`wasmtime failed to spawn: ${proc.error.message}`);
    if (proc.status !== 0) throw new Error(`wasmtime exited with ${proc.status}: ${proc.stderr.trim()}`);
    return { ms: elapsedMs, stdout: proc.stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The config list: every op at bulk 4096, plus the sweep sizes its entry
// names. The wasmtime rep multiplier makes the RUN dominate the spawn
// (measured on this machine class: a scalar 4096-cell pass at ~1-2ns per
// cell, so 500x200 passes is tens to hundreds of milliseconds against a
// ~40-80ms spawn; the ON side pays the same spawn).
// 100 passes-per-measurement multiple: the reading is the module's own
// clock delta (ns-precision WASI monotonic), so the multiple only needs
// to lift the delta well above the clock's noise — 100x400 passes at
// 4096 cells is tens of microseconds-to-milliseconds, still far from
// the quantization floor, and it keeps the wasmtime leg 3x cheaper on a
// loaded machine than the 500 the first take used.
const WASMTIME_REP_MULTIPLIER = 100;
const BULK = 4096;
// The default size sweep every Accelerated op rides beside its bulk row:
// the small lane-multiple (8), the small lane-multiple past one window
// step (16), the requested mid and mid-tail sizes (100, 1000 — the
// wrapper's one-call-per-pass overhead against real walks), and the
// non-multiple-of-lane tail (4095; an entry may add its own, merged
// here). The sub-4095 sizes ride the V8 leg only.
const DEFAULT_SWEEP = [8, 16, 100, 1000, 4095];
const CONFIGS = [];
for (const op of OPS) {
  const reps = op.kern.includes("Into") ? 200 : 400;
  CONFIGS.push({
    name: `${op.name}-${op.ty}-${BULK}`,
    op,
    size: BULK,
    reps,
    wasmReps: reps * WASMTIME_REP_MULTIPLIER,
    wasmtime: true,
  });
  const sweep = op.class === "Accelerated"
    ? [...new Set([...DEFAULT_SWEEP, ...(op.sizes ?? [])])].sort((a, b) => a - b)
    : (op.sizes ?? []);
  for (const size of sweep) {
    if (size === BULK) continue;
    CONFIGS.push({
      name: `${op.name}-${op.ty}-${size}`,
      op,
      size,
      reps: Math.max(200, Math.round(819200 / Math.max(size, 1))),
      wasmReps: null,
      wasmtime: false,
      engineNote:
        "the sub-4095 sizes ride the V8 leg only — a wasmtime run this small is spawn-dominated; the V8 row is the ratio reading",
    });
  }
}

const record = {
  item: "155",
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    cpus: osMod.cpus().length,
    cpu: osMod.cpus()[0]?.model ?? "unknown",
  },
  method:
    `lab/kernels155-ab.mjs — every operation the kernels155 lane touched, three ways on both engines: (A) the package call under the default build (the explicit #[cfg(simd)] window arm) against the SAME driver compiled with features: [] (the #[cfg(not(simd))] scalar arm — the declared minimum speedup, \`declaredMinSpeedup\`, beside its measured \`kernels on/off\` reading); (B) against the unguarded in-driver plain loop the auto-vectorizer is free to widen (the \`kernels vs naive\` reading beside \`declaredParity\`); (C) against the hand-written domain arm — the explicit window walk an expert spells in-driver (the nn/dsp spelling), the \`kernels vs hand\` reading; the hand arm needs the tier by construction and carries no off side. The Scalar-class rows carry (A)+(B) with their documented ~1.0x reading and the reason; no acceleration is claimed for them. One timed run = one main() call = the fixed fill + reps passes + one checksum line, spelled identically everywhere; the bit-exactness law holds first (byte-identical stdout across sides AND builds — a divergence is a bug, not a rounding story) and live objects 0 after every V8 run. V8 leg: one instance per arm held across every timed call, ${WARMUPS} warm-ups, min-of-${ROUNDS} interleaved healthy rounds (order rotated per round), one calibrationReading() between rounds, a round past the 1.8 burst bar poisoned and never counted. wasmtime leg: the same drivers in a clocked spelling — the module reads the WASI preview1 monotonic clock (clock_time_get through std's raw seam; rho's own rho_clock namespace is a rho-host binding plain wasmtime does not carry) around its rep loop and prints ms=<delta> ahead of the checksum cells, so the measurement is the RUN — the seconds-long process spawn of a loaded machine never enters the reading. One spawnSync wasmtime process per measurement, min-of-${WASMTIME_ROUNDS} rounds under the same calibration guard, the checksum law comparing the lines' non-ms tails across sides and builds. Sizes: 4096-element bulk per operation plus the 16/37/4095 sweep rows the op entries name; the sub-4095 sizes ride the V8 leg only (a wasmtime run that small is spawn-dominated — the row's engineNote says so). Only within-record ratios are claims; every absolute wall is provisional under its load`,
  methodNote:
    "the floors (`declaredMinSpeedup`) and parity bounds (`declaredParity`) are the DECLARED minimums the lane states for its Accelerated classes — the perf gate (tools/kernels-perf.test.mjs) pins the two headline floors against regressions — and every measured ratio sits beside its declaration as the reading, whatever it lands at. The hand arm (C) is spelled from the same lane-family surfaces the package's arms use, so (C) is the what-an-expert-writes baseline, not a different algorithm. The sub-4095 rows exist to show the wrapper-dominated small-size shape: at 16/37 cells the wrapper's shape checks and the call dominate, so an accelerated row's on/off reading decays toward parity and its vs-naive and vs-hand columns name the wrapper's own cost against those wrapper-free in-driver walks — the bulk rows are where the classes pay",
  loadCaveat: `the machine carries ~9 concurrent lanes right now — the A/B arms run interleaved in one process (V8) or back-to-back per round (wasmtime) so both sides sample the same load window, and the ratios are the reading, never the absolute walls. Load average at start ${loadStart.map((v) => v.toFixed(2)).join(" ")} against the saturation bar ${osMod.cpus().length * 10} (calibration.ts's SATURATION_LOADAVG_PER_CORE x cores); each config carries its per-round calibration ratios beside the numbers`,
  wasmtimeVersion: null,
  burstNotes: [],
  configs: {},
};

const wasmtimeBin = args.values["skip-wasmtime"] ? null : detectWasmtime();
record.wasmtimeVersion = wasmtimeBin;
if (!wasmtimeBin) {
  record.wasmtimeNote =
    "no wasmtime on PATH (or --skip-wasmtime): the wasmtime legs are skipped, the V8 legs carry the record — the sweep's skip law, named";
}

// The re-take filter: `--only copy-i32-4096,copy-i32-16` runs a subset of
  // the configs (comma-separated name substrings) so a load window that
  // poisoned some rows can be re-taken without re-measuring the rest. With
  // `--merge-into <record>` the subset's entries splice back into the taken
  // record — every number in the merged file remains this harness's own
  // output, and the merged record names the rows that were re-taken.
  const onlyParts = args.values.only ? args.values.only.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const runConfigs = onlyParts.length
    ? CONFIGS.filter((c) => onlyParts.some((s) => c.name.includes(s)))
    : CONFIGS;
  const mergePath = args.values["merge-into"];
  if (onlyParts.length && !runConfigs.length) {
    throw new Error(`--only matched no configs: ${args.values.only}`);
  }

for (const config of runConfigs) {
  const { op, size, reps } = config;
  const sideNames = ["kernels", "naive"];
  if (op.class === "Accelerated") sideNames.push("hand");

  // ---- the V8 leg ----
  const arms = {};
  for (const side of sideNames) {
    const source = driverSource(op, side, size, reps);
    arms[`${side}/on`] = await instantiateArmV8(await compileDriver(source, `${config.name}-${side}-on`));
    if (side !== "hand") {
      arms[`${side}/off`] = await instantiateArmV8(
        await compileDriver(source, `${config.name}-${side}-off`, BASELINE_BUILD),
      );
    }
  }

  // The laws first: every arm prints the byte-identical checksum line.
  const outputs = {};
  for (const [name, a] of Object.entries(arms)) {
    a.run();
    outputs[name] = a.lastLine();
  }
  const outs = Object.values(outputs);
  if (!outs.every((o) => o === outs[0])) {
    throw new Error(
      `${config.name}: the arms disagree — ${JSON.stringify(outputs)} (a divergence is a bug, not a rounding story)`,
    );
  }

  for (const a of Object.values(arms)) {
    for (let w = 0; w < WARMUPS; w++) a.run();
  }
  // A short settle: V8's wasm tier-up compiles on a background thread, and
  // a machine carrying ~9 lanes starves it — the rounds' min-of only helps
  // if one round ran tiered, so give the compiler a wall-time slice first.
  await new Promise((r) => setTimeout(r, 150));
  const names = Object.keys(arms);
  const mins = Object.fromEntries(names.map((n) => [n, Infinity]));
  const roundMs = [];
  const calibrations = [];
  let healthy = 0;
  let attempts = 0;
  while (healthy < ROUNDS && attempts < ROUNDS * 3) {
    attempts += 1;
    touch();
    const order = names.slice(attempts % names.length).concat(names.slice(0, attempts % names.length));
    const times = {};
    for (const n of order) times[n] = arms[n].run();
    touch();
    const cal = calibrationReading();
    touch();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    roundMs.push({ times, cal: Number(cal.ratio.toFixed(2)), poisoned });
    calibrations.push({ ratio: Number(cal.ratio.toFixed(2)), verdict: cal.verdict, counted: !poisoned });
    if (poisoned) {
      // a sibling lane's compile burst just misread the clock — give it a
      // beat to pass before burning another full round
      await new Promise((r) => setTimeout(r, 250));
      continue;
    }
    healthy += 1;
    for (const n of order) {
      if (times[n] < mins[n]) mins[n] = times[n];
    }
  }
  if (healthy < ROUNDS) {
    record.burstNotes.push(
      `${config.name}: only ${healthy} of ${ROUNDS} wanted rounds survived the burst guard in ${attempts} attempts — its mins ride the healthy rounds alone`,
    );
  }

  for (const [name, a] of Object.entries(arms)) {
    const live = a.liveObjects();
    if (live !== 0) throw new Error(`${config.name}/${name}: leaked ${live} live objects`);
  }

  const ratios = {};
  for (const s of ["kernels", "naive"]) {
    ratios[`${s} on/off`] = Number((mins[`${s}/off`] / mins[`${s}/on`]).toFixed(2));
  }
  if (sideNames.includes("hand")) {
    ratios["kernels vs naive"] = Number((mins["naive/on"] / mins["kernels/on"]).toFixed(2));
    ratios["kernels vs hand"] = Number((mins["hand/on"] / mins["kernels/on"]).toFixed(2));
  }

  const v8Entry = {
    checksum: outputs[names[0]].trim(),
    reps,
    minMs: Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, Number(v.toFixed(3))])),
    ratios,
    rounds: roundMs.map((r) => ({
      ms: Object.fromEntries(Object.entries(r.times).map(([k, v]) => [k, Number(v.toFixed(3))])),
      cal: r.cal,
      counted: !r.poisoned,
    })),
    healthyRounds: healthy,
    attempts,
  };

  // ---- the wasmtime leg ----
  let wasmtimeEntry = null;
  if (wasmtimeBin && config.wasmtime) {
    const wasmBytes = {};
    for (const side of sideNames) {
      // The clocked spelling: the module reads the monotonic clock around
      // its rep loop and prints ms=<delta> ahead of the checksum cells, so
      // the measurement is the run itself — the process spawn (seconds on a
      // loaded machine) never enters the reading.
      const source = driverSource(op, side, size, config.wasmReps, true);
      wasmBytes[`${side}/on`] = await compileDriver(source, `${config.name}-wt-${side}-on`);
      if (side !== "hand") {
        wasmBytes[`${side}/off`] = await compileDriver(source, `${config.name}-wt-${side}-off`, BASELINE_BUILD);
      }
    }
    const wnames = Object.keys(wasmBytes);
    const wmins = Object.fromEntries(wnames.map((n) => [n, Infinity]));
    const wcal = [];
    let checksumTail = null;
    let wHealthy = 0;
    let wAttempts = 0;
    while (wHealthy < WASMTIME_ROUNDS && wAttempts < WASMTIME_ROUNDS * 3) {
      wAttempts += 1;
      touch();
      const order = wnames.slice(wAttempts % wnames.length).concat(wnames.slice(0, wAttempts % wnames.length));
      const times = {};
      for (const n of order) {
        const r = runWasmtime(wasmBytes[n], `${config.name}-r${wAttempts}-${n.replace("/", "-")}`);
        // The reading is the module's own ms=<delta>; the checksum law
        // compares the line's non-ms tail across arms and builds.
        const out = r.stdout.trim();
        const msMatch = out.match(/^ms=([-0-9.]+) (.*)$/s);
        if (msMatch === null) {
          throw new Error(`${config.name}/${n} (wasmtime): the clocked driver printed no ms reading: ${JSON.stringify(out)}`);
        }
        times[n] = Number(msMatch[1]);
        const tail = msMatch[2];
        if (checksumTail === null) checksumTail = tail;
        else if (tail !== checksumTail) {
          throw new Error(
            `${config.name} (wasmtime): the arms disagree — ${JSON.stringify(checksumTail)} vs ${JSON.stringify(tail)} (a divergence is a bug, not a rounding story)`,
          );
        }
      }
      const cal = calibrationReading();
      const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
      wcal.push({ ratio: Number(cal.ratio.toFixed(2)), counted: !poisoned });
      if (!poisoned) {
        wHealthy += 1;
        for (const n of order) {
          if (times[n] < wmins[n]) wmins[n] = times[n];
        }
      } else {
        // a poisoned round cost a full set of spawns; let the sibling burst
        // pass before spending the next set
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
    if (wHealthy < WASMTIME_ROUNDS) {
      record.burstNotes.push(
        `${config.name} (wasmtime): only ${wHealthy} of ${WASMTIME_ROUNDS} healthy rounds in ${wAttempts} attempts`,
      );
    }
    const wratios = {};
    for (const s of ["kernels", "naive"]) {
      wratios[`${s} on/off`] = Number((wmins[`${s}/off`] / wmins[`${s}/on`]).toFixed(2));
    }
    if (sideNames.includes("hand")) {
      wratios["kernels vs naive"] = Number((wmins["naive/on"] / wmins["kernels/on"]).toFixed(2));
      wratios["kernels vs hand"] = Number((wmins["hand/on"] / wmins["kernels/on"]).toFixed(2));
    }
    wasmtimeEntry = {
      checksum: checksumTail,
      reps: config.wasmReps,
      minMs: Object.fromEntries(Object.entries(wmins).map(([k, v]) => [k, Number(v.toFixed(2))])),
      ratios: wratios,
      calibrationRatios: wcal.map((c) => c.ratio),
      healthyRounds: wHealthy,
      attempts: wAttempts,
      note: "the clocked spelling: the module reads the WASI preview1 monotonic clock around its rep loop and the reading is that delta — the wasmtime process spawn (seconds on a loaded machine) never enters the measurement; one spawned process per measurement, min-of-2 rounds under the same calibration guard",
    };
  }

  record.configs[config.name] = {
    class: op.class,
    reason: op.class === "Scalar" ? op.reason : undefined,
    vectorArm: op.class === "Accelerated",
    declaredMinSpeedup: op.floor,
    declaredParity: op.parity,
    engineNote: config.engineNote ?? op.engineNote,
    v8: v8Entry,
    ...(wasmtimeEntry ? { wasmtime: wasmtimeEntry } : {}),
  };
  const ratioLine = Object.entries(ratios).map(([k, v]) => `${k} ${v}x`).join(", ");
  console.log(
    `${config.name}: ${ratioLine} | v8 walls ${names.map((n) => `${n}=${mins[n].toFixed(2)}`).join(" ")} | cal ${calibrations.map((c) => c.ratio).join("/")}${wasmtimeEntry ? ` | wasmtime ${Object.entries(wasmtimeEntry.ratios).map(([k, v]) => `${k} ${v}x`).join(", ")}` : ""}`,
  );
}

const loadEnd = osMod.loadavg();
record.loadAverageAtEnd = loadEnd.map((v) => v.toFixed(2)).join(" ");

const outPath = join(args.values.outDir, args.values.out);
if (mergePath) {
  // Splice this subset run's entries back into the taken record. Every
  // number in the merged file is this harness's own output; the merged
  // record names the re-taken rows beside the load window that poisoned
  // their first take. A NaN row left uncovered is refused: the operator
  // widens --only instead of shipping an unreadable ratio. The record
  // name resolves like --out does — against outDir unless an absolute
  // or explicitly relative path is spelled.
  const { readFileSync: readFs } = await import("node:fs");
  const mergeFull = isAbsolute(mergePath) || mergePath.startsWith("./") || mergePath.startsWith("../")
    ? mergePath
    : join(args.values.outDir, mergePath);
  const old = JSON.parse(readFs(mergeFull, "utf8"));
  const nanRows = Object.entries(old.configs)
    .filter(([, c]) => Object.values(c.v8?.ratios ?? {}).some((r) => Number.isNaN(r)))
    .map(([n]) => n);
  const covered = new Set(Object.keys(record.configs));
  const uncovered = nanRows.filter((n) => !covered.has(n));
  if (uncovered.length) {
    throw new Error(
      `--merge-into: the taken record still carries NaN rows this run did not re-take: ${uncovered.join(", ")} — widen --only`,
    );
  }
  for (const [name, entry] of Object.entries(record.configs)) {
    old.configs[name] = entry;
  }
  old.burstNotes = [
    ...(old.burstNotes ?? []).filter((n) => !(n.split(":")[0] in record.configs)),
    ...record.burstNotes,
  ];
  // The re-taken rows ACCUMULATE across merges: a chunk-assembled record
  // (the foreground-pass law) splices many subsets, and the block names
  // every row any pass took, not just the last chunk's.
  const previousRows = old.retaken?.rows ?? [];
  old.retaken = {
    date: new Date().toISOString().slice(0, 10),
    rows: [...new Set([...previousRows, ...Object.keys(record.configs)])],
    note: "these rows were taken by a --only pass of this chunked run and spliced back — either the chunk re-took rows a load window poisoned (a calibration ratio past the burst bar on every attempt) or it extends the record's sweep; every number in this file remains lab/kernels155-ab.mjs's own output, and a foreground pass is the shape that reads healthy (a several-minutes background process reads the machine's background-QoS throttle as ~20x calibration and every round poisons)",
    loadAverageAtRetakeStart: loadStart.map((v) => v.toFixed(2)).join(" "),
    loadAverageAtRetakeEnd: record.loadAverageAtEnd,
  };
  old.loadAverageAtEnd = record.loadAverageAtEnd;
  writeFileSync(outPath, `${JSON.stringify(old, null, 2)}\n`);
  console.log(`wrote ${outPath} (merged ${Object.keys(record.configs).length} re-taken rows)`);
} else {
  writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`wrote ${outPath}`);
}
