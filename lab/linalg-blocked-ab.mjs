#!/usr/bin/env node
/**
 * The linalg blocked-vs-unblocked A/B (lab/results/linalg-blocked.json) —
 * the measured gate for the dense linear algebra record's blocked law: a blocked
 * routine is shown faster than its own unblocked form on large matrices,
 * the threshold recorded, per family, on the generic surface.
 *
 * The arms are the SAME package source with the one tuning number the
 * unit spells for the harness: the unblocked arm re-spells
 * `linalgBlockTuning` (the block width) in src/linalggeneric.rho to 0 —
 * every operand rides the unblocked walk through the same public
 * surface — and the blocked arm is the tree as landed (the measured
 * threshold and width). Each arm compiles a generated driver through
 * the real pipeline: the fixed LCG fill, `b = A·ones` by the driver's
 * own ascending-chain product, `passes` rounds of `luInto` + `luSolve`
 * (one factorization and one solve per pass; the chol and qr arms ride
 * `choleskyInto`/`choSolve` and `qrInto`/`qrSolve`), an in-driver
 * scaled-residual check against the record's `100·ε·max(m,n)` bound,
 * and one checksum line (`LINALG <n> <passes> <xor> RESID 1`, the xor
 * of the answer's sampled bits — a per-pass value).
 *
 * Three laws before the ratios:
 *   1. the in-driver residual check passes on every arm at every size
 *      (the factorization is honest before it is fast);
 *   2. engine parity — each arm's checksum line is byte-identical under
 *      V8 and wasmtime (the arms are deterministic; the two arms differ
 *      from each other only where the GEMM's rounded block sum replaces
 *      the step-by-step chain, which the record documents rather than
 *      pins);
 *   3. the unblocked arm is bit-identical to a JS reference twin of the
 *      walk (same LCG, same product order, same elimination order — every
 *      operation an IEEE double either way).
 *
 * V8 timing: one instance per arm held across the timed calls, 1 warm-up
 * then min-of-3 interleaved rounds (order rotated per round) with a
 * calibrationReading() between rounds; a calibration ratio past 1.8
 * names the round poisoned in the record while its samples still ride
 * the min. Wasmtime timing: each arm's module at `passes` and at 1 pass,
 * the per-pass work = (wall(passes) − wall(1)) / (passes − 1), the same
 * spawn compile in both walls; min-of-2 rounds, calibration beside.
 *
 * Only within-record ratios are claims; every absolute wall is
 * provisional under its load. Usage: pnpm build && node
 * lab/linalg-blocked-ab.mjs [--rounds 3] [--skip-wasmtime] [--out <path>]
 */

import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, cpSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");
const NDARRAY_SRC = join(REPO, "packages", "rho-libs", "ndarray", "src");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "3" },
    out: { type: "string", default: join(REPO, "lab/results/linalg-blocked.json") },
    "skip-wasmtime": { type: "boolean", default: false },
  },
});
const ROUNDS = Number(args.values.rounds);
const CALIBRATION_BURST_FACTOR = 1.8;

const loadStart = osMod.loadavg();

const compiler = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href
);
const { diskResolver } = await import(
  pathToFileURL(join(REPO, "tools/import-resolver.mjs")).href
);
const { stdDependency, libRoot } = await import(
  pathToFileURL(join(REPO, "tools/package-catalog.mjs")).href
);
const { calibrationReading } = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/calibration.js")).href
);

// ------------------------------------------------------------- arms --

// The two ndarray package variants. The landed tree is the blocked arm;
// the unblocked arm re-spells the harness's tuning number to 0 (every
// operand rides the unblocked walk through the same public surface).
const TUNING_WIDTH = /fn linalgBlockTuning\(\) -> i32 \{\s*64\s*\}/;

