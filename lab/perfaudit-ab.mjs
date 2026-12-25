// perfaudit A/B: the allocation-free IR walks (the lever lane's record is
// lab/results/perfaudit.json) against the pre-lever tree. One process, both
// implementations: the pre-lever dist snapshot (default /tmp/perfaudit/dist-base,
// or --base) and the worktree's built packages/compiler/dist. The only modules
// that differ between the sides are irwalk.js, bounds.js, coalesce.js and
// wasm/emit/plan.js — every importer loads its own tree's copy, so each side
// runs the whole pre/post pipeline. The harness asserts byte identity across
// the differential corpus, on each timing kernel's warm pair and on every
// round, before it reads any wall clock; the claim per kernel is the
// min-of-rounds ratio over the part2 window (constprop through emit) and the
// whole-compile ratio beside it, with each round's calibration reading and
// 1-minute load in the JSON.
import { performance } from "node:perf_hooks";
import os from "node:os";
import { readFileSync } from "node:fs";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (flag) => {
  const i = process.argv.indexOf(flag);
  return i !== -1 ? process.argv[i + 1] : undefined;
};
const ROUNDS = Number(arg("--rounds") ?? 5);
const JSON_OUT = arg("--json");
// The base side: a snapshot of the PRE-lever packages/compiler/dist. Regenerate
// it the emitalloc way — at the landing commit's parent, `pnpm --filter @play-rho/compiler build`,
// `cp -r packages/compiler/dist /tmp/perfaudit/dist-base` — or point --base at any
// snapshot with the lever files restored to their pre-lever build (only irwalk.js,
// bounds.js, coalesce.js and wasm/emit/plan.js differ between the sides).
const BASE = arg("--base") ?? "/tmp/perfaudit/dist-base/src";
const LEVER = join(ROOT, "packages/compiler/dist/src");

const { calibrationReading, CALIBRATION_LOAD_FACTOR } = await import(join(LEVER, "calibration.js"));
const { diskResolver } = await import(join(ROOT, "tools/import-resolver.mjs"));
const { repoDependencyTable } = await import(join(ROOT, "tools/package-catalog.mjs"));
const diskResolve = diskResolver();
const stdScope = (dir) => [{ dir, dependencies: repoDependencyTable() }];

async function loadSide(dist) {
  const m = {};
  m.parse = (await import(join(dist, "parser.js"))).parse;
  m.checkModule = (await import(join(dist, "checker.js"))).checkModule;
  m.buildProject = (await import(join(dist, "project.js"))).buildProject;
  m.lowerModule = (await import(join(dist, "lower.js"))).lowerModule;
  m.eliminateTailRecursion = (await import(join(dist, "tailrec.js"))).eliminateTailRecursion;
  m.inlineFunctions = (await import(join(dist, "inline.js"))).inlineFunctions;
  m.devirtualizeCalls = (await import(join(dist, "devirt.js"))).devirtualizeCalls;
  m.elideBoundsChecks = (await import(join(dist, "bounds.js"))).elideBoundsChecks;
  m.rewriteBulkFills = (await import(join(dist, "bulkfill.js"))).rewriteBulkFills;
  m.rewriteBulkCopies = (await import(join(dist, "bulkcopy.js"))).rewriteBulkCopies;
  m.presizeComputedFills = (await import(join(dist, "presize.js"))).presizeComputedFills;
  m.unrollLcgRecurrences = (await import(join(dist, "lcgunroll.js"))).unrollLcgRecurrences;
  m.unrollCountingLoops = (await import(join(dist, "unroll.js"))).unrollCountingLoops;
  m.insertRc = (await import(join(dist, "rc.js"))).insertRc;
  m.verifyRcBalance = (await import(join(dist, "rc.js"))).verifyRcBalance;
  m.propagateConstants = (await import(join(dist, "constprop.js"))).propagateConstants;
  m.hoistInvariantAccess = (await import(join(dist, "hoist.js"))).hoistInvariantAccess;
  m.reduceInductionAddresses = (await import(join(dist, "strength.js"))).reduceInductionAddresses;
  m.coalesceTempLocals = (await import(join(dist, "coalesce.js"))).coalesceTempLocals;
  m.emitWasm = (await import(join(dist, "wasm/emit.js"))).emitWasm;
  return m;
}
const baseM = await loadSide(BASE);
const leverM = await loadSide(LEVER);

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
function deepReturnScopes(nest) {
  const parts = [];
  parts.push(`fn f(x: i32) -> i32 {`);
  parts.push(`  let mut kept: Array[i32] = Array.new();`);
  parts.push(`  kept.push(1);`);
  for (let i = 0; i < nest; i++) parts.push(`  if x > ${i} {`);
  parts.push(`    return kept.len();`);
  for (let i = 0; i < nest; i++) parts.push(`  }`);
  parts.push(`  return 0;`);
  parts.push(`}`);
  parts.push(`fn main() -> i32 { return f(3); }`);
  return parts.join("\n");
}

