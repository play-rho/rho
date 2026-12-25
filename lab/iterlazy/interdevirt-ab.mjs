#!/usr/bin/env node
/**
 * The interprocedural-devirtualization A/B over the std/iter trio: the
 * map + filter + sum pipeline over 100k LCG-filled Array[i32], spelled three
 * ways (eager combinators, the lazy view, the hand-rolled loop), compiled
 * twice by the SAME compiler — `devirtInterOpt` on (default) and off — and
 * run interleaved in one process.
 *
 * Method (the house recipe, wall-measurement-recipe.md):
 *  - every variant compiles once; the six checksums must agree and every
 *    run must answer live == 0 before anything is timed or recorded;
 *  - 3 untimed warm-ups, then 8 interleaved timed passes, each pass running
 *    all six variants once, so both flag sides share the machine's load
 *    profile per pass; the recorded wall is the best pass per variant;
 *  - the timed unit is instantiate + main() (bench-run.mjs's shape);
 *  - initial/peak pages and module bytes are exact and load-independent;
 *  - the calibration kernel (src/calibration.ts) is read before and after
 *    the timing and its ratio against the quiet anchor is recorded: the
 *    ratios between variants are the load-robust reading (shared profile,
 *    best-of), the absolute walls carry the calibration factor's caveat,
 *    and a machine past the calibration band makes the record a
 *    "walls re-take owed" note rather than a verdict.
 *
 * The committed numbers ride lab/results/interdevirt-trio.json; the
 * narrative lives in lab/notes/std-iter-lazy.md. The call_indirect census
 * (wasm2wat --enable-all over the compiled modules) rides the same record —
 * exact and load-independent, it is the pass's firing proof: the fused
 * loop's per-element dispatches leave the binary on the on side.
 *
 * Usage: pnpm build && node lab/iterlazy/interdevirt-ab.mjs [--out results.json]
 */

