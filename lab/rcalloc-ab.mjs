#!/usr/bin/env node
/**
 * RC-runtime cure A/B (lab-only) — the disposal walk's dense jump table over its drop tags — lab/results/rcalloc-ab.json.
 *
 * The disposal walk's dense-dispatch shape (this tree's rho_drop) against the
 * BASELINE compiler (a dist tree passed with --baseline, typically a build of
 * the branch point): both compilers compile every kernel in ONE process, and
 * the two sides alternate inside every phase of every round so both sample
 * the same load window. The kernels: the perf2 json driver (the profile that
 * named the 41% RC-runtime share), the drop-heavy ndarray churn, the
 * allocation-heavy ndarray leg (the no-regression leg), two compute kernels
 * with minimal RC traffic, and two trap legs whose side-by-side RhoError
 * renderings compare the trap record's words byte for byte.
 *
 * Validity law (the house recipe): stdout must be byte-identical across
 * every side, run and round (the printed checksum — the bit-identity
 * proof); every timed run asserts leak-freedom through __rho_live_objects ==
 * 0; the trap legs compare the caught RhoError's message and location words;
 * 3 interleaved warm-ups, min-of-12 timed rounds, an 8-round churn re-check
 * at 1.5x, --rounds rounds. Only within-record ratios are claims.
 *
 * Run (after pnpm build):
 *   node lab/rcalloc-ab.mjs --baseline /abs/compiler-dist [--rounds 5] [--out results/rcalloc-ab.json]
 */

