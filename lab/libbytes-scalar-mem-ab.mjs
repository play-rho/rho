#!/usr/bin/env node
/**
 * The byte-storage scalar A/B (lab/results/libbytes-scalar-mem.json) — the
 * measured gate the typed-scalar-loads-over-byte-storage work names: a
 * scalar kernel over byte-stored i32/f32 data TIMES with the same kernel
 * over Array[i32]/Array[f32] within the calibrated noise.
 *
 * Four arms of one kernel pair, differing only in the carrier and the
 * protection each access carries:
 *
 *   1. `bytes` — a `Bytes` whose i32/f32 cells the kernel reads and writes
 *      with the checked typed scalar methods at a byte offset
 *      (`loadI32`/`storeI32`, `loadF32`/`storeF32`), the whole-width bounds
 *      check included;
 *   2. `bytesUnchecked` — the same kernel with the `Unchecked` twins, the
 *      raw one-instruction access;
 *   3. `words` — an `Array[i32]`/`Array[f32]` the kernel reads and writes
 *      with the checked element access (`b[i]`), the element-index bounds
 *      check included;
 *   4. `wordsUnchecked` — the same kernel spelled `getUnchecked`/
 *      `setUnchecked`, the raw one-instruction access.
 *
 * The kernel pair per run: a fixed LCG fill of three buffers (the arm's
 * store path), then `reps` passes of a bulk i64 accumulation over the i32
 * cells and an f32 saxpy (o = y*2 + x, two carrier reads and one carrier
 * write per cell), then the checksums — the i64 sink word and an f64 sum
 * over the saxpy output. Every f32 value in the pipeline is an exact
 * integer and the f64 accumulation widens each f32 exactly, so the
 * checksums are bit-identical across all four arms by construction — a
 * divergence is a bug, not a rounding story.
 *
 * The GATED pair is `bytesUnchecked` over `wordsUnchecked`: the
 * same-protection comparison that isolates the access emission itself. The
 * raw accesses lower to the same one wasm load/store per cell on both
 * carriers (the typed scalar access IS the element access's own
 * instruction over a byte offset), so the expected ratio is 1.0 and the
 * gate is the calibration burst bar (1.8x).
 *
 * The checked pair (`bytes` over `words`) is recorded as context, not
 * gated, and the record names why its ratio sits above 1 by construction:
 * the checked byte-offset access carries the lane-window bounds shape —
 * three sound arms over a signed byte offset (offset-vs-length unsigned,
 * length-vs-width, offset-vs-length-minus-width; the third arm exists
 * because `off + width` wraps in 32-bit arithmetic and the middle arm
 * because `len - width` underflows when the buffer is narrower than the
 * width) — where the checked element access folds to one unsigned arm
 * (a negative index is already huge unsigned, so one compare is exact).
 * Per-cell scalar walks pay the full shape per four bytes. Elision cannot
 * close the gap today: the counting-loop proof bounds bare counters only,
 * and the interval analysis refuses every byte-offset walk shape by design
 * (a stride-4 counter trips the induction wrap-headroom gate; `i * 4` over
 * a byte length does not cancel in the endpoint algebra; `len / 4` leaves
 * an opaque atom). Teaching those shapes to the bounds pass is future
 * work, not this record's claim.
 *
 * Two engines: the V8 harness (in-process, one instance per arm held
 * across every timed call, the counting basis the sibling A/B labs pinned)
 * and wasmtime (`wasmtime run <module.wasm>`, per-arm pass counts sized to
 * clear the spawn overhead, the arm's own two-pass spawn wall subtracted).
 * V8 timing: 3 warm-ups, then min-of-3 interleaved rounds (order rotated
 * per round) with one calibrationReading() between rounds; a calibration
 * ratio past the 1.8x burst bar names the round poisoned in the record,
 * its samples still ride the min. One timed run = one main() call = the
 * fills + the passes + the checksums. Only within-record ratios are
 * claims; every absolute wall is provisional under its load.
 *
 * Usage: pnpm build && node lab/libbytes-scalar-mem-ab.mjs [--rounds 3]
 * [--skip-wasmtime]
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");

const args = parseArgs({
  options: {
    rounds: { type: "string", default: "3" },
    outDir: { type: "string", default: join(REPO, "lab/results") },
    "skip-wasmtime": { type: "boolean", default: false },
  },
});

const ROUNDS = Number(args.values.rounds);
const WARMUPS = 3;
const WASMTIME_ROUNDS = 3;
/** The burst bar: a calibration ratio past it names a misbiased round (the
 * sibling lanes' compile bursts), and that round's verdict counts for
 * nothing — its samples still ride the min. */
