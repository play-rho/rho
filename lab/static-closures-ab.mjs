#!/usr/bin/env node
/**
 * Static closures A/B: the non-capturing closure creation's allocation and
 * wall cost, off vs on (`EmitOptions.staticClosures`), across two compiler
 * eras — the lever's build and a master-era build at a detached worktree — so
 * the off builds cross-check era-neutral and the on builds isolate the
 * lever's effect. Kernels (the survey shapes from lab/nocap-survey.mjs, each
 * churning NON-capturing closures — the shape the lever targets):
 *
 *   SORT — a comparator created per sort call, sorted list verified by
 *          checksum (n*log n indirect calls through a barrier fn)
 *   LOOP — a closure in a local, created once, called in a tight loop
 *          (the post-inline devirtualizer makes the dispatch direct)
 *   ARG  — a fresh closure per iteration through a non-inlinable barrier
 *          (10M creations + 10M indirect calls — the churn prize)
 *
 * Validity law (mirrors lab/nocap-survey.mjs): per run, every leg answers
 * the identical checksum and `__rho_live_objects() == 0`; the two eras' off
 * builds are byte-identical (asserted once per kernel, the off-build law).
 * Timing: min-of-25 interleaved rounds after 3 warm-ups, rounds 26-33 the
 * churn guard — all four legs alternate inside every round, so the ratios
 * are same-load comparable regardless of the machine's parallel work.
 * The counters leg reports the allocation totals off vs on (the lever era) and
 * the per-kernel compile times.
 *
 * Usage: pnpm build && node lab/static-closures-ab.mjs
 *        [--out lab/results/static-closures-ab.json]
 *        [--era-dist /tmp/era-master-fr/packages/compiler/dist/src/index.js]
 */

import { writeFileSync } from "node:fs";
import * as osMod from "node:os";
import { performance } from "node:perf_hooks";

const laneDist = "../packages/compiler/dist/src/index.js";
const eraDist = process.argv.includes("--era-dist")
  ? process.argv[process.argv.indexOf("--era-dist") + 1]
  : "/tmp/era-master-fr/packages/compiler/dist/src/index.js";

const lane = await import(new URL(laneDist, import.meta.url).href);
const era = await import(new URL(`file://${eraDist}`).href);

const SORT_N = 50_000;
const SORT_ROUNDS = 6;
const LOOP_N = 5_000_000;
const ARG_N = 2_000_000;

// --- Kernels -----------------------------------------------------------------

const SORT_KERNEL = `
  // The std/sort.rho shape: fill by push (index writes are legal only up to
  // the length, and Array.new(n) reserves capacity), snapshot per width, and
  // merge with the comparator crossing the function boundary as a fn value
  // through the whole n*log2(n) pass.
  fn sort(mut xs: Array[i64], less: (i64, i64) -> bool) -> Array[i64] {
    let n = xs.len();
    let mut out: Array[i64] = Array.new(n);
    let mut i = 0;
    while i < n {
      out.push(xs[i]);
      i += 1;
    }
    if n < 2 {
      return out;
    }
    let mut src: Array[i64] = Array.new(n);
    let mut k = 0;
    while k < n {
      src.push(out[k]);
      k += 1;
    }
    let mut width = 1;
    while width < n {
      let mut t = 0;
      while t < n {
        src[t] = out[t];
        t += 1;
      }
      let mut lo = 0;
      while lo < n {
        let mid = if lo + width < n { lo + width } else { n };
        let hi = if lo + 2 * width < n { lo + 2 * width } else { n };
        let mut l = lo;
        let mut r = mid;
        let mut w = lo;
        while l < mid && r < hi {
          if less(src[r], src[l]) {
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
    return out;
  }

  fn main() -> i64 {
    let mut xs: Array[i64] = Array.new(${SORT_N});
    let mut s = 88172645463325252i64;
    let mut i = 0;
    while i < ${SORT_N} {
      s = s ^ (s << 13);
      s = s ^ (s >> 7);
      s = s ^ (s << 17);
      xs.push(s);
      i += 1;
    }
    let mut acc = 0i64;
    let mut r = 0;
    while r < ${SORT_ROUNDS} {
      let done = sort(xs, fn(a: i64, b: i64) -> bool { a < b });
      acc += done[0] + done[${SORT_N} / 2] + done[${SORT_N} - 1];
      xs = done;
      r += 1;
    }
    return acc;
  }
`;

