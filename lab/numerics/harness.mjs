/**
 * The unified harness's measurement core: compile + instantiate rho arms,
 * run the JS TypedArray arms, run the Rust-to-wasm reference arms, take
 * the calibrated interleaved min-of-rounds readings on V8 and the clocked
 * spawn rounds under wasmtime, and hold the exactness and leak laws
 * before any timing.
 *
 * The counting basis (the one the kernels and ndarray records pinned):
 * one timed run = one main() call = the fixed fill + `reps` passes + one
 * checksum line, spelled identically on every side; the checksum is the
 * 64-bit wrapping sum of the raw element bit patterns of the LAST pass's
 * output, so every arm answers the same integer regardless of its rep
 * count. Arms are interleaved in one Node process (V8) or back to back
 * per clocked round (wasmtime) so both sides sample the same load
 * window; the JS arm rides the same rounds as the rho arms on the V8
 * leg — the parity ratios come from one process and one round set, never
 * from separately timed runs.
 */

import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { CALIBRATION_BURST_FACTOR } from "./schema.mjs";

const LAB = fileURLToPath(new URL("../", import.meta.url));
export const REPO = resolve(LAB, "..");

const compilerMod = await import(
  new URL("../../packages/compiler/dist/src/index.js", import.meta.url).href
);
const compiler = compilerMod;
const { diskResolver } = await import(
  new URL("../../tools/import-resolver.mjs", import.meta.url).href
);
const { repoDependencyTable } = await import(
  new URL("../../tools/package-catalog.mjs", import.meta.url).href
);
const { calibrationReading } = await import(
  new URL("../../packages/compiler/dist/src/calibration.js", import.meta.url).href
);

export { compiler, calibrationReading };

/** The dependency scope every repo-side driver compiles with: the repo's
 * own package table over the disk resolver (the CLI itself reads the same
 * declarations from rho.toml). */
const SCOPES = [{ dir: join(REPO, "tools"), dependencies: repoDependencyTable() }];
const RESOLVE = diskResolver();
/** The scope/resolver pair, exported for the A/B runners that compile with
 * their own compile options (the switch-state runners pass top-level
 * ProjectOptions the shared compileDriver has no parameter for). */
export const repoScopes = SCOPES;
export const repoResolve = RESOLVE;

/** The features=[] build: the SIMD-off baseline every scalar arm and
 * parity arm compiles with (the packages answer with their
 * `#[cfg(not(simd))]` scalar arms). */
export const OFF_BUILD = { features: [] };

/** Compile a rho driver source into wasm bytes. `build` rides through to
 * CompileOptions (the features=[] baseline is `{ features: [] }`). The
 * optimization level is a TOP-LEVEL ProjectOptions field in the compiler
 * (`opt`, beside `build` — see ProjectOptions), so a build that carries
 * `opt` hoists it: the scalar-regression plant spells `{ opt: "none" }`
 * in its arm build and the level must actually ride, not sit unread in
 * the EmitOptions bag. */
