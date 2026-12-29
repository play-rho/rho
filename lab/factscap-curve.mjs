#!/usr/bin/env node
/**
 * The substrate facts cap's cost curve: the measurement behind the gate's
 * raise from 16384 to 131072 (lab/results/facts-cap-curve.json).
 *
 * The facts layer refuses its substrate (the structured-SSA conversion the
 * bounds/constprop analyses ride) for any function whose body counts more
 * than SUBSTRATE_INSTR_CAP instructions — and every query answers
 * conservatively above it, so a big function silently loses the facts-only
 * elision routes. This script measures what the analysis actually costs
 * when the gate admits a body, across three synthetic families and five
 * body sizes, so the gate's constant is a measured number, not a guess.
 *
 * Families (each a `big` function plus a small `main`):
 *  - scalar : a straight-line `x = x + y` prologue, then a bare-counter
 *             loop (`while i < 64 { acc += s[i] + y; i += 1; }`) over a
 *             dynamic array. ~1 instruction per statement at bounds time;
 *             the loop is the facts-only prelude route's shape.
 *  - match  : one N-arm match (`k => acc + (k % 7)`), the if-heavy shape
 *             the gate's original comment feared (every if head copies the
 *             construction's env onto its edges and arms).
 *  - env    : the match again with each arm declaring three fresh locals,
 *             so the construction's env carries ~3N slots past N if heads —
 *             the body x env product the quadratic story names.
 *
 * Per cell the script prepares the module to bounds time (check, lower,
 * inline, oir-constprop), then times, over `reps` rounds:
 *  - formMs:  facts.formOf(big) alone (the substrate construction);
 *  - passMs:  the whole oir-bounds pass (construction + proofs + rewrite);
 *  - fullMs:  a complete user-visible compile of the same source.
 * It prints one JSON line per invocation; the record holds the matrix.
 *
 * The cap itself lives in the BUILT dist (src/oir/{facts,unroll,strength,
 * hoist}.ts each carry the constant). To measure a column with the gate at
 * a different value, patch the built dist's constant for the run and
 * restore it after (the measurement never touches the sources):
 *
 *   sed -i.bak 's/const SUBSTRATE_INSTR_CAP = <old>;/const SUBSTRATE_INSTR_CAP = <new>;/' \
 *     packages/compiler/dist/src/oir/facts.js
 *   node lab/factscap-curve.mjs scalar 32768 5
 *   mv packages/compiler/dist/src/oir/facts.js.bak packages/compiler/dist/src/oir/facts.js
 *
 * Every invocation of this script is a measurement command: run it under
 * the memory-bounded runner
 * (`python3 tools/memwatch.py run --process-mib 8192 --tree-mib 12288 --timeout 900 -- node lab/factscap-curve.mjs ...`),
 * one cell at a time, on a built tree (`pnpm build` first).
 *
 * Usage: node lab/factscap-curve.mjs <family: scalar|match|env> <size> [reps=3]
 *   scalar: <size> is the target bounds-time instruction count;
 *   match/env: <size> is the arm count.
 */

import { check, lowerModule, inlineFunctions, compile } from "../packages/compiler/dist/src/index.js";
import { pipelineConfigOf, runPassPipeline } from "../packages/compiler/dist/src/pipeline.js";
import { oirFacts } from "../packages/compiler/dist/src/oir/facts.js";
import { oirBoundsElision } from "../packages/compiler/dist/src/oir/bounds.js";
import { performance } from "node:perf_hooks";

const family = process.argv[2];
const size = Number(process.argv[3]);
const reps = Number(process.argv[4] ?? 3);
if (!["scalar", "match", "env"].includes(family) || !Number.isFinite(size) || size < 1) {
  console.error("usage: node lab/factscap-curve.mjs <scalar|match|env> <size> [reps=3]");
  process.exit(2);
}

function scalarSource(k) {
  const lines = [];
  for (let i = 0; i < k; i++) lines.push(`  x = x + y;`);
  return `fn big(y: i32, s: Array[i32]) -> i32 {
  let mut x = 0;
${lines.join("\n")}
  let mut i = 0;
  let mut acc = 0;
  while i < 64 {
    acc += s[i] + y;
    i += 1;
  }
  x + acc
}

fn main() {
  let mut a: Array[i32] = Array.new(64, 0);
  let mut i = 0;
  while i < 64 {
    a[i] = i;
    i += 1;
  }
  println(big(1, a));
}
`;
}

function matchSource(arms, env) {
  const armLines = [];
  for (let i = 0; i < arms; i++) {
    armLines.push(
      env
        ? `    ${i} => { let a = acc + ${i}; let b = a + ${i % 5}; let c = b * 2; c }`
        : `    ${i} => acc + ${i % 7},`,
    );
  }
  return `fn big(y: i32) -> i32 {
  let acc = y;
  match acc {
${armLines.join("\n")}
    _ => acc,
  }
}

fn main() {
  println(big(7));
}
`;
}

const source = family === "scalar" ? scalarSource(Math.max(1, size - 17)) : matchSource(size, family === "env");

function countInstrs(fn) {
  let n = 0;
  const stack = [fn.body];
  while (stack.length > 0) {
    const list = stack.pop();
    for (const instr of list) {
      n++;
      if (instr.k === "if") stack.push(instr.then, instr.else);
      else if (instr.k === "while") stack.push(instr.condInstrs, instr.body);
      else if (instr.k === "switch") {
        for (const c of instr.cases) stack.push(c.body);
        stack.push(instr.fallback);
      } else if (instr.k === "blockScope") stack.push(instr.body);
    }
  }
  return n;
}

const config = pipelineConfigOf({ level: "optimizing" });
function prepare() {
  const checked = check(source);
  const ir = lowerModule(checked);
  inlineFunctions(ir);
  runPassPipeline(ir, config, undefined, undefined, { only: ["oir-constprop"] });
  return ir;
}

const tForm = [];
const tPass = [];
const tFull = [];
let refused = false;
let built = false;
let instrs = -1;
let locals = -1;
for (let r = 0; r < reps; r++) {
  // The substrate construction alone, on the prepared module.
  let ir = prepare();
  const big = ir.funcs.find((f) => f.name === "big");
  instrs = countInstrs(big);
  locals = big.locals.length;
  const facts = oirFacts(ir);
  let t0 = performance.now();
  const form = facts.formOf(big);
  tForm.push(performance.now() - t0);
  built = form !== undefined;
  // The whole oir-bounds pass (construction + proofs + rewrites), fresh module.
  ir = prepare();
  t0 = performance.now();
  const res = oirBoundsElision(ir, undefined, true);
  tPass.push(performance.now() - t0);
  refused = (res.bailReasons["substrate-cap"] ?? 0) > 0;
  // The user-visible compile of the same source.
  t0 = performance.now();
  const c = compile(source);
  tFull.push(performance.now() - t0);
  if (!c.ok || c.ir === undefined) throw new Error(`compile failed: ${JSON.stringify(c.diagnostics?.slice(0, 2))}`);
}
const stats = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const mid = Math.floor(s.length / 2);
  return { min: Math.round(s[0] * 10) / 10, med: Math.round(s[mid] * 10) / 10 };
};
console.log(
  JSON.stringify({
    family,
    size,
    boundsInstrs: instrs,
    locals,
    substrateBuilt: built,
    substrateCapRefusal: refused,
    formMs: stats(tForm),
    passMs: stats(tPass),
    fullMs: stats(tFull),
    reps,
  }),
);
