#!/usr/bin/env node
/**
 * Interleaved A/B for the CLI bootstrap lever (the survey finding the
 * cliboot-lazycli record landed, HIGH): every `rho` invocation — cache hits included — paid the
 * compiler-module load, because the CLI (and the modules it imports) took
 * the compiler's whole pipeline as a static value import. The lever splits
 * the bootstrap's constants onto light subpath entries, moves the run/instantiate
 * face onto `@play-rho/compiler/host`, and loads the pipeline itself through
 * a lazy `import()` taken only on paths that actually compile.
 *
 * The two sides of the A/B are two complete binaries, not two flags:
 *
 *   before — a snapshot of the pre-change `packages/{cli,compiler}/dist`
 *            trees (this lane's base commit), resolved through a shadow
 *            `node_modules` so the snapshot compiler answers the snapshot
 *            CLI's imports;
 *   after  — the live worktree's built dist.
 *
 * Three measurements, interleaved per round with a rotating first side:
 *
 *   version — `rho --version` wall (the pure bootstrap, no command work);
 *   run     — warm `rho run showcase/mathpaper/main.rho` wall (the cache
 *             hit path, the shape every script invocation rides);
 *   import  — a fresh `node -e` process importing one spec and stopping:
 *             `@play-rho/compiler` on both sides, plus the new light
 *             entries (`/constants`, `/host`) on the after side only.
 *
 * The cache the warm run rides is the fixture's own `.rho-cache/`; the key
 * law (toolchain version + ABI pair + source hashes) is unchanged by the
 * lever, so one entry serves both sides and every leg's stdout must hash
 * identically across the whole session — the behavior-identity evidence
 * recorded beside the walls. A wider command battery (light commands,
 * check/fmt/build/dts/doc/test on scratch copies) runs once under the same
 * identity law before the timed rounds; any difference aborts the driver.
 *
 * The machine carries parallel agent lanes, so every wall is inflated and
 * the load varies between rounds. Only the ratios and the interleaved
 * shape are the verdict, never an absolute wall; load averages are sampled
 * per round and recorded beside the numbers.
 */

import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const AFTER_CLI = path.join(ROOT, "packages/cli/dist/cli.js");
const BEFORE_ROOT = process.env.RHO_CLIBOOT_BEFORE_ROOT;
const FIXTURE = path.join(ROOT, "showcase/mathpaper/main.rho");
const CACHE_DIR = path.join(ROOT, "showcase/mathpaper/.rho-cache");
const OUT = path.join(ROOT, "lab/results/cliboot-lazycli.json");
const ROUNDS = Number(process.env.RHO_CLIBOOT_ROUNDS ?? 9);

if (!BEFORE_ROOT || !existsSync(path.join(BEFORE_ROOT, "cli-dist/cli.js"))) {
  console.error(
    "cliboot-ab: set RHO_CLIBOOT_BEFORE_ROOT to a directory holding the " +
      "pre-change snapshot (cli-dist/cli.js plus its node_modules farm)",
  );
  process.exit(2);
}
const BEFORE_CLI = path.join(BEFORE_ROOT, "cli-dist/cli.js");

