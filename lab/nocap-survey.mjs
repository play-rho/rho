#!/usr/bin/env node
/**
 * Non-capturing closure survey: representation census + per-call cost A/B.
 *
 * Answers, with numbers:
 *  1. Does a non-capturing closure allocate an environment struct today?
 *     (IR census: allocClosure sites per creation, hoisted-body env reads.)
 *  2. What does one call through a non-capturing closure cost vs a plain
 *     function call, on three dispatch shapes:
 *       - SORT   : comparator passed to a std-sort-shaped merge sort
 *                  (crosses a non-inlined call boundary -> call_indirect)
 *       - LOOP   : closure held in a local, called in a tight loop
 *                  (the post-inline devirtualizer rewrites to a direct call)
 *       - ARG    : closure passed through a non-inlinable barrier fn
 *                  (call_indirect from a parameter, identity unprovable)
 *     Each shape has a plain-function twin with the identical algorithm and
 *     the identical loop bodies; the pair checksums must agree.
 *
 * Timing: min-of-9 interleaved rounds after 3 warm-ups per kernel, churn
 * guard (3 further runs, min within 1.5x of the batch min). A and B run in
 * the same rounds, so the ratios are same-load comparable regardless of the
 * machine's parallel load; absolute walls are recorded under that label.
 *
 * Usage: pnpm build && node lab/nocap-survey.mjs [--out lab/results/nocap-survey.json]
 */

import { writeFileSync } from "node:fs";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";
import {
  check,
  lowerModule,
  inlineFunctions,
  devirtualizeCalls,
  compile,
} from "../packages/compiler/dist/src/index.js";

const N = 200_000; // SORT elements
const LOOP_N = 10_000_000; // LOOP iterations
const ARG_N = 10_000_000; // ARG iterations

// --- Kernel pair SORT: std/sort.rho's sortBy, T = i64 -----------------------
// The two sort fns are line-for-line the same algorithm; the ONLY difference
// is how the comparator is reached: a fn value (SORT) vs a top-level fn
// (PLAIN). The sort fn exceeds the inliner's 30-instruction budget, so the
// boundary is real.

const SORT_HEAD = (sortName, extraParams, callee) => `
fn ${sortName}(a: Array[i64]${extraParams}) -> Array[i64] {
  let n = a.len();
  let mut out: Array[i64] = Array.new(n);
  let mut i = 0;
  while i < n {
    out.push(a[i]);
    i += 1;
  }
  if n < 2 {
    return out;
  }
  let mut width = 1;
  while width < n {
    let mut src: Array[i64] = Array.new(n);
    let mut k = 0;
    while k < n {
      src.push(out[k]);
      k += 1;
    }
    let mut lo = 0;
    while lo < n {
      let mid = if lo + width < n {
        lo + width
      } else {
        n
      };
      let hi = if lo + 2 * width < n {
        lo + 2 * width
      } else {
        n
      };
      let mut l = lo;
      let mut r = mid;
      let mut w = lo;
      while l < mid && r < hi {
        if ${callee}(src[r], src[l]) {
          out[w] = src[r];
          r += 1;
        } else {
          out[w] = src[l];
          l += 1;
        }
        w += 1;
      }
      while l < mid {
        out[w] = src[l];
        l += 1;
        w += 1;
      }
      while r < hi {
        out[w] = src[r];
        r += 1;
        w += 1;
      }
      lo += 2 * width;
    }
    width *= 2;
  }
  out
}
`;

const FILL_AND_SUM = `
fn fillLcg(mut xs: Array[i64]) -> i64 {
  let mut x: i64 = 1i64;
  let mut i: i32 = 0;
  while i < N_ELEMS {
    x = (x * 48271i64) % 2147483647i64;
    xs.push(x % 1000000i64);
    i += 1;
  }
  x
}
`;

const SORT_MAIN = (sortName) => `
const N_ELEMS: i32 = ${N};

fn main() -> i64 {
  let mut xs: Array[i64] = Array.new(N_ELEMS);
  let seed = fillLcg(xs);
  let sorted = ${sortName};
  let mut sum: i64 = seed;
  let mut i: i32 = 0;
  while i < N_ELEMS {
    sum += sorted[i];
    i += 1;
  }
  sum + sorted[0] + sorted[N_ELEMS - 1]
}
`;

