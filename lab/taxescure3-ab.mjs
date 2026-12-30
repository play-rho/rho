#!/usr/bin/env node
/**
 * The parameter-bound tax's cure A/B (lab/results/taxes-cure3.json).
 *
 * The shape: an axpy walk bounded by a parameter (`while i < n`, n a
 * callee parameter) — the abstraction taxes' third shape. Two cures
 * stand on the tree today, and the record judges them separately:
 *
 * - **The bounds pass's one-time loop prelude** (oir/bounds.ts route B):
 *   the pre-loop min-length chain proves the windows, the per-element
 *   checks rename away. Its lever is `boundsPreludeOpt` — the off state
 *   refuses the chain, the loop keeps its per-element checks.
 * - **The vectorizer's per-receiver min-bound conjunct** (oir/vec.ts):
 *   one length read per widened receiver spliced before the widened
 *   loop, whose vector loads carry no per-element checks. It rides the
 *   SIMD feature set; `build: { features: [] }` stands it down.
 *
 * The grids, one per build, both in one load window:
 *
 *   simd   — the shipped build: both cures stand in the cured state; in
 *            the checked state (prelude off) the vectorizer's conjunct
 *            alone carries the walk — the reference record's own
 *            reading, re-taken.
 *   scalar — the features:[] twin (the census's SIMD-off convention):
 *            the vectorizer is out of BOTH states, so the grid isolates
 *            the bounds prelude's own delta — the checked state is the
 *            true pre-cure shape (per-element checked helper calls),
 *            the cured state the prelude-cured spelling.
 *
 * The states and arms, all spelled against the same arrays and the same
 * math:
 *   checked — boundsPreludeOpt: false (the pre-cure shape).
 *   cured   — the tree as it ships.
 *   param     — `while i < n` (the generic shape; the tax's row).
 *   len       — the hoisted length (`let m = y.len(); while i < m`) —
 *               the elision law's length shape; route A renames it in
 *               BOTH states, so it is the record's control.
 *   unchecked — the getUnchecked/setUnchecked hatch — the no-checks
 *               floor the tax reads against.
 *
 * The laws are the taxes harness's: one timed run = one main() call =
 * the fixed fill + reps passes + one checksum line; every arm of the
 * grid — every build, every state, both engines — prints the SAME
 * checksum integer; live objects 0 at exit; the V8 leg interleaves the
 * whole grid in one process, rotated per round, the per-round
 * calibration kernel poisoning bursty rounds (their samples still ride
 * the min, the round never counts toward the wanted healthy rounds);
 * wasmtime arms rotate across clocked spawns. Only within-record ratios
 * are claims; every absolute wall rides its round's calibration and the
 * machine's 1-minute load at start.
 *
 * Run, through the memory-bounded runner (one heavy command at a time):
 *
 *   python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 \
 *     --timeout 2400 -- node lab/taxescure3-ab.mjs
 *   (--skip-wasmtime drops the wasmtime leg; the record names it)
 */

import os from "node:os";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compiler,
  instantiateArmV8,
  runClockedWasmtime,
  plainDriverSource,
  clockedDriverSource,
  detectWasmtime,
  calibrationReading,
  repoScopes,
  repoResolve,
} from "./numerics/harness.mjs";
import { CALIBRATION_BURST_FACTOR } from "./numerics/schema.mjs";

const RESULTS = fileURLToPath(new URL("./results/", import.meta.url));

// The reference shape's own counts (lab/numerics/reference.mjs's
// param-bound shape rides the same N and rep counts).
const N = 65536;
const REPS_V8 = 200;
const REPS_WASMTIME = 400;

// The build axis: the shipped SIMD build and the features:[] twin whose
// scalar grid isolates the bounds prelude (the vectorizer stands down).
const BUILDS = [
  { name: "simd", build: undefined },
  { name: "scalar", build: { features: [] } },
];

const STATES = [
  { name: "checked", switches: { boundsPreludeOpt: false } },
  { name: "cured", switches: {} },
];

const ROUNDS = Number(process.env.TAXES_CURE3_ROUNDS ?? 11);
const SKIP_WASMTIME = process.argv.includes("--skip-wasmtime");

/** `${reps}` and friends: the config's keys substitute, the rho runtime's
 * own interpolation tokens (${ck}, ${ms}) stay. */
function fillReps(source, config) {
  return source.replace(/\$\{(\w+)\}/g, (whole, key) => {
    const v = config[key];
    return v === undefined ? whole : String(v);
  });
}

