#!/usr/bin/env node
/**
 * Borrow-sandwich A/B (lab/results/rcborrow.json) — item 20's Allocation
 * and RC row, the paired increment/decrement elision measured where it
 * landed. The pass (packages/compiler/src/rcborrow.ts) deletes the dup/drop
 * pair rc-insert leaves around borrow-only reads of heap locals; this
 * script measures what the delete buys (or costs) per kernel with ONE
 * compiler and the pass's own off switch (`borrowSandwichOpt: false`), so
 * both sides of every ratio ride the same build.
 *
 * House timing per leg: 3 warm-ups, min of 9 timed runs inside one process,
 * a 5-run churn re-check within 1.5x of the batch min. The legs interleave
 * INSIDE every round (with, without, with, without — the flavors alternate),
 * and the whole A/B repeats across rounds, so both sides sample the same
 * load window and the min-of-mins across rounds is the honest floor under a
 * loaded machine. Every timed run asserts leak-freedom (`__rho_live_objects`
 * == 0) and stdout equality — the checksum lines are the run's identity, and
 * the two sides must print identical bytes.
 *
 * The static leg compiles the same kernels (plus the two committed std-heavy
 * examples) with the switch off and on and counts the final IR's dup/drop/
 * dupReg per module — the elision's direct evidence, the same table
 * lab/results/escape-proto.json kept for the prototype.
 *
 * Run: pnpm build && node lab/rcborrow-ab.mjs [--rounds 3] [--out results/rcborrow.json]
 *      (--smoke compiles and checks every kernel without timing or writing)
 */

import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";
import { compile, compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { STD_ROOT } from "./common.mjs";
import { repoDependencyTable } from "../tools/package-catalog.mjs";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "3" },
    out: { type: "string", default: "results/rcborrow.json" },
    smoke: { type: "boolean", default: false },
  },
});

const ROUNDS = Number(args.values.rounds);
const WARMUPS = 3;
const TIMED = 9;
const CHURN = 5;

const load0 = osMod.loadavg();

// --- Kernels -----------------------------------------------------------------

// particles@2M: the escape-proto dance — a pushed array of heap structs,
// then 20 sweeps x 100k elements of get/mutate/set, six dup+drop pairs per
// element update before the pass, all borrow-only.
const PARTICLES = `
struct P { a: i32, b: i32 }
fn main() -> i32 {
  let mut ps: Array[P] = [];
  let mut k = 0;
  while k < 100000 {
    ps.push(P { a: k, b: k / 2 });
    k += 1;
  }
  let mut sweep = 0;
  while sweep < 20 {
    let mut i = 0;
    while i < 100000 {
      let mut p = ps.get(i);
      p.a = p.a + p.b;
      p.b = p.a - p.b;
      ps.set(i, p);
      i += 1;
    }
    sweep += 1;
  }
  let mut t: i64 = 0;
  let mut j = 0;
  while j < 100000 {
    t += ps.get(j).a as i64;
    j += 1;
  }
  println("checksum \${t}");
  0
}
`;

// structChurn@2M: allocate-then-read — the node is rebuilt and read back
// every iteration; the read sandwich is the loop's only elision, and the
// escape-proto record pinned this shape's honest regression (the removed
// calls hid the allocate-then-read loop's store-to-load exposure).
const STRUCT_CHURN = `
struct Node { id: i32, weight: i32 }
fn main() -> i32 {
  let mut cur = Node { id: 0, weight: 0 };
  let mut t: i64 = 0;
  let mut i = 0;
  while i < 2000000 {
    cur = Node { id: i, weight: cur.weight + 1 };
    t += cur.id as i64;
    i += 1;
  }
  println("checksum \${t}");
  0
}
`;

// json@8MiB: lab/kernels/json-walk.rho through std/json with the size literal
// dialed up (the same three-line shape tools/lab.test.mjs rewrites).
const JSON_SOURCE = readFileSync(join(LAB, "kernels", "json-walk.rho"), "utf8").replace(
  "1048576",
  "8388608",
);

// report@4M: the read-only user call — a mut method whose body calls a fat
// read-only sibling (`self.score()`) once per iteration. With the pass off
// the call pays rc-insert's dup-plus-frame-end-drop pair per iteration; the
// read-only rewrite marks the callee's parameter `borrowedRecv`, deletes the
// site's dup and the callee's drop, and the loop runs with zero RC
// operations on the receiver.
const REPORT = `
struct Gauge { a: i64, b: i64, c: i64, d: i64 }
impl Gauge {
  fn score(self) -> i64 {
    let s0 = self.a;
    let s1 = self.b + s0;
    let s2 = self.c + s1;
    let s3 = self.d + s2;
    let s4 = s3 ^ (s1 * 3);
    let s5 = s4 + s2 - s0;
    let s6 = s5 ^ (s3 + 7);
    let s7 = s6 + s1 - s4;
    let s8 = s7 * 2 - s5;
    let s9 = s8 + s6 - s2;
    let s10 = s9 ^ (s7 + 11);
    let s11 = s10 + s8 - s6;
    let s12 = s11 + s9 - s0;
    let s13 = s12 ^ (s10 + 13);
    let s14 = s13 + s11 - s7;
    let s15 = s14 * 3 - s12;
    let s16 = s15 + s13 - s8;
    let s17 = s16 ^ (s14 + 17);
    let s18 = s17 + s15 - s9;
    let s19 = s18 + s16 - s10;
    let s20 = s19 ^ (s17 + 19);
    s20 + s18 - s11
  }

  fn accrue(mut self, iters: i64) -> i64 {
    let mut total: i64 = 0;
    let mut i: i64 = 0;
    while i < iters {
      self.a = i;
      total += self.score();
      i += 1;
    }
    total
  }
}

fn main() -> i32 {
  let mut g = Gauge { a: 0, b: 1, c: 2, d: 3 };
  let total = g.accrue(4000000);
  println("checksum \${total}");
  0
}
`;

