#!/usr/bin/env node
/**
 * The ndarray sort family A/B (lab/results/sortfamily-ab.json) — the four
 * O(n^2) insertion-sort sites' cure (packages/rho-libs/ndarray/src/
 * numeric.rho's sortedValues, argsort, sortedAxisValues, argsortAxis) to
 * the stable bottom-up merge with the 24-wide primed runs.
 *
 * There is no compiler flag behind this lever, so both sides ride ONE
 * compiler build (this tree's packages/compiler dist) over TWO library
 * trees: the OLD side compiles the probe against the base checkout's
 * numeric.rho (master at the lane's base commit, its git HEAD recorded
 * into the record), the NEW side against this tree's cure. The probe
 * program — the fill, the ops, the checksum — is byte-identical for both
 * sides; the library sources are the only variable.
 *
 * Rows: the flat sort and argsort over f64 and i32 at 1000, 20500 and
 * 100000 cells (the sizes the perf survey named), plus the 2-axis
 * strided row — a 250x200 f64 array flipped along axis 0 (a negative-
 * stride view) whose sortAxis and argsortAxis windows walk the view's
 * own strides. One timed run = one main() call = the fill plus `reps`
 * calls of the row's op; a 64-cell stride sample of each answer folds
 * into the checksum, so any answer disagreement between the sides reds
 * the row's identity instead of passing as a fast wrong answer.
 *
 * Protocol: 3 warm-ups, 7 interleaved rounds — per round every row runs
 * old then new, so both sides sample the same load window — min across
 * rounds per side, the row's ratio new_min/old_min the reading (< 1 the
 * cure is faster). Every run's stdout must match its opposite side byte
 * for byte, and every side's instantiation must answer
 * __rho_live_objects() == 0 after main (the suite's leak law).
 *
 * Run: pnpm build && python3 tools/memwatch.py run --process-mib 4096
 * --tree-mib 8192 --timeout 900 -- node lab/sortfamily-ab.mjs
 */

import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import osMod from "node:os";
import { tmpdir } from "node:os";
import { parseArgs } from "node:util";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "../tools/import-resolver.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const NEW_REPO = resolve(here, "..");
const DEFAULT_OLD_REPO = resolve(here, "..", "..", "..");
const { values } = parseArgs({
  options: {
    rounds: { type: "string", default: "7" },
    oldrepo: { type: "string", default: DEFAULT_OLD_REPO },
    base: { type: "string", default: "daa330626" },
    out: { type: "string", default: "lab/results/sortfamily-ab.json" },
  },
});
const rounds = Number(values.rounds);
const OLD_REPO = resolve(values.oldrepo);

/** The dependency table the probe compiles against: one library tree. */
function tableFor(repo) {
  return [
    { name: "std", root: join(repo, "packages", "std", "src") },
    { name: "kernels", root: join(repo, "packages", "rho-libs", "kernels", "src") },
    { name: "ndarray", root: join(repo, "packages", "rho-libs", "ndarray", "src") },
  ];
}