import { writeFileSync, readFileSync } from "node:fs";
import { join, resolve as pathResolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";
import { createRequire } from "node:module";
import { repoDependencyTable } from "../tools/package-catalog.mjs";
import { diskResolver } from "../tools/import-resolver.mjs";
import * as laneCompiler from "../packages/compiler/dist/src/index.js";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const ROOT = pathResolve(LAB, "..");

const args = parseArgs({
  options: {
    baseline: { type: "string", default: "" },
    rounds: { type: "string", default: "5" },
    out: { type: "string", default: "" },
    smoke: { type: "boolean", default: false },
  },
});

const ROUNDS = Number(args.values.rounds);
const WARMUPS = 3;
const TIMED = 12;
const CHURN = 8;
const load0 = osMod.loadavg();

const diskResolve = diskResolver();
const depScopes = (dir) => [{ dir, dependencies: repoDependencyTable() }];

// --- Kernels -----------------------------------------------------------------

const kernelSpecs = {
  // The profile that named the finding: ~1 MiB document through std/json +
  // walk (perf2: rho_drop self 31.2% of the window).
  json: { file: "lab/kernels/json.rho", kind: "timed" },
  // Drop-heavy ndarray: 120k iterations of small handle churn (5.8M drop
  // calls, 2.4M deaths per run, chain width 99).
  ndchurn: { file: "lab/kernels/ndchurn.rho", kind: "timed" },
  // Allocation-heavy ndarray: 65536-cell math, few deaths — the
  // no-regression leg.
  ndbig: { file: "lab/kernels/ndbig.rho", kind: "timed" },
  // Compute kernels with minimal RC traffic (the differential set's
  // compute legs).
  fft: { file: "lab/kernels/fft.rho", kind: "timed" },
  resize: { file: "lab/kernels/resize.rho", kind: "timed" },
  nndot: { file: "lab/kernels/nndot-simd.rho", kind: "timed" },
  // Trap legs: the record words the host catches, compared verbatim.
  "trap-assert": { file: "lab/kernels/trap-assert.rho", kind: "trap" },
  "trap-oob": { file: "lab/kernels/trap-oob.rho", kind: "trap" },
};

const KERNELS = Object.entries(kernelSpecs).map(([name, spec]) => {
  const file = join(ROOT, spec.file);
  return {
    name,
    kind: spec.kind,
    source: readFileSync(file, "utf8"),
    opts: { path: file, resolve: diskResolve, scopes: depScopes(join(dirname(file))) },
  };
});

// --- Sides -------------------------------------------------------------------

function compileSide(compiler, kernel) {
  const r = compiler.compileProject(kernel.source, { ...kernel.opts });
  if (!r.result?.ok || !r.result.wasm) {
    const diags = (r.result?.diagnostics ?? r.diagnostics ?? []).map((d) => d.message).join("; ");
    throw new Error(`'${kernel.name}' failed to compile: ${diags}`);
  }
  return r.result;
}

if (!args.values.baseline) {
  console.error("--baseline <compiler-dist-dir> is required (a build of the branch point)");
  process.exit(2);
}
const baselineDir = pathResolve(args.values.baseline);
const baseline = createRequire(import.meta.url)(join(baselineDir, "src", "index.js"));
const SIDES = [
  { label: "baseline", compiler: baseline },
  { label: "cure", compiler: laneCompiler },
];

if (args.values.smoke) {
  for (const kernel of KERNELS) {
    for (const side of SIDES) {
      const r = compileSide(side.compiler, kernel);
      console.log(`${kernel.name}/${side.label}: compiled, ${r.wasm.length} B`);
    }
  }
  process.exit(0);
}

// --- Compile every (kernel, side) once ---------------------------------------

const compiled = new Map(); // kernel.name -> { label -> { wasm, bytes } }
for (const kernel of KERNELS) {
  const perSide = {};
  for (const side of SIDES) {
    const r = compileSide(side.compiler, kernel);
    perSide[side.label] = { wasm: r.wasm, bytes: r.wasm.length };
  }
  compiled.set(kernel.name, perSide);
}

// --- Run + timing -------------------------------------------------------------

async function makeRunner(kernelName, label, kind) {
  const { wasm } = compiled.get(kernelName)[label];
  let printed = "";
  const instance = await laneCompiler.instantiateRho(wasm.slice(), (chunk) => {
    printed += chunk;
  });
  const main = instance.exports.main;
  if (typeof main !== "function") throw new Error(`${kernelName}/${label}: no main export`);
  if (kind === "trap") {
    // One call: the trap's own record words ARE the run's identity. The
    // live count after the trap joins the comparison.
    let done = false;
    return () => {
      if (done) throw new Error(`${kernelName}/${label}: trap legs run once per instance`);
      done = true;
      const t0 = performance.now();
      let record = "";
      let at;
      try {
        main();
        record = "NO-TRAP (the trap leg's program did not trap)";
      } catch (err) {
        record = `${err.name}: ${err.message}`;
        at = err.at;
      }
      const ms = performance.now() - t0;
      const alive = instance.exports.__rho_live_objects();
      return { ms, out: `${record} | at ${at ?? "none"} | live ${alive}` };
    };
  }
  return () => {
    printed = "";
    const t0 = performance.now();
    main();
    const ms = performance.now() - t0;
    const alive = instance.exports.__rho_live_objects();
    if (alive !== 0) throw new Error(`${kernelName}/${label} leaked ${alive} object(s)`);
    return { ms, out: printed };
  };
}

const walls = {};
const identities = {};
for (const kernel of KERNELS) {
  const runners = {};
  for (const side of SIDES) runners[side.label] = await makeRunner(kernel.name, side.label, kernel.kind);
  const order = SIDES.map((s) => s.label);
  const outputs = Object.fromEntries(order.map((l) => [l, new Set()]));
  const cross = new Set();
  const times = Object.fromEntries(order.map((l) => [l, []]));
  const rounds = kernel.kind === "trap" ? 1 : ROUNDS;
  const phases = kernel.kind === "trap" ? [1] : [WARMUPS, TIMED, CHURN];
  for (let round = 0; round < rounds; round++) {
    for (const phase of phases) {
      for (let r = 0; r < phase; r++) {
        const runs = order.map((label) => ({ label, run: runners[label]() }));
        for (const { label, run } of runs) {
          outputs[label].add(run.out);
          cross.add(run.out);
          times[label].push(run.ms);
        }
      }
    }
  }
  if (cross.size !== 1) {
    throw new Error(`'${kernel.name}': the sides answered different run identities — the bit-identity proof failed:\n  ${[...cross].map((s) => JSON.stringify(s.slice(0, 200))).join("\n  ")}`);
  }
  const identity = [...cross][0].trim().split("\n").pop();
  identities[kernel.name] = identity;
  if (kernel.kind === "trap") {
    walls[kernel.name] = { identity, note: "the trap record's words + location + post-trap live count, byte-identical across the sides" };
    console.log(`${kernel.name}: trap record identical — ${identity}`);
    continue;
  }
  const wall = {};
  for (const label of order) {
    const runs = times[label];
    const mins = [];
    const churns = [];
    for (let round = 0; round < ROUNDS; round++) {
      const base = round * (WARMUPS + TIMED + CHURN);
      const batch = runs.slice(base + WARMUPS, base + WARMUPS + TIMED);
      const re = runs.slice(base + WARMUPS + TIMED, base + WARMUPS + TIMED + CHURN);
      mins.push(Math.min(...batch));
      churns.push(Math.min(...re));
    }
    wall[label] = {
      round_min_ms: mins.map(round3),
      churn_min_ms: churns.map(round3),
      churn_ok: churns.every((m, i) => m <= mins[i] * 1.5),
      min_of_mins_ms: round3(Math.min(...mins)),
    };
  }
  wall.ratio = round3(wall.cure.min_of_mins_ms / wall.baseline.min_of_mins_ms);
  wall.round_verdicts = wall.baseline.round_min_ms.map((m, i) =>
    wall.cure.round_min_ms[i] <= m ? "cure-faster" : "baseline-faster",
  );
  wall.module_bytes = Object.fromEntries(order.map((l) => [l, compiled.get(kernel.name)[l].bytes]));
  walls[kernel.name] = wall;
  console.log(`${kernel.name}: baseline ${wall.baseline.min_of_mins_ms} ms, cure ${wall.cure.min_of_mins_ms} ms | ratio ${wall.ratio} | ${identity}`);
}

function round3(n) { return Math.round(n * 1000) / 1000; }

const load1 = osMod.loadavg();

// --- Record -------------------------------------------------------------------

const record = {
  record: "rcalloc cure A/B: the disposal walk's dense dispatch (this tree's rho_drop) beside the branch-point dist — one process, interleaved sides",
  date: new Date().toISOString(),
  lever: "rho_drop's disposal dispatch is a dense Wasm jump table over the type tag (one arm per present tag, br_table with the tag as index, default arm abandons); the baseline walks a linear compare chain whose length rides the module's registered-layout count",
  method: `House timing per leg: ${WARMUPS} warm-ups, min of ${TIMED} timed runs, ${CHURN}-run churn re-check within 1.5x, ${ROUNDS} rounds; the sides alternate inside every phase so both sample the same load window; min-of-mins across rounds is the floor. Every timed run asserts leak-freedom (__rho_live_objects == 0) and byte-identical stdout across sides and rounds; the trap legs compare the caught RhoError's record words, location and post-trap live count verbatim.`,
  sides: [{ label: "baseline", dist: baselineDir }, { label: "cure", dist: "packages/compiler/dist (this tree)" }],
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    model: osMod.cpus()[0]?.model,
    load_1m_start: Math.round(load0[0] * 100) / 100,
    load_1m_end: Math.round(load1[0] * 100) / 100,
    load_note: "sibling jobs share this machine; absolute walls are provisional, the within-record ratios (same interleaved window) are the claims",
  },
  walls,
  identities,
};

if (args.values.out) {
  const outPath = args.values.out.startsWith("/") ? args.values.out : join(LAB, args.values.out);
  writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`wrote ${outPath}`);
}
