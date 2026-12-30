/**
 * The field-path element-access cure's A/B probe — the saxpy shapes the
 * reference record spelled, re-taken in one process on the current tree.
 *
 * The cure (lower/fieldbind.ts): a loop whose body indexes through a
 * struct field path of a place binds the path once into a loop-preheader
 * borrowed binding, so `y.data[i]` lowers to the code the access through a
 * local binding of the field (`yv[i]`) makes — one load, no retain or
 * release around the path walk, no helper the local spelling would not
 * call. The probe takes the before/after ratio through the cure's own
 * A/B switch (fieldPathBindOpt): both states ride ONE compiler in ONE
 * process, the arms interleaved on the same rounds, min-of-rounds with
 * the per-round calibration kernel — the ratio form is load-tolerant.
 *
 * The shapes and arms ride lab/numerics/reference.mjs verbatim (the same
 * drivers, the same 65536-element f32 arrays, the same 200 rep count, the
 * same checksum law). The exactness law is the whole system's: every arm
 * of a shape — every switch state — prints the same checksum integer and
 * answers zero live objects at exit; the JS TypedArray twin rides the
 * same rounds and its checksum must agree.
 *
 * Run, through the memory-bounded runner:
 *
 *   python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 \
 *     --timeout 1200 -- node lab/fieldpath-access-ab.mjs
 *
 * The record lands at lab/results/fieldpath-access.json.
 */

import os from "node:os";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SHAPES } from "./numerics/reference.mjs";
import {
  compiler,
  instantiateArmV8,
  plainDriverSource,
  parseCk,
  repoScopes,
  repoResolve,
  calibrationReading,
} from "./numerics/harness.mjs";
import { CALIBRATION_BURST_FACTOR } from "./numerics/schema.mjs";

const RESULTS = fileURLToPath(new URL("./results/", import.meta.url));

// The reference shapes' V8 rep count (the arms' checksum laws bind it).
const REPS = 200;
const ROUNDS = Number(process.env.FIELDPATH_ROUNDS ?? 5);

// The two states: the pre-cure shape (the binder's switch off) and the
// shipped state (every default on). One compiler serves both.
const STATES = [
  { name: "baseline", switches: { fieldPathBindOpt: false } },
  { name: "cured", switches: {} },
];

const SHAPES_TAKEN = ["field-path-readwrite", "field-path-readonly"];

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
 * compiler's pipelineSwitchesOf) — never the build bag. */
function compileWithSwitches(source, name, switches) {
  const project = compiler.compileProject(source, {
    path: `/fieldpath/${name}.rho`,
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

async function main() {
  const loadAverageAtStart = os.loadavg()[0];
  const shapes = {};

  for (const shape of SHAPES) {
    if (!SHAPES_TAKEN.includes(shape.name)) continue;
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
          sumLines: arm.sum(REPS),
        });
        const wasm = compileWithSwitches(
          fillReps(source, { reps: REPS }),
          `${shape.name}-${state.name}-${armName}`,
          state.switches,
        );
        const inst = await instantiateArmV8(wasm);
        inst.run();
        const line = inst.lastLine();
        if (checksum === null) checksum = line;
        if (line !== checksum) {
          throw new Error(
            `${shape.name}/${state.name}/${armName}: the arms disagree across switch states — ${JSON.stringify(line)} vs ${JSON.stringify(checksum)} (a divergence is a bug, not a rounding story)`,
          );
        }
        const live = inst.liveObjects();
        if (live !== 0) throw new Error(`${shape.name}/${state.name}/${armName}: ${live} live objects after the run`);
        runFns[`${state.name}/${armName}`] = inst.run;
      }
    }

    // The JS twin rides the same rounds; its checksum must answer the rho
    // arms' integer before any timing.
    const jsArm = shape.arms.js;
    const jsFirst = jsArm(REPS);
    if (jsFirst.ck !== parseCk(checksum)) {
      throw new Error(
        `${shape.name}: the JS arm disagrees with the rho arms — ${jsFirst.ck} vs ${checksum}`,
      );
    }
    runFns.js = () => jsArm(REPS).ms;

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
      calibrationRatios.push({ ratio: Number(cal.ratio.toFixed(3)), verdict: poisoned ? "poisoned" : "healthy", counted: !poisoned });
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
    const perState = {};
    for (const state of STATES) {
      const stateMin = Object.fromEntries(
        Object.entries(minMs)
          .filter(([k]) => k.startsWith(`${state.name}/`))
          .map(([k, v]) => [k.split("/")[1], v]),
      );
      perState[state.name] = {
        minMs: stateMin,
        ratios: {
          // THE tax reading: the field-path spelling against the local
          // binding's, same process, same rounds. 1.0 is parity; the
          // pre-cure readings name the multiple the binding removes.
          tax: Number((stateMin.fieldpath / stateMin.local).toFixed(4)),
        },
      };
    }

    shapes[shape.name] = {
      question: shape.question,
      tax: shape.tax,
      reps: REPS,
      checksum,
      states: perState,
      jsMinMs: Number(mins.js.toFixed(4)),
      healthyRounds: healthy,
      attempts,
      rounds: roundRows,
      calibrationRatios,
    };
    console.log(
      `${shape.name}: ck ${checksum}  fieldpath/local baseline ${perState.baseline.ratios.tax} -> cured ${perState.cured.ratios.tax}` +
        `  (baseline ${perState.baseline.minMs.fieldpath}ms vs local ${perState.baseline.minMs.local}ms; cured ${perState.cured.minMs.fieldpath}ms vs local ${perState.cured.minMs.local}ms)`,
    );
  }

  const record = {
    schema: "rho-fieldpath-ab/1",
    date: new Date().toISOString().slice(0, 10),
    machine: `${os.platform()} ${os.arch()} ${os.cpus().length} cores ${((os.totalmem() / 2 ** 30) | 0)} GiB`,
    node: process.version,
    loadAverageAtStart: Number(loadAverageAtStart.toFixed(2)),
    runner:
      "python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 --timeout 1200 -- node lab/fieldpath-access-ab.mjs",
    record:
      "The field-path element-access cure's fresh A/B take on this tree (the cure landed as lower/fieldbind.ts's loop-preheader binder; the IR-level and mutation pins live in packages/compiler/test/field-path-bind.test.ts and field-path-loopinvariant.test.ts, the parity pins in taxes-parity.test.ts, the original judgment in taxes-cure1.json and its dated retakes). Both switch states ride ONE compiler in ONE process — fieldPathBindOpt off is the before, the shipped defaults the after — the arms interleaved on the same rounds, min-of-rounds with the per-round calibration kernel; only the within-record ratios are claims.",
    method: {
      countingBasis: "one timed run = one main() call = the fixed fill + reps passes + one checksum line (the numerics harness's law)",
      interleaving: "every state's every arm rides the same rounds in one process, rotated per round; the JS twin rides them too",
      exactness: "every arm of a shape — every switch state — prints the same checksum integer; live objects 0 at exit; the JS twin's checksum agrees",
      switchStates: Object.fromEntries(STATES.map((s) => [s.name, s.switches])),
      calibration: "the per-round calibration kernel poisons bursty rounds (the samples still ride the min; a poisoned round never counts toward the wanted healthy rounds) — only within-record ratios are claims",
    },
    shapes,
  };

  const path = resolve(RESULTS, "fieldpath-access.json");
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`wrote ${path}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
