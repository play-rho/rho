// The constprop chain-flatten A/B (lab-only).
//
// One process, both implementations: the pre-lever pass
// (dist/src/constprop-base.js, a snapshot of the pass before the lever)
// and the lever pass (dist/src/constprop.js, the built sources) run side
// by side on identically built IRs. The lever: a resolution whose layer
// walk passes FLATTEN_CHAIN_LAYERS folds the walked chain's effective
// state into the querying layer's own tables (constprop.ts's
// flattenChain — binding, the join-true fresh set, the consts union,
// exact size; killed kept verbatim), so the layer's next reads and its
// descendants' walks answer in O(1) instead of re-walking. The profile
// ground truth (ARMS=20000 cpu-profile + a depth histogram probe): 56%
// of the pass's 239k resolutions on the big-match shape walk more than
// 16 layers (25% more than 64, avg ~60), at an 8% cache hit rate — the
// pins cannot serve them because a nested match chain gives every arm
// its own base.
//
// 1. Differential: every corpus entry compiles through both passes; both
//    finished modules must be BYTE-IDENTICAL, and both sides' rc balance
//    checks must pass.
// 2. Timing: kernels compiled whole per side per round, the side order
//    alternating per round, the calibration kernel read per round with
//    the 1-minute load beside it. The claimed reading is the
//    min-of-rounds constprop-window ratio (the propagateConstants call
//    alone) and the whole-compile ratio beside it; ABSOLUTE walls are
//    context only. When a round's calibration breaches the load factor
//    the verdict line says so and the walls are floors, not claims.
//
// Usage: node lab/constprop-flatten-ab.mjs [--rounds R] [--json OUT]
//
// The base side rides a build-artifact snapshot (dist/ is untracked, so
// a clean build wipes it). Regenerate for a re-run from the pre-lever
// source — the lever commit's parent, whose constprop.ts still resolved
// every read through the live chain: check that constprop.ts into the
// tree, `pnpm --filter @play-rho/compiler build`, copy
// dist/src/constprop.js to dist/src/constprop-base.js, restore the lever
// sources, rebuild again.

import { performance } from "node:perf_hooks";
import os from "node:os";
import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "packages/compiler/dist/src");

const arg = (flag) => {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : undefined;
};
const ROUNDS = Number(arg("--rounds") ?? 5);
const JSON_OUT = arg("--json");

const { parse } = await import(join(DIST, "parser.js"));
const { checkModule } = await import(join(DIST, "checker.js"));
const { buildProject } = await import(join(DIST, "project.js"));
const { lowerModule } = await import(join(DIST, "lower.js"));
const { eliminateTailRecursion } = await import(join(DIST, "tailrec.js"));
const { inlineFunctions } = await import(join(DIST, "inline.js"));
const { devirtualizeCalls } = await import(join(DIST, "devirt.js"));
const { elideBoundsChecks } = await import(join(DIST, "bounds.js"));
const { rewriteBulkFills } = await import(join(DIST, "bulkfill.js"));
const { rewriteBulkCopies } = await import(join(DIST, "bulkcopy.js"));
const { presizeComputedFills } = await import(join(DIST, "presize.js"));
const { unrollLcgRecurrences } = await import(join(DIST, "lcgunroll.js"));
const { unrollCountingLoops } = await import(join(DIST, "unroll.js"));
const { insertRc, verifyRcBalance } = await import(join(DIST, "rc.js"));
const { hoistInvariantAccess } = await import(join(DIST, "hoist.js"));
const { reduceInductionAddresses } = await import(join(DIST, "strength.js"));
const { coalesceTempLocals } = await import(join(DIST, "coalesce.js"));
const { calibrationReading, CALIBRATION_LOAD_FACTOR } = await import(join(DIST, "calibration.js"));
const { diskResolver } = await import(join(ROOT, "tools/import-resolver.mjs"));
const { repoDependencyTable } = await import(join(ROOT, "tools/package-catalog.mjs"));

// The lever side: the built sources. The base side: the pre-lever pass
// snapshot (only propagateConstants differs between the sides).
const { propagateConstants: propagateLever } = await import(join(DIST, "constprop.js"));
const { propagateConstants: propagateBase } = await import(join(DIST, "constprop-base.js"));
const { emitWasm: emit } = await import(join(DIST, "wasm/emit.js"));

