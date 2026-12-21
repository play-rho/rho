/**
 * Per-commit regression flags (todo 20's Measurement row): re-run the
 * committed lab kernel records against fresh runs of the same kernels on
 * the CURRENT compiler and flag a performance regression only when the
 * fresh wall is provably worse than the committed bar. This is a manual /
 * pre-release gate, NOT wired into the fast suite — the fast suite must
 * stay wall-clock-free. Invocation (pnpm build first; takes tens of
 * seconds):
 *
 *   pnpm build && node tools/regression-flags.mjs
 *       [--families compute,escape,rcborrow,vec]   (default: all four)
 *       [--factor 1.5]                             (flag threshold over the bar)
 *       [--results-dir lab/results]                (where the bars live)
 *
 * Exit code: 0 when every kernel is within its band or unjudged, 1 when at
 * least one FLAG fired. A FLAG is a signal to re-measure under the
 * quiet-window recipe (lab/notes/wall-measurement-recipe.md), not a verdict
 * by itself — the tool prints fresh-vs-bar numbers, both churn guards and
 * the machine's load so the human call is informed.
 *
 * The guards, in the order they run (the wall-pins.ts law, applied across
 * runs instead of inside one process):
 *
 *   1. CALIBRATION. The compiler's fixed-instruction kernel
 *      (packages/compiler/src/calibration.ts) runs before anything
 *      compiles; a uniformly slow machine (observed kernel over
 *      CALIBRATION_REFERENCE_MS by CALIBRATION_LOAD_FACTOR) skips the whole
 *      run with a named reason and exits 0 — a slowed clock must never
 *      manufacture a flag. Uniform slowdown has no churn spread to see, so
 *      this gate is what catches it (see wall-pins.ts's header).
 *   2. THE COMMITTED BAR'S OWN CHURN GUARD. A bar whose record says its
 *      churn re-check failed (or that predates the guard) is not a bar; the
 *      kernel is unjudged, named as such.
 *   3. THE FRESH CHURN GUARD. The house timing (3 warm-ups, min-of-9 timed
 *      runs, 3-run re-check whose min must stay within 1.5x of the batch
 *      min) per kernel; a fresh run that fails its own re-check is unjudged.
 *   4. THE FACTOR. A flag fires only when fresh_min > bar * factor (default
 *      1.5x — the same margin the house churn guard uses; mins are the
 *      load-robust estimator on both sides). The committed bars were taken
 *      under recorded parallel load (their load_note fields say so), so a
 *      quiet fresh run sits at or below a healthy bar and only a real
 *      regression crosses 1.5x. The residual honesty: the guard sees
 *      TODAY's clock, not the bar machine's — a machine class faster than
 *      the bar's machine inverts nothing (fresh would be faster, never
 *      flagged), but the tool cannot tell a genuinely fast bar machine from
 *      a lucky bar; hence flag = re-measure, not flag = guilty.
 *   5. THE CHECKSUM LAW. Every fresh kernel must print the exact checksum
 *      its record committed (or the record's own golden), computed inside
 *      the timed unit like the bar's was. A mismatch is STALE — the kernel
 *      or its inputs moved since the bar was written — and is reported
 *      loudly and unjudged, never silently compared.
 *
 * The families, each re-running the committed record's own kernels through
 * the same route its harness used:
 *
 *   compute   lab/results/compute-baseline.json  (fft, resize, json — the
 *             lab kernels at their default sizes; bar = rho_ms)
 *   escape    lab/results/escape-stack.json      (the six escape-promotion
 *             kernels; bar = the post side's min_ms — the CURRENT pass
 *             must keep performing like the committed post column)
 *   rcborrow  lab/results/rcborrow.json          (particles@2M,
 *             structChurn@2M, json@8MiB; bar = the on side's
 *             min_of_mins_ms — the default build keeps the pass)
 *   vec       lab/results/vec-autovec.json       (the auto-vectorizer
 *             configs, n/reps read from the record; both spellings
 *             re-run — a compiler regression slows either side; bar =
 *             v8.scalar.min_ms and v8.simd.min_ms)
 *
 * The kernel sources ride the lab files where the records' harnesses read
 * them (lab/kernels/*.rho, examples/ for rcborrow's static pair) and are
 * pinned here where the harnesses spell them inline (escape, rcborrow,
 * vec) — the checksum law above is what catches any drift between this
 * file's copies and the sources that produced the bars.
 *
 * The tool never edits the committed records.
 */