const LOOP_KERNEL = `
  fn main() -> i64 {
    let mut acc = 0i64;
    let f = fn(x: i64) -> i64 { x * 3 + 1 };
    for i in 0..${LOOP_N} {
      acc += f(i);
    }
    return acc;
  }
`;

const ARG_KERNEL = `
  fn apply(f: (i64) -> i64, x: i64) -> i64 {
    return f(x);
  }
  fn main() -> i64 {
    let mut acc = 0i64;
    for i in 0..${ARG_N} {
      let g = fn(x: i64) -> i64 { x ^ (x << 1) };
      acc += apply(g, i);
    }
    return acc;
  }
`;

// --- Drivers -----------------------------------------------------------------

const wasi = {
  wasi_snapshot_preview1: {
    fd_write: () => 0,
    fd_read: () => 0,
    proc_exit: () => {},
  },
};

function compileKernel(lib, source, staticClosures) {
  const t0 = performance.now();
  const result = lib.compile(source, {
    path: "kernel.rho",
    build: staticClosures ? { staticClosures: true } : {},
  });
  const ms = performance.now() - t0;
  if (!result.ok) {
    throw new Error(`compile failed: ${JSON.stringify(result.diagnostics.slice(0, 3).map((d) => d.message))}`);
  }
  return { wasm: result.wasm, compile_ms: ms };
}

async function instantiateKernel(wasm) {
  const { instance } = await WebAssembly.instantiate(wasm.slice(), wasi);
  const main = instance.exports.main;
  const live = instance.exports.__rho_live_objects;
  return () => {
    const t0 = performance.now();
    const value = main();
    const ms = performance.now() - t0;
    const alive = live();
    if (alive !== 0) throw new Error(`kernel leaked ${alive} object(s)`);
    return { ms, value: String(value) };
  };
}

function round3(n) { return Math.round(n * 1000) / 1000; }

// --- Main --------------------------------------------------------------------

const KERNELS = [
  ["sortNocap", SORT_KERNEL],
  ["loopNocap", LOOP_KERNEL],
  ["argNocap", ARG_KERNEL],
];

const record = {
  record: "static closures A/B: the non-capturing creation's allocation and wall cost, off vs on, the lever era vs the master era",
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    cpu: osMod.cpus()[0]?.model,
    os: `${osMod.type()} ${osMod.arch()} ${osMod.release()}`,
    load_1m_start: Math.round(osMod.loadavg()[0] * 100) / 100,
    load_label:
      "measured while sibling jobs run on this machine — all four legs alternate inside every timed round, so only the within-record ratios are claims",
  },
  method: {
    timing: "min-of-25 interleaved rounds after 3 warm-ups; rounds 26-33 the churn guard (re-min within 1.5x of the batch min)",
    validity: [
      "every leg answers the identical checksum across rounds and eras (asserted)",
      "live objects == 0 after every run (asserted)",
      "the two eras' off builds are byte-identical per kernel (asserted once)",
    ],
    allocations: "EmitOptions.counters builds: the per-function allocation words summed over one main() run, the lever era",
  },
  kernels: {},
  walls: {},
  allocations: {},
  compile_ms: {},
};

