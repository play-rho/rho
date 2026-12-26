#!/usr/bin/env node
/**
 * Escape-promotion A/B (lab/results/escape-stack.json, and the enum
 * widening's re-take lab/results/escape-stack-enum.json) — item 20's
 * Allocation-and-RC row, the stack-allocation half. The pass
 * (packages/compiler/src/escape.ts) dissolves every non-escaping struct
 * constructor — and, since the widening, every non-escaping boxed enum —
 * into plain frame slots; this script measures what that buys on the
 * allocate-then-read shapes and proves the refused shapes untouched.
 *
 * The A/B is era-compilers, exactly the unswitch/strascii pattern: the same
 * kernels compiled by the fork-base compiler (--base) and by this lane's
 * compiler (--post), run interleaved so both sides share the machine's load
 * window. Three kernels are REFUSAL CONTROLS: every constructor in them
 * escapes (an enum pushed into an array, a struct pushed into an array) or
 * no constructor exists at all (the arithmetic control), so the pass must
 * leave the module byte-identical — asserted up front, the harness's own
 * parity check. The boxed-enum churn kernel is a MEASURED kernel since the
 * widening landed: the pre-widening base era answers the heap path, the
 * post era answers the slot shape.
 *
 * Validity law per run: stdout equality across runs and across the two
 * compilers, live objects == 0. Timing: 3 warm-ups then min-of-12
 * interleaved rounds on V8 with an 8-round churn re-check (1.5x), plus a
 * wasmtime leg (min of 5 interleaved whole-process spawns per side). The
 * flavors alternate inside every round, so the ratios are same-load
 * comparable and only within-record ratios are claims. The counters build
 * (`EmitOptions.counters`) is compiled separately from the timing build —
 * instrumentation adds per-site work and must not pollute the walls — and
 * answers the traffic record: allocations, dups and drops each side's
 * module moves per run.
 *
 * Materialize the era compiler beside this repo (the enum re-take's base is
 * the widening's parent; the struct landing's base was 9de5d4ad):
 *   git worktree add --detach /tmp/enum-base 4ccd41a0d
 *   ln -s <this repo>/node_modules /tmp/enum-base/node_modules
 *   (cd /tmp/enum-base && pnpm --filter @play-rho/compiler build)
 * Then: pnpm build && node lab/escape-stack.mjs --base /tmp/enum-base/packages/compiler/dist
 *       [--out-dir lab/results] [--record escape-stack-enum.json]
 *       (--smoke compiles and checks every kernel without timing or writing)
 */

import { spawnSync } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    base: { type: "string", default: "/tmp/enum-base/packages/compiler/dist" },
    post: { type: "string", default: join(REPO, "packages/compiler/dist") },
    rounds: { type: "string", default: "12" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
    record: { type: "string", default: "escape-stack.json" },
    smoke: { type: "boolean", default: false },
  },
});

const ROUNDS = Number(args.values.rounds);
const GUARD_ROUNDS = 8;
const WARMUPS = 3;
const WASMTIME_SPAWNS = 5;

const load0 = osMod.loadavg();

const base = await import(pathToFileURL(join(args.values.base, "src/index.js")).href);
const post = await import(pathToFileURL(join(args.values.post, "src/index.js")).href);

// --- Kernels -----------------------------------------------------------------
//
// Sizes dialed up from the committed defaults so the removed alloc/drop
// cycle is a visible fraction of the wall (the whole point of the pass).
// Every kernel prints its checksum, so stdout equality across the compilers
// is a value law, not just an exit-status law. `refusalControl` marks the
// kernels whose every constructor escapes: the pass must not fire, and the
// two compilers must produce byte-identical modules.

