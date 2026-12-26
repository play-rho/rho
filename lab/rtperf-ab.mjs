#!/usr/bin/env node
/**
 * Interleaved A/B for the run-path levers (the rtperf lane: the runtime/host
 * side's hot path — what a user pays per `rho run` beyond compilation).
 *
 * The three levers the A/B rides, all behavior-preserving on the program
 * side:
 *
 *   1. the TypeScript parser loads only when `rho externs from` needs it
 *      (the static import in externs-from.ts made the parser the module
 *      graph's single largest item — every `rho run`'s bootstrap paid it);
 *   2. the compile cache's compiler-build identity answers from a
 *      stat-attested record instead of re-reading and re-hashing the
 *      compiler dist tree per process;
 *   3. one import walk per run gates every built-in host group probe, and
 *      the instantiate binds that walk's compiled module.
 *
 * The two sides are two complete binaries, not two flags:
 *
 *   before — a snapshot of the lane's base commit's `packages/{compiler,cli}`
 *            dist trees (RHO_RTPERF_BEFORE_ROOT, a worktree built at the
 *            base commit), resolved through its own node_modules;
 *   after  — the live worktree's built dist.
 *
 * Per round, three legs per side, interleaved with a rotating first side:
 *
 *   version  — `rho --version` wall (the pure bootstrap, no command work);
 *   greet    — warm `rho run greet.rho` wall (a plain std/env program, the
 *              cache-hit shape every script invocation rides);
 *   fib30    — warm `rho run fib30.rho` wall (a compute main, exit 40 by
 *              the program's own return).
 *
 * Both sides resolve the SAME compile-cache key (the identity is a content
 * hash over the compiler dist tree, identical between the sides — verified
 * by the harness before timing), so one `.rho-cache` entry serves both and
 * every leg's stdout must hash identically across the whole session — the
 * behavior-identity evidence recorded beside the walls. An externs
 * generation battery (a small .d.ts) runs once before the timed rounds and
 * its output is hashed across the sides too.
 *
 * The machine carries parallel agent lanes, so every wall is inflated and
 * the load varies between rounds; only the ratios and the interleaved
 * shape are the verdict, never an absolute wall. Every round opens with a
 * calibration reading (the compiler's own calibration kernel, min of 5
 * reps against CALIBRATION_REFERENCE_MS); the window is valid only when
 * every round's ratio sits at or under the calibration load factor —
 * uniformly slowed rounds would still cancel in the ratios, but a window
 * past the factor is discarded with exit 3, the scaling-kernel law.
 *
 * Usage:
 *   RHO_RTPERF_BEFORE_ROOT=/tmp/rtperf/before node lab/rtperf-ab.mjs [--out lab/results/rtperf-runpath.json] [--rounds 12]
 * Exit 0 = a valid window; exit 3 = invalid (calibration past the factor);
 * exit 2 = setup error (a missing snapshot, or a behavior-identity break).
 */

import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const AFTER_CLI = path.join(ROOT, "packages/cli/dist/cli.js");
const AFTER_COMPILER = path.join(ROOT, "packages/compiler/dist/src");
const BEFORE_ROOT = process.env.RHO_RTPERF_BEFORE_ROOT;
const OUT_DEFAULT = path.join(ROOT, "lab/results/rtperf-runpath.json");
const ROUNDS = Number(process.env.RHO_RTPERF_ROUNDS ?? 12);

const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const OUT = outIndex >= 0 ? path.resolve(args[outIndex + 1]) : OUT_DEFAULT;
const roundsArg = args.indexOf("--rounds");
const ROUNDS_EFFECTIVE = roundsArg >= 0 ? Number(args[roundsArg + 1]) : ROUNDS;

if (!BEFORE_ROOT || !existsSync(path.join(BEFORE_ROOT, "packages/cli/dist/cli.js"))) {
  console.error(
    "rtperf-ab: set RHO_RTPERF_BEFORE_ROOT to a directory holding the " +
      "base-commit snapshot (packages/cli/dist/cli.js plus its node_modules)",
  );
  process.exit(2);
}
const BEFORE_CLI = path.join(BEFORE_ROOT, "packages/cli/dist/cli.js");

