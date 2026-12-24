/**
 * Interleaved A/B for the lib-perf lane's three unit rewrites
 * (lab/results/lib-cursors.json): binary/protocol's pending-request table
 * indexed by the seq -> slot map, xml/xml's tokenizer riding the byte
 * cursor, and std/iter's lazy windows walk appending and snapshotting.
 *
 * The two legs are two CHECKOUTS measured by one and the same CLI: the
 * base side is a detached worktree at the lane's base commit with the
 * bench fixture copied in and its own minimal node_modules links, so the
 * package routes resolve that tree's library sources; the lane side is
 * this tree. One fixture text (lab/perfstd-bench), one compiler binary
 * (this tree's packages/cli/dist), one std/bench protocol: `rho bench`
 * holds each kernel to its warm-up + 5 timed rounds and its quiet gate,
 * and the driver interleaves whole `rho bench` invocations, alternating
 * which leg goes first per round, so both sides share the machine's load
 * window. The gate refusal is honored: a run that trips it stops the
 * driver with nothing written unless --force says otherwise, and the
 * record names the force and every load reading.
 *
 * Before any wall is recorded the driver proves the legs:
 * - parity — src/parity.rho runs in both checkouts and the two legs'
 *   stdout must agree line for line (the kernels' checksums over the
 *   work they did), so a rewrite that changed an answer cannot pass;
 * - identity — every bench file builds per leg and the six module
 *   SHA-256s are recorded, per-kernel legs required to differ, so a
 *   routing mistake that made both legs load one tree's sources shows
 *   as equal hashes and voids the run.
 *
 * The per-kernel wall claim is the median over rounds of the paired
 * ratios (lane best / base best per round); the medians-of-medians and
 * the mins ride beside them as the robust center and the floor. Absolute
 * walls are floors under the recorded load; only the ratios are claims.
 *
 * Materialize the base leg beside this checkout (the strascii recipe):
 *   git worktree add --detach /tmp/perfstd-base <base commit>
 *   cp -R lab/perfstd-bench /tmp/perfstd-base/lab/
 *   mkdir -p /tmp/perfstd-base/node_modules/@play-rho /tmp/perfstd-base/node_modules/@rho-libs
 *   ln -s ../../packages/std /tmp/perfstd-base/node_modules/@play-rho/std
 *   ln -s ../../packages/rho-libs/binary /tmp/perfstd-base/node_modules/@rho-libs/binary
 *   ln -s ../../packages/rho-libs/xml /tmp/perfstd-base/node_modules/@rho-libs/xml
 * Then: pnpm build && node lab/perfstd-ab.mjs [--base-root /tmp/perfstd-base] [--rounds 24]
 *   [--out lab/results/lib-cursors.json] [--force]
 */

import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");
const CLI = join(REPO, "packages", "cli", "dist", "cli.js");

const args = parseArgs({
  options: {
    "base-root": { type: "string", default: "/tmp/perfstd-base" },
    rounds: { type: "string", default: "24" },
    out: { type: "string", default: join(REPO, "lab/results/lib-cursors.json") },
    force: { type: "boolean", default: false },
  },
});

const BASE_ROOT = resolve(args.values["base-root"]);
const ROUNDS = Number(args.values.rounds);
const FORCE = args.values.force;
const FIXTURE = join(REPO, "lab", "perfstd-bench");
const BASE_FIXTURE = join(BASE_ROOT, "lab", "perfstd-bench");
const KERNELS = ["protocol-session", "xml-parse", "lazy-windows"];
const PARITY_LINES = ["protocol", "xml-bytes", "xml", "windows"];

