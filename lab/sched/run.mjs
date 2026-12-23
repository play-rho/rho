#!/usr/bin/env node
/**
 * The instruction-scheduling probe (todo item 97's mandated first step).
 *
 * The fir tap loop's remaining gap was attributed to codegen scheduling
 * quality (`lab/notes/fir-tap-loop-gap.md`): "the next fir lever is compiler
 * scheduling quality". Before the item's pass is written, this probe answers
 * the lever's worth question with a HAND-SCHEDULED fir: the tap loop is
 * fully unrolled into a straight-line stream of 32 tap groups inside the
 * sample-loop body, and the probe reorders that emitted instruction list the
 * way the pass would — each tap's two element loads (pure, non-trapping
 * `rho_array_get_unchecked_b` sites on hoisted walker pointers) move D tap
 * groups ahead of their `mul`/`add` consumers, D swept from 2 to 31. The
 * laws the pass would obey hold trivially here and the probe asserts them:
 * the stream carries no stores (the memory law's unknown-alias case never
 * arises), no trapping instruction (trap parity is preserved by any
 * permutation of non-trapping loads), and the `acc` fadd chain's order is
 * untouched (the checksum stays bit-identical).
 *
 * Verdict rule (declared before measuring): GO when the best variant's
 * MEDIAN paired round ratio (variant-min / base-min inside one round) AND
 * its floor ratio (floor-of-round-mins against base's floor) are both
 * <= 0.97 — a sustained >= 3% kernel win on both estimators; otherwise
 * NO-GO and the item closes on the record. Absolute walls are not claims:
 * the machine runs under parallel load and every number rides the
 * paired-ratio interleave law, with the calibration kernel read once per
 * round and its ratio recorded beside (the walls re-take owes this record
 * nothing unless a ratio is untrustworthy, which the round-ratio spread
 * names).
 *
 * Re-running: `pnpm build && node lab/sched/run.mjs` (add `--smoke` to skip
 * timing; `--rounds N`; `--wasmtime 6` adds the spawn leg; `--out`
 * results/scheduling-probe.json; `node --no-wasm-tier-up` locks V8 to
 * Liftoff for the companion record).
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import os from "node:os";
import { performance } from "node:perf_hooks";
import {
  compile,
  emitWasm,
  instantiateRho,
} from "../../packages/compiler/dist/src/index.js";
import { calibrationReading } from "../../packages/compiler/dist/src/calibration.js";

const LAB = fileURLToPath(new URL("../", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "12" },
    depths: { type: "string", default: "2,4,8,16,31" },
    out: { type: "string", default: "results/scheduling-probe.json" },
    smoke: { type: "boolean", default: false },
    wasmtime: { type: "string", default: "" },
  },
});
const ROUNDS = Number(args.values.rounds);
const DEPTHS = args.values.depths.split(",").map((d) => Number(d));
const WARMUP_ROUNDS = 3;
const RUNS_PER_MODULE = 5;

const loadStart = os.loadavg()[0];

// --- The hand schedule --------------------------------------------------------

/**
 * Find the tap stream inside the sample-loop body: consecutive 7-instruction
 * groups `[const, get-call, const, get-call, mul, add, storeLocal acc]`,
 * starting after the stream head (acc's const+declare, k2's const+declare).
 * Returns the head, the groups, and the tail (everything after the last
 * group — k2's final store and the checksum statements), with the acc local
 * detected from the first group's store.
 */
function findTapStream(body) {
  const isGetCall = (i) => i.k === "call" && String(i.func).startsWith("rho_array_get_unchecked");
  let start = -1;
  for (let i = 0; i + 7 <= body.length; i++) {
    const g = body.slice(i, i + 7);
    if (
      g[0].k === "const" &&
      isGetCall(g[1]) &&
      g[2].k === "const" &&
      isGetCall(g[3]) &&
      g[4].k === "binop" && g[4].op === "mul" &&
      g[5].k === "binop" && g[5].op === "add" &&
      g[6].k === "storeLocal"
    ) {
      start = i;
      break;
    }
  }
  if (start < 0) throw new Error("probe: no tap group found in the sample-loop body");
  const acc = body[start + 6].dst;
  const groups = [];
  let i = start;
  while (i + 7 <= body.length) {
    const g = body.slice(i, i + 7);
    if (
      g[0].k === "const" &&
      isGetCall(g[1]) &&
      g[2].k === "const" &&
      isGetCall(g[3]) &&
      g[4].k === "binop" && g[4].op === "mul" &&
      g[5].k === "binop" && g[5].op === "add" &&
      g[6].k === "storeLocal" && g[6].dst === acc
    ) {
      groups.push(g);
      i += 7;
    } else break;
  }
  return { head: body.slice(0, start), groups, tail: body.slice(i), acc };
}