/** The `node -e` import-cost probe: one awaited import, then the ms. */
function importCost(nodeModulesRoot, spec) {
  const proc = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { performance } from "node:perf_hooks";\n` +
        `const t0 = performance.now();\n` +
        `await import(${JSON.stringify(spec)});\n` +
        `console.log((performance.now() - t0).toFixed(1));`,
    ],
    { encoding: "utf8", cwd: nodeModulesRoot, maxBuffer: 1024 * 1024 },
  );
  if (proc.status !== 0) throw new Error(`import probe failed for ${spec}: ${proc.stderr}`);
  return Number(proc.stdout.trim());
}

/** One timed CLI run: wall ms, stdout hash, exit status. */
function runLeg(cli, args, cwd = ROOT) {
  const start = performance.now();
  const proc = spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    cwd,
    maxBuffer: 64 * 1024 * 1024,
  });
  const wallMs = performance.now() - start;
  if (proc.error) throw proc.error;
  return {
    wallMs,
    exit: proc.status,
    stdout: proc.stdout ?? "",
    stdoutHash: createHash("sha256").update(proc.stdout ?? "").digest("hex"),
    stderr: proc.stderr ?? "",
  };
}

/**
 * Behavior identity: the same command through both binaries must answer the
 * same stdout bytes, the same stderr bytes (timing digits normalized) and
 * the same exit status. A difference is a behavior change, not a
 * measurement — the driver refuses to record one.
 */
function behaviorKey({ stdout, stderr, exit }) {
  const norm = (text) => text.replace(/\b\d+(\.\d+)? ms\b/g, "N ms");
  return createHash("sha256")
    .update(norm(stdout) + "\u0000" + norm(stderr) + "\u0000" + String(exit))
    .digest("hex");
}

async function compareCommands() {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "cliboot-identity-"));
  const cases = [];
  const arg = (...a) => cases.push({ name: a.join(" "), args: a });
  arg("--version");
  arg("--help");
  arg("help", "build");
  arg("help", "run");
  arg("--explain", "W013");
  arg("run", "--verbose", FIXTURE);
  arg("run", "--no-cache", FIXTURE);
  arg("run", "--verbose", "--no-cache", FIXTURE);

  // A scratch project exercises check/fmt/build/dts/test/doc/abi against
  // both binaries without touching the tree.
  const proj = path.join(scratch, "proj");
  mkdirSync(path.join(proj, "src"), { recursive: true });
  // The manifest stays package-only: the entry convention (src/main.rho)
  // needs no [build] table, and every scratch case runs with the project
  // itself as the working directory so no case can fall through to the
  // worktree's own manifest.
  writeFileSync(
    path.join(proj, "rho.toml"),
    '[package]\nname = "identity"\nversion = "0.1.0"\n',
  );
  // The scratch library lives beside the entry: every imported item is used
  // qualified, and a module defining `main` refuses to import (E0215 — main
  // is only valid in the program's root file), so both entry and test import
  // the library module, never each other.
  writeFileSync(
    path.join(proj, "src/math.rho"),
    "pub fn scale(x: i32, k: i32) -> i32 {\n  x * k\n}\n",
  );
  writeFileSync(
    path.join(proj, "src/main.rho"),
    'import "math";\n\npub fn main() -> i32 {\n  math.scale(21, 2)\n}\n',
  );
  // The suite's conventional shape: every check answers through the suite's
  // own methods, the report line is the whole transcript, and exitCode() is
  // what main returns.
  writeFileSync(
    path.join(proj, "src/main.test.rho"),
    'import "math";\nimport "std/test";\n\nfn main() -> i32 {\n'
      + '  let mut s = test.suite();\n'
      + '  s.eq("math.scale(21, 2) is 42", 42, math.scale(21, 2));\n'
      + '  println(s.report());\n  s.exitCode()\n}\n',
  );
  cases.push({ name: "check", args: ["check", "src/main.rho"], cwd: proj });
  cases.push({ name: "doc", args: ["doc", "src/main.rho"], cwd: proj });
  // dts rewrites in place and prints per-file wrote lines, so each side's
  // run starts from the same state: every declaration beside the sources
  // and the project's cache entry are removed before each side runs.
  cases.push({
    name: "dts",
    args: ["dts", "src/main.rho"],
    cwd: proj,
    reset: () => {
      for (const f of ["src/main.rho.d.ts", "src/main.test.rho.d.ts", "src/math.rho.d.ts"]) {
        rmSync(path.join(proj, f), { force: true });
      }
      rmSync(path.join(proj, ".rho-cache"), { recursive: true, force: true });
    },
  });
  cases.push({ name: "test", args: ["test", "src"], cwd: proj });
  cases.push({ name: "build", args: ["build"], cwd: proj });

  const results = [];
  for (const c of cases) {
    c.reset?.();
    const before = runLeg(BEFORE_CLI, c.args, c.cwd);
    c.reset?.();
    const after = runLeg(AFTER_CLI, c.args, c.cwd);
    const kb = behaviorKey(before);
    const ka = behaviorKey(after);
    if (kb !== ka) {
      const norm = (text) => text.replace(/\b\d+(\.\d+)? ms\b/g, "N ms");
      let i = 0;
      const a = norm(before.stdout);
      const b = norm(after.stdout);
      while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
      console.error(
        `behavior difference on '${c.name}' at char ${i}:\n` +
          `before: ...${a.slice(Math.max(0, i - 120), i + 120)}\n` +
          `after : ...${b.slice(Math.max(0, i - 120), i + 120)}\n` +
          `stderr before: ${before.stderr.slice(0, 500)}\nstderr after: ${after.stderr.slice(0, 500)}\n` +
          `exit ${before.exit} vs ${after.exit}`,
      );
      process.exit(1);
    }
    results.push({ name: c.name, exit: after.exit, behaviorHash: ka });
  }

  // fmt rewrites in place, so each side formats its own copy of one source
  // and the two formatted files must match byte for byte. The fixture is a
  // tracked example: a missing file aborts the driver loudly — the leg must
  // never silently drop out of the identity battery again (the sweep found
  // the old existsSync skip had dead-gated this leg on a retired example).
  const fmtSrc = path.join(ROOT, "examples/greet.rho");
  if (!existsSync(fmtSrc)) {
    throw new Error(`cliboot-ab: the fmt leg's fixture is missing: ${fmtSrc}`);
  }
  const fmtA = path.join(scratch, "fmt-before.rho");
  const fmtB = path.join(scratch, "fmt-after.rho");
  cpSync(fmtSrc, fmtA);
  cpSync(fmtSrc, fmtB);
  const before = runLeg(BEFORE_CLI, ["fmt", fmtA]);
  const after = runLeg(AFTER_CLI, ["fmt", fmtB]);
  if (behaviorKey(before) !== behaviorKey(after)) {
    console.error(
      `behavior difference on 'fmt':\n` +
        `--- before stdout ---\n${before.stdout.slice(0, 2000)}\n` +
        `--- after stdout ---\n${after.stdout.slice(0, 2000)}\n` +
        `exit ${before.exit} vs ${after.exit}`,
    );
    process.exit(1);
  }
  const { readFileSync } = await import("node:fs");
  const fmtABytes = readFileSync(fmtA);
  const fmtBBytes = readFileSync(fmtB);
  const same = fmtABytes.equals(fmtBBytes);
  if (!same) {
    console.error("behavior difference on 'fmt': the formatted files differ byte-wise");
    process.exit(1);
  }
  results.push({
    name: "fmt (in-place rewrite, files compared byte-wise)",
    exit: after.exit,
    behaviorHash: createHash("sha256").update(fmtABytes).digest("hex"),
  });

  rmSync(scratch, { recursive: true, force: true });
  return results;
}