function compileCell(source, name, switches, build) {
  const project = compiler.compileProject(source, {
    path: `/taxes3/${name}.rho`,
    scopes: repoScopes,
    resolve: repoResolve,
    ...switches,
    ...(build !== undefined ? { build } : {}),
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics
        .map((d) => `${d.code}: ${d.message}`)
        .join("; ")}`,
    );
  }
  return project.result.wasm;
}

// The three arms. The param and len helpers mirror
// lab/numerics/reference.mjs's param-bound shape verbatim; the hatch
// spelling is the third arm.
const ARMS = {
  param: {
    helper: `
fn axpyParam(mut y: Array[f32], x: Array[f32], alpha: f32, n: i32) {
  let mut i = 0;
  while i < n {
    y[i] = y[i] + alpha * x[i];
    i += 1;
  }
}`,
    init: [
      `let n = ${N};`,
      "let x: Array[f32] = Array.new(n, 0.5);",
      "let mut y: Array[f32] = Array.new(n, 1.25);",
      "let alpha: f32 = 1.25;",
    ],
    pass: [`axpyParam(y, x, alpha, n);`],
    sum: () => [
      "let mut cki = 0;",
      `while cki < n {`,
      "  ck = ck + (y[cki].toBits() as i64);",
      "  cki += 1;",
      "}",
    ],
  },
  len: {
    helper: `
fn axpyLen(mut y: Array[f32], x: Array[f32], alpha: f32) {
  let m = y.len();
  let mut i = 0;
  while i < m {
    y[i] = y[i] + alpha * x[i];
    i += 1;
  }
}`,
    init: [
      `let n = ${N};`,
      "let x: Array[f32] = Array.new(n, 0.5);",
      "let mut y: Array[f32] = Array.new(n, 1.25);",
      "let alpha: f32 = 1.25;",
    ],
    pass: [`axpyLen(y, x, alpha);`],
    sum: () => [
      "let mut cki = 0;",
      `while cki < n {`,
      "  ck = ck + (y[cki].toBits() as i64);",
      "  cki += 1;",
      "}",
    ],
  },
  unchecked: {
    helper: `
fn axpyUnchecked(mut y: Array[f32], x: Array[f32], alpha: f32, n: i32) {
  let mut i = 0;
  while i < n {
    y.setUnchecked(i, y.getUnchecked(i) + alpha * x.getUnchecked(i));
    i += 1;
  }
}`,
    init: [
      `let n = ${N};`,
      "let x: Array[f32] = Array.new(n, 0.5);",
      "let mut y: Array[f32] = Array.new(n, 1.25);",
      "let alpha: f32 = 1.25;",
    ],
    pass: [`axpyUnchecked(y, x, alpha, n);`],
    sum: () => [
      "let mut cki = 0;",
      `while cki < n {`,
      "  ck = ck + (y[cki].toBits() as i64);",
      "  cki += 1;",
      "}",
    ],
  },
};

/** The state's reading of one arm grid: the tax ratio (param against the
 * length shape) and the floor ratio (param against the hatch). */
function ratiosOf(minMs) {
  return {
    tax: Number((minMs.param / minMs.len).toFixed(4)),
    floor: Number((minMs.param / minMs.unchecked).toFixed(4)),
  };
}

async function main() {
  const loadAverageAtStart = os.loadavg()[0];
  const wasmtimeVersion = SKIP_WASMTIME ? null : detectWasmtime();

  // -- The V8 leg: one instance per (build, state, arm), one interleaved
  // round set over the whole grid in one process. -----------------------
  const runFns = {}; // `${build}/${state}/${arm}` -> fn
  let checksum = null;
  for (const b of BUILDS) {
    for (const state of STATES) {
      for (const [armName, arm] of Object.entries(ARMS)) {
        const key = `${b.name}/${state.name}/${armName}`;
        const source = plainDriverSource({
          imports: [],
          helper: arm.helper,
          init: arm.init,
          passBody: arm.pass,
          sumLines: arm.sum(),
        });
        const wasm = compileCell(
          fillReps(source, { reps: REPS_V8 }),
          `param-bound-${b.name}-${state.name}-${armName}`,
          state.switches,
          b.build,
        );
        const inst = await instantiateArmV8(wasm);
        inst.run();
        const line = inst.lastLine();
        if (checksum === null) checksum = line;
        if (line !== checksum) {
          throw new Error(
            `param-bound/${key}: the arms disagree across builds and states — ${JSON.stringify(line)} vs ${JSON.stringify(checksum)} (a divergence is a bug, not a rounding story)`,
          );
        }
        const live = inst.liveObjects();
        if (live !== 0) throw new Error(`param-bound/${key}: ${live} live objects after the run`);
        runFns[key] = inst.run;
      }
    }
  }

  // Warm every arm, settle for tier-up, then the interleaved rounds.
  for (const f of Object.values(runFns)) {
    for (let w = 0; w < 3; w++) f();
  }
  await new Promise((r) => setTimeout(r, 150));

  const names = Object.keys(runFns);
  const mins = Object.fromEntries(names.map((n) => [n, Infinity]));
  const roundRows = [];
  const calibrationRatios = [];
  let healthy = 0;
  let attempts = 0;
  while (healthy < ROUNDS && attempts < ROUNDS * 4) {
    attempts += 1;
    const cal = calibrationReading();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    calibrationRatios.push({ ratio: Number(cal.ratio.toFixed(3)), verdict: poisoned ? "poisoned" : "healthy" });
    // The rotation walks the whole grid so no arm always samples the
    // round's coldest or hottest slice.
    const rot = attempts % names.length;
    const rotated = [...names.slice(rot), ...names.slice(0, rot)];
    const ms = {};
    for (const n of rotated) ms[n] = runFns[n]();
    healthy += poisoned ? 0 : 1;
    for (const n of names) mins[n] = Math.min(mins[n], ms[n]);
    roundRows.push({ ms, cal: Number(cal.ratio.toFixed(3)), counted: !poisoned });
  }
  if (healthy < ROUNDS) {
    console.warn(
      `param-bound: only ${healthy} of ${ROUNDS} wanted rounds read a healthy calibration in ${attempts} attempts — every round's samples still ride the min, and the per-round calibrations beside them name the load`,
    );
  }
  const minMs = Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, Number(v.toFixed(4))]));
  const perBuildV8 = {};
  for (const b of BUILDS) {
    const perState = {};
    for (const state of STATES) {
      const stateMin = Object.fromEntries(
        Object.entries(minMs)
          .filter(([k]) => k.startsWith(`${b.name}/${state.name}/`))
          .map(([k, v]) => [k.split("/")[2], v]),
      );
      perState[state.name] = { minMs: stateMin, ratios: ratiosOf(stateMin) };
    }
    perBuildV8[b.name] = perState;
  }
  const v8 = {
    builds: perBuildV8,
    healthyRounds: healthy,
    attempts,
    roundsWanted: ROUNDS,
    rounds: roundRows,
    calibrationRatios,
  };

  // -- The wasmtime leg: the clocked spelling at its own rep count, the
  // same build x state x arm grid, the checksum across every spawn. -----
  let wasmtime;
  if (!SKIP_WASMTIME && wasmtimeVersion !== null) {
    const prepared = {}; // `${build}/${state}/${arm}` -> wasm
    let wtChecksum = null;
    for (const b of BUILDS) {
      for (const state of STATES) {
        for (const [armName, arm] of Object.entries(ARMS)) {
          const source = clockedDriverSource({
            imports: [],
            helper: arm.helper,
            init: arm.init,
            passBody: arm.pass,
            sumLines: arm.sum(),
          }).replace(/\$\{reps\}/g, String(REPS_WASMTIME));
          prepared[`${b.name}/${state.name}/${armName}`] = compileCell(
            source,
            `param-bound-wt-${b.name}-${state.name}-${armName}`,
            state.switches,
            b.build,
          );
        }
      }
    }
    const wtMins = {};
    const wtRounds = [];
    const flat = Object.keys(prepared);
    for (let round = 0; round < 2; round++) {
      const ms = {};
      const rot = round % flat.length;
      const rotated = [...flat.slice(rot), ...flat.slice(0, rot)];
      for (const key of rotated) {
        const out = runClockedWasmtime(["wasmtime", "run"], prepared[key], `param-bound-wt-${key}`);
        ms[key] = out.ms;
        if (wtChecksum === null) wtChecksum = `ck=${out.ck}`;
        if (`ck=${out.ck}` !== wtChecksum) {
          throw new Error(
            `param-bound/${key}: the clocked arms disagree — ck=${out.ck} vs ${wtChecksum}`,
          );
        }
        wtMins[key] = Math.min(wtMins[key] ?? Infinity, out.ms);
      }
      wtRounds.push({ ms, counted: true });
    }
    const wtMinMs = Object.fromEntries(Object.entries(wtMins).map(([k, v]) => [k, Number(v.toFixed(3))]));
    const perBuildWt = {};
    for (const b of BUILDS) {
      const perState = {};
      for (const state of STATES) {
        const stateMin = Object.fromEntries(
          Object.entries(wtMinMs)
            .filter(([k]) => k.startsWith(`${b.name}/${state.name}/`))
            .map(([k, v]) => [k.split("/")[2], v]),
        );
        perState[state.name] = { minMs: stateMin, ratios: ratiosOf(stateMin) };
      }
      perBuildWt[b.name] = perState;
    }
    wasmtime = {
      builds: perBuildWt,
      rounds: wtRounds,
      checksum: wtChecksum,
      // The engines' checksums answer each other only when the rep counts
      // match; the differential law is PER LEG: every arm of the grid —
      // one engine, one rep count — prints the same integer, and that is
      // what both legs enforce above.
      checksumMatchesV8: REPS_WASMTIME === REPS_V8 ? wtChecksum === checksum : undefined,
    };
  }

  const cs = perBuildV8.scalar.checked.minMs;
  const cu = perBuildV8.scalar.cured.minMs;
  console.log(
    `param-bound: ck ${checksum}` +
      `  scalar param checked ${cs.param} -> cured ${cu.param}` +
      ` (len ${cu.len}, unchecked ${cu.unchecked})` +
      `  scalar tax ${perBuildV8.scalar.checked.ratios.tax} -> ${perBuildV8.scalar.cured.ratios.tax}` +
      `  simd tax ${perBuildV8.simd.checked.ratios.tax} -> ${perBuildV8.simd.cured.ratios.tax}` +
      (wasmtime
        ? `  wasmtime scalar tax ${wasmtime.builds.scalar.checked.ratios.tax} -> ${wasmtime.builds.scalar.cured.ratios.tax}` +
          `  simd tax ${wasmtime.builds.simd.checked.ratios.tax} -> ${wasmtime.builds.simd.cured.ratios.tax}`
        : "  wasmtime leg skipped"),
  );

  const record = {
    schema: "rho-taxes-ab/1",
    date: new Date().toISOString().slice(0, 10),
    machine: `${os.platform()} ${os.arch()} ${os.cpus().length} cores ${((os.totalmem() / 2 ** 30) | 0)} GiB`,
    loadAverageAtStart: Number(loadAverageAtStart.toFixed(2)),
    runner: `python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 --timeout 2400 -- node lab/taxescure3-ab.mjs${SKIP_WASMTIME ? " --skip-wasmtime" : ""}`,
    baselines: {
      compiler:
        "workspace @play-rho/compiler (this checkout's build; the A/B sides ride one compiler through the internal switch and the features build)",
      node: process.version,
      wasmtime: wasmtimeVersion,
      rust: { present: false },
    },
    record:
      "The parameter-bound tax's cure judged: the axpy walk bounded by a parameter. Two cures stand on the tree — the bounds pass's one-time loop prelude (oir/bounds.ts route B, lever boundsPreludeOpt) and the vectorizer's per-receiver min-bound conjunct (oir/vec.ts, riding the SIMD feature set) — and the record judges them separately: the scalar grid (features:[] both sides, the census's SIMD-off convention) isolates the bounds prelude's own delta, the simd grid re-takes the shipped reading whose standing conjunct the reference record already carries.",
    method: {
      countingBasis:
        "one timed run = one main() call = the fixed fill + reps passes + one checksum line (the numerics harness's law)",
      interleaving:
        "every build's every state's every arm rides the same rounds in one process, rotated per round; wasmtime arms rotate across clocked spawns",
      exactness:
        "every arm of the grid — every build, every switch state, both engines — prints the same checksum integer; live objects 0 at exit",
      switchStates: Object.fromEntries(STATES.map((s) => [s.name, s.switches])),
      builds: Object.fromEntries(BUILDS.map((b) => [b.name, b.build === undefined ? "the shipped defaults" : b.build])),
      calibration:
        "the per-round calibration kernel poisons bursty rounds (the samples still ride the min; the round never counts toward the wanted healthy rounds) — only within-record ratios are claims, and every absolute wall rides its round's calibrations and the 1-minute load at start",
      arms: "param (the generic parameter-bounded walk), len (the hoisted length — the control, route-A renamed in both states), unchecked (the getUnchecked/setUnchecked hatch — the explicit no-checks spelling the tax reads against)",
    },
    shapes: {
      "param-bound": {
        question:
          "a loop whose bound is a parameter against the same loop bounded by the hoisted length and the unchecked hatch — the bounds prelude's own delta read on the scalar grid, the shipped standing cure re-taken on the simd grid",
        tax: "param-bound",
        reps: { v8: REPS_V8, wasmtime: SKIP_WASMTIME ? undefined : REPS_WASMTIME },
        checksum,
        v8,
        ...(wasmtime !== undefined ? { wasmtime } : {}),
      },
    },
  };

  const path = resolve(RESULTS, "taxes-cure3.json");
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`wrote ${path}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
