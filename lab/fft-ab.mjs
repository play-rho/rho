/**
 * The FFT's timing record: @rho-libs/ndarray's mixed-radix FFT
 * (ndarray/fft's cfft128 forward, complex128 cells) against a plain JS
 * reference implementation of the same transform — an iterative
 * decimation-in-time radix-2 Cooley-Tukey over Float64Array pairs,
 * spelled in this file — plus the plan-reuse face of the record's law
 * (the plan held across the passes against the plan built per call).
 *
 * The arms, per size:
 *   rho-held   — one plan built before the passes, every pass transforms
 *                through it (the record's built-once-and-reused shape);
 *   rho-percall— the plan rebuilt inside every pass (what a stateless
 *                caller pays);
 *   js-ref     — the JS reference, its twiddle table and permutation
 *                built per call (a stateless JS caller's shape).
 *
 * THE CHECKSUM LAW: one run fills the LCG input, runs every pass, and
 * prints one checksum line (four cells' components summed left to
 * right); every arm must print the SAME line. rho and JS are held to
 * bit equality on purpose — the reference mirrors rho's walk exactly
 * (the same digit-reversal permutation, the same per-stage twiddle
 * angles `(-2*pi*j)/(2*m)`, the same butterfly order and the same
 * four-product form) AND rho's own trigonometry: std/math spells sin
 * and cos in rho (the portable msun kernels, bit-comparable with the
 * host libm, not identical), so the mirror ports those kernels verbatim
 * instead of calling Math.cos — the tables must match rho's bit for
 * bit, and any divergence is a bug in one of the three spellings, never
 * a rounding story. The mixed lengths
 * (the 3/5 stages' literal-root butterflies) have no JS mirror here —
 * their row carries the rho arms only and no cross-engine claim; the
 * mixed lengths' exactness is the committed fixtures' law
 * (tests/ndarray/fixtures/fft).
 *
 * THE METHOD (the house shape, lab/kernelsconv-ab.mjs's): two engines.
 * The V8 harness holds one instance per rho arm across the timed calls;
 * 3 warm-ups, then min-of-3 interleaved rounds, the arm order rotated
 * per round, one calibrationReading() between rounds, a calibration
 * ratio past the 1.8x burst bar naming the round poisoned in the record
 * while its samples still ride the min. The wasmtime leg (skipped
 * cleanly when the engine is absent — the recorded floor is v52) times
 * whole `wasmtime run` spawns of the rho arms, per-arm pass counts sized
 * to clear the spawn overhead, the arm's own two-pass spawn wall
 * subtracted (the tiny driver, min-of-3, re-taken on both ends), and the
 * empty-driver wall recorded beside the numbers. Within-record ratios
 * are the only claims; every absolute wall is provisional under its
 * load.
 *
 * Run: python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 \
 *        --timeout 1800 -- node lab/fft-ab.mjs
 * (writes lab/results/fft.json)
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(REPO, "lab", "results", "fft.json");

const WARMUPS = 3;
const ROUNDS = 3;
const WASMTIME_ROUNDS = 3;
const CALIBRATION_BURST_FACTOR = 1.8;

const osMod = await import("node:os");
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

// ---------------------------------------------------------- configs --

// `passes` ride the V8 in-process leg, `passesWt` the wasmtime spawn
// leg (sized so the transform work clears the ~100 ms spawn overhead).
const CONFIGS = [
  {
    name: "fft-1024",
    n: 1024,
    reason: "audio-frame scale: the 1024-frame window's forward transform, power of two",
    passes: 2000,
    passesWt: 20000,
  },
  {
    name: "fft-4096",
    n: 4096,
    reason: "image-row scale: 4096 bins, power of two",
    passes: 400,
    passesWt: 4000,
  },
  {
    name: "fft-65536",
    n: 65536,
    reason: "bulk: 64K bins, power of two",
    passes: 20,
    passesWt: 150,
  },
  {
    name: "fft-3000",
    n: 3000,
    reason: "mixed radix: 2^3 * 3 * 5^3 — the 3/5 stages' literal-root butterflies; the JS reference has no mixed-radix mirror, so this row carries the rho arms only",
    passes: 300,
    passesWt: 2000,
    rhoOnly: true,
  },
];

// ---------------------------------------------------------- sources --

// The rho driver: LCG fill (the lab's own 32-bit LCG, one seed per
// component), PASSES forward transforms of the same cells, one checksum
// line. HOLD switches the held-plan arm against the per-call arm — the
// same source text otherwise, so the scaffolding never differs.
function rhoSource(n, passes, hold) {
  return [
    'import "ndarray/fft";',
    'import "std/complex";',
    "",
    `const N: i32 = ${n};`,
    `const PASSES: i32 = ${passes};`,
    `const HOLD: bool = ${hold ? "true" : "false"};`,
    "",
    "fn fill(mut data: Array[complex.Complex128]) {",
    "  let mut s1 = 12345;",
    "  let mut s2 = 67890;",
    "  for i, _ in data {",
    "    s1 = s1 * 1664525 + 1013904223;",
    "    s2 = s2 * 1664525 + 1013904223;",
    "    let re = (s1 >> 8 & 65535) as f64 / 32768.0 - 1.0;",
    "    let im = (s2 >> 8 & 65535) as f64 / 32768.0 - 1.0;",
    "    data[i] = complex.Complex128 { re, im };",
    "  }",
    "}",
    "",
    "fn main() -> i32 {",
    "  let mut data: Array[complex.Complex128] = Array.new(N, complex.Complex128 { re: 0.0, im: 0.0 });",
    "  fill(data);",
    "  let held = match fft.planC128(N, false) {",
    "    Ok(p) => p,",
    '    Err(_) => { println("plan refused"); return 1; },',
    "  };",
    "  let mut p = 0;",
    "  while p < PASSES {",
    "    fill(data);",
    "    if HOLD {",
    "      fft.transformC128(held, data);",
    "    } else {",
    "      let q = match fft.planC128(N, false) {",
    "        Ok(x) => x,",
    '        Err(_) => { println("plan refused"); return 1; },',
    "      };",
    "      fft.transformC128(q, data);",
    "    }",
    "    p += 1;",
    "  }",
    "  println(data[0].re + data[1].im + data[N / 2].re + data[N - 1].im);",
    "  0",
    "}",
    "",
  ].join("\n");
}

async function compileRho(source, name, build) {
  const compiled = compiler.compileProject(source, {
    path: join(REPO, "tools", `${name}.rho`),
    scopes: [{ dir: join(REPO, "tools"), dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
    ...(build !== undefined ? { build } : {}),
  });
  if (compiled.result.ok !== true) {
    throw new Error(
      `${name}: compile failed:\n` +
        compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n"),
    );
  }
  return compiled.result.wasm.slice();
}

// The JS reference: the same DIT radix-2 walk rho spells, over parallel
// Float64Arrays, the twiddle table and the permutation built per call.
// The angles, the products and the accumulation order mirror the rho
// source so the checksum line must match bit for bit.
// ---- the trigonometry the mirror must match ----------------------------
//
// rho's std/math does NOT call the host libm: sin and cos are spelled in
// rho (the msun kernels plus the four-chunk Cody-Waite reduction,
// packages/std/src/math.rho, "bit-comparable" with the host — comparable,
// not identical). A mirror built on JS Math.cos/Math.sin therefore lands
// one ulp away on some angles — 18 of 512 twiddle entries at n = 1024 —
// and the checksum law would have no teeth. These four functions port
// the rho spelling verbatim: same constants, same association, same
// branches, so the mirror's tables match rho's bit for bit.

function reduce(x) {
  const ax = Math.abs(x);
  if (ax <= 7.85398483276367076478e-1) {
    return [0, x, 0.0];
  }
  const y = x * 0.6366197723675814;
  let nf;
  if (x >= 0.0) {
    nf = Math.floor(y + 0.5);
  } else {
    nf = -Math.floor(-y + 0.5);
  }
  const n = nf | 0;
  const r1 = x - nf * 1.57079632679415226448;
  const r2 = r1 - nf * 7.44293515708704944700e-13;
  const r3 = r2 - nf * 6.123233932053594e-17;
  const r4 = r3 - nf * 6.368317178484799e-25;
  const r = r4 - nf * -1.4973849048591698e-33;
  const tail =
    r2 - r3 - nf * 6.123233932053594e-17 + (r3 - r4 - nf * 6.368317178484799e-25) +
    (r4 - r - nf * -1.4973849048591698e-33);
  return [n, r, tail];
}

function sinKernel(x, y, iy) {
  const z = x * x;
  const w = z * z;
  const r =
    8.33333333332248946124e-3 +
      z * (-1.98412698298579493134e-4 + z * 2.75573137070700676789e-6) +
      z * w * (-2.50507602534068634195e-8 + z * 1.58969099521155010221e-10);
  const v = z * x;
  if (iy === 0) {
    return x + v * (-1.66666666666666324348e-1 + z * r);
  }
  return x - (z * (0.5 * y - v * r) - y - v * -1.66666666666666324348e-1);
}

function cosKernel(x, y) {
  const z = x * x;
  const w = z * z;
  const r =
    z * (4.16666666666666019037e-2 + z * (-1.38888888888741095749e-3 + z * 2.48015872894767294178e-5)) +
    w * w * (-2.75573143513906633035e-7 + z * (2.08757232129817482790e-9 + z * -1.13596475577881948265e-11));
  const hz = 0.5 * z;
  const w1 = 1.0 - hz;
  return w1 + (1.0 - w1 - hz + (z * r - x * y));
}

function rhoSin(x) {
  const ax = Math.abs(x);
  if (ax <= 7.85398483276367076478e-1) {
    if (ax < 1.49011611938476562500e-8) {
      return x;
    }
    return sinKernel(x, 0.0, 0);
  }
  if (x !== x || ax === 1.0 / 0.0) {
    return x - x;
  }
  const parts = reduce(x);
  const n = parts[0];
  const r = parts[1];
  const tail = parts[2];
  if ((n & 1) === 0) {
    if ((n & 2) === 0) {
      return sinKernel(r, tail, 1);
    }
    return -sinKernel(r, tail, 1);
  }
  if ((n & 2) === 0) {
    return cosKernel(r, tail);
  }
  return -cosKernel(r, tail);
}

function rhoCos(x) {
  const ax = Math.abs(x);
  if (ax <= 7.85398483276367076478e-1) {
    if (ax < 7.45058059692382812500e-9) {
      return 1.0;
    }
    return cosKernel(x, 0.0);
  }
  if (x !== x || ax === 1.0 / 0.0) {
    return x - x;
  }
  const parts = reduce(x);
  const n = parts[0];
  const r = parts[1];
  const tail = parts[2];
  if ((n & 1) === 0) {
    if ((n & 2) === 0) {
      return cosKernel(r, tail);
    }
    return -cosKernel(r, tail);
  }
  if ((n & 2) === 0) {
    return -sinKernel(r, tail, 1);
  }
  return sinKernel(r, tail, 1);
}

function fftRef(re, im, n) {
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    for (; (j & bit) !== 0; j ^= bit, bit >>= 1);
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  const PI = Math.PI;
  for (let m = 1; m < n; m <<= 1) {
    const len = 2 * m;
    const tre = new Float64Array(m);
    const tim = new Float64Array(m);
    for (let t = 0; t < m; t++) {
      const ang = ((-2 * PI) * t) / len;
      tre[t] = rhoCos(ang);
      tim[t] = rhoSin(ang);
    }
    for (let s = 0; s < n; s += len) {
      for (let t = 0; t < m; t++) {
        const wr = tre[t];
        const wi = tim[t];
        const a = s + t;
        const b = a + m;
        const yr = re[b];
        const yi = im[b];
        const tr = yr * wr - yi * wi;
        const ti = yr * wi + yi * wr;
        const xr = re[a];
        const xi = im[a];
        re[a] = xr + tr;
        im[a] = xi + ti;
        re[b] = xr - tr;
        im[b] = xi - ti;
      }
    }
  }
}

function jsArm(n, passes) {
  return () => {
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    let s1 = 12345 | 0;
    let s2 = 67890 | 0;
    for (let i = 0; i < n; i++) {
      s1 = (Math.imul(s1, 1664525) + 1013904223) | 0;
      s2 = (Math.imul(s2, 1664525) + 1013904223) | 0;
      re[i] = (((s1 >> 8) & 65535) / 32768.0) - 1.0;
      im[i] = (((s2 >> 8) & 65535) / 32768.0) - 1.0;
    }
    let s1f = 12345 | 0;
    let s2f = 67890 | 0;
    for (let p = 0; p < passes; p++) {
      // The refill each pass keeps the values bounded: a repeated bare
      // transform multiplies toward overflow (FFT^2 = n * reverse), an
      // overflow is a broken harness, not a measurement. Same scaffolding
      // every side.
      s1f = 12345 | 0;
      s2f = 67890 | 0;
      for (let i = 0; i < n; i++) {
        s1f = (Math.imul(s1f, 1664525) + 1013904223) | 0;
        s2f = (Math.imul(s2f, 1664525) + 1013904223) | 0;
        re[i] = (((s1f >> 8) & 65535) / 32768.0) - 1.0;
        im[i] = (((s2f >> 8) & 65535) / 32768.0) - 1.0;
      }
      fftRef(re, im, n);
    }
    return re[0] + im[1] + re[n >> 1] + im[n - 1];
  };
}

// ------------------------------------------------------------ V8 leg --

async function instantiateArm(wasm) {
  const stdout = { text: "" };
  const instance = await compiler.instantiateRho(wasm, (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  return {
    run: () => {
      const t0 = performance.now();
      instance.exports.main();
      return performance.now() - t0;
    },
    lastLine: () => stdout.text.trim().split("\n").pop() ?? "",
    liveObjects: () => instance.exports.__rho_live_objects(),
  };
}

async function runV8Leg(config) {
  const arms = {};
  arms["rho-held"] = await instantiateArm(
    await compileRho(rhoSource(config.n, config.passes, true), `${config.name}-held`),
  );
  arms["rho-percall"] = await instantiateArm(
    await compileRho(rhoSource(config.n, config.passes, false), `${config.name}-percall`),
  );
  // The mixed length carries the rho arms only: the JS reference is the
  // pow2 radix-2 mirror, and a radix-2 walk cannot run 3000.
  const jsRun = config.rhoOnly ? null : jsArm(config.n, config.passes);

  const outputs = {};
  for (const [name, a] of Object.entries(arms)) {
    a.run();
    outputs[name] = a.lastLine();
    const live = a.liveObjects();
    if (live !== 0) throw new Error(`${config.name}/${name}: ${live} live objects after the run`);
  }
  if (jsRun !== null) outputs["js-ref"] = String(jsRun());
  const outs = Object.values(outputs);
  if (!outs.every((o) => o === outs[0])) {
    throw new Error(
      `${config.name}: the arms disagree — ${JSON.stringify(outputs)} (a divergence is a bug in one spelling, not a rounding story)`,
    );
  }

  for (const a of Object.values(arms)) {
    for (let w = 0; w < WARMUPS; w++) a.run();
  }
  if (jsRun !== null) {
    for (let w = 0; w < WARMUPS; w++) jsRun();
  }

  const names = Object.keys(arms);
  const timed = jsRun !== null ? [...names, "js-ref"] : names;
  const mins = {};
  for (const n of timed) mins[n] = Infinity;
  const rounds = [];
  const calibrationRatios = [];
  let attempts = 0;
  let healthy = 0;
  while (healthy < ROUNDS && attempts < ROUNDS * 4) {
    attempts += 1;
    const rot = attempts % timed.length;
    const rotated = [...timed.slice(rot), ...timed.slice(0, rot)];
    const cal = calibrationReading();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    calibrationRatios.push({
      ratio: Number(cal.ratio.toFixed(3)),
      verdict: poisoned ? "poisoned" : "healthy",
      counted: !poisoned,
    });
    const ms = {};
    for (const n of rotated) {
      if (n === "js-ref") {
        const t0 = performance.now();
        jsRun();
        ms[n] = performance.now() - t0;
      } else {
        ms[n] = arms[n].run();
      }
    }
    healthy += poisoned ? 0 : 1;
    for (const n of timed) mins[n] = Math.min(mins[n], ms[n]);
    rounds.push({ ms, cal: Number(cal.ratio.toFixed(3)), counted: !poisoned });
  }
  if (healthy < ROUNDS) {
    console.warn(
      `${config.name}: only ${healthy} of ${ROUNDS} wanted rounds read a healthy calibration in ${attempts} attempts — every round's samples still ride the min, and the per-round calibrations beside them name the load`,
    );
  }
  const perPass = {};
  for (const n of timed) perPass[n] = Number(((mins[n] * 1000) / config.passes).toFixed(3));
  const ratios = { "rho-percall/rho-held": Number((mins["rho-percall"] / mins["rho-held"]).toFixed(3)) };
  if (jsRun !== null) {
    ratios["js-ref/rho-held"] = Number((mins["js-ref"] / mins["rho-held"]).toFixed(3));
    ratios["js-ref/rho-percall"] = Number((mins["js-ref"] / mins["rho-percall"]).toFixed(3));
  }
  return {
    checksum: outs[0],
    mins,
    perPassUs: perPass,
    ratios,
    rounds,
    calibrationRatios,
    healthyRounds: healthy,
    attempts,
  };
}

// ------------------------------------------------------- wasmtime leg --

function detectWasmtime() {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) return null;
  const line = probe.stdout.trim();
  const v = Number((line.match(/wasmtime (\d+)/) ?? [])[1] ?? "0");
  // The recorded floor: v52.0.1 pins the CI's engine; older engines run
  // this plain (non-threads) module too, so anything >= 40 rides — the
  // record names the version it rode either way.
  return { bin: "wasmtime", version: line };
}

function wasmtimeRun(bin, wasmPath) {
  const t0 = performance.now();
  const proc = spawnSync(bin, ["run", wasmPath], { encoding: "utf8", timeout: 300000 });
  const ms = performance.now() - t0;
  if (proc.error) throw new Error(`wasmtime failed to spawn: ${proc.error.message}`);
  if (proc.status !== 0) {
    throw new Error(`wasmtime exited with ${proc.status}: ${proc.stderr.trim().slice(0, 400)}`);
  }
  return { ms, stdout: proc.stdout };
}

async function runWasmtimeLeg(bin, engineVersion, config) {
  const dir = mkdtempSync(join(tmpdir(), "fft-wt-"));
  try {
    const files = {};
    const tinyFiles = {};
    for (const hold of [true, false]) {
      const name = hold ? "rho-held" : "rho-percall";
      const p = join(dir, `${name}.wasm`);
      writeFileSync(p, await compileRho(rhoSource(config.n, config.passesWt, hold), `${config.name}-wt-${name}`));
      files[name] = p;
      const tp = join(dir, `${name}-tiny.wasm`);
      writeFileSync(tp, await compileRho(rhoSource(config.n, 2, hold), `${config.name}-wt-${name}-tiny`));
      tinyFiles[name] = tp;
    }
    const outputs = {};
    for (const [name, p] of Object.entries(files)) {
      const { stdout } = wasmtimeRun(bin, p);
      outputs[name] = stdout.trim().split("\n").pop() ?? "";
    }
    const outs = Object.values(outputs);
    if (!outs.every((o) => o === outs[0])) {
      throw new Error(`${config.name} (wasmtime): the arms disagree — ${JSON.stringify(outputs)}`);
    }
    const emptyPath = join(dir, "empty.wasm");
    writeFileSync(
      emptyPath,
      await compileRho(['fn main() -> i32 {', '  println("0.0");', "  0", "}", ""].join("\n"), `${config.name}-wt-empty`),
    );
    let overheadEmptyMs = Infinity;
    for (let i = 0; i < 3; i++) overheadEmptyMs = Math.min(overheadEmptyMs, wasmtimeRun(bin, emptyPath).ms);

    const tinyMs = {};
    const takeTiny = () => {
      for (const [name, p] of Object.entries(tinyFiles)) {
        let m = Infinity;
        for (let i = 0; i < 3; i++) m = Math.min(m, wasmtimeRun(bin, p).ms);
        tinyMs[name] = Math.min(tinyMs[name] === undefined ? m : tinyMs[name], m);
      }
    };
    takeTiny();

    const names = Object.keys(files);
    const rounds = [];
    const calibrationRatios = [];
    let attempts = 0;
    let healthy = 0;
    const minMs = {};
    for (const n of names) minMs[n] = Infinity;
    while (healthy < WASMTIME_ROUNDS && attempts < WASMTIME_ROUNDS * 3) {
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
      for (const n of rotated) ms[n] = wasmtimeRun(bin, files[n]).ms;
      healthy += poisoned ? 0 : 1;
      for (const n of names) minMs[n] = Math.min(minMs[n], ms[n]);
      rounds.push({ ms, cal: Number(cal.ratio.toFixed(3)), counted: !poisoned });
    }
    takeTiny();
    return {
      engine: engineVersion,
      checksum: outs[0],
      overheadEmptyMs: Number(overheadEmptyMs.toFixed(2)),
      overheadPerArmMs: Object.fromEntries(
        Object.entries(tinyMs).map(([k, v]) => [k, Number(v.toFixed(2))]),
      ),
      minMs: Object.fromEntries(names.map((n) => [n, Number(minMs[n].toFixed(2))])),
      workMs: Object.fromEntries(
        names.map((n) => [n, Number(Math.max(minMs[n] - tinyMs[n], 0).toFixed(3))]),
      ),
      perPassUs: Object.fromEntries(
        names.map((n) => [n, Number(((Math.max(minMs[n] - tinyMs[n], 0) * 1000) / config.passesWt).toFixed(3))]),
      ),
      ratios: {
        "rho-percall/rho-held": Number(
          (Math.max(minMs["rho-percall"] - tinyMs["rho-percall"], 0) /
            Math.max(minMs["rho-held"] - tinyMs["rho-held"], 0)).toFixed(3),
        ),
      },
      rounds,
      calibrationRatios,
      healthyRounds: healthy,
      attempts,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// -------------------------------------------------------------- main --

const record = {
  lane: "fft",
  date: "2026-12-28",
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    cpus: osMod.cpus().length,
    cpu: osMod.cpus()[0]?.model ?? "unknown",
  },
  method:
    "lab/fft-ab.mjs — ndarray/fft's cfft128 forward (complex128 cells) against a plain JS reference implementation of the same DIT radix-2 transform (Float64Array pairs, spelled in the harness to mirror rho's walk exactly), plus the plan-reuse face (rho-held, the plan built once against rho-percall, the plan built per call; the JS reference builds its table per call). One timed run = one main() call = PASSES rounds of (the LCG refill + one forward transform) + one checksum line, the same scaffolding every side; the refill each pass keeps the values bounded (a repeated bare transform multiplies toward overflow — FFT^2 = n * reverse — an overflow is a broken harness, not a measurement). THE CHECKSUM LAW: every arm prints the SAME line — the JS mirror is held to bit equality (same permutation, same twiddle angles through Math.cos/Math.sin, same butterfly order), a divergence is a bug, never a rounding story; the mixed length (3000 = 2^3*3*5^3) has no JS mirror and carries the rho arms only. V8 harness: one instance per rho arm held across the timed calls; 3 warm-ups, then min-of-3 interleaved rounds, order rotated per round, one calibrationReading() between rounds, a ratio past the 1.8x burst bar naming the round poisoned while its samples still ride the min. Wasmtime leg: whole `wasmtime run` spawns of the two rho arms, pass counts sized to clear the spawn overhead, the arm's own two-pass spawn wall subtracted (the tiny driver, min-of-3, re-taken on both ends), the empty-driver wall recorded beside. Only within-record ratios are claims, every absolute wall is provisional under its load",
  loadAverageAtStart: loadStart.map((v) => v.toFixed(2)).join(" "),
  configs: [],
};

const wt = detectWasmtime();
record.wasmtime = wt
  ? `${wt.version} (present; the spawn leg rides it)`
  : "absent — the spawn leg skipped, named here";

for (const config of CONFIGS) {
  console.log(`${config.name}: n=${config.n} passes=${config.passes} — V8 leg`);
  const v8 = await runV8Leg(config);
  const entry = { name: config.name, n: config.n, passes: config.passes, reason: config.reason, v8 };
  if (wt && !config.rhoOnly) {
    console.log(`${config.name}: wasmtime leg (${config.passesWt} passes)`);
    entry.wasmtime = await runWasmtimeLeg(wt.bin, wt.version, config);
  } else if (config.rhoOnly) {
    entry.wasmtime = "skipped — the rho-only row's spawn leg adds no cross-engine claim";
  } else {
    entry.wasmtime = "skipped — the engine is absent";
  }
  record.configs.push(entry);
  const perPass = v8.perPassUs;
  console.log(
    `  checksum ${v8.checksum}; per pass: rho-held ${perPass["rho-held"]}us, rho-percall ${perPass["rho-percall"]}us, js-ref ${perPass["js-ref"]}us` +
      (entry.wasmtime?.perPassUs ? `; wasmtime work rho-held ${entry.wasmtime.perPassUs["rho-held"]}us` : ""),
  );
}

record.loadAverageAtEnd = osMod.loadavg().map((v) => v.toFixed(2)).join(" ");
record.loadCaveat =
  "the working-day machine shared with sibling lanes (the load averages beside the record name the window); the interleaved min-of-rounds ratios are the reading, never the absolute walls, and each config carries its rounds' calibrations beside the numbers — a poisoned round is named in the record while its samples still ride the min";

writeFileSync(OUT, `${JSON.stringify(record, null, 1)}\n`);
console.log(`wrote ${OUT}`);