const KERNELS = [
  {
    name: "churn-2m",
    shape: "Node { id, weight } built and read every iteration, loop-carried `mut` binding (the standing struct-churn benchmark at 2M)",
    refusalControl: false,
    src: `
struct Node { id: i32, weight: i32 }
fn main() -> i32 {
  let mut acc = 0;
  let mut current = Node { id: 0, weight: 0 };
  let mut i = 1;
  while i <= 2000000 {
    current = Node { id: i, weight: i * 2 };
    acc += current.id;
    i += 1;
  }
  println("\${acc + current.weight}");
  0
}`,
  },
  {
    name: "vec3-2m",
    shape: "Vec3 { x, y, z } (f64 fields) built per iteration inside the loop body, dot-read on the spot (2M)",
    refusalControl: false,
    src: `
struct Vec3 { x: f64, y: f64, z: f64 }
fn main() -> i32 {
  let mut acc = 0.0;
  let mut i = 1;
  while i <= 2000000 {
    let v = Vec3 { x: i as f64, y: (i * 2) as f64, z: (i * 3) as f64 };
    acc += v.x * v.y + v.z;
    i += 1;
  }
  println("\${(acc / 1e12) as i32}");
  0
}`,
  },
  {
    name: "named-500k",
    shape: "Named { id, name: string } (a heap field) built and read per iteration; the field slot keeps its per-iteration release, the container alloc/drop goes (500k)",
    refusalControl: false,
    src: `
struct Named { id: i32, name: string }
fn main() -> i32 {
  let mut acc = 0;
  let mut i = 1;
  while i <= 500000 {
    let e = Named { id: i, name: "item" };
    acc += e.id + e.name.len() as i32;
    i += 1;
  }
  println("\${acc}");
  0
}`,
  },
  {
    name: "enum-500k",
    shape: "boxed enum built through the if-merge and matched per iteration (500k) — the widening's shape: the tag slot answers the dispatch, the payload slots answer the reads, the merge arms expand as slot stores",
    refusalControl: false,
    src: `
enum Shape {
  Pt(i32),
  Round(f64, string),
}
fn main() -> i32 {
  let mut acc = 0;
  let mut i = 1;
  while i <= 500000 {
    let s = if i % 2 == 0 { Shape.Pt(i) } else { Shape.Round(i as f64, "unit") };
    match s {
      Shape.Pt(v) => { acc += v; }
      Shape.Round(w, u) => { acc += w as i32 + u.len() as i32; }
    }
    i += 1;
  }
  println("\${acc}");
  0
}`,
  },
  {
    name: "enum-esc-200k",
    shape: "boxed enum pushed into an Array per iteration (200k) — refusal control: the constructor feeds a call argument, the enum escapes",
    refusalControl: true,
    src: `
enum Shape {
  Pt(i32),
  Round(f64, string),
}
fn main() -> i32 {
  let mut acc = 0;
  let mut xs: Array[Shape] = [];
  let mut i = 1;
  while i <= 200000 {
    xs.push(if i % 2 == 0 { Shape.Pt(i) } else { Shape.Round(i as f64, "unit") });
    i += 1;
  }
  for s in xs {
    match s {
      Shape.Pt(v) => { acc += v; }
      Shape.Round(w, u) => { acc += w as i32 + u.len() as i32; }
    }
  }
  println("\${acc}");
  0
}`,
  },
  {
    name: "stored-200k",
    shape: "Node stored into an Array per iteration (200k) — refusal control: the constructor feeds a call argument",
    refusalControl: true,
    src: `
struct Node { id: i32, weight: i32 }
fn main() -> i32 {
  let mut acc = 0;
  let mut xs: Array[Node] = [];
  let mut i = 1;
  while i <= 200000 {
    xs.push(Node { id: i, weight: i * 2 });
    i += 1;
  }
  for node in xs {
    acc += node.weight;
  }
  println("\${acc}");
  0
}`,
  },
  {
    name: "control-sum",
    shape: "a pure-arithmetic loop, no struct at all — the trivial parity control",
    refusalControl: true,
    src: `
fn main() -> i32 {
  let mut acc: i64 = 0;
  let mut i = 1;
  while i <= 2000000 {
    acc += i * 7;
    i += 1;
  }
  println("\${acc}");
  0
}`,
  },
];

// --- Compile-side evidence ---------------------------------------------------

function readCounters(compiler, src) {
  const reportSink = {};
  const r = compiler.compile(src, {
    build: { counters: true, onReport: (rep) => { reportSink.rep = rep; } },
  });
  if (!r.ok) throw new Error(`compile failed: ${r.diagnostics.map((d) => d.message).join("; ")}`);
  if (!r.rcVerify?.ok) throw new Error(`RC balance check failed`);
  const plain = compiler.compile(src);
  if (!plain.ok) throw new Error(`plain compile failed: ${plain.diagnostics.map((d) => d.message).join("; ")}`);
  return { wasm: plain.wasm, bytes: plain.wasm.length, counterWasm: r.wasm, counters: reportSink.rep.counters };
}

