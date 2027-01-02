/**
 * perf-floors A/B harness — the reported-only floor cures' record
 * runner (the perf-floors lane's record, 2027-01-01).
 *
 * Interleaved min-of-rounds, ratio form, ONE process: every arm compiles
 * the same census-shaped driver, the "before" side against the pre-cure
 * package sources read out of git at `--rev` (the cure's parent commit),
 * the "after" side against the working tree. Rounds rotate the arm
 * order; the calibration reading names the load beside every round; the
 * checksum law holds within each face's checksum group (the row's arms
 * share one output checksum; the f32 gemm baseline and the copy
 * reference ride their own groups) before any timing.
 *
 * Faces: convert (the eight storage-conversion rows plus the
 * allocating f32 copy reference), mixed (the six mixed-precision gemm
 * rows plus the f32 gemm baseline arm), ndarray (the public matmul
 * row), f32gemm (the baseline alone).
 *
 * Usage:
 *   node lab/perf-floors-ab.mjs <face> --rev <cure-parent-sha> \
 *     [--rounds 9] [--out lab/results/<file>.json]
 *
 * The `--rev` side is era-bound by construction: the before arms are the
 * pre-cure sources, so a retake names the cure's parent commit and the
 * two eras ride one machine and one protocol.
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const REPO = fileURLToPath(new URL("../", import.meta.url));

// The pre-cure sources: `git show <rev>:<path>` per package source into a
// scratch root the before scopes root kernels and ndarray at.
function snapshotRev(rev) {
  const dir = mkdtempSync(join(tmpdir(), "perf-floors-before-"));
  const pkg = "packages/rho-libs";
  for (const [name, files] of [
    ["kernels", "convert mixed smallint matmul gemm vectorf32 protocol markers ops vector shared convolve quant broadcast mask reduce bytes cmath intvector"],
    ["ndarray", "storage array numeric anyarray linalggeneric linrow fft"],
  ]) {
    mkdirSync(join(dir, name, "src"), { recursive: true });
    for (const unit of files.split(" ")) {
      const rel = `${pkg}/${name}/src/${unit}.rho`;
      let text;
      try {
        text = execFileSync("git", ["-C", REPO, "show", `${rev}:${rel}`], {
          encoding: "utf8",
          maxBuffer: 16 * 1024 * 1024,
        });
      } catch {
        // A unit absent at the rev is absent from the snapshot too.
        continue;
      }
      writeFileSync(join(dir, name, "src", `${unit}.rho`), text);
    }
  }
  return dir;
}

const revArgCached = revArg();
const BEFORE = snapshotRev(revArgCached);

function revArg() {
  const i = process.argv.indexOf("--rev");
  if (i < 0) {
    console.error("perf-floors-ab: --rev <cure-parent-sha> is required (the before arms read the pre-cure sources)");
    process.exit(2);
  }
  return process.argv[i + 1];
}

const { compiler, calibrationReading } = await import(join(REPO, "lab/numerics/harness.mjs"));
const { diskResolver } = await import(join(REPO, "tools/import-resolver.mjs"));
const { repoDependencyTable } = await import(join(REPO, "tools/package-catalog.mjs"));

const RESOLVE = diskResolver();

/** Dependency scopes per side: the before side roots kernels+ndarray at
 * the pristine snapshot, the after side roots them at the worktree. */
function scopesFor(side) {
  const table = repoDependencyTable().map((d) => {
    if (side === "before") {
      if (d.name === "kernels") return { name: "kernels", root: join(BEFORE, "kernels/src") };
      if (d.name === "ndarray") return { name: "ndarray", root: join(BEFORE, "ndarray/src") };
    }
    return d;
  });
  return [{ dir: join(REPO, "tools"), dependencies: table }];
}