export function compileDriver(source, name, build) {
  const project = compiler.compileProject(source, {
    path: `/numerics/${name}.rho`,
    scopes: SCOPES,
    resolve: RESOLVE,
    ...(build !== undefined && build.opt !== undefined ? { opt: build.opt } : {}),
    ...(build !== undefined ? { build } : {}),
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics
        .map((d) => `${d.code}: ${d.message}`)
        .join("; ")}`,
    );
  }
  return project.result.wasm;
}

/** One instance PER ARM, held across every timed call (a fresh instance
 * per run measures tier-1 alone — the counting basis the kernels records
 * pinned). The stdout sink accumulates every main() call's line; the
 * checksum law reads the LAST line. */
export async function instantiateArmV8(wasm) {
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

/** A Rust reference module held on the V8 leg: instantiate the
 * wasm32-unknown-unknown build (import-free) in-process and wall its
 * export call. The export answers the checksum as an i64 BigInt; the
 * module was built with the same fill as the rho drivers so the integer
 * must match. */
export async function instantiateRustV8(wasm, exportName) {
  const { instance } = await WebAssembly.instantiate(wasm, {});
  const fn = instance.exports[exportName];
  if (typeof fn !== "function") {
    throw new Error(`the Rust reference module does not export ${exportName}`);
  }
  const run = () => {
    const t0 = performance.now();
    const ck = fn();
    const ms = performance.now() - t0;
    return { ms, ck: BigInt.asIntN(64, ck).toString() };
  };
  return { run };
}

export function detectWasmtime() {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8", timeout: 15000 });
  if (probe.error || probe.status !== 0) return null;
  return (probe.stdout.trim() || "wasmtime").split("\n")[0];
}

/** One wasmtime measurement of a clocked module: spawn, run main once,
 * return the module's OWN ms reading (printed as `ms=<f64> ck=<i64>`
 * ahead of the checksum by the module itself) — the measurement is the
 * run, the process spawn never enters it. `argv` is the full invocation
 * (e.g. ["wasmtime", "run"]). */
export function runClockedWasmtime(argv, wasmBytes, slug) {
  const dir = mkdtempSync(join(tmpdir(), "numerics-"));
  // The slug rides the config name (row ids carry slashes); the file
  // name stays flat and filesystem-safe.
  const path = join(dir, `${slug.replace(/[^a-zA-Z0-9._-]+/g, "-")}.wasm`);
  try {
    writeFileSync(path, wasmBytes);
    // The argv's "<module>" placeholder (the Rust reference's clocked
    // exports spell their invocation with the module last) becomes the
    // real path; an argv without it appends the path.
    const full = argv.includes("<module>")
      ? argv.map((a) => (a === "<module>" ? path : a))
      : [...argv, path];
    const proc = spawnSync(full[0], [...full.slice(1)], {
      encoding: "utf8",
      timeout: 600000,
    });
    if (proc.error) throw new Error(`wasmtime failed to spawn: ${proc.error.message}`);
    if (proc.status !== 0) {
      throw new Error(
        `wasmtime exited with ${proc.status}: ${(proc.stderr ?? "").trim().slice(0, 400)}`,
      );
    }
    const firstLine = (proc.stdout ?? "").trim().split("\n")[0] ?? "";
    const m = /^ms=([0-9.eE+-]+) ck=(-?\d+)$/.exec(firstLine);
    if (!m) {
      throw new Error(
        `the clocked line was not 'ms=<f64> ck=<i64>': ${JSON.stringify(firstLine)}`,
      );
    }
    return { ms: Number(m[1]), ck: m[2] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A clocked rho driver (the wasmtime spelling): the module reads the
 * WASI preview1 monotonic clock through the core/raw seam around its rep
 * loop and prints `ms=<delta> ck=<i64>`. `helper` carries top-level
 * helper functions (rows with their own algorithm bodies spell them
 * here). */
export function clockedDriverSource({ imports, helper, init, passBody, sumLines }) {
  const lines = [];
  if (helper) lines.push(helper, "");
  for (const i of imports ?? []) lines.push(i);
  if ((imports ?? []).length) lines.push("");
  lines.push(`extern "wasi_snapshot_preview1" fn clock_time_get(clock_id: i32, precision: i64, time_ptr: i32) -> i32;`);
  lines.push(`import "core/raw";`, "");
  lines.push(`fn wasiMonotonicNsInto(mut ts: Bytes) -> i64 {`);
  lines.push(`  let err = clock_time_get(1, 1, raw.bytesPtr(ts));`);
  lines.push(`  if err != 0 {`);
  lines.push(`    return 0;`);
  lines.push(`  }`);
  lines.push(`  (raw.load32(raw.bytesPtr(ts) + 4) as i64) * 1024 * 1024 * 4096 + ((raw.load32(raw.bytesPtr(ts)) as i64) & 4294967295)`);
  lines.push(`}`, "");
  lines.push(`fn main() -> i32 {`);
  for (const l of init ?? []) lines.push(`  ${l}`);
  lines.push(`  let mut ts = Bytes.new(16);`);
  lines.push(`  let t0 = wasiMonotonicNsInto(ts);`);
  lines.push(`  let mut r = 0;`);
  lines.push(`  while r < \${reps} {`);
  for (const l of passBody) lines.push(`    ${l}`);
  lines.push(`    r += 1;`);
  lines.push(`  }`);
  lines.push(`  let t1 = wasiMonotonicNsInto(ts);`);
  lines.push(`  let ms = (t1 - t0) as f64 / 1000000.0;`);
  lines.push(`  let mut ck: i64 = 0;`);
  for (const l of sumLines ?? []) lines.push(`  ${l}`);
  lines.push(`  println("ms=\${ms} ck=\${ck}");`);
  lines.push(`  0`);
  lines.push(`}`, "");
  return lines.join("\n");
}

/** A plain (V8-leg) rho driver: same body, main() is the timed call and
 * prints `ck=<i64>` only. */
export function plainDriverSource({ imports, helper, init, passBody, sumLines }) {
  const lines = [];
  if (helper) lines.push(helper, "");
  for (const i of imports ?? []) lines.push(i);
  if ((imports ?? []).length) lines.push("");
  lines.push(`fn main() -> i32 {`);
  for (const l of init ?? []) lines.push(`  ${l}`);
  lines.push(`  let mut r = 0;`);
  lines.push(`  while r < \${reps} {`);
  for (const l of passBody) lines.push(`    ${l}`);
  lines.push(`    r += 1;`);
  lines.push(`  }`);
  lines.push(`  let mut ck: i64 = 0;`);
  for (const l of sumLines ?? []) lines.push(`  ${l}`);
  lines.push(`  println("ck=\${ck}");`);
  lines.push(`  0`);
  lines.push(`}`, "");
  return lines.join("\n");
}

/**
 * The V8 leg of one config: compile the given arms, hold the exactness
 * and leak laws, then take min-of-rounds over ALL arms — the rho arms
 * and the JS arms ride the same rounds, so the parity ratios come from
 * one process and one round set.
 *
 * `arms` maps arm name -> one of
 *   { rho: { source, build } }             — a rho driver (reps from config)
 *   { js: (reps) => ({ ck, ms }) }         — a JS arm, ck-checked against
 *                                            the rho line before timing
 * Returns { checksum, minMs, rounds, healthyRounds, attempts,
 * calibrationRatios }.
 */
export async function takeV8(config, arms, { warmups = 3, rounds = 3, settleMs = 150 } = {}) {
  const runFns = {};
  let checksum = null;
  for (const [name, arm] of Object.entries(arms)) {
    if (arm.js !== undefined) continue;
    const inst = await instantiateArmV8(
      compileDriver(fillReps(arm.rho.source, config), `${config.name}-${name}`, arm.rho.build),
    );
    inst.run();
    const line = inst.lastLine();
    if (checksum === null) checksum = line;
    if (line !== checksum) {
      throw new Error(
        `${config.name}/${name}: the rho arms disagree — ${JSON.stringify(line)} vs ${JSON.stringify(checksum)} (a divergence is a bug, not a rounding story)`,
      );
    }
    const live = inst.liveObjects();
    if (live !== 0) throw new Error(`${config.name}/${name}: ${live} live objects after the run`);
    runFns[name] = inst.run;
  }

  // The JS arms: the same integer law against the rho line, then they
  // ride the same rounds (their per-call reps are the config's).
  for (const [name, arm] of Object.entries(arms)) {
    if (arm.js === undefined) continue;
    const first = arm.js(config.reps);
    if (first.ck !== parseCk(checksum)) {
      throw new Error(
        `${config.name}/${name}: the JS arm disagrees with the rho arms — ${first.ck} vs ${checksum}`,
      );
    }
    runFns[name] = () => arm.js(config.reps).ms;
  }

  for (const f of Object.values(runFns)) {
    for (let w = 0; w < warmups; w++) f();
  }
  // A short settle: V8's wasm tier-up compiles on a background thread,
  // and a machine carrying sibling lanes starves it — the rounds' min-of
  // only helps if one round ran tiered.
  await new Promise((r) => setTimeout(r, settleMs));

  const names = Object.keys(runFns);
  const mins = Object.fromEntries(names.map((n) => [n, Infinity]));
  const roundRows = [];
  const calibrationRatios = [];
  let healthy = 0;
  let attempts = 0;
  while (healthy < rounds && attempts < rounds * 4) {
    attempts += 1;
    const cal = calibrationReading();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    calibrationRatios.push({
      ratio: Number(cal.ratio.toFixed(3)),
      verdict: poisoned ? "poisoned" : "healthy",
      counted: !poisoned,
    });
    const rot = attempts % names.length;
    const rotated = [...names.slice(rot), ...names.slice(0, rot)];
    const ms = {};
    for (const n of rotated) ms[n] = runFns[n]();
    healthy += poisoned ? 0 : 1;
    for (const n of names) mins[n] = Math.min(mins[n], ms[n]);
    roundRows.push({ ms, cal: Number(cal.ratio.toFixed(3)), counted: !poisoned });
  }
  if (healthy < rounds) {
    console.warn(
      `${config.name}: only ${healthy} of ${rounds} wanted rounds read a healthy calibration in ${attempts} attempts — every round's samples still ride the min, and the per-round calibrations beside them name the load`,
    );
  }
  return {
    checksum,
    minMs: Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, Number(v.toFixed(4))])),
    rounds: roundRows,
    healthyRounds: healthy,
    attempts,
    calibrationRatios,
  };
}

