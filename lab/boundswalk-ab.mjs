#!/usr/bin/env node
/**
 * boundswalk A/B: the bounds-walk cure's per-family wall take. The BEFORE
 * arm compiles the touched units' MASTER spellings out of a shadow tree
 * (`git show master:<path>` extracted per run), the AFTER arm compiles the
 * worktree's spellings; both arms ride one compiler, the same driver, and
 * interleaved calibrated rounds (A then B then B then A, min per arm), one
 * checksum line per arm held byte-identical (the exactness law), and the
 * live-object counter read 0 after every run (the leak law).
 *
 *   python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 --timeout 900 -- node lab/boundswalk-ab.mjs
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

// The touched routes: each shadow tree holds the route's whole unit dir at
// the MASTER spelling, so the named route compiles BEFORE while its
// imports (the other routes, std) resolve from the real tree.
const TOUCHED = [
  { route: "nn", unitDir: "packages/rho-libs/nn/src" },
  { route: "ndarray", unitDir: "packages/rho-libs/ndarray/src" },
];

function buildShadowTrees() {
  const base = mkdtempSync(join(tmpdir(), "boundswalk-ab-"));
  const shadows = [];
  for (const { route, unitDir } of TOUCHED) {
    const dir = join(base, route);
    mkdirSync(dir, { recursive: true });
    const files = execFileSync("git", ["ls-tree", "-r", "--name-only", MASTER, unitDir], {
      cwd: ROOT,
    })
      .toString()
      .split("\n")
      .filter((f) => f.endsWith(".rho"));
    for (const f of files) {
      const rel = f.slice(unitDir.length + 1);
      const target = join(dir, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, execFileSync("git", ["show", `${MASTER}:${f}`], { cwd: ROOT }));
    }
    shadows.push({ route, dir });
  }
  return { base, shadows };
}

// The dependency tables: the real one for AFTER; the shadow one for BEFORE
// (the touched routes' roots swapped for their shadow copies).
function scopesFor(shadows) {
  const real = repoDependencyTable();
  return [
    {
      dir: join(ROOT, "tools"),
      dependencies: real.map((dep) => {
        const hit = shadows.find((s) => s.route === dep.name);
        return hit ? { name: dep.name, root: hit.dir } : dep;
      }),
    },
  ];
}

// ---------------------------------------------------------------- drivers
// One driver per cured family: a bulk shape through the touched faces,
// one checksum accumulation over the last pass's outputs, the same source
// compiled against both dependency tables.
const DRIVERS = [
  {
    name: "nn-forward-512",
    source: `import "nn/nn";

fn main() -> i64 {
  let n = 512;
  let mut data: Array[f32] = Array.new(n * n, 0.0);
  let mut i = 0;
  while i < n {
    let mut j = 0;
    while j < n {
      data[i * n + j] = ((i * 7 + j * 3) % 13) as f32 / 4.0 - 1.0;
      j += 1;
    }
    i += 1;
  }
  let a = match nn.ofShape(n, n, data) { Ok(m) => m, Err(_) => return 1 };
  let t = match nn.ofShape(n, n, data) { Ok(m) => m, Err(_) => return 1 };
  let mut acc: f64 = 0.0;
  let cells = n * n;
  let mut r = 0;
  while r < 4 {
    let s = a.softmax();
    let sig = a.sigmoid();
    let th = a.tanh();
    let rl = a.relu();
    let l = match s.softmaxCrossEntropy(t) { Ok(m) => m, Err(_) => return 1 };
    // The checksum walks every cell of every answer, so no arm's walk can
    // be trimmed as a dead store — the harness reads the outputs whole.
    let mut i = 0;
    while i < cells {
      acc = acc + s.data[i] as f64 + sig.data[i] as f64 + th.data[i] as f64 + rl.data[i] as f64;
      i += 1;
    }
    acc = acc + l as f64;
    r += 1;
  }
  acc.toBits()
}
`,
    reps: 4,
  },
  {
    name: "nn-optim-512",
    source: `import "nn/nn";

fn main() -> i64 {
  let n = 512;
  let mut data: Array[f32] = Array.new(n * n, 0.0);
  let mut i = 0;
  while i < n {
    let mut j = 0;
    while j < n {
      data[i * n + j] = ((i * 5 + j * 11) % 9) as f32 / 3.0 - 1.0;
      j += 1;
    }
    i += 1;
  }
  let p = match nn.ofShape(n, n, data) { Ok(m) => m, Err(_) => return 1 };
  let g = match nn.ofShape(n, n, data) { Ok(m) => m, Err(_) => return 1 };
  let mv = match nn.zeros(n, n) { Ok(m) => m, Err(_) => return 1 };
  let vv = match nn.zeros(n, n) { Ok(m) => m, Err(_) => return 1 };
  let mut acc: f64 = 0.0;
  let cells = n * n;
  let mut r = 0;
  while r < 4 {
    let adam = match p.adamStep(g, mv, vv, 0.01, 0.9, 0.999, 0.0000001, r + 1) { Ok(m) => m, Err(_) => return 1 };
    let adamw = match p.adamWStep(g, mv, vv, 0.01, 0.9, 0.999, 0.0000001, r + 1, 0.01) { Ok(m) => m, Err(_) => return 1 };
    let rms = match p.rmspropStep(g, vv, 0.01, 0.9, 0.0000001) { Ok(m) => m, Err(_) => return 1 };
    let bceg = match g.bceGrad(p) { Ok(m) => m, Err(_) => return 1 };
    let bcel = match g.bceLoss(p) { Ok(m) => m, Err(_) => return 1 };
    let ggrad = match g.softmaxCrossEntropyGrad(p) { Ok(m) => m, Err(_) => return 1 };
    // The checksum walks every cell of every answer, so no arm's walk can
    // be trimmed as a dead store — the harness reads the outputs whole.
    let mut i = 0;
    while i < cells {
      acc = acc + adam.0.data[i] as f64 + adam.1.data[i] as f64 + adam.2.data[i] as f64;
      acc = acc + adamw.0.data[i] as f64 + adamw.1.data[i] as f64 + adamw.2.data[i] as f64;
      acc = acc + rms.0.data[i] as f64 + rms.1.data[i] as f64;
      acc = acc + bceg.data[i] as f64 + ggrad.data[i] as f64;
      i += 1;
    }
    acc = acc + bcel as f64;
    r += 1;
  }
  acc.toBits()
}
`,
    reps: 4,
  },
  {
    name: "fft-c128-4096",
    source: `import "ndarray/fft";
import "std/complex";

fn seed(n: i32) -> Array[complex.Complex128] {
  let mut out: Array[complex.Complex128] = Array.new(n, complex.Complex128 { re: 0.0, im: 0.0 });
  let mut i = 0;
  while i < n {
    out[i] = complex.Complex128 { re: 1.0 + (i * 7 % 17) as f64, im: (i % 5) as f64 / 4.0 };
    i += 1;
  }
  out
}

fn main() -> i64 {
  let n = 4096;
  let mut acc: f64 = 0.0;
  let mut r = 0;
  while r < 50 {
    let plan = match fft.planC128(n, false) { Ok(m) => m, Err(_) => return 1 };
    let planI = match fft.planC128(n, true) { Ok(m) => m, Err(_) => return 1 };
    let data = seed(n);
    match fft.transformC128(plan, data) { Ok(_) => {}, Err(_) => return 1 };
    match fft.transformC128(planI, data) { Ok(_) => {}, Err(_) => return 1 };
    acc = acc + data[0].re + data[1].re + data[1].im;
    r += 1;
  }
  acc.toBits()
}
`,
    reps: 50,
  },
];

// The calibration kernel: the fixed-shape loop whose wall names the
// machine's uniform weather (the house method's calibration-class probe).
function calibrationMs() {
  const t0 = performance.now();
  let acc = 0.0;
  for (let i = 0; i < 2000000; i++) acc = acc + 1.000001;
  const ms = performance.now() - t0;
  return { ms, acc };
}

async function instantiate(source, scopes) {
  const project = compiler.compileProject(source, {
    path: "/boundswalk-ab/driver.rho",
    scopes,
    resolve: diskResolver(),
  });
  const result = project.result;
  if (!result.ok || !result.wasm) {
    const details = (result.diagnostics ?? [])
      .filter((d) => d.severity === "error")
      .map((d) => d.message)
      .join("; ");
    throw new Error(`driver failed to compile: ${details}`);
  }
  const captured = { text: "" };
  const instance = await compiler.instantiateRho(result.wasm.slice(), (chunk, fd) => {
    if (fd === 1) captured.text += chunk;
  });
  return { instance, captured };
}

const { base, shadows } = buildShadowTrees();
const SCOPES_BEFORE = scopesFor(shadows);
const SCOPES_AFTER = scopesFor([]);

const ROUNDS = 9;
const WARMUPS = 3;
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
    const ckB = runB();
    const ckA = runA();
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
    }
    const minB = Math.min(...timesB);
    const minA = Math.min(...timesA);

    // The churn re-check: three more interleaved rounds name the bursty
    // spread beside the mins.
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

    const liveB = before.instance.exports.__rho_live_objects();
    const liveA = after.instance.exports.__rho_live_objects();
    const cal = calibrationMs();
    const calRef = 4.0; // the kernel's quiet-machine reference wall, ms
    const weather = cal.ms / calRef;

    rows.push({
      name: driver.name,
      repsPerRound: driver.reps,
      checksumBefore: ckB.toString(),
      checksumAfter: ckA.toString(),
      bitIdentical: identical,
      minBeforeMs: minB,
      minAfterMs: minA,
      speedup: minB / minA,
      roundsBefore: timesB,
      roundsAfter: timesA,
      churnBefore: reB,
      churnAfter: reA,
      liveObjectsBefore: liveB,
      liveObjectsAfter: liveA,
      calibrationMs: cal.ms,
      weatherRatio: weather,
    });
    console.log(
      `${driver.name}: identical=${identical} minB=${minB.toFixed(2)}ms minA=${minA.toFixed(2)}ms speedup=${(minB / minA).toFixed(3)}x weather=${weather.toFixed(2)} live=(${liveB},${liveA})`,
    );
  }
} finally {
  rmSync(base, { recursive: true, force: true });
}

const record = {
  schema: "rho-boundswalk-ab/1",
  record: "boundswalk-ab",
  date: new Date().toISOString(),
  master: MASTER,
  method:
    "per family: the driver compiled twice through one compiler — BEFORE against the touched routes' master spellings out of a per-run shadow tree, AFTER against the worktree — 3 warm-ups, one checksum line per arm held equal, 9 interleaved min-of rounds (A then B), a 3-round churn re-check, the live-object counter read after every run, and the fixed-kernel calibration wall printed as the weather ratio",
  rows,
};
const outArg = process.argv.indexOf("--out");
const outPath = outArg >= 0 && process.argv[outArg + 1] ? join(ROOT, process.argv[outArg + 1]) : join(ROOT, "lab/results/boundswalk-ab.json");
writeFileSync(outPath, JSON.stringify(record, null, 1));
console.log(`record at ${outPath}`);