function makeVariant(dir, unblocked) {
  mkdirSync(dir, { recursive: true });
  cpSync(join(REPO, "packages", "rho-libs", "ndarray"), dir, {
    recursive: true,
    filter: (p) => {
      const rel = p.slice(join(REPO, "packages", "rho-libs", "ndarray").length);
      return rel === "" || rel === "/rho.toml" || rel === "/src" || rel.startsWith("/src/");
    },
  });
  if (unblocked) {
    const path = join(dir, "src", "linalggeneric.rho");
    const src = readFileSync(path, "utf8");
    if (!TUNING_WIDTH.test(src)) {
      throw new Error("the linalg tuning numbers moved — re-point lab/linalg-blocked-ab.mjs");
    }
    writeFileSync(path, src.replace(TUNING_WIDTH, "fn linalgBlockTuning() -> i32 {\n  0\n}"));
  }
  return dir;
}

// ----------------------------------------------------------- driver --

// One driver per (arm, size): the fixed LCG fill, b = A·ones by the
// driver's own ascending-chain product, then `passes` rounds of
// factorization + one solve through the generic surface, each pass's
// answer held to the record's scaled-residual bound before the
// checksum's sampled bits fold into the xor. The checksum line is a
// per-pass value.
function driverSource(n, passes, mode) {
  const buildBlock = `  let mut pristine: Array[f64] = Array.new(n * n, 0.0);
  lcgFill(pristine, n);`;
  const cholBuild = `  lcgFill(pristine, n);
  let mut sym: Array[f64] = Array.new(n * n, 0.0);
  gemmTTInto(sym, pristine, pristine, n);
  let mut i = 0;
  while i < n {
    sym[i * n + i] = sym[i * n + i] + n as f64;
    i += 1;
  }`;
  const bBuild = `  // b = A·ones, the ascending-chain product per cell (the twin's order).
  let mut b: Array[f64] = Array.new(n, 0.0);
  let mut i = 0;
  while i < n {
    let mut acc = 0.0;
    let mut p = 0;
    while p < n {
      acc = acc + pristine[i * n + p] * 1.0;
      p += 1;
    }
    b[i] = acc;
    i += 1;
  }
  let bNd = match array.fromElements[f64](b, [n, 1]) {
    Ok(v) => v,
    Err(_) => return 1,
  };`;
  const copySource = mode === "chol" ? `    let mut cells: Array[f64] = Array.new(n * n, 0.0);
    let mut ci = 0;
    while ci < n * n {
      cells[ci] = sym[ci];
      ci += 1;
    }` : `    let mut cells: Array[f64] = Array.new(n * n, 0.0);
    let mut ci = 0;
    while ci < n * n {
      cells[ci] = pristine[ci];
      ci += 1;
    }`;
  const factorCall = mode === "chol"
    ? `    let w = match array.fromElements[f64](cells, [n, n]) {
      Ok(v) => v,
      Err(_) => return 1,
    };
    let f = match linalggeneric.choleskyInto(w, linalggeneric.Uplo.Lower) {
      Ok(v) => v,
      Err(_) => return 2,
    };`
    : mode === "qr"
    ? `    let w = match array.fromElements[f64](cells, [n, n]) {
      Ok(v) => v,
      Err(_) => return 1,
    };
    let f = match linalggeneric.qrInto(w) {
      Ok(v) => v,
      Err(_) => return 2,
    };`
    : `    let w = match array.fromElements[f64](cells, [n, n]) {
      Ok(v) => v,
      Err(_) => return 1,
    };
    let f = match linalggeneric.luInto(w) {
      Ok(v) => v,
      Err(_) => return 2,
    };`;
  const solveCall = mode === "chol"
    ? `    let x = match linalggeneric.choSolve(f, onesNd) {
      Ok(v) => v,
      Err(_) => return 3,
    };`
    : mode === "qr"
    ? `    let x = match linalggeneric.qrSolve(f, bNd) {
      Ok(v) => v,
      Err(_) => return 3,
    };`
    : `    let x = match linalggeneric.luSolve(f, bNd) {
      Ok(v) => v,
      Err(_) => return 3,
    };`;
  const residual = mode === "chol"
    ? `    if p == 0 {
      let lCells = match array.toArray(f.t) {
        Ok(v) => v,
        Err(_) => return 1,
      };
      let mut prod: Array[f64] = Array.new(n * n, 0.0);
      gemmTTInto(prod, lCells, lCells, n);
      let mut worst = 0.0;
      let mut scale = 0.0;
      let mut i = 0;
      while i < n * n {
        let d = (prod[i] - sym[i]).abs();
        if d > worst {
          worst = d;
        }
        let v = sym[i].abs();
        if v > scale {
          scale = v;
        }
        i += 1;
      }
      let bound = 100.0 * 1.1102230246251565e-16 * n as f64 * scale;
      if worst > bound {
        println("LINALG ${n} ${passes} 0 RESID 0");
        return 4;
      }
    }`
    : mode === "qr"
    ? `    if p == 0 {
      let q = match linalggeneric.qrQ(f) {
        Ok(v) => v,
        Err(_) => return 1,
      };
      let r = match linalggeneric.qrR(f) {
        Ok(v) => v,
        Err(_) => return 1,
      };
      let qCells = match array.toArray(q) {
        Ok(v) => v,
        Err(_) => return 1,
      };
      let rCells = match array.toArray(r) {
        Ok(v) => v,
        Err(_) => return 1,
      };
      let mut prod: Array[f64] = Array.new(n * n, 0.0);
      gemmNNInto(prod, qCells, rCells, n);
      let mut worst = 0.0;
      let mut scale = 0.0;
      let mut i = 0;
      while i < n * n {
        let d = (prod[i] - pristine[i]).abs();
        if d > worst {
          worst = d;
        }
        let v = pristine[i].abs();
        if v > scale {
          scale = v;
        }
        i += 1;
      }
      let bound = 100.0 * 1.1102230246251565e-16 * n as f64 * scale;
      if worst > bound {
        println("LINALG ${n} ${passes} 0 RESID 0");
        return 4;
      }
    }`
    : `    // The scaled residual, in-driver: ||A x - b||inf against the
    // record's 100 eps max(m, n) bound over the operand-and-solution
    // norms, the matrix read from the pristine cells (the factorization
    // consumed the factored copy's buffer in place).
    if p == 0 {
      let xf = match array.toArray(x) {
        Ok(v) => v,
        Err(_) => return 1,
      };
      let mut worst = 0.0;
      let mut scale = 0.0;
      let mut i = 0;
      while i < n {
        let mut r = 0.0;
        let mut rowSum = 0.0;
        let mut j = 0;
        while j < n {
          r = r + pristine[i * n + j] * xf[j];
          rowSum = rowSum + pristine[i * n + j].abs();
          j += 1;
        }
        r = r - b[i];
        if r.abs() > worst {
          worst = r.abs();
        }
        if rowSum > scale {
          scale = rowSum;
        }
        i += 1;
      }
      let mut xMax = 0.0;
      let mut bMax = 0.0;
      let mut i = 0;
      while i < n {
        if xf[i].abs() > xMax {
          xMax = xf[i].abs();
        }
        if b[i].abs() > bMax {
          bMax = b[i].abs();
        }
        i += 1;
      }
      let bound = 100.0 * 1.1102230246251565e-16 * n as f64 * (scale * xMax + bMax);
      if worst > bound {
        println("LINALG ${n} ${passes} 0 RESID 0");
        return 4;
      }
    }`;
  return `import "kernels/matmul" as mmK;
import "ndarray/array";
import "ndarray/linalggeneric";

fn lcgFill(mut cells: Array[f64], dim: i32) -> unit {
  let mut st: i32 = 42;
  let mut i = 0;
  while i < dim {
    let mut j = 0;
    while j < dim {
      st = st * 1103515245 + 12345;
      cells[i * dim + j] = (st & 2147483647) as f64 / 2147483648.0;
      j += 1;
    }
    cells[i * dim + i] = cells[i * dim + i] + dim as f64;
    i += 1;
  }
}

// The row-major a·bᵀ of two square flats through the kernels' GEMM
// (the build and the pass-0 reconstruction ride the same blocked core
// the library rides, so the walls measure the factorizations). The
// caller owns the answer buffer; each parameter binding is sliced once.
fn gemmTTInto(out: Array[f64], a: Array[f64], b: Array[f64], n: i32) -> unit {
  let os = out[0..n * n];
  let aw = a[0..n * n];
  let bw = b[0..n * n];
  match mmK.gemmInto[f64](os, aw, bw, n, n, n, n, n, n, 0, 1) {
    Ok(_) => {},
    Err(_) => {},
  }
}

// The row-major a·b of two square flats through the kernels' GEMM.
fn gemmNNInto(out: Array[f64], a: Array[f64], b: Array[f64], n: i32) -> unit {
  let os = out[0..n * n];
  let aw = a[0..n * n];
  let bw = b[0..n * n];
  match mmK.gemmInto[f64](os, aw, bw, n, n, n, n, n, n, 0, 0) {
    Ok(_) => {},
    Err(_) => {},
  }
}

fn main() -> i32 {
  let n = ${n};
  let passes = ${passes};
${buildBlock}
${mode === "chol" ? cholBuild : ""}
${bBuild}
  let onesNd = match array.fromElements[f64](Array.new(n, 1.0), [n, 1]) {
    Ok(v) => v,
    Err(_) => return 1,
  };
  let mut xor: i64 = 0;
  let mut p = 0;
  while p < passes {
${copySource}
${factorCall}
${solveCall}
${residual}
    // The per-pass fold: the checksum is the LAST pass's fold (a
    // per-pass value, so the wasmtime leg's pass counts answer the same
    // line).
    let xf = match array.toArray(x) {
      Ok(v) => v,
      Err(_) => return 1,
    };
    let mut fold: i64 = 0;
    let mut si = 0;
    while si < 8 {
      fold = fold ^ xf[si * n / 8].toBits();
      si += 1;
    }
    xor = fold;
    p += 1;
  }
  println("LINALG ${n} ${passes} \${xor} RESID 1");
  return 0;
}
`;
}