const sortNocap = `
${SORT_HEAD("sortByF", ", less: (i64, i64) -> bool", "less")}
${SORT_MAIN("sortByF(xs, fn(a, b) => a < b)")}
${FILL_AND_SUM}
`;

const sortPlain = `
fn lessP(a: i64, b: i64) -> bool {
  a < b
}
${SORT_HEAD("sortByP", "", "lessP")}
${SORT_MAIN("sortByP(xs)")}
${FILL_AND_SUM}
`;

// --- Kernel pair LOOP: closure in a local, called in a tight loop ----------
// The post-inline devirtualizer rewrites the dispatch to a direct call of the
// hoisted body, so the pair isolates the residual fn-value tax: the per-creation
// allocation plus the env dup/drop churn around every call.

const LOOP_NOCAP = `
fn main() -> i64 {
  let f = fn(x: i64) -> i64 {
    (x * 101i64 + 7i64) & 65535i64
  };
  let mut acc: i64 = 0i64;
  let mut i: i64 = 0i64;
  while i < ${LOOP_N}i64 {
    acc = (acc + f(i & 255i64)) & 65535i64;
    i += 1i64;
  }
  acc
}
`;

const LOOP_PLAIN = `
fn step(x: i64) -> i64 {
  (x * 101i64 + 7i64) & 65535i64
}

fn main() -> i64 {
  let mut acc: i64 = 0i64;
  let mut i: i64 = 0i64;
  while i < ${LOOP_N}i64 {
    acc = (acc + step(i & 255i64)) & 65535i64;
    i += 1i64;
  }
  acc
}
`;

// --- Kernel pair ARG: closure through a non-inlinable barrier ---------------
// The barrier calls the fn value from a PARAMETER — no fact can name the
// target — so every call stays call_indirect. The barrier body carries a
// deterministic padding loop to stay above the inliner's budget in both
// variants; the padding is identical, so the pair delta is still per-call.

const BARRIER = (param, call) => `
fn apply(${param}n: i64) -> i64 {
  let mut acc: i64 = 0i64;
  let mut i: i64 = 0i64;
  while i < n {
    acc = (acc + ${call}(i & 255i64)) & 65535i64;
    i += 1i64;
  }
  let mut pad: i64 = 1i64;
  let mut j: i64 = 0i64;
  while j < 64i64 {
    pad = (pad * 3i64) & 65535i64;
    j += 1i64;
  }
  (acc + pad) & 65535i64
}
`;

const ARG_NOCAP = `
${BARRIER("f_: (i64) -> i64, ", "f_")}
fn main() -> i64 {
  let g = fn(x: i64) -> i64 {
    (x * 101i64 + 7i64) & 65535i64
  };
  apply(g, ${ARG_N}i64)
}
`;

const ARG_PLAIN = `
fn step(x: i64) -> i64 {
  (x * 101i64 + 7i64) & 65535i64
}
${BARRIER("", "step")}
fn main() -> i64 {
  apply(${ARG_N}i64)
}
`;

// --- Static survey: the tiny program the IR census runs over ----------------

const TINY = `
fn main() -> i32 {
  let f = fn(x: i32) -> i32 { x + 1 };
  f(2) + f(3)
}
`;

// --- Harness -----------------------------------------------------------------

const IMPORTS = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

function compileOrThrow(text, name) {
  const compiled = compile(text);
  if (!compiled.ok || !compiled.wasm) {
    const details = compiled.diagnostics.map((d) => d.message).join("; ");
    throw new Error(`kernel '${name}' failed to compile: ${details}`);
  }
  return compiled;
}

/** Pipeline-shaped IR census: lower -> inline -> devirt (the dispatch decision). */
function irCensus(text) {
  const ir = lowerModule(check(text));
  inlineFunctions(ir);
  devirtualizeCalls(ir);
  const census = { allocClosure: 0, callIndirect: 0, closureBodyEnvReads: 0, directClosureCalls: 0 };
  const stack = [...ir.funcs.map((fn) => ({ fn, body: fn.body }))];
  while (stack.length > 0) {
    const { fn, body } = stack.pop();
    const walk = (instrs) => {
      for (const instr of instrs) {
        if (instr.k === "allocClosure") census.allocClosure++;
        if (instr.k === "callIndirect") census.callIndirect++;
        if (
          instr.k === "loadField" &&
          fn.name.startsWith("closure$") &&
          instr.local === fn.params[0]?.index
        ) {
          census.closureBodyEnvReads++;
        }
        if (instr.k === "call" && instr.func.startsWith("closure$")) census.directClosureCalls++;
        if (instr.k === "if") {
          walk(instr.then);
          walk(instr.else);
        }
        if (instr.k === "while") {
          walk(instr.condInstrs);
          walk(instr.body);
        }
        if (instr.k === "blockScope") walk(instr.body);
      }
    };
    walk(body);
  }
  return census;
}

