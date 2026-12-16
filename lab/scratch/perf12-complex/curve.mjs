// PERF12 complexity survey: time each compiler pipeline stage in pipeline
// order on synthetic inputs of growing size N and fit the exponent
// (log-log regression slope over per-stage marginal times). A pass whose cost
// stays proportional to input reports slope ~1.0; a hidden O(n^2) reads ~2.0.
//
// Usage: node lab/scratch/perf12-complex/curve.mjs [shape ...]
import { parse, checkModule } from "../../../packages/compiler/dist/src/index.js";
import { lowerModule } from "../../../packages/compiler/dist/src/lower.js";
import { eliminateTailRecursion } from "../../../packages/compiler/dist/src/tailrec.js";
import { inlineFunctions } from "../../../packages/compiler/dist/src/inline.js";
import { elideBoundsChecks } from "../../../packages/compiler/dist/src/bounds.js";
import { rewriteBulkFills } from "../../../packages/compiler/dist/src/bulkfill.js";
import { rewriteBulkCopies } from "../../../packages/compiler/dist/src/bulkcopy.js";
import { unrollLcgRecurrences } from "../../../packages/compiler/dist/src/lcgunroll.js";
import { unrollCountingLoops } from "../../../packages/compiler/dist/src/unroll.js";
import { insertRc, verifyRcBalance } from "../../../packages/compiler/dist/src/rc.js";
import { hoistInvariantAccess } from "../../../packages/compiler/dist/src/hoist.js";
import { reduceInductionAddresses } from "../../../packages/compiler/dist/src/strength.js";
import { coalesceTempLocals } from "../../../packages/compiler/dist/src/coalesce.js";
import { emitWasm } from "../../../packages/compiler/dist/src/wasm/emit.js";
import { compileProject } from "../../../packages/compiler/dist/src/index.js";
import { performance } from "node:perf_hooks";
import { writeFileSync, mkdirSync } from "node:fs";

// ---- shape generators ----------------------------------------------------

// N left-associative `+` operands in one function (wide nested expression).
function exprChain(n) {
  return [
    "fn main() -> i32 {",
    "  let mut acc = 0;",
    "  acc = acc + " + Array.from({ length: n }, (_, i) => `${i & 7}`).join(" + ") + ";",
    "  acc",
    "}",
  ].join("\n");
}

// N-deep parenthesized expression `((((1))))` — parser/checker depth.
function exprNest(n) {
  return `fn main() -> i64 { ${"(".repeat(n)}1${")".repeat(n)} }`;
}

// N arms in one i32 match.
function matchArms(n) {
  const arms = Array.from({ length: n }, (_, i) => `${i} => ${i}`).join(", ");
  return `fn main() -> i32 { let x = 3; let y = match x { ${arms}, _ => 99 }; y }`;
}

// N separate functions, main calls each once (call + symbol resolution).
function manyFns(n) {
  const parts = [];
  for (let i = 0; i < n; i++) parts.push(`fn f${i}(a: i64) -> i64 { a + ${i} }`);
  const calls = Array.from({ length: n }, (_, i) => `  let v${i} = f${i}(${i});`).join("\n");
  parts.push(`fn main() -> i64 {\n${calls}\n  0\n}`);
  return parts.join("\n");
}

// N overloads of ONE function name (checker overload resolution).
function manyOverloads(n) {
  const parts = [];
  for (let i = 0; i < n; i++) parts.push(`fn ov(a: S${i}) -> i64 { ${i} }`);
  for (let i = 0; i < n; i++) parts.push(`struct S${i} { f: i64 }`);
  const calls = Array.from({ length: n }, (_, i) => `  let v${i} = ov(S${i} { f: ${i} });`).join("\n");
  parts.push(`fn main() -> i64 {\n${calls}\n  0\n}`);
  return parts.join("\n");
}

// N plain statements (the generic wide function).
function manyStmts(n) {
  const lines = Array.from({ length: n }, (_, i) => `  let x${i} = ${i} + ${i & 7};`).join("\n");
  return `fn main() -> i64 {\n${lines}\n  0\n}`;
}

// N struct fields in one struct, constructed and read in main.
function wideStruct(n) {
  const fields = Array.from({ length: n }, (_, i) => `f${i}: i64`).join(", ");
  const inits = Array.from({ length: n }, (_, i) => `f${i}: ${i}`).join(", ");
  const reads = Array.from({ length: n }, (_, i) => `  let v${i} = s.f${i};`).join("\n");
  return `struct Big { ${fields} }\nfn main() -> i64 { let s = Big { ${inits} };\n${reads}\n  0\n}`;
}

// N-variant enum, matched exhaustively — the big-match shape from the audits.
function bigEnumMatch(n) {
  const variants = Array.from({ length: n }, (_, i) => `  V${i}(i64),`).join("\n");
  const arms = Array.from({ length: n }, (_, i) => `    V${i}(v) => v,`).join("\n");
  return `enum E {\n${variants}\n}\nfn main() -> i64 { let e = E::V3(7); let r = match e {\n${arms}\n  };\n  r }`;
}

// N for-loops over an array with element access (bounds analysis shapes).
function loopBounds(n) {
  const lines = Array.from(
    { length: n },
    (_, i) => `  let s${i} = 0; for k in xs { s${i} = s${i} + xs.get(k) + ${i}; }`,
  ).join("\n");
  return `fn main() -> i64 { let xs = Array[i64]::new(64); for k in xs { xs.set(k, k); }\n${lines}\n  0\n}`;
}

// ---- timing --------------------------------------------------------------

const BASE_N = {
  exprChain: 64, exprNest: 60, matchArms: 400, manyFns: 400, manyOverloads: 400,
  manyStmts: 2000, wideStruct: 400, bigEnumMatch: 400, loopBounds: 200, moduleChain: 20,
};

