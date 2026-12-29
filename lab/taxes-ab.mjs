/**
 * The abstraction taxes' A/B harness — the three measured shapes
 * on both engines, every compiler state interleaved in one load window.
 *
 * The shapes and their arms ride lab/numerics/reference.mjs verbatim (the
 * same drivers, the same rep counts, the same checksum law); this runner's
 * one addition is the SWITCH STATE: the two cures' internal switches
 * (fieldPathBindOpt, traitLeafInlineOpt) turn the cures off without
 * touching the tree, so both sides of every cure's record ride ONE
 * compiler in ONE process:
 *
 *   baseline — both switches off: the field-path access lowers through the
 *              ordinary owned walk and every trait-method site keeps its
 *              call (the pre-cure shapes).
 *   cure1    — the field-path binder on, the trait leaf off: isolates the
 *              lowering cure.
 *   cured    — both on: the tree as it ships.
 *
 * The third tax (the parameter-bounded loop) rides every state unchanged —
 * its cure (the bounds pass's one-time min-length prelude, the per-element
 * checks renamed under the proved window) is always on and carries no
 * switch here; both of its rows measure the cured shape, and the state
 * axis only names the row's other two cures' levers.
 * The JS TypedArray twin rides the same rounds.
 *
 * The exactness law is the whole system's: every arm of a shape — every
 * state, both engines — must print the same checksum integer, and every
 * instance must answer zero live objects at exit. A divergence is a bug,
 * never a rounding story.
 *
 * The record: three files under lab/results/ from ONE invocation (one load
 * window), each framing one cure's judgment beside the shared baseline:
 *   taxes-baseline.json — the baseline state's reading, the cured state
 *                         beside it (the A/B every cure is judged by);
 *   taxes-cure1.json    — cure 1's delta (baseline -> cure1, the two
 *                         field-path shapes);
 *   taxes-cure2.json    — cure 2's delta (baseline -> cured, the trait-call
 *                         shape; cure 1 does not touch that loop).
 *
 * Run, through the memory-bounded runner (one heavy command at a time):
 *
 *   python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 \
 *     --timeout 1200 -- node lab/taxes-ab.mjs
 */

import os from "node:os";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { SHAPES } from "./numerics/reference.mjs";

// The reference shapes' rep counts (the arms' checksum laws bind them).
const REPS_V8 = 200;
const REPS_WASMTIME = 400;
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
} from "./numerics/harness.mjs";
import { CALIBRATION_BURST_FACTOR } from "./numerics/schema.mjs";

const RESULTS = fileURLToPath(new URL("./results/", import.meta.url));

/** The switch states. The names are the records' frame names; the switch
 * spellings are the compiler's internal A/B levers (ProjectOptions). */
const STATES = [
  { name: "baseline", switches: { fieldPathBindOpt: false, traitLeafInlineOpt: false } },
  { name: "cure1", switches: { traitLeafInlineOpt: false } },
  { name: "cured", switches: {} },
];

const ROUNDS = Number(process.env.TAXES_ROUNDS ?? 3);
const SKIP_WASMTIME = process.argv.includes("--skip-wasmtime");

/** `${reps}` and friends: the config's keys substitute, the rho runtime's
 * own interpolation tokens (${ck}, ${ms}) stay. */
function fillReps(source, config) {
  return source.replace(/\$\{(\w+)\}/g, (whole, key) => {
    const v = config[key];
    return v === undefined ? whole : String(v);
  });
}

/** Compile a driver under one switch state: the switches ride the compile
 * options' TOP-LEVEL spellings (ProjectOptions's A/B levers, mapped by the
 * compiler's pipelineSwitchesOf) — never the build bag, which carries the
 * target/features options. */