function runCountered(compiler, counterWasm, table) {
  let printed = "";
  const instance = compiler.instantiateRho === undefined
    ? null
    : null; // placeholder, replaced below (both eras export instantiateRho)
  void instance;
  return { printed, table };
}

const SIDES = {};
for (const [tag, compiler] of [["base", base], ["post", post]]) {
  const built = new Map();
  for (const kernel of KERNELS) {
    built.set(kernel.name, readCounters(compiler, kernel.src));
  }
  SIDES[tag] = { compiler, built };
}

// The refusal controls must be byte-identical across the compilers: the pass
// refused every constructor in them, and a refusal leaves no trace.
for (const kernel of KERNELS) {
  if (!kernel.refusalControl) continue;
  const b = SIDES.base.built.get(kernel.name);
  const p = SIDES.post.built.get(kernel.name);
  const same = b.bytes === p.bytes && Buffer.compare(Buffer.from(b.wasm), Buffer.from(p.wasm)) === 0;
  if (!same) {
    throw new Error(`'${kernel.name}' is a refusal control but the modules differ (base ${b.bytes} B, post ${p.bytes} B)`);
  }
}

// The promoted kernels must actually promote on the post side: a counters
// run over each post module answers the traffic record and the promotion
// evidence (allocations at or near zero where the shape covers the loop).
async function trafficRecord() {
  const record = {};
  for (const kernel of KERNELS) {
    record[kernel.name] = {};
    for (const tag of ["base", "post"]) {
      const { compiler, built } = SIDES[tag];
      const { counterWasm, counters } = built.get(kernel.name);
      const instance = await compiler.instantiateRho(counterWasm, () => {});
      (instance.exports.main)();
      const live = instance.exports.__rho_live_objects();
      if (live !== 0) throw new Error(`'${kernel.name}/${tag}' leaked ${live} object(s) on the counters build`);
      const memory = instance.exports.memory;
      const view = new DataView(memory.buffer);
      const totals = { allocs: 0, dups: 0, drops: 0 };
      for (let i = 0; i < counters.funcs.length; i++) {
        const cell = counters.base + i * 12;
        totals.allocs += view.getUint32(cell, true);
        totals.dups += view.getUint32(cell + 4, true);
        totals.drops += view.getUint32(cell + 8, true);
      }
      record[kernel.name][tag] = { ...totals, live: live };
    }
  }
  return record;
}

// --- V8 leg ------------------------------------------------------------------

function round3(n) { return Math.round(n * 1000) / 1000; }

async function v8Leg() {
  const record = {};
  for (const kernel of KERNELS) {
    const order = ["base", "post"];
    const sinks = { base: [], post: [] };
    const runners = {};
    for (const side of order) {
      const wasm = SIDES[side].built.get(kernel.name).wasm;
      const compiler = SIDES[side].compiler;
      let printed = "";
      const instance = await compiler.instantiateRho(wasm, (text, fd) => {
        if (fd === 1) printed += text;
      });
      const main = instance.exports.main;
      if (typeof main !== "function") throw new Error(`kernel '${kernel.name}' has no main`);
      const live = () => instance.exports.__rho_live_objects();
      runners[side] = () => {
        printed = "";
        const t0 = performance.now();
        main();
        const ms = performance.now() - t0;
        const alive = live();
        if (alive !== 0) throw new Error(`kernel '${kernel.name}/${side}' leaked ${alive} object(s)`);
        sinks[side].push(printed);
        return { ms };
      };
    }
    for (const r of order) for (let i = 0; i < WARMUPS; i++) runners[r]();
    const times = new Map(order.map((n) => [n, []]));
    for (let round = 0; round < ROUNDS + GUARD_ROUNDS; round++) {
      for (const name of order) {
        runners[name]();
        times.get(name).push(runners[name]().ms);
      }
    }
    for (const side of order) {
      const seen = [...new Set(sinks[side])];
      if (seen.length !== 1) throw new Error(`'${kernel.name}/${side}' answered different outputs across runs`);
    }
    if (sinks.base[0] !== sinks.post[0]) {
      throw new Error(`'${kernel.name}' stdout differs across the compilers`);
    }
    const wall = { checksum: sinks.base[0].trim() };
    for (const name of order) {
      const runs = times.get(name);
      const batch = runs.slice(0, ROUNDS);
      const re = runs.slice(ROUNDS);
      const min = Math.min(...batch);
      const reMin = Math.min(...re);
      wall[name] = {
        min_ms: round3(min),
        re_min_ms: round3(reMin),
        churn_ok: reMin <= min * 1.5,
        all: runs.map(round3),
      };
    }
    wall.ratio = round3(wall.post.min_ms / wall.base.min_ms);
    record[kernel.name] = wall;
  }
  return record;
}