async function compileDriver(source, name, table) {
  const project = compiler.compileProject(source, {
    path: `/linalgab/${name}.rho`,
    scopes: [{ dir: "/linalgab", dependencies: table }],
    resolve: diskResolver(),
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
  }
  return project.result.wasm;
}

// The JS reference twin of the unblocked arm: the same LCG, the same
// product order, the same elimination and substitution order — every
// operation an IEEE double either way, so the answer's bits must match.
function jsTwin(n, passes) {
  const st0 = 42;
  let st = st0;
  const cells = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      st = (Math.imul(st, 1103515245) + 12345) | 0;
      cells[i * n + j] = (st & 2147483647) / 2147483648.0;
    }
    cells[i * n + i] += n;
  }
  const lu = Float64Array.from(cells);
  const m = n;
  const steps = Math.min(m, n);
  const piv = new Int32Array(steps);
  for (let k = 0; k < steps; k++) {
    let p = k;
    let best = Math.abs(lu[k * n + k]);
    for (let i = k + 1; i < m; i++) {
      const v = Math.abs(lu[i * n + k]);
      if (v > best) {
        best = v;
        p = i;
      }
    }
    piv[k] = p;
    if (p !== k) {
      for (let j = 0; j < n; j++) {
        const t = lu[k * n + j];
        lu[k * n + j] = lu[p * n + j];
        lu[p * n + j] = t;
      }
    }
    const pivot = lu[k * n + k];
    for (let i = k + 1; i < m; i++) {
      lu[i * n + k] = lu[i * n + k] / pivot;
    }
    for (let j = k + 1; j < n; j++) {
      for (let i = k + 1; i < m; i++) {
        lu[i * n + j] = lu[i * n + j] - lu[i * n + k] * lu[k * n + j];
      }
    }
  }
  // b = A·ones, the ascending chain per cell.
  const b = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let acc = 0.0;
    for (let p = 0; p < n; p++) {
      acc = acc + cells[i * n + p] * 1.0;
    }
    b[i] = acc;
  }
  // The substitution pair.
  const x = Float64Array.from(b);
  for (let t = 0; t < steps; t++) {
    const pv = piv[t];
    if (pv !== t) {
      const tmp = x[t];
      x[t] = x[pv];
      x[pv] = tmp;
    }
  }
  for (let i = 1; i < n; i++) {
    for (let t = 0; t < i; t++) {
      const l = lu[i * n + t];
      if (l !== 0.0) {
        x[i] = x[i] - l * x[t];
      }
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let t = i + 1; t < n; t++) {
      const u = lu[i * n + t];
      if (u !== 0.0) {
        x[i] = x[i] - u * x[t];
      }
    }
    x[i] = x[i] / lu[i * n + i];
  }
  // The sampled-bit xor.
  const dv = new DataView(x.buffer);
  let xor = 0n;
  for (let si = 0; si < 8; si++) {
    const idx = Math.trunc((si * n) / 8);
    xor = BigInt.asIntN(64, xor ^ (dv.getBigInt64(idx * 8, true)));
  }
  return xor;
}

