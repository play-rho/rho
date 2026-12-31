// Memory-audit runner for the rho wasm linear-memory footprint.
//
// Compiles every probe under lab/mem/probes/ (plus the real-workload examples
// named below) through the real pipeline, instantiates each in Node, and
// reports per program:
//   - module bytes   — the compiled .wasm size
//   - initial pages  — memory.buffer.byteLength BEFORE main() runs
//   - peak pages     — memory.buffer.byteLength AFTER main() returns (wasm
//                      memory never shrinks, so the post-run size IS the peak
//                      ever reached; page-quantized, 64 KiB per page)
//   - live objects   — __rho_live_objects() after main() (expect 0; nonzero
//                      would be a leak the claimcheck leak law would catch)
//   - wall ms        — LOAD-CAVEATED (shared machine); every byte/page/live
//                      number is exact and load-independent
//
// The verdict, probes only: the exit status — main()'s return IS the exit
// code, 0 means every in-code pin held (comments carry prose; the checks
// live in the probe code) — plus the leak law live == 0, flagged as CHECK
// when either fails. When both halves of the 30/31 method-sugar pair are
// in the run, their behavior columns (ret, stdout, initial/peak pages,
// live) must match — the pair law behind the sugar tripwire; a mismatch
// exits 1. Module bytes are never compared across the pair (position data
// and the embedded program name ride in them). The workload examples are
// measured here, not judged; their behavior is pinned by the example test
// suites.
//
//   node lab/mem/run.mjs                 # table to stdout
//   node lab/mem/run.mjs --save lab/mem/results/run.json
//   node lab/mem/run.mjs --only 01-str   # substring filter on program names
//
// Workload examples compile with the CLI's disk resolver (import "std/x"
// resolves against the repository root), exactly like tools/examples.test.mjs.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import os from "node:os";
import { execSync } from "node:child_process";
import {
  compileProject,
  instantiateRho,
} from "../../packages/compiler/dist/src/index.js";
import { diskResolver, stdScopes } from "../../tools/import-resolver.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const PAGE = 65536;

// Per-probe analytic facts for the bytes-per-object column. `count` is the
// dominant live population; `lawBytes` is the per-object heap cost the source
// layout law predicts (header 12 + payload, class-rounded; see the README's
// "Layout as built"). The MEASURED column divides the peak delta over
// baseline by count; it reads slightly ABOVE lawBytes because the peak also
// carries the keep-array's own doubling chain and the grow policy's page
// slack — the README explains the exact gap.
const POPULATIONS = {
  "01-str21-100k": { count: 100000, lawBytes: 48 },
  "02-str109-100k": { count: 100000, lawBytes: 160 },
  // The struct probes carry their INLINE element laws since the
  // unboxed-element landing: a plain struct rides Array[T] at its stride
  // (S1 = 4, S3 = 12, S8 = 32 — no object, no slot word), so the law
  // column states the stride, and the push-built rows' measured B/obj
  // reads the doubling ladder + grow staircase on top of it (the boxed
  // era's law read object + slot; the ladder shape is the same geometric
  // sum both eras speak).
  "03-struct1-50k": { count: 50000, lawBytes: 4 },
  "04-struct3-50k": { count: 50000, lawBytes: 12 },
  "05-struct8-50k": { count: 50000, lawBytes: 32 },
  "06-bigarray-65536": { count: 65536, lawBytes: 8 },
  "07-bigarray-65537": { count: 65537, lawBytes: 8 },
  "08-bytes-prealloc-64k": { count: 65536, lawBytes: 1.0 },
  "09-closure2-50k": { count: 50000, lawBytes: 24 },
  "10-map-i32-10k": { count: 10000, lawBytes: 21 },
  "11-map-string-10k": { count: 10000, lawBytes: 47 },
  "12-set-i32-10k": { count: 10000, lawBytes: 21 },
  "13-option1-100k": { count: 100000, lawBytes: 16 },
  "14-option3-100k": { count: 100000, lawBytes: 52 },
  "15-result1-100k": { count: 100000, lawBytes: 16 },
  "16-str-append-64k": { count: 0, lawBytes: 0 },
  "17-churn-mixed-200k": { count: 0, lawBytes: 0 },
  // Round two: 18/19 carry the inline 32 B stride (the P particle rides
  // Array[P] unboxed since the landing — the law was the 48 B boxed
  // object). 20 carries the nullable-pointer repr's own law: the Some
  // wrapper is gone (Option[S3] takes the niche — 0 is None, the payload
  // pointer is Some), so the element is the pointee alone (24 B, one
  // object per element; the pre-niche law was wrapper 16 + pointee 24 =
  // 40, two objects per element).
  "18-particles-struct-100k": { count: 100000, lawBytes: 32 },
  "19-particles-prealloc-100k": { count: 100000, lawBytes: 32 },
  "20-option-struct-100k": { count: 100000, lawBytes: 24 },
  // Round three: the new-surface probes. 21 walks 100k field slots — the
  // per-iteration views are three words and law ZERO extra bytes (4 =
  // the array slot the data itself pays). 22's population is the 1000
  // kept snapshot rows (24 B object + 400 B payload in the 512 B class
  // + 4 B slot in the rows array = 540 B/row). 23/24 own two 100k slot
  // arrays; the compare adds nothing. 25's per-key law: 24 B Bytes
  // object + 8 B payload in the 16 B class + 4 B slot = 44; 26's:
  // align8(20+8) = 32 B string block + 4 B slot = 36. 27-29 hold the
  // root array only (law = the 4 B slots); the lazy pipeline's few
  // structs/closures are sub-page. 30/31 peak on root + one 50k
  // intermediate (filter phase): 6 B of slots per input element.
  "21-fieldpath-view-rows-100k": { count: 100000, lawBytes: 4 },
  "22-rows-owning-snapshot-100k": { count: 1000, lawBytes: 540 },
  "23-region-eq-view-100k": { count: 200000, lawBytes: 4 },
  "24-region-eq-handloop-100k": { count: 200000, lawBytes: 4 },
  "25-bytes-sort-100k": { count: 100000, lawBytes: 44 },
  "26-string-sort-100k": { count: 100000, lawBytes: 36 },
  "27-lazy-fma-100k": { count: 100000, lawBytes: 4 },
  "28-handloop-fma-100k": { count: 100000, lawBytes: 4 },
  "29-lazy-take-dropmost-100k": { count: 100000, lawBytes: 4 },
  "30-sugar-pipeline-100k": { count: 100000, lawBytes: 6 },
  "31-qualified-pipeline-100k": { count: 100000, lawBytes: 6 },
};

