// The vectorizer's env-bridge lookup A/B (lab-only): the env-bridge
// fallback's per-miss whole-environment scan cured with a per-node reverse
// index (PEnv.firstSlotOfValue), proven with one-process interleaved pairs.
//
// One process, both implementations: the pristine pre-cure pass
// (dist/src/oir/vec-old.js, a build-artifact copy of the pre-cure pass) and
// the cured pass (dist/src/oir/vec.js) run side by side on identically
// built pre-vectorize IRs — the shipped pipeline driven through
// runPassPipeline with the resolved order split at oir-vectorize, so the
// prefix and the suffix are exactly the included passes at the speed tier.
//
// 1. Differential: every corpus entry (the kernels tests' big compiles,
//    the vec-heavy examples, and the pathological env shapes) compiles
//    through both passes; both finished modules (rc verify -> emit) must be
//    BYTE-IDENTICAL and the two remark streams deep-equal (the decisions'
//    own surface: vectorized/width/family/shape/guards and every refusal
//    reason).
// 2. Pathological timing: the env-size sweep — one kernel function holding
//    K live arrays and M counting loops whose every site misses the bridge
//    fast path (a join-produced offset base whose block argument's slot is
//    fresh), so each site's lookup walks the whole environment. Rounds
//    interleaved old/new with the order alternating, fresh pre-vectorize IR
//    per run (the build is outside every timed window; the timed window is
//    vectorizeOnOir alone — both arms pay the same lowerToOir conversion
//    inside it, so the pairs' delta is the recognition side), min per side
//    the load-robust estimator. NO absolute wall claims: the machine runs
//    many concurrent agents; only the within-process interleaved ratios
//    speak.
// 3. Standard set: the same interleaved protocol over the kernels tests'
//    big compiles and the vec-heavy examples — the compile-shape guard that
//    the cure costs nothing where the misses never happen (the ratio reads
//    ~1.0 there).
//
// Usage: node lab/vecidx-ab.mjs [--rounds R] [--diff-only] [--timing-only]
//               [--json lab/results/vecidx-ab.json]
//
// The old side rides dist/src/oir/vec-old.js (dist/ is untracked, so a
// clean build wipes it). Regenerate it for a re-run from the pre-cure
// source (master 735293695's packages/compiler/src/oir/vec.ts, the scan
// form): check that revision's file out, run the compiler package's build,
// copy dist/src/oir/vec.js to dist/src/oir/vec-old.js, restore the cured
// source, rebuild again.

import { performance } from "node:perf_hooks";
import os from "node:os";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve as pathResolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = pathResolve(LAB, "..");
const DIST = pathResolve(REPO, "packages/compiler/dist/src");
const TESTS = pathResolve(REPO, "tests/kernels");
const EXAMPLES = pathResolve(REPO, "examples");

const { parse } = await import(pathToFileURL(join(DIST, "parser.js")).href);
const { checkModule } = await import(pathToFileURL(join(DIST, "checker.js")).href);
const { buildProject } = await import(pathToFileURL(join(DIST, "project.js")).href);
const { lowerModule } = await import(pathToFileURL(join(DIST, "lower.js")).href);
const { buildPipeline, runPassPipeline, pipelineConfigOf } = await import(
  pathToFileURL(join(DIST, "pipeline.js")).href
);
const { emitWasm } = await import(pathToFileURL(join(DIST, "wasm/emit.js")).href);

// The two sides of the A/B.
const OLD = await import(pathToFileURL(join(DIST, "oir/vec-old.js")).href);
const NEW = await import(pathToFileURL(join(DIST, "oir/vec.js")).href);
const OLD_RUN = OLD.vectorizeOnOir;
const NEW_RUN = NEW.vectorizeOnOir;

const { diskResolver } = await import(
  pathToFileURL(join(REPO, "tools/import-resolver.mjs")).href
);
const { repoDependencyTable } = await import(
  pathToFileURL(join(REPO, "tools/package-catalog.mjs")).href
);

