#!/usr/bin/env node
/**
 * The SIMD-library twins' A/B (lab/results/simd-library.json) — the
 * library row: the hot std routines' accelerated arms against their own
 * baseline arms, both compiled by this repo's built compiler from the SAME
 * driver source (the build's features list picks the arm), run interleaved
 * in one Node process so both sides sample the same machine-load window.
 *
 * The counting basis: one timed run = one main() call = the driver's fixed
 * seeded fill + `reps` kernel passes + one checksum line; the setup spells
 * identically on both sides, so the ratio dilutes it equally (only
 * within-record ratios are claims; every absolute wall is provisional
 * under its load). Per config the harness enforces the bit-exactness law
 * first (both arms' stdout must be byte-identical — the outputs feed the
 * same checksum line), live objects == 0 after every run, then times:
 * 3 warm-ups, min-of-15 interleaved rounds with the order rotated per
 * round, a 3-round churn re-check (re-min within 1.5x of the batch min),
 * and the 1-minute load average read at the start and the end.
 *
 * Usage: pnpm build && node lab/simdlib-ab.mjs [--rounds 15] [--smoke]
 */
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "15" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
    smoke: { type: "boolean", default: false },
  },
});

const ROUNDS = Number(args.values.rounds);
const GUARD_ROUNDS = 3;
const WARMUPS = 45;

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

const CONFIGS = [
  { name: "fir", driver: "lab/simdlib/fir_ab.rho" },
  { name: "fir-reversed", driver: "lab/simdlib/fir_reversed_ab.rho" },
  { name: "resample", driver: "lab/simdlib/resample_ab.rho" },
  { name: "yuv", driver: "lab/simdlib/yuv_ab.rho" },
];

