#!/usr/bin/env node
/**
 * The abstraction-taxes reference record (lab/results/abstraction-taxes.json)
 * — the CURRENT tree's reading of the three abstraction-tax families, taken
 * as shipped (no internal switch states: the cures' own A/B judgments ride
 * the taxes-cure*.json records; this record is the baseline every later cure
 * is judged against, and it names the tree commit it rode).
 *
 * The shapes ride lab/numerics/reference.mjs verbatim — the same drivers,
 * the same rep counts, the same checksum law:
 *
 *   family A  field-path-readwrite / field-path-readonly — an element
 *             access through a struct field path in the loop (y.data[i])
 *             against the same access through a local binding of the array;
 *   family B  mono-trait-call — a per-element call through a monomorphized
 *             trait method with array arguments (d.load(a, i) /
 *             d.store(a, i, v)) against direct indexing, the arrays bound
 *             to locals on both sides;
 *   family C  param-bound — a loop whose bound is a parameter against the
 *             same loop bounded by the hoisted length, PLUS this runner's
 *             third arm: the explicit unchecked hatch
 *             (getUnchecked/setUnchecked — the no-checks floor, the same
 *             spelling lab/taxescure3-ab.mjs carries).
 *
 * Every shape carries its JS TypedArray twin (the parity baseline row), so
 * the record also places each shape against the host: the tax ratio (the
 * abstracted arm over its direct spelling), the floor ratio for family C
 * (the parameter-bounded walk over the hatch), and every rho arm's ratio
 * against the shape's JS twin — all from the same rounds.
 *
 * The laws are the taxes harness's: one timed run = one main() call = the
 * fixed fill + reps passes + one checksum line; every rho arm of a shape —
 * and the shape's JS twin — prints the SAME checksum integer (a divergence
 * is a bug, never a rounding story); live objects 0 at exit; the V8 leg
 * interleaves a shape's whole arm set in one process, rotated per round,
 * the per-round calibration kernel poisoning bursty rounds (their samples
 * still ride the min; the round never counts toward the wanted healthy
 * rounds); wasmtime arms rotate across clocked spawns at the leg's own rep
 * count. Only within-record ratios are claims; every absolute wall rides
 * its round's calibrations and the machine's 1-minute load at start.
 *
 * The record names the motivating reading beside today's: the 2026-12-27
 * one-off pre-cure take (one machine's reading, not a lab/results record)
 * whose 12x / 5x / 10x / 1.5x taxes motivated the shapes. Whether those
 * taxes still read the same on the current tree is the record's own
 * question, answered by the ratio rows, not by prose.
 *
 * Run, through the memory-bounded runner (one heavy command at a time):
 *
 *   python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 \
 *     --timeout 1200 -- node lab/abstraction-taxes.mjs
 *   (--skip-wasmtime drops the wasmtime leg; the record names the absence)
 *
 * TAXES_ROUNDS overrides the V8 healthy-round budget (default 11);
 * TAXES_WT_ROUNDS the wasmtime clocked-round budget (default 3).
 */

import os from "node:os";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SHAPES } from "./numerics/reference.mjs";
import {
  compiler,
  instantiateArmV8,
  runClockedWasmtime,
  plainDriverSource,
  clockedDriverSource,
  detectWasmtime,
  calibrationReading,
  parseCk,
  repoScopes,
  repoResolve,
  REPO,
} from "./numerics/harness.mjs";
import { CALIBRATION_BURST_FACTOR } from "./numerics/schema.mjs";

const RESULTS = fileURLToPath(new URL("./results/", import.meta.url));

// The reference shapes' own counts (reference.mjs rides the same numbers).
const N = 65536;
const REPS_V8 = 200;
const REPS_WASMTIME = 400;
const ROUNDS = Number(process.env.TAXES_ROUNDS ?? 11);
const WT_ROUNDS = Number(process.env.TAXES_WT_ROUNDS ?? 3);
const SKIP_WASMTIME = process.argv.includes("--skip-wasmtime");

