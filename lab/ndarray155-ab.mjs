#!/usr/bin/env node
/**
 * The ndarray A/B (lab/results/ndarray155.json) — the lane that answers
 * whether @rho-libs/ndarray's advertised convenience keeps the kernels'
 * gains: every benchmarked path's LIBRARY spelling (the call a consumer
 * writes, shape gates and the output allocation included) against the
 * NAIVE spellings a consumer could hand-roll — a plain rho loop over
 * Array[f32] and, on the V8 leg only, a plain Float32Array loop — with
 * the two rho sides interleaved in one Node process under the default
 * build, and the same module bytes re-run under wasmtime.
 *
 * The paths, one config each with its sizes: the elementwise family that
 * answers a new array (add at the small, tail and 4096-bulk sizes, mul at
 * the bulk size, addScalar), the no-temporary/Into family (addInto at the
 * same three sizes, scaleInPlace at small and bulk, the fused mulAddInto,
 * addBroadcastInto), the broadcast zip (addBroadcast), the reductions
 * (sum at small and bulk, dot, min) and the matmul (64x64x64 and
 * 128x128x128). The allocating walks pay the library's output allocation
 * on BOTH sides — the naive twin allocates its own fresh output array in
 * the same pass — so the A/B isolates the library's shape/broadcast
 * overhead and its kernel choice, not the allocation itself. Construction
 * (densef32.from's own copy) sits outside the reps loop on both sides
 * alike; the fill and the checksum scaffolding are byte-identical across
 * a config's sides — only the hot walk differs.
 *
 * Laws before timing: the byte-identical checksum lines across the rho
 * sides of a config (a divergence is a bug, not a rounding story), the
 * JS arm's value verified against the rho line, live objects == 0 after
 * every run, and the cross-engine bit law — each side compiled at the
 * wasmtime reps prints the SAME line on V8 and under wasmtime. Timing:
 * 3 warm-ups, then min-of-ROUNDS interleaved rounds (order rotated per
 * round, --rounds; 3 by default) with one calibrationReading() between
 * rounds on the V8 leg; the wasmtime leg takes the min of WASMTIME_SPAWNS
 * timed spawns per side (one process per spawn, --wasmtimeSpawns; 5 by
 * default, so the process start rides every wall equally). A calibration
 * ratio past the burst bar names that round poisoned in the record beside
 * its samples. Only within-engine ratios are claims; every absolute wall
 * is provisional under its load.
 *
 * Usage: pnpm build && node lab/ndarray155-ab.mjs [--rounds 3] [--wasmtimeSpawns 5]
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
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
    wasmtimeSpawns: { type: "string", default: "5" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
  },
});

const ROUNDS = Number(args.values.rounds);
const WASMTIME_SPAWNS = Number(args.values.wasmtimeSpawns);
const WARMUPS = 3;
/** The burst bar: a calibration ratio past it names a misbiased round (the
 * sibling lanes' compile bursts), and that round's walls count for nothing. */
const CALIBRATION_BURST_FACTOR = 1.8;
/** The parity bar: an ndarray-over-naive ratio at or under it reads as
 * parity-or-better — the advertised-gain bar this record judges by. The
 * band is the V8 harness's own observed inter-round noise on these walks
 * (a few percent), widened to cover the wasmtime leg's process-start
 * share. A ratio above it is a miss, recorded as measured. */
const PARITY_RATIO = 1.1;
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

