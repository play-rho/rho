/**
 * The optimization-IR spike's lab driver.
 *
 * The spike itself lives in the compiler's test tree —
 * `packages/compiler/test/ssair.ts` (built to `dist/test/ssair.js`), held
 * there by the architecture decision record
 * (`spec/internals/optimization-ir.md`, decision 4 step 1) and pinned by
 * `tools/adr-optimization-ir.test.mjs`. This driver runs that spike
 * outside the test suite and prints its evidence end to end on the
 * record's numeric loop:
 *
 *   1. the real frontend compiles the loop at `--opt none`;
 *   2. the structured-SSA construction converts `main`'s post-RC body
 *      (loop-carried block arguments, scalar plumbing dissolved into
 *      def-use edges, heap traffic verbatim);
 *   3. the dominance and use-def queries answer, each checked;
 *   4. the round trip legalizes back to structured MIR, re-verifies the
 *      RC balance, emits through the production emitter, instantiates
 *      (WebAssembly.instantiate under the compiler's WASI shim) and runs
 *      — first with no rewrite, then after the declared-law fold + GVN
 *      rewrite — with the module's stdout, exit and live objects
 *      identical to the original compile's at every leg;
 *   5. the construction's micro-cost on the loop, min-of-N, recorded as
 *      a fact with the machine's load — never a wall assertion.
 *
 * Any failed check throws; a clean run exits 0.
 *
 * Re-running: `pnpm build && node lab/ssa-spike/run.mjs`
 * (`--out <path>` writes the record elsewhere, `--no-record` skips the
 * record, `--rounds N` sets the timing sample size).
 */

import { writeFileSync } from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { compile, instantiateRho } from "../../packages/compiler/dist/src/index.js";
import { verifyRcBalance } from "../../packages/compiler/dist/src/rc.js";
import { emitWasm } from "../../packages/compiler/dist/src/wasm/emit.js";
import {
  Bail,
  dominates,
  foldAndGvn,
  immediateDominator,
  legalize,
  toSsa,
  usesOf,
} from "../../packages/compiler/dist/test/ssair.js";

const args = process.argv.slice(2);
const outArg = args.indexOf("--out");
const outPath =
  outArg !== -1 && args[outArg + 1] !== undefined
    ? args[outArg + 1]
    : fileURLToPath(new URL("../results/ssa-spike.json", import.meta.url));
const noRecord = args.includes("--no-record");
const roundsArg = args.indexOf("--rounds");
const ROUNDS = roundsArg !== -1 && Number(args[roundsArg + 1]) > 0 ? Number(args[roundsArg + 1]) : 200;

/** The record's numeric loop: an Array[i32] accumulation whose body
 * computes `i * 3` twice (the GVN demo), folds a constant (`2 + 3`),
 * and carries the counter and the accumulator across the loop. */
const LOOP_SRC = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new(64, 0);
  let n = a.len();
  let base = 2 + 3;
  let mut sum = 0;
  let mut i = 0;
  while i < n {
    let x = i * 3;
    let y = i * 3;
    sum += x + y + a.get(i) + base;
    a.set(i, x);
    i += 1;
  }
  print(sum);
  0
}`;

const EXPECTED_OUT = "12416";

const load0 = os.loadavg();

function check(ok, what) {
  if (!ok) throw new Error(`check failed: ${what}`);
  console.log(`  ok  ${what}`);
  return ok;
}

function liveInstrs(ssa) {
  return ssa.blocks.flatMap((b) => b.instrs).filter((s) => !s.dead);
}

async function runModule(bytes) {
  let out = "";
  const instance = await instantiateRho(bytes.slice(), (t) => {
    out += t;
  });
  const exit = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  return { out, exit, live };
}

function expectAnswer(run, what) {
  check(run.out === EXPECTED_OUT, `${what}: stdout is the loop's exact sum (${JSON.stringify(run.out)})`);
  check(run.exit === 0, `${what}: exit 0`);
  check(run.live === 0, `${what}: zero live objects at exit`);
}

/* -- leg 1: the real frontend ------------------------------------------------ */

