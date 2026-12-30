#!/usr/bin/env node
/**
 * The host-boundary record (lab/results/hostboundary-<date>.json): a large
 * array in and out of the module by COPY and by zero-copy VIEW, measured
 * over the generated `--web` glue — the consumer's own surface, where the
 * census gap law lives ("a consumer that feeds a kernel from host-owned
 * TypedArray bytes pays the crossing the view path would not").
 *
 * One module, five exports, one `[web.views]` table: `total` (the in
 * kernel, a memory-bound f32 sum) and `head` (the one-cell kernel that
 * isolates the boundary's own cost from any walk) carry their parameters
 * in the window configuration (the table's arg0 keys), `fill` carries a
 * view-mode result, `fillCopy` is `fill`'s body unconfigured (the copy
 * row) — the arms:
 *
 *   in-copy               — `total(hostArray)`: a plain host Float32Array
 *                           crosses the default way (validation, one
 *                           allocation, the copy in, the call). The timed
 *                           region is the whole glue call.
 *   in-window-call        — the window path: the module-side window is made
 *                           and written OUTSIDE timing (a view-mode `fill`,
 *                           then the host's `.set()` of the round's bytes),
 *                           and the timed crossing is the glue call with a
 *                           LIVE VIEW — the registry lookup, the transfer,
 *                           the call. No allocation, no copy.
 *   in-window-write+call  — the whole producer pass a consumer pays per
 *                           round when its bytes change: the `.set()` into
 *                           the window AND the call, timed together.
 *   crossing-copy         — `head(hostArray)`: the same pair against a
 *                           one-cell kernel — the boundary's own cost,
 *                           isolated from any kernel walk.
 *   crossing-window       — `head(windowView)`: the window's crossing
 *                           alone.
 *   out-copy              — `fillCopy(n, v)`: the module answers, the glue
 *                           copies out into a fresh JS-owned array and
 *                           releases; the host samples the copy AFTER the
 *                           timed region.
 *   out-view              — `fill(n, v)`: the glue hands the zero-copy
 *                           view; the host's strided reads ride INSIDE the
 *                           timed region (conservative — the copy arm's
 *                           reads ride outside), then `release(view)` —
 *                           both inside, the predecessor's shape.
 *
 * The exactness law: `total` sums n cells of 1.25 — exact in f32 at both
 * sizes (every partial stays under 2^24) — and every arm's reading agrees
 * with the arithmetic expectation; a divergence is a bug (a view over the
 * wrong bytes, a double release), never a rounding story. Live objects
 * read 0 after every size's arms (the in arms' arrays are the callee's;
 * the out arms release their roots).
 *
 * The timing law: calibrated interleaved min-of-rounds — two warm-up
 * passes, then five rounds with the arms run in rotated order inside each
 * round, and one calibration reading (a fixed JS spin kernel) taken before
 * the rounds and between them; a between-rounds calibration ratio above
 * 1.8 names the round poisoned in the record while its samples still ride
 * the min (a burst only ever inflates a wall). Only within-record ratios
 * are claims; every absolute wall is provisional under its load.
 *
 * V8 only — the boundary is a host-language shape (the generated glue and
 * the JS TypedArrays over the module's linear memory); a wasmtime host
 * would measure its own ABI face, a different record.
 *
 * Run: node lab/hostboundary-probe.mjs [--out lab/results/hostboundary-2026-12-31.json]
 */

import { writeFileSync, mkdtempSync, rmSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, dirname, resolve } from "node:path";
import { loadavg, cpus, platform } from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { performance } from "node:perf_hooks";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..");
const CLI = join(repo, "packages/cli/dist/cli.js");

const { values } = parseArgs({
  options: { out: { type: "string", default: "" } },
});