/** The base checkout's git HEAD, recorded so the OLD side is reproducible. */
function gitHead(repo) {
  try {
    return execFileSync("git", ["-C", repo, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

/** Whether the OLD side's numeric.rho sort region matches the lane base's own. */
function numericRhoNote(repo, base) {
  try {
    const diff = execFileSync(
      "git",
      ["-C", repo, "diff", `${base}..HEAD`, "--", "packages/rho-libs/ndarray/src/numeric.rho"],
      { encoding: "utf8" },
    );
    const touched = /mergeValueRun|mergeSortValues|mergeIndexRun|mergeSortIndices|insertionSort|sortedValues|sortedAxisValues/.test(diff);
    return touched
      ? `the sort region's text is touched between the lane base ${base} and the recorded HEAD — the recorded run is not the base commit's sort walk`
      : `the four sort sites' region is unchanged between the lane base ${base} and the recorded HEAD (the sort walk the OLD side compiles is the base commit's own)`;
  } catch {
    return `the git diff against the lane base ${base} could not be read — judge the recorded HEAD yourself`;
  }
}

// The LCG fill the probe program spells: the wrapped i64 generator masked
// non-negative, `modV` distinct values, deterministic across sides.
function rowSrc(row) {
  const fill = row.dtype === "f64"
    ? `      cells.push((x % ${row.modV}) as f64);`
    : `      cells.push((x % ${row.modV}) as i32);`;
  const flat = row.axisRow === undefined;
  if (flat) {
    const n = row.n;
    const repBody = row.op === "sort"
      ? `      let ans = match numeric.sort(a) {
        Ok(v) => v,
        Err(_) => return 1,
      };
      let mut k = 0;
      while k < 64 {
        let idx = (k * 7919) % ${n};
        acc += ans[idx] as f64;
        k += 1;
      }`
      : `      let ans = match numeric.argsort(a) {
        Ok(v) => v,
        Err(_) => return 1,
      };
      let mut k = 0;
      while k < 64 {
        let idx = (k * 7919) % ${n};
        acc += ans[idx] as f64;
        k += 1;
      }`;
    return `import "ndarray/array";
import "ndarray/numeric";

fn main() -> i32 {
  let mut cells: Array[${row.dtype}] = Array.new();
  let mut x: i64 = 88172645463325252;
  let mut i = 0;
  while i < ${n} {
    x = x * 6364136223846793005 + 1442695040888963407 & 9223372036854775807;
${fill}
    i += 1;
  }
  let a = match array.fromElements[${row.dtype}](cells, [${n}]) {
    Ok(v) => v,
    Err(_) => return 1,
  };
  let mut acc: f64 = 0.0;
  let mut r = 0;
  while r < ${row.reps} {
${repBody}
    r += 1;
  }
  println(acc);
  0
}
`;
  }
  const { rows, cols, axis, flipAxis, reps } = row;
  const sample = row.op === "sortAxis"
    ? `      let mut k = 0;
      while k < 64 {
        let rr = (k * 3571) % ${rows};
        let cc = (k * 7919) % ${cols};
        acc += ans[rr, cc] as f64;
        k += 1;
      }`
    : `      let mut k = 0;
      while k < 64 {
        let rr = (k * 3571) % ${rows};
        let cc = (k * 7919) % ${cols};
        acc += ans[rr, cc] as f64;
        k += 1;
      }`;
  return `import "ndarray/array";
import "ndarray/numeric";

fn main() -> i32 {
  let mut cells: Array[f64] = Array.new();
  let mut x: i64 = 88172645463325252;
  let mut i = 0;
  while i < ${rows * cols} {
    x = x * 6364136223846793005 + 1442695040888963407 & 9223372036854775807;
    cells.push((x % ${row.modV}) as f64);
    i += 1;
  }
  let a = match array.fromElements[f64](cells, [${rows}, ${cols}]) {
    Ok(v) => v,
    Err(_) => return 1,
  };
  let v = match array.flip(a, ${flipAxis}) {
    Ok(v) => v,
    Err(_) => return 1,
  };
  let mut acc: f64 = 0.0;
  let mut r = 0;
  while r < ${reps} {
      let ans = match numeric.${row.op}(v, ${axis}) {
        Ok(v) => v,
        Err(_) => return 1,
      };
${sample}
    r += 1;
  }
  println(acc);
  0
}
`;
}

const ROWS = [];
for (const dtype of ["f64", "i32"]) {
  for (const n of [1000, 20500, 100000]) {
    const reps = n === 1000 ? 2000 : n === 20500 ? 8 : 1;
    ROWS.push({ name: `sort-${dtype}-${n}`, dtype, op: "sort", n, modV: 1000003, reps });
    ROWS.push({ name: `argsort-${dtype}-${n}`, dtype, op: "argsort", n, modV: 1000003, reps });
  }
}
ROWS.push({
  name: "sortAxis-f64-strided-250x200", dtype: "f64", op: "sortAxis",
  axisRow: true, rows: 250, cols: 200, axis: 1, flipAxis: 0, modV: 1000003, reps: 60,
});
ROWS.push({
  name: "argsortAxis-f64-strided-250x200", dtype: "f64", op: "argsortAxis",
  axisRow: true, rows: 250, cols: 200, axis: 1, flipAxis: 0, modV: 1000003, reps: 60,
});

const scratch = mkdtempSync(join(tmpdir(), "rho-sortfamily-ab-"));
const resolver = diskResolver();
const load1mStart = osMod.loadavg()[0];

/** Compile the row's probe against one library tree and instantiate it. */
async function side(repo, row) {
  const src = rowSrc(row);
  const file = join(scratch, `${repo === NEW_REPO ? "new" : "old"}-${row.name.replace(/[^a-z0-9.-]+/gi, "-")}.rho`);
  writeFileSync(file, src);
  const compiled = compileProject(src, {
    path: file,
    resolve: resolver,
    scopes: [{ dir: scratch, dependencies: tableFor(repo) }],
    dependencyUnits: ["test"],
  });
  if (!compiled.result.ok) {
    throw new Error(`compile failed (${row.name} @ ${repo}): ${compiled.result.diagnostics.map((d) => d.message).join("; ")}`);
  }
  let out = "";
  let sink = () => {};
  const instance = await instantiateRho(compiled.result.wasm.slice(), (t) => sink(t), undefined, undefined);
  return {
    wasmBytes: compiled.result.wasm.length,
    run() {
      out = "";
      sink = (t) => { out += t; };
      const t0 = performance.now();
      const exit = instance.exports.main();
      const ms = performance.now() - t0;
      return { out: out.trim(), exit, ms };
    },
    live() {
      return instance.exports.__rho_live_objects();
    },
  };
}

const results = {};
let identities = true;
let leaks = true;
for (const row of ROWS) {
  const oldSide = await side(OLD_REPO, row);
  const newSide = await side(NEW_REPO, row);
  const oldWarm = [];
  const newWarm = [];
  for (let w = 0; w < 3; w++) {
    oldWarm.push(oldSide.run());
    newWarm.push(newSide.run());
  }
  const oldSamples = [];
  const newSamples = [];
  for (let r = 0; r < rounds; r++) {
    const o = oldSide.run();
    const n = newSide.run();
    if (o.out !== n.out || o.exit !== n.exit) identities = false;
    oldSamples.push(o.ms);
    newSamples.push(n.ms);
  }
  const lastOld = oldSide.run();
  const lastNew = newSide.run();
  if (lastOld.out !== lastNew.out) identities = false;
  if (oldSide.live() !== 0 || newSide.live() !== 0) leaks = false;
  const min = (xs) => Math.min(...xs);
  results[row.name] = {
    dtype: row.dtype,
    op: row.op,
    shape: row.axisRow === undefined ? `${row.n}` : `${row.rows}x${row.cols} flipped axis ${row.flipAxis}`,
    reps: row.reps,
    old_min_ms: round3(min(oldSamples)),
    new_min_ms: round3(min(newSamples)),
    ratio_new_over_old: round3(min(newSamples) / min(oldSamples)),
    old_all_rounds_ms: oldSamples.map(round3),
    new_all_rounds_ms: newSamples.map(round3),
    checksum: lastOld.out,
    identity: lastOld.out === lastNew.out,
    wasm_bytes_old: oldSide.wasmBytes,
    wasm_bytes_new: newSide.wasmBytes,
    live_objects_after_main: { old: oldSide.live(), new: newSide.live() },
  };
  console.log(`${row.name}: old ${results[row.name].old_min_ms} ms, new ${results[row.name].new_min_ms} ms, ratio ${results[row.name].ratio_new_over_old}`);
}
rmSync(scratch, { recursive: true, force: true });

function round3(x) {
  return Math.round(x * 1000) / 1000;
}

const record = {
  record: "ndarray sort family A/B: the four O(n^2) insertion-sort sites (sortedValues, argsort, sortedAxisValues, argsortAxis) against the stable bottom-up merge with 24-wide primed runs",
  date: new Date().toISOString(),
  lane: "perfsort",
  lever: "numeric.rho's sort walks move from the per-cell insertion walk to insertion-primed runs of width 24 under the stable bottom-up merge (one aux window per pass, threshold runs keep the in-place walk and allocate none); the comparison order (the NaN-last total order, ties keeping their source order) and every public name's trap/refusal behavior unchanged",
  method: "no compiler switch rides this lever, so one compiler build (this tree's packages/compiler dist) compiles one byte-identical probe program per row against two library trees: the OLD side against the base checkout's numeric.rho (master at the lane's base commit, git HEAD recorded below), the NEW side against this tree's cure. Timing: 3 warm-ups, then interleaved min-of-rounds — per round every row runs old then new so both sides sample the same load window, min across rounds per side, the row's ratio new_min/old_min the reading (< 1 the cure is faster). One timed run = one main() call = the deterministic LCG fill plus the row's reps of the op; each answer's 64-cell stride sample folds into a printed checksum, and every run's stdout must match its opposite side byte for byte (identity), with __rho_live_objects() == 0 after main on both sides (the leak law). The wall clock rides the record's machine block; the within-row ratios are the claims.",
  old_repo: { path: OLD_REPO, git_head: gitHead(OLD_REPO), numeric_rho: numericRhoNote(OLD_REPO, values.base) },
  new_repo: { path: NEW_REPO, git_head: gitHead(NEW_REPO), lane_base: values.base },
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    model: osMod.cpus()[0]?.model ?? "unknown",
    cpus: osMod.cpus().length,
    ram: "24 GiB, shared with sibling agent lanes",
    load_1m_start: round3(load1mStart),
    load_1m_end: round3(osMod.loadavg()[0]),
    load_note: "parallel agent lanes share this machine; absolute walls are provisional, the within-row ratios (same interleaved window) are the claims",
  },
  protocol: { warmups: 3, rounds, interleave: "per row per round: old then new", reduction: "min across rounds per side, ratio = new_min/old_min" },
  identity_all_rows: identities,
  leak_law_all_rows: leaks,
  rows: results,
};

const outPath = resolve(NEW_REPO, values.out);
writeFileSync(outPath, `${JSON.stringify(record, null, 1)}\n`);
const flat = Object.entries(results).filter(([k, v]) => v.op === "sort" || v.op === "argsort");
const axis = Object.entries(results).filter(([k, v]) => v.op !== "sort" && v.op !== "argsort");
console.log("\nratio new/old (min-of-rounds; < 1 the cure is faster)");
for (const [k, v] of flat) console.log(`  ${k}: ${v.ratio_new_over_old}`);
for (const [k, v] of axis) console.log(`  ${k}: ${v.ratio_new_over_old}`);
console.log(`identity_all_rows=${identities} leak_law_all_rows=${leaks}`);
console.log(`wrote ${outPath}`);
if (!identities || !leaks) process.exit(1);