const RUNNER_COMMAND =
  "python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 --timeout 1200 -- node lab/abstraction-taxes.mjs";

/** Family C's third arm: the explicit no-checks hatch — the same helper,
 * init, pass and checksum lines lab/taxescure3-ab.mjs spells, so the
 * record's floor row reads against the identical program. */
const UNCHECKED_ARM = {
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
};

/** The shapes this record takes: reference.mjs's four, with the unchecked
 * hatch joined to family C. */
const TAX_SHAPES = SHAPES.map((shape) =>
  shape.name === "param-bound"
    ? { ...shape, arms: { ...shape.arms, unchecked: UNCHECKED_ARM } }
    : shape,
);

/** The tax pair per shape: [tax arm, direct spelling]. */
const TAX_PAIR = {
  "field-path-readwrite": ["fieldpath", "local"],
  "field-path-readonly": ["fieldpath", "local"],
  "mono-trait-call": ["trait", "direct"],
  "param-bound": ["param", "len"],
};

/** `${reps}` and friends: the config's keys substitute, the rho runtime's
 * own interpolation tokens (${ck}, ${ms}) stay. */
function fillReps(source, config) {
  return source.replace(/\$\{(\w+)\}/g, (whole, key) => {
    const v = config[key];
    return v === undefined ? whole : String(v);
  });
}

/** Compile a driver in the SHIPPED state: no switches, no build overrides —
 * the tree as it stands is the whole reading. */
