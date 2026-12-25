// The rc bulk drop-walk A/B (lab-only).
//
// One process, both implementations: the pre-cure pass (dist/src/rc-base.js,
// saved before the cure) and the cured pass (dist/src/rc.js) run side by
// side on identically built IRs. The cure gives the inserter's bulk drop
// walks (`dropAllFrames` before every `return`, `dropFramesUpTo` at every
// break/continue/leaveBlock) a slot-bearing-frame list instead of scanning
// the whole frame stack: a frame that never homed a slot can contribute no
// drop, and lowered match arms nest one control frame per arm, so a return
// inside arm N used to scan N+1 frames — 200M empty frame visits for the
// 20,000-arm match kernel, measured with zero drops among them.
//
// 1. Differential: every corpus entry compiles through both passes; both
//    finished modules (rc -> emit) must be BYTE-IDENTICAL, and both sides'
//    rc balance checks must pass.
// 2. Timing: kernels compiled whole per side per round, the side order
//    alternating per round, the calibration kernel read per round with the
//    1-minute load beside it. The claimed reading is the min-of-rounds
//    part2 ratio (insertRc through emit — the window the cure moves) and
//    the whole-compile ratio beside it; ABSOLUTE walls are context only.
//    When a round's calibration breaches the load factor the run says so in
//    its verdict line and the walls are floors, not claims.
//
// Usage: node lab/rc-dropwalk-ab.mjs [--rounds R] [--json OUT]
//
// The base side rides dist/src/rc-base.js, a build-artifact copy of the
// pre-cure pass (dist/ is untracked, so a clean build wipes it). Regenerate
// it for a re-run from the pre-cure source — the lever's landing commit's
// parent, whose packages/compiler/src/rc.ts still carries the full-stack
// walk: check that file out into the tree,
// `pnpm --filter @play-rho/compiler build`, copy dist/src/rc.js to
// dist/src/rc-base.js, restore the cured source, rebuild again.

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
const { propagateConstants } = await import(join(DIST, "constprop.js"));
const { elideBoundsChecks } = await import(join(DIST, "bounds.js"));
const { rewriteBulkFills } = await import(join(DIST, "bulkfill.js"));
const { rewriteBulkCopies } = await import(join(DIST, "bulkcopy.js"));
const { presizeComputedFills } = await import(join(DIST, "presize.js"));
const { unrollLcgRecurrences } = await import(join(DIST, "lcgunroll.js"));
const { unrollCountingLoops } = await import(join(DIST, "unroll.js"));
const { verifyRcBalance } = await import(join(DIST, "rc.js"));
const { hoistInvariantAccess } = await import(join(DIST, "hoist.js"));
const { reduceInductionAddresses } = await import(join(DIST, "strength.js"));
const { coalesceTempLocals } = await import(join(DIST, "coalesce.js"));
const { emitWasm } = await import(join(DIST, "wasm/emit.js"));
const { insertRc: insertRcLever } = await import(join(DIST, "rc.js"));
const { insertRc: insertRcBase } = await import(join(DIST, "rc-base.js"));
const { calibrationReading, CALIBRATION_LOAD_FACTOR } = await import(join(DIST, "calibration.js"));
const { diskResolver } = await import(join(ROOT, "tools/import-resolver.mjs"));
const { repoDependencyTable } = await import(join(ROOT, "tools/package-catalog.mjs"));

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
  // Returns nested under `nest` block scopes with a live heap local per
  // level: every return drops all of them — the drop-walk shape with real
  // homes, where the walk's work must stay the drop count, not depth x drops.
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

// The differential corpus: smaller shapes than the timing kernels, chosen to
// exercise every drop path (function-end, return, loop break, region exit)
// plus the compspeed fixture's value-arm match.
const DIFF_CORPUS = [
  { name: "diff/big-match@300", source: bigMatch(300) },
  { name: "diff/loop-match@300", source: loopMatchSource(300) },
  { name: "diff/deep-return@120", source: deepReturnScopes(120) },
  { name: "diff/many-functions@80", source: manyFunctions(80) },
  { name: "diff/wide-struct@200", source: wideStruct(200) },
  {
    name: "diff/imgkit",
    source: readFileSync(join(ROOT, "showcase/imgkit/main.rho"), "utf8"),
    opts: { resolve: diskResolve, scopes: stdScope(join(ROOT, "showcase/imgkit")), path: join(ROOT, "showcase/imgkit/main.rho") },
  },
  {
    name: "diff/heart-svg",
    source: readFileSync(join(ROOT, "examples/64-heart-svg.rho"), "utf8"),
    opts: { resolve: diskResolve, scopes: stdScope(join(ROOT, "examples")), path: join(ROOT, "examples/64-heart-svg.rho") },
  },
];

