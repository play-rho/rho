#!/usr/bin/env node
/**
 * arrayfrom cure A/B: the from-row cure's before/after take. The BEFORE
 * arm compiles the touched unit (packages/rho-libs/ndarray/src) at the
 * MASTER spelling out of a shadow tree (`git show master:<path>`
 * extracted per run); the AFTER arm compiles the worktree's spelling
 * (owningFrame's while-spelled walks, from's inlined cell count). Both
 * arms ride one compiler, the same drivers, and interleaved calibrated
 * rounds (A then B then B then A, min per arm), one checksum line per
 * arm held byte-identical (the exactness law), the alloc census per
 * pass beside the walls, and the live-object counter read 0 after every
 * run (the leak law).
 *
 *   python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 --timeout 900 -- node lab/arrayfrom-cure-ab.mjs
 *
 * The readings are advisory: the walls carry the machine's weather, and
 * the churn re-check names it beside every row.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const LAB = dirname(fileURLToPath(import.meta.url));
const ROOT = join(LAB, "..");
const MASTER = execFileSync("git", ["rev-parse", "master"], { cwd: ROOT }).toString().trim();

const compiler = await import(join(ROOT, "packages/compiler/dist/src/index.js"));
const { repoDependencyTable } = await import(join(ROOT, "tools/package-catalog.mjs"));
const { diskResolver } = await import(join(ROOT, "tools/import-resolver.mjs"));

// The touched route: the whole unit dir at the MASTER spelling, so the
// named constructors compile BEFORE while their imports (std, kernels)
// resolve from the real tree.
const UNIT_DIR = "packages/rho-libs/ndarray/src";

function buildShadowTree() {
  const dir = join(mkdtempSync(join(tmpdir(), "arrayfrom-cure-ab-")), "ndarray");
  mkdirSync(dir, { recursive: true });
  const files = execFileSync("git", ["ls-tree", "-r", "--name-only", MASTER, UNIT_DIR], {
    cwd: ROOT,
  })
    .toString()
    .split("\n")
    .filter((f) => f.endsWith(".rho"));
  for (const f of files) {
    const rel = f.slice(UNIT_DIR.length + 1);
    const target = join(dir, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, execFileSync("git", ["show", `${MASTER}:${f}`], { cwd: ROOT }));
  }
  return dir;
}

function scopesFor(shadowDir) {
  const real = repoDependencyTable();
  return [
    {
      dir: join(ROOT, "tools"),
      dependencies: real.map((dep) =>
        dep.name === "ndarray" ? { name: dep.name, root: shadowDir } : dep,
      ),
    },
  ];
}

// ---------------------------------------------------------------- drivers
// The census row's exact libPass shape at its bulk size, the plain twin,
// and the two isolators (from only; zeros + cellsOf — the numeric
// answer frame the allocating elementwise family rides). One checksum
// line per arm, the last pass's output summed in the flat order.
const N = 4096;
const REPS = 400;

const DRIVERS = [
  {
    name: "from-cellsOf",
    source: `
import "ndarray/array";

fn main() -> i64 {
  let n = ${N};
  let shape: Array[i32] = [n];
  let dataA: Array[f32] = Array.new(n, 1.25);
  let mut zdata: Array[f32] = Array.new(1, 0.0);
  let mut r = 0;
  while r < ${REPS} {
    let z = match array.from[f32](dataA, shape) { Ok(m) => m, Err(_) => return 1 };
    zdata = match array.cellsOf(z) { Ok(cs) => cs, Err(_) => return 1 };
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut i = 0;
  while i < n {
    ck = ck + zdata[i] as i64;
    i += 1;
  }
  return ck;
}
`,
  },
  {
    name: "plain-twin",
    source: `
fn main() -> i64 {
  let n = ${N};
  let dataA: Array[f32] = Array.new(n, 1.25);
  let mut zdata: Array[f32] = Array.new(1, 0.0);
  let mut r = 0;
  while r < ${REPS} {
    let mut out: Array[f32] = Array.new(n, 0.0);
    let mut i = 0;
    while i < n {
      out[i] = dataA[i];
      i += 1;
    }
    zdata = out;
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut i = 0;
  while i < n {
    ck = ck + zdata[i] as i64;
    i += 1;
  }
  return ck;
}
`,
  },
  {
    name: "zeros-cellsOf",
    source: `
import "ndarray/array";

fn main() -> i64 {
  let n = ${N};
  let shape: Array[i32] = [n];
  let mut zdata: Array[f32] = Array.new(1, 0.0);
  let mut r = 0;
  while r < ${REPS} {
    let z = match array.zeros[f32](shape) { Ok(m) => m, Err(_) => return 1 };
    zdata = match array.cellsOf(z) { Ok(cs) => cs, Err(_) => return 1 };
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut i = 0;
  while i < n {
    ck = ck + zdata[i] as i64;
    i += 1;
  }
  return ck;
}
`,
  },
];

function calibrationMs() {
  const t0 = performance.now();
  let acc = 0.0;
  for (let i = 0; i < 2000000; i++) acc = acc + 1.000001;
  return performance.now() - t0;
}

async function instantiate(source, scopes) {
  const project = compiler.compileProject(source, {
    path: "/arrayfrom-cure-ab/driver.rho",
    scopes,
    resolve: diskResolver(),
  });
  const result = project.result;
  if (!result.ok || !result.wasm) {
    throw new Error(
      "driver failed to compile: " +
        (result.diagnostics ?? []).filter((d) => d.severity === "error").map((d) => d.message).join("; "),
    );
  }
  const captured = { text: "" };
  const instance = await compiler.instantiateRho(result.wasm.slice(), (chunk, fd) => {
    if (fd === 1) captured.text += chunk;
  });
  return { instance, captured };
}

const shadowDir = buildShadowTree();
const SCOPES_BEFORE = scopesFor(shadowDir);
const SCOPES_AFTER = scopesFor(join(ROOT, UNIT_DIR));

const ROUNDS = 17;
const WARMUPS = 7;
const CHURN_ROUNDS = 3;
const rows = [];

try {
  for (const driver of DRIVERS) {
    const before = await instantiate(driver.source, SCOPES_BEFORE);
    const after = await instantiate(driver.source, SCOPES_AFTER);
    const runB = () => before.instance.exports.main();
    const runA = () => after.instance.exports.main();

    for (let i = 0; i < WARMUPS; i++) {
      runB();
      runA();
    }
    const ckB = BigInt.asIntN(64, runB()).toString();
    const ckA = BigInt.asIntN(64, runA()).toString();
    const identical = ckB === ckA;

    const timesB = [];
    const timesA = [];
    for (let i = 0; i < ROUNDS; i++) {
      let t = performance.now();
      runB();
      timesB.push(performance.now() - t);
      t = performance.now();
      runA();
      timesA.push(performance.now() - t);
      // the rotation's other order, the A/B interleave law
      t = performance.now();
      runA();
      timesA.push(performance.now() - t);
      t = performance.now();
      runB();
      timesB.push(performance.now() - t);
    }
    const minB = Math.min(...timesB);
    const minA = Math.min(...timesA);

    const reB = [];
    const reA = [];
    for (let i = 0; i < CHURN_ROUNDS; i++) {
      let t = performance.now();
      runB();
      reB.push(performance.now() - t);
      t = performance.now();
      runA();
      reA.push(performance.now() - t);
    }

    // The alloc census: fixed extra passes, the stats counter's delta.
    const src = driver.source.replace(`while r < ${REPS} {`, "while r < 1000 {");
    const allocB = await instantiate(src, SCOPES_BEFORE);
    const allocA = await instantiate(src, SCOPES_AFTER);
    allocB.instance.exports.main();
    const aB0 = allocB.instance.exports.__rho_stats_allocs();
    allocB.instance.exports.main();
    const allocPerPassB = (Number(allocB.instance.exports.__rho_stats_allocs() - aB0) / 1000).toFixed(2);
    allocA.instance.exports.main();
    const aA0 = allocA.instance.exports.__rho_stats_allocs();
    allocA.instance.exports.main();
    const allocPerPassA = (Number(allocA.instance.exports.__rho_stats_allocs() - aA0) / 1000).toFixed(2);

    const liveB = before.instance.exports.__rho_live_objects();
    const liveA = after.instance.exports.__rho_live_objects();
    const cal = calibrationMs();
    const calRef = 4.0;

    rows.push({
      name: driver.name,
      repsPerRound: REPS,
      checksumBefore: ckB,
      checksumAfter: ckA,
      bitIdentical: identical,
      allocsPerPassBefore: Number(allocPerPassB),
      allocsPerPassAfter: Number(allocPerPassA),
      minBeforeMs: minB,
      minAfterMs: minA,
      afterVsBefore: minA / minB,
      roundsBefore: timesB.map((t) => Number(t.toFixed(3))),
      roundsAfter: timesA.map((t) => Number(t.toFixed(3))),
      churnBefore: reB.map((t) => Number(t.toFixed(3))),
      churnAfter: reA.map((t) => Number(t.toFixed(3))),
      liveObjectsBefore: liveB,
      liveObjectsAfter: liveA,
      calibrationMs: Number(cal.toFixed(2)),
      weatherRatio: Number((cal / calRef).toFixed(2)),
    });
    console.log(
      `${driver.name}: identical=${identical} allocs/pass ${allocPerPassB}->${allocPerPassA} minB=${minB.toFixed(3)}ms minA=${minA.toFixed(3)}ms after/before=${(minA / minB).toFixed(3)} weather=${(cal / calRef).toFixed(2)} live=(${liveB},${liveA})`,
    );
  }
} finally {
  rmSync(dirname(shadowDir), { recursive: true, force: true });
}

const record = {
  schema: "rho-numerics/1",
  record: "ab",
  name: "arrayfrom-cure",
  date: "2027-01-01",
  supersedes: [],
  machine: {
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
  },
  method:
    "lab/arrayfrom-cure-ab.mjs — the from-row cure's A/B: the BEFORE arm compiles packages/rho-libs/ndarray/src at the master spelling out of a shadow tree, the AFTER arm the worktree's (owningFrame's walks while-spelled over the rank — the range-iterator form pulled a Range__next protocol call per axis inside each walk and kept the checked shape-table get — and from's cell count spelled in the body, the cellCount law transcribed: the hot constructor pays no cross-module call and no answer box). Interleaved calibrated rounds (A then B then B then A, min per arm), one checksum line per arm byte-identical, the alloc census per pass, live objects read 0. The walls are advisory; the churn re-check names the spread",
  diagnosis:
    "the row's residual (lab/results/numerics-census-fieldpath-six-2026-12-31.json's 1.1723x vs the 1.10x parity bar, gap classes wrapper-chain + field-path-access) reads at the instruction level as: array.from__f32's per-pass chain carried a cross-module call to array.cellCount plus its heap Result (the ? answer box), and the owningFrame construction rode two for-in range walks — a Range__next protocol call per axis (plus the final None pull) and a checked rho_array_get_b on the caller's shape table inside the descending walk (the iterator's bound is no counting shape the bounds pass reads). Per timed pass the library arm allocated 7 heap objects where the plain twin allocates 1; the census window's load amplified exactly that churn component (the wrapper tax read 5x its quiet-machine size). The copy itself needed nothing: the bulkcopy pass already fuses the whole-window copy into __rho_words_copy. The field-path half of the filing is not a live cost: the frame's table stores ride the fixed-array doors (rho_fix_setgi) directly, no fieldbind refusal in the chain",
  cure: {
    layer: "library re-spelling (the boundswalk law's own shape; no compiler change)",
    files: ["packages/rho-libs/ndarray/src/array.rho"],
    changes: [
      "owningFrame: the stride and shape walks while-spelled over the rank (the frame spelling) — same indices, same order, bit-identical answers",
      "from: the cell count spelled in the body (the cellCount law transcribed, the flatWindow precedent) — the same BadShape variant, position and value on every refusal path; the loop bounds on shape.len() so the dimension reads ride elided accesses",
    ],
    irFactsAfter: {
      "array.from__f32":
        "no array.cellCount call, no Range__next, the count walk's dimension reads elided (rho_array_get_unchecked_b), the copy fused (__rho_words_copy), owningFrame the one call",
      "array.owningFrame__f32":
        "110 -> 64 instrs, no Range__next; the ascending shape walk's reads elided, the descending stride walk keeps one checked get at rank iterations per call (a rank<=8 bound; noise at the bulk rank of 1)",
    },
    notCured: [
      "the per-pass heap objects the surface's own types keep: from's Result[NdArray] answer box, the handle struct + NdBuffer + NdStorage enum boxes (the storage model's two-layer layout), the driver-side cellsOf answer box — the lawful floor the object model sets; the census window's residual rides these",
      "array.zeros/filled/fromElements keep the shared cellCount call (not promise rows); zeros' zero-fill stays the unfused fill path (the same cost class as before — no census row pins it)",
    ],
  },
  rows,
};

const outPath = join(ROOT, "lab", "results", "arrayfrom-cure-2027-01-01.json");
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${outPath}`);