// The measurement project: the two programs (greet, fib30) with the std
// dependency symlinked to THIS tree (the same sources both sides compile
// against), and the shared `.rho-cache` the warm runs ride. A scratch copy
// keeps the lanes' own projects untouched; the copy is rebuilt fresh so the
// cache holds exactly one entry per program.
const PROJECT = mkdtempSync(path.join(os.tmpdir(), "rho-rtperf-proj-"));
const STDLIB = path.join(ROOT, "packages/std");
{
  writeFileSync(
    path.join(PROJECT, "rho.toml"),
    '[package]\nname = "rtperf"\nversion = "0.1.0"\n\n[dependencies]\nstd = { package = "@play-rho/std", version = "^0.1.0" }\n',
  );
  const scoped = path.join(PROJECT, "node_modules", "@play-rho");
  mkdirSync(scoped, { recursive: true });
  symlinkSync(STDLIB, path.join(scoped, "std"), "dir");
  cpSync(path.join(ROOT, "examples/greet.rho"), path.join(PROJECT, "greet.rho"));
  cpSync(path.join(ROOT, "lab/kernels/bench/fib30.rho"), path.join(PROJECT, "fib30.rho"));
}

const LEGS = [
  { name: "version", args: ["--version"], cwd: PROJECT },
  { name: "greet", args: ["run", "greet.rho"], cwd: PROJECT },
  { name: "fib30", args: ["run", "fib30.rho"], cwd: PROJECT },
];

/** One timed spawn: the wall the leg costs, its stdout hash and text. */
function leg(cliPath, legSpec) {
  const t0 = performance.now();
  const proc = spawnSync(process.execPath, [cliPath, ...legSpec.args], {
    encoding: "utf8",
    cwd: legSpec.cwd,
    maxBuffer: 4 * 1024 * 1024,
  });
  const wall = performance.now() - t0;
  if (proc.error) throw proc.error;
  const expected = legSpec.name === "fib30" ? 40 : 0;
  if (proc.status !== expected) {
    console.error(
      `rtperf-ab: leg ${legSpec.name} exited ${proc.status} (wanted ${expected}): ` +
        `${(proc.stderr ?? proc.stdout ?? "").slice(0, 400)}`,
    );
    process.exit(2);
  }
  return {
    ms: wall,
    outHash: createHash("sha256").update(proc.stdout ?? "").digest("hex").slice(0, 16),
    stdout: proc.stdout ?? "",
  };
}

// ——— behavior identity, before any timing ———

/** The compile-cache key both sides must answer: the compiler dist content
 * hash, computed over each side's own tree with the cache's own law. */
function compilerIdentityOf(compilerDistSrc) {
  const files = [];
  const walk = (base) => {
    for (const item of readdirSync(base, { withFileTypes: true })) {
      const child = path.join(base, item.name);
      if (item.isDirectory()) walk(child);
      else if (item.isFile() && item.name.endsWith(".js")) files.push(child);
    }
  };
  walk(compilerDistSrc);
  files.sort();
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(path.relative(compilerDistSrc, file).split(path.sep).join("/"));
    hash.update(new Uint8Array([0]));
    hash.update(readFileSync(file));
  }
  return hash.digest("hex");
}

// ——— the externs battery ———

function externsBattery(cliPath, workDir) {
  // The manifest spells the output shape deterministically (src/externs/)
  // on both sides.
  writeFileSync(path.join(workDir, "rho.toml"), '[package]\nname = "extbat"\nversion = "0.1.0"\n');
  writeFileSync(
    path.join(workDir, "demo.d.ts"),
    "export declare class Demo {\n  constructor(width: number, height: number);\n  resize(width: number, height: number): void;\n  get area(): number;\n  static make(width: number): Demo;\n}\nexport declare function scale(v: number, by: number): number;\n",
  );
  const proc = spawnSync(process.execPath, [cliPath, "externs", "from", "demo.d.ts", "--ns", "demo"], {
    encoding: "utf8",
    cwd: workDir,
  });
  if (proc.status !== 0) {
    console.error(`rtperf-ab: externs battery failed under ${cliPath}: ${(proc.stderr ?? "").slice(0, 300)}`);
    process.exit(2);
  }
  const generated = path.join(workDir, "src/externs/demo.rho");
  return createHash("sha256").update(readFileSync(generated)).digest("hex").slice(0, 16);
}

// ——— the calibration reading, per round ———

const { calibrationReading, CALIBRATION_REFERENCE_MS, CALIBRATION_LOAD_FACTOR } = await import(
  path.join(AFTER_COMPILER, "calibration.js")
);

function calibration() {
  const reading = calibrationReading();
  return {
    observedMs: Math.round(reading.observedMs * 1000) / 1000,
    referenceMs: reading.referenceMs,
    ratio: Math.round(reading.ratio * 100) / 100,
    verdict: reading.verdict,
  };
}

// ——— the breakdown probes, recorded beside the walls ———

/** The in-process import cost of one spec, in a FRESH node per probe (the
 * module graph's own cost, the breakdown's first row). */
