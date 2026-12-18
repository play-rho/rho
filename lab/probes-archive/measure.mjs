#!/usr/bin/env node
/**
 * Probe harness: wasm size, Node execution time, peak linear memory and live
 * objects for every program under lab/probes-archive/rho/ plus the shipped examples.
 *
 * Usage: pnpm build && node lab/probes-archive/measure.mjs [--filter substr]
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { compile } from "../packages/compiler/dist/src/index.js";
import { instantiateRho } from "../packages/compiler/dist/src/index.js";

/** Optional A/B override: RHO_COMPILER_DIST=/path/to/dist node lab/probes-archive/measure.mjs */
const altDist = process.env.RHO_COMPILER_DIST;
let compileFn = compile;
let instantiateFn = instantiateRho;
if (altDist) {
  const mod = await import(`${altDist}/src/index.js`);
  compileFn = mod.compile;
  instantiateFn = mod.instantiateRho;
}

const RHO_DIR = fileURLToPath(new URL("./rho/", import.meta.url));
const filter = process.argv.includes("--filter")
  ? process.argv[process.argv.indexOf("--filter") + 1]
  : "";

/** Expected `main()` results, computed in JS with the same loop the rho program runs. */
const EXPECTED = {
  "feat-none": () => 45,
  "feat-struct": () => 135,
  "feat-enum": () => 90,
  "feat-string": () => 250,
  "feat-interp": () => 360,
  "feat-array": () => 45,
  "feat-map": () => 9,
  "feat-set": () => 1,
  "feat-bytes": () => 75,
  "feat-closure": () => 1000 + 45,
  "feat-generic": () => 45 + 70,
  "feat-trait": () => 45,
  "feat-weak": () => 45,
  "feat-print": () => 45,
  "mb-strapp-1k": () => 5 * 1_000,
  "mb-strapp-2k": () => 5 * 2_000,
  "mb-strapp-4k": () => 5 * 4_000,
  "mb-strapp-8k": () => 5 * 8_000,
  "mb-strapp-10k": () => 5 * 10_000,
  "mb-interp-2": () => 3 * 50_000,
  "mb-interp-12": () => 18 * 50_000,
  "mb-interp-41": () => 78 * 50_000,
  "mb-concat5": () => 11 * 50_000,
  "mb-map-insert-10k": () => 10_000,
  "mb-map-lookup-10k": () => (9_999 * 10_000) / 2,
  "mb-map-lookup-100k": () => 10 * ((9_999 * 10_000) / 2),
  // The i32 accumulator wraps: 4_999_950_000 mod 2^32.
  "mb-array-pushpop-100k": () => 704_982_704,
  "mb-closure-call-1m": () => 1_000_001,
  "mb-direct-call-1m": () => 1_000_001,
  "gen-generic": () => 1,
  "gen-concrete": () => 1,
  "mem-map-10k": () => 10_000,
  "mem-array-10k": () => 10_000,
  "mem-closure-churn-100k": () => 8 * 100_000,
};

/** How many timed passes per probe. Heavy probes get fewer. */
function timedRuns(name) {
  if (name.startsWith("mb-map-lookup-100k")) return 3;
  if (name.startsWith("mem-") || name.startsWith("mb-map-")) return 5;
  return 7;
}

function formatTable(headers, rows, alignments) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells) =>
    "| " +
    cells
      .map((c, i) => {
        const s = String(c);
        return alignments[i] === "r" ? s.padStart(widths[i]) : s.padEnd(widths[i]);
      })
      .join(" | ") +
    " |";
  const sep = "|" + widths.map((w, i) => (alignments[i] === "r" ? "-".repeat(w + 1) + ":" : "-".repeat(w + 2))).join("|") + "|";
  return [line(headers), sep, ...rows.map(line)].join("\n");
}