console.log("leg 1 — the real frontend compiles the loop at opt none");
const t0 = performance.now();
const result = compile(LOOP_SRC, { path: "ssa-spike.rho", opt: "none" });
const compileMs = performance.now() - t0;
check(result.ok === true, "compile reports ok");
const ir = result.ir;
const main = ir.funcs.find((f) => f.name === "main");
check(main !== undefined, "the module carries main");
const originalRun = await runModule(result.wasm);
expectAnswer(originalRun, "the compile's own module");
console.log(`  the compile's module: ${result.wasm.byteLength} bytes, ${Math.round(compileMs * 100) / 100} ms`);

/* -- leg 2: the SSA construction --------------------------------------------- */

console.log("leg 2 — the structured-SSA construction over main's post-RC body");
let ssa;
try {
  ssa = toSsa(main);
} catch (e) {
  if (e instanceof Bail) throw new Error(`the loop must convert cleanly, bailed: ${e.message}`);
  throw e;
}
const blocks = new Map(ssa.blocks.map((b) => [b.label, b]));
for (const label of ["entry", "header", "body", "exit"]) {
  check(blocks.has(label), `the ${label} block exists`);
}
const header = blocks.get("header");
const body = blocks.get("body");
const exit = blocks.get("exit");
check(header.params.length >= 2, `the loop header carries its loop-carried values as block arguments (${header.params.length})`);
check(header.params.every((p) => p.heap === false), "the carried slots of this loop are scalars");
const localsOf = (slot) => [...main.params, ...main.locals].find((l) => l.index === slot);
const heapPlumbing = liveInstrs(ssa).filter(
  (s) => (s.raw.k === "loadLocal" || s.raw.k === "storeLocal" || s.raw.k === "declareLocal") && localsOf(s.raw.dst ?? s.raw.local).heap === false,
);
check(heapPlumbing.length === 0, "scalar slot plumbing dissolved into def-use edges (no scalar load/store remains)");
const drops = liveInstrs(ssa).filter((s) => s.raw.k === "drop");
check(drops.length === 1, "the array's release passes through exactly once (heap traffic verbatim)");
const liveCount = liveInstrs(ssa).length;
console.log(`  blocks: ${ssa.blocks.map((b) => `${b.label}(${b.instrs.length}i${b.params.length ? `, ${b.params.length} args` : ""})`).join(" -> ")}`);
console.log(`  values: ${ssa.values.length}, live instructions: ${liveCount}, header block arguments: ${header.params.length}`);

/* -- leg 3: dominance and use-def --------------------------------------------- */

console.log("leg 3 — dominance and use-def queries");
check(immediateDominator(ssa, body) === header, "the body's immediate dominator is the header");
check(immediateDominator(ssa, exit) === header, "the exit's immediate dominator is the header");
check(dominates(ssa, header, body) && dominates(ssa, header, exit), "the header dominates the body and the exit");
check(dominates(ssa, ssa.entry, exit) && !dominates(ssa, exit, ssa.entry), "the entry dominates the exit and not the reverse");
const domTree = ssa.blocks
  .filter((b) => b.id !== ssa.entry.id)
  .map((b) => `${b.label} <- ${immediateDominator(ssa, b).label}`)
  .join(", ");
console.log(`  dominator tree: entry(root), ${domTree}`);
// The counter: the header argument the loop's condition reads.
const condInstr = header.instrs.find((s) => s.dst === header.term.cond);
check(condInstr !== undefined, "the loop condition is computed in the header");
const counter =
  condInstr.operands.find((o) => o.kind === "param") ?? header.params[header.params.length - 1];
check(counter !== undefined, "the condition reads a header block argument (the counter)");
const uses = usesOf(ssa, counter);
check(uses.length >= 2, `the counter argument has its reads (${uses.length} uses)`);
check(
  uses.some((u) => u.kind === "operand" && u.instr.block === header),
  "the loop condition reads the counter argument in the header",
);
const step = liveInstrs(ssa).find(
  (s) => s.raw.k === "binop" && s.raw.op === "add" && s.block === body && s.operands.includes(counter),
);
check(step !== undefined, "the increment in the body reads the counter argument");
const latch = body.term;
check(latch.k === "jump" && latch.edge.succ === header, "the body's flow returns to the header (the latch)");
check(latch.edge.args.includes(step.dst), "the increment's result flows across the back edge as the counter's next value");
const allUsesDominated = uses
  .filter((u) => u.kind === "operand")
  .every((u) => dominates(ssa, counter.block, u.instr.block));