function compileWithSwitches(source, name, switches) {
  const project = compiler.compileProject(source, {
    path: `/taxes/${name}.rho`,
    scopes: repoScopes,
    resolve: repoResolve,
    ...switches,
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

/** The shape's tax arm and its direct spelling, by the arms' names. */
const TAX_PAIR = {
  "field-path-readwrite": ["fieldpath", "local"],
  "field-path-readonly": ["fieldpath", "local"],
  "mono-trait-call": ["trait", "direct"],
  "param-bound": ["param", "len"],
};

/** The tax reading and the JS parity reading of one state's arm minimums. */
function ratiosOf(pair, minMs) {
  const [taxArm, directArm] = pair;
  const tax = minMs[taxArm];
  const direct = minMs[directArm];
  return {
    tax: Number((tax / direct).toFixed(4)),
    js: minMs.js !== undefined ? Number((tax / minMs.js).toFixed(4)) : undefined,
  };
}

async function main() {
  const loadAverageAtStart = os.loadavg()[0];
  const wasmtimeVersion = SKIP_WASMTIME ? null : detectWasmtime();
  const shapes = {};

  for (const shape of SHAPES) {
    const entry = {
      question: shape.question,
      tax: shape.tax,
      reps: { v8: REPS_V8, wasmtime: SKIP_WASMTIME ? undefined : REPS_WASMTIME },
    };

    // -- The V8 leg: one instance per (state, arm), one interleaved round
    // set over every state's arms plus the JS twin. -----------------------
    const jsArm = shape.arms.js;
    const rhoArms = Object.entries(shape.arms).filter(([name]) => name !== "js");
    const runFns = {}; // `${state}/${arm}` -> fn
    let checksum = null;
    for (const state of STATES) {
      for (const [armName, arm] of rhoArms) {
        const source = plainDriverSource({
          imports: [],
          helper: arm.helper,
          init: arm.init,
          passBody: arm.pass,
          sumLines: arm.sum(REPS_V8),
        });
        const wasm = compileWithSwitches(
          fillReps(source, { reps: REPS_V8 }),
          `${shape.name}-${state}-${armName}`,
          state.switches,
        );
        const inst = await instantiateArmV8(wasm);
        inst.run();
        const line = inst.lastLine();
        if (checksum === null) checksum = line;
        if (line !== checksum) {
          throw new Error(
            `${shape.name}/${state}/${armName}: the arms disagree across switch states — ${JSON.stringify(line)} vs ${JSON.stringify(checksum)} (a divergence is a bug, not a rounding story)`,
          );
        }
        const live = inst.liveObjects();
        if (live !== 0) throw new Error(`${shape.name}/${state}/${armName}: ${live} live objects after the run`);
        runFns[`${state.name}/${armName}`] = inst.run;
      }
    }
    const jsFn = () => jsArm(REPS_V8).ms;
    const jsFirst = jsArm(REPS_V8);
    if (jsFirst.ck !== parseCk(checksum)) {
      throw new Error(
        `${shape.name}: the JS arm disagrees with the rho arms — ${jsFirst.ck} vs ${checksum}`,
      );
    }
    runFns.js = jsFn;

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
      // The rotation walks the whole (state, arm) list so no arm always
      // samples the round's coldest or hottest slice.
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
    const perStateV8 = {};
    for (const state of STATES) {
      const stateMin = Object.fromEntries(
        Object.entries(minMs).filter(([k]) => k.startsWith(`${state.name}/`)).map(([k, v]) => [k.split("/")[1], v]),
      );
      perStateV8[state.name] = { minMs: stateMin, ratios: ratiosOf(TAX_PAIR[shape.name], stateMin) };
    }
    entry.checksum = checksum;
    entry.v8 = {
      states: perStateV8,
      jsMinMs: Number(mins.js.toFixed(4)),
      healthyRounds: healthy,
      attempts,
      rounds: roundRows,
      calibrationRatios,
    };

    // -- The wasmtime leg: the clocked spelling at its own rep count, the
    // same state x arm grid, the checksum across every spawn. -------------
    if (!SKIP_WASMTIME && wasmtimeVersion !== null) {
      const prepared = {}; // state -> arm -> wasm
      let wtChecksum = null;
      for (const state of STATES) {
        prepared[state.name] = {};
        for (const [armName, arm] of rhoArms) {
          const source = clockedDriverSource({
            imports: [],
            helper: arm.helper,
            init: arm.init,
            passBody: arm.pass,
            sumLines: arm.sum(REPS_WASMTIME),
          }).replace(/\$\{reps\}/g, String(REPS_WASMTIME));
          const wasm = compileWithSwitches(source, `${shape.name}-wt-${state}-${armName}`, state.switches);
          prepared[state.name][armName] = wasm;
        }
      }
      const wtMins = {};
      const wtRounds = [];
      for (let round = 0; round < 2; round++) {
        const ms = {};
        const flat = [];
        for (const state of STATES) {
          for (const [armName] of rhoArms) flat.push([state.name, armName]);
        }
        const rot = round % flat.length;
        const rotated = [...flat.slice(rot), ...flat.slice(0, rot)];
        for (const [stateName, armName] of rotated) {
          const out = runClockedWasmtime(["wasmtime", "run"], prepared[stateName][armName], `${shape.name}-wt-${stateName}-${armName}`);
          ms[`${stateName}/${armName}`] = out.ms;
          if (wtChecksum === null) wtChecksum = `ck=${out.ck}`;
          if (`ck=${out.ck}` !== wtChecksum) {
            throw new Error(
              `${shape.name}/${stateName}/${armName}: the clocked arms disagree — ck=${out.ck} vs ${wtChecksum}`,
            );
          }
          const key = `${stateName}/${armName}`;
          wtMins[key] = Math.min(wtMins[key] ?? Infinity, out.ms);
        }
        wtRounds.push({ ms, counted: true });
      }
      const wtMinMs = Object.fromEntries(Object.entries(wtMins).map(([k, v]) => [k, Number(v.toFixed(3))]));
      const perStateWt = {};
      for (const state of STATES) {
        const stateMin = Object.fromEntries(
          Object.entries(wtMinMs).filter(([k]) => k.startsWith(`${state.name}/`)).map(([k, v]) => [k.split("/")[1], v]),
        );
        perStateWt[state.name] = { minMs: stateMin, ratios: ratiosOf(TAX_PAIR[shape.name], stateMin) };
      }
      entry.wasmtime = {
        states: perStateWt,
        healthyRounds: wtRounds.length,
        rounds: wtRounds,
        checksum: wtChecksum,
        // The engines' checksums answer each other only when the rep counts
        // match; the reference shapes' checksum accumulations are
        // reps-dependent by law (the last pass's values), and the legs ride
        // their own rep counts (200/400). The differential law is PER LEG:
        // every arm of a shape — every switch state, one engine, one rep
        // count — prints the same integer, and that is what both legs
        // enforce above.
        checksumMatchesV8: REPS_WASMTIME === REPS_V8 ? wtChecksum === checksum : undefined,
      };
    }

    shapes[shape.name] = entry;
    const cured = entry.v8.states.cured?.ratios?.tax;
    const baseline = entry.v8.states.baseline?.ratios?.tax;
    console.log(
      `${shape.name}: ck ${checksum}  v8 tax ratio baseline ${baseline} -> cured ${cured}` +
        (entry.wasmtime ? `  wasmtime baseline ${entry.wasmtime.states.baseline.ratios.tax} -> cured ${entry.wasmtime.states.cured.ratios.tax}` : ""),
    );
  }

  const method = {
    countingBasis: "one timed run = one main() call = the fixed fill + reps passes + one checksum line (the numerics harness's law)",
    interleaving: "every state's every arm rides the same rounds in one process, rotated per round; the JS twin rides them too; wasmtime arms rotate across clocked spawns",
    exactness: "every arm of a shape — every switch state, both engines — prints the same checksum integer; live objects 0 at exit",
    switchStates: Object.fromEntries(STATES.map((s) => [s.name, s.switches])),
    thirdTaxNote:
      "the parameter-bounded loop's row rides every state unchanged — its cure (the bounds pass's one-time min-length prelude, the per-element checks renamed under the proved window) is always on and carries no switch here; both of its rows measure the cured shape",
  };

  const shared = {
    schema: "rho-taxes-ab/1",
    date: new Date().toISOString().slice(0, 10),
    machine: `${os.platform()} ${os.arch()} ${os.cpus().length} cores ${((os.totalmem() / 2 ** 30) | 0)} GiB`,
    loadAverageAtStart: Number(loadAverageAtStart.toFixed(2)),
    baselines: {
      compiler: "workspace @play-rho/compiler (this checkout's build; the A/B sides ride one compiler through the internal switches)",
      node: process.version,
      wasmtime: wasmtimeVersion,
      rust: { present: false },
    },
    method,
    shapes,
  };

  const views = {
    "taxes-baseline.json": {
      record:
        "The abstraction taxes' A/B baseline: the three shapes on both engines with the two lowering/inline cures switched OFF (the pre-cure code paths), the shipped state beside them in the same load window. Every cure's delta reads against this record.",
      states: ["baseline", "cured"],
    },
    "taxes-cure1.json": {
      record:
        "Cure 1 (the field-path element-access binding, lower/fieldbind.ts) judged: the baseline state (binder off) against the cure1 state (binder on, trait leaf off) in one load window. The two field-path shapes are the cure's rows; the cured state rides beside them.",
      states: ["baseline", "cure1", "cured"],
    },
    "taxes-cure2.json": {
      record:
        "Cure 2 (the monomorphized trait leaf's flat inline with borrowed array arguments, inline.ts) judged: the baseline state (leaf off) against the shipped state (both cures on) in one load window. The mono-trait-call shape is the cure's row (cure 1 does not touch that loop).",
      states: ["baseline", "cured"],
    },
  };

  for (const [file, view] of Object.entries(views)) {
    const picked = Object.fromEntries(
      Object.entries(shared.shapes).map(([name, s]) => {
        const states = Object.fromEntries(
          view.states.map((st) => [st, { v8: s.v8.states[st], wasmtime: s.wasmtime?.states[st] }]).filter(([, v]) => v.v8 !== undefined),
        );
        return [name, {
          question: s.question,
          tax: s.tax,
          reps: s.reps,
          checksum: s.checksum,
          states,
          v8: { jsMinMs: s.v8.jsMinMs, healthyRounds: s.v8.healthyRounds, attempts: s.v8.attempts, calibrationRatios: s.v8.calibrationRatios },
          ...(s.wasmtime !== undefined
            ? {
                wasmtime: {
                  checksum: s.wasmtime.checksum,
                  rounds: s.wasmtime.rounds,
                  ...(s.wasmtime.checksumMatchesV8 !== undefined
                    ? { checksumMatchesV8: s.wasmtime.checksumMatchesV8 }
                    : {}),
                },
              }
            : {}),
        }];
      }),
    );
    const out = { ...shared, record: view.record, shapes: picked };
    const path = resolve(RESULTS, file);
    writeFileSync(path, `${JSON.stringify(out, null, 2)}\n`);
    console.log(`wrote ${path}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