import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import {
  CALIBRATION_LOAD_FACTOR,
  CALIBRATION_REFERENCE_MS,
  calibrationReading,
} from "../packages/compiler/dist/src/calibration.js";
import { compile, compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { readRhoKernel, stdCompileOptions } from "../lab/common.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function argValue(flag) {
  const at = process.argv.indexOf(flag);
  return at !== -1 ? process.argv[at + 1] : undefined;
}

const FAMILIES = (argValue("--families") ?? "compute,escape,rcborrow,vec").split(",").map((s) => s.trim());
const FACTOR = (() => {
  const raw = argValue("--factor");
  if (raw === undefined) return 1.5;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 1) throw new Error(`--factor expects a number over 1, got ${raw}`);
  return n;
})();
const RESULTS_DIR = argValue("--results-dir") !== undefined ? resolve(ROOT, argValue("--results-dir")) : join(ROOT, "lab/results");

const WARMUPS = 3;
const TIMED_RUNS = 9;
const CHURN_RUNS = 3;
const CHURN_FACTOR = 1.5;

/**
 * The house timing (lab/compute-run.mjs's churnGuarded): 3 warm-ups, min of
 * 9 timed runs, then 3 further runs whose min must stay within 1.5x of the
 * batch min. `fn` returns the wall of one timed unit; the guard rides along
 * in the shape the records store ({min, reMin, ok}).
 */
function churnGuarded(fn) {
  for (let i = 0; i < WARMUPS; i++) fn();
  const batch = [];
  for (let i = 0; i < TIMED_RUNS; i++) batch.push(fn());
  const reBatch = [];
  for (let i = 0; i < CHURN_RUNS; i++) reBatch.push(fn());
  const min = Math.min(...batch);
  const reMin = Math.min(...reBatch);
  return { min, reMin, ok: reMin <= CHURN_FACTOR * min };
}

/** Instantiate a compiled module with rho's WASI shim, collecting stdout. */
async function runProgram(wasm) {
  const captured = { text: "" };
  const instance = await instantiateRho(wasm.slice(), (chunk, fd) => {
    if (fd === 1) captured.text += chunk;
  });
  return { instance, captured };
}

/**
 * The printed line a kernel answers with, normalized to the signed i64
 * reading. The lab kernels print `checksum <int>`; the escape and vec
 * harnesses print the bare number — both are accepted, the value is the
 * identity.
 */
function parsePrintedLine(text) {
  const m = /^(?:checksum )?(-?\d+)\n$/.exec(text);
  if (m === null) {
    throw new Error(`kernel stdout was not a checksum line: ${JSON.stringify(text.slice(0, 80))}`);
  }
  return BigInt(m[1]).toString();
}

/** The record-side checksum, normalized the same way (prefix and newline tolerant). */
function normalizeChecksum(value) {
  return BigInt(String(value).replace(/^checksum /, "").trim()).toString();
}

/**
 * The shared fresh-side routine: compile, run untimed to fix the printed
 * line, time the house batch, verify zero live objects. Returns
 * { guard, line, live } or throws on a compile failure.
 */
