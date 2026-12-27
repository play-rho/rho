#!/usr/bin/env node
/**
 * The @rho-libs/kernels A/B (lab/results/kernels.json) — the package's
 * measured record: every kernel's accelerated arm (the plain scalar loop the
 * compiler's element-wise vectorizer widens under the default build)
 * against its own scalar baseline (the SAME driver compiled with the SIMD
 * tier off — `features: []`), interleaved in one Node process so both arms
 * sample the same machine-load window, with the compiler's fixed
 * calibration kernel (packages/compiler/src/calibration.ts) interleaved
 * per round so the record carries the machine's own misbias reading beside
 * every number. Only within-record ratios are claims: the machine runs
 * many lanes concurrently and every absolute wall is provisional under its
 * load.
 *
 * One instance PER ARM, held across every timed call (a fresh instance
 * per run measures Liftoff alone and misses the shipped speed — the
 * counting basis lab/simdlib-ab.mjs pinned). Three driver spellings ride
 * per config, each compiled under BOTH builds:
 *
 * - `kernels` — the @rho-libs/kernels call (the checked wrapper over the
 *   bare core, exactly what a consumer spells);
 * - `naive` — the no-library alternative: the same computation as an
 *   unguarded in-driver loop over preallocated arrays;
 * - `naive-checked` — what a reusable helper looks like WITHOUT the
 *   wrapper/core architecture: the shape guards and the loop in one
 *   function body (before the guard admission landed, an early return
 *   anywhere in a function's scanned stretch left that loop scalar; this
 *   row names, by measurement, what the architecture buys and what the
 *   admission gives back).
 *
 * The counting basis: one timed run = one main() call = the driver's fixed
 * fill + `reps` passes + one checksum line, spelled identically on every
 * side; the setup dilutes each side equally. Laws before timing: the
 * bit-exactness law (every build and every spelling prints the byte-
 * identical checksum line — integer and lane-exact ops are exact by the
 * language's laws, the float ops keep the documented order in every arm,
 * and SIMD-on vs SIMD-off identical results are the acceptance law's own
 * requirement, so a divergence is a bug, not a rounding story) and
 * live objects == 0 after every run. Timing: 3 warm-ups, then min-of-3
 * interleaved rounds (order rotated per round), one calibrationReading()
 * between rounds.
 *
 * The honest no-gos are rows too: the f64 reductions (the reduction
 * widening's lane-extract chain was spelled for the four-lane families —
 * the f64 sum/dot stayed scalar when the record was first taken) and the
 * closure map (a call in the body refuses) — each carrying its measured
 * ratio and its reason. gemm was the record's strided-offset no-go; the
 * offset windows (the perfwin lane) widened matmulInto's inner j walk and
 * the config is a go now. One measured surprise the record keeps: on V8
 * the widened core does not beat
 * the scalar arm or the unguarded naive loop at these sizes — V8's own
 * SLP over the plain scalar loop outruns the emitted windowed walk, so
 * several accelerated ratios land at or under 1.0x. That is the compiler's
 * edge (item 148's remark surface names which loops widened and why), not
 * the package's law: results are identical under both builds, and the
 * package's contract — the checked shape errors, the allocation-free
 * cores — costs nothing measurable.
 *
 * METHOD DEPENDENCY, stated: the accelerated arm's numbers are the
 * vectorizer's, and the vectorizer is item 148's moving edge — a wider
 * recognizer (guards, offsets, two-lane reductions) or a leaner emitted
 * window moves these ratios without any change to this package or this
 * harness. The drivers and sizes are pinned here so a re-run on the
 * current tree is the same record re-taken, not a new one.
 *
 * Usage: pnpm build && node lab/kernels-ab.mjs [--rounds 3]
 */

import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "3" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
  },
});

const ROUNDS = Number(args.values.rounds);
const WARMUPS = 3;
/** The burst bar: a calibration ratio past it names a misbiased round (the
 * sibling lanes' compile bursts), and that round's walls count for nothing.
 * The quiet-run numbers reproduce under it; a loaded machine re-runs
 * instead of recording poisoned mins. */
const CALIBRATION_BURST_FACTOR = 1.8;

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