const DIFF_CORPUS = [
  { name: "diff/big-match@300", source: bigMatch(300) },
  { name: "diff/loop-match@300", source: loopMatchSource(300) },
  { name: "diff/deep-return@120", source: deepReturnScopes(120) },
  { name: "diff/many-functions@80", source: manyFunctions(80) },
  { name: "diff/wide-struct@200", source: wideStruct(200) },
  { name: "diff/imgkit", source: readFileSync(join(ROOT, "showcase/imgkit/main.rho"), "utf8"), opts: { resolve: diskResolve, scopes: stdScope(join(ROOT, "showcase/imgkit")), path: join(ROOT, "showcase/imgkit/main.rho") } },
  { name: "diff/heart-svg", source: readFileSync(join(ROOT, "examples/64-heart-svg.rho"), "utf8"), opts: { resolve: diskResolve, scopes: stdScope(join(ROOT, "examples")), path: join(ROOT, "examples/64-heart-svg.rho") } },
];

const TIMING_KERNELS = [
  { name: "big-match@20000", source: bigMatch(20000) },
  { name: "big-match@5000", source: bigMatch(5000) },
  { name: "loop-match@20000", source: loopMatchSource(20000) },
  { name: "many-functions@2000", source: manyFunctions(2000) },
  { name: "generic-heavy@2000", source: genericHeavy(2000) },
  { name: "wide-struct@4000", source: wideStruct(4000) },
  { name: "imgkit", source: readFileSync(join(ROOT, "showcase/imgkit/main.rho"), "utf8"), opts: { resolve: diskResolve, scopes: stdScope(join(ROOT, "showcase/imgkit")), path: join(ROOT, "showcase/imgkit/main.rho") } },
];

function compileSide(source, side, opts) {
  const m = side === "lever" ? leverM : baseM;
  const t0 = performance.now();
  let checked;
  if (opts?.resolve === undefined) {
    const parsed = m.parse(source);
    checked = m.checkModule(parsed.module, parsed.diagnostics, {});
  } else {
    checked = m.buildProject(source, opts).check;
  }
  if (!checked.ok) throw new Error("check failed: " + JSON.stringify((checked.diagnostics ?? []).slice(0, 3)));
  const ir = m.lowerModule(checked, {
    debug: opts?.build?.debug === true,
    ...(opts?.path !== undefined ? { source, path: opts.path } : { source }),
  });
  m.eliminateTailRecursion(ir);
  m.inlineFunctions(ir);
  m.devirtualizeCalls(ir);
  m.elideBoundsChecks(ir);
  m.rewriteBulkFills(ir);
  m.rewriteBulkCopies(ir);
  m.presizeComputedFills(ir);
  m.unrollLcgRecurrences(ir);
  m.unrollCountingLoops(ir);
  m.insertRc(ir);
  const t1 = performance.now();
  m.propagateConstants(ir);
  m.hoistInvariantAccess(ir);
  m.reduceInductionAddresses(ir);
  m.coalesceTempLocals(ir);
  const rcVerify = m.verifyRcBalance(ir);
  if (!rcVerify.ok) throw new Error("rc verify failed");
  const wasm = m.emitWasm(ir, opts?.path, opts?.build);
  const t2 = performance.now();
  return { part1Ms: t1 - t0, part2Ms: t2 - t1, wholeMs: t2 - t0, wasm };
}