for (const [name, source] of KERNELS) {
  const laneOff = compileKernel(lane, source, false);
  const laneOn = compileKernel(lane, source, true);
  const eraOff = compileKernel(era, source, false);
  const eraOn = compileKernel(era, source, true);

  const offBytesEqual =
    Buffer.compare(Buffer.from(laneOff.wasm), Buffer.from(eraOff.wasm)) === 0;
  if (!offBytesEqual) {
    throw new Error(`${name}: the two eras' off builds differ — the era pair is broken`);
  }
  record.kernels[name] = {
    off_bytes: laneOff.wasm.length,
    on_bytes: laneOn.wasm.length,
    era_off_bytes_equal: offBytesEqual,
  };
  record.compile_ms[`${name}.off`] = round3(laneOff.compile_ms);
  record.compile_ms[`${name}.on`] = round3(laneOn.compile_ms);

  const legs = {
    "lane.off": await instantiateKernel(laneOff.wasm),
    "lane.on": await instantiateKernel(laneOn.wasm),
    "era.off": await instantiateKernel(eraOff.wasm),
    "era.on": await instantiateKernel(eraOn.wasm),
  };
  const order = Object.keys(legs);
  for (const leg of order) legs[leg]();

  const times = new Map(order.map((n) => [n, []]));
  const results = new Map(order.map((n) => [n, new Set()]));
  for (let round = 0; round < 25 + 8; round++) {
    for (const leg of order) {
      const out = legs[leg]();
      times.get(leg).push(out.ms);
      results.get(leg).add(out.value);
    }
  }
  const seen = new Set();
  for (const vals of results.values()) for (const v of vals) seen.add(v);
  if (seen.size !== 1) {
    throw new Error(`${name}: legs answered different results: ${[...seen].join(", ")}`);
  }
  record.kernels[name].checksum = [...seen][0];
  for (const leg of order) {
    const runs = times.get(leg);
    const batch = runs.slice(0, 25);
    const re = runs.slice(25);
    const min = Math.min(...batch);
    const reMin = Math.min(...re);
    record.walls[`${name}.${leg}`] = {
      min_ms: round3(min),
      re_min_ms: round3(reMin),
      churn_ok: reMin <= min * 1.5,
      all: runs.map(round3),
    };
  }

  // The counters leg (lane era): allocations off vs on over one main() run.
  const count = async (staticClosures) => {
    let report;
    const result = lane.compile(source, {
      path: "kernel.rho",
      build: {
        counters: true,
        ...(staticClosures ? { staticClosures: true } : {}),
        onReport: (r) => { report = r; },
      },
    });
    if (!result.ok) throw new Error("counters compile failed");
    const { instance } = await WebAssembly.instantiate(result.wasm.slice(), wasi);
    instance.exports.main();
    const view = new DataView(instance.exports.memory.buffer);
    let total = 0;
    for (let i = 0; i < report.counters.funcs.length; i++) {
      total += view.getUint32(report.counters.base + 12 * i, true);
    }
    return { total, live: instance.exports.__rho_live_objects() };
  };
  const offCounts = await count(false);
  const onCounts = await count(true);
  record.allocations[name] = { off: offCounts.total, on: onCounts.total, delta: offCounts.total - onCounts.total };
}

record.machine.load_1m_end = Math.round(osMod.loadavg()[0] * 100) / 100;

const out = process.argv.includes("--out")
  ? process.argv[process.argv.indexOf("--out") + 1]
  : "lab/results/static-closures-ab.json";
writeFileSync(out, JSON.stringify(record, null, 1) + "\n");
console.log(`record written to ${out}`);
for (const [name] of KERNELS) {
  const a = record.allocations[name];
  const off = record.walls[`${name}.lane.off`];
  const on = record.walls[`${name}.lane.on`];
  const eraOn = record.walls[`${name}.era.on`];
  const churn = [off, on, eraOn].every((w) => w.churn_ok) ? "churn-ok" : "CHURN-RED";
  console.log(
    `${name}: alloc ${a.off}->${a.on} (delta ${a.delta}) | lane off ${off.min_ms}ms on ${on.min_ms}ms (x${round3(on.min_ms / off.min_ms)}) | era on ${eraOn.min_ms}ms | ${churn}`,
  );
}