/**
 * The scheduling-law audit over the stream the transform moves: every moved
 * instruction must be a pure load site. A memory store or a trapping shape
 * inside a group would put the transform outside the probe's laws (the
 * memory law: a store never moves across a load of unknown alias; trap
 * parity: a trapping instruction never moves across another trapping one) —
 * refuse loudly rather than hand-wave fir's special case.
 */
function auditStreamLaws(groups) {
  for (const g of groups) {
    for (const instr of g) {
      if (instr.k === "storeField" || instr.k === "dropField") {
        throw new Error("probe: tap group carries a store — the memory law forbids the blind reorder");
      }
      if (instr.k === "binop" && (instr.op === "div" || instr.op === "rem")) {
        throw new Error("probe: tap group carries a trapping binop — trap parity forbids the blind reorder");
      }
    }
  }
}

/**
 * The hand schedule at depth D: the two loads of tap k move ahead of the
 * mul/add chain of taps 0..k-1 — D groups ahead of their own group. The
 * head primes taps 0..D-1's loads; every tail (mul, add, store) keeps its
 * original position, so the acc chain's op order is untouched.
 */
function schedule(body, depth) {
  const { head, groups, tail, acc } = findTapStream(body);
  auditStreamLaws(groups);
  const n = groups.length;
  if (depth >= n) throw new Error(`probe: depth ${depth} >= group count ${n}`);
  const heads = groups.map((g) => g.slice(0, 4));
  const tails = groups.map((g) => g.slice(4));
  const stream = [];
  for (let k = 0; k < n; k++) {
    if (k < depth) stream.push(...heads[k]);
    stream.push(...tails[k]);
    if (k + depth < n) stream.push(...heads[k + depth]);
  }
  const scheduled = [...head, ...stream, ...tail];
  if (scheduled.length !== body.length) throw new Error("probe: the schedule changed the stream's length");
  return scheduled;
}

// --- Compile the variants -------------------------------------------------------

const firSource = readFileSync(join(LAB, "kernels", "fir.rho"), "utf8");
const base = compile(firSource, { opt: "speed" });
if (!base.ok) throw new Error(`fir failed to compile: ${base.diagnostics.map((d) => d.message).join("; ")}`);
if (!base.rcVerify?.ok) throw new Error("fir failed the RC balance check");

const checksumFn = base.ir.funcs.find((f) => f.name === "fir_checksum");
const sampleLoop = checksumFn.body.find(
  (i) => i.k === "while" && findTapStreamSafe(i.body),
);
function findTapStreamSafe(body) {
  try {
    findTapStream(body);
    return true;
  } catch {
    return false;
  }
}
if (!sampleLoop) throw new Error("probe: fir_checksum's sample loop not found");

const variants = [];
{
  const { groups } = findTapStream(sampleLoop.body);
  console.log(`tap stream: ${groups.length} groups of 7 instructions`);
  for (const depth of DEPTHS) {
    const ir = structuredClone(base.ir);
    const fn = ir.funcs.find((f) => f.name === "fir_checksum");
    const loop = fn.body.find((i) => i.k === "while" && findTapStreamSafe(i.body));
    loop.body = schedule(loop.body, depth);
    const wasm = emitWasm(ir);
    variants.push({ name: `sched-d${depth}`, depth, wasm, bytes: wasm.length });
  }
}

// The fill-share isolate: the same kernel with taps = 1 (the fill loop and
// the sample loop keep their shape; the tap work per output drops to one
// load-mul-add). Its base measures the non-tap share of the wall.
const fillSource = firSource.replace("let taps = 32;", "let taps = 1;");
if (fillSource === firSource) throw new Error("probe: the taps rewrite missed — fir.rho's shape drifted");
const fillBase = compile(fillSource, { opt: "speed" });
if (!fillBase.ok) throw new Error(`the taps=1 isolate failed to compile: ${fillBase.diagnostics.map((d) => d.message).join("; ")}`);

const MODULES = [
  { name: "base", wasm: base.wasm, bytes: base.wasm.length, lane: "full" },
  ...variants.map((v) => ({ ...v, lane: "full" })),
  { name: "fill-share", wasm: fillBase.wasm, bytes: fillBase.wasm.length, lane: "share" },
];