const bytesEqual = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

let differential = [];
let allEqual = true;
for (const entry of DIFF_CORPUS) {
  const base = compileSide(entry.source, "base", entry.opts);
  const lever = compileSide(entry.source, "lever", entry.opts);
  const equal = bytesEqual(base.wasm, lever.wasm);
  if (!equal) allEqual = false;
  differential.push({ name: entry.name, bytes: lever.wasm.length, byteIdentical: equal });
  console.log(`differential ${entry.name}: ${lever.wasm.length} bytes, identical ${equal}`);
}
if (!allEqual) {
  console.error("BYTE MISMATCH across the differential corpus");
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
  const warmBase = compileSide(k.source, "base", k.opts);
  const warmLever = compileSide(k.source, "lever", k.opts);
  if (!bytesEqual(warmBase.wasm, warmLever.wasm)) {
    console.error(`BYTE MISMATCH on ${k.name} (warm pair)`);
    process.exit(1);
  }
  const rounds = [];
  for (let r = 0; r < ROUNDS; r++) {
    const cal = calibrationReading();
    const baseFirst = r % 2 === 0;
    const a = baseFirst ? compileSide(k.source, "base", k.opts) : compileSide(k.source, "lever", k.opts);
    const b = baseFirst ? compileSide(k.source, "lever", k.opts) : compileSide(k.source, "base", k.opts);
    if (!bytesEqual(a.wasm, b.wasm)) {
      console.error(`BYTE MISMATCH on ${k.name} round ${r}`);
      process.exit(1);
    }
    const base = baseFirst ? a : b;
    const lever = baseFirst ? b : a;
    rounds.push({
      calRatio: Math.round(cal.ratio * 1000) / 1000,
      calVerdict: cal.verdict,
      load1m: Math.round(os.loadavg()[0] * 10) / 10,
      basePart2: Math.round(base.part2Ms * 100) / 100,
      leverPart2: Math.round(lever.part2Ms * 100) / 100,
      baseWhole: Math.round(base.wholeMs * 100) / 100,
      leverWhole: Math.round(lever.wholeMs * 100) / 100,
    });
  }
  const min = (f) => Math.min(...rounds.map(f));
  const row = {
    rounds,
    basePart2Min: min((x) => x.basePart2),
    leverPart2Min: min((x) => x.leverPart2),
    baseWholeMin: min((x) => x.baseWhole),
    leverWholeMin: min((x) => x.leverWhole),
    part2Ratio: Math.round((min((x) => x.leverPart2) / min((x) => x.basePart2)) * 1000) / 1000,
    wholeRatio: Math.round((min((x) => x.leverWhole) / min((x) => x.baseWhole)) * 1000) / 1000,
    calMaxRatio: Math.max(...rounds.map((x) => x.calRatio)),
    loadMax1m: Math.max(...rounds.map((x) => x.load1m)),
  };
  out.kernels[k.name] = row;
  console.log(`${k.name}: part2 ${row.basePart2Min} -> ${row.leverPart2Min} ms (ratio ${row.part2Ratio}), whole ${row.baseWholeMin} -> ${row.leverWholeMin} ms (ratio ${row.wholeRatio}), cal max ${row.calMaxRatio}, load max ${row.loadMax1m}`);
}
const calWorst = Math.max(...Object.values(out.kernels).map((r) => r.calMaxRatio));
out.calWorstRatio = calWorst;
out.verdict =
  calWorst > CALIBRATION_LOAD_FACTOR
    ? `a round's calibration read ${calWorst}x past the ${CALIBRATION_LOAD_FACTOR}x factor — the window was loaded; the ratios stand, the absolute walls are floors`
    : `every round's calibration stayed inside the ${CALIBRATION_LOAD_FACTOR}x factor`;
console.log(out.verdict);
if (JSON_OUT) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(JSON_OUT, JSON.stringify(out, null, 1));
  console.log(`json written to ${JSON_OUT}`);
}