const arg = (flag) => {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : undefined;
};
const hasFlag = (flag) => process.argv.includes(flag);
const ROUNDS = Number(arg("--rounds") ?? 5);
const DIFF_ONLY = hasFlag("--diff-only");
const TIMING_ONLY = hasFlag("--timing-only");
const PATHOLOGICAL_ONLY = hasFlag("--pathological-only");
const JSON_OUT = arg("--json");

const now = () => performance.now();

// ------------------------------------------------------- the pipeline ----

const config = pipelineConfigOf({ opt: "speed", vectorizeReport: true });
const names = buildPipeline(config).map((p) => p.name);
const vecIdx = names.indexOf("oir-vectorize");
if (vecIdx < 0) throw new Error("oir-vectorize is not in the resolved pipeline");
const PRE = names.slice(0, vecIdx);
const POST = names.slice(vecIdx + 1);

function checkOf(source, opts) {
  if (opts?.resolve === undefined) {
    const parsed = parse(source);
    const checked = checkModule(parsed.module, parsed.diagnostics, {});
    if (!checked.ok) {
      throw new Error(
        `check failed: ${checked.diagnostics.slice(0, 4).map((d) => `${d.code}: ${d.message}`).join("; ")}`,
      );
    }
    return checked;
  }
  const project = buildProject(source, opts);
  if (!project.check.ok) {
    throw new Error(
      `check failed: ${project.check.diagnostics.slice(0, 4).map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
  }
  return project.check;
}

function preVec(source, opts) {
  const checked = checkOf(source, opts);
  const ir = lowerModule(checked, {
    ...(opts?.source !== undefined ? { source: opts.source } : {}),
    ...(opts?.path !== undefined ? { path: opts.path } : {}),
  });
  runPassPipeline(ir, config, undefined, undefined, { only: PRE });
  return ir;
}

function finish(ir, opts) {
  const outputs = runPassPipeline(ir, config, undefined, undefined, { only: POST });
  if (outputs.rcVerify !== undefined && !outputs.rcVerify.ok) {
    throw new Error("rc verify failed");
  }
  return emitWasm(ir, opts?.path, opts?.build);
}

const bytesEqual = (a, b) =>
  a.length === b.length && a.every((v, i) => v === b[i]);
const remarksEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------- the corpus ---

function stdScope(dir) {
  return [{ dir, dependencies: repoDependencyTable() }];
}
const diskResolve = diskResolver();

function kernelsEntry(name) {
  const file = join(TESTS, `${name}.test.rho`);
  return {
    name: `kernels/${name}`,
    source: readFileSync(file, "utf8"),
    opts: { path: file, resolve: diskResolve, scopes: stdScope(TESTS) },
  };
}

function exampleEntry(name) {
  const file = join(EXAMPLES, `${name}.rho`);
  return {
    name: `examples/${name}`,
    source: readFileSync(file, "utf8"),
    opts: { path: file, resolve: diskResolve, scopes: stdScope(EXAMPLES) },
  };
}

/** The pathological env shape: one kernel function holding K live arrays
 * (heap rows the const fold cannot dissolve — the env-size lever) and M
 * counting loops whose every site reads at a join-produced offset base
 * `b0 + j` (a block argument whose slot is fresh — every bridge lookup
 * misses the fast path), G reads per loop statement before the one store
 * (the alias law never fires). The arrays come FIRST, so the base scalars'
 * stamps sit at the end of flat()'s first-definition order and each scan
 * walks nearly the whole environment before its hit. */
function envShape(k, loops, gets) {
  const parts = [];
  parts.push("fn kernel(mut out: Array[f64], c: Array[f64], flag: i32) -> bool {");
  parts.push("  let n = c.len();");
  for (let i = 0; i < k; i++) {
    parts.push(`  let mut x${i}: Array[f64] = Array.new(n + 64, 1.0);`);
  }
  parts.push("  let mut b0 = 8;");
  parts.push("  if flag > 0 { b0 = 16; } else { b0 = 24; }");
  for (let l = 0; l < loops; l++) {
    parts.push("  let mut j = 0;");
    parts.push("  while j < n {");
    const reads = [];
    for (let g = 0; g < gets; g++) {
      const arr = (l * (gets + 1) + g) % k;
      reads.push(`x${arr}[b0 + j]`);
    }
    const last = (l * (gets + 1) + gets) % k;
    reads.push(`x${last}[b0 + j]`);
    parts.push(`    out[b0 + j] = (${reads.slice(0, gets).join(" + ")}) * 1.25 + ${reads[gets]};`);
    parts.push("    j += 1;");
    parts.push("  }");
  }
  parts.push("  out[0] = out[0] + c[0];");
  parts.push("  out[0] > -1.0e300");
  parts.push("}");
  parts.push("fn main() -> i32 { 0 }");
  return {
    name: `env-shape/k${k}-m${loops}-g${gets}`,
    source: parts.join("\n") + "\n",
    opts: undefined,
    shape: { k, loops, gets },
  };
}

const STD_ENTRIES = [
  kernelsEntry("surface"),
  kernelsEntry("into"),
  kernelsEntry("widths"),
  kernelsEntry("api"),
  exampleEntry("nn-train"),
  exampleEntry("fixed-arrays"),
  exampleEntry("video-write"),
];

const SWEEP = [
  { k: 250, loops: 200, gets: 25 },
  { k: 1000, loops: 200, gets: 25 },
  { k: 4000, loops: 200, gets: 25 },
];

// ------------------------------------------------------- differential ----

const load = () => os.loadavg();
const loadStart = load();
const diffRows = [];
if (!TIMING_ONLY) {
  const entries = [...STD_ENTRIES, ...SWEEP.map(({ k, loops, gets }) => envShape(k, loops, gets))];
  for (const item of entries) {
    const a = preVec(item.source, item.opts);
    const b = preVec(item.source, item.opts);
    const remarksA = [];
    const remarksB = [];
    OLD_RUN(a, remarksA);
    NEW_RUN(b, remarksB);
    const bytesA = finish(a, item.opts);
    const bytesB = finish(b, item.opts);
    const identical = bytesEqual(bytesA, bytesB);
    const remarksSame = remarksEqual(remarksA, remarksB);
    diffRows.push({
      name: item.name,
      bytes: bytesA.length,
      byteIdentical: identical,
      remarksIdentical: remarksSame,
      remarks: remarksA.length,
      vectorized: remarksA.filter((r) => r.vectorized).length,
    });
    console.log(
      `diff ${item.name.padEnd(28)} bytes=${String(bytesA.length).padStart(7)} ` +
        `byteIdentical=${identical} remarksIdentical=${remarksSame} (remarks ${remarksA.length}, vec ${diffRows[diffRows.length - 1].vectorized})`,
    );
    if (!identical || !remarksSame) {
      console.error(`DIVERGENCE on ${item.name}`);
      process.exitCode = 1;
    }
  }
}

// ---------------------------------------------------- interleaved A/B ----

async function timeSide(run, source, opts) {
  const ir = preVec(source, opts);
  const remarks = [];
  const t = now();
  run(ir, remarks);
  return { ms: now() - t, remarks: remarks.length };
}

const timingRows = [];
if (!DIFF_ONLY) {
  const plans = [
    ...SWEEP.map(({ k, loops, gets }) => ({
      label: `env-shape/k${k}-m${loops}-g${gets}`,
      source: envShape(k, loops, gets).source,
      opts: undefined,
      pathological: true,
      shape: { k, loops, gets },
    })),
    ...(PATHOLOGICAL_ONLY
      ? []
      : STD_ENTRIES.map((e) => ({ label: e.name, source: e.source, opts: e.opts, pathological: false }))),
  ];
  for (const plan of plans) {
    const sides = { old: [], new: [] };
    for (let r = 0; r < ROUNDS; r++) {
      const firstIsOld = r % 2 === 0;
      const order = firstIsOld
        ? [["old", OLD_RUN], ["new", NEW_RUN]]
        : [["new", NEW_RUN], ["old", OLD_RUN]];
      for (const [impl, run] of order) {
        if (globalThis.gc) globalThis.gc();
        const { ms, remarks } = await timeSide(run, plan.source, plan.opts);
        sides[impl].push(Math.round(ms * 10) / 10);
        plan.remarks = remarks;
      }
    }
    const min = (arr) => Math.min(...arr);
    const row = {
      label: plan.label,
      pathological: plan.pathological,
      shape: plan.shape,
      rounds: ROUNDS,
      oldMinMs: min(sides.old),
      newMinMs: min(sides.new),
      oldAll: sides.old,
      newAll: sides.new,
      remarks: plan.remarks,
    };
    row.ratioOldOverNew = Math.round((row.oldMinMs / row.newMinMs) * 100) / 100;
    row.newShareOfOld = Math.round((row.newMinMs / row.oldMinMs) * 1000) / 10;
    timingRows.push(row);
    console.log(
      `ab   ${plan.label.padEnd(28)} old ${row.oldMinMs.toFixed(1)}ms  new ${row.newMinMs.toFixed(1)}ms  ` +
        `old/new ${row.ratioOldOverNew}x  (old ${JSON.stringify(row.oldAll)}, new ${JSON.stringify(row.newAll)})`,
    );
  }
}

// -------------------------------------------------------------- report --

const payload = {
  record: "the vectorizer's env-bridge fallback lookup A/B: the per-miss whole-environment scan cured with PEnv.firstSlotOfValue's reverse index",
  date: new Date().toISOString().slice(0, 10),
  tree: `lane-vecidx (worktree rerecord), cure commit d229d1d01 on master 735293695`,
  method:
    "one process, both implementations: the pristine pre-cure pass (dist/src/oir/vec-old.js) and the cured pass (dist/src/oir/vec.js) on identically built pre-vectorize IRs (the shipped pipeline runPassPipeline-split at oir-vectorize; the prefix and suffix are exactly the included passes at the speed tier). Differential: both finished modules byte-compared and both remark streams deep-equal. Timing: rounds interleaved old/new, order alternating, fresh pre-vectorize IR per run outside every timed window; the timed window is vectorizeOnOir alone — both arms pay the same lowerToOir conversion inside it, so the pairs' delta is the recognition side the cure touches; min per side the load-robust estimator. Ratios only, never absolutes.",
  pathologicalShape:
    "one kernel function holding K live f64 arrays (heap rows the const fold cannot dissolve — the env-size lever) and M counting loops; each loop's body is one statement of G array reads at a join-produced offset base `b0 + j` (a block argument whose slot is fresh, so every bridge lookup misses the fast path) before the one store (the alias law never fires). The arrays are declared before the base scalars, so their slots hold the env's earliest first-definition stamps and every fallback scan walks nearly the whole environment before its hit — misses x env-size, the class the cure replaces.",
  standardSetNote:
    "the standard entries' env nodes are small (tens of rows) and most lookups hit the fast path, so the ratio there is the no-regression guard, not a win; the pathology lives in the env-shape rows.",
  baselineNote:
    "the vec legs' pass/fail partition is identical pre/post-cure on this tree: 191/219 pass with the same 28 named pins red on both sides — those pins' drift is master's own (a landed-WIP-era expectation set), owned by the example lane's in-flight compiler-bug bisect, not this cure; vec-reasons (the refusal-vocabulary census) is green on both sides.",
  gc: typeof globalThis.gc === "function",
  rounds: ROUNDS,
  machine: {
    platform: `${os.platform()} ${os.arch()}`,
    node: process.version,
    cpus: os.cpus().length,
  },
  load_1m_start: loadStart,
  load_1m_end: load(),
  differential: diffRows,
  timing: timingRows,
};

if (JSON_OUT !== undefined) {
  writeFileSync(JSON_OUT, JSON.stringify(payload, null, 1) + "\n");
  console.log(`wrote ${JSON_OUT}`);
}