check(allUsesDominated, `every operand use (${uses.filter((u) => u.kind === "operand").length}) sits in a block the def dominates`);
const useSummary = uses
  .map((u) =>
    u.kind === "operand"
      ? `${u.instr.raw.k}${u.instr.raw.op ? ":" + u.instr.raw.op : ""}@${u.instr.block.label}`
      : u.kind === "cond"
        ? `cond@${u.block.label}`
        : u.kind === "arg"
          ? `arg->${u.edge.succ.label}`
          : `return@${u.block.label}`,
  )
  .join(", ");
console.log(`  counter (slot ${counter.carriedSlot}) uses: ${useSummary}`);
const seenDefs = new Set();
let oneDef = true;
for (const s of liveInstrs(ssa)) {
  if (s.dst === null) continue;
  if (seenDefs.has(s.dst.id)) oneDef = false;
  seenDefs.add(s.dst.id);
}
check(oneDef, "every live value has exactly one def (the SSA law, total over the body)");

/* -- leg 4: the round trip through the real emitter --------------------------- */

console.log("leg 4 — legalize, re-verify RC, emit, instantiate, run");
function spliceAndEmit(leg) {
  const spliced = {
    ...ir,
    funcs: ir.funcs.map((f) => (f.name === "main" ? { ...f, body: leg.body, locals: leg.locals } : f)),
  };
  const rc = verifyRcBalance(spliced);
  check(rc.ok === true, "the legalized body keeps the RC discipline balanced");
  return emitWasm(spliced, "ssa-spike.rho", undefined);
}

const plainLeg = legalize(main, ssa);
const plainRun = await runModule(spliceAndEmit(plainLeg));
expectAnswer(plainRun, "the no-rewrite legalized module");

const binopsBefore = liveInstrs(toSsa(main)).filter((s) => s.raw.k === "binop").length;
const report = foldAndGvn(ssa);
check(report.folded >= 1, `the constant folds (${report.folded} folded)`);
check(report.commoned >= 1, `the duplicated product commons to one def (${report.commoned} commoned)`);
const binopsAfterLive = liveInstrs(ssa).filter((s) => s.raw.k === "binop").length;
const rewrittenLeg = legalize(main, ssa);
// The legalized body nests the loop's instructions inside its structured
// constructs; count binops over the whole tree.
function countKind(instrs, kind) {
  let n = 0;
  for (const s of instrs) {
    if (s.k === kind) n++;
    for (const key of ["then", "else", "body"]) {
      if (Array.isArray(s[key])) n += countKind(s[key], kind);
    }
    if (Array.isArray(s.condInstrs)) n += countKind(s.condInstrs, kind);
  }
  return n;
}
const binopsAfter = countKind(rewrittenLeg.body, "binop");
check(binopsAfter === binopsAfterLive, `the materialized body carries every live binop (${binopsAfter})`);
check(binopsAfter < binopsBefore, `the rewrite survives legalization (binops ${binopsBefore} -> ${binopsAfter})`);
const rewrittenRun = await runModule(spliceAndEmit(rewrittenLeg));
expectAnswer(rewrittenRun, "the rewritten module");
check(
  plainRun.out === originalRun.out && plainRun.exit === originalRun.exit && plainRun.live === originalRun.live,
  "the no-rewrite round trip answers identically to the compile",
);
check(
  rewrittenRun.out === originalRun.out && rewrittenRun.exit === originalRun.exit && rewrittenRun.live === originalRun.live,
  "the rewritten round trip answers identically to the compile",
);

/* -- leg 5: the construction's micro-cost ------------------------------------- */