async function freshRun(name, source, options) {
  const r = options !== undefined ? compileProject(source, options).result : compile(source);
  if (!r.ok || !r.wasm) {
    const details = (r.diagnostics ?? []).map((d) => `${d.severity}: ${d.message}`).join("; ");
    throw new Error(`'${name}' failed to compile: ${details}`);
  }
  const { instance, captured } = await runProgram(r.wasm);
  instance.exports.main();
  const line = parsePrintedLine(captured.text);
  const fn = () => {
    captured.text = "";
    const t0 = performance.now();
    instance.exports.main();
    const ms = performance.now() - t0;
    if (parsePrintedLine(captured.text) !== line) throw new Error(`'${name}' checksum drifted between calls`);
    return ms;
  };
  const guard = churnGuarded(fn);
  const live = instance.exports.__rho_live_objects();
  if (live !== 0) throw new Error(`'${name}' leaked ${live} heap object(s)`);
  return { guard, line, bytes: r.wasm.length };
}

/**
 * The verdict law, shared by every family: guards 2-4 from the header,
 * applied to one kernel. Returns { verdict, detail } where verdict is
 * "ok" | "FLAG" | "unjudged-bar" | "unjudged-fresh" | "stale" | "no-bar".
 */
function judge(name, fresh, bar, barChurnOk) {
  if (bar === undefined || bar === null || !(bar > 0)) {
    return { verdict: "no-bar", detail: "the record carries no usable wall for this kernel" };
  }
  if (barChurnOk === false) {
    return { verdict: "unjudged-bar", detail: `the committed bar's own churn re-check failed (${bar}ms) — not a bar` };
  }
  if (!fresh.guard.ok) {
    return {
      verdict: "unjudged-fresh",
      detail: `fresh run failed its churn re-check (min ${fresh.guard.min.toFixed(2)}ms, re-min ${fresh.guard.reMin.toFixed(2)}ms) — no verdict`,
    };
  }
  const ratio = fresh.guard.min / bar;
  if (ratio > FACTOR) {
    return {
      verdict: "FLAG",
      detail: `fresh ${fresh.guard.min.toFixed(2)}ms vs bar ${Number(bar).toFixed(2)}ms = ${ratio.toFixed(2)}x > ${FACTOR}x factor`,
    };
  }
  return {
    verdict: "ok",
    detail: `fresh ${fresh.guard.min.toFixed(2)}ms vs bar ${Number(bar).toFixed(2)}ms = ${ratio.toFixed(2)}x`,
  };
}

// ---------------------------------------------------------------------------
// The families. Each returns a list of { name, verdict, detail } rows; the
// kernel spellings are pinned beside the records they re-run.
// ---------------------------------------------------------------------------

/** compute: lab/results/compute-baseline.json — the lab kernels, default sizes. */
async function familyCompute(recordPath) {
  const record = JSON.parse(readFileSync(recordPath, "utf8"));
  const rows = [];
  for (const name of Object.keys(record.kernels ?? {})) {
    const bar = record.kernels[name].rho_ms;
    const barChurnOk = record.kernels[name].churn_guard?.ok === true;
    const expected = record.kernels[name].checksums?.default;
    const source = readRhoKernel(name);
    const fresh = name === "json"
      ? await freshRun(name, source, stdCompileOptions())
      : await freshRun(name, source, undefined);
    if (expected !== undefined && fresh.line !== BigInt(expected).toString()) {
      rows.push({
        name,
        verdict: "stale",
        detail: `fresh checksum ${fresh.line} disagrees with the record's ${expected} — the kernel or its inputs moved since the bar`,
      });
      continue;
    }
    const verdict = judge(name, fresh, bar, barChurnOk);
    rows.push({ name, ...verdict, bytes: fresh.bytes });
  }
  return rows;
}

// --- escape: lab/results/escape-stack.json — the six escape kernels -------
// (pinned from lab/escape-stack.mjs, whose inline spellings produced the
// committed bars; the checksum law catches any drift).

