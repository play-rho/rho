#!/usr/bin/env node
/**
 * Loop unswitching A/B (lab/results/unswitch.json) — the unswitching
 * codegen lever, measured before it ships. The pass (packages/compiler/src/
 * unswitch.ts) hoists a loop-invariant branch out of a counting loop by
 * emitting two specialized copies of the loop, one per arm; this script
 * measures what that buys on the guard-from-data kernel shape: a
 * constant-trip strided accumulation where an opaque boolean (an array
 * element read before the loop) selects one of two accumulation ops, so
 * the branch test re-runs every iteration for an answer that was already
 * on the table.
 *
 * The A/B is era-compilers, exactly the strascii pattern: the same kernel
 * compiled by the fork-base compiler (--base, master d1a31d1b, no pass)
 * and by this lane's compiler (--post, the unswitch pass), run
 * interleaved so both sides share the machine's load window. The control
 * kernel is the same loop without the guard branch — both compilers must
 * produce byte-identical modules for it, and its ratio is the harness's
 * own parity check. Validity law per run: stdout equality across the two
 * compilers and live objects == 0 (V8), stdout/exit/stderr equality per
 * round (wasmtime). Timing: min-of-25 interleaved rounds after 3 warm-ups
 * on V8 with the 8-round churn guard, min-of-15 interleaved whole-process
 * spawns on wasmtime; the flavors alternate inside every round, so the
 * ratios are same-load comparable and only within-record ratios are
 * claims — the machine load is sampled into the record and every absolute
 * wall is provisional under it.
 *
 * Materialize the era compiler beside this repo (paths are the defaults):
 *   git worktree add --detach /tmp/unswitch-base d1a31d1b
 *   ln -s <this repo>/node_modules /tmp/unswitch-base/node_modules
 *   (cd /tmp/unswitch-base && pnpm --filter @play-rho/compiler build)
 * Then: pnpm build && node lab/unswitch-ab.mjs [--out-dir lab/results]
 *       (--smoke compiles and checks every kernel without timing or writing)
 */

import { spawnSync } from "node:child_process";
import { writeFileSync, rmSync, mkdtempSync } from "node:fs";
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
    base: { type: "string", default: "/tmp/unswitch-base/packages/compiler/dist" },
    post: { type: "string", default: join(REPO, "packages/compiler/dist") },
    rounds: { type: "string", default: "25" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
    smoke: { type: "boolean", default: false },
  },
});

const ROUNDS = Number(args.values.rounds);
const GUARD_ROUNDS = 8;
const WARMUPS = 3;
const WASMTIME_ROUNDS = 25;
const TRIP = 4_000_000;

const load0 = osMod.loadavg();

const base = await import(pathToFileURL(join(args.values.base, "src/index.js")).href);
const post = await import(pathToFileURL(join(args.values.post, "src/index.js")).href);

// --- Kernels -----------------------------------------------------------------
//
// Each main runs the guard loop twice — once per guard value — and prints one
// checksum line per loop, so both specialized copies execute and their sums
// cross-check between the compilers. The guard rides an array element (a
// runtime call), so no compiler can fold it; the trip is the inline constant
// the pass demands. The loops live directly in main (a helper would inline
// into it anyway and muddy the while-count evidence).

const guardKernel = (label, line) => `// ${label}: guard-from-data strided accumulation, constant trip ${TRIP}
fn main() -> i32 {
  let flags = Array.new(2, 1);
  let modeT = flags.get(0) == 1;
  let modeF = flags.get(1) == 0;
  let mut accT: i64 = 0;
  let mut i = 0;
  while i < ${TRIP} {
    if modeT {
${line("accT", "i")}
    } else {
${line("accT", "i").replace(/\+=(.*?) as i64/, "-= $1 as i64")}
    }
    i += 1;
  }
  println("\${accT}");
  let mut accF: i64 = 0;
  let mut j = 0;
  while j < ${TRIP} {
    if modeF {
${line("accF", "j")}
    } else {
${line("accF", "j").replace(/\+=(.*?) as i64/, "-= $1 as i64")}
    }
    j += 1;
  }
  println("\${accF}");
  0
}`;

const controlKernel = (label, line) => `// ${label}: the same loops without the guard branch (harness parity control)
fn main() -> i32 {
  let mut accT: i64 = 0;
  let mut i = 0;
  while i < ${TRIP} {
${line("accT", "i")}
    i += 1;
  }
  println("\${accT}");
  0
}`;

