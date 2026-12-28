/**
 * The ndarray generic surface's whole-program driver: one compile, then
 * 5 warm-ups and 30 timed reps where every rep instantiates a FRESH
 * instance and runs the whole-program leg once — 256x256 addInto, a
 * 128x128 matmul, a 65536-cell sum and a 20000-element sort — with the
 * per-rep leak check (`__rho_live_objects()` reads 0) before the wall
 * counts. Writes the dated record the walls ledger's
 * `ndarray-generic-2026-12-28` row names: best and median rep walls
 * beside the load average, the method and the legs spelled in the
 * record. Run under the memory-bounded runner:
 *
 *     python3 tools/memwatch.py run -- node lab/try/ndbench-run.mjs
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { performance } from "node:perf_hooks";

const LAB = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(LAB, "..");
const OUT = process.argv[2] ?? join(LAB, "results", "ndarray-generic-2026-12-28.json");

const { compileProject, instantiateRho } = await import(
  new URL("../../packages/compiler/dist/src/index.js", import.meta.url).href
);
const { diskResolver } = await import(
  new URL("../../tools/import-resolver.mjs", import.meta.url).href
);
const { repoDependencyTable } = await import(
  new URL("../../tools/package-catalog.mjs", import.meta.url).href
);

// The whole-program leg: the generic surface's everyday spell — build
// two dense f64 arrays, add them in place into a third, matmul two
// 128x128s, reduce a flat 65536 to its sum, sort 20000 values — one
// main() call, every step through the public numeric surface.
const PROGRAM = `import "ndarray/array";
import "ndarray/numeric";

fn lcgFill(count: i32, modulus: i32) -> Array[f64] {
  let mut data: Array[f64] = Array.new(count, 0.0);
  let mut st: i32 = 42;
  let mut i = 0;
  while i < count {
    st = st * 1103515245 + 12345;
    data[i] = (st & 2147483647) as f64 / modulus as f64;
    i += 1;
  }
  return data;
}

fn main() -> i32 {
  let a = match array.fromElements[f64](lcgFill(65536, 97), [256, 256]) {
    Ok(x) => x,
    Err(_) => return 1,
  };
  let b = match array.fromElements[f64](lcgFill(65536, 89), [256, 256]) {
    Ok(x) => x,
    Err(_) => return 2,
  };
  let mut c = match array.zeros[f64]([256, 256]) {
    Ok(x) => x,
    Err(_) => return 3,
  };
  match numeric.addInto(c, a, b) {
    Ok(_) => {},
    Err(_) => return 4,
  }
  let m = match array.fromElements[f64](lcgFill(16384, 101), [128, 128]) {
    Ok(x) => x,
    Err(_) => return 5,
  };
  let n = match array.fromElements[f64](lcgFill(16384, 103), [128, 128]) {
    Ok(x) => x,
    Err(_) => return 6,
  };
  match numeric.matmul(m, n) {
    Ok(_) => {},
    Err(_) => return 7,
  }
  let v = match array.fromElements[f64](lcgFill(65536, 107), [65536]) {
    Ok(x) => x,
    Err(_) => return 8,
  };
  match numeric.sum(v) {
    Ok(_) => {},
    Err(_) => return 9,
  }
  let s = match array.fromElements[f64](lcgFill(20000, 65521), [20000]) {
    Ok(x) => x,
    Err(_) => return 10,
  };
  match numeric.sort(s) {
    Ok(_) => {},
    Err(_) => return 11,
  }
  0
}
`;

const scopes = [{ dir: join(REPO, "tools"), dependencies: repoDependencyTable() }];
const resolveImp = diskResolver();

const t0 = performance.now();
const project = compileProject(PROGRAM, {
  path: "lab/try/ndbench-whole-program.rho",
  scopes,
  resolve: resolveImp,
});
const compileMs = performance.now() - t0;
if (!project.result.ok) {
  console.error(
    "the whole-program leg failed to compile: " +
      project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; "),
  );
  process.exit(1);
}
const wasm = project.result.wasm;

async function oneRun() {
  const instance = await instantiateRho(wasm.slice());
  const t = performance.now();
  const status = instance.exports.main();
  const ms = performance.now() - t;
  const live = instance.exports.__rho_live_objects();
  if (status !== 0) throw new Error(`the leg answered ${status}`);
  if (live !== 0) throw new Error(`the leg leaked ${live} live objects`);
  return ms;
}

const WARMUPS = 5;
const REPS = 30;
for (let i = 0; i < WARMUPS; i++) await oneRun();
const walls = [];
for (let i = 0; i < REPS; i++) walls.push(await oneRun());
walls.sort((a, b) => a - b);
const best = walls[0];
const median = walls[Math.floor(walls.length / 2)];

const record = {
  record:
    "the ndarray generic surface's whole-program leg (256x256 addInto + 128 matmul + sum + 20000 sort) at its best/median wall; the compile wall recorded beside; one compile, fresh instance per rep, the per-rep leak check riding every rep",
  takenAt: new Date().toISOString(),
  machine: `${os.platform()} ${os.arch()}`,
  method:
    "node driver over the real pipeline: one compileProject, 5 warmups + 30 timed reps, each rep a fresh instantiateRho; per-rep leak check via __rho_live_objects",
  calibration: {
    loadavg1: os.loadavg()[0],
    note: "run under tools/memwatch.py run; the load average recorded beside the walls",
  },
  ndarray: {
    whole_program_best_ms: Number(best.toFixed(3)),
    whole_program_median_ms: Number(median.toFixed(3)),
    compile_ms: Number(compileMs.toFixed(1)),
    legs: "addInto 256x256 f64, matmul 128x128 f64, sum 65536, sort 20000",
  },
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(record, null, 2) + "\n");
console.log(`wrote ${OUT}`);
console.log(`best ${record.ndarray.whole_program_best_ms} ms, median ${record.ndarray.whole_program_median_ms} ms, compile ${record.ndarray.compile_ms} ms`);