async function compileDriver(driverPath, build) {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(join(REPO, driverPath), "utf8");
  const project = compiler.compileProject(source, {
    path: join(REPO, driverPath),
    scopes: [{ dir: REPO, dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
    ...(build !== undefined ? { build } : {}),
  });
  if (!project.result.ok) {
    throw new Error(
      `${driverPath} failed to compile: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
  }
  return project.result.wasm;
}

async function runOnce(wasm) {
  const stdout = { text: "" };
  const instance = await compiler.instantiateRho(wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  const t0 = performance.now();
  const rc = Number(instance.exports.main());
  const ms = performance.now() - t0;
  const live = instance.exports.__rho_live_objects();
  if (rc !== 0) throw new Error(`main() returned ${rc}`);
  if (live !== 0) throw new Error(`leaked: ${live} live objects after main()`);
  return { ms, out: stdout.text };
}

const record = {
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    cpu: osMod.cpus()[0]?.model ?? "unknown",
  },
  method:
    "lab/simdlib-ab.mjs — each twin's accelerated arm (the default build) against its own baseline arm (features: []), both compiled from the SAME driver source; the bit-exactness law enforced per config first (byte-identical stdout across the arms, live objects 0 after every main); one instance PER ARM (the big v128 kernels only reach V8's tiered code after dozens of same-instance calls — a fresh instance per run measures Liftoff alone and misses the shipped speed — so the counting basis is one main() call on a shared instance: the driver's fixed fill + reps kernel passes + one checksum line, the setup spelled identically on both sides so the ratio dilutes it equally); 45 interleaved warm calls (the tier-up room), then min-of-15 interleaved rounds (order rotated per round) with the median paired round ratio, and a 3-round churn re-check (re-min within 1.5x of the batch min); only within-record ratios are claims",
  loadAverageAtStart: loadStart.map((v) => v.toFixed(2)).join(" "),
  loadCaveat:
    "the working-day machine shared with sibling jobs; the interleaved min-of-rounds ratios are the reading, never the absolute walls",
  configs: {},
};

for (const config of CONFIGS) {
  const accel = await compileDriver(config.driver, undefined);
  const base = await compileDriver(config.driver, { features: [] });
  // One instance per arm, with its own stdout capture (the checksum line
  // feeds the bit-exactness check): the tier-up room the counting basis
  // needs rides the method note.
  const accelOut = { text: "" };
  const baseOut = { text: "" };
  const accelInst = await compiler.instantiateRho(accel.slice(), (chunk, fd) => {
    if (fd === 1) accelOut.text += chunk;
  });
  const baseInst = await compiler.instantiateRho(base.slice(), (chunk, fd) => {
    if (fd === 1) baseOut.text += chunk;
  });
  const runOn = async (instance, out) => {
    out.text = "";
    const t0 = performance.now();
    const rc = Number(instance.exports.main());
    const ms = performance.now() - t0;
    const live = instance.exports.__rho_live_objects();
    if (rc !== 0) throw new Error(`${config.name}: main() returned ${rc}`);
    if (live !== 0) throw new Error(`${config.name}: leaked ${live} live objects`);
    return { ms, out: out.text };
  };
  // The bit-exactness law first: one run of each arm, byte-identical
  // stdout (the leak law rides every run below).
  const accelCheck = await runOn(accelInst, accelOut);
  const baseCheck = await runOn(baseInst, baseOut);
  if (accelCheck.out !== baseCheck.out) {
    throw new Error(
      `${config.name}: the arms' outputs differ — accel "${accelCheck.out.trim()}" vs base "${baseCheck.out.trim()}"`,
    );
  }
  const checksum = accelCheck.out.trim();
  const samples = { accel: [], base: [] };
  for (let w = 0; w < WARMUPS; w++) {
    await runOn(accelInst, accelOut);
    await runOn(baseInst, baseOut);
  }
  for (let round = 0; round < ROUNDS; round++) {
    const order = round % 2 === 0 ? ["accel", "base"] : ["base", "accel"];
    for (const side of order) {
      const run = await runOn(side === "accel" ? accelInst : baseInst, side === "accel" ? accelOut : baseOut);
      samples[side].push(run.ms);
    }
  }
  for (let g = 0; g < GUARD_ROUNDS; g++) {
    const runA = await runOn(accelInst, accelOut);
    const runB = await runOn(baseInst, baseOut);
    samples.accel.push(runA.ms);
    samples.base.push(runB.ms);
  }
  const minOf = (xs) => Math.min(...xs);
  const accelMin = minOf(samples.accel);
  const baseMin = minOf(samples.base);
  const reMinA = minOf(samples.accel.slice(-GUARD_ROUNDS));
  const reMinB = minOf(samples.base.slice(-GUARD_ROUNDS));
  const roundPairs = [];
  for (let r = 0; r < ROUNDS; r++) {
    roundPairs.push(samples.accel[r] / samples.base[r]);
  }
  roundPairs.sort((a, b) => a - b);
  const medianRatio = roundPairs[Math.floor(roundPairs.length / 2)];
  const churnOk = reMinA <= 1.5 * accelMin && reMinB <= 1.5 * baseMin;
  record.configs[config.name] = {
    driver: config.driver,
    checksum,
    reps: { fir: 60, "fir-reversed": 60, resample: 40, yuv: 10 }[config.name],
    scalar: {
      minMs: Number(baseMin.toFixed(3)),
      all: samples.base.map((v) => Number(v.toFixed(3))),
      reMinMs: Number(reMinB.toFixed(3)),
      churnOk: reMinB <= 1.5 * baseMin,
    },
    simd: {
      minMs: Number(accelMin.toFixed(3)),
      all: samples.accel.map((v) => Number(v.toFixed(3))),
      reMinMs: Number(reMinA.toFixed(3)),
      churnOk: reMinA <= 1.5 * accelMin,
    },
    simdOverScalarMin: Number((accelMin / baseMin).toFixed(4)),
    medianPairedRoundRatio: Number(medianRatio.toFixed(4)),
    churnGuardOk: churnOk,
  };
  console.log(
    `${config.name}: scalar ${baseMin.toFixed(1)} ms, simd ${accelMin.toFixed(1)} ms, ratio ${(accelMin / baseMin).toFixed(3)} (median paired round ${medianRatio.toFixed(3)}, churn ${churnOk ? "ok" : "SKIPPED-LOAD"})`,
  );
}

record.loadAverageAtEnd = osMod.loadavg().map((v) => v.toFixed(2)).join(" ");

if (args.values.smoke) {
  console.log("smoke: no record written");
} else {
  const out = join(args.values.outDir, "simd-library.json");
  writeFileSync(out, `${JSON.stringify(record, null, 1)}\n`);
  console.log(`record written: ${out}`);
}
