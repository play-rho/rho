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
//   node lab/mem/run.mjs                 # table to stdout
//   node lab/mem/run.mjs --save lab/mem/results/run.json
//   node lab/mem/run.mjs --only 01-str   # substring filter on program names
//
// Workload examples compile with the CLI's disk resolver (import "std/x"
// resolves against the worktree root), exactly like tools/examples.test.mjs.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import os from "node:os";
import { execSync } from "node:child_process";
import {
  compileProject,
  instantiateRho,
} from "../../packages/compiler/dist/src/index.js";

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
  "03-struct1-50k": { count: 50000, lawBytes: 16 },
  "04-struct3-50k": { count: 50000, lawBytes: 24 },
  "05-struct8-50k": { count: 50000, lawBytes: 48 },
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
  // Round two: 18/19 carry the 48 B P object (the 4 B slot is prose, like
  // 03-05); 20 carries wrapper 16 + pointee 24 (two objects per element).
  "18-particles-struct-100k": { count: 100000, lawBytes: 48 },
  "19-particles-prealloc-100k": { count: 100000, lawBytes: 48 },
  "20-option-struct-100k": { count: 100000, lawBytes: 40 },
};

// The real-workload examples the audit re-baselines (mission list).
const WORKLOADS = [
  "examples/25-word-frequency.rho",
  "examples/40-image-pipeline.rho",
  "examples/48-compress.rho",
  "examples/68-bigint.rho",
];

function resolveImport(path, importingFile) {
  try {
    return readFileSync(resolve(dirname(resolve(importingFile)), path), "utf8");
  } catch {
    return null; // fall through to the `std` dependency scope
  }
}

// The `std` dependency scope the CLI and tools/examples.test.mjs register:
// an example's `import "std/x"` routes to the repo's std/ directory.
const STD_SCOPES = [
  { dir: join(ROOT, "examples"), dependencies: [{ name: "std", root: join(ROOT, "std") }] },
];

function parseExpect(src) {
  const expect = [];
  const expectPrint = [];
  for (const line of src.split("\n", 12)) {
    let m = line.match(/^\/\/ expect:\s*(.+)$/);
    if (m) expect.push(m[1].trim());
    m = line.match(/^\/\/ expect-print:\s*(.+)$/);
    if (m) expectPrint.push(m[1].trim());
  }
  return { expect, expectPrint };
}

async function measureProgram(label, src, displayPath, useResolver) {
  const { expect, expectPrint } = parseExpect(src);
  const opts = { path: displayPath };
  if (useResolver) {
    opts.resolve = resolveImport;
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
  const write = (t) => {
    stdout.push(t);
    void mem; // the write callback fires mid-run; kept for future phase probes
  };
  const inst = await instantiateRho(result.wasm.slice(), write);
  mem = inst.exports.memory;
  const initialPages = mem.buffer.byteLength / PAGE;

  const t0 = performance.now();
  const ret = inst.exports.main();
  const wallMs = performance.now() - t0;

  const peakPages = mem.buffer.byteLength / PAGE;
  const live = inst.exports.__rho_live_objects();
  const out = stdout.join("");

  const printFail = expectPrint.filter((line) => !out.includes(line));
  const retOk =
    expect.length === 0 || expect.some((e) => String(Number(e)) === String(ret));
  return {
    label,
    moduleBytes,
    initialPages,
    peakPages,
    peakMiB: +((peakPages * PAGE) / 1048576).toFixed(2),
    live,
    ret,
    expect: expect.join(" | "),
    retOk,
    printOk: printFail.length === 0,
    printFail,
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
      useResolver: false,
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
  });
}

const results = [];
for (const p of programs) {
  const r = await measureProgram(p.label, p.src, p.displayPath, p.useResolver);
  results.push(r);
  const flag =
    !r.retOk || !r.printOk || r.live !== 0
      ? `  <-- CHECK (ret ${r.ret} expect ${r.expect}, live ${r.live}${
          r.printFail.length ? `, prints missing: ${r.printFail.join(" / ")}` : ""
        })`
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