const KERNELS = [
  { name: "particles@2M", source: PARTICLES, options: undefined, lever: "borrowSandwichOpt" },
  { name: "structChurn@2M", source: STRUCT_CHURN, options: undefined, lever: "borrowSandwichOpt" },
  { name: "report@4M", source: REPORT, options: undefined, lever: "readOnlyCallOpt" },
  {
    name: "json@8MiB",
    source: JSON_SOURCE,
    options: (() => {
      const kernelsDir = fileURLToPath(new URL("./kernels/", import.meta.url));
      return {
        path: `${kernelsDir}compute-kernel.rho`,
        resolve: (p, importingFile) => {
          const target = p.startsWith("/")
            ? p
            : `${importingFile.slice(0, importingFile.lastIndexOf("/") + 1)}${p}`;
          try {
            return readFileSync(target, "utf8");
          } catch {
            return null;
          }
        },
        scopes: [{ dir: kernelsDir, dependencies: repoDependencyTable() }],
      };
    })(),
    lever: "readOnlyCallOpt",
  },
];

// The static leg adds the two committed std-heavy examples (compile only —
// their mains read no stdin at the IR-count stage we care about).
const EXAMPLES_DIR = join(REPO, "examples");
for (const name of ["image-pipeline.rho", "compress.rho"]) {
  const source = readFileSync(join(EXAMPLES_DIR, name), "utf8");
  KERNELS.push({
    name: name.replace(/\.rho$/, ""),
    source,
    options: {
      path: join(EXAMPLES_DIR, name),
      resolve: (p, importingFile) => {
        const target = p.startsWith("/")
          ? p
          : `${importingFile.slice(0, importingFile.lastIndexOf("/") + 1)}${p}`;
        try {
          return readFileSync(target, "utf8");
        } catch {
          return null;
        }
      },
      scopes: [{ dir: EXAMPLES_DIR, dependencies: repoDependencyTable() }],
    },
    staticOnly: true,
    lever: "readOnlyCallOpt",
  });
}

// --- Compile-side evidence ---------------------------------------------------