function compileShipped(source, name) {
  const project = compiler.compileProject(source, {
    path: `/taxes/${name}.rho`,
    scopes: repoScopes,
    resolve: repoResolve,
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

/** The ratio rows of one shape's arm minimums: the tax ratio, family C's
 * floor ratio (the walk over the hatch), and — where the grid carries the
 * JS twin (the V8 leg; the wasmtime leg has no JS arm) — every rho arm's
 * ratio against it. */
function ratiosOf(shapeName, minMs) {
  const [taxArm, directArm] = TAX_PAIR[shapeName];
  const rows = {
    tax: Number((minMs[taxArm] / minMs[directArm]).toFixed(4)),
  };
  if (minMs.js !== undefined) {
    const jsTwin = {};
    for (const [arm, ms] of Object.entries(minMs)) {
      if (arm !== "js") jsTwin[arm] = Number((ms / minMs.js).toFixed(4));
    }
    rows.jsTwin = jsTwin;
  }
  if (shapeName === "param-bound") {
    rows.floor = Number((minMs.param / minMs.unchecked).toFixed(4));
  }
  return rows;
}

/** The tree identity the take rode: the full commit, its short form and the
 * branch — recorded so every later cure's delta names its own A side. */
function treeIdentity() {
  const git = (args) => execFileSync("git", args, { cwd: REPO, encoding: "utf8" }).trim();
  return {
    commit: git(["rev-parse", "HEAD"]),
    short: git(["rev-parse", "--short=12", "HEAD"]),
    branch: git(["rev-parse", "--abbrev-ref", "HEAD"]),
    note: "the commit the take rode; the record and its harness land in the commit that adds them (lab/ files only, the compiler untouched)",
  };
}

async function main() {
  const loadAverageAtStart = os.loadavg()[0];
  const wasmtimeVersion = SKIP_WASMTIME ? null : detectWasmtime();
  const shapes = {};

  for (const shape of TAX_SHAPES) {
    const entry = {
      question: shape.question,
      tax: shape.tax,
      reps: { v8: REPS_V8, wasmtime: SKIP_WASMTIME ? undefined : REPS_WASMTIME },
    };
    const rhoArms = Object.entries(shape.arms).filter(([name]) => name !== "js");

    // -- The V8 leg: one instance per arm, the shape's whole arm set plus
    // its JS twin riding the same interleaved rounds in one process. -----
    const runFns = {}; // arm -> fn
    let checksum = null;
    for (const [armName, arm] of rhoArms) {
      const source = plainDriverSource({
        imports: [],
        helper: arm.helper,
        init: arm.init,
        passBody: arm.pass,
        sumLines: arm.sum(REPS_V8),
      });
      const wasm = compileShipped(fillReps(source, { reps: REPS_V8 }), `${shape.name}-${armName}`);
      const inst = await instantiateArmV8(wasm);
      inst.run();
      const line = inst.lastLine();
      if (checksum === null) checksum = line;
      if (line !== checksum) {
        throw new Error(
          `${shape.name}/${armName}: the arms disagree — ${JSON.stringify(line)} vs ${JSON.stringify(checksum)} (a divergence is a bug, not a rounding story)`,
        );
      }
      const live = inst.liveObjects();
      if (live !== 0) throw new Error(`${shape.name}/${armName}: ${live} live objects after the run`);
      runFns[armName] = inst.run;
    }
    const jsArm = shape.arms.js;
    const jsFirst = jsArm(REPS_V8);
    if (jsFirst.ck !== parseCk(checksum)) {
      throw new Error(
        `${shape.name}: the JS arm disagrees with the rho arms — ${jsFirst.ck} vs ${checksum}`,
      );
    }
    runFns.js = () => jsArm(REPS_V8).ms;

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
      // The rotation walks the whole arm set so no arm always samples the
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
        `${shape.name}: only ${healthy} of ${ROUNDS} wanted rounds read a healthy calibration in ${attempts} attempts — every round's samples still ride the min, and the per-round calibrations beside them name the load`,
      );
    }
    const minMs = Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, Number(v.toFixed(4))]));
    entry.checksum = checksum;
    entry.v8 = {
      minMs,
      ratios: ratiosOf(shape.name, minMs),
      jsMinMs: minMs.js,
      healthyRounds: healthy,
      roundsWanted: ROUNDS,
      attempts,
      rounds: roundRows,
      calibrationRatios,
    };

    // -- The wasmtime leg: the clocked spelling at its own rep count, the
    // same arm grid rotating across clocked spawns. -----------------------
    if (!SKIP_WASMTIME && wasmtimeVersion !== null) {
      const prepared = {}; // arm -> wasm
      let wtChecksum = null;
      for (const [armName, arm] of rhoArms) {
        const source = clockedDriverSource({
          imports: [],
          helper: arm.helper,
          init: arm.init,
          passBody: arm.pass,
          sumLines: arm.sum(REPS_WASMTIME),
        }).replace(/\$\{reps\}/g, String(REPS_WASMTIME));
        prepared[armName] = compileShipped(source, `${shape.name}-wt-${armName}`);
      }
      const wtMins = {};
      const wtRounds = [];
      const flat = Object.keys(prepared);
      for (let round = 0; round < WT_ROUNDS; round++) {
        const ms = {};
        const rot = round % flat.length;
        const rotated = [...flat.slice(rot), ...flat.slice(0, rot)];
        for (const armName of rotated) {
          const out = runClockedWasmtime(["wasmtime", "run"], prepared[armName], `${shape.name}-wt-${armName}`);
          ms[armName] = out.ms;
          if (wtChecksum === null) wtChecksum = `ck=${out.ck}`;
          if (`ck=${out.ck}` !== wtChecksum) {
            throw new Error(
              `${shape.name}/${armName}: the clocked arms disagree — ck=${out.ck} vs ${wtChecksum}`,
            );
          }
          wtMins[armName] = Math.min(wtMins[armName] ?? Infinity, out.ms);
        }
        wtRounds.push({ ms, counted: true });
      }
      const wtMinMs = Object.fromEntries(Object.entries(wtMins).map(([k, v]) => [k, Number(v.toFixed(3))]));
      entry.wasmtime = {
        minMs: wtMinMs,
        ratios: ratiosOf(shape.name, wtMinMs),
        healthyRounds: wtRounds.length,
        roundsWanted: WT_ROUNDS,
        rounds: wtRounds,
        checksum: wtChecksum,
        // The engines' checksums answer each other only when the rep counts
        // match; the shapes' checksum accumulations are reps-dependent by
        // law, and the legs ride their own rep counts (200/400). The
        // differential law is PER LEG: every arm of a shape — one engine,
        // one rep count — prints the same integer, and that is what both
        // legs enforce above.
        checksumMatchesV8: REPS_WASMTIME === REPS_V8 ? wtChecksum === checksum : undefined,
      };
    }

    shapes[shape.name] = entry;
    const v8 = entry.v8.ratios;
    const wt = entry.wasmtime?.ratios;
    console.log(
      `${shape.name}: ck ${checksum}  v8 tax ${v8.tax}` +
        (v8.floor !== undefined ? ` floor ${v8.floor}` : "") +
        ` js ${JSON.stringify(v8.jsTwin)}` +
        (wt ? `  wasmtime tax ${wt.tax}${wt.floor !== undefined ? ` floor ${wt.floor}` : ""}` : ""),
    );
  }

  const record = {
    schema: "rho-taxes-ab/1",
    // The take's LOCAL date (the machine's own calendar day, the day the
    // window was calm), not the UTC slice the machine's offset can roll
    // back a day.
    date: (() => {
      const now = new Date();
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    })(),
    what:
      "The abstraction-taxes reference record: the current tree's reading of the three abstraction-tax families, taken as shipped — family A, the field-path element access (read-write and read-only) against a local binding; family B, the per-element monomorphized trait-method call with array arguments against direct indexing; family C, the parameter-bounded loop against the hoisted-length control and the explicit unchecked hatch. Every shape carries its JS TypedArray twin. This is the baseline every later cure is judged against; the cures' own A/B judgments ride the taxes-cure*.json records.",
    runner: { command: RUNNER_COMMAND, rounds: { v8: ROUNDS, wasmtime: SKIP_WASMTIME ? undefined : WT_ROUNDS } },
    machine: `${os.platform()} ${os.arch()} ${os.cpus().length} cores ${(os.totalmem() / 2 ** 30) | 0} GiB ${os.cpus()[0]?.model ?? ""}`.trim(),
    loadAverageAtStart: Number(loadAverageAtStart.toFixed(2)),
    tree: treeIdentity(),
    baselines: {
      compiler: "workspace @play-rho/compiler (this checkout's build, the shipped state — no switch or build overrides)",
      node: process.version,
      wasmtime: wasmtimeVersion,
      rust: { present: false },
    },
    motivating: {
      reading:
        "the 2026-12-27 one-off pre-cure take (one machine's reading, not a lab/results record) whose ratios motivated the shapes",
      fieldPathReadWrite: 11.7,
      fieldPathReadOnly: 4.8,
      monoTraitCall: 10.1,
      paramBound: 1.5,
      jsTwin: { lengthBounded: 0.85, unchecked: 0.56, paramBounded: 1.27 },
    },
    method: {
      countingBasis:
        "one timed run = one main() call = the fixed fill + reps passes + one checksum line (the numerics harness's law)",
      interleaving:
        "a shape's whole arm set plus its JS twin rides the same rounds in one process, rotated per round; wasmtime arms rotate across clocked spawns",
      exactness:
        "every rho arm of a shape — and the shape's JS twin — prints the same checksum integer; live objects 0 at exit; the differential law is per engine leg (the legs ride their own rep counts, 200/400)",
      calibration:
        "the per-round calibration kernel poisons bursty rounds (the samples still ride the min; the round never counts toward the wanted healthy rounds) — only within-record ratios are claims, and every absolute wall rides its round's calibrations and the 1-minute load at start",
      arms: {
        "field-path-*": "fieldpath (the access through the struct field path) vs local (the same access through a local binding of the array)",
        "mono-trait-call": "trait (d.load/d.store through the monomorphized Dtype impl) vs direct (inline indexing), arrays bound to locals on both sides",
        "param-bound": "param (the walk bounded by a parameter) vs len (the hoisted-length control) vs unchecked (the getUnchecked/setUnchecked hatch — the no-checks floor)",
      },
    },
    shapes,
  };

  const path = resolve(RESULTS, "abstraction-taxes.json");
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`wrote ${path}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
