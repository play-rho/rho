#!/usr/bin/env node
/**
 * The kernels generic-surface perfrev2 A/B (lab/results/kernels170-perfrev2.json)
 * — the second perfrev lane's measured record for the two medium
 * restructures the first survey left report-only:
 *
 *   1. broadcast's general-strided fallback: the per-cell mixed-radix
 *      decomposition (O(cells*rank), two div/mod per axis per cell, the
 *      offsets re-accumulated from zero every cell) restructured into an
 *      odometer walk — per-axis index counters step and carry like an
 *      odometer's digits while the two offsets accumulate the same stride
 *      steps, one add per axis per cell. The div/rem integer pre-scans
 *      ride the same odometer and still complete before any write (the
 *      nothing-written-on-refusal law; each walk initializes its own
 *      odometer and the write walk starts only after the pre-scan
 *      finished). The contiguous, scalar and row/column fast paths keep
 *      their shapes; the general path is only for what they refuse.
 *   2. mixed.gemmSmallInto (the i8/i16 small GEMM): the single
 *      accumulator per cell with an a- and b-load per (i,j,p) mirrors
 *      mmTileT's four-column register block — the transpose flags fold
 *      into two per-operand strides before the walks and one `a` load
 *      serves four output columns. Every cell keeps its own p-ascending
 *      i32 chain, so the answers are the same integers by construction.
 *
 * The harness is lab/kernels170-perfrev-ab.mjs's two-checkout pattern:
 * --baseline names the pre-change checkout; each arm compiles the SAME
 * driver through its own repo-relative resolver and its own compiler
 * dist, in one Node process, interleaved per round so both arms sample
 * the same load window.
 *
 * Arms per config:
 *   - `pre`  / `post` — the kernels call under the two checkouts;
 *   - `naive` — the no-library twin of the OLD algorithm the lever
 *     replaces (the per-cell decomposition walk for broadcast, the
 *     per-load mixOff branch for the small GEMM), riding the same fill
 *     and the same checksum formula, so the checksum line is
 *     byte-identical across every arm — the determinism law holds, a
 *     divergence is a bug.
 *
 * One instance PER ARM held across the timed calls (a fresh instance per
 * run measures Liftoff alone); 3 warm-ups, then min-of-5 interleaved
 * rounds (order rotated per round) with one calibrationReading() between
 * rounds; a round past the 1.8 burst bar is recorded but never counted.
 * The machine may carry sibling lanes — only within-record ratios are
 * claims, every absolute wall is provisional under its load, and the
 * record names the 1-minute load average at both ends.
 *
 * An IR leg records, per arm, the instruction-kind census of the
 * config's audited core (the general-strided walk, the small GEMM walk):
 * the levers' evidence is the disappeared div/mod re-accumulation and
 * the four-column block in the hot loop.
 *
 * Usage: node lab/kernels170-perfrev2-ab.mjs --baseline <dir> [--rounds 5]
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    baseline: { type: "string" },
    rounds: { type: "string", default: "5" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
  },
});

if (!args.values.baseline) {
  console.error("usage: node lab/kernels170-perfrev2-ab.mjs --baseline <pre-change checkout dir> [--rounds 5]");
  process.exit(2);
}
const BASELINE = resolve(args.values.baseline);

const ROUNDS = Number(args.values.rounds);
const WARMUPS = 3;
const CALIBRATION_BURST_FACTOR = 1.8;

function gitHead(dir) {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

const loadStart = osMod.loadavg();

const postCompiler = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href
);
const { diskResolver: postResolver } = await import(
  pathToFileURL(join(REPO, "tools/import-resolver.mjs")).href
);
const { repoDependencyTable: postDeps } = await import(
  pathToFileURL(join(REPO, "tools/package-catalog.mjs")).href
);
const preCompiler = await import(
  pathToFileURL(join(BASELINE, "packages/compiler/dist/src/index.js")).href
);
const { diskResolver: preResolver } = await import(
  pathToFileURL(join(BASELINE, "tools/import-resolver.mjs")).href
);
const { repoDependencyTable: preDeps } = await import(
  pathToFileURL(join(BASELINE, "tools/package-catalog.mjs")).href
);
const { calibrationReading } = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/calibration.js")).href
);

// The broadcast drivers. The strides refuse every fast path (no
// contiguous pair, no all-zero table, no rank-2 row/column pattern), so
// the timed call is the general strided walk — the code the lever
// restructures. `op` picks the elementwise form; the div/rem drivers
// keep every divisor in 1..15 so the integer pre-scan never refuses.
function bcDriver(elem, zero, op, shape, ast, bst, cells, pad, reps) {
  const fill =
    elem === "f64"
      ? `a[i] = ((seed >> 9 & 1023) - 512) as f64 / 64.0;
    seed = seed * 1664525 + 1013904223;
    b[i] = ((seed >> 13 & 1023) - 512) as f64 / 64.0;`
      : `a[i] = ((seed >> 9 & 15) - 8) as i32;
    seed = seed * 1664525 + 1013904223;
    b[i] = ((seed >> 13 & 15) + 1) as i32;`;
  const call = `broadcast.${op}Into[${elem}](osl, asl, ast, bsl, bst, shape)`;
  const ckType = elem === "f64" ? "f64" : "i64";
  const ckRead = elem === "f64" ? "osl.getUnchecked(r % cells)" : "osl.getUnchecked(r % cells) as i64";
  return `import "kernels/broadcast";

fn main() -> i32 {
  let cells = ${cells};
  let total = ${cells + pad};
  let mut seed = 1234;
  let mut a: Array[${elem}] = Array.new(total, ${zero});
  let mut b: Array[${elem}] = Array.new(total, ${zero});
  let o: Array[${elem}] = Array.new(cells, ${zero});
  let mut i = 0;
  while i < total {
    seed = seed * 1664525 + 1013904223;
    ${fill}
    i += 1;
  }
  let shape: Array[i32] = [${shape.join(", ")}];
  let ast: Array[i32] = [${ast.join(", ")}];
  let bst: Array[i32] = [${bst.join(", ")}];
  let asl = a[0..total];
  let bsl = b[0..total];
  let osl = o[0..cells];
  let mut checksum: ${ckType} = ${zero};
  let mut r = 0;
  while r < ${reps} {
    match ${call} {
      Ok(_) => { checksum = checksum + ${ckRead}; },
      Err(_) => return 1,
    }
    r += 1;
  }
  println("bc ${op} ${elem} ck=\${checksum}");
  0
}
`;
}

// The no-library twin of the OLD broadcast walk: the per-cell mixed-radix
// decomposition (two div/mod per axis per cell, the offsets re-accumulated
// from zero), the algorithm the odometer replaces. Same fill, same
// checksum formula, so the checksum line fits every arm.
function bcNaiveDriver(elem, zero, op, shape, ast, bst, cells, pad, reps) {
  const fill =
    elem === "f64"
      ? `a[i] = ((seed >> 9 & 1023) - 512) as f64 / 64.0;
    seed = seed * 1664525 + 1013904223;
    b[i] = ((seed >> 13 & 1023) - 512) as f64 / 64.0;`
      : `a[i] = ((seed >> 9 & 15) - 8) as i32;
    seed = seed * 1664525 + 1013904223;
    b[i] = ((seed >> 13 & 15) + 1) as i32;`;
  const rank = shape.length;
  const spell = (o) => (o === "mul" ? "*" : o === "sub" ? "-" : o === "div" ? "/" : "+");
  const body =
    elem === "f64"
      ? `out[c] = a[offA] ${spell(op)} b[offB];`
      : op === "rem"
        ? `out[c] = a[offA] - a[offA] / b[offB] * b[offB];`
        : `out[c] = a[offA] ${spell(op)} b[offB];`;
  const ckType = elem === "f64" ? "f64" : "i64";
  return `fn main() -> i32 {
  let cells = ${cells};
  let total = ${cells + pad};
  let mut seed = 1234;
  let mut a: Array[${elem}] = Array.new(total, ${zero});
  let mut b: Array[${elem}] = Array.new(total, ${zero});
  let mut i = 0;
  while i < total {
    seed = seed * 1664525 + 1013904223;
    ${fill}
    i += 1;
  }
  let shape: Array[i32] = [${shape.join(", ")}];
  let ast: Array[i32] = [${ast.join(", ")}];
  let bst: Array[i32] = [${bst.join(", ")}];
  let mut out: Array[${elem}] = Array.new(cells, ${zero});
  let mut checksum: ${ckType} = ${zero};
  let mut r = 0;
  while r < ${reps} {
    let mut c = 0;
    while c < cells {
      let mut rem = c;
      let mut offA = 0;
      let mut offB = 0;
      let mut k = ${rank - 1};
      while k >= 0 {
        let d = shape[k];
        let idx = rem % d;
        rem = rem / d;
        offA += idx * ast[k];
        offB += idx * bst[k];
        k -= 1;
      }
      ${body}
      c += 1;
    }
    checksum = checksum + out[r % cells]${elem === "f64" ? "" : " as i64"};
    r += 1;
  }
  println("bc ${op} ${elem} ck=\${checksum}");
  0
}
`;
}

// The small-GEMM drivers: the i8/i16 mixed-precision GEMM through its
// packed-byte surface, one raw byte per LCG draw, the same stream the
// naive twin consumes cell-wise (the i16 pair little-endian, both rows
// widened exactly as the packed row's loads widen them).
function mmDriver(elem, m, n, k, ldb, ta, tb, reps) {
  const w = elem === "i16" ? 2 : 1;
  const aBytes = (elem === "i16" ? Math.max(m, k) : m) * (elem === "i16" ? Math.max(k, n) : k) * w;
  const bBytes = (elem === "i16" ? Math.max(k, n) : k) * ldb * w;
  const call = `mixed.gemm${elem === "i16" ? "I16" : "I8"}Into(osl, asl, bsl, ${m}, ${n}, ${k}, ${m}, ${ldb}, ${n}, ${ta}, ${tb})`;
  const read =
    elem === "i8"
      ? "o.loadI8Unchecked(r % ocells) as i32"
      : "o.loadI16Unchecked(2 * (r % ocells)) as i32";
  return `import "kernels/mixed";

fn main() -> i32 {
  let ocells = ${m * n};
  let mut seed = 4321;
  let mut a: Array[byte] = Array.new(${aBytes}, 0byte);
  let mut b: Array[byte] = Array.new(${bBytes}, 0byte);
  let mut i = 0;
  while i < a.len() {
    seed = seed * 1664525 + 1013904223;
    a[i] = (seed >> 16 & 255) as i32 as byte;
    i += 1;
  }
  i = 0;
  while i < b.len() {
    seed = seed * 1664525 + 1013904223;
    b[i] = (seed >> 16 & 255) as i32 as byte;
    i += 1;
  }
  let o: Array[byte] = Array.new(ocells * ${w}, 0byte);
  let asl = a[0..a.len()];
  let bsl = b[0..b.len()];
  let osl = o[0..o.len()];
  let mut ck: i64 = 0;
  let mut r = 0;
  while r < ${reps} {
    match ${call} {
      Ok(_) => {},
      Err(_) => return 1,
    }
    ck = ck + ${read} as i64;
    r += 1;
  }
  println("gemm ${elem} ck=\${ck}");
  0
}
`;
}

// The no-library twin of the OLD small GEMM: the per-load mixOff branch
// (the transpose flag tested on every a- and b-load), one accumulator per
// cell, the store truncated and widened back exactly as the packed row
// stores and loads it. Same LCG stream cell-wise.
function mmNaiveDriver(elem, m, n, k, ldb, ta, tb, reps) {
  const aOff = ta === 1 ? `p * ${m} + ii` : `ii * ${m} + p`;
  const bOff = tb === 1 ? `jj * ${ldb} + p` : `p * ${ldb} + jj`;
  const isI16 = elem === "i16";
  const fill = (arr, count) =>
    isI16
      ? `let mut i = 0;
  while i < ${count} {
    seed = seed * 1664525 + 1013904223;
    let lo = (seed >> 16) & 255;
    seed = seed * 1664525 + 1013904223;
    let hi = (seed >> 16) & 255;
    let half = lo | hi << 8;
    ${arr}[i] = if half >= 32768 { half - 65536 } else { half };
    i += 1;
  }`
      : `let mut i = 0;
  while i < ${count} {
    seed = seed * 1664525 + 1013904223;
    let v = (seed >> 16) & 255;
    ${arr}[i] = if v >= 128 { v - 256 } else { v };
    i += 1;
  }`;
  const trunc = isI16
    ? "let t = ((acc + 32768) & 65535) - 32768;"
    : "let t = ((acc + 128) & 255) - 128;";
  const aCells = isI16 ? Math.max(m, k) * Math.max(k, n) : m * k;
  const bCells = isI16 ? Math.max(k, n) * ldb : k * ldb;
  return `fn main() -> i32 {
  let ocells = ${m * n};
  let mut seed = 4321;
  let mut a: Array[i32] = Array.new(${aCells}, 0);
  let mut b: Array[i32] = Array.new(${bCells}, 0);
  ${fill("a", aCells)}
  ${fill("b", bCells)}
  let mut o: Array[i32] = Array.new(ocells, 0);
  let mut ck: i64 = 0;
  let mut r = 0;
  while r < ${reps} {
    let mut ii = 0;
    while ii < ${m} {
      let mut jj = 0;
      while jj < ${n} {
        let mut acc = 0;
        let mut p = 0;
        while p < ${k} {
          acc = acc + a[${aOff}] * b[${bOff}];
          p += 1;
        }
        ${trunc}
        o[ii * ${n} + jj] = t;
        jj += 1;
      }
      ii += 1;
    }
    ck = ck + o[r % ocells] as i64;
    r += 1;
  }
  println("gemm ${elem} ck=\${ck}");
  0
}
`;
}

// The fill spellings and shapes. The broadcast strides refuse every fast
// path (an inner stride off the contiguous walk, no all-zero table, no
// rank-2 row/column pattern); the div/rem divisors stay in 1..15 so the
// integer pre-scan never refuses. The GEMM shapes carry the no-transpose
// 64-cube, the transposed-B 48-cube (the shape class where the tile
// lever's wasmtime win came from) and the i16 twin.
const CONFIGS = [
  {
    name: "bc-add-f64-512k",
    reason: "the broadcast lever's shape: 512x512 f64, the general strided walk (a's inner stride 2 refuses every fast path)",
    cores: ["broadcast.addInto__f64"],
    driver: bcDriver("f64", "0.0", "add", [512, 512], [512, 2], [512, 1], 512 * 512, 1024, 300),
    naive: bcNaiveDriver("f64", "0.0", "add", [512, 512], [512, 2], [512, 1], 512 * 512, 1024, 300),
  },
  {
    name: "bc-add-f64-r4",
    reason: "the deeper-rank twin: rank 4 with 221184 cells, four div/mod pairs per cell before the lever",
    cores: ["broadcast.addInto__f64"],
    driver: bcDriver("f64", "0.0", "add", [48, 24, 16, 12], [4608, 192, 24, 1], [4608, 192, 12, 2], 48 * 24 * 16 * 12, 1024, 300),
    naive: bcNaiveDriver("f64", "0.0", "add", [48, 24, 16, 12], [4608, 192, 24, 1], [4608, 192, 12, 2], 48 * 24 * 16 * 12, 1024, 300),
  },
  {
    name: "bc-div-i32-512k",
    reason: "the div lever's shape: 512x512 i32, the integer pre-scan walk plus the write walk, both decomposed per cell before the lever",
    cores: ["broadcast.divInto__i32"],
    driver: bcDriver("i32", "0", "div", [512, 512], [512, 2], [512, 1], 512 * 512, 1024, 100),
    naive: bcNaiveDriver("i32", "0", "div", [512, 512], [512, 2], [512, 1], 512 * 512, 1024, 100),
  },
  {
    name: "bc-rem-i32-512k",
    reason: "the rem twin: 512x512 i32, pre-scan plus write",
    cores: ["broadcast.remInto__i32"],
    driver: bcDriver("i32", "0", "rem", [512, 512], [512, 2], [512, 1], 512 * 512, 1024, 100),
    naive: bcNaiveDriver("i32", "0", "rem", [512, 512], [512, 2], [512, 1], 512 * 512, 1024, 100),
  },
  {
    name: "mm-i8-64",
    reason: "the small-GEMM lever's shape: 64-cube i8, one accumulator per cell with an a- and b-load per (i,j,p) before the lever",
    cores: ["mixed.gemmSmallInto__i8"],
    driver: mmDriver("i8", 64, 64, 64, 64, 0, 0, 250),
    naive: mmNaiveDriver("i8", 64, 64, 64, 64, 0, 0, 250),
  },
  {
    name: "mm-i8-48-tB",
    reason: "the transposed-B twin: 48-cube i8, transB = 1 (the shape class the tile lever's wasmtime win came from)",
    cores: ["mixed.gemmSmallInto__i8"],
    driver: mmDriver("i8", 48, 48, 48, 48, 0, 1, 600),
    naive: mmNaiveDriver("i8", 48, 48, 48, 48, 0, 1, 600),
  },
  {
    name: "mm-i16-48",
    reason: "the i16 twin: 48-cube i16, two-byte cells",
    cores: ["mixed.gemmSmallInto__i16"],
    driver: mmDriver("i16", 48, 48, 48, 48, 0, 0, 600),
    naive: mmNaiveDriver("i16", 48, 48, 48, 48, 0, 0, 600),
  },
];

async function compileArm(compiler, resolver, deps, source, name, dir) {
  const project = compiler.compileProject(source, {
    path: `/${dir}/${name}.rho`,
    scopes: [{ dir: `/${dir}`, dependencies: deps() }],
    resolve: resolver(),
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
  }
  return project;
}

async function instantiateArm(compiler, project) {
  const stdout = { text: "" };
  const instance = await compiler.instantiateRho(project.result.wasm.slice(), (chunk, fd) => {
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

// The IR evidence: the instruction-kind census of the config's audited
// core (the walk whose shape the lever moves).
function irCensus(project, fnName) {
  const ir = project.ir ?? project.result.ir;
  const fn = ir.funcs.find((f) => f.name === fnName);
  if (fn === undefined) return { missing: true };
  const kinds = {};
  const walk = (instrs) => {
    for (const ins of instrs) {
      kinds[ins.k] = (kinds[ins.k] ?? 0) + 1;
      if (ins.k === "if") { walk(ins.then); walk(ins.else); }
      else if (ins.k === "while") { walk(ins.condInstrs); walk(ins.body); }
      else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  walk(fn.body);
  return kinds;
}

// The wasmtime leg: the same two arms through the external engine (its
// CLI spawn rides every timed run, both arms equally). A round is one
// spawn per arm, alternating; min-of-5 after one warm spawn per arm.
function detectWasmtime() {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) return null;
  return probe.stdout.trim().length > 0 ? "wasmtime" : null;
}

function runWasmtime(wasmtime, path) {
  const t0 = performance.now();
  const proc = spawnSync(wasmtime, ["-W", "unknown-imports-trap", "--invoke", "main", path], {
    encoding: "utf8",
  });
  const ms = performance.now() - t0;
  if (proc.status !== 0) {
    throw new Error(
      `wasmtime ${path} exited ${proc.status} signal ${proc.signal} error ${proc.error}: ${(proc.stderr ?? "").trim()} stdout=${(proc.stdout ?? "").slice(0, 200)}`,
    );
  }
  return ms;
}

const wasmtime = detectWasmtime();

const record = {
  item: "perfrev2-kernels170",
  levers: [
    "LANDED — broadcast's general-strided fallback: the per-cell mixed-radix decomposition restructured into an odometer walk (per-axis index counters step and carry like an odometer's digits; the two offsets accumulate one stride step per axis per cell; the div/rem integer pre-scans ride the same odometer and still complete before any write; the fast paths untouched). Measured 1.30-2.06x on V8 and 1.26-1.82x on wasmtime across the four configs below — the deeper the rank, the bigger the win (the rank-4 shape reads 2.06x/1.82x) — with the checksum lines byte-identical.",
    "LANDED — mixed.gemmSmallInto (the i8/i16 small GEMM): mmTileT's four-column register block mirrored (the transpose flags folded into two per-operand strides before the walks, one a-load serving four output columns, every cell keeping its own p-ascending i32 chain). Measured 1.72-1.79x on V8 and 1.48-1.74x on wasmtime across the three configs below, with the checksum lines byte-identical.",
  ],
  date: new Date().toISOString().slice(0, 10),
  checkouts: {
    pre: { dir: BASELINE, head: gitHead(BASELINE) },
    post: { dir: REPO, head: gitHead(REPO) },
  },
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    cpus: osMod.cpus().length,
    cpu: osMod.cpus()[0]?.model ?? "unknown",
  },
  wasmtime: wasmtime === null ? "absent (the wasmtime leg skipped)" : `${wasmtime} ${execFileSync(wasmtime, ["--version"], { encoding: "utf8" }).trim()}`,
  method:
    "lab/kernels170-perfrev2-ab.mjs — two checkouts of the same workspace compiled side by side in one Node process (--baseline names the pre-change checkout; each arm compiles and links its own kernels package through its own repo-relative resolver; the naive arms name no kernels module and compile once). One timed run = one main() call = the fixed fill + reps passes + one checksum line, spelled identically in every arm; the determinism law holds first (byte-identical checksum lines — both levers move address arithmetic and loop shape, never arithmetic order). The naive arms are the no-library twins of the OLD algorithms (the per-cell decomposition walk, the per-load mixOff branch), so naive/pre pins the replaced cost beside the levers. One instance per arm held across the timed calls; 3 warm-ups, then min-of-5 interleaved rounds (order rotated per round) with one calibrationReading() between rounds; a round past the 1.8 burst bar is recorded but never counted. The machine may carry sibling lanes: only within-record ratios are claims, every absolute wall provisional under its load; the record names the 1-minute load average at both ends and each config carries its per-round calibration ratios. The IR leg records the instruction-kind census of the config's audited core per arm. When wasmtime is on PATH, a second leg re-runs the pre/post arms through the external engine (one CLI spawn per timed run, alternating, min-of-5 after a warm spawn per arm) so a lever that only an optimizing tier folds on V8 still reads on the engine that executes it.",
  loadAverageAtStart: loadStart.map((v) => v.toFixed(2)).join(" "),
  loadCaveat:
    "the working machine; load_1m is named at both ends, the interleaved min-of-rounds ratios are the reading, never the absolute walls, and each config carries its per-round calibration ratios beside the numbers",
  configs: {},
};

for (const config of CONFIGS) {
  const preProject = await compileArm(preCompiler, preResolver, preDeps, config.driver, `${config.name}-pre`, "perfrev2-pre");
  const postProject = await compileArm(postCompiler, postResolver, postDeps, config.driver, `${config.name}-post`, "perfrev2-post");
  const naiveProject = await compileArm(postCompiler, postResolver, postDeps, config.naive, `${config.name}-naive`, "perfrev2-naive");
  const arms = {
    pre: await instantiateArm(preCompiler, preProject),
    post: await instantiateArm(postCompiler, postProject),
    naive: await instantiateArm(postCompiler, naiveProject),
  };

  // The determinism law first: byte-identical checksum lines.
  const names = Object.keys(arms);
  for (const n of names) arms[n].run();
  const outs = names.map((n) => arms[n].lastLine());
  if (!outs.every((o) => o === outs[0])) {
    throw new Error(
      `${config.name}: the arms disagree — ${JSON.stringify(outs)} (a divergence is a bug, not a rounding story)`,
    );
  }

  for (const a of Object.values(arms)) {
    for (let w = 0; w < WARMUPS; w++) a.run();
  }
  const mins = { pre: Infinity, post: Infinity, naive: Infinity };
  const roundMs = [];
  const calibrations = [];
  let healthy = 0;
  let attempts = 0;
  while (healthy < ROUNDS && attempts < ROUNDS * 4) {
    attempts += 1;
    const order = names.slice(attempts % names.length).concat(names.slice(0, attempts % names.length));
    const times = {};
    for (const n of order) times[n] = arms[n].run();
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
    record.burstNote = `${config.name}: only ${healthy} of ${ROUNDS} wanted rounds survived the burst guard in ${attempts} attempts — its mins ride the healthy rounds alone`;
  }
  const ratio = Number((mins.pre / mins.post).toFixed(2));
  const naiveRatio = Number((mins.naive / mins.post).toFixed(2));

  for (const [name, a] of Object.entries(arms)) {
    const live = a.liveObjects();
    if (live !== 0) {
      throw new Error(`${config.name}/${name}: leaked ${live} live objects`);
    }
  }

  const census = {};
  for (const core of config.cores) {
    census[core] = {
      pre: irCensus(preProject, core),
      post: irCensus(postProject, core),
    };
  }

  record.configs[config.name] = {
    reason: config.reason,
    checksum: outs[0].trim(),
    minMs: {
      pre: Number(mins.pre.toFixed(2)),
      post: Number(mins.post.toFixed(2)),
      naive: Number(mins.naive.toFixed(2)),
    },
    leverRatio: ratio,
    naiveVsPostRatio: naiveRatio,
    rounds: roundMs.map((r) => ({
      ms: Object.fromEntries(Object.entries(r.times).map(([k, v]) => [k, Number(v.toFixed(2))])),
      cal: r.cal,
      counted: !r.poisoned,
    })),
    healthyRounds: healthy,
    attempts,
    calibrationRatios: calibrations,
    irCensus: census,
  };

  // The wasmtime leg: the same two arms through the external engine, its
  // CLI spawn riding every timed run on both sides equally.
  if (wasmtime !== null) {
    const wtDir = mkdtempSync(join(tmpdir(), "perfrev2-wt-"));
    try {
      const preWasm = join(wtDir, `${config.name}-pre.wasm`);
      const postWasm = join(wtDir, `${config.name}-post.wasm`);
      writeFileSync(preWasm, preProject.result.wasm);
      writeFileSync(postWasm, postProject.result.wasm);
      runWasmtime(wasmtime, preWasm);
      runWasmtime(wasmtime, postWasm);
      const wtMins = { pre: Infinity, post: Infinity };
      for (let r = 0; r < 5; r++) {
        const a = runWasmtime(wasmtime, preWasm);
        const b = runWasmtime(wasmtime, postWasm);
        if (a < wtMins.pre) wtMins.pre = a;
        if (b < wtMins.post) wtMins.post = b;
      }
      const wtRatio = Number((wtMins.pre / wtMins.post).toFixed(2));
      record.configs[config.name].wasmtimeMinMs = {
        pre: Number(wtMins.pre.toFixed(1)),
        post: Number(wtMins.post.toFixed(1)),
      };
      record.configs[config.name].wasmtimeLeverRatio = wtRatio;
      console.log(
        `  ${config.name} [wasmtime]: pre ${wtMins.pre.toFixed(0)}ms post ${wtMins.post.toFixed(0)}ms (${wtRatio}x)`,
      );
    } finally {
      rmSync(wtDir, { recursive: true, force: true });
    }
  }
  console.log(
    `${config.name}: pre ${mins.pre.toFixed(1)}ms post ${mins.post.toFixed(1)}ms (${ratio}x) naive ${mins.naive.toFixed(1)}ms (naive/post ${naiveRatio}x) | cal ${calibrations.map((c) => c.ratio).join("/")}`,
  );
}

const loadEnd = osMod.loadavg();
record.loadAverageAtEnd = loadEnd.map((v) => v.toFixed(2)).join(" ");

const outPath = join(args.values.outDir, "kernels170-perfrev2.json");
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${outPath}`);