/** `ck=<i64>` reader for the plain drivers' line. */
export function parseCk(line) {
  const m = /^ck=(-?\d+)$/.exec(line.trim());
  if (!m) throw new Error(`the driver line was not 'ck=<i64>': ${JSON.stringify(line)}`);
  return m[1];
}

/**
 * The wasmtime leg of one config: the arms arrive PREPARED (wasm bytes
 * at the wasmtime rep count, clocked spelling), the same round structure
 * runs over clocked spawns, min-of-rounds, and the checksum law compares
 * the clocked integers across arms (and the caller compares them against
 * the V8 leg's line — the cross-engine bit law).
 *
 * `prepared` maps arm name -> { wasm: bytes, argv?: full invocation }
 * (an arm's own argv — the Rust reference's clocked exports ride
 * `--invoke <export> <args...>`). Returns { checksum, minMs, rounds }.
 */
export async function takeWasmtime(config, prepared, { rounds = 2, argv = ["wasmtime", "run"] } = {}) {
  const names = Object.keys(prepared);
  const mins = Object.fromEntries(names.map((n) => [n, Infinity]));
  const roundRows = [];
  let checksum = null;
  for (let round = 0; round < rounds; round++) {
    const rot = round % names.length;
    const rotated = [...names.slice(rot), ...names.slice(0, rot)];
    const ms = {};
    for (const n of rotated) {
      const arm = prepared[n];
      const armArgv = (arm.argv ?? argv).map((a) => (a === "<module>" ? "<module>" : a));
      const out = runClockedWasmtime(armArgv, arm.wasm, `${config.name}-${n}`);
      ms[n] = out.ms;
      if (checksum === null) checksum = `ck=${out.ck}`;
      if (`ck=${out.ck}` !== checksum) {
        throw new Error(
          `${config.name}/${n}: the clocked arms disagree — ck=${out.ck} vs ${checksum}`,
        );
      }
      mins[n] = Math.min(mins[n], out.ms);
    }
    roundRows.push({ ms, counted: true });
  }
  return {
    checksum,
    minMs: Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, Number(v.toFixed(3))])),
    rounds: roundRows,
  };
}