const TIMING_KERNELS = [
  { name: "big-match@20000", source: bigMatch(20000) },
  { name: "big-match@5000", source: bigMatch(5000) },
  { name: "loop-match@20000", source: loopMatchSource(20000) },
  { name: "many-functions@2000", source: manyFunctions(2000) },
  { name: "generic-heavy@2000", source: genericHeavy(2000) },
  { name: "wide-struct@4000", source: wideStruct(4000) },
  {
    name: "imgkit",
    source: readFileSync(join(ROOT, "showcase/imgkit/main.rho"), "utf8"),
    opts: { resolve: diskResolve, scopes: stdScope(join(ROOT, "showcase/imgkit")), path: join(ROOT, "showcase/imgkit/main.rho") },
  },
];

function compileSide(source, insertRc, opts) {
  const t0 = performance.now();
  let checked;
  if (opts?.resolve === undefined) {
    const parsed = parse(source);
    checked = checkModule(parsed.module, parsed.diagnostics, {});
  } else {
    checked = buildProject(source, opts).check;
  }
  if (!checked.ok) throw new Error("check failed: " + JSON.stringify((checked.diagnostics ?? []).slice(0, 3)));
  const ir = lowerModule(checked, {
    debug: opts?.build?.debug === true,
    ...(opts?.path !== undefined ? { source, path: opts.path } : { source }),
  });
  eliminateTailRecursion(ir);
  inlineFunctions(ir);
  devirtualizeCalls(ir);
  propagateConstants(ir);
  elideBoundsChecks(ir);
  rewriteBulkFills(ir);
  rewriteBulkCopies(ir);
  presizeComputedFills(ir);
  unrollLcgRecurrences(ir);
  unrollCountingLoops(ir);
  const t1 = performance.now();
  insertRc(ir);
  hoistInvariantAccess(ir);
  reduceInductionAddresses(ir);
  coalesceTempLocals(ir);
  const rcVerify = verifyRcBalance(ir);
  if (!rcVerify.ok) throw new Error("rc verify failed");
  const wasm = emitWasm(ir, opts?.path, opts?.build);
  const t2 = performance.now();
  return { part1Ms: t1 - t0, part2Ms: t2 - t1, wholeMs: t2 - t0, wasm };
}

let differential = [];
let allEqual = true;
for (const entry of DIFF_CORPUS) {
  const base = compileSide(entry.source, insertRcBase, entry.opts);
  const lever = compileSide(entry.source, insertRcLever, entry.opts);
  const equal = base.wasm.length === lever.wasm.length && base.wasm.every((b, i) => b === lever.wasm[i]);
  if (!equal) allEqual = false;
  differential.push({ name: entry.name, bytes: lever.wasm.length, byteIdentical: equal });
  console.log(`differential ${entry.name}: ${lever.wasm.length} bytes, identical ${equal}`);
}
if (!allEqual) {
  console.error("BYTE MISMATCH across the differential corpus — the cure changed the output");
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
  const warmBase = compileSide(k.source, insertRcBase, k.opts);
  const warmLever = compileSide(k.source, insertRcLever, k.opts);
  const warmEqual = warmBase.wasm.length === warmLever.wasm.length && warmBase.wasm.every((b, i) => b === warmLever.wasm[i]);
  if (!warmEqual) {
    console.error(`BYTE MISMATCH on ${k.name} (warm pair)`);
    process.exit(1);
  }
  const rounds = [];
  for (let r = 0; r < ROUNDS; r++) {
    const cal = calibrationReading();
    const baseFirst = r % 2 === 0;
    const a = baseFirst ? compileSide(k.source, insertRcBase, k.opts) : compileSide(k.source, insertRcLever, k.opts);
    const b = baseFirst ? compileSide(k.source, insertRcLever, k.opts) : compileSide(k.source, insertRcBase, k.opts);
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
console.log(`byte identity: ${allEqual ? "ALL EQUAL" : "MISMATCH"}`);
if (JSON_OUT !== undefined) writeFileSync(JSON_OUT, JSON.stringify(out, null, 2));