// --- Instantiate + verify --------------------------------------------------------

const RUNNERS = new Map();
const outputs = new Map();
for (const mod of MODULES) {
  let printed = "";
  const instance = await instantiateRho(mod.wasm.slice(), (text) => {
    printed += text;
  });
  const main = instance.exports.main;
  if (typeof main !== "function") throw new Error(`module '${mod.name}' has no main`);
  const live = () => instance.exports.__rho_live_objects();
  RUNNERS.set(mod.name, () => {
    printed = "";
    const t0 = performance.now();
    main();
    const ms = performance.now() - t0;
    const alive = live();
    if (alive !== 0) throw new Error(`module '${mod.name}' leaked ${alive} object(s)`);
    const out = printed;
    const seen = outputs.get(mod.name);
    if (seen === undefined) outputs.set(mod.name, out);
    else if (out !== seen) {
      throw new Error(`module '${mod.name}' answered different stdout across runs — bit-identity failed`);
    }
    return { ms, out };
  });
}
for (const mod of MODULES) {
  RUNNERS.get(mod.name)(); // one settling run per module before timing
}

const fullOut = outputs.get("base");
for (const v of variants) {
  if (outputs.get(v.name) !== fullOut) {
    throw new Error(`'${v.name}' answered a different checksum — the hand schedule is not bit-identical`);
  }
}
console.log(`checksum (full lane, all variants identical): ${fullOut.trim()}`);
console.log(`checksum (fill-share isolate): ${outputs.get("fill-share").trim()}`);

const schedBytes = variants.map((v) => `${v.name}: ${v.bytes} (base ${base.wasm.length}, delta ${v.bytes - base.wasm.length})`);
for (const line of schedBytes) console.log(line);

if (args.values.smoke) {
  console.log("smoke: compile + transform + bit-identity verified, no timing taken");
  process.exit(0);
}

// --- Interleaved timing ------------------------------------------------------------

const lanes = { full: MODULES.filter((m) => m.lane === "full").map((m) => m.name), share: ["base", "fill-share"] };
const times = new Map(MODULES.map((m) => [m.name, []]));
const calPerRound = [];
const load1 = () => os.loadavg()[0];

for (let round = 0; round < WARMUP_ROUNDS + ROUNDS; round++) {
  const order = [];
  for (const lane of Object.keys(lanes)) {
    const names = lanes[lane];
    for (let i = 0; i < names.length; i++) order.push(names[(i + round) % names.length]);
  }
  const cal = calibrationReading();
  const roundMin = {};
  for (const name of order) {
    if (round < WARMUP_ROUNDS) {
      const { ms } = RUNNERS.get(name)();
      times.get(name).push(ms);
      continue;
    }
    // min of RUNS_PER_MODULE inside the round: load only ever inflates a
    // reading, so the within-round min is the round's honest sample of the
    // module's cost in this window (the house estimator under churn).
    let m = Infinity;
    for (let r = 0; r < RUNS_PER_MODULE; r++) {
      const { ms } = RUNNERS.get(name)();
      times.get(name).push(ms);
      if (ms < m) m = ms;
    }
    roundMin[name] = m;
  }
  calPerRound.push({
    observedMs: Math.round(cal.observedMs * 100) / 100,
    ratio: Math.round(cal.ratio * 100) / 100,
    verdict: cal.verdict,
    loadavg1m: Math.round(load1() * 100) / 100,
  });
  if (round < WARMUP_ROUNDS) continue;
  const pairs = {};
  for (const v of variants) {
    pairs[v.name] = Math.round((roundMin[v.name] / roundMin["base"]) * 1000) / 1000;
  }
  pairs["fill-share"] = Math.round((roundMin["fill-share"] / roundMin["base"]) * 1000) / 1000;
  const last = calPerRound[calPerRound.length - 1];
  console.log(
    `round ${round - WARMUP_ROUNDS}: ` +
      Object.entries(roundMin).map(([n, ms]) => `${n} ${Math.round(ms * 10) / 10}`).join("  ") +
      `  | ratios ${JSON.stringify(pairs)} | cal ${last.ratio}x load ${last.loadavg1m}`,
  );
}

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
function round4(n) {
  return Math.round(n * 10000) / 10000;
}