async function measure(name, text, { checkExpect = true } = {}) {
  const t0 = performance.now();
  const compiled = compileFn(text);
  const compileMs = performance.now() - t0;
  if (!compiled.ok || !compiled.wasm) {
    const details = compiled.diagnostics.map((d) => d.message).join("; ");
    return { name, error: `compile failed: ${details}` };
  }

  // Fresh instance: one run for result, memory high-water and live objects.
  const instance = await instantiateFn(compiled.wasm.slice());
  const main = instance.exports.main;
  const live = instance.exports.__rho_live_objects;
  const result = main();
  const memAfterOne = instance.exports.memory.buffer.byteLength;
  const liveAfterOne = live();

  const expected = EXPECTED[name]?.();
  const expectOk =
    !checkExpect || expected === undefined
      ? undefined
      : String(result) === String(BigInt(expected));

  // Timed passes on a second fresh instance.
  const runs = timedRuns(name);
  const instance2 = await instantiateFn(compiled.wasm.slice());
  const main2 = instance2.exports.main;
  main2(); // warm-up
  let best = Infinity;
  for (let i = 0; i < runs; i++) {
    const s = performance.now();
    main2();
    best = Math.min(best, performance.now() - s);
  }
  const liveAfterRuns = instance2.exports.__rho_live_objects();

  return {
    name,
    bytes: compiled.wasm.length,
    compileMs,
    nodeMs: best,
    runs,
    result,
    expectOk,
    memAfterOne,
    liveAfterOne,
    liveAfterRuns,
    error: undefined,
  };
}

async function main() {
  const files = readdirSync(RHO_DIR)
    .filter((f) => f.endsWith(".rho"))
    .sort();
  const probes = [];
  for (const f of files) {
    if (filter && !f.includes(filter)) continue;
    probes.push({
      name: f.replace(/\.rho$/, ""),
      text: readFileSync(join(RHO_DIR, f), "utf8"),
    });
  }
  const exDir = fileURLToPath(new URL("../examples/", import.meta.url));
  for (const f of readdirSync(exDir).filter((f) => f.endsWith(".rho")).sort()) {
    if (filter && !f.includes(filter)) continue;
    probes.push({ name: `example:${f.replace(/\.rho$/, "")}`, text: readFileSync(join(exDir, f), "utf8") });
  }
  const bDir = fileURLToPath(new URL("../kernels/bench/", import.meta.url));
  for (const f of readdirSync(bDir).filter((f) => f.endsWith(".rho")).sort()) {
    if (filter && !f.includes(filter)) continue;
    probes.push({ name: `bench:${f.replace(/\.rho$/, "")}`, text: readFileSync(join(bDir, f), "utf8") });
  }

  const results = [];
  for (const p of probes) {
    const r = await measure(p.name, p.text);
    results.push(r);
    if (r.error) console.error(`FAIL ${p.name}: ${r.error}`);
  }

  const ok = results.filter((r) => !r.error);
  const base = ok.find((r) => r.name === "feat-none");

  const rows = ok.map((r) => [
    r.name,
    r.bytes,
    r.nodeMs.toFixed(2),
    (r.memAfterOne / 1024).toFixed(1) + "K",
    r.liveAfterOne === 0 && r.liveAfterRuns === 0 ? "0" : `BAD(${r.liveAfterOne}/${r.liveAfterRuns})`,
    r.expectOk === undefined ? "-" : r.expectOk ? "ok" : "MISMATCH",
  ]);
  console.log(
    formatTable(
      ["Probe", "Wasm bytes", "Node ms (min)", "Mem peak KiB", "Live", "Expect"],
      rows,
      ["l", "r", "r", "r", "r", "r"],
    ),
  );

  const bad = ok.filter((r) => (r.expectOk === false) || r.liveAfterOne !== 0 || r.liveAfterRuns !== 0);
  if (bad.length > 0) {
    console.log("\nPROBLEMS:");
    for (const r of bad) {
      console.log(`  ${r.name}: expect=${r.expectOk} liveOne=${r.liveAfterOne} liveRuns=${r.liveAfterRuns}`);
    }
  }

  if (base) {
    console.log("\nFeature cost vs feat-none (wasm bytes delta):");
    for (const r of ok) {
      if (r.name.startsWith("feat-") && r.name !== "feat-none") {
        console.log(`  ${r.name.padEnd(14)} +${r.bytes - base.bytes} bytes (total ${r.bytes})`);
      }
    }
  }

  const leaks = results.filter((r) => r.error || r.liveAfterOne !== 0 || r.liveAfterRuns !== 0 || r.expectOk === false);
  console.log(`\n${probes.length} probes, ${results.filter((r) => !r.error).length} ran, ${leaks.length} with problems`);
  if (leaks.length > 0) process.exitCode = 1;
}

await main();