const orders = [
  ["before", "after"],
  ["after", "before"],
];

const identity = await compareCommands();

// One unrecorded warm-up run so the entry exists before the first timed
// warm leg (either side may serve first).
if (existsSync(CACHE_DIR)) rmSync(CACHE_DIR, { recursive: true, force: true });
const warmup = runLeg(AFTER_CLI, ["run", FIXTURE]);
if (warmup.exit !== 0) throw new Error(`the warm-up run failed:\n${warmup.stdout}`);

const rounds = [];
for (let round = 0; round < ROUNDS; round++) {
  const order = orders[round % orders.length];
  const legs = {};
  for (const side of order) {
    const cli = side === "before" ? BEFORE_CLI : AFTER_CLI;
    const version = runLeg(cli, ["--version"]);
    if (version.exit !== 0) throw new Error(`${side} --version exited ${version.exit}`);
    const run = runLeg(cli, ["run", FIXTURE]);
    if (run.exit !== 0) throw new Error(`${side} run exited ${run.exit}:\n${run.stdout}`);
    legs[side] = { versionWallMs: version.wallMs, runWallMs: run.wallMs, runStdoutHash: run.stdoutHash };
  }
  const importSpecs = {};
  for (const side of order) {
    // The probe's cwd anchors bare-specifier resolution: the before root's
    // shadow node_modules for the snapshot side, the cli package for the
    // live side.
    const cwd = side === "before" ? BEFORE_ROOT : path.join(ROOT, "packages/cli");
    importSpecs[side] = { "@play-rho/compiler": importCost(cwd, "@play-rho/compiler") };
  }
  // The new light entries exist only after the lever.
  const liveCli = path.join(ROOT, "packages/cli");
  importSpecs.afterConstants = importCost(liveCli, "@play-rho/compiler/constants");
  importSpecs.afterHost = importCost(liveCli, "@play-rho/compiler/host");
  rounds.push({ round, order, legs, importMs: importSpecs, loadavg1m: os.loadavg()[0] });
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const walls = {
  beforeVersion: rounds.map((r) => r.legs.before.versionWallMs),
  afterVersion: rounds.map((r) => r.legs.after.versionWallMs),
  beforeRun: rounds.map((r) => r.legs.before.runWallMs),
  afterRun: rounds.map((r) => r.legs.after.runWallMs),
};
const runHashes = new Set(rounds.flatMap((r) => [r.legs.before.runStdoutHash, r.legs.after.runStdoutHash]));
const load = rounds.map((r) => r.loadavg1m);

const record = {
  date: "2026-12-24",
  lever:
    "optsurvey-2026-12-24 finding #1 (HIGH): every rho invocation paid the compiler-module load " +
    "(measured 52-90 ms in-process) even on cache hits, because cli.ts and the modules it imports " +
    "took @play-rho/compiler's whole pipeline as a static value import. The lever: a light " +
    "constants entry (@play-rho/compiler/constants), a light run/instantiate face " +
    "(@play-rho/compiler/host), light-subpath imports in the CLI's bootstrap modules " +
    "(cache/manifest/help/reporters/wasi/glue/report), doc.js/watch.js loaded only on their arms, " +
    "and the pipeline itself taken through a lazy import() on the paths that actually compile — " +
    "the build/check/fmt/lint/doc/bench/package arms, a cache miss (probe-first " +
    "rhoCacheLookup beside rhoCachedProjectCompile), a run's bypassing shapes and its trap report. " +
    "rho --version, --help, --explain, the warm cache arms and every error/usage path stay off the " +
    "pipeline entirely; the `rho test` worker lane inherits the shape through cli.js.",
  base: "the pre-change binaries, snapshotted at this lane's base (master fb9249fd3) into the before root and resolved through a shadow node_modules, measured in the same session as the post-change binaries",
  post: "the live worktree's built dist (lane-perfcli)",
  machine: {
    node: process.version,
    cpu: `${os.cpus()[0].model} (darwin arm64)`,
    load_note:
      "Parallel agent lanes share this machine, so every wall here is inflated and the load varies " +
      "between rounds (the per-round 1-minute load average is recorded below; this session ran well " +
      "above the repo's quiet band). Only the ratios and the interleaved shape are the verdict, " +
      "never an absolute wall; the deterministic evidence is the behavior-identity battery and the " +
      "per-leg stdout hashes, recorded from the timed runs themselves.",
    loadavg_1m_samples: load,
    loadavg_1m_median: median(load),
  },
  method: `Two complete binaries interleaved per round with a rotating first side, ${ROUNDS} rounds. ` +
    "version = `rho --version` wall (pure bootstrap); run = warm `rho run showcase/mathpaper/main.rho` " +
    "wall (the cache-hit path; the key law is unchanged by the lever so one entry serves both sides); " +
    "import = a fresh node process importing @play-rho/compiler and stopping, per side, plus the new " +
    "light entries on the after side. Before the timed rounds, a behavior battery compares both " +
    "binaries on light commands (--version/--help/help/--explain), the warm and cold run, and " +
    "check/fmt/build-shapes/dts/doc/test over a scratch project; any stdout/stderr/exit difference " +
    "(timing digits normalized) aborts the driver. Ratios are medians of the wall arrays.",
  fixture: "showcase/mathpaper/main.rho",
  rounds: ROUNDS,
  behavior_identity: {
    commands: identity,
    run_stdout_hashes_seen: [...runHashes],
    run_stdout_identical_across_all_sides_and_rounds: runHashes.size === 1,
  },
  wall_ms: walls,
  wall_medians: {
    before_version: median(walls.beforeVersion),
    after_version: median(walls.afterVersion),
    before_run_warm: median(walls.beforeRun),
    after_run_warm: median(walls.afterRun),
  },
  wall_mins: {
    before_version: Math.min(...walls.beforeVersion),
    after_version: Math.min(...walls.afterVersion),
    before_run_warm: Math.min(...walls.beforeRun),
    after_run_warm: Math.min(...walls.afterRun),
  },
  ratios: {
    version_after_over_before_median: median(walls.afterVersion) / median(walls.beforeVersion),
    run_warm_after_over_before_median: median(walls.afterRun) / median(walls.beforeRun),
  },
  import_ms_median: {
    "@play-rho/compiler (before)": median(rounds.map((r) => r.importMs.before["@play-rho/compiler"])),
    "@play-rho/compiler (after)": median(rounds.map((r) => r.importMs.after["@play-rho/compiler"])),
    "@play-rho/compiler/constants (after)": median(rounds.map((r) => r.importMs.afterConstants)),
    "@play-rho/compiler/host (after)": median(rounds.map((r) => r.importMs.afterHost)),
  },
  import_ms_samples: rounds.map((r) => r.importMs),
  rounds_detail: rounds,
};

mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(record, null, 1) + "\n");
console.log(
  `recorded ${OUT}\n` +
    `version wall median ${record.wall_medians.before_version.toFixed(0)} -> ${record.wall_medians.after_version.toFixed(0)} ms` +
    ` (${(record.ratios.version_after_over_before_median * 100).toFixed(0)}%)\n` +
    `warm run wall median ${record.wall_medians.before_run_warm.toFixed(0)} -> ${record.wall_medians.after_run_warm.toFixed(0)} ms` +
    ` (${(record.ratios.run_warm_after_over_before_median * 100).toFixed(0)}%)\n` +
    `barrel import median ${record.import_ms_median["@play-rho/compiler (before)"]} -> ${record.import_ms_median["@play-rho/compiler (after)"]} ms; ` +
    `constants ${record.import_ms_median["@play-rho/compiler/constants (after)"]} ms, host ${record.import_ms_median["@play-rho/compiler/host (after)"]} ms\n` +
    `behavior battery: ${identity.length} commands identical; run stdout identical across all legs: ${runHashes.size === 1}`,
);