// Per-round samples: each round's sample for a module is the min of its
// RUNS_PER_MODULE runs (the tail of its recorded runs). Claims are computed
// on those samples, never on single runs.
const samples = new Map();
for (const mod of MODULES) {
  const all = times.get(mod.name);
  const perRound = [];
  for (let r = 0; r < ROUNDS; r++) {
    const baseIdx = WARMUP_ROUNDS + r * RUNS_PER_MODULE;
    const window = [];
    for (let k = 0; k < RUNS_PER_MODULE; k++) window.push(all[baseIdx + k]);
    if (window.some((m) => m === undefined)) throw new Error("probe: timing records are short of the declared shape");
    perRound.push(Math.min(...window));
  }
  samples.set(mod.name, perRound);
}

const verdicts = {};
const pairedRatio = (name) => {
  const ratios = samples.get(name).map((m, r) => m / samples.get("base")[r]);
  return {
    round_ratios: ratios.map(round4),
    median_ratio: round4(median(ratios)),
    min_ratio: round4(Math.min(...ratios)),
    max_ratio: round4(Math.max(...ratios)),
    floor_ratio: round4(Math.min(...samples.get(name)) / Math.min(...samples.get("base"))),
  };
};
for (const v of variants) verdicts[v.name] = pairedRatio(v.name);
verdicts["fill-share"] = pairedRatio("fill-share");

const walls = {};
for (const mod of MODULES) {
  const perRound = samples.get(mod.name);
  walls[mod.name] = {
    bytes: mod.bytes,
    floor_ms: Math.round(Math.min(...perRound) * 100) / 100,
    median_round_ms: Math.round(median(perRound) * 100) / 100,
    round_min_ms: perRound.map((m) => Math.round(m * 100) / 100),
    all_ms: times.get(mod.name).map((m) => Math.round(m * 100) / 100),
  };
}

const best = variants
  .map((v) => ({ name: v.name, median: verdicts[v.name].median_ratio, floor: verdicts[v.name].floor_ratio }))
  .sort((a, b) => a.median - b.median)[0];
const go = best.median <= 0.97 && best.floor <= 0.97;