const SOURCE = [
  "pub fn fill(n: i32, v: f32) -> Array[f32] {",
  "  Array.new(n, v)",
  "}",
  "pub fn fillCopy(n: i32, v: f32) -> Array[f32] {",
  "  Array.new(n, v)",
  "}",
  "pub fn total(xs: Array[f32]) -> f32 {",
  "  let n = xs.len();",
  "  let mut s: f32 = 0.0;",
  "  let mut i = 0;",
  "  while i < n {",
  "    s += xs.get(i);",
  "    i += 1;",
  "  }",
  "  s",
  "}",
  "pub fn head(xs: Array[f32]) -> f32 {",
  "  xs.get(0)",
  "}",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

const TOML = [
  "[package]",
  'name = "hostboundary"',
  'version = "0.1.0"',
  "",
  "[web.views]",
  "fill = true",
  "total = { arg0 = true }",
  "head = { arg0 = true }",
  "",
].join("\n");

const ROUNDS = 5;
const WARMUPS = 2;
const POISON_BAR = 1.8;

/** The fixed calibration kernel: a deterministic JS spin loop whose wall is
 * the machine's burst gauge between rounds. */
function calibration() {
  const t0 = performance.now();
  let acc = 0;
  for (let i = 0; i < 3000000; i++) {
    acc = (acc + i) % 1000003;
  }
  if (acc === -1) throw new Error("unreachable");
  return performance.now() - t0;
}

async function takeSize(scratch, size) {
  // Project mode: the CLI finds rho.toml from its working directory.
  const dir = join(scratch, `n${size}`);
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "rho.toml"), TOML);
  writeFileSync(join(dir, "src", "main.rho"), SOURCE);
  const build = spawnSync(process.execPath, [CLI, "build", "-o", "out.wasm", "--web"], {
    encoding: "utf8",
    cwd: dir,
  });
  if (build.status !== 0) {
    throw new Error(`build failed: ${build.stderr}`);
  }
  const glue = await import(pathToFileURL(join(dir, "out.js")).href);
  const m = await glue.loadOut(readFileSync(join(dir, "out.wasm")));

  // The host-owned source the copy arm crosses and the window arms write
  // (filled once, outside every timed region).
  const hostSource = new Float32Array(size).fill(1.25);

  const expected = Math.fround(size * 1.25);
  const stride = Math.max(1, size >> 12);
  const samples = Math.ceil(size / stride);
  const expectedSampled = Math.fround(samples * 1.25);

  // The window arms' producer pass, run OUTSIDE the in-window-call timing:
  // a view-mode fill makes a fresh module-side region per rep (the transfer
  // consumes it at the call — a rich parameter is the callee's from the
  // call on), and the host's .set() writes the round's bytes into it.
  const makeWindow = () => {
    const w = m.fill(size, 1.25);
    w.set(hostSource);
    return w;
  };

  const arms = {
    "in-copy": () => {
      const t0 = performance.now();
      const s = m.total(hostSource);
      return { ms: performance.now() - t0, s, want: expected };
    },
    "in-window-call": () => {
      const w = makeWindow();
      const t0 = performance.now();
      const s = m.total(w);
      return { ms: performance.now() - t0, s, want: expected };
    },
    "in-window-write+call": () => {
      const w = m.fill(size, 1.25);
      const t0 = performance.now();
      w.set(hostSource);
      const s = m.total(w);
      return { ms: performance.now() - t0, s, want: expected };
    },
    "crossing-copy": () => {
      const t0 = performance.now();
      const s = m.head(hostSource);
      return { ms: performance.now() - t0, s, want: 1.25 };
    },
    "crossing-window": () => {
      const w = makeWindow();
      const t0 = performance.now();
      const s = m.head(w);
      return { ms: performance.now() - t0, s, want: 1.25 };
    },
    "out-copy": () => {
      const t0 = performance.now();
      const out = m.fillCopy(size, 1.25);
      const ms = performance.now() - t0;
      let s = 0;
      for (let i = 0; i < samples; i++) {
        s += out[i * stride];
      }
      return { ms, s, want: expectedSampled };
    },
    "out-view": () => {
      const t0 = performance.now();
      const view = m.fill(size, 1.25);
      let s = 0;
      for (let i = 0; i < samples; i++) {
        s += view[i * stride];
      }
      m.release(view);
      return { ms: performance.now() - t0, s, want: expectedSampled };
    },
  };

  const names = Object.keys(arms);
  const mins = Object.fromEntries(names.map((n) => [n, Infinity]));
  const checks = Object.fromEntries(names.map((n) => [n, 0]));
  const calib = [calibration()];
  const poisoned = [];

  for (const name of names) {
    for (let w = 0; w < WARMUPS; w++) arms[name]();
  }
  for (let r = 0; r < ROUNDS; r++) {
    // The arms rotate inside each round, so a burst never lands on the
    // same arm first twice.
    const order = names.slice(r % names.length).concat(names.slice(0, r % names.length));
    for (const name of order) {
      const { ms, s, want } = arms[name]();
      mins[name] = Math.min(mins[name], ms);
      checks[name] += 1;
      if (Math.abs(s - want) > Math.abs(want) * 1e-6) {
        throw new Error(`hostboundary/${name} @${size}: the arm's scalar reading disagrees — ${s} vs ${want}`);
      }
    }
    if (r < ROUNDS - 1) {
      const c = calibration();
      const base = calib[0];
      const ratio = c / base;
      calib.push(c);
      if (ratio > POISON_BAR) poisoned.push({ afterRound: r, ratio: Number(ratio.toFixed(3)) });
    }
  }

  const live = m.liveObjects();
  if (live !== 0) {
    throw new Error(`hostboundary @${size}: ${live} live objects after the arms`);
  }

  const ratios = {
    "in.copyOverWindowCall": mins["in-copy"] / mins["in-window-call"],
    "in.copyOverWindowWriteCall": mins["in-copy"] / mins["in-window-write+call"],
    "crossing.copyOverWindow": mins["crossing-copy"] / mins["crossing-window"],
    "out.copyOverView": mins["out-copy"] / mins["out-view"],
  };

  return {
    sizeKey: `n=${size}`,
    size,
    armsMs: Object.fromEntries(Object.entries(mins).map(([k, v]) => [k, Number(v.toFixed(4))])),
    ratios: Object.fromEntries(Object.entries(ratios).map(([k, v]) => [k, Number(v.toFixed(4))])),
    checksum: expected,
    rounds: ROUNDS,
    calibrationMs: calib.map((c) => Number(c.toFixed(3))),
    poisonedRounds: poisoned,
  };
}