function runCli(cwd, cliArgs) {
  return spawnSync(process.execPath, [CLI, ...cliArgs], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function legCommit(root) {
  const proc = spawnSync("git", ["rev-parse", "--short=8", "HEAD"], { cwd: root, encoding: "utf8" });
  return proc.stdout.trim();
}

// -- the legs' proof ----------------------------------------------------------

const laneCommit = legCommit(REPO);
const baseCommit = legCommit(BASE_ROOT);

const parity = {};
for (const [side, dir] of [["base", BASE_FIXTURE], ["lane", FIXTURE]]) {
  const proc = runCli(dir, ["run", "src/parity.rho", "-q"]);
  if (proc.status !== 0) {
    console.error(`parity run failed on the ${side} leg:\n${proc.stderr}`);
    process.exit(1);
  }
  parity[side] = proc.stdout.trim().split("\n");
}
if (parity.base.length !== parity.lane.length) {
  console.error(`parity line count differs: base ${parity.base.length}, lane ${parity.lane.length}`);
  process.exit(1);
}
for (let i = 0; i < parity.base.length; i++) {
  const key = parity.base[i].split(" ")[0];
  if (!PARITY_LINES.includes(key) || parity.base[i] !== parity.lane[i]) {
    console.error(`parity line ${i} differs:\n  base: ${parity.base[i]}\n  lane: ${parity.lane[i]}`);
    process.exit(1);
  }
}
console.log("parity: both legs agree —", parity.lane.join(" | "));

const moduleSha = {};
for (const [side, dir] of [["base", BASE_FIXTURE], ["lane", FIXTURE]]) {
  moduleSha[side] = {};
  for (const file of ["protocol", "xmlparse", "windows"]) {
    const out = mkdtempSync(join(tmpdir(), "perfstd-ab-"));
    const wasm = join(out, `${file}.wasm`);
    const proc = runCli(dir, ["build", `src/${file}.bench.rho`, "-o", wasm, "-q"]);
    if (proc.status !== 0) {
      console.error(`build failed on the ${side} leg (${file}):\n${proc.stderr}`);
      process.exit(1);
    }
    moduleSha[side][file] = createHash("sha256").update(readFileSync(wasm)).digest("hex");
    rmSync(out, { recursive: true, force: true });
  }
}
for (const file of ["protocol", "xmlparse", "windows"]) {
  if (moduleSha.base[file] === moduleSha.lane[file]) {
    console.error(`identity: ${file}'s module hashes are equal — both legs resolved one tree's sources; the A/B is void`);
    process.exit(1);
  }
}
console.log("identity: all three kernels' module hashes differ between the legs");

// -- the interleaved rounds ---------------------------------------------------

const scratch = mkdtempSync(join(tmpdir(), "perfstd-ab-"));
const samples = {};
for (const kernel of KERNELS) {
  samples[kernel] = { base: { best: [], median: [] }, lane: { best: [], median: [] }, loads: { base: [], lane: [] } };
}
let gateLine = null;

function benchLeg(side, round) {
  const dir = side === "base" ? BASE_FIXTURE : FIXTURE;
  const out = join(scratch, `${side}-${round}.json`);
  const cliArgs = ["bench", "--json", out];
  if (FORCE) {
    cliArgs.push("--force");
  }
  const t0 = Date.now();
  const proc = runCli(dir, cliArgs);
  const wallS = (Date.now() - t0) / 1000;
  const gate = (proc.stdout + "\n" + proc.stderr).split("\n").find((l) => l.startsWith("gate:"));
  if (gate) {
    gateLine = gate;
  }
  if (proc.status === 2 && !FORCE) {
    console.error(`the ${side} leg's quiet gate refused (round ${round}):\n${gate ?? proc.stderr.trim()}`);
    rmSync(scratch, { recursive: true, force: true });
    process.exit(2);
  }
  if (proc.status !== 0) {
    console.error(`the ${side} leg's bench failed (round ${round}, exit ${proc.status}):\n${proc.stderr}`);
    rmSync(scratch, { recursive: true, force: true });
    process.exit(1);
  }
  const record = JSON.parse(readFileSync(out, "utf8"));
  rmSync(out, { force: true });
  const load = record.machine.load_1m;
  for (const kernel of KERNELS) {
    const k = record.kernels[kernel];
    if (!k) {
      console.error(`the ${side} leg's record carries no ${kernel} kernel`);
      process.exit(1);
    }
    samples[kernel][side].best.push(k.best_ms);
    samples[kernel][side].median.push(k.median_ms);
    samples[kernel].loads[side].push(load);
  }
  return { load, wallS };
}

const load0 = os.loadavg()[0];
console.log(`rounds: ${ROUNDS} interleaved pairs, first leg alternates (load 1m at start ${load0.toFixed(1)})`);
for (let round = 1; round <= ROUNDS; round++) {
  const first = round % 2 === 1 ? "base" : "lane";
  const second = first === "base" ? "lane" : "base";
  const a = benchLeg(first, round);
  const b = benchLeg(second, round);
  const last = samples[KERNELS[0]][second].best.length - 1;
  const ratio = samples[KERNELS[0]][second].best[last] / Math.max(samples[KERNELS[0]][first].best[last], 1e-9);
  console.log(
    `  round ${String(round).padStart(2)}: ${first} first (load ${a.load.toFixed(0)} → ${b.load.toFixed(0)}, ` +
      `${(a.wallS + b.wallS).toFixed(1)}s) — protocol-session lane/base ${ratio.toFixed(3)}`,
  );
}
rmSync(scratch, { recursive: true, force: true });

// -- the record ---------------------------------------------------------------

const median = (arr) => {
  const sorted = [...arr].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const min = (arr) => Math.min(...arr);

const kernels = {};
for (const kernel of KERNELS) {
  const base = samples[kernel].base;
  const lane = samples[kernel].lane;
  const ratios = base.best.map((b, i) => lane.best[i] / Math.max(b, 1e-9));
  kernels[kernel] = {
    base_best_ms: base.best,
    lane_best_ms: lane.best,
    base_median_ms: median(base.median),
    lane_median_ms: median(lane.median),
    base_best_of_best_ms: min(base.best),
    lane_best_of_best_ms: min(lane.best),
    median_pair_ratio: median(ratios),
    mean_pair_ratio: ratios.reduce((a, r) => a + r, 0) / ratios.length,
    base_load_samples: samples[kernel].loads.base,
    lane_load_samples: samples[kernel].loads.lane,
  };
}

const loadsAll = KERNELS.flatMap((k) => [...samples[k].loads.base, ...samples[k].loads.lane]);
const record = {
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    cpu: os.cpus()[0].model,
    os: `${os.type()} ${os.arch()}`,
    cores: os.cpus().length,
    load_1m_start: load0,
    load_1m_end: os.loadavg()[0],
    load_1m_over_legs: { min: min(loadsAll), max: Math.max(...loadsAll), median: median(loadsAll) },
  },
  base: { commit: baseCommit, root: BASE_ROOT },
  lane: { commit: laneCommit, cli: "packages/cli/dist/cli.js — the one binary both legs ride" },
  method:
    "The lane's three unit rewrites, A/B'd through the repo's own bench guard: one fixture text " +
    "(lab/perfstd-bench — the protocol session mix, one token walk over a generated document, one fused " +
    "filter→map→windows chain) compiled per leg from that leg's own checkout (the base side is a detached " +
    "worktree at the lane's base commit with the fixture copied in and node_modules links pointing into it; " +
    "the lane side is this tree), both legs driven by this tree's CLI so the compiler is held constant and " +
    "the library sources are the only variable. rho bench holds every kernel to its warm-up plus 5 timed " +
    "rounds of 5 batches (std/bench's monotonic clock, one pair per batch), and the driver runs whole " +
    "`rho bench` invocations interleaved — which leg goes first alternates per round — so both sides share " +
    "the machine's load window. Before any wall is recorded: src/parity.rho runs in both checkouts and the " +
    "two stdout checksum blocks must agree (a rewrite that changed an answer cannot pass), and every bench " +
    "file builds per leg with the six module SHA-256s recorded, per-kernel legs required to differ (equal " +
    "hashes mean both legs loaded one tree's sources and void the run). The wall claim is the median over " +
    "the paired per-round ratios (lane best / base best); the medians-of-medians and the best-of-bests ride " +
    "beside them; absolute walls are floors under the recorded load, only the ratios are claims.",
  parity: { base: parity.base, lane: parity.lane },
  module_sha256: moduleSha,
  gate: { forced: FORCE, line: gateLine, note: FORCE ? "measured past the quiet gate with --force; the load columns name what every number rode" : "every invocation passed the quiet gate" },
  rounds: ROUNDS,
  kernels,
};
writeFileSync(args.values.out, `${JSON.stringify(record, null, 1)}\n`);
console.log(`record written to ${args.values.out}`);
for (const kernel of KERNELS) {
  const k = kernels[kernel];
  console.log(
    `${kernel}: lane/base median pair ratio ${k.median_pair_ratio.toFixed(3)} ` +
      `(base ${k.base_median_ms.toFixed(2)}ms → lane ${k.lane_median_ms.toFixed(2)}ms, ` +
      `best-of-bests ${k.base_best_of_best_ms.toFixed(2)} → ${k.lane_best_of_best_ms.toFixed(2)})`,
  );
}