const ESCAPE_KERNELS = [
  {
    name: "churn-2m",
    src: `
struct Node { id: i32, weight: i32 }
fn main() -> i32 {
  let mut acc = 0;
  let mut current = Node { id: 0, weight: 0 };
  let mut i = 1;
  while i <= 2000000 {
    current = Node { id: i, weight: i * 2 };
    acc += current.id;
    i += 1;
  }
  println("\${acc + current.weight}");
  0
}`,
  },
  {
    name: "vec3-2m",
    src: `
struct Vec3 { x: f64, y: f64, z: f64 }
fn main() -> i32 {
  let mut acc = 0.0;
  let mut i = 1;
  while i <= 2000000 {
    let v = Vec3 { x: i as f64, y: (i * 2) as f64, z: (i * 3) as f64 };
    acc += v.x * v.y + v.z;
    i += 1;
  }
  println("\${(acc / 1e12) as i32}");
  0
}`,
  },
  {
    name: "named-500k",
    src: `
struct Named { id: i32, name: string }
fn main() -> i32 {
  let mut acc = 0;
  let mut i = 1;
  while i <= 500000 {
    let e = Named { id: i, name: "item" };
    acc += e.id + e.name.len() as i32;
    i += 1;
  }
  println("\${acc}");
  0
}`,
  },
  {
    name: "enum-500k",
    src: `
enum Shape {
  Pt(i32),
  Round(f64, string),
}
fn main() -> i32 {
  let mut acc = 0;
  let mut i = 1;
  while i <= 500000 {
    let s = if i % 2 == 0 { Shape.Pt(i) } else { Shape.Round(i as f64, "unit") };
    match s {
      Shape.Pt(v) => { acc += v; }
      Shape.Round(w, u) => { acc += w as i32 + u.len() as i32; }
    }
    i += 1;
  }
  println("\${acc}");
  0
}`,
  },
  {
    name: "stored-200k",
    src: `
struct Node { id: i32, weight: i32 }
fn main() -> i32 {
  let mut acc = 0;
  let mut xs: Array[Node] = [];
  let mut i = 1;
  while i <= 200000 {
    xs.push(Node { id: i, weight: i * 2 });
    i += 1;
  }
  for node in xs {
    acc += node.weight;
  }
  println("\${acc}");
  0
}`,
  },
  {
    name: "control-sum",
    src: `
fn main() -> i32 {
  let mut acc: i64 = 0;
  let mut i = 1;
  while i <= 2000000 {
    acc += i * 7;
    i += 1;
  }
  println("\${acc}");
  0
}`,
  },
];

async function familyEscape(recordPath) {
  const record = JSON.parse(readFileSync(recordPath, "utf8"));
  const rows = [];
  for (const kernel of ESCAPE_KERNELS) {
    const committed = record.v8?.[kernel.name];
    if (committed === undefined) {
      rows.push({ name: kernel.name, verdict: "no-bar", detail: "the record has no v8 row for this kernel" });
      continue;
    }
    const fresh = await freshRun(kernel.name, kernel.src, undefined);
    if (normalizeChecksum(committed.checksum) !== fresh.line) {
      rows.push({
        name: kernel.name,
        verdict: "stale",
        detail: `fresh checksum ${fresh.line} disagrees with the record's ${committed.checksum} — the pinned kernel moved since the bar`,
      });
      continue;
    }
    // The bar is the post side: the current compiler must keep performing
    // like the committed pass build.
    const verdict = judge(kernel.name, fresh, committed.post?.min_ms, committed.post?.churn_ok);
    rows.push({ name: kernel.name, ...verdict, bytes: fresh.bytes });
  }
  return rows;
}

// --- rcborrow: lab/results/rcborrow.json — the borrow-sandwich kernels ----
// (pinned from lab/rcborrow-ab.mjs; the bar is the on side — the default
// build keeps the pass).

const RCBORROW_PARTICLES = `
struct P { a: i32, b: i32 }
fn main() -> i32 {
  let mut ps: Array[P] = [];
  let mut k = 0;
  while k < 100000 {
    ps.push(P { a: k, b: k / 2 });
    k += 1;
  }
  let mut sweep = 0;
  while sweep < 20 {
    let mut i = 0;
    while i < 100000 {
      let mut p = ps.get(i);
      p.a = p.a + p.b;
      p.b = p.a - p.b;
      ps.set(i, p);
      i += 1;
    }
    sweep += 1;
  }
  let mut t: i64 = 0;
  let mut j = 0;
  while j < 100000 {
    t += ps.get(j).a as i64;
    j += 1;
  }
  println("checksum \${t}");
  0
}
`;