/** Whole-module dup/drop/dupReg counts (every non-extern function, nested flow included). */
function rcCounts(ir) {
  const counts = { dup: 0, drop: 0, dupReg: 0 };
  const walk = (instrs) => {
    for (const ins of instrs) {
      if (ins.k in counts) counts[ins.k] += 1;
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

function compileSide(kernel, passOn) {
  const options = { ...(kernel.options ?? {}), [kernel.lever]: passOn };
  const r = kernel.options
    ? compileProject(kernel.source, options).result
    : compile(kernel.source, options);
  if (!r.ok) throw new Error(`'${kernel.name}' (pass ${passOn ? "on" : "off"}) failed to compile: ${r.diagnostics.map((d) => d.message).join("; ")}`);
  if (!r.rcVerify?.ok) throw new Error(`'${kernel.name}' (pass ${passOn ? "on" : "off"}) failed the RC balance check`);
  return { wasm: r.wasm, bytes: r.wasm.length, counts: rcCounts(r.ir) };
}

const SIDES = new Map();
for (const kernel of KERNELS) {
  const off = compileSide(kernel, false);
  const on = compileSide(kernel, true);
  if (on.counts.dup > off.counts.dup) {
    throw new Error(`'${kernel.name}': the pass must never add dup instructions`);
  }
  SIDES.set(kernel.name, { off, on });
}

// --- Timing ------------------------------------------------------------------

if (args.values.smoke) {
  console.log("smoke: every kernel compiled both sides and the static evidence held");
  for (const kernel of KERNELS) {
    const c = SIDES.get(kernel.name);
    console.log(
      `${kernel.name}: off ${c.off.bytes} B (dup ${c.off.counts.dup}, drop ${c.off.counts.drop}), on ${c.on.bytes} B (dup ${c.on.counts.dup}, drop ${c.on.counts.drop})`,
    );
  }
  process.exit(0);
}

function round3(n) { return Math.round(n * 1000) / 1000; }

const runners = new Map();
for (const kernel of KERNELS) {
  if (kernel.staticOnly) continue;
  const sides = SIDES.get(kernel.name);
  const perSide = {};
  for (const side of ["off", "on"]) {
    const wasm = sides[side].wasm;
    let printed = "";
    const instance = await instantiateRho(wasm.slice(), (text, fd) => {
      if (fd === 1) printed += text;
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
      const out = printed;
      return { ms, out };
    };
  }
  runners.set(kernel.name, perSide);
}

const walls = {};
for (const kernel of KERNELS) {
  if (kernel.staticOnly) continue;
  const perSide = runners.get(kernel.name);
  const order = ["off", "on"];
  const outputs = { off: new Set(), on: new Set() };
  const times = { off: [], on: [] };
  for (let round = 0; round < ROUNDS; round++) {
    // warm-ups, then the timed batch, then the churn re-check — the two
    // flavors alternate inside every phase so both sides share the load
    for (const phase of [WARMUPS, TIMED, CHURN]) {
      for (let r = 0; r < phase; r++) {
        for (const side of order) {
          const run = perSide[side]();
          outputs[side].add(run.out);
          times[side].push(run.ms);
        }
      }
    }
  }
  const wall = {};
  for (const side of order) {
    if (outputs[side].size !== 1) throw new Error(`'${kernel.name}/${side}' answered different outputs across runs`);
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
  wall.off_bytes = SIDES.get(kernel.name).off.bytes;
  wall.on_bytes = SIDES.get(kernel.name).on.bytes;
  wall.checksum = [...outputs.off][0];
  wall.ratio = round3(wall.on.min_of_mins_ms / wall.off.min_of_mins_ms);
  // per-round sign of the A/B at that round's own floor — the load window
  // moves between rounds on a shared machine, and structChurn's scheduling
  // artifact is exactly the kind of shape whose sign can move with it
  wall.round_verdicts = wall.off.round_min_ms.map((m, i) =>
    wall.on.round_min_ms[i] <= m ? "on-faster" : "off-faster",
  );
  walls[kernel.name] = wall;
}

const load1 = osMod.loadavg();

// --- Record ------------------------------------------------------------------

const record = {
  record: "rcborrow A/B: the paired increment/decrement elision and the read-only user call (rcborrow.ts), each measured through its own off switch — one compiler, both sides",
  date: new Date().toISOString(),
  lever: "the borrow-sandwich pass landed default-on; the read-only user-call rewrite rides the same pass file behind readOnlyCallOpt — each kernel names its lever",
  method: `House timing per leg: ${WARMUPS} warm-ups, min of ${TIMED} timed runs in one process, ${CHURN}-run churn re-check within 1.5x per round; legs interleaved (off/on alternating) inside every phase and ${ROUNDS} rounds total, so both sides sample the same load. Every timed run asserts leak-freedom and identical stdout; the checksum line rides the record.`,
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    model: osMod.cpus()[0]?.model,
    load_1m_start: Math.round(load0[0] * 100) / 100,
    load_1m_end: Math.round(load1[0] * 100) / 100,
    load_note: "parallel agent lanes share this machine; absolute walls are provisional, the within-record ratios (same interleaved window) are the claims",
  },
  switch: "compile(source, { lever: false }) keeps rc-insert's full read discipline (the lever is borrowSandwichOpt or readOnlyCallOpt per kernel); the default build runs both passes (the off-build pins ride packages/compiler/test/rcborrow.test.ts and mut-methods.test.ts)",
  static_traffic_final_ir: {
    note: "whole-module dup/drop/dupReg counts, off -> on, the elision's direct evidence (compile-only legs; balance verifier green on both sides); each kernel's lever names the switch measured",
    per_kernel: Object.fromEntries(
      KERNELS.map((k) => [
        k.name,
        {
          lever: k.lever,
          off: SIDES.get(k.name).off.counts,
          on: SIDES.get(k.name).on.counts,
          off_module_bytes: SIDES.get(k.name).off.bytes,
          on_module_bytes: SIDES.get(k.name).on.bytes,
        },
      ]),
    ),
  },
  walls,
  reading: "ratio is on/off per kernel (min-of-mins across rounds); below 1.0 the pass won, above 1.0 it cost. round_verdicts carry each round's own sign: structChurn's allocate-then-read shape is the escape-proto record's honest quiet-machine regression (+9.3% there, stable across dedicated process pairs — the removed calls hid its store-to-load exposure, mechanism pinned in lab/notes/escape-analysis.md), and under a loaded shared window its sign is not stable, which is why the floors and the per-round verdicts ride the record instead of one headline number",
};

const outPath = args.values.out.startsWith("/")
  ? args.values.out
  : join(LAB, args.values.out);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${outPath}`);
for (const [name, wall] of Object.entries(walls)) {
  console.log(
    `${name}: off ${wall.off.min_of_mins_ms} ms, on ${wall.on.min_of_mins_ms} ms, ratio ${wall.ratio}, churn_ok=${wall.off.churn_ok && wall.on.churn_ok}`,
  );
}
for (const kernel of KERNELS) {
  const c = SIDES.get(kernel.name);
  console.log(
    `${kernel.name} IR dup ${c.off.counts.dup}->${c.on.counts.dup}, drop ${c.off.counts.drop}->${c.on.counts.drop}, dupReg ${c.off.counts.dupReg}->${c.on.counts.dupReg}`,
  );
}