const CALIBRATION_BURST_FACTOR = 1.8;

const loadStart = osMod.loadavg();

const compiler = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href
);
const { diskResolver } = await import(
  pathToFileURL(join(REPO, "tools/import-resolver.mjs")).href
);
const { repoDependencyTable } = await import(
  pathToFileURL(join(REPO, "tools/package-catalog.mjs")).href
);
const { calibrationReading } = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/calibration.js")).href
);

// ---------------------------------------------------------- sources --

// The kernel pair, letter-identical across the arms except the carrier
// fragments (`${CI}`/`${CF}` the carrier types, `${ST_I}`/`${LD_I}`/
// `${ST_F}`/`${LD_F}`/`${SAX}` the per-cell access spellings, `${MK}` the
// construction). The i32 buffer is `b`, the f32 buffers `x`/`y`/`o`, the
// checksum sink a Bytes every arm stores the i64 word into.
const KERNEL = [
  "fn fillI32(mut b: ${CI}, n: i32, seed: i32) {",
  "  let mut state = seed;",
  "  let mut i = 0;",
  "  while i < n {",
  "    state = state * 1664525 + 1013904223;",
  "    ${ST_I}",
  "    i += 1;",
  "  }",
  "}",
  "",
  "fn fillF32(mut b: ${CF}, n: i32, seed: i32) {",
  "  let mut state = seed;",
  "  let mut i = 0;",
  "  while i < n {",
  "    state = state * 1664525 + 1013904223;",
  "    let v = (((state >> 16) & 16383) - 8192) as f32;",
  "    ${ST_F}",
  "    i += 1;",
  "  }",
  "}",
  "",
  "fn sumInto(mut sink: Bytes, b: ${CI}, n: i32) {",
  "  let mut total: i64 = 0;",
  "  let mut i = 0;",
  "  while i < n {",
  "    total += ${LD_I} as i64;",
  "    i += 1;",
  "  }",
  "  sink.storeI64(0, total);",
  "}",
  "",
  "fn saxpyInto(mut o: ${CF}, x: ${CF}, y: ${CF}, n: i32) {",
  "  let mut i = 0;",
  "  while i < n {",
  "    ${SAX}",
  "    i += 1;",
  "  }",
  "}",
  "",
  "fn sumF64(b: ${CF}, n: i32) -> f64 {",
  "  let mut total: f64 = 0.0;",
  "  let mut i = 0;",
  "  while i < n {",
  "    total += ${LD_F} as f64;",
  "    i += 1;",
  "  }",
  "  total",
  "}",
  "",
  "fn main() -> i32 {",
  "  let n = ${N};",
  "  ${MK_B}",
  "  ${MK_X}",
  "  ${MK_Y}",
  "  ${MK_O}",
  "  let mut sink = Bytes.new(8, 0);",
  "  fillI32(b, n, 1100);",
  "  fillF32(x, n, 2200);",
  "  fillF32(y, n, 3300);",
  "  let mut r = 0;",
  "  while r < ${REPS} {",
  "    sumInto(sink, b, n);",
  "    saxpyInto(o, x, y, n);",
  "    r += 1;",
  "  }",
  "  println(sink.loadI64(0));",
  "  println(sumF64(o, n));",
  "  0",
  "}",
];