const diskResolve = diskResolver();
const stdScope = (dir) => [{ dir, dependencies: repoDependencyTable() }];

function bigMatch(nArms) {
  const arms = Array.from({ length: nArms }, (_, i) => `    ${i} => { return ${i} * 3; }`).join("\n");
  return `fn classify(x: i32) -> i32 {\n  match x {\n${arms}\n    _ => { return -1; }\n  }\n}\nfn main() -> i32 { return classify(7); }`;
}
function loopMatchSource(arms) {
  let src = `fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(7);\n  let mut t = 0;\n  let x = 0;\n  let mut i = 0;\n  let n = a.len();\n  while i < n {\n    t += match x {\n`;
  for (let k = 0; k < arms; k++) src += `      ${k} => ${k % 100 === 0 ? "a.get(i)" : "t"},\n`;
  src += `      _ => 0,\n    };\n    i += 1;\n  }\n  t\n}\n`;
  return src;
}
function deepShell(depth) {
  // The flatten's own target shape: an opaque-condition nested-if chain
  // `depth` levels deep carrying an assignment at the bottom and a read
  // of the joined binding after — every resolution from the bottom walks
  // the whole chain, and the joins re-run the killed-at-join law over the
  // flattened deltas.
  const shells = Array.from({ length: depth }, (_, d) => `  if k >= ${d % 2} {`).join("\n");
  return `fn main() -> i32 {
  let mut k = 0;
  while k < 1 { k += 1; }
  let mut c = 0;
  let mut t = 0;
${shells}
  c = 5;
  t = c * 2;
${Array.from({ length: depth }, () => `  }`).join("\n")}
  let scaled = t + c;
  if scaled == 10 { 7 } else { 0 }
}`;
}
function manyFunctions(nFns) {
  const parts = [];
  for (let i = 0; i < nFns; i++) {
    parts.push(`fn compute_${i}(a: i32, b: i32) -> i32 {
  let x = a * ${i + 1} + b;
  let y = x % 1000;
  let mut acc = 0;
  for j in 0..y {
    if j % 3 == 0 { acc += j; } else if j % 3 == 1 { acc -= j / 2; } else { acc += j * 2; }
  }
  return acc + x - y;
}`);
  }
  const calls = Array.from({ length: nFns }, (_, i) => `  total += compute_${i}(i, ${i});`).join("\n");
  parts.push(`fn main() -> i32 {\n  let mut total = 0;\n  for i in 0..${nFns} {\n${calls}\n  }\n  return total;\n}`);
  return parts.join("\n\n");
}
function genericHeavy(nInstances) {
  const parts = [`struct Box[T] { v: T }`, `impl Box[T] { fn get(self) -> T { return self.v; } }`];
  const calls = [];
  for (let i = 0; i < nInstances; i++) {
    parts.push(`fn wrap_${i}(x: i32) -> i32 {\n  let b = Box[i32] { v: x + ${i} };\n  let s = "v=${i}";\n  return b.get() + s.len();\n}`);
    calls.push(`  total += wrap_${i}(i);`);
  }
  parts.push(`fn main() -> i32 {\n  let mut total = 0;\n  for i in 0..${nInstances} {\n${calls.join("\n")}\n  }\n  return total;\n}`);
  return parts.join("\n\n");
}
function wideStruct(nFields) {
  const decl = `struct S { ${Array.from({ length: nFields }, (_, i) => `f${i}: i32`).join(", ")} }`;
  const lit = `  let s = S { ${Array.from({ length: nFields }, (_, i) => `f${i}: ${i}`).join(", ")} };`;
  return `${decl}\nfn main() -> i32 {\n${lit}\n  let mut acc = 0;\n  acc += s.f0;\n  acc += s.f1;\n  acc += s.f${nFields - 1};\n  acc\n}`;
}

