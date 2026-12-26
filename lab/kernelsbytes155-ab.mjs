#!/usr/bin/env node
/**
 * The kernels-bytes A/B (lab/results/kernelsbytes155.json) — the
 * kernelsbytes155 lane's measured gate: @rho-libs/kernels' byte-string
 * window kernels (kernels/bytes) against the two arms the law names:
 *
 *   1. kernels' own SIMD-off baseline (the same call compiled under
 *      `features: []`, which runs the `#[cfg(not(simd))]` scalar arm) —
 *      the declared-minimum-speedup gate;
 *   2. the plain naive byte loop (in-driver, the no-library alternative a
 *      consumer could hand-roll, the spelling the vectorizer is free to
 *      widen) — the parity-or-better gate.
 *
 * Every op the package ships rides a config: fillInto, copyInto (from a
 * window of a seeded row, the defilter's shape), addInto (the SWAR
 * mod-256 walk, the PNG Up filter), packInto (the saturating narrow),
 * deinterleave3Into / interleave3Into (the RGB plane pair) — at bulk row
 * widths (4096), PNG-scale rows (65535), group-edge tails (63, 4095) and
 * remainder pixel counts (47, 100).
 *
 * Two engines: the V8 harness (in-process, one instance per arm held
 * across every timed call, the counting basis lab/kernelsgemm155-ab.mjs
 * pinned) and wasmtime (`wasmtime run <module.wasm>`, per-arm pass counts
 * sized to clear the spawn overhead, the arm's own two-pass spawn wall
 * subtracted). V8 timing: 3 warm-ups, then min-of-3 interleaved rounds
 * (order rotated per round) with one calibrationReading() between rounds;
 * a calibration ratio past the 1.8x burst bar names the round poisoned in
 * the record, its samples still ride the min. The checksum law runs
 * before timing on both engines: byte-identical stdout lines across every
 * arm AND both builds (byte lanes carry no rounding — the SWAR add is the
 * scalar add's own mod-256 arithmetic — so a divergence is a bug, not a
 * rounding story). Only within-record ratios are claims; every absolute
 * wall is provisional under its load. Usage: pnpm build && node
 * lab/kernelsbytes155-ab.mjs [--rounds 3] [--skip-wasmtime]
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
    // The chunk filter for a loaded-machine foreground run: comma-separated
    // config-name substrings; a filtered run's record names the filter so a
    // merge keeps the provenance honest.
    only: { type: "string" },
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

const OFF_BUILD = { features: [] };

// ---------------------------------------------------------- sources --

// The scaffolding every side of a config shares: the fixed input fill and
// the checksum-of-a-per-pass-cell shape (so the wasmtime leg's per-arm
// pass counts still answer byte-identical lines). Only the hot walk (and
// the import head) differs per side. HEAD ends inside main().
const HEAD = [
  "${importLine}",
  "",
  "fn fillLcg(mut b: Bytes, n: i32, seed: i32) {",
  "  let mut state = seed;",
  "  for i in 0..n {",
  "    state = state * 1664525 + 1013904223;",
  "    b[i] = state >> 8 & 255;",
  "  }",
  "}",
  "",
  "fn fillLcgI32(mut a: Array[i32], n: i32, seed: i32) {",
  "  let mut state = seed;",
  "  for i in 0..n {",
  "    state = state * 1664525 + 1013904223;",
  "    a[i] = (state >> 12 & 511) - 256;",
  "  }",
  "}",
  "",
  "fn main() -> i32 {",
];

// The per-op fixture + call + checksum, one block per op. `${n}` is the
// byte length (or the pixel count for the plane pair); the checksum reads
// a per-pass cell so the pass counts stay honest on both engines.
const OPS = {
  fill: {
    bytesCall: [
      "  let n = ${n};",
      "  let mut dst: Bytes = Bytes.new(n, 0byte);",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    bytes.fillInto(dst, 90);",
      "    r += 1;",
      "  }",
      '  println("${dst[r - 1 & n - 1]}");',
    ],
    naiveWalk: [
      "fn naiveFill(mut dst: Bytes, n: i32, v: i32) {",
      "  let mut i = 0;",
      "  while i < n {",
      "    dst[i] = v;",
      "    i += 1;",
      "  }",
      "}",
    ],
    naiveCall: [
      "  let n = ${n};",
      "  let mut dst: Bytes = Bytes.new(n, 0byte);",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    naiveFill(dst, n, 90);",
      "    r += 1;",
      "  }",
      '  println("${dst[r - 1 & n - 1]}");',
    ],
  },
  copy: {
    bytesCall: [
      "  let n = ${n};",
      "  let mut src: Bytes = Bytes.new(n, 0byte);",
      "  fillLcg(src, n, 1100);",
      "  let win = src[0..n];",
      "  let mut dst: Bytes = Bytes.new(n, 0byte);",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    match bytes.copyInto(dst, win) {",
      "      Ok(_) => {},",
      "      Err(_) => return 1,",
      "    }",
      "    r += 1;",
      "  }",
      '  println("${dst[r - 1 & n - 1]}");',
    ],
    naiveWalk: [
      "fn naiveCopy(mut dst: Bytes, src: Bytes, n: i32) {",
      "  let mut i = 0;",
      "  while i < n {",
      "    dst[i] = src[i];",
      "    i += 1;",
      "  }",
      "}",
    ],
    naiveCall: [
      "  let n = ${n};",
      "  let mut src: Bytes = Bytes.new(n, 0byte);",
      "  fillLcg(src, n, 1100);",
      "  let mut dst: Bytes = Bytes.new(n, 0byte);",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    naiveCopy(dst, src, n);",
      "    r += 1;",
      "  }",
      '  println("${dst[r - 1 & n - 1]}");',
    ],
  },
  add: {
    bytesCall: [
      "  let n = ${n};",
      "  let mut cur: Bytes = Bytes.new(n, 0byte);",
      "  fillLcg(cur, n, 1200);",
      "  let prev: Bytes = Bytes.new(n, 130byte);",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    match bytes.addInto(cur, prev) {",
      "      Ok(_) => {},",
      "      Err(_) => return 1,",
      "    }",
      "    r += 1;",
      "  }",
      '  println("${cur[r - 1 & n - 1]}");',
    ],
    naiveWalk: [
      "fn naiveAdd(mut cur: Bytes, prev: Bytes, n: i32) {",
      "  let mut i = 0;",
      "  while i < n {",
      "    cur[i] = cur[i] + prev[i];",
      "    i += 1;",
      "  }",
      "}",
    ],
    naiveCall: [
      "  let n = ${n};",
      "  let mut cur: Bytes = Bytes.new(n, 0byte);",
      "  fillLcg(cur, n, 1200);",
      "  let prev: Bytes = Bytes.new(n, 130byte);",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    naiveAdd(cur, prev, n);",
      "    r += 1;",
      "  }",
      '  println("${cur[r - 1 & n - 1]}");',
    ],
  },
  pack: {
    bytesCall: [
      "  let n = ${n};",
      "  let mut vals: Array[i32] = Array.new(n, 0);",
      "  fillLcgI32(vals, n, 1300);",
      "  let mut dst: Bytes = Bytes.new(n, 0byte);",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    match bytes.packInto(dst, vals) {",
      "      Ok(_) => {},",
      "      Err(_) => return 1,",
      "    }",
      "    r += 1;",
      "  }",
      '  println("${dst[r - 1 & n - 1]}");',
    ],
    naiveWalk: [
      "fn naivePack(mut dst: Bytes, src: Array[i32], n: i32) {",
      "  let mut i = 0;",
      "  while i < n {",
      "    let v = src[i];",
      "    dst[i] = if v < 0 {",
      "      0",
      "    } else if v > 255 {",
      "      255",
      "    } else {",
      "      v",
      "    };",
      "    i += 1;",
      "  }",
      "}",
    ],
    naiveCall: [
      "  let n = ${n};",
      "  let mut vals: Array[i32] = Array.new(n, 0);",
      "  fillLcgI32(vals, n, 1300);",
      "  let mut dst: Bytes = Bytes.new(n, 0byte);",
      "  let mut r = 0;",
      "  while r < ${reps} {",
      "    naivePack(dst, vals, n);",
      "    r += 1;",
      "  }",
      '  println("${dst[r - 1 & n - 1]}");',
    ],
  },
  deinterleave: {
    bytesCall: [
      "  let px = ${n};",
      "  let src: Bytes = Bytes.new(px * 3, 0byte);",
      "  fillLcg(src, px * 3, 1400);",
      "  let r: Bytes = Bytes.new(px, 0byte);",
      "  let g: Bytes = Bytes.new(px, 0byte);",
      "  let b: Bytes = Bytes.new(px, 0byte);",
      "  let mut rr = 0;",
      "  while rr < ${reps} {",
      "    match bytes.deinterleave3Into(r, g, b, src, px) {",
      "      Ok(_) => {},",
      "      Err(_) => return 1,",
      "    }",
      "    rr += 1;",
      "  }",
      '  println("${r[rr - 1 & px - 1] + g[rr - 1 & px - 1]}");',
    ],
    naiveWalk: [
      "fn naiveDeinterleave(mut r: Bytes, mut g: Bytes, mut b: Bytes, src: Bytes, px: i32) {",
      "  let mut q = 0;",
      "  while q < px {",
      "    r[q] = src[q * 3];",
      "    g[q] = src[q * 3 + 1];",
      "    b[q] = src[q * 3 + 2];",
      "    q += 1;",
      "  }",
      "}",
    ],
    naiveCall: [
      "  let px = ${n};",
      "  let src: Bytes = Bytes.new(px * 3, 0byte);",
      "  fillLcg(src, px * 3, 1400);",
      "  let r: Bytes = Bytes.new(px, 0byte);",
      "  let g: Bytes = Bytes.new(px, 0byte);",
      "  let b: Bytes = Bytes.new(px, 0byte);",
      "  let mut rr = 0;",
      "  while rr < ${reps} {",
      "    naiveDeinterleave(r, g, b, src, px);",
      "    rr += 1;",
      "  }",
      '  println("${r[rr - 1 & px - 1] + g[rr - 1 & px - 1]}");',
    ],
  },
  interleave: {
    bytesCall: [
      "  let px = ${n};",
      "  let r: Bytes = Bytes.new(px, 0byte);",
      "  let g: Bytes = Bytes.new(px, 0byte);",
      "  let b: Bytes = Bytes.new(px, 0byte);",
      "  fillLcg(r, px, 1500);",
      "  fillLcg(g, px, 1600);",
      "  fillLcg(b, px, 1700);",
      "  let mut dst: Bytes = Bytes.new(px * 3, 0byte);",
      "  let mut rr = 0;",
      "  while rr < ${reps} {",
      "    match bytes.interleave3Into(dst, r, g, b, px) {",
      "      Ok(_) => {},",
      "      Err(_) => return 1,",
      "    }",
      "    rr += 1;",
      "  }",
      '  println("${dst[(rr - 1 & px - 1) * 3 + 1]}");',
    ],
    naiveWalk: [
      "fn naiveInterleave(mut dst: Bytes, r: Bytes, g: Bytes, b: Bytes, px: i32) {",
      "  let mut q = 0;",
      "  while q < px {",
      "    dst[q * 3] = r[q];",
      "    dst[q * 3 + 1] = g[q];",
      "    dst[q * 3 + 2] = b[q];",
      "    q += 1;",
      "  }",
      "}",
    ],
    naiveCall: [
      "  let px = ${n};",
      "  let r: Bytes = Bytes.new(px, 0byte);",
      "  let g: Bytes = Bytes.new(px, 0byte);",
      "  let b: Bytes = Bytes.new(px, 0byte);",
      "  fillLcg(r, px, 1500);",
      "  fillLcg(g, px, 1600);",
      "  fillLcg(b, px, 1700);",
      "  let mut dst: Bytes = Bytes.new(px * 3, 0byte);",
      "  let mut rr = 0;",
      "  while rr < ${reps} {",
      "    naiveInterleave(dst, r, g, b, px);",
      "    rr += 1;",
      "  }",
      '  println("${dst[(rr - 1 & px - 1) * 3 + 1]}");',
    ],
  },
};

const CONFIGS = [
  {
    name: "bytes155-fill-4096",
    reason: "bulk row fill: 4096 bytes — the I8x16 splat walk at a row width",
    op: "fill",
    n: 4096,
    reps: 4000,
    repsWt: { bytes: 20000, naive: 20000 },
  },
  {
    name: "bytes155-add-4096",
    reason: "the PNG defilter's row width class: the SWAR byte add at 4096 bytes",
    op: "add",
    n: 4096,
    reps: 3000,
    repsWt: { bytes: 20000, naive: 20000 },
  },
  {
    name: "bytes155-add-65535",
    reason: "PNG-scale row with a 15-byte tail (65535 % 16): the walk plus its scalar remainder",
    op: "add",
    n: 65535,
    reps: 300,
    repsWt: { bytes: 1200, naive: 1200 },
  },
  {
    name: "bytes155-add-63",
    reason: "sub-group tail: 63 bytes — three groups and the scalar remainder, the small-row law",
    op: "add",
    n: 63,
    reps: 40000,
    repsWt: { bytes: 60000, naive: 60000 },
  },
  {
    name: "bytes155-copy-4096",
    reason: "the defilter's row copy at 4096 bytes: window loads to window stores",
    op: "copy",
    n: 4096,
    reps: 4000,
    repsWt: { bytes: 20000, naive: 20000 },
  },
  {
    name: "bytes155-copy-4095",
    reason: "the row copy one byte under a full group set: 4095 % 16 rides the scalar tail",
    op: "copy",
    n: 4095,
    reps: 4000,
    repsWt: { bytes: 20000, naive: 20000 },
  },
  {
    name: "bytes155-pack-4096",
    reason: "the saturating pack at 4096 cells: two-stage narrow to one 16-byte store",
    op: "pack",
    n: 4096,
    reps: 3000,
    repsWt: { bytes: 15000, naive: 15000 },
  },
  {
    name: "bytes155-pack-4095",
    reason: "the pack with a 15-cell scalar tail",
    op: "pack",
    n: 4095,
    reps: 3000,
    repsWt: { bytes: 15000, naive: 15000 },
  },
  {
    name: "bytes155-deinterleave-4096px",
    reason: "the RGB plane split at a 4096-pixel row: three loads, nine shuffles, three stores per sixteen pixels",
    op: "deinterleave",
    n: 4096,
    reps: 600,
    repsWt: { bytes: 3000, naive: 3000 },
  },
  {
    name: "bytes155-deinterleave-47px",
    reason: "the plane split at a remainder row: two groups and a 15-pixel scalar tail",
    op: "deinterleave",
    n: 47,
    reps: 40000,
    repsWt: { bytes: 60000, naive: 60000 },
  },
  {
    name: "bytes155-interleave-4096px",
    reason: "the plane join at a 4096-pixel row: the split inverted",
    op: "interleave",
    n: 4096,
    reps: 600,
    repsWt: { bytes: 3000, naive: 3000 },
  },
  {
    name: "bytes155-interleave-100px",
    reason: "the plane join at a remainder row: six groups and a 4-pixel scalar tail",
    op: "interleave",
    n: 100,
    reps: 30000,
    repsWt: { bytes: 60000, naive: 60000 },
  },
];

function fill(s, vars) {
  let out = s;
  for (const [k, v] of Object.entries(vars)) out = out.replaceAll("${" + k + "}", String(v));
  return out;
}

function fillLines(lines, vars) {
  return lines.map((l) => fill(l, vars));
}

/** The per-side source text: HEAD + the side's fixture/call + main's
 * close + the naive walk definitions (naive side only). */