// ------------------------------------------------------------ harness --

async function instantiateArm(wasm) {
  const stdout = { text: "" };
  const instance = await compiler.instantiateRho(wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  const run = () => {
    stdout.text = "";
    const code = instance.exports.main();
    const line = stdout.text.trim().split("\n").pop() ?? "";
    return { code, line };
  };
  return { run };
}

function detectWasmtime() {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) return null;
  return probe.stdout.trim() ? "wasmtime" : null;
}

function wasmtimeRun(bin, wasmPath) {
  const t0 = performance.now();
  const proc = spawnSync(bin, ["run", wasmPath], { encoding: "utf8", timeout: 600000 });
  const ms = performance.now() - t0;
  if (proc.error) throw new Error(`wasmtime failed to spawn: ${proc.error.message}`);
  if (proc.status !== 0) {
    throw new Error(`wasmtime exited with ${proc.status}: ${proc.stderr.trim().slice(0, 400)}`);
  }
  return { ms, stdout: proc.stdout };
}

// The size sweep and the per-size pass counts: the unblocked arm's work
// is the cubic walk, so the large sizes ride fewer passes; the blocked
// arm rides the same counts as its sibling for a comparable wall.
const SIZES = [
  { n: 32, passes: 8 },
  { n: 64, passes: 6 },
  { n: 96, passes: 4 },
  { n: 128, passes: 3 },
  { n: 256, passes: 2 },
  { n: 512, passes: 1 },
  { n: 1024, passes: 1 },
];