async function compileDriver(lines, name) {
  const source = lines.join("\n");
  const project = compiler.compileProject(source, {
    path: `/ndarray155-ab/${name}.rho`,
    scopes: [{ dir: "/ndarray155-ab", dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
  }
  return project.result.wasm;
}

/** One instance PER ARM, held across every timed call (the counting basis
 * lab/kernels149-ab.mjs pinned: a fresh instance per run measures Liftoff
 * alone). The stdout sink accumulates every main() call's line; the
 * checksum law reads the LAST line. */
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

function detectWasmtimeVersion() {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) return null;
  return probe.stdout.trim();
}

/** One wasmtime spawn: write the module, invoke main once, take the wall
 * (process start included — the constant additive the record's method
 * names) and the checksum line. */
function spawnWasmtime(wasm, slug) {
  const dir = mkdtempSync(join(tmpdir(), "ndarray155-"));
  const path = join(dir, `${slug}.wasm`);
  try {
    writeFileSync(path, wasm);
    const t0 = performance.now();
    const proc = spawnSync("wasmtime", ["-W", "unknown-imports-trap", "--invoke", "main", path], {
      encoding: "utf8",
    });
    const ms = performance.now() - t0;
    if (proc.error) throw new Error(`wasmtime failed to spawn: ${proc.error.message}`);
    if (proc.status !== 0) {
      throw new Error(`wasmtime exited with code ${proc.status}: ${proc.stderr.trim()}`);
    }
    const firstLine = proc.stdout.trim().split("\n")[0] ?? "";
    return { ms, line: firstLine };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------ families --

/** The elementwise family that answers a NEW array: two fixed operands,
 * one fresh output per pass, the last cell read into the f32 checksum.
 * Both sides allocate the output in the pass; the library side pays the
 * shape gate and the kernels core call, the naive side its own plain
 * loop. The fill, the driver and the checksum scaffolding are the same
 * lines on both sides; only the pass body differs. */
function binaryOpConfig({ name, note, n, reps, wasmtimeReps, op, bValue }) {
  const naiveOp = op === "mul" ? "*" : "+";
  return {
    name,
    note,
    class: "elementwise (allocating)",
    size: n,
    reps,
    wasmtimeReps,
    ndarrayLines: [
      'import "ndarray/densef32";',
      "",
      "fn main() -> i32 {",
      `  let n = ${n};`,
      "  let shape: Array[i32] = [n];",
      "  let a = match densef32.from(Array.new(n, 1.25), shape) { Ok(m) => m, Err(_) => return 1 };",
      `  let b = match densef32.from(Array.new(n, ${bValue}), shape) { Ok(m) => m, Err(_) => return 1 };`,
      "  let mut acc: f32 = 0.0;",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      `    let c = match densef32.${op}(a, b) { Ok(m) => m, Err(_) => return 1 };`,
      "    acc += c.data[n - 1];",
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ],
    naiveLines: [
      "fn main() -> i32 {",
      `  let n = ${n};`,
      "  let a: Array[f32] = Array.new(n, 1.25);",
      `  let b: Array[f32] = Array.new(n, ${bValue});`,
      "  let mut acc: f32 = 0.0;",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    let mut out: Array[f32] = Array.new(n, 0.0);",
      "    let mut i = 0;",
      "    while i < n {",
      `      out[i] = a[i] ${naiveOp} b[i];`,
      "      i += 1;",
      "    }",
      "    acc += out[n - 1];",
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ],
    js: (jsReps) => {
      const a = new Float32Array(n).fill(1.25);
      const b = new Float32Array(n).fill(bValue);
      const fr = Math.fround;
      let acc = 0;
      for (let r = 0; r < jsReps; r++) {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          out[i] = op === "mul" ? a[i] * b[i] : a[i] + b[i];
        }
        acc = fr(acc + out[n - 1]);
      }
      return acc;
    },
  };
}

/** The scalar-elementwise member: the library's addScalar (no Result —
 * there is no shape to refuse) against the plain add loop. */
function scalarConfig({ name, note, n, reps, wasmtimeReps }) {
  return {
    name,
    note,
    class: "elementwise (allocating)",
    size: n,
    reps,
    wasmtimeReps,
    ndarrayLines: [
      'import "ndarray/densef32";',
      "",
      "fn main() -> i32 {",
      `  let n = ${n};`,
      "  let shape: Array[i32] = [n];",
      "  let a = match densef32.from(Array.new(n, 1.25), shape) { Ok(m) => m, Err(_) => return 1 };",
      "  let mut acc: f32 = 0.0;",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    let c = densef32.addScalar(a, 0.5);",
      "    acc += c.data[n - 1];",
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ],
    naiveLines: [
      "fn main() -> i32 {",
      `  let n = ${n};`,
      "  let a: Array[f32] = Array.new(n, 1.25);",
      "  let mut acc: f32 = 0.0;",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    let mut out: Array[f32] = Array.new(n, 0.0);",
      "    let mut i = 0;",
      "    while i < n {",
      "      out[i] = a[i] + 0.5;",
      "      i += 1;",
      "    }",
      "    acc += out[n - 1];",
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ],
    js: (jsReps) => {
      const a = new Float32Array(n).fill(1.25);
      const fr = Math.fround;
      let acc = 0;
      for (let r = 0; r < jsReps; r++) {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          out[i] = a[i] + 0.5;
        }
        acc = fr(acc + out[n - 1]);
      }
      return acc;
    },
  };
}

/** The Into family: the no-temporary spelling — the output is built once
 * outside the reps loop on both sides, and every pass rewrites it whole. */
function intoConfig({ name, note, n, reps, wasmtimeReps }) {
  return {
    name,
    note,
    class: "elementwise (Into/no-temporary)",
    size: n,
    reps,
    wasmtimeReps,
    ndarrayLines: [
      'import "ndarray/densef32";',
      "",
      "fn main() -> i32 {",
      `  let n = ${n};`,
      "  let shape: Array[i32] = [n];",
      "  let a = match densef32.from(Array.new(n, 1.25), shape) { Ok(m) => m, Err(_) => return 1 };",
      "  let b = match densef32.from(Array.new(n, 0.5), shape) { Ok(m) => m, Err(_) => return 1 };",
      "  let mut out = match densef32.zeros(shape) { Ok(m) => m, Err(_) => return 1 };",
      "  let mut acc: f32 = 0.0;",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    match densef32.addInto(out, a, b) {",
      "      Ok(_) => {},",
      "      Err(_) => return 1,",
      "    }",
      "    acc += out.data[n - 1];",
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ],
    naiveLines: [
      "fn main() -> i32 {",
      `  let n = ${n};`,
      "  let a: Array[f32] = Array.new(n, 1.25);",
      "  let b: Array[f32] = Array.new(n, 0.5);",
      "  let mut out: Array[f32] = Array.new(n, 0.0);",
      "  let mut acc: f32 = 0.0;",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    let mut i = 0;",
      "    while i < n {",
      "      out[i] = a[i] + b[i];",
      "      i += 1;",
      "    }",
      "    acc += out[n - 1];",
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ],
    js: (jsReps) => {
      const a = new Float32Array(n).fill(1.25);
      const b = new Float32Array(n).fill(0.5);
      const out = new Float32Array(n);
      const fr = Math.fround;
      let acc = 0;
      for (let r = 0; r < jsReps; r++) {
        for (let i = 0; i < n; i++) {
          out[i] = a[i] + b[i];
        }
        acc = fr(acc + out[n - 1]);
      }
      return acc;
    },
  };
}

/** The in-place scale: the array mutates itself every pass (the values
 * decay geometrically, every step exact under f32 — the same chain on
 * both sides), the honest steady-state scaleInPlace idiom. */
function scaleConfig({ name, note, n, reps, wasmtimeReps }) {
  return {
    name,
    note,
    class: "elementwise (Into/no-temporary)",
    size: n,
    reps,
    wasmtimeReps,
    ndarrayLines: [
      'import "ndarray/densef32";',
      "",
      "fn main() -> i32 {",
      `  let n = ${n};`,
      "  let shape: Array[i32] = [n];",
      "  let mut a = match densef32.from(Array.new(n, 1.25), shape) { Ok(m) => m, Err(_) => return 1 };",
      "  let mut acc: f32 = 0.0;",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    densef32.scaleInPlace(a, 0.75);",
      "    acc += a.data[n - 1];",
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ],
    naiveLines: [
      "fn main() -> i32 {",
      `  let n = ${n};`,
      "  let mut a: Array[f32] = Array.new(n, 1.25);",
      "  let mut acc: f32 = 0.0;",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    let mut i = 0;",
      "    while i < n {",
      "      a[i] = a[i] * 0.75;",
      "      i += 1;",
      "    }",
      "    acc += a[n - 1];",
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ],
    js: (jsReps) => {
      const a = new Float32Array(n).fill(1.25);
      const fr = Math.fround;
      let acc = 0;
      for (let r = 0; r < jsReps; r++) {
        for (let i = 0; i < n; i++) {
          a[i] = a[i] * 0.75;
        }
        acc = fr(acc + a[n - 1]);
      }
      return acc;
    },
  };
}

/** The fused no-temporary multiply-add: out = a*b + c every pass, one
 * multiply then one add per cell in the flat order on both sides. */
function mulAddConfig({ name, note, n, reps, wasmtimeReps }) {
  return {
    name,
    note,
    class: "elementwise (Into/no-temporary)",
    size: n,
    reps,
    wasmtimeReps,
    ndarrayLines: [
      'import "ndarray/densef32";',
      "",
      "fn main() -> i32 {",
      `  let n = ${n};`,
      "  let shape: Array[i32] = [n];",
      "  let a = match densef32.from(Array.new(n, 1.25), shape) { Ok(m) => m, Err(_) => return 1 };",
      "  let b = match densef32.from(Array.new(n, 0.5), shape) { Ok(m) => m, Err(_) => return 1 };",
      "  let c = match densef32.from(Array.new(n, 0.375), shape) { Ok(m) => m, Err(_) => return 1 };",
      "  let mut out = match densef32.zeros(shape) { Ok(m) => m, Err(_) => return 1 };",
      "  let mut acc: f32 = 0.0;",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    match densef32.mulAddInto(out, a, b, c) {",
      "      Ok(_) => {},",
      "      Err(_) => return 1,",
      "    }",
      "    acc += out.data[n - 1];",
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ],
    naiveLines: [
      "fn main() -> i32 {",
      `  let n = ${n};`,
      "  let a: Array[f32] = Array.new(n, 1.25);",
      "  let b: Array[f32] = Array.new(n, 0.5);",
      "  let c: Array[f32] = Array.new(n, 0.375);",
      "  let mut out: Array[f32] = Array.new(n, 0.0);",
      "  let mut acc: f32 = 0.0;",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    let mut i = 0;",
      "    while i < n {",
      "      out[i] = a[i] * b[i] + c[i];",
      "      i += 1;",
      "    }",
      "    acc += out[n - 1];",
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ],
    js: (jsReps) => {
      const a = new Float32Array(n).fill(1.25);
      const b = new Float32Array(n).fill(0.5);
      const c = new Float32Array(n).fill(0.375);
      const out = new Float32Array(n);
      const fr = Math.fround;
      let acc = 0;
      for (let r = 0; r < jsReps; r++) {
        for (let i = 0; i < n; i++) {
          out[i] = fr(fr(a[i] * b[i]) + c[i]);
        }
        acc = fr(acc + out[n - 1]);
      }
      return acc;
    },
  };
}

/** The broadcast zip: a [64 x 64] array plus a [1 x 64] row vector, the
 * library's stretch walk against the caller's own flat double loop. The
 * allocating form answers a fresh output per pass on both sides; the
 * Into twin rewrites a prebuilt output instead. */
function broadcastConfig({ name, note, into, reps, wasmtimeReps }) {
  const rows = 64;
  const cols = 64;
  const lastCell = "rows * cols - 1";
  const ndSetup = into
    ? "  let mut out = match densef32.zeros([rows, cols]) { Ok(m) => m, Err(_) => return 1 };"
    : "";
  const ndPass = into
    ? [
        "    match densef32.addBroadcastInto(out, a, b) {",
        "      Ok(_) => {},",
        "      Err(_) => return 1,",
        "    }",
        `    acc += out.data[${lastCell}];`,
      ]
    : [
        "    let c = match densef32.addBroadcast(a, b) { Ok(m) => m, Err(_) => return 1 };",
        `    acc += c.data[${lastCell}];`,
      ];
  const naiveSetup = into ? "  let mut out: Array[f32] = Array.new(rows * cols, 0.0);" : "";
  const naiveAlloc = into ? "" : "    let mut out: Array[f32] = Array.new(rows * cols, 0.0);";
  const naivePass = [
    naiveAlloc,
    "    let mut i = 0;",
    "    while i < rows {",
    "      let aBase = i * cols;",
    "      let mut j = 0;",
    "      while j < cols {",
    "        out[aBase + j] = a[aBase + j] + b[j];",
    "        j += 1;",
    "      }",
    "      i += 1;",
    "    }",
    `    acc += out[${lastCell}];`,
  ].filter((l) => l !== "");
  return {
    name,
    note,
    class: "broadcast",
    size: rows * cols,
    reps,
    wasmtimeReps,
    ndarrayLines: [
      'import "ndarray/densef32";',
      "",
      "fn main() -> i32 {",
      `  let rows = ${rows};`,
      `  let cols = ${cols};`,
      "  let a = match densef32.from(Array.new(rows * cols, 1.25), [rows, cols]) { Ok(m) => m, Err(_) => return 1 };",
      "  let b = match densef32.from(Array.new(cols, 0.5), [1, cols]) { Ok(m) => m, Err(_) => return 1 };",
      ndSetup,
      "  let mut acc: f32 = 0.0;",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      ...ndPass,
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ].filter((l) => l !== ""),
    naiveLines: [
      "fn main() -> i32 {",
      `  let rows = ${rows};`,
      `  let cols = ${cols};`,
      "  let a: Array[f32] = Array.new(rows * cols, 1.25);",
      "  let b: Array[f32] = Array.new(cols, 0.5);",
      naiveSetup,
      "  let mut acc: f32 = 0.0;",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      ...naivePass,
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ].filter((l) => l !== ""),
    js: (jsReps) => {
      const a = new Float32Array(rows * cols).fill(1.25);
      const b = new Float32Array(cols).fill(0.5);
      const out = into ? new Float32Array(rows * cols) : null;
      const fr = Math.fround;
      let acc = 0;
      for (let r = 0; r < jsReps; r++) {
        const target = into ? out : new Float32Array(rows * cols);
        for (let i = 0; i < rows; i++) {
          const aBase = i * cols;
          for (let j = 0; j < cols; j++) {
            target[aBase + j] = a[aBase + j] + b[j];
          }
        }
        acc = fr(acc + target[rows * cols - 1]);
      }
      return acc;
    },
  };
}

/** The reductions: sum, dot and min over the flat cells, the library's
 * fold (its documented left-to-right law) against the caller's own
 * left-to-right walk — the same order, so the same bits. */
function reductionConfig({ name, note, kind, n, reps, wasmtimeReps }) {
  const minPatch = kind === "min";
  const ndFill = minPatch
    ? [
        "  let mut cells: Array[f32] = Array.new(n, 1.25);",
        "  let mut p = 3;",
        "  while p < n {",
        "    cells[p] = 0.5;",
        "    p += 8;",
        "  }",
        "  let a = match densef32.from(cells, shape) { Ok(m) => m, Err(_) => return 1 };",
      ]
    : ["  let a = match densef32.from(Array.new(n, 1.25), shape) { Ok(m) => m, Err(_) => return 1 };"];
  const ndB = kind === "dot" ? ["  let b = match densef32.from(Array.new(n, 0.5), shape) { Ok(m) => m, Err(_) => return 1 };"] : [];
  const ndPass =
    kind === "sum"
      ? ["    acc += densef32.sum(a);"]
      : kind === "dot"
        ? [
            "    match densef32.dot(a, b) {",
            "      Ok(v) => {",
            "        acc += v;",
            "      },",
            "      Err(_) => return 1,",
            "    }",
          ]
        : ["    acc += densef32.min(a);"];
  const naiveFill = minPatch
    ? [
        "  let mut a: Array[f32] = Array.new(n, 1.25);",
        "  let mut p = 3;",
        "  while p < n {",
        "    a[p] = 0.5;",
        "    p += 8;",
        "  }",
      ]
    : ["  let a: Array[f32] = Array.new(n, 1.25);"];
  const naiveB = kind === "dot" ? ["  let b: Array[f32] = Array.new(n, 0.5);"] : [];
  const naivePass =
    kind === "sum"
      ? ["      s += a[i];"]
      : kind === "dot"
        ? ["      s += a[i] * b[i];"]
        : ["      if a[i] < s {", "        s = a[i];", "      }"];
  return {
    name,
    note,
    class: "reduction",
    size: n,
    reps,
    wasmtimeReps,
    ndarrayLines: [
      'import "ndarray/densef32";',
      "",
      "fn main() -> i32 {",
      `  let n = ${n};`,
      "  let shape: Array[i32] = [n];",
      ...ndFill,
      ...ndB,
      "  let mut acc: f32 = 0.0;",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      ...ndPass,
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ],
    naiveLines: [
      "fn main() -> i32 {",
      `  let n = ${n};`,
      ...naiveFill,
      ...naiveB,
      "  let mut acc: f32 = 0.0;",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      `    let mut s: f32 = ${kind === "min" ? "a[0]" : "0.0"};`,
      `    let mut i = ${kind === "min" ? "1" : "0"};`,
      "    while i < n {",
      ...naivePass,
      "      i += 1;",
      "    }",
      "    acc += s;",
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ],
    js: (jsReps) => {
      const a = new Float32Array(n).fill(1.25);
      if (minPatch) {
        for (let p = 3; p < n; p += 8) a[p] = 0.5;
      }
      const b = kind === "dot" ? new Float32Array(n).fill(0.5) : null;
      const fr = Math.fround;
      let acc = 0;
      for (let r = 0; r < jsReps; r++) {
        let s = kind === "min" ? a[0] : 0;
        for (let i = kind === "min" ? 1 : 0; i < n; i++) {
          if (kind === "sum") {
            s = fr(s + a[i]);
          } else if (kind === "dot") {
            s = fr(s + fr(a[i] * b[i]));
          } else if (a[i] < s) {
            s = a[i];
          }
        }
        acc = fr(acc + s);
      }
      return acc;
    },
  };
}

/** The matmul: the library's rank-2 product (the kernels gemm core's own
 * i-k-j walk, k ascending per cell) against the caller's own i-k-j
 * triple loop spelled in the same order — the same accumulation order,
 * so the same bits. */
function matmulConfig({ name, note, m, reps, wasmtimeReps }) {
  return {
    name,
    note,
    class: "matmul",
    size: `${m}x${m}x${m}`,
    reps,
    wasmtimeReps,
    ndarrayLines: [
      'import "ndarray/densef32";',
      "",
      "fn main() -> i32 {",
      `  let m = ${m};`,
      "  let k = m;",
      "  let n = m;",
      "  let shapeA: Array[i32] = [m, k];",
      "  let shapeB: Array[i32] = [k, n];",
      "  let a = match densef32.from(Array.new(m * k, 1.25), shapeA) { Ok(x) => x, Err(_) => return 1 };",
      "  let b = match densef32.from(Array.new(k * n, 0.5), shapeB) { Ok(x) => x, Err(_) => return 1 };",
      "  let mut acc: f32 = 0.0;",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    let c = match densef32.matmul(a, b) { Ok(x) => x, Err(_) => return 1 };",
      "    acc += c.data[m * n - 1];",
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ],
    naiveLines: [
      "fn main() -> i32 {",
      `  let m = ${m};`,
      "  let k = m;",
      "  let n = m;",
      "  let a: Array[f32] = Array.new(m * k, 1.25);",
      "  let b: Array[f32] = Array.new(k * n, 0.5);",
      "  let mut acc: f32 = 0.0;",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    let mut out: Array[f32] = Array.new(m * n, 0.0);",
      "    let mut i = 0;",
      "    while i < m {",
      "      let aBase = i * k;",
      "      let oBase = i * n;",
      "      let mut p = 0;",
      "      while p < k {",
      "        let v = a[aBase + p];",
      "        let bBase = p * n;",
      "        let mut j = 0;",
      "        while j < n {",
      "          out[oBase + j] = out[oBase + j] + v * b[bBase + j];",
      "          j += 1;",
      "        }",
      "        p += 1;",
      "      }",
      "      i += 1;",
      "    }",
      "    acc += out[m * n - 1];",
      "    r += 1;",
      "  }",
      '  println("${acc}");',
      "  0",
      "}",
      "",
    ],
    js: (jsReps) => {
      const a = new Float32Array(m * m).fill(1.25);
      const b = new Float32Array(m * m).fill(0.5);
      const fr = Math.fround;
      let acc = 0;
      for (let r = 0; r < jsReps; r++) {
        const out = new Float32Array(m * m);
        for (let i = 0; i < m; i++) {
          const aBase = i * m;
          const oBase = i * m;
          for (let p = 0; p < m; p++) {
            const v = a[aBase + p];
            const bBase = p * m;
            for (let j = 0; j < m; j++) {
              out[oBase + j] = fr(out[oBase + j] + fr(v * b[bBase + j]));
            }
          }
        }
        acc = fr(acc + out[m * m - 1]);
      }
      return acc;
    },
  };
}

const CONFIGS = [
  binaryOpConfig({
    name: "nd-add-64",
    note: "the small input: 64 cells, where the library's gate and call overhead is the largest share of the pass",
    n: 64,
    reps: 4000,
    wasmtimeReps: 300000,
    op: "add",
    bValue: 0.5,
  }),
  binaryOpConfig({
    name: "nd-add-2050",
    note: "the tail shape (2050 = 4*512 + 2), where a stride-4 walk pays its scalar tail",
    n: 2050,
    reps: 600,
    wasmtimeReps: 60000,
    op: "add",
    bValue: 0.5,
  }),
  binaryOpConfig({
    name: "nd-add-4096",
    note: "the 4096-cell bulk input, the vectorizer's home ground",
    n: 4096,
    reps: 300,
    wasmtimeReps: 40000,
    op: "add",
    bValue: 0.5,
  }),
  binaryOpConfig({
    name: "nd-mul-4096",
    note: "the hadamard shape at the bulk size — mul rides the same core family as add",
    n: 4096,
    reps: 300,
    wasmtimeReps: 40000,
    op: "mul",
    bValue: 0.5,
  }),
  scalarConfig({
    name: "nd-addScalar-4096",
    note: "the scalar-operand form at the bulk size — no second array operand, no shape to refuse",
    n: 4096,
    reps: 300,
    wasmtimeReps: 40000,
  }),
  broadcastConfig({
    name: "nd-addBroadcast-4096",
    note: "the broadcast zip: [64 x 64] + [1 x 64], the library's stretch walk against the caller's flat double loop, a fresh output per pass on both sides",
    into: false,
    reps: 120,
    wasmtimeReps: 6000,
  }),
  broadcastConfig({
    name: "nd-addBroadcastInto-4096",
    note: "the broadcast zip's no-temporary twin: the same stretch into a prebuilt output",
    into: true,
    reps: 120,
    wasmtimeReps: 6000,
  }),
  intoConfig({
    name: "nd-addInto-64",
    note: "the no-temporary add at the small input — the wrapper's share is largest here",
    n: 64,
    reps: 5000,
    wasmtimeReps: 400000,
  }),
  intoConfig({
    name: "nd-addInto-2050",
    note: "the no-temporary add at the tail shape",
    n: 2050,
    reps: 600,
    wasmtimeReps: 60000,
  }),
  intoConfig({
    name: "nd-addInto-4096",
    note: "the no-temporary add at the bulk size — the shape the Into family exists for",
    n: 4096,
    reps: 400,
    wasmtimeReps: 50000,
  }),
  scaleConfig({
    name: "nd-scaleInPlace-64",
    note: "the in-place scale at the small input, the steady-state hot-loop idiom",
    n: 64,
    reps: 6000,
    wasmtimeReps: 500000,
  }),
  scaleConfig({
    name: "nd-scaleInPlace-4096",
    note: "the in-place scale at the bulk size",
    n: 4096,
    reps: 500,
    wasmtimeReps: 60000,
  }),
  mulAddConfig({
    name: "nd-mulAddInto-4096",
    note: "the fused no-temporary multiply-add at the bulk size — one pass where the operator form spends two temporaries",
    n: 4096,
    reps: 300,
    wasmtimeReps: 40000,
  }),
  reductionConfig({
    name: "nd-sum-64",
    note: "the sum at the small input — the library's fold one layer down",
    kind: "sum",
    n: 64,
    reps: 5000,
    wasmtimeReps: 400000,
  }),
  reductionConfig({
    name: "nd-sum-4096",
    note: "the sum at the bulk size, the left-to-right f32 fold the kernels core spells",
    kind: "sum",
    n: 4096,
    reps: 600,
    wasmtimeReps: 50000,
  }),
  reductionConfig({
    name: "nd-dot-4096",
    note: "the dot at the bulk size — the kernels' exact-order pair chain",
    kind: "dot",
    n: 4096,
    reps: 600,
    wasmtimeReps: 50000,
  }),
  reductionConfig({
    name: "nd-min-4096",
    note: "the min at the bulk size over a patterned fill (every eighth cell 0.5), the kernels' builtin-min fold",
    kind: "min",
    n: 4096,
    reps: 600,
    wasmtimeReps: 50000,
  }),
  matmulConfig({
    name: "nd-matmul-64",
    note: "the product at 64x64x64 — the size the consumer record's matmul row rides",
    m: 64,
    reps: 15,
    wasmtimeReps: 400,
  }),
  matmulConfig({
    name: "nd-matmul-128",
    note: "the product at 128x128x128 — the bulk matmul, eight times the 64-cube's work",
    m: 128,
    reps: 4,
    wasmtimeReps: 40,
  }),
];

// ------------------------------------------------------------- the run --

const record = {
  lane: "ndarray155",
  item: "155",
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    cpus: osMod.cpus().length,
    cpu: osMod.cpus()[0]?.model ?? "unknown",
  },
  method:
    `lab/ndarray155-ab.mjs — every benchmarked ndarray path's LIBRARY spelling (the call a consumer writes: the shape gate, the output allocation where the form allocates, the kernels core call) against two NAIVE spellings: a plain rho loop over Array[f32] in the same driver, and — the V8 leg only — a plain Float32Array loop spelled in JavaScript with fround at every f32 rounding step. One timed run = one main() call = the fixed fill + reps passes + one checksum line; a config's sides share the driver byte for byte (fill, checksum, and the output allocation where the form allocates one — the naive twin allocates its own fresh output in the same pass, so the A/B isolates the library's shape/broadcast overhead and its kernel choice, not the allocation), and only the hot walk differs; the library's construction (densef32.from's own copy) sits outside the reps loop on both sides alike. Laws before timing: byte-identical checksum lines across the rho sides of a config (a divergence is a bug, not a rounding story), the JS arm's value equal to the rho line's, live objects == 0 after every run, and the cross-engine bit law — each side compiled at the wasmtime reps prints the same line on V8 and under wasmtime. Timing: 3 warm-ups, then min-of-${ROUNDS} interleaved rounds (order rotated per round) with one calibrationReading() between rounds — the min rides EVERY round's samples (a burst only ever inflates a side's wall, never deflates it), while a calibration ratio past the 1.8x burst bar names that round poisoned in the record beside its samples; the wasmtime leg is one process per spawn, min of ${WASMTIME_SPAWNS} timed spawns per side, the process start riding every wall equally. Only within-engine ratios are claims, every absolute wall is provisional under its load`,
  methodDependency:
    "the numbers are the current build's vectorizer's: the ndarray faces delegate their f32 arithmetic to the kernels cores, so a wider recognizer or a leaner emitted window moves these ratios with no change to either package; the drivers, sizes and rep counts are pinned here so a re-run re-takes the same record",
  loadAverageAtStart: loadStart.map((v) => v.toFixed(2)).join(" "),
  loadCaveat:
    "the working-day machine shared with the sibling benchmark lanes; the interleaved min-of-rounds ratios are the reading on the V8 leg and the min-of-spawns ratios on the wasmtime leg, never the absolute walls, and each config carries its per-round calibration ratios beside the numbers; each config's two legs run back to back",
  parityBar: {
    ratio: PARITY_RATIO,
    law: "an ndarray-over-naive ratio at or under 1.10 reads as parity-or-better — the advertised-gain bar this record judges by: the band is the V8 harness's observed inter-round noise on these walks (a few percent) widened to cover the wasmtime leg's process-start share; a ratio above it is a miss, recorded as measured, never smoothed away",
  },
  engines: {},
  advertisedGains: {},
};

function fillTemplate(lines, config) {
  return lines.map((l) => l.replace("${reps}", String(config.reps)));
}

function fillWasmtimeTemplate(lines, config) {
  return lines.map((l) => l.replace("${reps}", String(config.wasmtimeReps)));
}

// The V8 leg: the interleaved min-of-rounds per config.
record.engines.v8 = {
  name: "V8 (Node) harness",
  method:
    `one process; one instance per arm held across every timed call; 3 warm-ups, then min-of-${ROUNDS} interleaved rounds with the order rotated per round and one calibrationReading() between rounds; the naive-JS arm is the Float32Array loop spelled beside the rho arms in this file and its checksum value is verified against the rho lines before timing`,
  configs: {},
};

for (const config of CONFIGS) {
  const ndarrayFilled = fillTemplate(config.ndarrayLines, config);
  const naiveFilled = fillTemplate(config.naiveLines, config);
  const arms = {
    ndarray: await instantiateArm(await compileDriver(ndarrayFilled, `${config.name}-ndarray`)),
    naive: await instantiateArm(await compileDriver(naiveFilled, `${config.name}-naive`)),
  };

  // The laws first: the two rho sides print the byte-identical line and
  // leak nothing.
  arms.ndarray.run();
  arms.naive.run();
  const ndLine = arms.ndarray.lastLine();
  const naiveLine = arms.naive.lastLine();
  if (ndLine !== naiveLine) {
    throw new Error(
      `${config.name}: the rho sides disagree — ndarray ${JSON.stringify(ndLine)} vs naive ${JSON.stringify(naiveLine)}`,
    );
  }
  for (const [armName, a] of Object.entries(arms)) {
    const live = a.liveObjects();
    if (live !== 0) throw new Error(`${config.name}/${armName}: ${live} live objects after the run`);
  }

  // The JS arm's value must equal the rho sides' line (both are the same
  // f32 chain; the JS spelling rounds every f32 step explicitly). The
  // tolerance covers the PRINT's own rounding: the line carries the f32's
  // shortest decimal, which parses back a hair off the exact f64 reading
  // of the f32 value.
  const jsValue = config.js(config.reps);
  const rhoValue = Number.parseFloat(ndLine);
  if (!Number.isFinite(rhoValue)) throw new Error(`${config.name}: the rho line is not a number: ${ndLine}`);
  if (Math.abs(jsValue - rhoValue) > Math.max(1e-6, Math.abs(rhoValue) * 1e-6)) {
    throw new Error(
      `${config.name}: the JS arm disagrees with the rho sides — ${jsValue} vs ${rhoValue}`,
    );
  }

  // Warm-ups (the tier-up room), then the interleaved min-of-rounds over
  // the three arms.
  const armFns = {
    ndarray: arms.ndarray.run,
    naive: arms.naive.run,
    js: () => {
      const t0 = performance.now();
      config.js(config.reps);
      return performance.now() - t0;
    },
  };
  for (const f of Object.values(armFns)) {
    for (let w = 0; w < WARMUPS; w++) f();
  }
  const names = Object.keys(armFns);
  const mins = {};
  for (const n of names) mins[n] = Infinity;
  const rounds = [];
  const calibrationRatios = [];
  let attempts = 0;
  let healthy = 0;
  while (healthy < ROUNDS && attempts < ROUNDS * 4) {
    attempts += 1;
    const rot = attempts % names.length;
    const rotated = [...names.slice(rot), ...names.slice(0, rot)];
    const cal = calibrationReading();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    calibrationRatios.push({
      ratio: Number(cal.ratio.toFixed(3)),
      verdict: poisoned ? "poisoned" : "healthy",
      counted: !poisoned,
    });
    const ms = {};
    for (const n of rotated) ms[n] = armFns[n]();
    healthy += poisoned ? 0 : 1;
    for (const n of names) mins[n] = Math.min(mins[n], ms[n]);
    rounds.push({ ms, cal: Number(cal.ratio.toFixed(3)), counted: !poisoned });
  }
  if (healthy < ROUNDS) {
    console.warn(
      `${config.name}: only ${healthy} of ${ROUNDS} wanted rounds read a healthy calibration in ${attempts} attempts — every round's samples still ride the min (a burst inflates, never deflates), and the per-round calibrations beside them name the load`,
    );
  }

  record.engines.v8.configs[config.name] = {
    note: config.note,
    class: config.class,
    size: config.size,
    checksum: ndLine,
    jsChecksum: jsValue,
    reps: config.reps,
    minMs: Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, Number(v.toFixed(4))])),
    ratios: {
      "ndarray over naive rho": Number((mins.ndarray / mins.naive).toFixed(4)),
      "ndarray over naive js": Number((mins.ndarray / mins.js).toFixed(4)),
    },
    rounds,
    healthyRounds: healthy,
    attempts,
    calibrationRatios,
  };
  console.log(
    `v8 ${config.name}: ${JSON.stringify(record.engines.v8.configs[config.name].minMs)} -> ${JSON.stringify(record.engines.v8.configs[config.name].ratios)}`,
  );
}

