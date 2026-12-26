#!/usr/bin/env node
/**
 * The graphics leg's end-to-end A/B (lab/results/gfxmig159.json) — item
 * 159's consumer migration: the PNG row pair and the YUV converts moved
 * onto kernels/bytes' byte-window primitives. Measures the END-TO-END
 * shapes (a real PNG decode, a real image convert) of the MIGRATED tree
 * against the SAME shapes compiled from the BASE commit's graphics
 * package (a904c8f71, materialized with `git archive` into a temp dir —
 * its row pair and convert arms are the pre-migration hand shapes; std
 * and the other packages are shared), all four sides (migrated/master x
 * default build/features: []) interleaved in one process so they sample
 * the same machine-load window.
 *
 * The counting basis copies lab/simdlib-ab.mjs: one timed run = one
 * main() call = the driver's fixed fill + reps + one checksum line; one
 * instance per side (the tier-up room rides the method note); the
 * checksum line must be byte-identical across every side (the
 * bit-exactness law through the real pipeline) and __rho_live_objects()
 * 0 after every run; 30 interleaved warm calls, min-of-9 interleaved
 * rounds (order rotated per round), a 3-round churn re-check (re-min
 * within 1.5x of the batch min). Only within-record ratios are claims;
 * every absolute wall is provisional under its load.
 *
 * Usage: pnpm build && node lab/gfxmig159-ab.mjs [--outDir <dir>] [--smoke]
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as osMod from "node:os";
import { deflateSync } from "node:zlib";
import { performance } from "node:perf_hooks";

const LAB = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(LAB, "..");
// The base commit whose graphics package is the pre-migration hand side
// (the item's base: the row pair and the convert arms as the hand arms).
const BASE_COMMIT = "a904c8f71";

const args = parseArgs({
  options: {
    outDir: { type: "string", default: join(REPO, "lab/results") },
    smoke: { type: "boolean", default: false },
  },
});

const WARMUPS = args.values.smoke ? 4 : 30;
const ROUNDS = args.values.smoke ? 3 : 9;
const GUARDS = 3;
const loadStart = osMod.loadavg();

const compiler = await import(
  pathToFileURL(join(REPO, "packages/compiler/dist/src/index.js")).href
);
const { diskResolver } = await import(
  pathToFileURL(join(REPO, "tools/import-resolver.mjs")).href
);
const { repoDependencyTable, stdDependency, libDependency } = await import(
  pathToFileURL(join(REPO, "tools/package-catalog.mjs")).href
);

// The base side's graphics package, materialized fresh per run: only that
// package differs between the two sides (the migration touched graphics'
// png row pair and YUV converts, the graphics manifest's kernels route and
// nothing else), so std/binary/kernels resolve from the current tree.
const baseDir = mkdtempSync(join(tmpdir(), "rho-gfxmig159-base-"));
execSync(`git archive ${BASE_COMMIT} -- packages/rho-libs/graphics | tar -x -C "${baseDir}"`, {
  cwd: REPO,
  stdio: "pipe",
});
const BASE_TABLE = [
  stdDependency(),
  libDependency("binary"),
  libDependency("kernels"),
  { name: "graphics", root: join(baseDir, "packages/rho-libs/graphics/src") },
];

// The decode shape: a real PNG file's bytes through decodePng — grayscale
// 8-bit, 4097 columns (255 full 16-byte windows plus a 1-byte tail in every
// row walk), 96 rows, filter type 2 (Up) so every row rides the copy AND
// the mod-256 row add (the migrated bytes.copyInto + bytes.addInto pair)
// inside a whole real decode (inflate + the RGB expansion included).
function crc32(buf) {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
const DW = 4097;
const DH = 96;
function pixelOf(x, y) {
  let v = (x * 73 + y * 151 + 11) & 255;
  return (v ^ (v >> 5)) & 255;
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(DW, 0);
ihdr.writeUInt32BE(DH, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 0; // grayscale
const raw = Buffer.alloc(DH * (DW + 1));
let at = 0;
for (let y = 0; y < DH; y++) {
  raw[at++] = 2; // Up
  for (let x = 0; x < DW; x++) {
    const above = y === 0 ? 0 : pixelOf(x, y - 1);
    raw[at++] = (pixelOf(x, y) - above) & 255;
  }
}
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw)),
  chunk("IEND", Buffer.alloc(0)),
]);

const DECODE_DRIVER = `import "graphics/image";
import "std/hex";

fn main() -> i32 {
  match hex.decode("${PNG.toString("hex")}") {
    Ok(bytes) => {
      match image.decodePng(bytes) {
        Ok(img) => {
          let mut sum: i64 = 0;
          let n = img.width * img.height * 3;
          let mut i = 0;
          while i < n {
            sum += img.pixels[i] as i64;
            i += 1;
          }
          println("decoded \${img.width}x\${img.height} sum=\${sum}");
          0
        }
        Err(e) => {
          println("err \${image.errMsg(e)} @\${image.errPos(e)}");
          1
        }
      }
    }
    Err(e) => {
      println("hexerr");
      1
    }
  }
}
`;

const CONFIGS = [
  {
    name: "png-decode-4097x96-up",
    source: DECODE_DRIVER,
    label:
      "decode a real image: 4097x96 gray, Up-filtered, whole decodePng (inflate + the copy/add row pair + the RGB expansion)",
  },
  {
    name: "yuv-convert-256x256",
    path: "lab/simdlib/yuv_ab.rho",
    label:
      "convert a real image: the committed 256x256 seeded RGB8 through 10 reps of yuvFromRgbImage + rgbFromYuvImage",
  },
];

async function compileFor(tree, driverPath, source, build) {
  const table = tree === "migrated" ? repoDependencyTable() : BASE_TABLE;
  const project = compiler.compileProject(source, {
    path: driverPath,
    scopes: [{ dir: REPO, dependencies: table }],
    resolve: diskResolver(),
    ...(build !== undefined ? { build } : {}),
  });
  if (!project.result.ok) {
    throw new Error(
      `${tree} ${driverPath} failed to compile: ${project.result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`,
    );
  }
  return project.result.wasm;
}

const record = {
  lane: "gfxmig159",
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    platform: `${osMod.platform()} ${osMod.arch()}`,
    cpus: osMod.cpus().length,
    cpu: osMod.cpus()[0]?.model ?? "unknown",
  },
  method:
    "lab/gfxmig159-ab.mjs — the graphics leg's end-to-end A/B (item 159): the migrated tree (branch lane-mig159gfx) against the SAME shapes compiled from the base commit a904c8f71's graphics package (materialized fresh per run with `git archive a904c8f71 -- packages/rho-libs/graphics | tar`; std/binary/kernels shared — only the graphics package differs). Every side compiled by this repo's built compiler from the same driver source; four sides per shape (migrated/master x default build/features:[]) run interleaved in one process. Counting basis: one instance per side (the tier-up room), one timed run = one main() = the driver's fixed fill + reps + one checksum line; the checksum line must be byte-identical across all four sides (the bit-exactness law through the real pipeline) and __rho_live_objects() 0 after every run; 30 interleaved warm calls, min-of-9 interleaved rounds (order rotated per round), a 3-round churn re-check (re-min within 1.5x of the batch min). Taken on the loaded working-day machine shared with sibling lanes; only within-record ratios are claims, every absolute wall is provisional under its load. The adoption decision's primitive-level rows ride lab/results/kernelsbytes155.json; this record adds the end-to-end deltas (the composition's glue overhead) and the chain-core miss the boundary register keeps",
  shapes: {},
};

try {
  for (const config of CONFIGS) {
    const source = config.path ? readFileSync(join(REPO, config.path), "utf8") : config.source;
    const driverPath = config.path
      ? join(REPO, config.path)
      : join(REPO, "tools", "gfxmig159-decode-probe.rho");
    const sides = {};
    for (const tree of ["migrated", "master"]) {
      for (const build of [undefined, { features: [] }]) {
        const key = `${tree}-${build === undefined ? "accel" : "base"}`;
        const wasm = await compileFor(tree, driverPath, source, build);
        const out = { text: "" };
        const inst = await compiler.instantiateRho(wasm.slice(), (chunk, fd) => {
          if (fd === 1) out.text += chunk;
        });
        sides[key] = { inst, out };
      }
    }
    const runOn = async (side) => {
      const s = sides[side];
      s.out.text = "";
      const t0 = performance.now();
      const rc = Number(s.inst.exports.main());
      const ms = performance.now() - t0;
      const live = s.inst.exports.__rho_live_objects();
      if (rc !== 0) throw new Error(`${config.name}/${side}: main() returned ${rc}`);
      if (live !== 0) throw new Error(`${config.name}/${side}: leaked ${live} live objects`);
      return { ms, out: s.out.text };
    };
    const checks = [];
    for (const side of Object.keys(sides)) checks.push(await runOn(side));
    const lines = [...new Set(checks.map((c) => c.out.trim()))];
    if (lines.length !== 1) {
      throw new Error(`${config.name}: the sides' outputs differ: ${JSON.stringify(lines)}`);
    }
    const samples = {};
    for (const side of Object.keys(sides)) samples[side] = [];
    for (let w = 0; w < WARMUPS; w++) for (const side of Object.keys(sides)) await runOn(side);
    const order = Object.keys(sides);
    for (let round = 0; round < ROUNDS; round++) {
      const rot = order.map((_, i) => order[(i + round) % order.length]);
      for (const side of rot) samples[side].push((await runOn(side)).ms);
    }
    for (let g = 0; g < GUARDS; g++) for (const side of order) samples[side].push((await runOn(side)).ms);
    const minOf = (xs) => Math.min(...xs);
    const mins = {};
    for (const side of order) mins[side] = minOf(samples[side]);
    const churn = {};
    for (const side of order) churn[side] = minOf(samples[side].slice(-GUARDS)) <= 1.5 * mins[side];
    const shape = {
      shape: config.label,
      checksum: lines[0],
      minMs: {},
      samples: {},
      churnOk: churn,
      ratios: {
        migratedOverMasterAccel: Number((mins["migrated-accel"] / mins["master-accel"]).toFixed(4)),
        migratedOverMasterBase: Number((mins["migrated-base"] / mins["master-base"]).toFixed(4)),
        masterAccelOverMasterBase: Number((mins["master-accel"] / mins["master-base"]).toFixed(4)),
        migratedAccelOverMigratedBase: Number((mins["migrated-accel"] / mins["migrated-base"]).toFixed(4)),
      },
    };
    for (const side of order) {
      shape.minMs[side] = Number(mins[side].toFixed(3));
      shape.samples[side] = samples[side].map((v) => Number(v.toFixed(3)));
    }
    record.shapes[config.name] = shape;
    console.log(
      `${config.name}: migrated-accel ${mins["migrated-accel"].toFixed(1)} ms vs master-accel ${mins["master-accel"].toFixed(1)} ms -> ${(mins["migrated-accel"] / mins["master-accel"]).toFixed(3)}x; base sanity ${(mins["migrated-base"] / mins["master-base"]).toFixed(3)}x`,
    );
  }

  record.loadAverageAtStart = loadStart.map((v) => v.toFixed(2)).join(" ");
  record.loadAverageAtEnd = osMod.loadavg().map((v) => v.toFixed(2)).join(" ");
  record.loadCaveat =
    "the parallel-agent working-day machine; the interleaved min-of-rounds ratios are the reading, never the absolute walls — each shape's four sides share one round window, and the base-sanity ratio (the unchanged per-pixel baselines under both trees) is the noise floor the reading carries beside it";
  const outPath = join(args.values.outDir, "gfxmig159.json");
  writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`wrote ${outPath}`);
} finally {
  rmSync(baseDir, { recursive: true, force: true });
}