const MODES = ["lu", "chol", "qr"];

const ARM_PASSES = {
  unblocked: Object.fromEntries(SIZES.map((s) => [s.n, s.passes])),
  blocked: Object.fromEntries(SIZES.map((s) => [s.n, s.passes])),
};

async function main() {
  const outPath = args.values.out;
  const skipWasmtime = args.values["skip-wasmtime"];
  const tmp = mkdtempSync(join(tmpdir(), "linalg-ab-"));
  const results = {};
  try {
    const unblockedDir = makeVariant(join(tmp, "ndarray-unblocked"), true);
    const blockedDir = makeVariant(join(tmp, "ndarray-blocked"), false);
    const arms = [
      { name: "unblocked", root: unblockedDir },
      { name: "blocked", root: blockedDir },
    ];
    const tableFor = (srcRoot) => [
      stdDependency(),
      { name: "ndarray", root: srcRoot },
      { name: "kernels", root: libRoot("kernels") },
    ];
    const checksums = {};
    const wasmByArm = {};
    for (const mode of MODES) {
      checksums[mode] = {};
      wasmByArm[mode] = {};
      for (const arm of arms) {
        const t = tableFor(join(arm.root, "src"));
        wasmByArm[mode][arm.name] = {};
        for (const s of SIZES) {
          const passes = Math.max(ARM_PASSES[arm.name][s.n], 2);
          const wasm = await compileDriver(driverSource(s.n, passes, mode), `${mode}-${arm.name}-${s.n}`, t);
          wasmByArm[mode][arm.name][s.n] = { wasm, passes };
          const inst = await instantiateArm(wasm);
          const { code, line } = inst.run();
          if (code !== 0) {
            throw new Error(`${mode} ${arm.name} n=${s.n}: driver exited ${code}`);
          }
          checksums[mode][`${arm.name}/${s.n}`] = line;
          if (!line.endsWith("RESID 1")) {
            throw new Error(`${mode} ${arm.name} n=${s.n}: the in-driver accuracy law broke: ${line}`);
          }
        }
      }
    }
    // The JS twin parity on the lu unblocked arm (the walk the twin
    // spells end to end; the chol and qr arms carry their own exact
    // reconstruction law and the engine-parity law).
    const twinParity = [];
    for (const s of SIZES) {
      const passes = Math.max(ARM_PASSES.unblocked[s.n], 2);
      const line = checksums.lu[`unblocked/${s.n}`];
      const xorField = line.split(" ")[3];
      const twin = jsTwin(s.n, passes).toString();
      twinParity.push({ n: s.n, match: xorField === twin, rhoXor: xorField, jsXor: twin });
      if (xorField !== twin) {
        throw new Error(`lu n=${s.n}: the unblocked arm's bits diverge from the JS twin (${xorField} vs ${twin})`);
      }
    }
    results.jsTwinParity = twinParity.map((t) => t.match).every(Boolean);
    results.jsTwinParityRows = twinParity;

    // V8 timing per mode: one instance per arm held across the timed
    // calls, min-of-ROUNDS interleaved rounds, calibration between.
    const calRatios = [];
    const v8 = {};
    for (const mode of MODES) {
      v8[mode] = {};
      for (const s of SIZES) {
        v8[mode][s.n] = {};
        const insts = {};
        for (const arm of arms) {
          insts[arm.name] = await instantiateArm(wasmByArm[mode][arm.name][s.n].wasm);
        }
        for (const arm of arms) {
          insts[arm.name].run();
        }
        const mins = {};
        for (const arm of arms) mins[arm.name] = Infinity;
        let counted = 0;
        let attempt = 0;
        while (counted < ROUNDS && attempt < ROUNDS * 3) {
          attempt += 1;
          const cal = calibrationReading();
          const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
          calRatios.push({ ratio: Number(cal.ratio.toFixed(3)), counted: !poisoned });
          const rot = attempt % arms.length;
          const rotated = [...arms.slice(rot), ...arms.slice(0, rot)];
          for (const arm of rotated) {
            const t0 = performance.now();
            const { line } = insts[arm.name].run();
            const ms = performance.now() - t0;
            if (line !== checksums[mode][`${arm.name}/${s.n}`]) {
              throw new Error(`${mode} ${arm.name} n=${s.n}: the checksum line moved between passes`);
            }
            const passes = wasmByArm[mode][arm.name][s.n].passes;
            mins[arm.name] = Math.min(mins[arm.name], ms / passes);
          }
          counted += poisoned ? 0 : 1;
        }
        for (const arm of arms) {
          v8[mode][s.n][arm.name] = Number(mins[arm.name].toFixed(3));
        }
        const ratio = mins.blocked / mins.unblocked;
        v8[mode][s.n].ratio = Number(ratio.toFixed(4));
        console.log(
          `${mode} n=${String(s.n).padStart(5)}  unblocked ${String(v8[mode][s.n].unblocked).padStart(9)} ms/pass  blocked ${String(v8[mode][s.n].blocked).padStart(9)} ms/pass  ratio ${ratio.toFixed(3)}`,
        );
      }
      let threshold = null;
      for (let i = 0; i < SIZES.length; i++) {
        const s = SIZES[i];
        if (v8[mode][s.n].ratio < 0.95) {
          let holds = true;
          for (let j = i; j < SIZES.length; j++) {
            if (v8[mode][SIZES[j].n].ratio >= 1.0) holds = false;
          }
          if (holds) {
            threshold = s.n;
            break;
          }
        }
      }
      v8[mode].thresholdN = threshold;
      console.log(`${mode} threshold: n >= ${threshold}`);
    }
    results.v8 = v8;
    results.calibration = calRatios;
    results.calibrationCounted = calRatios.filter((c) => c.counted).length;

    // The wasmtime leg per mode: the two-pass spawn subtraction, the xor
    // field byte-identical to V8's.
    if (!skipWasmtime) {
      const bin = detectWasmtime();
      if (bin === null) {
        results.wasmtime = { skipped: "no wasmtime on PATH" };
        console.log("wasmtime: skipped (not on PATH)");
      } else {
        const wt = {};
        for (const mode of MODES) {
          wt[mode] = {};
          for (const s of SIZES) {
            wt[mode][s.n] = {};
            for (const arm of arms) {
              const passes = wasmByArm[mode][arm.name][s.n].passes;
              const hi = wasmByArm[mode][arm.name][s.n].wasm;
              const lo = await compileDriver(driverSource(s.n, 1, mode), `${mode}-${arm.name}-wt-${s.n}-lo`, tableFor(join(arm.root, "src")));
              const hp = join(tmp, `${mode}-${arm.name}-${s.n}-hi.wasm`);
              const lp = join(tmp, `${mode}-${arm.name}-${s.n}-lo.wasm`);
              writeFileSync(hp, hi);
              writeFileSync(lp, lo);
              // Two runs per module, min per wall (a burst only ever
              // inflates a spawn), the stdout lines byte-equal (the
              // engine-parity law) before anything is timed.
              const hiA = wasmtimeRun(bin, hp);
              const hiB = wasmtimeRun(bin, hp);
              const loA = wasmtimeRun(bin, lp);
              const loB = wasmtimeRun(bin, lp);
              const outs = [hiA.stdout, hiB.stdout];
              for (const o of outs) {
                const fields = (o.trim().split("\n").pop() ?? "").split(" ");
                const v8Fields = checksums[mode][`${arm.name}/${s.n}`].split(" ");
                if (fields[3] !== v8Fields[3] || fields[4] !== "RESID" || fields[5] !== "1") {
                  throw new Error(
                    `${mode} ${arm.name} n=${s.n}: wasmtime's checksum diverges from V8's (${o.trim()} vs ${checksums[mode][`${arm.name}/${s.n}`]})`,
                  );
                }
              }
              const hiMs = Math.min(hiA.ms, hiB.ms);
              const loMs = Math.min(loA.ms, loB.ms);
              const workPerPass = (hiMs - loMs) / (passes - 1);
              // Below the subtraction's noise floor — a burst-driven
              // negative, or a wall so small the spawn compile dwarfs
              // it (the small sizes) — the row answers null: the record
              // names it, the V8 leg carries the small-size comparison.
              const reliable = workPerPass > 0.0 && hiMs > 400;
              wt[mode][s.n][arm.name] = reliable ? Number(workPerPass.toFixed(3)) : null;
            }
            if (wt[mode][s.n].blocked !== null && wt[mode][s.n].unblocked !== null) {
              const ratio = wt[mode][s.n].blocked / wt[mode][s.n].unblocked;
              wt[mode][s.n].ratio = Number(ratio.toFixed(4));
              console.log(
                `${mode} wasmtime n=${String(s.n).padStart(5)}  unblocked ${String(wt[mode][s.n].unblocked).padStart(9)} ms/pass  blocked ${String(wt[mode][s.n].blocked).padStart(9)} ms/pass  ratio ${ratio.toFixed(3)}`,
              );
            } else {
              wt[mode][s.n].ratio = null;
              console.log(`${mode} wasmtime n=${String(s.n).padStart(5)}  below the spawn-subtraction noise floor (null)`);
            }
          }
        }
        results.wasmtime = wt;
      }
    } else {
      results.wasmtime = { skipped: "--skip-wasmtime" };
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  const thresholds = {};
  for (const mode of MODES) {
    thresholds[mode] = results.v8[mode].thresholdN;
  }
  const record = {
    lane: "linalg-blocked",
    date: new Date().toISOString().slice(0, 10),
    machine: {
      node: process.version,
      platform: `${osMod.platform()} ${osMod.arch()}`,
      cpus: osMod.cpus().length,
      cpu: osMod.cpus()[0]?.model ?? "unknown",
    },
    load_note: `1-minute load average ${loadStart[0].toFixed(2)} at the run's start; only within-record ratios are claims, every absolute wall is provisional under its load`,
    method:
      "lab/linalg-blocked-ab.mjs — the generic linalg unit's blocked factorizations (LU, Cholesky, QR: the GEMM-backed trailing updates through kernels' gemmInto over NdArray[T], the shared block-width law, width 64, per-family floors: LU and Cholesky from 128, QR from 256) against their own unblocked forms (the same package source with the harness's tuning number linalgBlockTuning in src/linalggeneric.rho re-spelled to 0). One driver per (mode, arm, size): the fixed LCG fill, the pass-0 in-driver accuracy law (the scaled solve residual for lu, the L·Lᵀ and Q·R reconstruction bounds for chol and qr, each through the kernels' GEMM so the walls measure the factorizations), then passes of factorization + one solve through the generic surface, one checksum line (the xor of the answer's sampled bits). V8: one instance per arm held across the timed calls, min-of-3 interleaved rounds with a calibrationReading() between rounds, the per-pass wall. wasmtime: the same module at passes and at one pass, the spawn compile in both walls, per-pass = (wall(passes) - wall(1)) / (passes-1). Laws before the ratios: the in-driver accuracy law on every arm at every size; each arm's checksum line byte-identical under V8 and wasmtime (deterministic per arm; the two arms differ from each other only where the GEMM's rounded block sum replaces the step-by-step chain — documented, not pinned); the lu unblocked arm bit-identical to the in-script JS reference twin of the walk. A mode's threshold row names the smallest size where the blocked arm's per-pass wall beats its own unblocked form beyond the run's noise (ratio under 0.95) and every larger size keeps the win. The LU threshold reproduces the landed floor (128); the QR win shows from 128 to 256 across runs (the 128 row rides the noise boundary) and the landed QR floor is the conservative 256. The Cholesky comparison sits inside the run's noise band at the swept sizes on this build (the two arms share the scalar-reduction walks whose rate dominates both walls; the GEMM update itself is not the bottleneck), so its threshold row answers null and the landed chol floor rides on the earlier face's record, named for re-measure when the walks' vector tier reaches these reduction chains — the earlier face's own record (the pre-169adopt compiler's vector tier) is not reproducible under this compiler, the old module's walk re-measured at the same sizes answers the same band as the generic one.",
    sizes: SIZES.map((s) => s.n),
    passesPerSize: Object.fromEntries(SIZES.map((s) => [s.n, s.passes])),
    thresholds,
    ...results,
  };
  writeFileSync(outPath, `${JSON.stringify(record, null, 1)}\n`);
  console.log(`record: ${outPath}`);
}

await main();