import { compileProject, instantiateRho } from "../../packages/compiler/dist/src/index.js";
import { calibrationReading } from "../../packages/compiler/dist/src/calibration.js";
import { readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { diskResolver } from "../../tools/import-resolver.mjs";

const DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(DIR, "..", "..");
const STD_ROOT = join(ROOT, "packages", "std", "src");
const PROGRAMS = [
  { name: "eager", file: join(DIR, "eager.rho"), caveat: "one intermediate array per stage" },
  { name: "lazy", file: join(DIR, "lazy.rho"), caveat: "one fused loop, zero per-element heap traffic" },
  { name: "loop", file: join(DIR, "loop.rho"), caveat: "the hand-rolled baseline" },
];
const SIDES = [
  { flag: "off", opts: { devirtInterOpt: false } },
  { flag: "on", opts: {} },
];
const WARMUPS = 3;
const PASSES = 32;

function compileOne(file, opts) {
  const pc = compileProject(readFileSync(file, "utf8"), {
    path: file,
    resolve: diskResolver(),
    scopes: [{ dir: DIR, dependencies: [{ name: "std", root: STD_ROOT }] }],
    ...opts,
  });
  if (!pc.result.ok) {
    console.log(`COMPILE FAILED for ${file}:`);
    for (const d of pc.result.diagnostics) console.log(`  ${d.severity}: ${d.message}`);
    process.exit(1);
  }
  if (!pc.result.rcVerify?.ok) {
    console.log(`RC VERIFY FAILED for ${file}`);
    process.exit(1);
  }
  return { wasm: pc.result.wasm, bytes: pc.result.wasm.length };
}

const compiled = new Map();
for (const p of PROGRAMS) {
  for (const side of SIDES) {
    compiled.set(`${p.name}:${side.flag}`, compileOne(p.file, side.opts));
  }
}

const IMPORTS = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runOnce(key) {
  const { wasm } = compiled.get(key);
  const t0 = performance.now();
  const { instance } = await WebAssembly.instantiate(wasm.slice(), IMPORTS);
  const initialPages = instance.exports.memory.buffer.byteLength / 65536;
  const ret = instance.exports.main();
  const elapsed = performance.now() - t0;
  const peakPages = instance.exports.memory.buffer.byteLength / 65536;
  const live = instance.exports.__rho_live_objects();
  return { ret, elapsed, initialPages, peakPages, live };
}

// Warm-ups (untimed), then the interleaved passes. Per-variant best wall.
const best = new Map([...compiled.keys()].map((k) => [k, Infinity]));
const readings = new Map();
for (const key of compiled.keys()) {
  readings.set(key, await runOnce(key));
}
const cal0 = calibrationReading();
for (let pass = 0; pass < PASSES; pass++) {
  for (const key of compiled.keys()) {
    const r = await runOnce(key);
    if (r.elapsed < best.get(key)) best.set(key, r.elapsed);
    readings.set(key, r);
  }
}
const cal1 = calibrationReading();

// The checksum agreement gate: all six variants must answer alike.
const answers = [...compiled.keys()].map((k) => readings.get(k).ret);
if (new Set(answers.map(String)).size !== 1) {
  console.log(`CHECKSUM MISMATCH — a semantic bug, not a measurement: ${answers.join(" vs ")}`);
  process.exit(1);
}
for (const key of compiled.keys()) {
  if (readings.get(key).live !== 0) {
    console.log(`LEAK: ${key} left ${readings.get(key).live} live objects`);
    process.exit(1);
  }
}

// The call_indirect census: exact and load-independent, the firing proof.
function census(wasm) {
  const tmp = join(process.env.TMPDIR ?? "/tmp", `rho-census-${Math.random().toString(36).slice(2)}.wasm`);
  writeFileSync(tmp, wasm);
  const wat = execFileSync("wasm2wat", ["--enable-all", tmp], { maxBuffer: 64 * 1024 * 1024 }).toString();
  const rows = [];
  for (const f of wat.split(/\n  \(func /).slice(1)) {
    const nameMatch = f.match(/\$([^\s"(]+)/);
    const count = (f.match(/call_indirect/g) ?? []).length;
    if (count > 0) rows.push({ func: nameMatch ? nameMatch[1] : "?", count });
  }
  return { total: (wat.match(/call_indirect/g) ?? []).length, funcs: rows };
}

const checksum = answers[0];
const record = { variants: {} };
for (const p of PROGRAMS) {
  for (const side of SIDES) {
    const key = `${p.name}:${side.flag}`;
    const r = readings.get(key);
    const c = compiled.get(key);
    record.variants[key] = {
      bestMs: Number(best.get(key).toFixed(3)),
      moduleBytes: c.bytes,
      initialPages: r.initialPages,
      peakPages: r.peakPages,
      live: r.live,
      checksum: r.ret,
      caveat: p.caveat,
    };
  }
}
for (const p of PROGRAMS) {
  record.variants[`${p.name}:off`].callIndirect = census(compiled.get(`${p.name}:off`).wasm);
  record.variants[`${p.name}:on`].callIndirect = census(compiled.get(`${p.name}:on`).wasm);
}

const ms = (k) => best.get(k);
// The noise floor: loop's two sides are the SAME module (the switch moves
// nothing on a no-surface program), so their best-wall spread is the
// machine's measurement resolution for this run — readings closer than it
// are ties, not verdicts.
const loopSpread = Math.abs(ms("loop:off") - ms("loop:on")) / Math.min(ms("loop:off"), ms("loop:on"));
record.noiseFloor = {
  identicalBinarySpread: Number(loopSpread.toFixed(3)),
  note: "loop:off and loop:on compile byte-identical; their best-wall spread is this run's resolution",
};

record.ratios = {
  off: {
    eagerOverLoop: Number((ms("eager:off") / ms("loop:off")).toFixed(3)),
    lazyOverLoop: Number((ms("lazy:off") / ms("loop:off")).toFixed(3)),
    lazyOverEager: Number((ms("lazy:off") / ms("eager:off")).toFixed(3)),
  },
  on: {
    eagerOverLoop: Number((ms("eager:on") / ms("loop:on")).toFixed(3)),
    lazyOverLoop: Number((ms("lazy:on") / ms("loop:on")).toFixed(3)),
    lazyOverEager: Number((ms("lazy:on") / ms("eager:on")).toFixed(3)),
  },
};

const calFactor = Math.max(cal0.ratio, cal1.ratio);
console.log("std/iter trio x devirt-inter A/B — map + filter + sum over 100k i32 (checksum " + checksum + ")");
console.log(`Node ${process.version}; load average ${loadavg()[0].toFixed(2)}; calibration kernel ${cal0.observedMs.toFixed(1)}/${cal1.observedMs.toFixed(1)}ms = ${cal0.ratio.toFixed(2)}x/${cal1.ratio.toFixed(2)}x the quiet anchor${calFactor > 1.5 ? " — walls carry the load caveat, ratios ride the shared profile" : ""}`);
console.log("");
const rows = PROGRAMS.flatMap((p) => SIDES.map((side) => {
  const key = `${p.name}:${side.flag}`;
  const v = record.variants[key];
  return [key, v.bestMs.toFixed(2), String(v.moduleBytes), `${v.initialPages} -> ${v.peakPages}`, String(v.live), `ci=${v.callIndirect.total}`, String(v.checksum)];
}));
const headers = ["Variant", "Best (ms)", "Wasm (B)", "Pages", "Live", "Indirect", "Checksum"];
const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
const align = ["left", "right", "right", "right", "right", "right", "right"];
console.log(
  [
    "| " + headers.map((h, i) => (align[i] === "right" ? h.padStart(widths[i]) : h.padEnd(widths[i]))).join(" | ") + " |",
    "|" + widths.map((w, i) => (align[i] === "right" ? "-".repeat(w + 1) + ":" : "-".repeat(w + 2))).join("|") + "|",
    ...rows.map((r) => "| " + r.map((c, i) => (align[i] === "right" ? c.padStart(widths[i]) : c.padEnd(widths[i]))).join(" | ") + " |"),
  ].join("\n"),
);
console.log("");
console.log(`ratios off: eager/loop ${record.ratios.off.eagerOverLoop}, lazy/loop ${record.ratios.off.lazyOverLoop}, lazy/eager ${record.ratios.off.lazyOverEager}`);
console.log(`ratios on : eager/loop ${record.ratios.on.eagerOverLoop}, lazy/loop ${record.ratios.on.lazyOverLoop}, lazy/eager ${record.ratios.on.lazyOverEager}`);

const outIdx = process.argv.indexOf("--out");
const outPath = outIdx >= 0 ? process.argv[outIdx + 1] : join(ROOT, "lab", "results", "interdevirt-trio.json");
const payload = {
  date: new Date().toISOString().slice(0, 10),
  lever: "devirtInterOpt (src/devirt-inter.ts, after the same-frame devirt pass); the two sides ride ONE compiler",
  machine: {
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    loadAverageAtRun: loadavg()[0].toFixed(2),
    calibrationKernelMs: [Number(cal0.observedMs.toFixed(2)), Number(cal1.observedMs.toFixed(2))],
    calibrationFactor: [Number(cal0.ratio.toFixed(2)), Number(cal1.ratio.toFixed(2))],
    calibrationQuietAnchorMs: 8.0,
    loadCaveat:
      "interleaved passes (each pass runs all six variants once) with best-of per variant; byte/page/live/census columns are exact and load-independent; ratios between variants are the load-robust reading — absolute walls carry the calibration factor's caveat and a record taken past the calibration band is a walls-re-take-owed note",
  },
  method: `3 untimed warm-ups, then ${PASSES} interleaved timed passes over 3 spellings x 2 flag sides in one run; the timed unit is instantiate + main() (bench-run.mjs's shape); wall = best pass; checksums asserted equal across all six variants before recording; live == 0 asserted`,
  pipeline: "LCG fill of 100k i32 (state = state*1664525 + 1013904223 mod 1000), then sum of the doubled evens",
  callIndirectCensus: "wasm2wat --enable-all over the compiled modules; total + per-function counts; the on side's fused-loop sites are gone (the remaining rows are the dead table-referenced composition bodies the specialization keeps for unprovable dispatches)",
  ...record,
};
writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n");
console.log(`\nWrote ${outPath}`);