// The differential corpus: shapes exercising the pass's decision paths
// (the join laws over flattened deltas included — the deep shapes fire
// the lever) plus the real projects.
const DIFF_CORPUS = [
  { name: "diff/big-match@300", source: bigMatch(300) },
  { name: "diff/loop-match@300", source: loopMatchSource(300) },
  { name: "diff/deep-shell@120", source: deepShell(120) },
  { name: "diff/many-functions@80", source: manyFunctions(80) },
  { name: "diff/wide-struct@200", source: wideStruct(200) },
  {
    name: "diff/imgkit",
    source: readFileSync(join(ROOT, "showcase/imgkit/main.rho"), "utf8"),
    opts: { resolve: diskResolve, scopes: stdScope(join(ROOT, "showcase/imgkit")), path: join(ROOT, "showcase/imgkit/main.rho") },
  },
  {
    name: "diff/heart-svg",
    source: readFileSync(join(ROOT, "examples/heart-svg.rho"), "utf8"),
    opts: { resolve: diskResolve, scopes: stdScope(join(ROOT, "examples")), path: join(ROOT, "examples/heart-svg.rho") },
  },
];

const TIMING_KERNELS = [
  { name: "big-match@20000", source: bigMatch(20000) },
  { name: "big-match@5000", source: bigMatch(5000) },
  { name: "loop-match@20000", source: loopMatchSource(20000) },
  { name: "deep-shell@80", source: deepShell(80) },
  { name: "many-functions@2000", source: manyFunctions(2000) },
  { name: "generic-heavy@2000", source: genericHeavy(2000) },
  { name: "wide-struct@4000", source: wideStruct(4000) },
  {
    name: "imgkit",
    source: readFileSync(join(ROOT, "showcase/imgkit/main.rho"), "utf8"),
    opts: { resolve: diskResolve, scopes: stdScope(join(ROOT, "showcase/imgkit")), path: join(ROOT, "showcase/imgkit/main.rho") },
  },
];

// The timing shape: the front half (parse/check/lower/...) is timed
// separately from the pass window, so the claimed reading is the
// propagateConstants call alone, with the whole-compile ratio beside it.
// Both sides ride the same front-end code; the differential above is the
// byte-identity witness.
function prepareIr(source, opts) {
  let checked;
  if (opts?.resolve === undefined) {
    const parsed = parse(source);
    checked = checkModule(parsed.module, parsed.diagnostics, {});
  } else {
    checked = buildProject(source, opts).check;
  }
  if (!checked.ok) throw new Error("check failed");
  const ir = lowerModule(checked, {
    ...(opts?.path !== undefined ? { source, path: opts.path } : { source }),
  });
  eliminateTailRecursion(ir);
  inlineFunctions(ir);
  devirtualizeCalls(ir);
  elideBoundsChecks(ir);
  rewriteBulkFills(ir);
  rewriteBulkCopies(ir);
  presizeComputedFills(ir);
  unrollLcgRecurrences(ir);
  unrollCountingLoops(ir);
  insertRc(ir);
  return ir;
}

function timedSide(source, side, opts) {
  const propagate = side === "lever" ? propagateLever : propagateBase;
  const t0 = performance.now();
  const ir = prepareIr(source, opts);
  const t1 = performance.now();
  const constProp = propagate(ir);
  const t2 = performance.now();
  hoistInvariantAccess(ir);
  reduceInductionAddresses(ir);
  coalesceTempLocals(ir);
  const rcVerify = verifyRcBalance(ir);
  if (!rcVerify.ok) throw new Error("rc verify failed");
  const wasm = emit(ir, opts?.path, opts?.build);
  const t3 = performance.now();
  return { frontMs: t1 - t0, passMs: t2 - t1, tailMs: t3 - t2, wholeMs: t3 - t0, wasm, constProp };
}

let differential = [];
let allEqual = true;
for (const entry of DIFF_CORPUS) {
  const base = timedSide(entry.source, "base", entry.opts);
  const lever = timedSide(entry.source, "lever", entry.opts);
  const equal = base.wasm.length === lever.wasm.length && base.wasm.every((b, i) => b === lever.wasm[i]);
  if (!equal) allEqual = false;
  differential.push({
    name: entry.name,
    bytes: lever.wasm.length,
    byteIdentical: equal,
    flattenedEntries: lever.constProp.flattenedEntries,
    clonedEntries: lever.constProp.clonedEntries,
  });
  console.log(`differential ${entry.name}: ${lever.wasm.length} bytes, identical ${equal}, flattenedEntries ${lever.constProp.flattenedEntries}`);
}
if (!allEqual) {
  console.error("BYTE MISMATCH across the differential corpus — the lever changed the output");
  process.exit(1);
}