// The four arms: the carrier types, the per-cell access spellings, the
// constructions. The bytes arms address cell i at byte offset `i * 4`; the
// words arms index element `i`. Same cells, same work, each carrier's own
// spelling at its own protection.
const ARMS = {
  bytes: {
    label: "bytes (checked typed scalar loads/stores at a byte offset)",
    gated: false,
    CI: "Bytes",
    CF: "Bytes",
    ST_I: "b.storeI32(i * 4, state);",
    LD_I: "b.loadI32(i * 4)",
    ST_F: "b.storeF32(i * 4, v);",
    LD_F: "b.loadF32(i * 4)",
    SAX: "o.storeF32(i * 4, y.loadF32(i * 4) * 2.0 + x.loadF32(i * 4));",
    MK: "Bytes.new(n * 4, 0)",
  },
  bytesUnchecked: {
    label: "bytesUnchecked (the raw one-instruction access at a byte offset)",
    gated: true,
    CI: "Bytes",
    CF: "Bytes",
    ST_I: "b.storeI32Unchecked(i * 4, state);",
    LD_I: "b.loadI32Unchecked(i * 4)",
    ST_F: "b.storeF32Unchecked(i * 4, v);",
    LD_F: "b.loadF32Unchecked(i * 4)",
    SAX: "o.storeF32Unchecked(i * 4, y.loadF32Unchecked(i * 4) * 2.0 + x.loadF32Unchecked(i * 4));",
    MK: "Bytes.new(n * 4, 0)",
  },
  words: {
    label: "words (checked Array[i32]/Array[f32] element access)",
    gated: false,
    CI: "Array[i32]",
    CF: "Array[f32]",
    ST_I: "b[i] = state;",
    LD_I: "b[i]",
    ST_F: "b[i] = v;",
    LD_F: "b[i]",
    SAX: "o[i] = y[i] * 2.0 + x[i];",
    MK: "Array.new(n, 0)",
  },
  wordsUnchecked: {
    label: "wordsUnchecked (Array getUnchecked/setUnchecked)",
    gated: true,
    CI: "Array[i32]",
    CF: "Array[f32]",
    ST_I: "b.setUnchecked(i, state);",
    LD_I: "b.getUnchecked(i)",
    ST_F: "b.setUnchecked(i, v);",
    LD_F: "b.getUnchecked(i)",
    SAX: "o.setUnchecked(i, y.getUnchecked(i) * 2.0 + x.getUnchecked(i));",
    MK: "Array.new(n, 0)",
  },
};
const ARM_ORDER = ["bytes", "bytesUnchecked", "words", "wordsUnchecked"];
const GATED_PAIR = ["bytesUnchecked", "wordsUnchecked"];

/** One config: the bulk size and the pass counts (V8 and wasmtime; the
 * wasmtime leg compiles the same module at `repsWt` and `repsWtTiny` and
 * divides the spawn-wall difference by the pass-count difference). */
const CONFIGS = [
  {
    name: "scalar-4096",
    reason: "bulk row width: 4096 i32/f32 cells — the accumulator and saxpy at a row width",
    n: 4096,
    reps: 100,
    repsWt: 4000,
    repsWtTiny: 2,
  },
  {
    name: "scalar-65536",
    reason: "bulk buffer: 65536 i32/f32 cells — the same kernel at PNG-scale",
    n: 65536,
    reps: 10,
    repsWt: 400,
    repsWtTiny: 2,
  },
];

// ------------------------------------------------------ machinery --