console.log(`leg 5 — construction cost on the loop (min/median of ${ROUNDS}, facts only)`);
function sampleOf(fn) {
  let sink = 0;
  for (let i = 0; i < 5; i++) sink += fn().sink;
  const samples = [];
  for (let i = 0; i < ROUNDS; i++) {
    const t = process.hrtime.bigint();
    sink += fn().sink;
    samples.push(Number(process.hrtime.bigint() - t) / 1e6);
  }
  if (sink === 0) throw new Error("the timing sampler measured nothing (sink empty)");
  samples.sort((a, b) => a - b);
  return { min: samples[0], median: samples[Math.floor(samples.length / 2)] };
}
const us = (x) => `${Math.round(x * 1000)}µs`;
const cost = {
  toSsa: sampleOf(() => {
    const s = toSsa(main);
    return { sink: s.values.length };
  }),
  legalize: sampleOf(() => {
    const leg = legalize(main, toSsa(main));
    return { sink: leg.body.length };
  }),
  emitWasm: sampleOf(() => {
    const bytes = emitWasm(ir, "ssa-spike.rho", undefined);
    return { sink: bytes.byteLength > 0 ? 1 : 0 };
  }),
};
console.log(`  toSsa     min ${us(cost.toSsa.min)}, median ${us(cost.toSsa.median)}`);
console.log(`  legalize  min ${us(cost.legalize.min)}, median ${us(cost.legalize.median)} (construction + legalization)`);
console.log(`  emitWasm  min ${us(cost.emitWasm.min)}, median ${us(cost.emitWasm.median)} (for scale)`);

const load1 = os.loadavg();
const record = {
  date: new Date().toISOString().slice(0, 10),
  what: "the optimization-IR spike driven on the ADR's numeric loop",
  adr: "spec/internals/optimization-ir.md (decision 4, step 1's evidence of shape)",
  spike: "packages/compiler/test/ssair.ts (built dist/test/ssair.js), driver lab/ssa-spike/run.mjs",
  runner: "pnpm build && node lab/ssa-spike/run.mjs",
  machine: {
    platform: `${os.platform()} ${os.arch()} ${os.release()}`,
    cpus: os.cpus().length,
    loadavg_start: load0.map((n) => Math.round(n * 100) / 100),
    loadavg_end: load1.map((n) => Math.round(n * 100) / 100),
    load_note:
      "Parallel agent lanes run on this machine. The micro-costs are min-of-N samples of a dev spike over one small function, recorded as facts with the load named; they gate nothing.",
  },
  loop: {
    source: "the ADR spike suite's LOOP_SRC (Array[i32] accumulation, duplicated product, folded constant)",
    answer: { stdout: EXPECTED_OUT.trim(), exit: 0, live_objects: 0 },
  },
  shape: {
    blocks: ssa.blocks.length,
    values: ssa.values.length,
    live_instructions: liveCount,
    header_block_arguments: header.params.length,
    counter_uses: uses.length,
  },
  rewrite: { folded: report.folded, commoned: report.commoned, binops_before: binopsBefore, binops_after: binopsAfter },
  cost_samples_us: {
    toSsa: { min: Math.round(cost.toSsa.min * 1000 * 1000) / 1000, median: Math.round(cost.toSsa.median * 1000 * 1000) / 1000 },
    legalize_round_trip: { min: Math.round(cost.legalize.min * 1000 * 1000) / 1000, median: Math.round(cost.legalize.median * 1000 * 1000) / 1000 },
    emitWasm: { min: Math.round(cost.emitWasm.min * 1000 * 1000) / 1000, median: Math.round(cost.emitWasm.median * 1000 * 1000) / 1000 },
    unit: "µs",
    rounds: ROUNDS,
  },
  parity: {
    no_rewrite_round_trip: "stdout, exit and live objects identical to the compile's module",
    rewritten_round_trip: "stdout, exit and live objects identical to the compile's module",
    rc_balance: "verifyRcBalance re-checks every legalized body",
  },
};
if (!noRecord) {
  writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`record written: ${outPath.replace(process.cwd() + "/", "")}`);
}
console.log("all legs green");
