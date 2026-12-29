#!/usr/bin/env node
/**
 * RC-runtime traffic probe (lane-rcalloc, lab-only).
 *
 * Answers, with exact counters (no walls), the traffic questions the
 * rho_drop cost attribution needs on the perf2 json kernel and an ndarray
 * driver:
 *
 * - how many rho_dup / rho_drop calls the module executes per run (the
 *   counters build's per-function table, summed);
 * - how many of the drops are DEATHS (`__rho_stats_frees` — every recycle
 *   the walk counted) and how many allocations rode them
 *   (`__rho_stats_allocs`);
 * - the drop chain's static width: the branch count rho_drop's disposal
 *   walk carries (builtin tags + unboxed shapes + structs + handles +
 *   enums + closures), read off the compiled module's IR.
 *
 * Run: node lab/rcalloc-traffic.mjs [--kernel json|ndscan] [--out file.json]
 */

import { writeFileSync, readFileSync } from "node:fs";
import { join, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { repoDependencyTable } from "../tools/package-catalog.mjs";
import { diskResolver } from "../tools/import-resolver.mjs";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const ROOT = pathResolve(LAB, "..");

const args = parseArgs({
  options: {
    kernel: { type: "string", default: "json" },
    out: { type: "string", default: "" },
  },
});

const diskResolve = diskResolver();
const depScopes = (dir) => [{ dir, dependencies: repoDependencyTable() }];

const KERNELS = {
  json: () => ({
    source: readFileSync(join(ROOT, "lab/kernels/json.rho"), "utf8"),
    opts: { path: join(ROOT, "lab/kernels/json.rho"), resolve: diskResolve, scopes: depScopes(join(ROOT, "lab/kernels")) },
  }),
  ndchurn: () => ({
    source: readFileSync(join(ROOT, "lab/kernels/ndchurn.rho"), "utf8"),
    opts: { path: join(ROOT, "lab/kernels/ndchurn.rho"), resolve: diskResolve, scopes: depScopes(join(ROOT, "lab/kernels")) },
  }),
  ndbig: () => ({
    source: readFileSync(join(ROOT, "lab/kernels/ndbig.rho"), "utf8"),
    opts: { path: join(ROOT, "lab/kernels/ndbig.rho"), resolve: diskResolve, scopes: depScopes(join(ROOT, "lab/kernels")) },
  }),
};

const name = args.values.kernel;
if (!KERNELS[name]) {
  console.error(`usage: rcalloc-traffic.mjs --kernel <${Object.keys(KERNELS).join("|")}>`);
  process.exit(2);
}
const { source, opts } = KERNELS[name]();

// The plain build: read the IR's type tables (the chain width), then run
// the counters build for the executed traffic.
const plain = compileProject(source, opts);
if (!plain.result?.ok || !plain.result.wasm) {
  console.error(`compile (plain) failed: ${(plain.result?.diagnostics ?? plain.diagnostics ?? []).map((d) => d.message).join("; ")}`);
  process.exit(1);
}
const ir = plain.result.ir;
const chain = {
  builtinBranches: 13, // array-heap, array-scalar, wide, byte, half, bytes, string, set-heap, set, map, 3 map-heap variants
  unboxedShapes: (ir.unboxedArrays ?? []).length,
  structs: ir.structs.length,
  structWithHeapFields: ir.structs.filter((s) => s.fields.some((f) => f.heap)).length,
  handles: (ir.handles ?? []).length,
  enums: ir.enums.length,
  enumsWithHeapVariants: ir.enums.filter((e) => e.variants.some((v) => v.slots.some((s) => s.heap))).length,
  closures: (ir.closures ?? []).length,
  cells: (ir.cells ?? []).length,
};
chain.totalBranches =
  chain.builtinBranches + chain.unboxedShapes + chain.structs + chain.handles + chain.enums + chain.closures;
// A death of kind k scans the chain linearly; the AVERAGE steps over the
// dispatch depends on the kind's position. Report the span.
console.log(`${name}: drop-chain branches ${chain.totalBranches} (structs ${chain.structs} [heap-field ${chain.structWithHeapFields}], enums ${chain.enums} [heap ${chain.enumsWithHeapVariants}], closures ${chain.closures}, cells ${chain.cells}, unboxed ${chain.unboxedShapes}, handles ${chain.handles})`);

// The counters build: exact rho_dup/rho_drop/alloc traffic per run.
{
  const sink = {};
  const withReport = compileProject(source, { ...opts, build: { counters: true, onReport: (rep) => { sink.rep = rep; } } });
  if (!withReport.result?.ok || !withReport.result.wasm) {
    console.error(`compile (counters) failed`);
    process.exit(1);
  }
  const instance = await instantiateRho(withReport.result.wasm.slice(), () => {});
  instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  if (live !== 0) throw new Error(`${name}: counters run leaked ${live} object(s)`);
  const view = new DataView(instance.exports.memory.buffer);
  const { base, funcs } = sink.rep.counters;
  let dups = 0, drops = 0, allocs = 0;
  for (let i = 0; i < funcs.length; i++) {
    const cell = base + i * 12;
    allocs += view.getUint32(cell, true);
    dups += view.getUint32(cell + 4, true);
    drops += view.getUint32(cell + 8, true);
  }
  const stats = {
    allocs: instance.exports.__rho_stats_allocs(),
    frees: instance.exports.__rho_stats_frees(),
  };
  const out = {
    kernel: name,
    chain,
    traffic: { dupCalls: dups, dropCalls: drops, counterAllocs: allocs, statsAllocs: Number(stats.allocs), statsFrees: Number(stats.frees) },
    deathsPerDropCalls: Number(stats.frees) / drops,
    stdout: "one run completed, leak-free",
  };
  console.log(`${name} traffic/run: dup ${dups}, drop ${drops}, counters-alloc ${allocs}, stats-alloc ${Number(stats.allocs)}, stats-frees ${Number(stats.frees)} (deaths/drop-calls ${out.deathsPerDropCalls.toFixed(3)})`);
  if (args.values.out) {
    writeFileSync(args.values.out, `${JSON.stringify(out, null, 2)}\n`);
    console.log(`wrote ${args.values.out}`);
  }
}
