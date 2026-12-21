#!/usr/bin/env node
/**
 * Indexed-element read A/B (lab/results/rcidx-ab.json) — the RC-elision
 * lever on the indexed-element read: a read `ps[j].f` of a heap element
 * retains the element inside the get (the emitter's inline expansion emits
 * one rho_dup; the array keeps its own reference) and releases the read temp
 * right after (one rho_drop per read). The pass
 * (packages/compiler/src/rcborrow.ts, `elideIndexedElementRetains`) marks
 * the get `borrowResult` and deletes the drop where the window law can prove
 * the array's slot pins the element — zero RC operations per read. This
 * script measures what that buys on the particle-frame census kernel the
 * arena probe measured (lab/arena/today-structs.rho and its reuse twin: 4
 * field reads x 64 elements x 1000 frames = 256k retains + 256k releases per
 * run, unfixed by hoisting), with ONE compiler and the lever's own off
 * switch (`elementGetBorrowOpt: false`), so both sides of every ratio ride
 * the same build with every other pass identical.
 *
 * Validity law per run (lab/notes/arena.md's measurement recipe): the two
 * sides' stdout must be byte-identical across every run and every round (the
 * printed checksum is the run's identity — the bit-identity proof),
 * `__rho_live_objects()` == 0 after every run, 3 interleaved warm-ups,
 * min-of-12 interleaved timed rounds with an 8-round churn re-check at 1.5x.
 * The sides alternate inside every phase, so both sample the same load
 * window; only within-record ratios are claims (parallel lanes share this
 * machine). Traffic comes from separate counters builds (EmitOptions.
 * counters) — exact, load-independent reads of every rho_dup/rho_drop the
 * module executes, the get's internal bump included.
 *
 * The off side keeps the borrow-sandwich pass ON (only the indexed-element
 * lever is switched), and the harness asserts the census kernel's off build
 * carries zero IR `dup` instructions — every other sandwich in this kernel
 * has nothing to elide, so the wall delta and the counter delta are this
 * lever's alone.
 *
 * Run: pnpm build && node lab/rcidx-ab.mjs [--rounds 3] [--out results/rcidx-ab.json]
 *      (--smoke compiles and checks every kernel without timing or writing)
 */

import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "3" },
    out: { type: "string", default: "results/rcidx-ab.json" },
    smoke: { type: "boolean", default: false },
  },
});

const ROUNDS = Number(args.values.rounds);
const WARMUPS = 3;
const TIMED = 12;
const CHURN = 8;

const load0 = osMod.loadavg();

// --- Kernels -----------------------------------------------------------------
//
// The particle-frame census kernels of the arena probe (the probe's own
// sources, unmodified — same arithmetic, same checksums): `today` builds a
// fresh Array[Particle] per frame (the elements escape into the array, so
// escape promotion refuses them) and reads four f64 fields per element; the
// `reuse` twin hoists the collection and overwrites fields in place, then
// performs the same four reads. The reads are the lever's target in BOTH
// shapes — the arena probe's residual fact.

const KERNEL_DIR = join(LAB, "arena");
const KERNELS = [
  { name: "census-today", file: join(KERNEL_DIR, "today-structs.rho") },
  { name: "census-reuse", file: join(KERNEL_DIR, "reuse-structs.rho") },
].map((k) => ({ ...k, source: readFileSync(k.file, "utf8") }));

// --- Compile-side evidence ---------------------------------------------------