const KERNELS = [
  {
    name: "guard-small",
    src: guardKernel("guard-small", (acc, i) => `    ${acc} += (${i} * 7) as i64;`),
    expectPostWhiles: 4,
    expectBaseWhiles: 2,
  },
  {
    name: "guard-wide",
    src: guardKernel("guard-wide", (acc, i) => `    ${acc} += ((${i} * 7) + (${i} % 13)) as i64;`),
    expectPostWhiles: 4,
    expectBaseWhiles: 2,
  },
  {
    name: "control",
    src: controlKernel("control", (acc, i) => `  ${acc} += (${i} * 7) as i64;`),
    expectPostWhiles: 1,
    expectBaseWhiles: 1,
    byteIdentical: true,
  },
];

// --- Compile-side evidence ---------------------------------------------------

function whilesOf(ir) {
  let n = 0;
  const walk = (instrs) => {
    for (const ins of instrs) {
      if (ins.k === "while") {
        n += 1;
        walk(ins.condInstrs);
        walk(ins.body);
      } else if (ins.k === "if") {
        walk(ins.then);
        walk(ins.else);
      } else if (ins.k === "blockScope") walk(ins.body);
    }
  };
  for (const f of ir.funcs) walk(f.body);
  return n;
}

function compileSide(compiler, tag) {
  const out = new Map();
  for (const kernel of KERNELS) {
    const r = compiler.compile(kernel.src);
    if (!r.ok) throw new Error(`[${tag}] '${kernel.name}' failed to compile: ${r.diagnostics.map((d) => d.message).join("; ")}`);
    if (!r.rcVerify?.ok) throw new Error(`[${tag}] '${kernel.name}' failed the RC balance check`);
    const whiles = whilesOf(r.ir);
    const expect = tag === "post" ? kernel.expectPostWhiles : kernel.expectBaseWhiles;
    if (whiles !== expect) {
      throw new Error(`[${tag}] '${kernel.name}': expected ${expect} whiles, found ${whiles}`);
    }
    out.set(kernel.name, { wasm: r.wasm, bytes: r.wasm.length, whiles });
  }
  return out;
}

const BASE = compileSide(base, "base");
const POST = compileSide(post, "post");
for (const kernel of KERNELS) {
  const b = BASE.get(kernel.name);
  const p = POST.get(kernel.name);
  if (kernel.byteIdentical) {
    const same = b.bytes === p.bytes && Buffer.compare(Buffer.from(b.wasm), Buffer.from(p.wasm)) === 0;
    if (!same) throw new Error(`'${kernel.name}' was expected to be byte-identical across the compilers`);
  } else if (p.bytes <= b.bytes) {
    throw new Error(`'${kernel.name}': the specialized pair is expected to add module bytes (base ${b.bytes}, post ${p.bytes})`);
  }
}

// --- V8 leg ------------------------------------------------------------------

function round3(n) { return Math.round(n * 1000) / 1000; }

/**
 * One runner per side: the module runs on the compiler's own host
 * (`instantiateRho`, the WASI shims included) with the write callback
 * capturing the checksum lines. Every run asserts leak-freedom; the
 * captured output IS the equality law — every run of a side must print the
 * same bytes, and the two sides must match.
 */