// The cross-engine bit law and the wasmtime leg: the same module bytes
// per side at the wasmtime reps, the line checked on V8 first, then the
// timed wasmtime spawns.
record.engines.wasmtime = {
  name: "wasmtime",
  method: `one wasmtime process per spawn, ${WASMTIME_SPAWNS} timed spawns per side, the min riding every spawn; the process start and the Cranelift compile ride every wall equally (the constant additive the ratios carry); the checksum line under wasmtime must equal the same module's line on V8 (the cross-engine bit law) and the two sides' lines must agree`,
  version: detectWasmtimeVersion(),
  configs: {},
};
if (!record.engines.wasmtime.version) {
  throw new Error("wasmtime is not on PATH — the wasmtime leg cannot run");
}

for (const config of CONFIGS) {
  const ndarrayWasm = await compileDriver(
    fillWasmtimeTemplate(config.ndarrayLines, config),
    `${config.name}-ndarray-wt`,
  );
  const naiveWasm = await compileDriver(
    fillWasmtimeTemplate(config.naiveLines, config),
    `${config.name}-naive-wt`,
  );

  // The cross-engine bit law: each side's line at the wasmtime reps on
  // V8 must equal the line under wasmtime.
  const v8Cross = {};
  for (const [side, wasm] of [
    ["ndarray", ndarrayWasm],
    ["naive", naiveWasm],
  ]) {
    const arm = await instantiateArm(wasm);
    arm.run();
    v8Cross[side] = arm.lastLine();
    const live = arm.liveObjects();
    if (live !== 0) throw new Error(`${config.name}/${side} (wasmtime reps): ${live} live objects after the run`);
  }
  if (v8Cross.ndarray !== v8Cross.naive) {
    throw new Error(
      `${config.name} (wasmtime reps): the rho sides disagree on V8 — ${JSON.stringify(v8Cross)}`,
    );
  }

  const spawns = {};
  const mins = {};
  for (const [side, wasm] of [
    ["ndarray", ndarrayWasm],
    ["naive", naiveWasm],
  ]) {
    const runs = [];
    let line = null;
    for (let s = 0; s < WASMTIME_SPAWNS; s++) {
      const { ms, line: spawnLine } = spawnWasmtime(wasm, `${config.name}-${side}-${s}`);
      if (line === null) line = spawnLine;
      if (spawnLine !== line) {
        throw new Error(
          `${config.name}/${side}: wasmtime's own stdout varies between spawns — ${JSON.stringify([line, spawnLine])}`,
        );
      }
      if (spawnLine !== v8Cross[side]) {
        throw new Error(
          `${config.name}/${side}: the cross-engine bit law fails — wasmtime ${JSON.stringify(spawnLine)} vs V8 ${JSON.stringify(v8Cross[side])}`,
        );
      }
      runs.push(Number(ms.toFixed(2)));
    }
    spawns[side] = { runs, line };
    mins[side] = Math.min(...runs);
  }

  record.engines.wasmtime.configs[config.name] = {
    note: config.note,
    class: config.class,
    size: config.size,
    checksum: spawns.ndarray.line,
    reps: config.wasmtimeReps,
    minMs: {
      ndarray: mins.ndarray,
      naive: mins.naive,
    },
    ratios: {
      "ndarray over naive rho": Number((mins.ndarray / mins.naive).toFixed(4)),
    },
    runs: {
      ndarray: spawns.ndarray.runs,
      naive: spawns.naive.runs,
    },
  };
  console.log(
    `wasmtime ${config.name}: ${JSON.stringify(record.engines.wasmtime.configs[config.name].minMs)} -> ${JSON.stringify(record.engines.wasmtime.configs[config.name].ratios)}`,
  );
}