/** Whole-module IR counts (every non-extern function, nested flow included). */
function irCounts(ir) {
  const counts = { dup: 0, drop: 0, borrowGets: 0 };
  const walk = (instrs) => {
    for (const ins of instrs) {
      if (ins.k in counts) counts[ins.k] += 1;
      if (ins.k === "call" && ins.borrowResult === true) counts.borrowGets += 1;
      if (ins.k === "if") { walk(ins.then); walk(ins.else); }
      else if (ins.k === "while") { walk(ins.condInstrs); walk(ins.body); }
      else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  for (const f of ir.funcs) {
    if (f.extern !== undefined) continue;
    walk(f.body);
  }
  return counts;
}

function compileSide(kernel, leverOn, counters) {
  const reportSink = {};
  const options = {
    elementGetBorrowOpt: leverOn,
    ...(counters ? { build: { counters: true, onReport: (rep) => { reportSink.rep = rep; } } } : {}),
  };
  const r = compile(kernel.source, options);
  if (!r.ok) {
    throw new Error(`'${kernel.name}' (lever ${leverOn ? "on" : "off"}) failed to compile: ${r.diagnostics.map((d) => d.message).join("; ")}`);
  }
  if (!r.rcVerify?.ok) throw new Error(`'${kernel.name}' (lever ${leverOn ? "on" : "off"}) failed the RC balance check`);
  return { wasm: r.wasm, bytes: r.wasm.length, counts: irCounts(r.ir), counters: reportSink.rep?.counters };
}

const SIDES = new Map();
for (const kernel of KERNELS) {
  const off = compileSide(kernel, false, false);
  const on = compileSide(kernel, true, false);
  if (off.counts.dup !== 0) {
    throw new Error(`'${kernel.name}': the off build must carry zero IR dups (the kernel holds no other sandwich traffic)`);
  }
  if (on.counts.dup > off.counts.dup || on.counts.drop > off.counts.drop) {
    throw new Error(`'${kernel.name}': the lever must never add dup/drop instructions`);
  }
  // The counters builds are compiled separately so instrumentation never
  // rides the timing modules.
  const offCounters = compileSide(kernel, false, true);
  const onCounters = compileSide(kernel, true, true);
  SIDES.set(kernel.name, { off, on, offCounters, onCounters });
}

// --- Traffic (counters builds; exact, load-independent) ----------------------

if (args.values.smoke) {
  console.log("smoke: every kernel compiled both sides and the static evidence held");
  for (const kernel of KERNELS) {
    const c = SIDES.get(kernel.name);
    console.log(
      `${kernel.name}: off ${c.off.bytes} B (drop ${c.off.counts.drop}, borrowGets ${c.off.counts.borrowGets}), on ${c.on.bytes} B (drop ${c.on.counts.drop}, borrowGets ${c.on.counts.borrowGets})`,
    );
  }
  process.exit(0);
}

const traffic = {};
for (const kernel of KERNELS) {
  traffic[kernel.name] = {};
  for (const side of ["offCounters", "onCounters"]) {
    const built = SIDES.get(kernel.name)[side];
    const instance = await instantiateRho(built.wasm.slice(), () => {});
    instance.exports.main();
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) throw new Error(`${kernel.name}/${side} leaked ${live} object(s) on the counters build`);
    const view = new DataView(instance.exports.memory.buffer);
    const counters = built.counters;
    const totals = { allocs: 0, dups: 0, drops: 0 };
    for (let i = 0; i < counters.funcs.length; i++) {
      const cell = counters.base + i * 12;
      totals.allocs += view.getUint32(cell, true);
      totals.dups += view.getUint32(cell + 4, true);
      totals.drops += view.getUint32(cell + 8, true);
    }
    traffic[kernel.name][side === "offCounters" ? "off" : "on"] = totals;
  }
}

// --- Timing -------------------------------------------------------------------

const walls = {};
for (const kernel of KERNELS) {
  const sides = SIDES.get(kernel.name);
  const perSide = {};
  for (const side of ["off", "on"]) {
    const wasm = sides[side].wasm;
    let printed = "";
    const instance = await instantiateRho(wasm.slice(), (text) => {
      printed += text;
    });
    const main = instance.exports.main;
    if (typeof main !== "function") throw new Error(`kernel '${kernel.name}' has no main`);
    const live = () => instance.exports.__rho_live_objects();
    perSide[side] = () => {
      printed = "";
      const t0 = performance.now();
      main();
      const ms = performance.now() - t0;
      const alive = live();
      if (alive !== 0) throw new Error(`kernel '${kernel.name}/${side}' leaked ${alive} object(s)`);
      return { ms, out: printed };
    };
  }
  const order = ["off", "on"];
  const outputs = { off: new Set(), on: new Set() };
  const cross = new Set();
  const times = { off: [], on: [] };
  for (let round = 0; round < ROUNDS; round++) {
    // The sides alternate inside every phase of every round, so both sample
    // the same load window (the arena probe's interleave law).
    for (const phase of [WARMUPS, TIMED, CHURN]) {
      for (let r = 0; r < phase; r++) {
        const runs = order.map((side) => ({ side, run: perSide[side]() }));
        for (const { side, run } of runs) {
          outputs[side].add(run.out);
          cross.add(run.out);
          times[side].push(run.ms);
        }
      }
    }
  }
  if (cross.size !== 1) {
    throw new Error(`'${kernel.name}': the sides answered different stdout — the bit-identity proof failed`);
  }
  const wall = {};
  for (const side of order) {
    const runs = times[side];
    const mins = [];
    const churns = [];
    for (let round = 0; round < ROUNDS; round++) {
      const base = round * (WARMUPS + TIMED + CHURN);
      const batch = runs.slice(base + WARMUPS, base + WARMUPS + TIMED);
      const re = runs.slice(base + WARMUPS + TIMED, base + WARMUPS + TIMED + CHURN);
      mins.push(Math.min(...batch));
      churns.push(Math.min(...re));
    }
    wall[side] = {
      round_min_ms: mins.map(round3),
      churn_min_ms: churns.map(round3),
      churn_ok: churns.every((m, i) => m <= mins[i] * 1.5),
      min_of_mins_ms: round3(Math.min(...mins)),
      all_ms: runs.map(round3),
    };
  }
  wall.off_module_bytes = sides.off.bytes;
  wall.on_module_bytes = sides.on.bytes;
  wall.checksum = [...cross][0].trim();
  wall.ratio = round3(wall.on.min_of_mins_ms / wall.off.min_of_mins_ms);
  wall.round_verdicts = wall.off.round_min_ms.map((m, i) =>
    wall.on.round_min_ms[i] <= m ? "on-faster" : "off-faster",
  );
  walls[kernel.name] = wall;
}

function round3(n) { return Math.round(n * 1000) / 1000; }

const load1 = osMod.loadavg();

// --- Record -------------------------------------------------------------------

const record = {
  record: "indexed-element read A/B: the retained-window elision (rcborrow.ts's elideIndexedElementRetains) measured through its own off switch — one compiler, both sides",
  date: new Date().toISOString(),
  lever: "the indexed-element read's RC elision — the get's internal retain plus the per-read release deleted where the window law pins the array slot (borrowResult gets, the drops deleted); measured on the particle-frame census kernel the arena probe measured (lab/arena/today-structs.rho + reuse twin)",
  method: `House timing per leg: ${WARMUPS} warm-ups, min of ${TIMED} timed runs, ${CHURN}-run churn re-check within 1.5x, ${ROUNDS} rounds; the sides alternate inside every phase so both sample the same load window; min-of-mins across rounds is the floor. Every run asserts leak-freedom and byte-identical stdout across sides and rounds — the printed checksum is the bit-identity proof. Traffic from separate counters builds (EmitOptions.counters): exact reads of every rho_dup/rho_drop executed, the get's internal bump included.`,
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    model: osMod.cpus()[0]?.model,
    load_1m_start: Math.round(load0[0] * 100) / 100,
    load_1m_end: Math.round(load1[0] * 100) / 100,
    load_note: "parallel agent lanes share this machine; absolute walls are provisional, the within-record ratios (same interleaved window) are the claims",
  },
  switch: "compile(source, { elementGetBorrowOpt: false }) keeps the get's retain and the read temp's release; the default build promotes the window (verified by packages/compiler/test/element-read-elision.test.ts's refusal byte-identity pins and the off-build pin). The borrow-sandwich pass stays ON on both sides; the harness asserts the off build carries zero IR dups, so no other pass's traffic rides the delta.",
  traffic_per_run: Object.fromEntries(
    KERNELS.map((k) => [
      k.name,
      {
        off: traffic[k.name].off,
        on: traffic[k.name].on,
        note: "exact counter reads over one full run (1000 frames x 64 elements x 4 field reads); the retained pair is 256k dups + 257k/256k drops on the off side, the frame's own array release the only drops left on the promoted side",
      },
    ]),
  ),
  static_ir: Object.fromEntries(
    KERNELS.map((k) => [
      k.name,
      { off: SIDES.get(k.name).off.counts, on: SIDES.get(k.name).on.counts },
    ]),
  ),
  walls,
  reading: "ratio is on/off per kernel (min-of-mins across rounds); below 1.0 the lever won. round_verdicts carry each round's own sign under the shared load window.",
};

const outPath = args.values.out.startsWith("/")
  ? args.values.out
  : join(LAB, args.values.out);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${outPath}`);
for (const [name, wall] of Object.entries(walls)) {
  console.log(
    `${name}: off ${wall.off.min_of_mins_ms} ms, on ${wall.on.min_of_mins_ms} ms, ratio ${wall.ratio}, churn_ok=${wall.off.churn_ok && wall.on.churn_ok}, checksum ${wall.checksum}`,
  );
}
for (const kernel of KERNELS) {
  const t = traffic[kernel.name];
  console.log(
    `${kernel.name} traffic/run: dups ${t.off.dups}->${t.on.dups}, drops ${t.off.drops}->${t.on.drops}`,
  );
}
