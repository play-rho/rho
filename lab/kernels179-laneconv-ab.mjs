#!/usr/bin/env node
/**
 * The lane-conversion A/B (lab/results/kernels179-laneconv.json) — the
 * stored-only float rows' lane arms measured against their scalar arms
 * and against the memory copy of the same bytes:
 *
 *   - the conversions unit's eight buffer kernels (f16/bf16/f8e4m3/f8e5m2
 *     decode and encode): the pre-change checkout answers with the scalar
 *     walk (the whole function), the post-change checkout walks stored
 *     lane groups through the `*Lanes` kernels four cells at a step;
 *   - the mixed-precision f16 GEMM: pre delegates to the row-generic
 *     matmul walk (the per-cell scalar conversions), post runs the mixed
 *     unit's own tile (the b quad decoded as one lane group, the output
 *     quad narrowed once at the store through the lane encode).
 *
 * The memcpy arm is the no-library twin of the conversion's byte traffic:
 * two plain byte-copy loops spelling exactly the bytes the conversion
 * moves (the stored input read and the f32 output written, or the
 * reverse for the encodes), so the lever's ratio has the bandwidth floor
 * beside it. Its checksum line is its own (a byte read), so the
 * determinism law binds the pre/post pair: byte-identical checksum lines,
 * a divergence is a bug.
 *
 * The harness is lab/kernels170-perfrev2-ab.mjs's two-checkout pattern:
 * --baseline names the pre-change checkout; each arm compiles the SAME
 * driver through its own repo-relative resolver and its own compiler
 * dist, in one Node process, interleaved per round so both arms sample
 * the same load window. One instance PER ARM held across the timed calls;
 * 3 warm-ups, then min-of-5 interleaved rounds (order rotated per round)
 * with one calibrationReading() between rounds; a round past the 1.8
 * burst bar is recorded but never counted. The machine may carry sibling
 * lanes — only within-record ratios are claims, every absolute wall is
 * provisional under its load, and the record names the 1-minute load
 * average at both ends. When wasmtime is on PATH, a second leg re-runs
 * the pre/post arms through the external engine. An IR leg records, per
 * arm, the instruction-kind census of the config's audited core.
 *
 * Usage: node lab/kernels179-laneconv-ab.mjs --baseline <dir> [--rounds 5]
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
  console.error("usage: node lab/kernels179-laneconv-ab.mjs --baseline <pre-change checkout dir> [--rounds 5]");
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

// The conversion drivers. The stored patterns ride a seeded i32 LCG read
// as raw patterns (the half floats' bits, the 8-bit floats' bytes), so
// every band of every format is in the timed buffer. The timed call is
// the `*Into` kernel over caller windows, one checksum read per rep —
// the same spelling in every arm.
function cvDriver(kind, reps) {
  const heads = {
    f16dec: {
      src: "f16", dst: "f32", srcNew: "f16.fromF32(0.0)", dstNew: "0.0",
      fill: "src[i] = f16.fromBits(seed);",
      call: "convert.f16ToF32Into(ol, sl)",
      ck: "ck = ck + ol.getUnchecked(r % n) as f64;",
      w: 2,
    },
    f16enc: {
      src: "f32", dst: "f16", srcNew: "0.0", dstNew: "f16.fromF32(0.0)",
      fill: "src[i] = f32.fromBits(seed);",
      call: "convert.f32ToF16Into(ol, sl)",
      ck: "ck = ck + ol.getUnchecked(r % n).toBits() as f64;",
      w: 2,
    },
    bf16dec: {
      src: "bf16", dst: "f32", srcNew: "bf16.fromF32(0.0)", dstNew: "0.0",
      fill: "src[i] = bf16.fromBits(seed);",
      call: "convert.bf16ToF32Into(ol, sl)",
      ck: "ck = ck + ol.getUnchecked(r % n) as f64;",
      w: 2,
    },
    bf16enc: {
      src: "f32", dst: "bf16", srcNew: "0.0", dstNew: "bf16.fromF32(0.0)",
      fill: "src[i] = f32.fromBits(seed);",
      call: "convert.f32ToBf16Into(ol, sl)",
      ck: "ck = ck + ol.getUnchecked(r % n).toBits() as f64;",
      w: 2,
    },
    e4dec: {
      src: "byte", dst: "f32", srcNew: "0byte", dstNew: "0.0",
      fill: "src[i] = (seed >> 16 & 255) as i32 as byte;",
      call: "convert.f8e4m3ToF32Into(ol, sl)",
      ck: "ck = ck + ol.getUnchecked(r % n) as f64;",
      w: 1,
    },
    e4enc: {
      src: "f32", dst: "byte", srcNew: "0.0", dstNew: "0byte",
      fill: "src[i] = f32.fromBits(seed);",
      call: "convert.f32ToF8e4m3Into(ol, sl)",
      ck: "ck = ck + ol.getUnchecked(r % n) as i32 as f64;",
      w: 1,
    },
    e5dec: {
      src: "byte", dst: "f32", srcNew: "0byte", dstNew: "0.0",
      fill: "src[i] = (seed >> 16 & 255) as i32 as byte;",
      call: "convert.f8e5m2ToF32Into(ol, sl)",
      ck: "ck = ck + ol.getUnchecked(r % n) as f64;",
      w: 1,
    },
    e5enc: {
      src: "f32", dst: "byte", srcNew: "0.0", dstNew: "0byte",
      fill: "src[i] = f32.fromBits(seed);",
      call: "convert.f32ToF8e5m2Into(ol, sl)",
      ck: "ck = ck + ol.getUnchecked(r % n) as i32 as f64;",
      w: 1,
    },
  };
  const h = heads[kind];
  return `import "kernels/convert";

fn main() -> i32 {
  let n = 1048576;
  let mut seed = 4321;
  let mut src: Array[${h.src}] = Array.new(n, ${h.srcNew});
  let mut i = 0;
  while i < n {
    seed = seed * 1664525 + 1013904223;
    ${h.fill}
    i += 1;
  }
  let out: Array[${h.dst}] = Array.new(n, ${h.dstNew});
  let sl = src[0..n];
  let ol = out[0..n];
  let mut ck: f64 = 0;
  let mut r = 0;
  while r < ${reps} {
    match ${h.call} {
      Ok(_) => {},
      Err(_) => return 1,
    }
    ${h.ck}
    r += 1;
  }
  println("cv ${kind} ck=\${ck}");
  0
}
`;
}

// The no-library twin of one conversion's byte traffic: the stored input
// bytes and the f32 output bytes each copied once per rep by a plain byte
// loop (the same bytes the conversion moves, nothing beside them). The
// checksum reads the copied byte back — its own line spelling.
function memcpyDriver(kind, reps) {
  const h = {
    f16dec: { inBytes: 2 * 1048576, outBytes: 4 * 1048576 },
    f16enc: { inBytes: 4 * 1048576, outBytes: 2 * 1048576 },
    bf16dec: { inBytes: 2 * 1048576, outBytes: 4 * 1048576 },
    bf16enc: { inBytes: 4 * 1048576, outBytes: 2 * 1048576 },
    e4dec: { inBytes: 1048576, outBytes: 4 * 1048576 },
    e4enc: { inBytes: 4 * 1048576, outBytes: 1048576 },
    e5dec: { inBytes: 1048576, outBytes: 4 * 1048576 },
    e5enc: { inBytes: 4 * 1048576, outBytes: 1048576 },
  }[kind];
  return `fn main() -> i32 {
  let inBytes = ${h.inBytes};
  let outBytes = ${h.outBytes};
  let mut seed = 4321;
  let mut src: Array[byte] = Array.new(inBytes, 0byte);
  let mut i = 0;
  while i < inBytes {
    seed = seed * 1664525 + 1013904223;
    src[i] = (seed >> 16 & 255) as i32 as byte;
    i += 1;
  }
  let dst: Array[byte] = Array.new(outBytes, 0byte);
  let ssl = src[0..inBytes];
  let mut dsl = dst[0..outBytes];
  let mut ck: f64 = 0;
  let mut r = 0;
  while r < ${reps} {
    let mut j = 0;
    while j < inBytes {
      dsl.setUnchecked(j % outBytes, ssl.getUnchecked(j));
      j += 1;
    }
    j = 0;
    while j < outBytes {
      dsl.setUnchecked(j, ssl.getUnchecked(j % inBytes));
      j += 1;
    }
    ck = ck + dsl.getUnchecked(r % outBytes) as i32 as f64;
    r += 1;
  }
  println("cp ${kind} ck=\${ck}");
  0
}
`;
}

// The mixed-precision f16 GEMM driver: 64-cube, no transpose — the shape
// class the wiring's win rides (the contiguous b quad and the contiguous
// output store). The same driver compiles against both checkouts; the
// pre checkout's wrapper delegates to the row-generic matmul walk.
function mmDriver(reps) {
  return `import "kernels/mixed";

fn main() -> i32 {
  let m = 64;
  let n = 64;
  let k = 64;
  let mut seed = 4321;
  let mut a: Array[f16] = Array.new(m * k, f16.fromF32(0.0));
  let mut b: Array[f16] = Array.new(k * n, f16.fromF32(0.0));
  let mut i = 0;
  while i < m * k {
    seed = seed * 1664525 + 1013904223;
    // the exponent-31 band (the infinities and the NaNs) folds to a
    // finite exponent: the chains stay finite, the store's overflow law
    // answers the infinities exactly, and an arithmetic NaN's sign — the
    // engine's own, not an answer law — stays out of the checksum
    let raw = seed >> 3;
    let pat = if raw & 0x7C00 == 0x7C00 { raw ^ 0x4000 } else { raw };
    a[i] = f16.fromBits(pat);
    i += 1;
  }
  i = 0;
  while i < k * n {
    seed = seed * 1664525 + 1013904223;
    let raw = seed >> 10;
    let pat = if raw & 0x7C00 == 0x7C00 { raw ^ 0x4000 } else { raw };
    b[i] = f16.fromBits(pat);
    i += 1;
  }
  let out: Array[f16] = Array.new(m * n, f16.fromF32(0.0));
  let asl = a[0..m * k];
  let bsl = b[0..k * n];
  let osl = out[0..m * n];
  let mut ck: f64 = 0;
  let mut r = 0;
  while r < ${reps} {
    match mixed.gemmF16Into(osl, asl, bsl, m, n, k, m, n, n, 0, 0) {
      Ok(_) => {},
      Err(_) => return 1,
    }
    ck = ck + osl.getUnchecked(r % (m * n)).toBits() as f64;
    r += 1;
  }
  println("mm f16 ck=\${ck}");
  0
}
`;
}

const CONFIGS = [
  {
    name: "cv-f16-decode",
    reason: "the f16 buffer decode over 1M seeded patterns: the lane group widened through decodeF16Lanes four cells at a step against the scalar widening walk",
    memcpy: true,
    cores: { pre: ["convert.f16ToF32Into"], post: ["convert.f16ToF32Core"] },
    reps: 60,
    driver: cvDriver("f16dec", 60),
  },
  {
    name: "cv-f16-encode",
    reason: "the f16 buffer encode over 1M seeded f32 words: encodeF16Lanes against the scalar rounding walk",
    memcpy: true,
    cores: { pre: ["convert.f32ToF16Into"], post: ["convert.f32ToF16Core"] },
    reps: 60,
    driver: cvDriver("f16enc", 60),
  },
  {
    name: "cv-bf16-decode",
    reason: "the bf16 buffer decode over 1M seeded patterns: decodeBf16Lanes against the scalar widening walk",
    memcpy: true,
    cores: { pre: ["convert.bf16ToF32Into"], post: ["convert.bf16ToF32Core"] },
    reps: 60,
    driver: cvDriver("bf16dec", 60),
  },
  {
    name: "cv-bf16-encode",
    reason: "the bf16 buffer encode over 1M seeded f32 words: encodeBf16Lanes against the scalar rounding walk",
    memcpy: true,
    cores: { pre: ["convert.f32ToBf16Into"], post: ["convert.f32ToBf16Core"] },
    reps: 60,
    driver: cvDriver("bf16enc", 60),
  },
  {
    name: "cv-e4m3-decode",
    reason: "the f8e4m3 buffer decode over 1M seeded bytes: decodeF8e4m3Lanes against the scalar codec walk",
    memcpy: true,
    cores: { pre: ["convert.f8e4m3ToF32Into"], post: ["convert.f8e4m3ToF32Core"] },
    reps: 80,
    driver: cvDriver("e4dec", 80),
  },
  {
    name: "cv-e4m3-encode",
    reason: "the f8e4m3 buffer encode over 1M seeded f32 words: encodeF8e4m3Lanes against the scalar codec walk",
    memcpy: true,
    cores: { pre: ["convert.f32ToF8e4m3Into"], post: ["convert.f32ToF8e4m3Core"] },
    reps: 80,
    driver: cvDriver("e4enc", 80),
  },
  {
    name: "cv-e5m2-decode",
    reason: "the f8e5m2 buffer decode over 1M seeded bytes: decodeF8e5m2Lanes against the scalar codec walk",
    memcpy: true,
    cores: { pre: ["convert.f8e5m2ToF32Into"], post: ["convert.f8e5m2ToF32Core"] },
    reps: 80,
    driver: cvDriver("e5dec", 80),
  },
  {
    name: "cv-e5m2-encode",
    reason: "the f8e5m2 buffer encode over 1M seeded f32 words: encodeF8e5m2Lanes against the scalar codec walk",
    memcpy: true,
    cores: { pre: ["convert.f32ToF8e5m2Into"], post: ["convert.f32ToF8e5m2Core"] },
    reps: 80,
    driver: cvDriver("e5enc", 80),
  },
  {
    name: "mm-f16-64",
    reason: "the mixed-precision f16 GEMM 64-cube: the mixed unit's own tile (the b quad decoded as one lane group, the output quad narrowed once at the store) against the delegating row-generic walk",
    memcpy: false,
    cores: { pre: ["matmul.mmTileT__f16"], post: ["mixed.mmMixedFloatTile__f16"] },
    reps: 200,
    driver: mmDriver(200),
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
  item: "laneconv-kernels179",
  levers: [
    "LANDED — the conversions unit's lane arms for the stored-only float rows: the eight `*Lanes` kernels (a stored lane group to one F32x4 and back, written on the integer and float lane operations — shifts, masks, selects, one strict f32 add-trick for the variable-cut subnormal rounding, no per-lane branch, no relaxed instruction) and the eight buffer kernels split into the pair law's two arms, the simd walk moving four cells per step through the lane kernels. Measured against the scalar arms and the memory copy of the same bytes across the eight conversion configs below.",
    "LANDED — the mixed-precision float GEMM walks its own tile: a private accessor trait whose four impls carry nothing but conversions-unit calls (the scalar codecs at the per-cell loads and stores, the lane kernels at the contiguous b quad and the once-per-tile output store), mmTileT's four-column register block with the same p-ascending f32 chains per cell. Answers and refusals pinned to the generic kernel's bits by the suite's differential block; the 64-cube measured below.",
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
    "lab/kernels179-laneconv-ab.mjs — two checkouts of the same workspace compiled side by side in one Node process (--baseline names the pre-change checkout; each arm compiles and links its own kernels package through its own repo-relative resolver; the memcpy arms name no kernels module and compile once). One timed run = one main() call = the fixed fill + reps passes + one checksum line, spelled identically in the pre and post arms; the determinism law holds first on that pair (byte-identical checksum lines — the levers move the conversion's shape, never arithmetic order). The memcpy arm is the no-library twin of the conversion's byte traffic (two plain byte-copy loops spelling the stored input read and the f32 output written), its checksum line its own. One instance per arm held across the timed calls; 3 warm-ups, then min-of-5 interleaved rounds (order rotated per round) with one calibrationReading() between rounds; a round past the 1.8 burst bar is recorded but never counted. The machine may carry sibling lanes: only within-record ratios are claims, every absolute wall provisional under its load; the record names the 1-minute load average at both ends and each config carries its per-round calibration ratios. The IR leg records the instruction-kind census of the config's audited core per arm. When wasmtime is on PATH, a second leg re-runs the pre/post arms through the external engine (one CLI spawn per timed run, alternating, min-of-5 after a warm spawn per arm).",
  loadAverageAtStart: loadStart.map((v) => v.toFixed(2)).join(" "),
  loadCaveat:
    "the working machine; load_1m is named at both ends, the interleaved min-of-rounds ratios are the reading, never the absolute walls, and each config carries its per-round calibration ratios beside the numbers",
  configs: {},
};

for (const config of CONFIGS) {
  const preProject = await compileArm(preCompiler, preResolver, preDeps, config.driver, `${config.name}-pre`, "laneconv-pre");
  const postProject = await compileArm(postCompiler, postResolver, postDeps, config.driver, `${config.name}-post`, "laneconv-post");
  const arms = {
    pre: await instantiateArm(preCompiler, preProject),
    post: await instantiateArm(postCompiler, postProject),
  };
  let memcpyArm = null;
  let memcpyProject = null;
  if (config.memcpy) {
    memcpyProject = await compileArm(
      postCompiler,
      postResolver,
      postDeps,
      memcpyDriver(memcpyKind(config.name), config.reps),
      `${config.name}-cp`,
      "laneconv-cp",
    );
    memcpyArm = await instantiateArm(postCompiler, memcpyProject);
  }

  // The determinism law first: byte-identical checksum lines across the
  // pre/post pair.
  for (const n of Object.keys(arms)) arms[n].run();
  const preLine = arms.pre.lastLine();
  const postLine = arms.post.lastLine();
  if (preLine !== postLine) {
    throw new Error(
      `${config.name}: the arms disagree — ${JSON.stringify([preLine, postLine])} (a divergence is a bug, not a rounding story)`,
    );
  }

  const names = ["pre", "post"];
  for (const a of [arms.pre, arms.post, memcpyArm]) {
    if (a === null) continue;
    for (let w = 0; w < WARMUPS; w++) a.run();
  }
  const mins = { pre: Infinity, post: Infinity, cp: Infinity };
  const roundMs = [];
  const calibrations = [];
  let healthy = 0;
  let attempts = 0;
  while (healthy < ROUNDS && attempts < ROUNDS * 4) {
    attempts += 1;
    const order = names.slice(attempts % names.length).concat(names.slice(0, attempts % names.length));
    const times = {};
    for (const n of order) times[n] = arms[n].run();
    if (memcpyArm !== null) times.cp = memcpyArm.run();
    const cal = calibrationReading();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    roundMs.push({ times, cal: Number(cal.ratio.toFixed(2)), poisoned });
    calibrations.push({ ratio: Number(cal.ratio.toFixed(2)), verdict: cal.verdict, counted: !poisoned });
    if (poisoned) continue;
    healthy += 1;
    for (const n of order) {
      if (times[n] < mins[n]) mins[n] = times[n];
    }
    if (memcpyArm !== null && times.cp < mins.cp) mins.cp = times.cp;
  }
  if (healthy < ROUNDS) {
    record.burstNote = `${config.name}: only ${healthy} of ${ROUNDS} wanted rounds survived the burst guard in ${attempts} attempts — its mins ride the healthy rounds alone`;
  }
  const ratio = Number((mins.pre / mins.post).toFixed(2));

  for (const [name, a] of Object.entries(arms)) {
    const live = a.liveObjects();
    if (live !== 0) {
      throw new Error(`${config.name}/${name}: leaked ${live} live objects`);
    }
  }

  const census = {};
  for (const core of config.cores.post) {
    census[core] = { pre: irCensus(preProject, config.cores.pre[0]), post: irCensus(postProject, core) };
  }

  record.configs[config.name] = {
    reason: config.reason,
    checksum: preLine.trim(),
    memcpyChecksum: memcpyArm === null ? undefined : memcpyArm.lastLine().trim(),
    minMs: {
      pre: Number(mins.pre.toFixed(2)),
      post: Number(mins.post.toFixed(2)),
      memcpy: memcpyArm === null ? undefined : Number(mins.cp.toFixed(2)),
    },
    leverRatio: ratio,
    memcpyMinMs: memcpyArm === null ? undefined : Number(mins.cp.toFixed(2)),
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
    const wtDir = mkdtempSync(join(tmpdir(), "laneconv-wt-"));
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
    `${config.name}: pre ${mins.pre.toFixed(1)}ms post ${mins.post.toFixed(1)}ms (${ratio}x)${memcpyArm === null ? "" : ` memcpy ${mins.cp.toFixed(1)}ms`} | cal ${calibrations.map((c) => c.ratio).join("/")}`,
  );
}

// Helper the memcpy driver kind spells from the config name (the cv-
// prefix configs only).
function memcpyKind(name) {
  return name
    .replace("cv-", "")
    .replace("-decode", "dec")
    .replace("-encode", "enc")
    .replace("m3", "")
    .replace("m2", "");
}

const loadEnd = osMod.loadavg();
record.loadAverageAtEnd = loadEnd.map((v) => v.toFixed(2)).join(" ");

const outPath = join(args.values.outDir, "kernels179-laneconv.json");
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${outPath}`);