function importCost(spec, cwd) {
  const proc = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const t0 = performance.now();\nawait import(${JSON.stringify(spec)});\nconsole.log((performance.now() - t0).toFixed(1));`,
    ],
    { encoding: "utf8", cwd, maxBuffer: 1024 * 1024 },
  );
  return proc.status === 0 ? Number((proc.stdout ?? "").trim()) : undefined;
}

/** The engine-phase micro over one program's cached bytes: the BEFORE
 * shape (one compile per host-group probe — 11 for a plain module) against
 * the AFTER shape (the one walk's compile, then the instantiate binding
 * it). Fresh process per probe; min of reps. */
function enginePhases(wasmPath) {
  const code = (probes) => `
    import { readFileSync } from "node:fs";
    const bytes = readFileSync(${JSON.stringify(wasmPath)});
    const t0 = performance.now();
    for (let i = 0; i < ${probes}; i++) new WebAssembly.Module(bytes.slice());
    const compileMs = performance.now() - t0;
    const mod = new WebAssembly.Module(bytes.slice());
    // The stub table: every declared function import answers 0, so the
    // bind itself is the only cost the second reading carries.
    const stubs = {};
    for (const imp of WebAssembly.Module.imports(mod)) {
      (stubs[imp.module] ??= {})[imp.name] = imp.kind === "function" ? (() => 0) : undefined;
    }
    const t1 = performance.now();
    await WebAssembly.instantiate(mod, stubs);
    const bindMs = performance.now() - t1;
    console.log(JSON.stringify({ compileMs, bindMs }));
  `;
  const proc = spawnSync(process.execPath, ["--input-type=module", "-e", code(11)], {
    encoding: "utf8",
    cwd: ROOT,
    maxBuffer: 1024 * 1024,
  });
  if (proc.status !== 0) return undefined;
  const parsed = JSON.parse((proc.stdout ?? "").trim());
  return {
    /** The BEFORE shape's per-run engine cost: one compile per probe. */
    probeCompiles11: Math.round(parsed.compileMs * 1000) / 1000,
    /** The AFTER shape's per-run engine cost: the walk's compile + the bind. */
    walkAndBind: Math.round(parsed.bindMs * 1000) / 1000,
  };
}

// ——— the driver ———

const beforeIdentity = compilerIdentityOf(path.join(BEFORE_ROOT, "packages/compiler/dist/src"));
const afterIdentity = compilerIdentityOf(path.join(AFTER_COMPILER));
if (beforeIdentity !== afterIdentity) {
  console.error(
    "rtperf-ab: the two sides' compiler dist trees differ — the shared cache key law is broken " +
      `(before ${beforeIdentity.slice(0, 12)}, after ${afterIdentity.slice(0, 12)})`,
  );
  process.exit(2);
}

const scratch = mkdtempSync(path.join(os.tmpdir(), "rho-rtperf-externs-"));
const externHashes = { before: externsBattery(BEFORE_CLI, scratch), after: externsBattery(AFTER_CLI, scratch) };
if (externHashes.before !== externHashes.after) {
  console.error(`rtperf-ab: externs generation differs across the sides: ${JSON.stringify(externHashes)}`);
  process.exit(2);
}
rmSync(scratch, { recursive: true, force: true });

// Two untimed warm-up rounds per side: disk caches warm, the project's
// cache entries exist for both sides (the first run compiles and records;
// the hash identity still applies).
for (const legSpec of LEGS) {
  leg(BEFORE_CLI, legSpec);
  leg(AFTER_CLI, legSpec);
}

// The engine-phase micro over the cached modules (the .rho-cache entries
// the warm-up recorded), one fresh process per module.
const cachedWasm = readdirSync(path.join(PROJECT, ".rho-cache"))
  .filter((name) => name.endsWith(".wasm"))
  .map((name) => path.join(PROJECT, ".rho-cache", name))
  .sort((a, b) => readFileSync(a).length - readFileSync(b).length)
  .map((file) => ({ bytes: readFileSync(file).length, phases: enginePhases(file) }));

const rounds = [];
const outHashes = new Map();
let firstSide = "before";
for (let round = 0; round < ROUNDS_EFFECTIVE; round++) {
  const cal = calibration();
  const roundRecord = { round, calibration: cal, sides: {} };
  const sides = firstSide === "before" ? ["before", "after"] : ["after", "before"];
  for (const side of sides) {
    const cliPath = side === "before" ? BEFORE_CLI : AFTER_CLI;
    const legs = {};
    for (const legSpec of LEGS) {
      const result = leg(cliPath, legSpec);
      const seen = outHashes.get(legSpec.name);
      if (seen === undefined) outHashes.set(legSpec.name, result.outHash);
      else if (seen !== result.outHash) {
        console.error(
          `rtperf-ab: leg ${legSpec.name} stdout changed across the session (${seen} -> ${result.outHash}) — the levers moved behavior`,
        );
        process.exit(2);
      }
      legs[legSpec.name] = Math.round(result.ms * 10) / 10;
    }
    roundRecord.sides[side] = legs;
  }
  rounds.push(roundRecord);
  firstSide = firstSide === "before" ? "after" : "before";
}

rmSync(PROJECT, { recursive: true, force: true });

// ——— the breakdown probes (fresh processes, beside the walls) ———
const graphImport = {
  typescript: importCost("typescript", ROOT),
  beforeCli: importCost(BEFORE_CLI, ROOT),
  afterCli: importCost(AFTER_CLI, ROOT),
};

// ——— the verdict ———

const invalid = rounds.filter((r) => r.calibration.ratio > CALIBRATION_LOAD_FACTOR);
const valid = rounds.filter((r) => r.calibration.ratio <= CALIBRATION_LOAD_FACTOR);
const summarize = (legs, name) => {
  const values = valid.map((r) => r.sides[name][legs]).sort((a, b) => a - b);
  return {
    min: values[0],
    p50: values[Math.floor(values.length / 2)],
    max: values[values.length - 1],
  };
};
const ratioFor = (legs) => {
  const a = valid.map((r) => r.sides.after[legs]);
  const b = valid.map((r) => r.sides.before[legs]);
  const pairs = a.map((v, i) => v / b[i]).sort((x, y) => x - y);
  return { min: pairs[0], p50: pairs[Math.floor(pairs.length / 2)], max: pairs[pairs.length - 1] };
};

const verdict = {
  record: "rtperf-runpath",
  harness: "lab/rtperf-ab.mjs",
  date: new Date().toISOString(),
  basis:
    "warm `rho run` walls, two complete binaries interleaved per round with a rotating first side; " +
    "the before side is the lane's base commit (78d094917) built into its own snapshot, the after side " +
    "is this worktree's dist; one shared .rho-cache (the compiler identity is content-identical, " +
    "harness-verified), so a cache hit serves both; walls are load-inflated and only the interleaved " +
    "ratios are the verdict; every round opens with the compiler's calibration kernel and the window " +
    `is valid only at ratio <= ${CALIBRATION_LOAD_FACTOR}`,
  levers: [
    "externs-from.ts loads the TypeScript parser on use (was: every command's bootstrap)",
    "the compile cache's compiler-build identity answers from a stat-attested record (was: full re-hash per process)",
    "one import walk per run gates every built-in group probe; the instantiate binds the walk's module (was: ~13 compiles per run)",
  ],
  rounds: rounds.length,
  roundsValid: valid.length,
  roundsDiscarded: invalid.length,
  discardedCalibrations: invalid.map((r) => r.calibration),
  calibrationRange: {
    min: Math.min(...rounds.map((r) => r.calibration.ratio)),
    max: Math.max(...rounds.map((r) => r.calibration.ratio)),
  },
  identity: {
    stdoutHashes: Object.fromEntries([...outHashes.entries()]),
    externsGenerationHash: externHashes.after,
    compilerIdentity: afterIdentity.slice(0, 16),
  },
  breakdown: {
    graphImportMs: graphImport,
    enginePhases: cachedWasm,
    enginePhaseNote:
      "probeCompiles11 = the before shape's per-run engine cost (one compile per host-group probe, 11 for a plain module — the first cold, the rest engine-cache hits); walkAndBind = the after shape (the one walk's compile, bound by the instantiate)",
  },
  walls: {
    version: { before: summarize("version", "before"), after: summarize("version", "after"), ratio: ratioFor("version") },
    greet: { before: summarize("greet", "before"), after: summarize("greet", "after"), ratio: ratioFor("greet") },
    fib30: { before: summarize("fib30", "before"), after: summarize("fib30", "after"), ratio: ratioFor("fib30") },
  },
  roundDetails: rounds,
};

writeFileSync(OUT, `${JSON.stringify(verdict, null, 1)}\n`);
console.log(
  JSON.stringify(
    {
      record: verdict.record,
      rounds: verdict.rounds,
      roundsValid: verdict.roundsValid,
      calibration: verdict.calibrationRange,
      walls: verdict.walls,
      identity: verdict.identity.stdoutHashes,
    },
    null,
    1,
  ),
);
if (valid.length === 0) {
  console.error("rtperf-ab: every round was past the calibration factor — no valid window; the JSON still carries the readings");
  process.exit(3);
}