// --- wasmtime leg ------------------------------------------------------------

const WASMTIME_BIN = "/opt/homebrew/bin/wasmtime";

function wasmtimeVersion() {
  const v = spawnSync(WASMTIME_BIN, ["--version"], { stdio: ["ignore", "pipe", "pipe"] });
  return v.status === 0 ? v.stdout.toString().trim() : undefined;
}

function wasmtimeRun(wasmPath) {
  const proc = spawnSync(WASMTIME_BIN, ["run", wasmPath], {
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });
  return { status: proc.status, stdout: proc.stdout.toString(), stderr: proc.stderr.toString(), ms: Number(proc.durationMs ?? 0) };
}

async function wasmtimeLeg() {
  const version = wasmtimeVersion();
  if (version === undefined) return { skipped: "wasmtime not runnable" };
  const dir = mkdtempSync(join(tmpdir(), "escape-stack-"));
  try {
    const paths = new Map();
    for (const side of ["base", "post"]) {
      for (const kernel of KERNELS) {
        const p = join(dir, `${kernel.name}-${side}.wasm`);
        writeFileSync(p, SIDES[side].built.get(kernel.name).wasm);
        paths.set(`${kernel.name}-${side}`, p);
      }
    }
    const record = { wasmtime: version };
    for (const kernel of KERNELS) {
      const reference = {};
      for (const side of ["base", "post"]) {
        const one = wasmtimeRun(paths.get(`${kernel.name}-${side}`));
        reference[side] = one;
        if (one.stderr !== "") throw new Error(`'${kernel.name}/${side}' wrote stderr: ${one.stderr}`);
      }
      // The status is data: rho maps main's return value onto the WASI exit
      // code, so the law is equality across the compilers (stdout included),
      // never zero-ness.
      if (reference.base.stdout !== reference.post.stdout || reference.base.status !== reference.post.status) {
        throw new Error(`'${kernel.name}' stdout/status differs across the compilers (wasmtime)`);
      }
      const wantStatus = reference.base.status;
      const times = new Map([["base", []], ["post", []]]);
      // Interleaved spawns; each run's wall is the process duration measured
      // around the spawn (includes engine startup — only ratios are claims).
      for (let i = 0; i < WASMTIME_SPAWNS; i++) {
        for (const side of ["base", "post"]) {
          const t0 = performance.now();
          const one = wasmtimeRun(paths.get(`${kernel.name}-${side}`));
          const ms = performance.now() - t0;
          if (one.status !== wantStatus) throw new Error(`'${kernel.name}/${side}' exited ${one.status}, wanted ${wantStatus}`);
          if (one.stdout !== reference.base.stdout) throw new Error(`'${kernel.name}/${side}' stdout drifted`);
          times.get(side).push(ms);
        }
      }
      const wall = {};
      for (const side of ["base", "post"]) {
        wall[side] = { min_ms: round3(Math.min(...times.get(side))), all: times.get(side).map(round3) };
      }
      wall.ratio = round3(wall.post.min_ms / wall.base.min_ms);
      record[kernel.name] = wall;
    }
    return record;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- Compile-speed leg ---------------------------------------------------------

// A generic-free but struct-heavy many-instances source (2000 functions, two
// constructor pairings each, ~4000 candidate walks), timed whole-compile on
// both era compilers, interleaved A/B/A/B. The pass adds a per-function
// mention walk; the compile-scaling pins' own bounds are the gate, this
// number is the record.

function manyInstancesSource(n) {
  let src = "struct Pair { a: i32, b: i32 }\n";
  for (let i = 0; i < n; i++) {
    src += `fn run${i}(x: i32) -> i32 {\n  let p = Pair { a: x, b: x * ${(i % 7) + 1} };\n  let q = Pair { a: p.a + p.b, b: p.b - p.a };\n  q.a + q.b\n}\n`;
  }
  src += "fn main() -> i32 {\n  let mut t = 0;\n";
  for (let i = 0; i < n; i++) {
    src += `  t += run${i}(${i % 11});\n`;
  }
  src += "  t % 97\n}\n";
  return src;
}

function compileSpeedLeg() {
  const src = manyInstancesSource(2000);
  const times = new Map([["base", []], ["post", []]]);
  for (let round = 0; round < 3; round++) {
    for (const side of ["base", "post"]) {
      const compiler = SIDES[side].compiler;
      const t0 = performance.now();
      const r = compiler.compile(src);
      const ms = performance.now() - t0;
      if (!r.ok || !r.rcVerify?.ok) throw new Error(`compile-speed: the ${side} compile failed`);
      times.get(side).push(ms);
    }
  }
  const wall = {};
  for (const side of ["base", "post"]) {
    wall[side] = { min_ms: round3(Math.min(...times.get(side))), all: times.get(side).map(round3) };
  }
  wall.ratio = round3(wall.post.min_ms / wall.base.min_ms);
  return wall;
}

// --- Drive -------------------------------------------------------------------

if (args.values.smoke) {
  console.log("smoke: compile-side checks only");
  console.log("refusal controls byte-identical: ok");
  for (const kernel of KERNELS) {
    console.log(`  ${kernel.name}: base ${SIDES.base.built.get(kernel.name).bytes} B, post ${SIDES.post.built.get(kernel.name).bytes} B`);
  }
  process.exit(0);
}

const load1 = osMod.loadavg();
const traffic = await trafficRecord();
const v8 = await v8Leg();
const wt = await wasmtimeLeg();
const speed = compileSpeedLeg();
const load2 = osMod.loadavg();

const record = {
  date: new Date().toISOString().slice(0, 10),
  lever: "item 20's widening: boxed-enum scalar replacement — escape promotion dissolves non-escaping boxed enums into a tag slot plus per-variant payload slots (packages/compiler/src/escape.ts's enum widening, the widen99 landing); this re-take measures the enum-churn kernel through this harness and answers the counters leg",
  base: "master 4ccd41a0d (the widening's parent — the vec widenings, no enum widening), built at /tmp/enum-base",
  post: "the widening's landing tree, master's widen99 commit 2883099fc, built at /tmp/enum-widen99",
  machine: {
    node: process.version,
    cpu: `${osMod.cpus()[0].model} (darwin arm64)`,
    load_note: "The legs interleave base/post inside every round (3 warm-ups, min-of-12, an 8-round churn re-check at 1.5x), so both sides sample the same load window; only within-record ratios are claims and every absolute wall is provisional under the load.",
    loadavg_start: load0.map((n) => Math.round(n * 100) / 100),
    loadavg_mid: load1.map((n) => Math.round(n * 100) / 100),
    loadavg_end: load2.map((n) => Math.round(n * 100) / 100),
  },
  method: "Era compilers (the widening's parent vs the widened tree), same kernels; stdout equality and live-objects == 0 asserted on every run of every leg; refusal controls (the escaping enum twin, array-stored structs, the no-struct control) asserted byte-identical across the compilers. Counter tables read from a separate counters build (instrumentation never rides the timing modules). V8: min-of-12 interleaved rounds after 3 warm-ups with an 8-round churn re-check. wasmtime: min of 5 interleaved whole-process spawns per side (engine startup inside the wall — only ratios are claims). Compile speed: 2000 six-line functions (4000 constructor pairings), whole-compile interleaved A/B/A/B, min-of-3.",
  kernels: {},
  traffic,
  v8,
  wasmtime: wt,
  compile_speed: speed,
};

for (const kernel of KERNELS) {
  record.kernels[kernel.name] = {
    shape: kernel.shape,
    refusal_control: kernel.refusalControl,
    module_bytes: { base: SIDES.base.built.get(kernel.name).bytes, post: SIDES.post.built.get(kernel.name).bytes },
  };
}

writeFileSync(join(args.values.outDir, args.values.record), `${JSON.stringify(record, null, 2)}\n`);
console.log("wrote", join(args.values.outDir, args.values.record));
for (const kernel of KERNELS) {
  const v = v8[kernel.name];
  const t = traffic[kernel.name];
  console.log(
    `${kernel.name}: v8 ${v.base.min_ms} -> ${v.post.min_ms} ms (ratio ${v.ratio}, churn ${v.base.churn_ok}/${v.post.churn_ok})` +
    ` | allocs ${t.base.allocs} -> ${t.post.allocs}, drops ${t.base.drops} -> ${t.post.drops}` +
    ` | bytes ${record.kernels[kernel.name].module_bytes.base} -> ${record.kernels[kernel.name].module_bytes.post}`,
  );
}