async function v8Leg() {
  const record = {};
  for (const kernel of KERNELS) {
    const order = [`base`, `post`];
    const sinks = { base: [], post: [] };
    const runners = {};
    for (const side of order) {
      const wasm = (side === "base" ? BASE : POST).get(kernel.name).wasm;
      let printed = "";
      const instance = await (side === "base" ? base : post).instantiateRho(wasm, (text, fd) => {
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
        return { ms, result: printed };
      };
    }
    for (const r of order) for (let i = 0; i < WARMUPS; i++) runners[r]();
    const times = new Map(order.map((n) => [n, []]));
    for (let round = 0; round < ROUNDS + GUARD_ROUNDS; round++) {
      for (const name of order) {
        const out = runners[name]();
        times.get(name).push(out.ms);
      }
    }
    for (const side of order) {
      const seen = [...new Set(sinks[side])];
      if (seen.length !== 1) throw new Error(`'${kernel.name}/${side}' answered different outputs across runs`);
    }
    if (sinks.base[0] !== sinks.post[0]) {
      throw new Error(`'${kernel.name}' stdout differs across the compilers`);
    }
    const wall = { checksums: sinks.base[0] };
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
  return { status: proc.status, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
}

async function wasmtimeLeg() {
  const version = wasmtimeVersion();
  if (version === undefined) return { skipped: "wasmtime not runnable" };
  const dir = mkdtempSync(join(tmpdir(), "unswitch-ab-"));
  try {
    const paths = new Map();
    for (const side of ["base", "post"]) {
      for (const kernel of KERNELS) {
        const p = join(dir, `${kernel.name}-${side}.wasm`);
        writeFileSync(p, (side === "base" ? BASE : POST).get(kernel.name).wasm);
        paths.set(`${kernel.name}-${side}`, p);
      }
    }
    const record = { wasmtime: version };
    for (const kernel of KERNELS) {
      const reference = {};
      for (const side of ["base", "post"]) {
        const one = wasmtimeRun(paths.get(`${kernel.name}-${side}`));
        reference[side] = one;
        if (one.status !== 0) throw new Error(`'${kernel.name}/${side}' exited ${one.status}: ${one.stderr}`);
      }
      if (reference.base.stdout !== reference.post.stdout) {
        throw new Error(`'${kernel.name}' stdout differs across compilers under wasmtime`);
      }
      const times = { base: [], post: [] };
      for (let round = 0; round < WASMTIME_ROUNDS + 1; round++) {
        for (const side of ["base", "post"]) {
          const t0 = performance.now();
          const one = wasmtimeRun(paths.get(`${kernel.name}-${side}`));
          const ms = performance.now() - t0;
          if (one.status !== reference[side].status || one.stdout !== reference[side].stdout || one.stderr !== reference[side].stderr) {
            throw new Error(`'${kernel.name}/${side}' round ${round} disagreed with its reference run`);
          }
          times[side].push(ms);
        }
      }
      const wall = {};
      for (const side of ["base", "post"]) {
        const runs = times[side];
        wall[side] = { min_ms: round3(Math.min(...runs)), all: runs.map(round3) };
      }
      wall.ratio = round3(wall.post.min_ms / wall.base.min_ms);
      record[kernel.name] = wall;
    }
    return record;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// --- Driver ------------------------------------------------------------------

if (args.values.smoke) {
  console.log("smoke: every kernel compiled and the compile-side evidence held");
  console.log(JSON.stringify(Object.fromEntries([...BASE, ...POST].map(([k, v]) => [k, v.bytes])), null, 2));
  process.exit(0);
}

const v8 = await v8Leg();
const wt = await wasmtimeLeg();
const load1 = osMod.loadavg();

const record = {
  record: "loop unswitching A/B: the guard-from-data strided-accumulation kernel, era compilers (fork base d1a31d1b without the pass vs this lane with it)",
  date: new Date().toISOString(),
  machine: {
    platform: `${osMod.platform()} ${osMod.arch()}`,
    model: osMod.cpus()[0]?.model,
    load_1m_start: Math.round(load0[0] * 100) / 100,
    load_1m_end: Math.round(load1[0] * 100) / 100,
    note: "measured on a shared machine carrying ~5 parallel agent lanes; absolute walls are provisional, the within-record ratios are the claims (the flavors alternate inside every round)",
  },
  compilers: {
    base: args.values.base,
    post: args.values.post,
    trip: TRIP,
    module_bytes: Object.fromEntries(
      KERNELS.map((k) => [k.name, { base: BASE.get(k.name).bytes, post: POST.get(k.name).bytes }]),
    ),
    whiles: Object.fromEntries(
      KERNELS.map((k) => [k.name, { base: BASE.get(k.name).whiles, post: POST.get(k.name).whiles }]),
    ),
    control_byte_identical: true,
  },
  v8_node: process.version,
  v8: { ...v8, method: `min-of-${ROUNDS} interleaved rounds after ${WARMUPS} warm-ups, rounds ${ROUNDS + 1}-${ROUNDS + GUARD_ROUNDS} churn guard (min within 1.5x of batch min)` },
  wasmtime: { ...wt, method: `min-of-${WASMTIME_ROUNDS} interleaved whole-process spawns after 1 warm-up; stdout/exit/stderr equality asserted per round` },
  validity: "stdout equality across the compilers and live objects == 0 asserted per run (V8); stdout/exit/stderr equality per round (wasmtime); per-kernel checksums ride the v8 leg's walls",
  reading: "the ratio is post/base per kernel per engine; 1.0 is parity",
};

const outPath = join(args.values.outDir, "unswitch.json");
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${outPath}`);
for (const engine of ["v8", "wasmtime"]) {
  const leg = record[engine];
  for (const kernel of KERNELS) {
    const wall = leg[kernel.name];
    if (wall) console.log(`${engine} ${kernel.name}: base ${wall.base.min_ms} ms, post ${wall.post.min_ms} ms, ratio ${wall.ratio}`);
  }
}