// The real-workload examples the audit measures.
const WORKLOADS = [
  "examples/word-frequency.rho",
  "examples/image-pipeline.rho",
  "examples/compress.rho",
  "examples/bigint-counting.rho",
];

// The import machinery the CLI and tools/examples.test.mjs register: the
// repo's dependency table (the builtin std plus the @rho-libs sources —
// the resolver pulls only the modules a program actually imports) behind
// the shared disk resolver. The resolver is load-bearing: a std unit that
// became a directory module (its `mod.rho` plus sibling files) must answer
// with the whole merged tree — a bare readFileSync string answer hides the
// siblings and strands their pub functions undefined (E0224 in the probes
// that import std), exactly the drift the shared resolver's header warns
// against.
const resolveStd = diskResolver();
const STD_SCOPES = stdScopes(join(ROOT, "examples"));

async function measureProgram(label, src, displayPath, useResolver, judged) {
  const opts = { path: displayPath };
  if (useResolver) {
    opts.resolve = resolveStd;
    opts.scopes = STD_SCOPES;
  }
  const project = compileProject(src, opts);
  const result = project.result;
  const errors = (result.ok === false ? result.diagnostics : result.diagnostics ?? []).filter(
    (d) => d.severity === "error",
  );
  if (errors.length > 0 || !result.wasm) {
    throw new Error(
      `${label}: compile errors: ` +
        errors.map((d) => `${d.code ?? ""} ${d.message}`).join("; "),
    );
  }
  const moduleBytes = result.wasm.length;

  const stdout = [];
  let mem = null;
  // Captured writes ride in the result as `stdoutText` so the 30/31
  // method-sugar pair check can compare the pair's stdout columns (the
  // probes print nothing today; a future printing probe is judged here).
  const write = (t) => {
    stdout.push(t);
  };
  const inst = await instantiateRho(result.wasm.slice(), write);
  mem = inst.exports.memory;
  const initialPages = mem.buffer.byteLength / PAGE;

  const t0 = performance.now();
  const ret = inst.exports.main();
  const wallMs = performance.now() - t0;

  const peakPages = mem.buffer.byteLength / PAGE;
  const live = inst.exports.__rho_live_objects();

  // The verdict: the exit status judges (main returned 0 = every in-code pin
  // held) and the leak law demands live == 0. A probe that prints its own
  // verdict lines can have them checked against the captured stdout here —
  // none do today.
  const exitOk = !judged || ret === 0;
  return {
    label,
    moduleBytes,
    initialPages,
    peakPages,
    peakMiB: +((peakPages * PAGE) / 1048576).toFixed(2),
    live,
    ret,
    judged,
    exitOk,
    stdoutText: stdout.join(""),
    wallMs: +wallMs.toFixed(1),
  };
}

// --- main flow ---------------------------------------------------------------

const argv = process.argv;
const saveIdx = argv.indexOf("--save");
const savePath = saveIdx >= 0 ? argv[saveIdx + 1] : null;
const onlyIdx = argv.indexOf("--only");
const only = onlyIdx >= 0 ? argv[onlyIdx + 1] : null;