// --- The wasmtime leg (optional) -------------------------------------------------
//
// The item's premise names wasmtime's tier alongside V8's baseline: unlike V8
// (which OSRs hot loops to TurboFan, its own scheduler), the wasmtime CLI runs
// the emitted order as-is through its single optimizing tier. The leg spawns
// the CLI per run (process start and engine compile are inside the wall —
// the committed baseline's wasmtime column convention), min-of-K per round,
// rotated order, base vs the deepest variants (where the load placement moves
// furthest).
let wasmtimeVerdict = null;
if (args.values.wasmtime) {
  const { spawnSync } = await import("node:child_process");
  const WT_ROUNDS = Number(args.values.wasmtime.split(",")[0] || "6");
  const WT_NAMES = ["base", ...variants.filter((v) => v.depth >= 8).map((v) => v.name)];
  const dir = mkdtempSync(join(os.tmpdir(), "rho-sched-"));
  const paths = new Map();
  try {
    for (const name of WT_NAMES) {
      const mod = MODULES.find((m) => m.name === name);
      const p = join(dir, `${name}.wasm`);
      writeFileSync(p, mod.wasm);
      paths.set(name, p);
    }
    const spawnRun = (name) => {
      const proc = spawnSync("wasmtime", ["-W", "unknown-imports-trap", "--invoke", "main", paths.get(name)], {
        encoding: "utf8",
      });
      if (proc.error || proc.status !== 0) {
        throw new Error(`wasmtime failed for ${name}: ${proc.stderr?.trim() || proc.error?.message}`);
      }
      if (!proc.stdout.includes(fullOut.trim())) {
        throw new Error(`wasmtime checksum mismatch for ${name}: got '${proc.stdout.trim()}'`);
      }
      return proc.stdout;
    };
    const wtTimes = new Map(WT_NAMES.map((n) => [n, []]));
    const wtSamples = new Map(WT_NAMES.map((n) => [n, []]));
    const WT_PER = 3;
    for (let round = 0; round < WT_ROUNDS; round++) {
      for (let i = 0; i < WT_NAMES.length; i++) {
        const name = WT_NAMES[(i + round) % WT_NAMES.length];
        let m = Infinity;
        for (let r = 0; r < WT_PER; r++) {
          const t0 = performance.now();
          spawnRun(name);
          const ms = performance.now() - t0;
          wtTimes.get(name).push(Math.round(ms * 100) / 100);
          if (ms < m) m = ms;
        }
        wtSamples.get(name).push(m);
      }
      const last = calPerRound[calPerRound.length - 1];
      console.log(
        `wasmtime round ${round}: ` +
          WT_NAMES.map((n) => `${n} ${Math.round(wtSamples.get(n)[wtSamples.get(n).length - 1] * 10) / 10}`).join("  ") +
          ` | cal ${last.ratio}x load ${last.loadavg1m}`,
      );
    }
    const wtRatios = {};
    for (const name of WT_NAMES) {
      if (name === "base") continue;
      const ratios = wtSamples.get(name).map((m, r) => m / wtSamples.get("base")[r]);
      wtRatios[name] = {
        round_ratios: ratios.map(round4),
        median_ratio: round4(median(ratios)),
        min_ratio: round4(Math.min(...ratios)),
        max_ratio: round4(Math.max(...ratios)),
        floor_ratio: round4(Math.min(...wtSamples.get(name)) / Math.min(...wtSamples.get("base"))),
      };
    }
    wasmtimeVerdict = {
      rounds: WT_ROUNDS,
      runs_per_module: WT_PER,
      walls: Object.fromEntries(WT_NAMES.map((n) => [
        n,
        {
          floor_ms: Math.round(Math.min(...wtSamples.get(n)) * 100) / 100,
          round_min_ms: wtSamples.get(n).map((m) => Math.round(m * 100) / 100),
          all_ms: wtTimes.get(n),
        },
      ])),
      ratios: wtRatios,
      note: "each run is one CLI spawn: process start + engine compile + the kernel run are inside the wall (the committed baseline's wasmtime column convention).",
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const record = {
  date: new Date().toISOString().slice(0, 10),
  machine: `${os.type()} ${os.arch()} (${os.cpus().length} cores)`,
  item: "todo 97 — instruction scheduling: the mandated hand-scheduled fir probe",
  method: `The tap stream (32 fully-unrolled groups) of fir's sample loop is reordered at depth D in {${DEPTHS.join(", ")}}: each tap's two element loads move D groups ahead of their mul/add consumers. ${WARMUP_ROUNDS} interleaved warm-up rounds, then ${ROUNDS} timed rounds; every round rotates the module order and reads the calibration kernel, and each module's round sample is the MIN of ${RUNS_PER_MODULE} runs (load only inflates a reading; the min is the house estimator under churn). The claim is the MEDIAN paired round ratio (variant-min/base-min inside one round), with the floor ratio (floor-of-round-mins against base's floor) as the best-case bound and the round-ratio spread naming the window's churn. The fill-share isolate (taps=1) attributes the non-tap share of the wall.`,
  verdict_rule: `GO when the best variant's median paired round ratio <= 0.97 AND its floor ratio <= 0.97 (a sustained >= 3% kernel win on both estimators); else NO-GO and item 97 closes on this record.`,
  verdict: go ? "GO" : "NO-GO",
  best_variant: best.name,
  best_median_ratio: best.median,
  checksum_full_lane: fullOut.trim(),
  checksum_fill_share: outputs.get("fill-share").trim(),
  module_bytes: Object.fromEntries(MODULES.map((m) => [m.name, m.bytes])),
  walls,
  ratios: verdicts,
  ...(wasmtimeVerdict ? { wasmtime: wasmtimeVerdict } : {}),
  calibration_per_round: calPerRound,
  loadavg_start: Math.round(loadStart * 100) / 100,
  loadavg_end: Math.round(os.loadavg()[0] * 100) / 100,
  load_note:
    "the machine runs under parallel load (parallel lane agents; ffmpeg baseline) — absolute walls are not claims, the within-round paired ratios are; each round's calibration ratio and 1-minute load average are recorded beside. If the round-ratio spread makes the median untrustworthy, the record names walls re-take owed (the repo's existing owed re-take).",
};
const outPath = resolve(REPO, "lab", args.values.out);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(record, null, 2) + "\n");

console.log(`\nverdict: ${go ? "GO" : "NO-GO"} (best ${best.name}: median ratio ${best.median}, floor ratio ${best.floor})`);
if (wasmtimeVerdict) {
  for (const [name, r] of Object.entries(wasmtimeVerdict.ratios)) {
    console.log(`  wasmtime ${name}: median ${r.median_ratio}  floor ${r.floor_ratio}`);
  }
}
for (const [name, r] of Object.entries(verdicts)) {
  console.log(`  ${name}: median ${r.median_ratio}  floor ${r.floor_ratio}  round-ratio min ${r.min_ratio} max ${r.max_ratio}`);
}
console.log(`\nrecord written to ${outPath}`);