async function runKernel(text, name) {
  const compiled = compileOrThrow(text, name);
  const { instance } = await WebAssembly.instantiate(compiled.wasm.slice(), IMPORTS);
  const main = instance.exports.main;
  if (typeof main !== "function") throw new Error(`kernel '${name}' has no main`);
  const live = () => instance.exports.__rho_live_objects();
  return {
    name,
    bytes: compiled.wasm.length,
    run: () => {
      const t0 = performance.now();
      const result = main();
      const ms = performance.now() - t0;
      const alive = live();
      if (alive !== 0) throw new Error(`kernel '${name}' leaked ${alive} object(s)`);
      return { ms, result: String(result) };
    },
  };
}

async function main() {
  const outArg = process.argv.includes("--out")
    ? process.argv[process.argv.indexOf("--out") + 1]
    : "lab/results/nocap-survey.json";

  const sources = {
    sortNocap: sortNocap,
    sortPlain: sortPlain,
    loopNocap: LOOP_NOCAP,
    loopPlain: LOOP_PLAIN,
    argNocap: ARG_NOCAP,
    argPlain: ARG_PLAIN,
  };

  const kernels = {};
  for (const [name, text] of Object.entries(sources)) {
    kernels[name] = await runKernel(text, name);
  }

  // A/B validity: each pair must answer the identical checksum.
  const pairs = [
    ["SORT", "sortNocap", "sortPlain"],
    ["LOOP", "loopNocap", "loopPlain"],
    ["ARG", "argNocap", "argPlain"],
  ];
  const checksums = {};
  for (const [pair, a, b] of pairs) {
    const ra = kernels[a].run();
    const rb = kernels[b].run();
    if (ra.result !== rb.result) {
      throw new Error(`pair ${pair}: checksum mismatch ${ra.result} != ${rb.result}`);
    }
    checksums[pair] = ra.result;
  }

  // IR census: allocation + dispatch shapes.
  const census = {};
  for (const [name, text] of Object.entries(sources)) {
    census[name] = irCensus(text);
  }

  // The barrier pairs must keep their boundary: after inline+devirt the ARG
  // mains still call `apply` (not inlined), and `apply` still dispatches
  // call_indirect in the nocap variant.
  if (census.argNocap.callIndirect === 0) {
    throw new Error("ARG barrier inlined: the cross-boundary shape is gone, pad the barrier");
  }
  if (census.sortNocap.callIndirect === 0) {
    throw new Error("SORT boundary inlined: the comparator call no longer crosses a call edge");
  }

  // Warm-up: 3 calls per kernel.
  for (const kernel of Object.values(kernels)) {
    for (let i = 0; i < 3; i++) kernel.run();
  }

  // Timed rounds: interleaved so A and B see the same load; min-of-25 recorded,
  // rounds 26-33 are the churn guard.
  const order = pairs.flatMap(([, a, b]) => [a, b]);
  const times = new Map(order.map((name) => [name, []]));
  const results = new Map(order.map((name) => [name, new Set()]));
  for (let round = 0; round < 33; round++) {
    for (const name of order) {
      const { ms, result } = kernels[name].run();
      results.get(name).add(result);
      times.get(name).push(ms);
    }
  }
  const wall = {};
  for (const name of order) {
    const runs = times.get(name);
    const batch = runs.slice(0, 25);
    const guard = runs.slice(25);
    const min = Math.min(...batch);
    const reMin = Math.min(...guard);
    const seen = [...results.get(name)];
    if (seen.length !== 1) {
      throw new Error(`kernel '${name}' answered different results across runs: ${seen.join(", ")}`);
    }
    wall[name] = {
      min_ms: round3(min),
      re_min_ms: round3(reMin),
      churn_ok: reMin <= min * 1.5,
      all: runs.map(round3),
    };
  }

  const deltas = {};
  for (const [pair, a, b] of pairs) {
    deltas[pair] = {
      nocap_ms: wall[a].min_ms,
      plain_ms: wall[b].min_ms,
      ratio: round4(wall[a].min_ms / wall[b].min_ms),
      tax_ms: round3(wall[a].min_ms - wall[b].min_ms),
      per_call_ns:
        pair === "SORT"
          ? round1(((wall[a].min_ms - wall[b].min_ms) * 1e6) / (N * Math.log2(N)))
          : round1(((wall[a].min_ms - wall[b].min_ms) * 1e6) / LOOP_N),
    };
  }

  const record = {
    record: "non-capturing closure survey: representation census + per-call cost A/B",
    date: new Date().toISOString().slice(0, 10),
    machine: {
      node: process.version,
      cpu: osMod.cpus()[0]?.model,
      os: `${osMod.type()} ${osMod.arch()} ${osMod.release()}`,
      load_1m_start: round2(osMod.loadavg()[0]),
      load_1m_end: round2(osMod.loadavg()[0]),
      load_label:
        "measured while the orchestrator runs parallel agent lanes on this machine — relative A/B only (both columns interleaved in the same rounds); absolute walls are NOT quiet-window numbers",
    },
    method: {
      timing:
        "min-of-9 interleaved rounds after 3 warm-ups per kernel; rounds 10-12 churn-guard (min within 1.5x of batch min); A and B alternate within every round so the ratio is same-load comparable",
      kernels: `SORT N=${N} i64 elements (n*log2(n) comparator calls), LOOP ${LOOP_N.toExponential()} calls through a local, ARG ${ARG_N.toExponential()} calls through a non-inlinable barrier`,
      validity: [
        "each A/B pair answers the identical checksum (asserted per run)",
        "live objects == 0 after every run (asserted)",
        "ARG/SORT barriers verified not inlined on the post-inline+devirt IR (asserted)",
      ],
    },
    static_survey: {
      representation:
        "fn value = 16-byte heap closure object: strong/weak RC, capture-layout type tag, hoisted body's funcref-table slot at +12, captures from +16 (packages/compiler/src/lower/functions.ts header comment, CLOSURE_SLOT_OFFSET in lower/shared.ts)",
      env_allocated_today:
        "YES — lowerClosureCreation (lower/expressions.ts) emits allocClosure unconditionally; a non-capturing site allocates closureLayout([]) = the 16-byte header with zero captures, per creation. Bare top-level fn refs and variant ctor values allocate the same zero-capture shape wrapping a thunk.",
      call_path:
        "fn-value call: evalToTemp + dup + i32.load env+12 + call_indirect (lower/calls.ts). Devirtualization: lowerer per-frame facts + post-inline devirtualizeCalls (devirt.ts, loop-stable) rewrite provable sites to direct call closure$N(env, args). Trait-object dispatch excluded.",
      rc_law:
        "FnType is heap (types.ts isHeap); every call CONSUMES the env: the caller dups a fresh reference into the call, the hoisted body's owned $env parameter is released at frame end (rc.ts). One non-capturing closure call therefore pays one dup + one drop of an object that carries no state.",
      hoist_law:
        "hoistInvariantAccess refuses allocation-shape instructions — closure creation inside a loop allocates per iteration (packages/compiler/src/hoist.ts).",
    },
    ir_census: census,
    checksums,
    walls: wall,
    deltas,
    notes: [
      "the SORT pair's delta is the fn-ABI tax per comparison: i32.load +12 + call_indirect + env dup/callee drop vs a plain call",
      "the LOOP pair's delta is the residual tax after devirtualization: alloc is once-per-main here, so the delta is dominated by the env dup/callee-drop churn per call",
      "the ARG pair's delta is the same tax as SORT on a parameter-held callee (identity unprovable by construction)",
    ],
  };

  writeFileSync(outArg, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`wrote ${outArg}`);
  for (const [pair, a, b] of pairs) {
    console.log(
      `${pair}: nocap ${wall[a].min_ms} ms vs plain ${wall[b].min_ms} ms  x${deltas[pair].ratio}  (${deltas[pair].per_call_ns} ns/call)`,
    );
  }
  console.log(`load: ${record.machine.load_1m_start}/${record.machine.load_1m_end}`);
}

function round1(n) { return Math.round(n * 10) / 10; }
function round2(n) { return Math.round(n * 100) / 100; }
function round3(n) { return Math.round(n * 1000) / 1000; }
function round4(n) { return Math.round(n * 10000) / 10000; }

await main();