async function compileDriver(sourceText, name) {
  const project = compiler.compileProject(sourceText, {
    path: `/libbytes-scalar-mem/${name}.rho`,
    scopes: [{ dir: "/libbytes-scalar-mem", dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
  }
  if (!project.result.rcVerify?.ok) throw new Error(`${name}: the RC balance must hold`);
  return project.result.wasm;
}

function sourceFor(config, arm, reps) {
  const a = ARMS[arm];
  const subs = {
    "${CI}": a.CI,
    "${CF}": a.CF,
    "${ST_I}": a.ST_I,
    "${LD_I}": a.LD_I,
    "${ST_F}": a.ST_F,
    "${LD_F}": a.LD_F,
    "${SAX}": a.SAX,
    "${MK_B}": `let mut b: ${a.CI} = ${a.MK};`,
    "${MK_X}": `let mut x: ${a.CF} = ${a.MK};`,
    "${MK_Y}": `let mut y: ${a.CF} = ${a.MK};`,
    "${MK_O}": `let mut o: ${a.CF} = ${a.MK};`,
    "${N}": String(config.n),
    "${REPS}": String(reps),
  };
  let text = KERNEL.join("\n");
  for (const [k, v] of Object.entries(subs)) text = text.split(k).join(v);
  return text;
}

/** One instance PER ARM, held across every timed call (a fresh instance
 * per run measures Liftoff alone). The stdout sink accumulates every
 * main() call's lines; the checksum law compares the whole text. */
async function instantiateArm(wasm) {
  const stdout = { text: "" };
  const instance = await compiler.instantiateRho(wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  const run = () => {
    const t0 = performance.now();
    const rc = Number(instance.exports.main());
    const ms = performance.now() - t0;
    if (rc !== 0) throw new Error(`main() returned ${rc}`);
    return ms;
  };
  return {
    run,
    text: () => stdout.text.trim(),
    liveObjects: () => instance.exports.__rho_live_objects(),
  };
}

function detectWasmtime() {
  const probe = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
  if (probe.error || probe.status !== 0) return null;
  return probe.stdout.trim() ? "wasmtime" : null;
}

function wasmtimeRun(bin, wasmPath) {
  const t0 = performance.now();
  const proc = spawnSync(bin, ["run", wasmPath], { encoding: "utf8", timeout: 120000 });
  const ms = performance.now() - t0;
  if (proc.error) throw new Error(`wasmtime failed to spawn: ${proc.error.message}`);
  if (proc.status !== 0) {
    throw new Error(`wasmtime exited with ${proc.status}: ${proc.stderr.trim().slice(0, 400)}`);
  }
  return { ms, stdout: proc.stdout };
}

// ------------------------------------------------------------ main --

const record = {
  lane: "libbytes-scalar-mem",
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    cpus: osMod.cpus().length,
    cpu: osMod.cpus()[0]?.model ?? "unknown",
  },
  method:
    "lab/libbytes-scalar-mem-ab.mjs — a scalar kernel pair (a bulk i64 accumulation over i32 cells; an f32 saxpy o = y*2 + x, two carrier reads and one carrier write per cell) over byte-stored data (Bytes.loadI32/storeI32/loadF32/storeF32 at a byte offset) against the same kernel over Array[i32]/Array[f32] element access, at 4096 and 65536 cells, in each carrier's checked and Unchecked spelling (four arms; a fixed LCG fill of the three inputs rides every run on the arm's store path; the kernel functions take n as a plain parameter, the shape the counting-loop proof refuses, so the checked words arm keeps its element checks and both checked arms are checked alike). Two engines: the V8 harness (one instance per arm held across every timed call; 3 warm-ups, then min-of-3 interleaved rounds, order rotated per round, one calibrationReading() between rounds, a calibration ratio past the 1.8x burst bar naming the round poisoned in the record while its samples still ride the min) and wasmtime (wasmtime run <module.wasm>, per-arm pass counts sized to clear the spawn overhead, the arm's own two-pass spawn wall subtracted from every wall). One timed run = one main() call = the fills + the passes + the checksums. The checksum law before timing on both engines AND across the engines: every f32 value in the pipeline is an exact integer and the f64 accumulation widens each f32 exactly, so the i64 sink word and the f64 output sum are bit-identical across the arms by construction — a divergence is a bug, not a rounding story. The GATE is the same-protection pair, bytesUnchecked over wordsUnchecked: the raw accesses lower to the same one wasm load/store per cell on both carriers (the typed scalar access IS the element access's own instruction over a byte offset), so the expected ratio is 1.0 inside the calibration burst bar. The checked pair (bytes over words) is recorded as context, not gated: the checked byte-offset access carries the lane-window bounds shape — three sound arms over a signed byte offset (offset-vs-length unsigned, length-vs-width, offset-vs-length-minus-width; the third arm exists because off + width wraps in 32-bit arithmetic and the middle because len - width underflows when the buffer is narrower than the width) — where the checked element access folds to one unsigned arm (a negative index is already huge unsigned, so one compare is exact); per-cell scalar walks pay the full shape per four bytes. Elision cannot close that gap today: the counting-loop proof bounds bare counters only, and the interval analysis refuses every byte-offset walk shape by design (a stride-4 counter trips the induction wrap-headroom gate; i * 4 over a byte length does not cancel in the endpoint algebra; len / 4 leaves an opaque atom). Teaching those shapes to the bounds pass is future work, not this record's claim. Only within-record ratios are claims; every absolute wall is provisional under its load",
  loadAverageAtStart: loadStart.map((x) => Number(x.toFixed(2))),
  arms: Object.fromEntries(ARM_ORDER.map((a) => [a, ARMS[a].label])),
  v8: { configs: {} },
  wasmtime: { configs: {} },
  gates: {},
};

const wasmtimeBin = args.values["skip-wasmtime"] ? null : detectWasmtime();

for (const config of CONFIGS) {
  process.stdout.write(`config ${config.name} (n=${config.n})\n`);
  const entry = { reason: config.reason, n: config.n, reps: config.reps, arms: {} };

  // ---- the V8 leg ----
  {
    const instances = {};
    for (const arm of ARM_ORDER) {
      const wasm = await compileDriver(sourceFor(config, arm, config.reps), `${config.name}-${arm}`);
      const inst = await instantiateArm(wasm);
      inst.run();
      if (inst.liveObjects() !== 0) {
        throw new Error(`${config.name}/${arm}: leaks (${inst.liveObjects()} live objects after main)`);
      }
      instances[arm] = inst;
    }
    const texts = ARM_ORDER.map((a) => instances[a].text());
    if (!texts.every((t) => t === texts[0])) {
      throw new Error(`${config.name} (V8): the arms' checksums disagree — ${JSON.stringify(texts)}`);
    }
    entry.checksum = texts[0].split("\n");
    for (const arm of ARM_ORDER) {
      for (let i = 0; i < WARMUPS; i++) instances[arm].run();
    }
    const mins = Object.fromEntries(ARM_ORDER.map((a) => [a, Infinity]));
    const rounds = [];
    const calibrationRatios = [];
    let attempts = 0;
    let healthy = 0;
    while (healthy < ROUNDS && attempts < ROUNDS * 3) {
      attempts += 1;
      const rot = attempts % ARM_ORDER.length;
      const rotated = [...ARM_ORDER.slice(rot), ...ARM_ORDER.slice(0, rot)];
      const cal = calibrationReading();
      const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
      calibrationRatios.push({ round: attempts, ratio: Number(cal.ratio.toFixed(3)), poisoned });
      const samples = {};
      for (const arm of rotated) {
        const ms = instances[arm].run();
        samples[arm] = ms;
        mins[arm] = Math.min(mins[arm], ms);
      }
      rounds.push({
        round: attempts,
        poisoned,
        samples: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, Number(v.toFixed(3))])),
      });
      if (!poisoned) healthy += 1;
    }
    for (const arm of ARM_ORDER) {
      entry.arms[arm] = { minMs: Number(mins[arm].toFixed(3)) };
    }
    const gatedRatio = mins[GATED_PAIR[0]] / mins[GATED_PAIR[1]];
    const checkedRatio = mins.bytes / mins.words;
    entry.v8 = {
      rounds,
      calibrationRatios,
      poisonedRounds: rounds.filter((r) => r.poisoned).length,
      gatedBytesOverWords: Number(gatedRatio.toFixed(4)),
      checkedBytesOverWords: Number(checkedRatio.toFixed(4)),
      checkedContext:
        "the checked pair rides its carriers' own protections: the byte-offset check is the lane-window three-arm shape, the element check one unsigned arm — see the method text",
    };
    process.stdout.write(
      `  v8: gated (unchecked) bytes ${mins.bytesUnchecked.toFixed(2)}ms words ${mins.wordsUnchecked.toFixed(2)}ms ratio ${gatedRatio.toFixed(4)}; checked bytes ${mins.bytes.toFixed(2)}ms words ${mins.words.toFixed(2)}ms ratio ${checkedRatio.toFixed(4)}\n`,
    );
  }

  // ---- the wasmtime leg ----
  if (wasmtimeBin === null) {
    entry.wasmtime = { skipped: "no wasmtime on PATH" };
    process.stdout.write("  wasmtime: skipped (no wasmtime on PATH)\n");
  } else {
    const dir = mkdtempSync(join(tmpdir(), "libbytes-wt-"));
    try {
      const files = {};
      const tinyFiles = {};
      for (const arm of ARM_ORDER) {
        const wasm = await compileDriver(sourceFor(config, arm, config.repsWt), `${config.name}-wt-${arm}`);
        const p = join(dir, `${arm}.wasm`);
        writeFileSync(p, Buffer.from(wasm));
        files[arm] = p;
        const tiny = await compileDriver(sourceFor(config, arm, config.repsWtTiny), `${config.name}-wt-${arm}-tiny`);
        const tp = join(dir, `${arm}-tiny.wasm`);
        writeFileSync(tp, Buffer.from(tiny));
        tinyFiles[arm] = tp;
      }
      const outputs = {};
      for (const [name, p] of Object.entries(files)) {
        outputs[name] = wasmtimeRun(wasmtimeBin, p).stdout.trim();
      }
      if (!ARM_ORDER.every((a) => outputs[a] === outputs[ARM_ORDER[0]])) {
        throw new Error(`${config.name} (wasmtime): the arms' checksums disagree — ${JSON.stringify(outputs)}`);
      }
      if (outputs[ARM_ORDER[0]] !== entry.checksum.join("\n")) {
        throw new Error(
          `${config.name}: the engines' checksums disagree — V8 ${JSON.stringify(entry.checksum)} vs wasmtime ${JSON.stringify(outputs[ARM_ORDER[0]])}`,
        );
      }
      const mins = Object.fromEntries(ARM_ORDER.map((a) => [a, Infinity]));
      const tinyMs = Object.fromEntries(ARM_ORDER.map((a) => [a, Infinity]));
      const takeTiny = () => {
        for (const arm of ARM_ORDER) {
          let m = Infinity;
          for (let i = 0; i < 3; i++) m = Math.min(m, wasmtimeRun(wasmtimeBin, tinyFiles[arm]).ms);
          tinyMs[arm] = Math.min(tinyMs[arm], m);
        }
      };
      takeTiny();
      const rounds = [];
      const calibrationRatios = [];
      let attempts = 0;
      let healthy = 0;
      while (healthy < WASMTIME_ROUNDS && attempts < WASMTIME_ROUNDS * 3) {
        attempts += 1;
        const rot = attempts % ARM_ORDER.length;
        const rotated = [...ARM_ORDER.slice(rot), ...ARM_ORDER.slice(0, rot)];
        const cal = calibrationReading();
        const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
        calibrationRatios.push({ round: attempts, ratio: Number(cal.ratio.toFixed(3)), poisoned });
        const samples = {};
        for (const arm of rotated) {
          const { ms } = wasmtimeRun(wasmtimeBin, files[arm]);
          samples[arm] = ms;
          mins[arm] = Math.min(mins[arm], ms);
        }
        rounds.push({
          round: attempts,
          poisoned,
          samples: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, Number(v.toFixed(1))])),
        });
        if (!poisoned) healthy += 1;
      }
      takeTiny();
      // Per-pass work: the min wall over `repsWt` passes minus the same
      // module's own two-pass wall, over the pass-count difference.
      const perPass = {};
      for (const arm of ARM_ORDER) {
        perPass[arm] = (mins[arm] - tinyMs[arm]) / (config.repsWt - config.repsWtTiny);
        entry.arms[arm].wasmtimePerPassMs = Number(perPass[arm].toFixed(4));
      }
      const gatedRatio = perPass[GATED_PAIR[0]] / perPass[GATED_PAIR[1]];
      const checkedRatio = perPass.bytes / perPass.words;
      entry.wasmtime = {
        wallMs: Object.fromEntries(ARM_ORDER.map((a) => [a, Number(mins[a].toFixed(1))])),
        tinyWallMs: Object.fromEntries(ARM_ORDER.map((a) => [a, Number(tinyMs[a].toFixed(1))])),
        rounds,
        calibrationRatios,
        poisonedRounds: rounds.filter((r) => r.poisoned).length,
        gatedBytesOverWords: Number(gatedRatio.toFixed(4)),
        checkedBytesOverWords: Number(checkedRatio.toFixed(4)),
      };
      process.stdout.write(
        `  wasmtime: gated (unchecked) per-pass bytes ${perPass.bytesUnchecked.toFixed(4)}ms words ${perPass.wordsUnchecked.toFixed(4)}ms ratio ${gatedRatio.toFixed(4)}; checked ratio ${checkedRatio.toFixed(4)}\n`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  record.v8.configs[config.name] = entry;
  record.wasmtime.configs[config.name] = entry.wasmtime;
}

// ---- the gates: the same-protection (unchecked) pair, both engines ----
const verdicts = [];
for (const engine of ["v8", "wasmtime"]) {
  for (const [name, c] of Object.entries(record[engine].configs)) {
    if (c?.gatedBytesOverWords !== undefined) {
      verdicts.push({
        engine,
        config: name,
        pair: "bytesUnchecked/wordsUnchecked",
        ratio: c.gatedBytesOverWords,
        within: c.gatedBytesOverWords >= 1 / CALIBRATION_BURST_FACTOR && c.gatedBytesOverWords <= CALIBRATION_BURST_FACTOR,
      });
    }
  }
}
record.gates.burstBar = CALIBRATION_BURST_FACTOR;
record.gates.verdicts = verdicts;
record.gates.allWithin = verdicts.every((v) => v.within);
record.gates.wasmtimeRan = wasmtimeBin !== null;

const outPath = join(args.values.outDir, "libbytes-scalar-mem.json");
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`wrote ${outPath}`);
console.log(
  `gate: ${record.gates.allWithin ? "the same-protection (unchecked) bytes/words ratio within the calibrated noise at every config" : "RATIOS OUTSIDE THE BAR — see the record"}`,
);
if (!record.gates.allWithin) process.exitCode = 1;