const RCBORROW_STRUCT_CHURN = `
struct Node { id: i32, weight: i32 }
fn main() -> i32 {
  let mut cur = Node { id: 0, weight: 0 };
  let mut t: i64 = 0;
  let mut i = 0;
  while i < 2000000 {
    cur = Node { id: i, weight: cur.weight + 1 };
    t += cur.id as i64;
    i += 1;
  }
  println("checksum \${t}");
  0
}
`;

/** json@8MiB: lab/kernels/json.rho with the size literal dialed up, the exact edit the committed harness made. */
function rcborrowJsonSource() {
  const source = readRhoKernel("json");
  if (!source.includes("1048576")) {
    throw new Error("lab/kernels/json.rho no longer carries the 1048576 size literal the rcborrow bar dialed up");
  }
  return source.replace("1048576", "8388608");
}

const RCBORROW_KERNELS = [
  { name: "particles@2M", source: RCBORROW_PARTICLES, options: undefined },
  { name: "structChurn@2M", source: RCBORROW_STRUCT_CHURN, options: undefined },
  { name: "json@8MiB", source: rcborrowJsonSource(), options: stdCompileOptions() },
];

async function familyRcborrow(recordPath) {
  const record = JSON.parse(readFileSync(recordPath, "utf8"));
  const rows = [];
  for (const kernel of RCBORROW_KERNELS) {
    const committed = record.walls?.[kernel.name];
    if (committed === undefined) {
      rows.push({ name: kernel.name, verdict: "no-bar", detail: "the record has no walls row for this kernel" });
      continue;
    }
    const fresh = await freshRun(kernel.name, kernel.source, kernel.options);
    const expected = normalizeChecksum(committed.checksum);
    if (fresh.line !== expected) {
      rows.push({
        name: kernel.name,
        verdict: "stale",
        detail: `fresh checksum ${fresh.line} disagrees with the record's ${committed.checksum} — the pinned kernel moved since the bar`,
      });
      continue;
    }
    const verdict = judge(kernel.name, fresh, committed.on?.min_of_mins_ms, committed.on?.churn_ok);
    rows.push({ name: kernel.name, ...verdict, bytes: fresh.bytes });
  }
  return rows;
}

// --- vec: lab/results/vec-autovec.json — the auto-vectorizer configs ------
// (the spellings pinned from lab/vec-ab.mjs's autovec mode; n and reps are
// read from the record so the fresh run tracks exactly what was committed).

const vecFillF32 = (a, b, n) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${n} {
    state = state * 1664525 + 1013904223;
    ${a}.set(i, (((state >> 8) & 65535) as f32) / 32768.0 - 1.0);
    ${b}.set(i, (((state >> 12) & 65535) as f32) / 65536.0);
    i += 1;
  }`;

const vecFillI32 = (a, b, n) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${n} {
    state = state * 1664525 + 1013904223;
    ${a}.set(i, state);
    ${b}.set(i, state >> 6);
    i += 1;
  }`;

const VEC_BODIES = {
  f32add: {
    ty: "f32",
    fill: vecFillF32,
    scalar: (c, a, b, i) => `${c}.set(${i}, ${a}.get(${i}) + ${b}.get(${i}));`,
  },
  f32wide: {
    ty: "f32",
    fill: vecFillF32,
    scalar: (c, a, b, i) => `${c}.set(${i}, ${c}.get(${i}) + ${a}.get(${i}) * ${b}.get(${i}));`,
  },
  i32add: {
    ty: "i32",
    fill: vecFillI32,
    scalar: (c, a, b, i) => `${c}.set(${i}, ${a}.get(${i}) + ${b}.get(${i}));`,
  },
  f32scale: {
    ty: "f32",
    fill: (a, b, n) => `  let mut state: i32 = 123456789;
  let mut i = 0;
  while i < ${n} {
    state = state * 1664525 + 1013904223;
    ${a}.set(i, (((state >> 8) & 65535) as f32) / 32768.0 - 1.0);
    i += 1;
  }`,
    scalar: (c, a, b, i) => `${a}.set(${i}, ${a}.get(${i}) * 1.5);`,
  },
};