// The advertised-gain verdicts: per config, both engines' ndarray-over-
// naive-rho ratio (and the V8 leg's ndarray-over-naive-js beside it)
// against the parity bar — holds when BOTH engines read parity-or-better.
const gains = {};
for (const config of CONFIGS) {
  const v8 = record.engines.v8.configs[config.name].ratios;
  const wt = record.engines.wasmtime.configs[config.name].ratios;
  const v8Ratio = v8["ndarray over naive rho"];
  const wtRatio = wt["ndarray over naive rho"];
  const verdict = (ratio) => (ratio <= PARITY_RATIO ? "holds" : "miss");
  gains[config.name] = {
    class: config.class,
    size: config.size,
    v8: {
      overNaiveRho: v8Ratio,
      overNaiveJs: v8["ndarray over naive js"],
      verdict: verdict(v8Ratio),
    },
    wasmtime: {
      overNaiveRho: wtRatio,
      verdict: verdict(wtRatio),
    },
    holdsOnBothEngines: verdict(v8Ratio) === "holds" && verdict(wtRatio) === "holds",
  };
}
record.advertisedGains = {
  law: "the advertised gain is the library's own promise: the shape-checked convenience keeps the cores' gains — parity-or-better against the naive loop a consumer could hand-roll, at or under the parity bar on BOTH engines; the per-config verdicts record whatever is true",
  paths: gains,
  holdsCount: Object.values(gains).filter((g) => g.holdsOnBothEngines).length,
  missCount: Object.values(gains).filter((g) => !g.holdsOnBothEngines).length,
  misses: Object.entries(gains)
    .filter(([, g]) => !g.holdsOnBothEngines)
    .map(([name, g]) => ({
      config: name,
      class: g.class,
      v8: g.v8.overNaiveRho,
      wasmtime: g.wasmtime.overNaiveRho,
    })),
};

const outPath = join(args.values.outDir, "ndarray155.json");
mkdirSync(args.values.outDir, { recursive: true });
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${outPath}`);