// Median of R repetitions of a thunk (contended machine).
function timeStable(fn, reps = 5) {
  const xs = [];
  for (let i = 0; i < reps; i++) {
    const t0 = performance.now();
    fn();
    xs.push(performance.now() - t0);
  }
  xs.sort((a, b) => a - b);
  return xs[reps >> 1];
}

function fitSlope(points) {
  const k = points.length;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const [n, ms] of points) {
    const x = Math.log(n), y = Math.log(Math.max(ms, 1e-4));
    sx += x; sy += y; sxx += x * x; sxy += x * y;
  }
  return (k * sxy - sx * sy) / (k * sxx - sx * sx);
}

const STAGES = [
  ["tailrec", eliminateTailRecursion],
  ["inline", inlineFunctions],
  ["bounds", elideBoundsChecks],
  ["bulkfill", rewriteBulkFills],
  ["bulkcopy", rewriteBulkCopies],
  ["lcgunroll", unrollLcgRecurrences],
  ["unroll", unrollCountingLoops],
  ["insertRc", insertRc],
  ["hoist", hoistInvariantAccess],
  ["strength", reduceInductionAddresses],
  ["coalesce", coalesceTempLocals],
];

function runPipeline(gen, n, reps) {
  const src = gen(n);
  const parseMs = timeStable(() => parse(src), reps);
  const parsed = parse(src);
  const checkMs = timeStable(() => checkModule(parsed.module, parsed.diagnostics), reps);
  const checked = checkModule(parsed.module, parsed.diagnostics);
  if (!checked.ok) throw new Error(`n=${n} failed check: ${checked.diagnostics[0]?.message}`);
  const lowerMs = timeStable(() => lowerModule(checked), reps);
  // Pipeline-ordered marginal times, median over reps fresh IRs.
  const per = Object.fromEntries(STAGES.map(([name]) => [name, []]));
  const tailMs = [], verifyMs = [], emitMs = [];
  for (let r = 0; r < reps; r++) {
    const ir = lowerModule(checked);
    for (const [name, pass] of STAGES) {
      const t0 = performance.now();
      pass(ir);
      per[name].push(performance.now() - t0);
    }
    let t0 = performance.now();
    verifyRcBalance(ir);
    verifyMs.push(performance.now() - t0);
    t0 = performance.now();
    emitWasm(ir);
    emitMs.push(performance.now() - t0);
    // whole post-lower tail for reference
    t0 = performance.now();
    for (const [, pass] of STAGES) pass(ir);
    verifyRcBalance(ir);
    emitWasm(ir);
    tailMs.push(performance.now() - t0);
  }
  const med = (xs) => { xs.sort((a, b) => a - b); return xs[xs.length >> 1]; };
  const stages = { parse: parseMs, check: checkMs, lower: lowerMs };
  for (const [name] of STAGES) stages[name] = med(per[name]);
  stages.verify = med(verifyMs);
  stages.emit = med(emitMs);
  return stages;
}

const shapes = process.argv.slice(2).length > 0 ? process.argv.slice(2)
  : Object.keys(BASE_N);
mkdirSync("lab/scratch/perf12-complex", { recursive: true });
const report = {};

for (const shape of shapes) {
  const sizes = [BASE_N[shape], BASE_N[shape] * 2, BASE_N[shape] * 4, BASE_N[shape] * 8];
  const rows = [];
  if (shape === "moduleChain") {
    for (const n of sizes) {
      const root = `import "m1.rho";\nfn main() -> i64 { m1::g1(1) }`;
      const resolve = (p) => {
        const idx = Number(p.match(/\d+/)[0]);
        const body = `fn g${idx}(a: i64) -> i64 { a + ${idx} }\n`;
        return idx < n
          ? body + `import "m${idx + 1}.rho";\nfn use${idx}(a: i64) -> i64 { g${idx}(a) + m${idx + 1}::g${idx + 1}(a) }`
          : body;
      };
      const ms = timeStable(() => {
        const r = compileProject(root, { path: "m0.rho", resolve });
        if (!r.result.ok) throw new Error(`moduleChain n=${n}: ${r.result.diagnostics[0]?.message}`);
      }, 3);
      rows.push({ n, total: ms });
      console.log(`${shape} n=${n}: whole-project ${ms.toFixed(1)} ms`);
    }
    report[shape] = { rows, slopes: { total: Number(fitSlope(rows.map((r) => [r.n, r.total])).toFixed(2)) } };
    continue;
  }
  const gens = { exprChain, exprNest, matchArms, manyFns, manyOverloads, manyStmts, wideStruct, bigEnumMatch, loopBounds };
  for (const n of sizes) {
    const stages = runPipeline(gens[shape], n, 3);
    rows.push({ n, stages });
    console.log(`${shape} n=${n}: parse ${stages.parse.toFixed(1)} check ${stages.check.toFixed(1)} lower ${stages.lower.toFixed(1)} insertRc ${stages.insertRc.toFixed(1)} verify ${stages.verify.toFixed(1)} emit ${stages.emit.toFixed(1)}`);
  }
  const slopes = {};
  for (const s of Object.keys(rows[0].stages)) {
    slopes[s] = Number(fitSlope(rows.map((r) => [r.n, r.stages[s]])).toFixed(2));
  }
  const hot = Object.entries(slopes).filter(([k, v]) => v > 1.25).map(([k, v]) => `${k}=${v}`).join(" ");
  console.log(`${shape} slopes>1.25: ${hot || "none — all ~linear"}`);
  report[shape] = { rows, slopes };
}

writeFileSync("lab/scratch/perf12-complex/curve-results.json", JSON.stringify(report, null, 2));
console.log("wrote lab/scratch/perf12-complex/curve-results.json");