/** lab/vec-ab.mjs's autovec spelling: both variants are the plain scalar loop; the vec variant's bound is the receiver's length (the shape the pass fires on), the scalar variant's a plain constant (refused). */
function vecKernelSource(shapeName, variant, n, reps) {
  const spec = VEC_BODIES[shapeName];
  if (spec === undefined) throw new Error(`unknown vec shape: ${shapeName}`);
  const ty = spec.ty;
  const inPlace = shapeName === "f32scale";
  const ctor = `Array.new(n, 0${ty === "f32" ? ".0" : ""})`;
  const out = inPlace ? "a" : "c";
  const perElem = ty === "f32" ? `${out}.get(k).toBits() as i64` : `${out}.get(k) as i64`;
  const sums = `  let mut sum: i64 = 0;
  let mut k = 0;
  while k < n {
    sum += ${perElem};
    k += 1;
  }`;
  const bound = variant === "scalar" ? "n" : "m";
  return `fn main() -> i32 {
  let n = ${n};
  let mut a: Array[${ty}] = ${ctor};
  let mut b: Array[${ty}] = ${ctor};
  let mut c: Array[${ty}] = ${ctor};
${spec.fill("a", "b", n)}
  let m = a.len();
  let mut rep = 0;
  while rep < ${reps} {
    let mut j = 0;
    while j < ${bound} {
      ${spec.scalar(out, "a", "b", "j")}
      j += 1;
    }
    rep += 1;
  }
${sums}
  println("\${sum}");
  0
}`;
}

async function familyVec(recordPath) {
  const record = JSON.parse(readFileSync(recordPath, "utf8"));
  const rows = [];
  for (const [name, cfg] of Object.entries(record.configs ?? {})) {
    const shape = name.slice(0, name.lastIndexOf("-"));
    const n = cfg.n;
    const reps = cfg.reps;
    if (n === undefined || reps === undefined || VEC_BODIES[shape] === undefined) {
      rows.push({ name, verdict: "no-bar", detail: `cannot rebuild this config (shape ${shape}, n ${n}, reps ${reps})` });
      continue;
    }
    const scalar = await freshRun(`${name}/scalar`, vecKernelSource(shape, "scalar", n, reps), undefined);
    const vec = await freshRun(`${name}/vec`, vecKernelSource(shape, "vec", n, reps), undefined);
    const expected = cfg.v8?.checksum !== undefined ? normalizeChecksum(cfg.v8.checksum) : undefined;
    if (expected !== undefined && (scalar.line !== expected || vec.line !== expected)) {
      rows.push({
        name,
        verdict: "stale",
        detail: `fresh checksums (scalar ${scalar.line}, vec ${vec.line}) disagree with the record's ${expected} — the pinned spelling moved since the bar`,
      });
      continue;
    }
    if (scalar.line !== vec.line) {
      rows.push({
        name,
        verdict: "stale",
        detail: `the two spellings disagree (scalar ${scalar.line}, vec ${vec.line}) — the record's validity law broke`,
      });
      continue;
    }
    // Two bars per config: either spelling regressing is a compiler regression.
    const scalarVerdict = judge(`${name}/scalar`, scalar, cfg.v8?.scalar?.min_ms, cfg.v8?.scalar?.churn_ok);
    const vecVerdict = judge(`${name}/vec`, vec, cfg.v8?.simd?.min_ms, cfg.v8?.simd?.churn_ok);
    const worst = [scalarVerdict, vecVerdict].find((v) => v.verdict === "FLAG") ??
      [scalarVerdict, vecVerdict].find((v) => v.verdict !== "ok") ?? scalarVerdict;
    rows.push({
      name,
      verdict: worst.verdict,
      detail: `scalar: ${scalarVerdict.detail}; vec: ${vecVerdict.detail}`,
      bytes: vec.bytes,
    });
  }
  return rows;
}

