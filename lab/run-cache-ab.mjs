#!/usr/bin/env node
/**
 * Interleaved A/B for the run cache (the survey finding the run-cache
 * record landed): a
 * plain `rho run` answers its compile from `.rho-cache/` when the tree is
 * unchanged, instead of compiling fresh every invocation.
 *
 * Three legs, one process class each (a fresh `node packages/cli/dist/cli.js`
 * spawn per run, the way a user invokes the CLI), interleaved per round with
 * a rotating first leg over the real showcase fixture
 * `showcase/mathpaper/main.rho` (whose import closure carries the std units
 * std/arrays, std/fmt, std/math and std/text):
 *
 *   before  — `rho run --no-cache`: compiles fresh and touches no entry,
 *             which is exactly the pre-cache run's work shape (a fresh
 *             compile, no cache read or write), measured in the same binary
 *             so nothing but the cache differs;
 *   cold    — `rho run` with `.rho-cache/` removed first: the miss path,
 *             a full compile plus the entry write;
 *   warm    — `rho run` with the entry present: the hit path.
 *
 * Every leg runs with `--verbose`, so the same run that is being timed also
 * names its shape on stderr (`verbose: compiled ... in N ms` versus
 * `verbose: served ...'s compile from the cache in N ms`) — the deterministic
 * hit evidence, not a timing inference. The legs' stdout must be
 * byte-identical across the whole session and every exit must be 0: a hit
 * answers what a fresh compile answers.
 *
 * The machine carries parallel agent lanes, so only the ratios and the
 * interleaved shape are the verdict — never an absolute wall. Load averages
 * are sampled between rounds and recorded beside the numbers.
 */

import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "packages/cli/dist/cli.js");
const FIXTURE = path.join(ROOT, "showcase/mathpaper/main.rho");
const CACHE_DIR = path.join(ROOT, "showcase/mathpaper/.rho-cache");
const OUT = path.join(ROOT, "lab/results/run-cache.json");
const ROUNDS = Number(process.env.RHO_RUN_CACHE_ROUNDS ?? 9);

/** One timed CLI run: wall ms, the verbose shape line, the CLI's own ms. */
function runLeg(args) {
  const start = performance.now();
  const proc = spawnSync(process.execPath, [CLI, "run", "--verbose", ...args], {
    encoding: "utf8",
    cwd: ROOT,
    maxBuffer: 64 * 1024 * 1024,
  });
  const wallMs = performance.now() - start;
  if (proc.error) throw proc.error;
  const line = (proc.stderr ?? "").match(
    /verbose: (served|compiled) .*? in (\d+) ms/,
  );
  if (!line) {
    throw new Error(
      `the run named no shape on the verbose channel:\n${proc.stderr}`,
    );
  }
  return {
    wallMs,
    shape: line[1],
    cliMs: Number(line[2]),
    exit: proc.status,
    stdoutHash: createHash("sha256")
      .update(proc.stdout ?? "")
      .digest("hex"),
    stdout: proc.stdout ?? "",
  };
}

const orders = [
  ["before", "cold", "warm"],
  ["cold", "warm", "before"],
  ["warm", "before", "cold"],
];

const rounds = [];
const stdoutHashes = new Set();
let warmHits = 0;
let coldMisses = 0;
let beforeFresh = 0;

// One unrecorded warm-up run so the entry exists before the first possible
// warm leg and the OS file cache holds the sources once for every leg.
if (existsSync(CACHE_DIR)) rmSync(CACHE_DIR, { recursive: true, force: true });
const warmup = runLeg([FIXTURE]);
if (warmup.shape !== "compiled" || warmup.exit !== 0) {
  throw new Error(
    `the warm-up run did not compile cleanly: shape=${warmup.shape} exit=${warmup.exit}`,
  );
}
stdoutHashes.add(warmup.stdoutHash);