// The scratch lives INSIDE the repo, never under the system temp dir: a
// generated glue imports its machinery from `@play-rho/runtime`, and Node
// resolves that bare specifier by walking node_modules upward from the
// importing file — a walk that starts outside the repo never finds the
// workspace link (packages/cli/test/scratch-root.mjs states the same law).
const scratch = mkdtempSync(`${repo}/.scratch/rho-hostboundary-`);
writeFileSync(`${repo}/.scratch/.keep`, "");
const record = {
  schema: "rho-hostboundary/1",
  record: values.out ? values.out.split("/").pop() : "hostboundary.json",
  supersedes: [],
  date: new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10),
  machine: {
    node: process.version,
    platform: platform(),
    cpus: cpus().length,
    cpu: cpus()[0]?.model ?? "",
  },
  loadAverageAtStart: loadavg().map((x) => x.toFixed(2)).join(" "),
  surface: "the generated --web glue (packages/cli), the consumer's [web.views] surface — the window path (a table argN key transfers a live view; no allocation, no copy) beside the default one-copy-in and the view-mode result",
  method:
    "lab/hostboundary-probe.mjs — a large f32 array in and out of the module by copy and by zero-copy view, over the generated glue: in-copy crosses a plain host Float32Array the default way (validation, alloc, copy-in, call — the whole glue call timed); in-window-call makes and writes the module-side window outside timing (a view-mode fill, then the host's .set of the round's bytes) and times the glue call with a live view (registry lookup, transfer, call — no allocation, no copy); in-window-write+call times the whole producer pass (the .set AND the call) a consumer pays per round when its bytes change; crossing-copy and crossing-window run the same pair against a one-cell kernel (head answers element 0), isolating the boundary's own cost from any kernel walk; out-copy answers through an unconfigured twin export (the glue copies out, releases; the host samples after the timed region); out-view hands the zero-copy view (the strided reads and the release ride INSIDE the timing — conservative, the copy arm's reads ride outside). The transfer law in the timed arms: every pass hands the window over (a rich parameter is the callee's from the call on), so each rep makes a fresh window — no pointer is ever re-passed",
  laws: {
    timing:
      "calibrated interleaved min-of-rounds: two warm-up passes per arm, then five rounds with the arms run in rotated order inside each round, and one calibration reading (a fixed JS spin kernel) before the rounds and between them; a between-rounds calibration ratio above the 1.8 burst bar names the round poisoned in the record while its samples still ride the min (a burst only ever inflates a wall)",
    ratioForm:
      "a claim is the ratio of arms measured in the same process and the same rounds, never an absolute wall: a uniformly slowed machine moves both sides alike. Only within-record ratios are claims; every absolute wall is provisional under its load, and the record carries the load average and the calibration ratios beside the numbers",
    exactness:
      "every arm's scalar reading agrees with the arithmetic expectation (n cells of 1.25 summed by the module — exact in f32 at both sizes, every partial under 2^24; the out arms sample strided and their expectation is the sample count times the fill). A divergent reading is a bug — a view over the wrong bytes, a double release — never a rounding story. Live objects read 0 after every size's arms",
  },
  sizes: {},
  notes:
    "the view path's win stated as the measured ratio (copy wall / view wall; below 1.0 means the view paid more): crossing-copy vs crossing-window is the boundary's own cost isolated from any kernel walk — the copy-in allocation and bulk set a plain host array pays per call and a live view does not; in-copy vs in-window-call reads the same against a memory-bound kernel (the walk dominates at a million cells, the crossing is the small residual); in-copy vs in-window-write+call reads the honest consumer loop whose bytes change every round (the write leg is a bulk memcpy into module memory, shared by any feed); out-copy vs out-view reads the copy-out the default answer pays. The transfer makes a consuming kernel's window a one-call window (the fresh-window alloc rides outside the in arms' timing — the steady zero-copy loop is the in-place kernel that returns the region, which the glue tests pin); wasmtime is out of scope by the surface itself — the glue is the V8/host-language face, a wasmtime host would measure its own ABI",
};

for (const size of [1 << 20, 4096]) {
  record.sizes[`n=${size}`] = await takeSize(scratch, size);
  const s = record.sizes[`n=${size}`];
  console.log(
    `n=${size}: in-copy ${s.armsMs["in-copy"]}ms, in-window-call ${s.armsMs["in-window-call"]}ms (copy/view ${s.ratios["in.copyOverWindowCall"]}), in-window-write+call ${s.armsMs["in-window-write+call"]}ms (${s.ratios["in.copyOverWindowWriteCall"]}), crossing ${s.armsMs["crossing-copy"]}ms vs ${s.armsMs["crossing-window"]}ms (copy/view ${s.ratios["crossing.copyOverWindow"]}), out-copy ${s.armsMs["out-copy"]}ms, out-view ${s.armsMs["out-view"]}ms (copy/view ${s.ratios["out.copyOverView"]})`,
  );
}

rmSync(scratch, { recursive: true, force: true });

if (values.out) {
  writeFileSync(values.out, JSON.stringify(record, null, 1) + "\n");
  console.log(`record written: ${values.out}`);
}