const FAMILY_RUNNERS = {
  compute: { file: "compute-baseline.json", run: familyCompute },
  escape: { file: "escape-stack.json", run: familyEscape },
  rcborrow: { file: "rcborrow.json", run: familyRcborrow },
  vec: { file: "vec-autovec.json", run: familyVec },
};

/** The whole gate: calibration guard, families, tally. Returns the exit code. */
export async function runRegressionFlags({ families = FAMILIES, factor = FACTOR, resultsDir = RESULTS_DIR, onLine = undefined } = {}) {
  const say = onLine ?? ((line) => console.log(line));
  const loadStart = os.loadavg();

  // Guard 1: the calibration kernel, before anything compiles.
  const reading = calibrationReading();
  if (reading.verdict === "loaded") {
    say(
      `SKIP regression-flags: the machine is uniformly slow right now (calibration kernel ${reading.observedMs.toFixed(1)}ms vs its quiet reference ${reading.referenceMs.toFixed(1)}ms — ${reading.ratio.toFixed(1)}x, guard factor ${CALIBRATION_LOAD_FACTOR}x); uniform slowdown has no churn spread to see, so this gate is what catches it — a slowed clock must never manufacture a regression flag; re-run on a quiet or near-reference machine (RHO_WALLPINS=1 cannot force this gate; if this machine class is genuinely slower, re-measure CALIBRATION_REFERENCE_MS in the compiler's calibration.ts)`,
    );
    return { exit: 0, flagged: 0, skipped: true };
  }
  say(
    `calibration: healthy (kernel ${reading.observedMs.toFixed(1)}ms vs reference ${reading.referenceMs.toFixed(1)}ms = ${reading.ratio.toFixed(2)}x; ` +
      `loadavg ${loadStart[0].toFixed(2)} at start) — fresh bars below are min-of-${TIMED_RUNS} churn-guarded runs, flag factor ${factor}x`,
  );

  let flagged = 0;
  for (const family of families) {
    const runner = FAMILY_RUNNERS[family];
    if (runner === undefined) {
      say(`unknown family '${family}' (known: ${Object.keys(FAMILY_RUNNERS).join(", ")})`);
      continue;
    }
    const recordPath = join(resultsDir, runner.file);
    if (!existsSync(recordPath)) {
      say(`SKIP ${family}: no committed record at ${recordPath}`);
      continue;
    }
    say(`-- ${family} (${recordPath}) --`);
    let rows;
    try {
      rows = await runner.run(recordPath);
    } catch (err) {
      say(`ERROR ${family}: ${String(err.message ?? err).slice(0, 300)}`);
      continue;
    }
    for (const row of rows) {
      const tag = row.verdict === "FLAG" ? "FLAG" : row.verdict === "ok" ? "ok" : row.verdict.toUpperCase().replace(/-/g, " ");
      if (row.verdict === "FLAG") flagged++;
      say(`${tag} ${row.name}: ${row.detail}${row.bytes !== undefined ? ` [${row.bytes}B]` : ""}`);
    }
  }

  const loadEnd = os.loadavg();
  say(
    `regression-flags: ${flagged} flag(s) — loadavg end ${loadEnd[0].toFixed(2)} (1m), ${loadEnd[2].toFixed(2)} (15m); ` +
      `a FLAG means re-measure under the quiet-window recipe (lab/notes/wall-measurement-recipe.md) before believing it`,
  );
  return { exit: flagged > 0 ? 1 : 0, flagged, skipped: false };
}

async function main() {
  const { exit } = await runRegressionFlags();
  process.exit(exit);
}

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  await main();
}