/** One config: the name, the reason line the notes quote, the rho source
 * per spelling (the `${reps}` hole the harness fills), and the reps. */
const CONFIGS = [
  {
    name: "axpy-f64-4096",
    reason: "the flagship: contiguous three-array f64 walk, widened under the default build",
    reps: 200,
    sides: {
      kernels: [
        'import "kernels/vector";',
        "",
        "fn main() -> i32 {",
        "  let x: Array[f64] = Array.new(4096, 1.5);",
        "  let y: Array[f64] = Array.new(4096, 2.0);",
        "  let mut z: Array[f64] = Array.new(4096, 0.0);",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    vector.axpyInto(z, 1.25, x, y);",
        "    r += 1;",
        "  }",
        '  println("${z[4095]}");',
        "  0",
        "}",
        "",
      ],
      naive: [
        "fn main() -> i32 {",
        "  let x: Array[f64] = Array.new(4096, 1.5);",
        "  let y: Array[f64] = Array.new(4096, 2.0);",
        "  let mut z: Array[f64] = Array.new(4096, 0.0);",
        "  let n = x.len();",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let mut i = 0;",
        "    while i < n {",
        "      z[i] = 1.25 * x[i] + y[i];",
        "      i += 1;",
        "    }",
        "    r += 1;",
        "  }",
        '  println("${z[4095]}");',
        "  0",
        "}",
        "",
      ],
      "naive-checked": [
        "fn axpy(mut z: Array[f64], x: Array[f64], y: Array[f64]) -> bool {",
        "  let n = x.len();",
        "  if y.len() != n {",
        "    return false;",
        "  }",
        "  if z.len() < n {",
        "    return false;",
        "  }",
        "  let mut i = 0;",
        "  while i < n {",
        "    z[i] = 1.25 * x[i] + y[i];",
        "    i += 1;",
        "  }",
        "  true",
        "}",
        "",
        "fn main() -> i32 {",
        "  let x: Array[f64] = Array.new(4096, 1.5);",
        "  let y: Array[f64] = Array.new(4096, 2.0);",
        "  let mut z: Array[f64] = Array.new(4096, 0.0);",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    if !axpy(z, x, y) {",
        "      return 1;",
        "    }",
        "    r += 1;",
        "  }",
        '  println("${z[4095]}");',
        "  0",
        "}",
        "",
      ],
    },
  },
  {
    name: "axpy-f32-4096",
    reason: "the four-lane f64 twin: the widest windows the recognizer emits today",
    reps: 200,
    sides: {
      kernels: [
        'import "kernels/vectorf32";',
        "",
        "fn main() -> i32 {",
        "  let x: Array[f32] = Array.new(4096, 1.5);",
        "  let y: Array[f32] = Array.new(4096, 2.0);",
        "  let mut z: Array[f32] = Array.new(4096, 0.0);",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    vectorf32.axpyInto(z, 1.25, x, y);",
        "    r += 1;",
        "  }",
        '  println("${z[4095]}");',
        "  0",
        "}",
        "",
      ],
      naive: [
        "fn main() -> i32 {",
        "  let x: Array[f32] = Array.new(4096, 1.5);",
        "  let y: Array[f32] = Array.new(4096, 2.0);",
        "  let mut z: Array[f32] = Array.new(4096, 0.0);",
        "  let n = x.len();",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let mut i = 0;",
        "    while i < n {",
        "      z[i] = 1.25 * x[i] + y[i];",
        "      i += 1;",
        "    }",
        "    r += 1;",
        "  }",
        '  println("${z[4095]}");',
        "  0",
        "}",
        "",
      ],
    },
  },
  {
    name: "add-i32-4096",
    reason: "the exact integer walk: lane-exact by the language's laws, identical bits under both builds",
    reps: 200,
    sides: {
      kernels: [
        'import "kernels/intvector";',
        "",
        "fn main() -> i32 {",
        "  let a: Array[i32] = Array.new(4096, 3);",
        "  let b: Array[i32] = Array.new(4096, 5);",
        "  let mut c: Array[i32] = Array.new(4096, 0);",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    intvector.addInto(c, a, b);",
        "    r += 1;",
        "  }",
        '  println("${c[4095]}");',
        "  0",
        "}",
        "",
      ],
      naive: [
        "fn main() -> i32 {",
        "  let a: Array[i32] = Array.new(4096, 3);",
        "  let b: Array[i32] = Array.new(4096, 5);",
        "  let mut c: Array[i32] = Array.new(4096, 0);",
        "  let n = a.len();",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let mut i = 0;",
        "    while i < n {",
        "      c[i] = a[i] + b[i];",
        "      i += 1;",
        "    }",
        "    r += 1;",
        "  }",
        '  println("${c[4095]}");',
        "  0",
        "}",
        "",
      ],
    },
  },
  {
    name: "fill-f64-4096",
    reason: "the splat store: one value to every cell",
    reps: 400,
    sides: {
      kernels: [
        'import "kernels/vector";',
        "",
        "fn main() -> i32 {",
        "  let mut z: Array[f64] = Array.new(4096, 0.0);",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    vector.fillInto(z, 1.5);",
        "    r += 1;",
        "  }",
        '  println("${z[4095]}");',
        "  0",
        "}",
        "",
      ],
      naive: [
        "fn main() -> i32 {",
        "  let mut z: Array[f64] = Array.new(4096, 0.0);",
        "  let n = z.len();",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let mut i = 0;",
        "    while i < n {",
        "      z[i] = 1.5;",
        "      i += 1;",
        "    }",
        "    r += 1;",
        "  }",
        '  println("${z[4095]}");',
        "  0",
        "}",
        "",
      ],
    },
  },
  {
    name: "copy-f64-4096",
    reason: "the same-index copy (the bulk-copy rewrite's own shape)",
    reps: 400,
    sides: {
      kernels: [
        'import "kernels/vector";',
        "",
        "fn main() -> i32 {",
        "  let a: Array[f64] = Array.new(4096, 1.5);",
        "  let mut z: Array[f64] = Array.new(4096, 0.0);",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    vector.copyInto(z, a);",
        "    r += 1;",
        "  }",
        '  println("${z[4095]}");',
        "  0",
        "}",
        "",
      ],
      naive: [
        "fn main() -> i32 {",
        "  let a: Array[f64] = Array.new(4096, 1.5);",
        "  let mut z: Array[f64] = Array.new(4096, 0.0);",
        "  let n = a.len();",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    let mut i = 0;",
        "    while i < n {",
        "      z[i] = a[i];",
        "      i += 1;",
        "    }",
        "    r += 1;",
        "  }",
        '  println("${z[4095]}");',
        "  0",
        "}",
        "",
      ],
    },
  },
  {
    name: "sum-f32-4096",
    reason: "the f32 reduction: today's reduction widening rides the four-lane families, so this one widens",
    reps: 400,
    sides: {
      kernels: [
        'import "kernels/vectorf32";',
        "",
        "fn main() -> i32 {",
        "  let a: Array[f32] = Array.new(4096, 1.5);",
        "  let mut acc: f32 = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    acc += vectorf32.sum(a);",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ],
      naive: [
        "fn sumOf(a: Array[f32]) -> f32 {",
        "  let mut acc: f32 = 0.0;",
        "  let n = a.len();",
        "  let mut i = 0;",
        "  while i < n {",
        "    acc += a[i];",
        "    i += 1;",
        "  }",
        "  acc",
        "}",
        "",
        "fn main() -> i32 {",
        "  let a: Array[f32] = Array.new(4096, 1.5);",
        "  let mut acc: f32 = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    acc += sumOf(a);",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ],
    },
  },
  {
    name: "sum-f64-4096",
    reason: "the f64 reduction widens today through the exact-order chain's two-lane extract (it refused when the record was first taken); the ratio reads ~1x — the wrapper call inlines pre-vec and V8's own scalar chain matches the window at this size",
    reps: 400,
    sides: {
      kernels: [
        'import "kernels/vector";',
        "",
        "fn main() -> i32 {",
        "  let a: Array[f64] = Array.new(4096, 1.5);",
        "  let mut acc = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    acc += vector.sum(a);",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ],
      naive: [
        "fn sumOf(a: Array[f64]) -> f64 {",
        "  let mut acc = 0.0;",
        "  let n = a.len();",
        "  let mut i = 0;",
        "  while i < n {",
        "    acc += a[i];",
        "    i += 1;",
        "  }",
        "  acc",
        "}",
        "",
        "fn main() -> i32 {",
        "  let a: Array[f64] = Array.new(4096, 1.5);",
        "  let mut acc = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    acc += sumOf(a);",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ],
    },
  },
  {
    name: "dot-f64-4096",
    reason: "the f64 dot widens today beside the sum (the same two-lane extract; it refused when the record was first taken); the ratio reads ~1x for the sum's own reasons",
    reps: 400,
    sides: {
      kernels: [
        'import "kernels/vector";',
        "",
        "fn main() -> i32 {",
        "  let a: Array[f64] = Array.new(4096, 1.5);",
        "  let b: Array[f64] = Array.new(4096, 1.5);",
        "  let mut acc = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    acc += vector.dot(a, b).unwrapOr(0.0);",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ],
      naive: [
        "fn dotOf(a: Array[f64], b: Array[f64]) -> f64 {",
        "  let mut acc = 0.0;",
        "  let n = a.len();",
        "  let mut i = 0;",
        "  while i < n {",
        "    acc += a[i] * b[i];",
        "    i += 1;",
        "  }",
        "  acc",
        "}",
        "",
        "fn main() -> i32 {",
        "  let a: Array[f64] = Array.new(4096, 1.5);",
        "  let b: Array[f64] = Array.new(4096, 1.5);",
        "  let mut acc = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    acc += dotOf(a, b);",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ],
    },
  },
  {
    name: "map-closure-1024",
    reason: "NO-GO: the closure form walks scalar — a call in the loop body refuses the recognizer (the named-op kernels are the accelerated spellings)",
    reps: 400,
    sides: {
      kernels: [
        'import "kernels/vector";',
        "",
        "fn neg(v: f64) -> f64 {",
        "  0.0 - v",
        "}",
        "",
        "fn main() -> i32 {",
        "  let a: Array[f64] = Array.new(1024, 1.0);",
        "  let mut o: Array[f64] = Array.new(1024, 0.0);",
        "  let mut acc = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    vector.mapInto(o, a, neg);",
        "    acc += o[7];",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ],
      naive: [
        "fn neg(v: f64) -> f64 {",
        "  0.0 - v",
        "}",
        "",
        "fn mapIt(mut o: Array[f64], a: Array[f64]) {",
        "  let n = a.len();",
        "  let mut i = 0;",
        "  while i < n {",
        "    o[i] = neg(a[i]);",
        "    i += 1;",
        "  }",
        "}",
        "",
        "fn main() -> i32 {",
        "  let a: Array[f64] = Array.new(1024, 1.0);",
        "  let mut o: Array[f64] = Array.new(1024, 0.0);",
        "  let mut acc = 0.0;",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    mapIt(o, a);",
        "    acc += o[7];",
        "    r += 1;",
        "  }",
        '  println("${acc}");',
        "  0",
        "}",
        "",
      ],
    },
  },
  {
    name: "gemm-24x24x24",
    reason: "GO (the offset windows, the perfwin lane): matmulInto's inner j walk carries offset windows (out[oBase + j] += v * b[bBase + j]) over the parameter bound n — the offset admission widened it: loop-invariant bases, the per-receiver widened conjuncts (i + step <= len(Y) - base, gated by base >= 0), the runtime alignment guard ((oBase - bBase) mod 2 == 0 — true at every (i, p) here since n = 24 is even), and the stretch's dimension and product-form length guards now skipping their exit arms; the naive side's inner walk keeps its stride-24 p access (p * 24 + j — a counter multiple, refused this slice) so it stays scalar",
    reps: 60,
    sides: {
      kernels: [
        'import "kernels/gemm";',
        "",
        "fn main() -> i32 {",
        "  let a: Array[f64] = Array.new(576, 1.0);",
        "  let b: Array[f64] = Array.new(576, 1.0);",
        "  let mut c: Array[f64] = Array.new(576, 0.0);",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    gemm.matmulInto(c, a, b, 24, 24, 24);",
        "    r += 1;",
        "  }",
        '  println("${c[575]}");',
        "  0",
        "}",
        "",
      ],
      naive: [
        "fn main() -> i32 {",
        "  let a: Array[f64] = Array.new(576, 1.0);",
        "  let b: Array[f64] = Array.new(576, 1.0);",
        "  let mut c: Array[f64] = Array.new(576, 0.0);",
        "  let mut r = 0;",
        "  while r < ${reps} {",
        "    for i in 0..24 {",
        "      for j in 0..24 {",
        "        let mut acc = 0.0;",
        "        for p in 0..24 {",
        "          acc += a[i * 24 + p] * b[p * 24 + j];",
        "        }",
        "        c[i * 24 + j] = acc;",
        "      }",
        "    }",
        "    r += 1;",
        "  }",
        '  println("${c[575]}");',
        "  0",
        "}",
        "",
      ],
    },
  },
];

async function compileDriver(lines, name, build) {
  const source = lines.join("\n");
  const project = compiler.compileProject(source, {
    path: `/kernels-ab/${name}.rho`,
    scopes: [{ dir: "/kernels-ab", dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
    ...(build !== undefined ? { build } : {}),
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
  }
  return project.result.wasm;
}

/** One instance PER ARM, held across every timed call: the big window
 * loops only reach V8's tiered code after dozens of same-instance calls —
 * a fresh instance per run measures Liftoff alone and misses the shipped
 * speed (the counting basis lab/simdlib-ab.mjs pinned). The stdout sink
 * accumulates every main() call's line; the checksum law reads the LAST
 * line (every call prints the same line, so any drift shows). */
async function instantiateArm(wasm) {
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

const record = {
  item: "149",
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    cpus: osMod.cpus().length,
    cpu: osMod.cpus()[0]?.model ?? "unknown",
  },
  method:
    "lab/kernels-ab.mjs — every kernel's accelerated arm (the default build; the plain scalar loop the element-wise vectorizer widens) against its own scalar baseline (the SAME driver compiled with features: [], the SIMD tier off), per spelling: the @rho-libs/kernels call (checked wrapper over the bare core), the unguarded in-driver naive loop, and the guard-plus-loop-in-one-body naive-checked helper. One timed run = one main() call = the fixed fill + reps passes + one checksum line, spelled identically everywhere; the bit-exactness law holds first (byte-identical stdout across builds AND spellings — SIMD on/off identical results is the acceptance law's own requirement — and live objects 0 after every run); 3 warm-ups, then min-of-3 interleaved rounds (order rotated per round) with one calibrationReading() between rounds (the compiler's fixed calibration kernel — the machine's own misbias reading, recorded per round); only within-record ratios are claims, every absolute wall is provisional under its load",
  methodDependency:
    "the accelerated arm's numbers are the vectorizer's (item 148's moving edge): a wider recognizer — guarded prefixes, strided offsets, two-lane reductions — or a leaner emitted window moves these ratios with no change to the package or this harness; the drivers and sizes are pinned here so a re-run on the current tree re-takes the same record",
  residuals:
    "the guard admission's re-take (the perfopt lane): the checked wrappers' early-return length guards joined the scanned stretch and a proven guard discharges the min-bound conjunct it replaced, so the wrapper spellings widen where the call stays live — axpy-f64 and axpy-f32 are the lever's readings (the callee rides over the inline budget, so main keeps calling the widened function). The rows still reading ~1.00x carry the third suspect the first take named, measured: the inliner splices the whole checked wrapper into the caller's hot loop BEFORE the vectorizer runs, so the executed loop is the pre-widening scalar copy and the widened original is dead code the emitter strips (the vectorize report still names the dead original's widening — the rows are add-i32, fill and copy, whose callees fit the inline budget). The closure map keeps its refusal (a call in the body), and the f64 reductions widen today through the exact-order chain's two-lane extract (they refused when the record was first taken) but read ~1x — the wrapper call inlines pre-vec and V8's own scalar chain matches the window at this size. gemm's strided-offset refusal is gone: the offset windows (the perfwin lane) widened matmulInto's inner j walk (see the config's reason)",
  loadAverageAtStart: loadStart.map((v) => v.toFixed(2)).join(" "),
  loadCaveat: `the machine's own load rides beside the numbers: load average at start ${loadStart
    .map((v) => v.toFixed(2))
    .join(" ")} against the saturation bar ${osMod.cpus().length * 10} (calibration.ts's SATURATION_LOADAVG_PER_CORE x cores); the interleaved min-of-rounds ratios are the reading, never the absolute walls, and each config carries its per-round calibration ratios beside the numbers`,
  configs: {},
};

for (const config of CONFIGS) {
  // Compile every spelling under both builds.
  const arms = {};
  for (const [side, lines] of Object.entries(config.sides)) {
    const filled = lines.map((l) => l.replace("${reps}", String(config.reps)));
    arms[`${side}/on`] = await instantiateArm(
      await compileDriver(filled, `${config.name}-${side}-on`),
    );
    arms[`${side}/off`] = await instantiateArm(
      await compileDriver(filled, `${config.name}-${side}-off`, BASELINE_BUILD),
    );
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

  // Warm-ups (the tier-up room on the shared instances), then the
  // interleaved min-of-rounds.
  for (const a of Object.values(arms)) {
    for (let w = 0; w < WARMUPS; w++) a.run();
  }
  const names = Object.keys(arms);
  const mins = {};
  for (const n of names) mins[n] = Infinity;
  const roundMs = [];
  const calibrations = [];
  // The burst guard: a round whose calibration kernel reads past
  // CALIBRATION_BURST_FACTOR is a misbiased clock's round — its walls name
  // the burst, not the arm, so it is recorded but never counted toward a
  // min. Rounds run until ROUNDS healthy rounds are collected (or the
  // attempt budget dies trying, and the record says so).
  let healthy = 0;
  let attempts = 0;
  while (healthy < ROUNDS && attempts < ROUNDS * 4) {
    attempts += 1;
    const order = names.slice(attempts % names.length).concat(names.slice(0, attempts % names.length));
    const times = {};
    for (const n of order) {
      times[n] = arms[n].run();
    }
    const cal = calibrationReading();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    roundMs.push({ times, cal: Number(cal.ratio.toFixed(2)), poisoned });
    calibrations.push({ ratio: Number(cal.ratio.toFixed(2)), verdict: cal.verdict, counted: !poisoned });
    if (poisoned) continue;
    healthy += 1;
    for (const n of order) {
      if (times[n] < mins[n]) mins[n] = times[n];
    }
  }
  if (healthy < ROUNDS) {
    record.burstNote =
      `${config.name}: only ${healthy} of ${ROUNDS} wanted rounds survived the burst guard in ${attempts} attempts — its mins ride the healthy rounds alone`;
  }

  // The ratios: each spelling's on/off speedup beside its min walls.
  const spellings = Object.keys(config.sides);
  const ratios = {};
  for (const s of spellings) {
    const on = mins[`${s}/on`];
    const off = mins[`${s}/off`];
    ratios[`${s} on/off`] = Number((off / on).toFixed(2));
  }

  // The leak law over the whole timed story: every arm's shared instance
  // drains to zero live objects after the last checksum call.
  for (const [name, a] of Object.entries(arms)) {
    const live = a.liveObjects();
    if (live !== 0) {
      throw new Error(`${config.name}/${name}: leaked ${live} live objects`);
    }
  }

  record.configs[config.name] = {
    reason: config.reason,
    checksum: outputs[names[0]].trim(),
    reps: config.reps,
    minMs: Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, Number(v.toFixed(2))])),
    ratios,
    rounds: roundMs.map((r) => ({
      ms: Object.fromEntries(Object.entries(r.times).map(([k, v]) => [k, Number(v.toFixed(2))])),
      cal: r.cal,
      counted: !r.poisoned,
    })),
    healthyRounds: healthy,
    attempts,
    calibrationRatios: calibrations,
  };
  const ratioLine = spellings
    .map((s) => `${s} ${ratios[`${s} on/off`]}x`)
    .join(", ");
  console.log(
    `${config.name}: ${ratioLine} | walls ${names
      .map((n) => `${n}=${mins[n].toFixed(1)}`)
      .join(" ")} | cal ${calibrations.map((c) => c.ratio).join("/")}`,
  );
}

const loadEnd = osMod.loadavg();
record.loadAverageAtEnd = loadEnd.map((v) => v.toFixed(2)).join(" ");

const outPath = join(args.values.outDir, "kernels.json");
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${outPath}`);