/** Ensure a directory exists (the records' output dir). */
export function ensureDir(p) {
  mkdirSync(p, { recursive: true });
  return p;
}

function fillReps(source, config) {
  // Substitute the config's own keys only; the rho interpolation tokens
  // (${ck}, ${ms}, ...) stay for the language's runtime interpolation.
  return source.replace(/\$\{(\w+)\}/g, (whole, key) => {
    const v = config[key];
    return v === undefined ? whole : String(v);
  });
}

/** The rho driver sources and arms for one row config. `plant` names a
 * planted arm substitution for the gate's self-test:
 *   "scalar-for-accelerated" — the accelerated arm compiles at
 *     features:[] (the scalar arm answers in its place),
 *   "accelerated-for-scalar" — the SIMD-off twin compiles at the default
 *     build (the accelerated arm answers in its place),
 *   "scalar-regression" — every rho arm compiles at opt "none" (a
 *     planted scalar regression; the parity floor reds). */
export function armSources(row, shape, plant) {
  const lib = plainDriverSource({
    imports: row.driver.imports,
    helper: row.driver.helper,
    init: row.driver.init,
    passBody: row.driver.libPass(shape),
    sumLines: row.driver.sum(shape),
  });
  const plain = plainDriverSource({
    imports: row.driver.imports,
    helper: row.driver.helper,
    init: row.driver.init,
    passBody: row.driver.plainPass(shape),
    sumLines: row.driver.sum(shape),
  });
  const libBuild =
    plant === "scalar-for-accelerated" ? { features: [] } : plant === "scalar-regression" ? { opt: "none" } : undefined;
  const scalarBuild = plant === "accelerated-for-scalar" ? undefined : plant === "scalar-regression" ? { opt: "none" } : { features: [] };
  const plainBuild = plant === "scalar-regression" ? { opt: "none" } : undefined;
  return {
    libSource: lib,
    plainSource: plain,
    kernelsArm: { rho: { source: lib, build: libBuild } },
    scalarArm: { rho: { source: lib, build: scalarBuild } },
    plainArm: { rho: { source: plain, build: plainBuild } },
  };
}