function compileFor(source, name, side, build) {
  const project = compiler.compileProject(source, {
    path: `/numerics/${name}.rho`,
    scopes: scopesFor(side),
    resolve: RESOLVE,
    ...(build !== undefined ? { build } : {}),
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} (${side}) failed to compile: ${project.result.diagnostics
        .map((d) => `${d.code}: ${d.message}`)
        .join("; ")}`,
    );
  }
  return project.result.wasm;
}

async function instantiate(wasm) {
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

/** One face leg: compile every named arm on both sides, hold the
 * checksum law, then interleaved min-of-rounds with rotation. */
async function takeFace(face, rounds) {
  const arms = {};
  const groups = {};
  for (const [name, arm] of Object.entries(face.arms)) {
    const inst = await instantiate(compileFor(arm.source, `${face.name}-${name}`, arm.side, arm.build));
    inst.run();
    const line = inst.lastLine();
    const g = arm.group ?? "main";
    if (groups[g] === undefined) groups[g] = line;
    if (line !== groups[g]) {
      throw new Error(`${face.name}/${name}: arms disagree — ${line} vs ${groups[g]}`);
    }
    const live = inst.liveObjects();
    if (live !== 0) throw new Error(`${face.name}/${name}: ${live} live objects`);
    arms[name] = { run: inst.run };
  }

  const names = Object.keys(arms);
  const mins = Object.fromEntries(names.map((n) => [n, Infinity]));
  const roundRows = [];
  let attempts = 0;
  while (attempts < rounds) {
    attempts += 1;
    const cal = calibrationReading();
    const rot = attempts % names.length;
    const rotated = [...names.slice(rot), ...names.slice(0, rot)];
    const ms = {};
    for (const n of rotated) ms[n] = arms[n].run();
    for (const n of names) mins[n] = Math.min(mins[n], ms[n]);
    roundRows.push({ round: attempts, cal: Number(cal.ratio.toFixed(3)), ms });
  }
  return { groups, minMs: mins, rounds: roundRows };
}

// ------------------------------------------------------------ drivers --

function fill(cfg, src) {
  return src.replace(/\$\{(\w+)\}/g, (whole, key) =>
    cfg[key] !== undefined ? String(cfg[key]) : whole,
  );
}

/** The decode driver (narrow -> f32), the census decodeRow's exact
 * shape. The checksum is the f32 bit-sum sign-extended into i64. */
function decodeDriver({ encInto, into, narrowTy, narrowZero }) {
  return `import "kernels/convert";

fn main() -> i32 {
  let n = \${n};
  let src32: Array[f32] = Array.new(n, 1.25);
  let mut src: Array[${narrowTy}] = Array.new(n, ${narrowZero});
  let mut z: Array[f32] = Array.new(n, 0.0);
  let srcw = src[0..n];
  let src32w = src32[0..n];
  let mut zw = z[0..n];
  match convert.${encInto}(srcw[0..n], src32w[0..n]) { Ok(_) => {}, Err(_) => return 1 };
  let mut r = 0;
  while r < \${reps} {
    match convert.${into}(zw, srcw) { Ok(_) => {}, Err(_) => return 1 };
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut i = 0;
  while i < n {
    ck = ck + (z[i].toBits() as i64);
    i += 1;
  }
  println("ck=\${ck}");
  0
}
`;
}

/** The encode driver (f32 -> narrow), the census encodeRow's shape; the
 * checksum sums the narrow patterns (bits for the 16-bit rows, bytes
 * for the f8 rows). */
function encodeDriver({ encInto, into, narrowTy, narrowZero, bits }) {
  const ckLine = bits ? `ck = ck + (z[i].toBits() as i64);` : `ck = ck + (z[i] as i64);`;
  return `import "kernels/convert";

fn main() -> i32 {
  let n = \${n};
  let src: Array[f32] = Array.new(n, 1.25);
  let mut z: Array[${narrowTy}] = Array.new(n, ${narrowZero});
  let srcw = src[0..n];
  let mut zw = z[0..n];
  let mut r = 0;
  while r < \${reps} {
    match convert.${into}(zw, srcw) { Ok(_) => {}, Err(_) => return 1 };
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut i = 0;
  while i < n {
    ${ckLine}
    i += 1;
  }
  println("ck=\${ck}");
  0
}
`;
}

/** The f32 copy reference (vectorf32.copyInto), the storage-conversion
 * floor's own baseline kernel. */
// The census's own copy reference: the LAST copy row in table order is
// the allocating `vectorf32.copy` (the allocating row follows the Into
// row in the vector family table), whose kernels arm IS the recorded
// baseline `kernels/vectorf32@f32@n=<n>` — one fresh Array per pass plus
// the copy, the vector families' own law.
const COPY_DRIVER = `import "kernels/vectorf32";

fn main() -> i32 {
  let n = \${n};
  let a: Array[f32] = Array.new(n, 1.25);
  let mut z: Array[f32] = Array.new(n, 0.0);
  let mut r = 0;
  while r < \${reps} {
    z = vectorf32.copy(a);
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut i = 0;
  while i < n {
    ck = ck + (z[i].toBits() as i64);
    i += 1;
  }
  println("ck=\${ck}");
  0
}
`;

/** The concrete mixed gemm drivers, the census mixedGemmRow's exact
 * shape per narrow storage. */
function mixedFloatDriver({ into, enc, ty, zero, bits }) {
  const ckLine = bits ? `ck = ck + (z[o].toBits() as i64);` : `ck = ck + (z[o] as i64);`;
  return `import "kernels/mixed";
import "kernels/convert";

fn main() -> i32 {
  let m = \${m};
  let k = \${k};
  let n = \${n};
  let a32: Array[f32] = Array.new(m * k, 1.25);
  let b32: Array[f32] = Array.new(k * n, 0.5);
  let mut aH: Array[${ty}] = Array.new(m * k, ${zero});
  let mut bH: Array[${ty}] = Array.new(k * n, ${zero});
  let mut ei = 0;
  while ei < m * k {
    aH[ei] = ${enc.replaceAll("%X", "a32[ei]")};
    ei += 1;
  }
  ei = 0;
  while ei < k * n {
    bH[ei] = ${enc.replaceAll("%X", "b32[ei]")};
    ei += 1;
  }
  let mut z: Array[${ty}] = Array.new(m * n, ${zero});
  let aw = aH[0..m * k];
  let bw = bH[0..k * n];
  let mut zw = z[0..m * n];
  let mut r = 0;
  while r < \${reps} {
    match mixed.${into}(zw, aw, bw, m, n, k, k, n, n, 0, 0) { Ok(_) => {}, Err(_) => return 1 };
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut o = 0;
  while o < m * n {
    ${ckLine}
    o += 1;
  }
  println("ck=\${ck}");
  0
}
`;
}

/** The integer mixed gemm driver (i8 packed bytes / i16 packed LE), the
 * census's own fills (a 1/3, b 5) and checksum. */
function mixedIntDriver({ into, bytes }) {
  const initA =
    bytes === 2
      ? `let mut aH: Array[byte] = Array.new(m * k * 2, 0byte);
  let mut ei = 0;
  while ei < m * k {
    aH.storeI16(ei * 2, 3 as i16);
    ei += 1;
  }`
      : `let aH: Array[byte] = Array.new(m * k, 1byte);`;
  const initB =
    bytes === 2
      ? `let mut bH: Array[byte] = Array.new(k * n * 2, 0byte);
  let mut bi = 0;
  while bi < k * n {
    bH.storeI16(bi * 2, 5 as i16);
    bi += 1;
  }`
      : `let bH: Array[byte] = Array.new(k * n, 5byte);`;
  const w = bytes === 2 ? 2 : 1;
  return `import "kernels/mixed";

fn main() -> i32 {
  let m = \${m};
  let k = \${k};
  let n = \${n};
  ${initA}
  ${initB}
  let mut z: Array[byte] = Array.new(m * n * ${w}, 0byte);
  let aw = aH[0..m * k * ${w}];
  let bw = bH[0..k * n * ${w}];
  let mut zw = z[0..m * n * ${w}];
  let mut r = 0;
  while r < \${reps} {
    match mixed.${into}(zw, aw, bw, m, n, k, k, n, n, 0, 0) { Ok(_) => {}, Err(_) => return 1 };
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut o = 0;
  while o < m * n {
    ck = ck + ${bytes === 2 ? `(z.loadI16(o * 2) as i64)` : `(z[o] as i64)`};
    o += 1;
  }
  println("ck=\${ck}");
  0
}
`;
}

/** The f32 gemm baseline driver (kernels.gemm.matmulIntoF32). */
const F32GEMM_DRIVER = `import "kernels/gemm";

fn main() -> i32 {
  let m = \${m};
  let k = \${k};
  let n = \${n};
  let a: Array[f32] = Array.new(m * k, 1.25);
  let b: Array[f32] = Array.new(k * n, 0.5);
  let mut z: Array[f32] = Array.new(m * n, 0.0);
  let mut r = 0;
  while r < \${reps} {
    match gemm.matmulIntoF32(z, a, b, m, k, n) { Ok(_) => {}, Err(_) => return 1 };
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut o = 0;
  while o < m * n {
    ck = ck + (z[o].toBits() as i64);
    o += 1;
  }
  println("ck=\${ck}");
  0
}
`;

/** The ndarray public matmul driver, the census denseMatmulRow's exact
 * shape (array.from builds, numeric.matmul, the cellsOf checksum). */
const ND_MATMUL_DRIVER = `import "ndarray/numeric";
import "ndarray/array";

fn main() -> i32 {
  let m = \${m};
  let k = \${k};
  let n = \${n};
  let sa: Array[i32] = [m, k];
  let sb: Array[i32] = [k, n];
  let dataA: Array[f32] = Array.new(m * k, 1.25);
  let dataB: Array[f32] = Array.new(k * n, 0.5);
  let a = match array.from[f32](dataA, sa) { Ok(m2) => m2, Err(_) => return 1 };
  let b = match array.from[f32](dataB, sb) { Ok(m2) => m2, Err(_) => return 1 };
  let mut zdata: Array[f32] = Array.new(1, 0.0);
  let mut r = 0;
  while r < \${reps} {
    let z = match numeric.matmul(a, b) { Ok(m2) => m2, Err(_) => return 1 };
    zdata = match array.cellsOf(z) { Ok(cs) => cs, Err(_) => return 1 };
    r += 1;
  }
  let mut ck: i64 = 0;
  let mut cki = 0;
  let cells = m * n;
  while cki < cells {
    ck = ck + (zdata[cki].toBits() as i64);
    cki += 1;
  }
  println("ck=\${ck}");
  0
}
`;

// -------------------------------------------------------------- faces --

const NARROW = {
  f16: { ty: "f16", zero: "f16.fromF32(0.0)", bits: true, encInto: "f32ToF16Into" },
  bf16: { ty: "bf16", zero: "bf16.fromF32(0.0)", bits: true, encInto: "f32ToBf16Into" },
  f8e4m3: { ty: "byte", zero: "0byte", bits: false, encInto: "f32ToF8e4m3Into" },
  f8e5m2: { ty: "byte", zero: "0byte", bits: false, encInto: "f32ToF8e5m2Into" },
};

function convertFace(narrow, op, into, n, reps) {
  const spec = NARROW[narrow];
  const decode = op.endsWith("ToF32");
  const source = decode
    ? decodeDriver({ encInto: spec.encInto, into, narrowTy: spec.ty, narrowZero: spec.zero })
    : encodeDriver({ encInto: spec.encInto, into, narrowTy: spec.ty, narrowZero: spec.zero, bits: spec.bits });
  return {
    name: `convert.${op}`,
    arms: {
      before: { source, side: "before" },
      after: { source, side: "after" },
    },
    cfg: { n, reps },
    ratio: "copy",
  };
}

// One single-arm face: the copy reference rides its own checksum group
// (its output is the copy's own array, not the row's).
function copyFace(n, reps) {
  return {
    name: "copyref.f32",
    arms: { after: { source: COPY_DRIVER, side: "after" } },
    cfg: { n, reps },
  };
}

function mixedFace(name, source, n, reps, baseline) {
  return {
    name,
    arms: {
      before: { source, side: "before" },
      after: { source, side: "after" },
      f32gemm: { source: F32GEMM_DRIVER, side: "after", group: "f32" },
    },
    cfg: { m: n, k: n, n, reps },
    ...(baseline ? { baselineArm: baseline } : {}),
  };
}

const FACES = {
  convert: [
    copyFace(4096, 400),
    convertFace("f16", "f16ToF32", "f16ToF32Into", 4096, 400),
    convertFace("f16", "f32ToF16", "f32ToF16Into", 4096, 400),
    convertFace("bf16", "bf16ToF32", "bf16ToF32Into", 4096, 400),
    convertFace("bf16", "f32ToBf16", "f32ToBf16Into", 4096, 400),
    convertFace("f8e4m3", "f8e4m3ToF32", "f8e4m3ToF32Into", 4096, 400),
    convertFace("f8e4m3", "f32ToF8e4m3", "f32ToF8e4m3Into", 4096, 400),
    convertFace("f8e5m2", "f8e5m2ToF32", "f8e5m2ToF32Into", 4096, 400),
    convertFace("f8e5m2", "f32ToF8e5m2", "f32ToF8e5m2Into", 4096, 400),
  ],
  mixed: [
    mixedFace("mixed.gemmF16", mixedFloatDriver({ into: "gemmF16Into", enc: "f16.fromF32(%X)", ty: "f16", zero: "f16.fromF32(0.0)", bits: true }), 64, 8),
    mixedFace("mixed.gemmBf16", mixedFloatDriver({ into: "gemmBf16Into", enc: "bf16.fromF32(%X)", ty: "bf16", zero: "bf16.fromF32(0.0)", bits: true }), 64, 8),
    mixedFace("mixed.gemmF8e4m3", mixedFloatDriver({ into: "gemmF8e4m3Into", enc: "convert.encodeF8e4m3(%X)", ty: "byte", zero: "0byte", bits: false }), 64, 8),
    mixedFace("mixed.gemmF8e5m2", mixedFloatDriver({ into: "gemmF8e5m2Into", enc: "convert.encodeF8e5m2(%X)", ty: "byte", zero: "0byte", bits: false }), 64, 8),
    mixedFace("mixed.gemmI8", mixedIntDriver({ into: "gemmI8Into", bytes: 1 }), 64, 8),
    mixedFace("mixed.gemmI16", mixedIntDriver({ into: "gemmI16Into", bytes: 2 }), 64, 8),
  ],
  ndarray: [mixedFace("ndarray.matmulF32", ND_MATMUL_DRIVER, 64, 8)],
  f32gemm: [mixedFace("f32gemm", F32GEMM_DRIVER, 64, 8)],
};

const argv = process.argv.slice(2);
const VALUED_FLAGS = new Set(["--rev", "--rounds", "--out"]);
const faceNames = [];
let rounds = 5;
let outPath;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (VALUED_FLAGS.has(a)) {
    if (a === "--rounds") rounds = Number(argv[i + 1]);
    if (a === "--out") outPath = argv[i + 1];
    i += 1;
    continue;
  }
  if (a.startsWith("--")) continue;
  faceNames.push(a);
}
if (faceNames.length === 0) faceNames.push("convert");

for (const name of faceNames) {
  if (!FACES[name]) {
    console.error(`unknown face ${name}; known: ${Object.keys(FACES).join(", ")}`);
    process.exit(2);
  }
}

const results = [];
for (const faceName of faceNames) {
for (const face of FACES[faceName]) {
  for (const arm of Object.values(face.arms)) {
    arm.source = fill(face.cfg, arm.source);
  }
  const t = await takeFace(face, rounds);
  results.push({ face: face.name, cfg: face.cfg, groups: t.groups, minMs: t.minMs, rounds: t.rounds });
  const load = Math.max(...t.rounds.map((r) => r.cal));
  console.log(`\n== ${face.name} ${JSON.stringify(face.cfg)} ck=${JSON.stringify(t.groups)} maxCal=${load}`);
  for (const [n, ms] of Object.entries(t.minMs)) console.log(`   ${n.padEnd(10)} ${ms.toFixed(4)} ms`);
  if (faceName === "convert" && results.length && results[0].face === "copyref.f32" && results[0].minMs.after !== undefined) {
    const copyMs = results[0].minMs.after;
    console.log(
      `   storageConversion before: ${(t.minMs.before / copyMs).toFixed(4)}x  after: ${(t.minMs.after / copyMs).toFixed(4)}x   (copy ${copyMs.toFixed(4)} ms)`,
    );
  }
  if (t.minMs.f32gemm !== undefined) {
    console.log(
      `   mixedFraction before: ${(t.minMs.before / t.minMs.f32gemm).toFixed(4)}x  after: ${(t.minMs.after / t.minMs.f32gemm).toFixed(4)}x   (f32gemm ${t.minMs.f32gemm.toFixed(4)} ms)`,
    );
  }
}
}

if (outPath !== undefined) {
  const dest = outPath;
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(
    dest,
    JSON.stringify(
      {
        schema: "rho-floors-ab/1",
        record: "perf-floors-2027-01-01.json",
        date: new Date().toISOString().slice(0, 10),
        rev: revUsed(),
        results,
      },
      null,
      1,
    ),
  );
  console.log(`\nwrote ${dest}`);
}

function revUsed() {
  return revArgCached;
}