function sourceFor(config, side, reps) {
  const op = OPS[config.op];
  const vars = { n: config.n, reps };
  if (side === "naive") {
    return [
      ...fillLines(HEAD, { importLine: "// (no import — the naive walk is plain scalar source)" }),
      ...fillLines(op.naiveCall, vars),
      "  0",
      "}",
      "",
      ...op.naiveWalk,
      "",
    ];
  }
  return [
    ...fillLines(HEAD, { importLine: 'import "kernels/bytes";' }),
    ...fillLines(op.bytesCall, vars),
    "  0",
    "}",
    "",
  ];
}

async function compileDriver(lines, name, build) {
  const source = lines.join("\n");
  const project = compiler.compileProject(source, {
    path: `/kernelsbytes155/${name}.rho`,
    scopes: [{ dir: "/kernelsbytes155", dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
    ...(build !== undefined ? { build } : {}),
  });
  if (!project.result.ok) {
    throw new Error(
      `${name} failed to compile: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
  }
  return project.result.wasm;
}

/** One instance PER ARM, held across every timed call (a fresh instance per
 * run measures Liftoff alone). The stdout sink accumulates every main()
 * call's line; the checksum law reads the LAST line. */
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
    lastLine: () => stdout.text.trim().split("\n").pop() ?? "",
    liveObjects: () => instance.exports.__rho_live_objects(),
  };
}

// -------------------------------------------------------- V8 leg --

async function runV8Leg(config) {
  const sides = ["bytes", "naive"];
  const arms = {};
  for (const side of sides) {
    arms[`${side}/on`] = await instantiateArm(
      await compileDriver(sourceFor(config, side, config.reps), `${config.name}-${side}-on`),
    );
    if (side === "bytes") {
      arms[`${side}/off`] = await instantiateArm(
        await compileDriver(
          sourceFor(config, side, config.reps),
          `${config.name}-${side}-off`,
          OFF_BUILD,
        ),
      );
    }
  }

  // The laws first: every arm prints the byte-identical checksum line and
  // leaks nothing — across sides AND builds.
  const outputs = {};
  for (const [name, a] of Object.entries(arms)) {
    a.run();
    outputs[name] = a.lastLine();
    const live = a.liveObjects();
    if (live !== 0) throw new Error(`${config.name}/${name}: ${live} live objects after the run`);
  }
  const outs = Object.values(outputs);
  if (!outs.every((o) => o === outs[0])) {
    throw new Error(
      `${config.name}: the arms disagree — ${JSON.stringify(outputs)} (a divergence is a bug, not a rounding story)`,
    );
  }

  for (const a of Object.values(arms)) {
    for (let w = 0; w < WARMUPS; w++) a.run();
  }
  const names = Object.keys(arms);
  const mins = {};
  for (const n of names) mins[n] = Infinity;
  const rounds = [];
  const calibrationRatios = [];
  let attempts = 0;
  let healthy = 0;
  while (healthy < ROUNDS && attempts < ROUNDS * 4) {
    attempts += 1;
    const rot = attempts % names.length;
    const rotated = [...names.slice(rot), ...names.slice(0, rot)];
    const cal = calibrationReading();
    const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
    calibrationRatios.push({
      ratio: Number(cal.ratio.toFixed(3)),
      verdict: poisoned ? "poisoned" : "healthy",
      counted: !poisoned,
    });
    const ms = {};
    for (const n of rotated) ms[n] = arms[n].run();
    healthy += poisoned ? 0 : 1;
    for (const n of names) mins[n] = Math.min(mins[n], ms[n]);
    rounds.push({ ms, cal: Number(cal.ratio.toFixed(3)), counted: !poisoned });
  }
  if (healthy < ROUNDS) {
    console.warn(
      `${config.name}: only ${healthy} of ${ROUNDS} wanted rounds read a healthy calibration in ${attempts} attempts — every round's samples still ride the min, and the per-round calibrations beside them name the load`,
    );
  }
  return { checksum: outs[0], mins, rounds, calibrationRatios, healthyRounds: healthy, attempts };
}

// -------------------------------------------------- wasmtime leg --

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

async function runWasmtimeLeg(bin, config) {
  const sides = ["bytes", "naive"];
  // Per-arm pass counts: each arm's work is sized to clear the spawn
  // overhead; the checksum is a per-pass value so the arms still answer
  // byte-identical lines.
  const dir = mkdtempSync(join(tmpdir(), "bytes155-wt-"));
  try {
    const files = {};
    const tinyFiles = {};
    for (const side of sides) {
      for (const build of ["on", "off"]) {
        if (side === "naive" && build === "off") continue;
        const wasm = await compileDriver(
          sourceFor(config, side, config.repsWt[side]),
          `${config.name}-wt-${side}-${build}`,
          build === "off" ? OFF_BUILD : undefined,
        );
        const p = join(dir, `${side}-${build}.wasm`);
        writeFileSync(p, wasm);
        files[`${side}/${build}`] = p;
        // The same arm at two passes: its spawn wall is that module's own
        // compile+startup cost. The per-arm work number is
        // wall(reps) - wall(reps=2), same module, same compile.
        const tiny = await compileDriver(
          sourceFor(config, side, 2),
          `${config.name}-wt-${side}-${build}-tiny`,
          build === "off" ? OFF_BUILD : undefined,
        );
        const tp = join(dir, `${side}-${build}-tiny.wasm`);
        writeFileSync(tp, tiny);
        tinyFiles[`${side}/${build}`] = tp;
      }
    }
    // The checksum law before timing: byte-identical stdout across every
    // arm and build.
    const outputs = {};
    for (const [name, p] of Object.entries(files)) {
      const { stdout } = wasmtimeRun(bin, p);
      outputs[name] = stdout.trim().split("\n").pop() ?? "";
    }
    const outs = Object.values(outputs);
    if (!outs.every((o) => o === outs[0])) {
      throw new Error(
        `${config.name} (wasmtime): the arms disagree — ${JSON.stringify(outputs)}`,
      );
    }
    // Per-arm spawn overhead: the min of three tiny (two-pass) walls,
    // taken BEFORE and again AFTER the timed rounds — a load burst can
    // only inflate a spawn wall, so the min over both windows is the
    // honest floor for the subtraction.
    let overheadEmptyMs = Infinity;
    const names = Object.keys(files);
    const rounds = [];
    const calibrationRatios = [];
    let attempts = 0;
    let healthy = 0;
    const minMs = {};
    for (const n of names) minMs[n] = Infinity;
    const tinyMs = {};
    for (const n of Object.keys(tinyFiles)) tinyMs[n] = Infinity;
    const takeTiny = () => {
      for (const [name, p] of Object.entries(tinyFiles)) {
        let m = Infinity;
        for (let i = 0; i < 3; i++) m = Math.min(m, wasmtimeRun(bin, p).ms);
        tinyMs[name] = Math.min(tinyMs[name], m);
      }
    };
    takeTiny();
    while (healthy < WASMTIME_ROUNDS && attempts < WASMTIME_ROUNDS * 3) {
      attempts += 1;
      const rot = attempts % names.length;
      const rotated = [...names.slice(rot), ...names.slice(0, rot)];
      const cal = calibrationReading();
      const poisoned = cal.ratio > CALIBRATION_BURST_FACTOR;
      calibrationRatios.push({
        ratio: Number(cal.ratio.toFixed(3)),
        verdict: poisoned ? "poisoned" : "healthy",
        counted: !poisoned,
      });
      const ms = {};
      for (const n of rotated) {
        ms[n] = wasmtimeRun(bin, files[n]).ms;
      }
      healthy += poisoned ? 0 : 1;
      for (const n of names) minMs[n] = Math.min(minMs[n], ms[n]);
      rounds.push({ ms, cal: Number(cal.ratio.toFixed(3)), counted: !poisoned });
    }
    takeTiny();
    return {
      checksum: outs[0],
      overheadPerArmMs: Object.fromEntries(
        Object.entries(tinyMs).map(([k, v]) => [k, Number(v.toFixed(2))]),
      ),
      minMs: Object.fromEntries(names.map((n) => [n, Number(minMs[n].toFixed(2))])),
      workMs: Object.fromEntries(
        names.map((n) => [
          n,
          Number(Math.max(minMs[n] - tinyMs[n], 0).toFixed(3)),
        ]),
      ),
      // The wasmtime legs run per-arm pass counts (sized to clear the spawn
      // overhead), so the comparable number is the per-pass wall — the
      // ratios below are computed from these.
      perPassUs: Object.fromEntries(
        names.map((n) => {
          const reps = config.repsWt[n.split("/")[0]];
          return [n, Number(((Math.max(minMs[n] - tinyMs[n], 0) * 1000) / reps).toFixed(3))];
        }),
      ),
      rounds,
      calibrationRatios,
      healthyRounds: healthy,
      attempts,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------ main --

const record = {
  lane: "kernelsbytes155",
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    cpus: osMod.cpus().length,
    cpu: osMod.cpus()[0]?.model ?? "unknown",
  },
  method:
    "lab/kernelsbytes155-ab.mjs — @rho-libs/kernels' byte-string window kernels (kernels/bytes: fillInto, copyInto, addInto, packInto, deinterleave3Into, interleave3Into under the default build) against two arms: the same call compiled under features: [] (which runs the #[cfg(not(simd))] scalar arm — the declared-minimum gate) and the plain naive byte loop spelled in-driver (the no-library alternative — the parity-or-better gate). Two engines: the V8 harness (one instance per arm held across every timed call; 3 warm-ups, then min-of-3 interleaved rounds, order rotated per round, one calibrationReading() between rounds, a calibration ratio past the 1.8x burst bar naming the round poisoned in the record while its samples still ride the min) and wasmtime (wasmtime run <module.wasm>, per-arm pass counts sized to clear the spawn overhead, the arm's own two-pass spawn wall subtracted from every wall, the same interleaved-rounds-and-calibration counting). One timed run = one main() call = the fixed fill + the passes + one checksum line; the checksum reads a per-pass cell so the wasmtime leg's per-arm pass counts answer identical lines. Laws before timing on both engines: byte-identical checksum lines across every arm AND both builds (byte lanes carry no rounding — the SWAR add is the scalar add's own mod-256 arithmetic — so a divergence is a bug, not a rounding story). Only within-record ratios are claims, every absolute wall is provisional under its load",
  loadAverageAtStart: loadStart.map((v) => v.toFixed(2)).join(" "),
  loadCaveat:
    "the interleaved min-of-rounds ratios are the reading, never the absolute walls, and each config carries its per-round calibration ratios beside the numbers",
  kernelDesign: {
    walks:
      "fill: I8x16 splat stores; copy: I8x16 window moves; add: the SWAR I32x4 byte add ((a & 0x7f7f7f7f) + (b & 0x7f7f7f7f)) ^ ((a ^ b) & 0x80808080) — no carry crosses a byte boundary, the xor restores each result byte's top bit; pack: four I32x4 loads, the two-stage unsigned-saturating narrow, one I8x16 store; the plane pair: three I8x16 loads, nine shuffles, three stores per sixteen pixels (the splice/weave law on the helpers' comment)",
    exactness:
      "byte lanes carry no rounding: every arm writes the same byte per position (the scalar twin's byte write keeps the low eight bits — the same mod-256 law the SWAR form carries; the pack's lane narrow clamps exactly the branch-clamp the scalar twin spells), so both arms answer identical bytes by construction",
    tails:
      "the scalar loop walks the last n % 16 bytes (or pixels % 16) of every accelerated walk, and it IS the whole walk when the build omits simd",
    source: "packages/rho-libs/kernels/src/bytes.rho (the core-arm comment and the splice3/weave3 comments carry the lane arithmetic)",
  },
  gates: {
    parityOrBetterVsNaive:
      "the bytes/on over naive/on ratios (V8 min walls, wasmtime per-pass work) — parity read as 1.10 at the sub-group shapes where the wrapper's share shows, under 1.0 expected at bulk",
    declaredMinimumOverSimdOff: {
      statement:
        "the window walks answer at least 2.0x over the same calls' SIMD-off baseline (features: []) at every bulk shape of 4096 bytes or pixels and larger, on both engines; the sub-group shapes (63 bytes, 47 pixels) name their own readings beside them",
      gate: "tools/kernelsbytes155.test.mjs holds the add-4096 and deinterleave-4096px V8 legs of this line on the fast suite",
    },
  },
  v8: { configs: {} },
  wasmtime: { configs: {} },
};

const CHUNK = args.values.only
  ? args.values.only.split(",").map((x) => x.trim()).filter(Boolean)
  : null;
const configs = CHUNK
  ? CONFIGS.filter((c) => CHUNK.some((frag) => c.name.includes(frag)))
  : CONFIGS;
if (CHUNK) {
  record.chunk = `a foreground chunk of the full run: only ${CHUNK.join(", ")} timed here (${configs.length} of ${CONFIGS.length} configs)`;
}

const wasmtimeBin = args.values["skip-wasmtime"] ? null : detectWasmtime();
if (!wasmtimeBin) {
  console.warn("wasmtime is not on PATH — the wasmtime leg is skipped and the record says so");
  record.wasmtime.skipped = "no wasmtime binary on PATH";
}

for (const config of configs) {
  const v8 = await runV8Leg(config);
  record.v8.configs[config.name] = {
    reason: config.reason,
    checksum: v8.checksum,
    reps: config.reps,
    minMs: Object.fromEntries(Object.entries(v8.mins).map(([k, v]) => [k, Number(v.toFixed(4))])),
    rounds: v8.rounds,
    healthyRounds: v8.healthyRounds,
    attempts: v8.attempts,
    calibrationRatios: v8.calibrationRatios,
  };
  console.log(`${config.name} v8: ${JSON.stringify(v8.mins)}`);

  if (wasmtimeBin) {
    const wt = await runWasmtimeLeg(wasmtimeBin, config);
    record.wasmtime.configs[config.name] = {
      reason: config.reason,
      checksum: wt.checksum,
      repsWt: config.repsWt,
      overheadPerArmMs: wt.overheadPerArmMs,
      minMs: wt.minMs,
      workMs: wt.workMs,
      perPassUs: wt.perPassUs,
      rounds: wt.rounds,
      healthyRounds: wt.healthyRounds,
      attempts: wt.attempts,
      calibrationRatios: wt.calibrationRatios,
    };
    console.log(`${config.name} wasmtime: ${JSON.stringify(wt.workMs)}`);
  }
}

// The two-way ratios, computed from the work-only walls on wasmtime and
// the raw min walls on V8 (allocation is common-mode scaffolding there).
for (const config of configs) {
  const v8c = record.v8.configs[config.name];
  const ratios = {
    "bytes over naive (default build, v8)": Number(
      (v8c.minMs["bytes/on"] / v8c.minMs["naive/on"]).toFixed(4),
    ),
    "bytes over simdOff (v8)": Number((v8c.minMs["bytes/on"] / v8c.minMs["bytes/off"]).toFixed(4)),
  };
  v8c.ratios = ratios;
  if (wasmtimeBin) {
    const wtc = record.wasmtime.configs[config.name];
    const w = (arm) => wtc.perPassUs[arm];
    wtc.ratios = {
      "bytes over naive (default build, wasmtime)": Number((w("bytes/on") / w("naive/on")).toFixed(4)),
      "bytes over simdOff (wasmtime)": Number((w("bytes/on") / w("bytes/off")).toFixed(4)),
    };
  }
}

const outPath = join(args.values.outDir, "kernelsbytes155.json");
writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
console.log(`record written: ${outPath}`);
console.log(`load average at start: ${record.loadAverageAtStart}`);