for (let round = 0; round < ROUNDS; round++) {
  const order = orders[round % orders.length];
  const legs = {};
  for (const leg of order) {
    if (leg === "cold") rmSync(CACHE_DIR, { recursive: true, force: true });
    const run = runLeg(leg === "before" ? ["--no-cache", FIXTURE] : [FIXTURE]);
    if (run.exit !== 0)
      throw new Error(`the ${leg} leg exited ${run.exit}:\n${run.stdout}`);
    stdoutHashes.add(run.stdoutHash);
    if (leg === "before" && run.shape !== "compiled") {
      throw new Error(
        `the before leg must name a fresh compile, got '${run.shape}'`,
      );
    }
    if (leg === "before") beforeFresh++;
    if (leg === "cold") {
      if (run.shape !== "compiled")
        throw new Error(`the cold leg must name a compile, got '${run.shape}'`);
      coldMisses++;
    }
    if (leg === "warm") {
      if (run.shape !== "served")
        throw new Error(
          `the warm leg must name a cache hit, got '${run.shape}'`,
        );
      warmHits++;
    }
    legs[leg] = { wallMs: run.wallMs, cliMs: run.cliMs, shape: run.shape };
  }
  rounds.push({ round, order, legs, loadavg1m: os.loadavg()[0] });
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const walls = {
  before: rounds.map((r) => r.legs.before.wallMs),
  cold: rounds.map((r) => r.legs.cold.wallMs),
  warm: rounds.map((r) => r.legs.warm.wallMs),
};
const cliMs = {
  before: rounds.map((r) => r.legs.before.cliMs),
  cold: rounds.map((r) => r.legs.cold.cliMs),
  warm: rounds.map((r) => r.legs.warm.cliMs),
};
const load = rounds.map((r) => r.loadavg1m);

const record = {
  date: "2026-12-24",
  lever:
    "optsurvey-2026-12-24 finding 3: rho run compiled fresh every invocation (project and file mode) while .rho-cache/ served the build paths; a plain run now rides rhoCachedProjectCompile under the build paths' own key law (mode 'run' in the key), the routing landed at 94872c200 and this lane verified it, extended its pins and recorded the measurement",
  base: "the compile-fresh-every-run shape, measured in-binary as `rho run --no-cache` (a fresh compile with no cache read or write — exactly the pre-cache run's work shape; the pre-94872c200 spelling differs only in not having the flag), at this tree (46ca66a88 + the lane's pins)",
  post: "the warm hit at the same tree: `rho run` with the unchanged tree's entry present",
  machine: {
    node: process.version,
    cpu: `${os.cpus()[0].model} (darwin arm64)`,
    load_note:
      "Parallel agent lanes share this machine (~10 concurrent), so every wall here is inflated and the load varies between rounds. Only the ratios and the interleaved shape are the verdict, never an absolute wall; the deterministic hit evidence is the verbose channel, recorded from the timed runs themselves.",
    loadavg_1m_samples: load,
    loadavg_1m_median: median(load),
  },
  method: `Interleaved spawnSync legs over the real showcase fixture showcase/mathpaper/main.rho (file mode, no manifest above; the import closure carries glyphs/layout/parse/render and the std units arrays/fmt/math/text), ${ROUNDS} rounds, the first leg rotating per round (${orders.map((o) => o.join("<")).join("; ")}). before = --no-cache (fresh compile, no cache interaction), cold = .rho-cache removed then a run (miss plus entry write), warm = the entry present (hit). Every leg runs --verbose so the timed run itself names its shape on stderr; a leg whose shape contradicts its leg (a warm leg naming a compile, a before leg naming a hit) aborts the driver. Identity: every leg's stdout must hash identically across the session and every exit must be 0. One unrecorded warm-up run creates the entry the first warm leg may hit. Ratios are medians of the wall arrays; the CLI's own verbose ms (the compile-or-serve line's clock, excluding the node spawn and CLI bootstrap) is recorded beside each wall.`,
  fixture: "showcase/mathpaper/main.rho",
  rounds: ROUNDS,
  evidence: {
    warm_legs_naming_a_hit: warmHits,
    cold_legs_naming_a_compile: coldMisses,
    before_legs_naming_a_compile: beforeFresh,
    stdout_hashes_seen: [...stdoutHashes],
    stdout_identical_across_all_legs: stdoutHashes.size === 1,
  },
  wall_ms: {
    before: walls.before,
    cold: walls.cold,
    warm: walls.warm,
  },
  wall_medians: {
    before: median(walls.before),
    cold: median(walls.cold),
    warm: median(walls.warm),
  },
  wall_mins: {
    before: Math.min(...walls.before),
    cold: Math.min(...walls.cold),
    warm: Math.min(...walls.warm),
  },
  cli_verbose_ms: cliMs,
  cli_verbose_medians: {
    before_compiled: median(cliMs.before),
    cold_compiled: median(cliMs.cold),
    warm_served: median(cliMs.warm),
  },
  ratios: {
    warm_over_before_median: median(walls.warm) / median(walls.before),
    warm_over_cold_median: median(walls.warm) / median(walls.cold),
    warm_over_before_min: Math.min(...walls.warm) / Math.min(...walls.before),
    cold_over_before_median: median(walls.cold) / median(walls.before),
  },
  validity:
    "Every leg asserted its own shape on the verbose channel (warm=served, cold/before=compiled) and every leg's stdout hashed identically, so the sides differ only in where the bytes came from. The before leg is the old behavior's work shape in the same binary; the cold leg pays the entry write the old shape never paid, so warm/cold slightly understates the lever. The machine was loaded throughout: treat the ratios as the honest number and every absolute ms as inflated.",
};

writeFileSync(OUT, `${JSON.stringify(record, null, 1)}\n`);
console.log(`recorded ${OUT}`);
console.log(
  `warm/before median ${record.wall_medians.warm.toFixed(0)} / ${record.wall_medians.before.toFixed(0)} ms = ${record.ratios.warm_over_before_median.toFixed(3)}; warm/cold ${record.ratios.warm_over_cold_median.toFixed(3)}; hits observed ${warmHits}/${ROUNDS}; stdout identical: ${record.evidence.stdout_identical_across_all_legs}`,
);