const probeDir = join(HERE, "probes");
const programs = [];
if (existsSync(probeDir)) {
  for (const f of readdirSync(probeDir).filter((f) => f.endsWith(".rho")).sort()) {
    const label = f.replace(/\.rho$/, "");
    if (only && !label.includes(only)) continue;
    programs.push({
      label,
      src: readFileSync(join(probeDir, f), "utf8"),
      displayPath: join(ROOT, "lab", "mem", "probes", f),
      // Probes may import std (round three's sort/iter/sugar probes do);
      // the resolver+scopes are inert for the probes without imports.
      useResolver: true,
      // Probes are judged: the exit status (their in-code pins) + live == 0.
      judged: true,
    });
  }
}
for (const w of WORKLOADS) {
  const label = w.split("/").pop().replace(/\.rho$/, "");
  if (only && !label.includes(only)) continue;
  programs.push({
    label,
    src: readFileSync(join(ROOT, w), "utf8"),
    displayPath: join(ROOT, w),
    useResolver: true,
    // The workload examples are measured here, not judged — the example
    // test suites pin their behavior.
    judged: false,
  });
}

const results = [];
for (const p of programs) {
  const r = await measureProgram(p.label, p.src, p.displayPath, p.useResolver, p.judged);
  results.push(r);
  const flag =
    !r.exitOk || r.live !== 0
      ? `  <-- CHECK (exit ${r.ret}, live ${r.live})`
      : "";
  console.log(
    `${r.label.padEnd(24)} module ${String(r.moduleBytes).padStart(6)} B` +
      `  init ${r.initialPages}p  peak ${String(r.peakPages).padStart(4)}p (${String(
        r.peakMiB,
      ).padStart(6)} MiB)` +
      `  live ${r.live}  ret ${r.ret}  wall ${String(r.wallMs).padStart(7)} ms${flag}`,
  );
}

// Delta vs baseline + measured bytes/object for the population probes.
const baseline = results.find((r) => r.label === "00-baseline");
if (baseline) {
  console.log("\nPer-object accounting (peak delta over 00-baseline):");
  console.log("  label                     count   law B/obj   measured B/obj");
  for (const r of results) {
    const pop = POPULATIONS[r.label];
    if (!pop || pop.count === 0) continue;
    const deltaBytes = (r.peakPages - baseline.peakPages) * PAGE;
    const perObj = (deltaBytes / pop.count).toFixed(2);
    console.log(
      `  ${r.label.padEnd(24)} ${String(pop.count).padStart(6)}  ${String(
        pop.lawBytes,
      ).padStart(11)}  ${perObj.padStart(15)}`,
    );
  }
}

// The 30/31 method-sugar pair law: the sugar is a resolution-time rewrite
// (both spellings resolve to the same calls), so the pair must measure
// identically everywhere behavior is defined — ret, stdout, initial/peak
// pages, live. Module bytes are deliberately NOT compared: they ride
// per-file source-position data and the embedded program name, so
// spelling-neutral source edits move them with zero code change. A column
// mismatch means the sugar rewrite started lowering differently; the
// script exits 1 so the tripwire cannot fail quietly. Wall ms is excluded
// by design (load-caveated).
const PAIR_LABELS = ["30-sugar-pipeline-100k", "31-qualified-pipeline-100k"];
const pair = PAIR_LABELS.map((l) => results.find((r) => r.label === l));
if (pair.every(Boolean)) {
  const [a, b] = pair;
  const columns = [
    ["ret", a.ret, b.ret],
    ["stdout", a.stdoutText, b.stdoutText],
    ["initial pages", a.initialPages, b.initialPages],
    ["peak pages", a.peakPages, b.peakPages],
    ["live", a.live, b.live],
  ];
  console.log("\nMethod-sugar pair (30 vs 31) — behavior columns:");
  let pairOk = true;
  for (const [name, x, y] of columns) {
    const ok = x === y;
    pairOk = pairOk && ok;
    console.log(
      `  ${name.padEnd(14)} ${JSON.stringify(x)} vs ${JSON.stringify(y)}${ok ? "" : "  <-- CHECK (pair law)"}`,
    );
  }
  if (!pairOk) {
    console.error(
      "method-sugar pair law failed: 30 and 31 diverged in a behavior column",
    );
    process.exitCode = 1;
  }
}

if (savePath) {
  mkdirSync(dirname(savePath), { recursive: true });
  let gitHead = "unknown";
  try {
    gitHead = execSync("git rev-parse --short HEAD", { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    // not a git checkout; keep "unknown"
  }
  const payload = {
    date: new Date().toISOString().slice(0, 10),
    machine: `${os.platform()} ${os.arch()} ${os.cpus()[0]?.model ?? "?"}`,
    node: process.version,
    gitHead,
    note: "pages/bytes/live exact and load-independent; wall ms load-caveated (shared machine)",
    results,
  };
  writeFileSync(savePath, JSON.stringify(payload, null, 2) + "\n");
  console.log(`\nsaved ${savePath}`);
}