const out = {
  date: new Date().toISOString(),
  machine: `${os.cpus().length} cores`,
  saturationBar: CALIBRATION_LOAD_FACTOR,
  differential,
  kernels: {},
};
for (const k of TIMING_KERNELS) {
  // Warm both sides once; the warm pair re-asserts byte identity per kernel.
  const warmBase = timedSide(k.source, "base", k.opts);
  const warmLever = timedSide(k.source, "lever", k.opts);
  const warmEqual = warmBase.wasm.length === warmLever.wasm.length && warmBase.wasm.every((b, i) => b === warmLever.wasm[i]);
  if (!warmEqual) {
    console.error(`BYTE MISMATCH on ${k.name} (warm pair)`);
    process.exit(1);
  }
  const rounds = [];
  for (let r = 0; r < ROUNDS; r++) {
    const cal = calibrationReading();
    const baseFirst = r % 2 === 0;
    const a = baseFirst ? timedSide(k.source, "base", k.opts) : timedSide(k.source, "lever", k.opts);
    const b = baseFirst ? timedSide(k.source, "lever", k.opts) : timedSide(k.source, "base", k.opts);
    const eq = a.wasm.length === b.wasm.length && a.wasm.every((byte, i) => byte === b.wasm[i]);
    if (!eq) {
      console.error(`BYTE MISMATCH on ${k.name} round ${r}`);
      process.exit(1);
    }
    const base = baseFirst ? a : b;
    const lever = baseFirst ? b : a;
    rounds.push({
      calRatio: Math.round(cal.ratio * 1000) / 1000,
      calVerdict: cal.verdict,
      load1m: Math.round(os.loadavg()[0] * 10) / 10,
      basePass: Math.round(base.passMs * 100) / 100,
      leverPass: Math.round(lever.passMs * 100) / 100,
      baseWhole: Math.round(base.wholeMs * 100) / 100,
      leverWhole: Math.round(lever.wholeMs * 100) / 100,
    });
  }
  const min = (f) => Math.min(...rounds.map(f));
  const row = {
    rounds,
    basePassMin: min((x) => x.basePass),
    leverPassMin: min((x) => x.leverPass),
    baseWholeMin: min((x) => x.baseWhole),
    leverWholeMin: min((x) => x.leverWhole),
    passRatio: Math.round((min((x) => x.leverPass) / min((x) => x.basePass)) * 1000) / 1000,
    wholeRatio: Math.round((min((x) => x.leverWhole) / min((x) => x.baseWhole)) * 1000) / 1000,
    calMaxRatio: Math.max(...rounds.map((x) => x.calRatio)),
    loadMax1m: Math.max(...rounds.map((x) => x.load1m)),
  };
  out.kernels[k.name] = row;
  console.log(`${k.name}: pass ${row.basePassMin} -> ${row.leverPassMin} ms (ratio ${row.passRatio}), whole ${row.baseWholeMin} -> ${row.leverWholeMin} ms (ratio ${row.wholeRatio}), cal max ${row.calMaxRatio}, load max ${row.loadMax1m}`);
}
const calWorst = Math.max(...Object.values(out.kernels).map((r) => r.calMaxRatio));
out.calWorstRatio = calWorst;
out.verdict =
  calWorst > CALIBRATION_LOAD_FACTOR
    ? `a round's calibration read ${calWorst}x past the ${CALIBRATION_LOAD_FACTOR}x factor — the window was loaded; the ratios stand, the absolute walls are floors`
    : `every round's calibration stayed inside the ${CALIBRATION_LOAD_FACTOR}x factor`;
console.log(out.verdict);
console.log(`byte identity: ${allEqual ? "ALL EQUAL" : "MISMATCH"}`);
if (JSON_OUT !== undefined) writeFileSync(JSON_OUT, JSON.stringify(out, null, 2));
