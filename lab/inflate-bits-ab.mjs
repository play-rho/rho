#!/usr/bin/env node
/**
 * Interleaved A/B for the bit-reader/bit-writer fold: the inflate package's
 * private LSB bit reader (the decoder's accumulator over `acc`/`cnt`) and
 * its private LSB bit writer (the encoder's mirror) folded onto std/bits'
 * public reader/writer objects. The private loops were hot — the decoder
 * walks every Huffman code bit by bit and the encoder puts per symbol — so
 * the fold can move the wall either way; this driver answers with numbers.
 *
 * The two sides are two source trees, not two flags:
 *
 *   before — RHO_AB_BEFORE (<dir> holding `std/` and `binary-src/`, a
 *            snapshot of the pre-change sources);
 *   after  — the live worktree's source roots (packages/std/src,
 *            packages/rho-libs/binary/src).
 *
 * One bench driver per leg, written to a scratch project and compiled
 * against each side's roots through the same dependency-table shape the
 * repo harnesses use, then instantiated once and driven: each timed run is
 * one `main()` call doing REPS decompressions (or compressions) of the
 * inflate_big fixture (the 60,005-byte low-redundancy prose, 13.8 KB
 * compressed). Both legs print a checksum line; every run's stdout must
 * hash identically across the whole session — the behavior-identity
 * evidence recorded beside the walls.
 *
 * Rounds are interleaved with a rotating first side, >= RHO_AB_ROUNDS
 * pairs (default 20). The machine may carry parallel lanes: only the
 * ratios and the interleaved shape are the verdict, never an absolute
 * wall; load averages are sampled per round and recorded beside the
 * numbers, and a fixed-kernel calibration rides every round so a
 * uniformly slowed machine is visible in the record.
 *
 * Usage:
 *   pnpm build && RHO_AB_BEFORE=/tmp/dogbits-before node lab/inflate-bits-ab.mjs
 */

import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "../tools/import-resolver.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BEFORE = process.env.RHO_AB_BEFORE;
const AFTER_STD = process.env.RHO_AB_AFTER_STD ?? path.join(ROOT, "packages/std/src");
const AFTER_BIN = process.env.RHO_AB_AFTER_BIN ?? path.join(ROOT, "packages/rho-libs/binary/src");
const ROUNDS = Number(process.env.RHO_AB_ROUNDS ?? 20);
const DECODE_REPS = Number(process.env.RHO_AB_DECODE_REPS ?? 30);
const ENCODE_REPS = Number(process.env.RHO_AB_ENCODE_REPS ?? 6);
const OUT = path.join(ROOT, "lab/results/inflate-bitreader.json");

if (!BEFORE) {
  console.error(
    "inflate-bits-ab: set RHO_AB_BEFORE to a directory holding the pre-change " +
      "snapshot (`std/` plus `binary-src/`, the trees the A side compiles against)",
  );
  process.exit(2);
}

// The bench fixture: the zlib-prose member of std/tests/inflate_big.rho —
// the same 60 KB low-redundancy prose the inflate suite decompresses. The
// fixture lives where it is pinned; the bench walks the driver's one
// inflateZlib call so the workload cannot drift from the suite's.
const bigDriver = readFileSync(path.join(ROOT, "std/tests/inflate_big.rho"), "utf8");
const fixtureCalls = [...bigDriver.matchAll(/inflate\.inflateZlib\(dec64\("([A-Za-z0-9+/=]+)"\)\)/g)];
if (fixtureCalls.length !== 1) {
  console.error("inflate-bits-ab: expected exactly one inflateZlib fixture in std/tests/inflate_big.rho");
  process.exit(2);
}
const FIXTURE_B64 = fixtureCalls[0][1];

/** The two bench drivers. Each prints one checksum line per main() call. */
const decodeDriver = (reps) => `// bench: zlib-prose decompression, ${reps} reps per main
import "binary/inflate";
import "std/base64";
import "std/hash";

fn dec64(s: string) -> Bytes {
  match base64.decode(s) {
    Result.Ok(b) => b,
    Result.Err(_) => Bytes.new(),
  }
}

fn main() -> i32 {
  let data = dec64("${FIXTURE_B64}");
  let mut acc = 0;
  let mut i = 0;
  while i < ${reps} {
    match inflate.inflateZlib(data) {
      Result.Ok(b) => {
        acc = acc + (b.len() + (hash.crc32Bytes(b) & 0x3F)) & 0xFFFF;
      },
      Result.Err(_) => {
        acc = acc + 1000;
      },
    }
    i += 1;
  }
  println("dec ${reps} ${FIXTURE_B64.length} \${acc}");
  0
}
`;

const encodeDriver = (reps) => `// bench: deflate compression of the prose payload, ${reps} reps per main
import "binary/inflate";
import "std/base64";

fn dec64(s: string) -> Bytes {
  match base64.decode(s) {
    Result.Ok(b) => b,
    Result.Err(_) => Bytes.new(),
  }
}

fn main() -> i32 {
  let data = dec64("${FIXTURE_B64}");
  let payload = match inflate.inflateZlib(data) {
    Result.Ok(b) => b,
    Result.Err(_) => Bytes.new(),
  };
  // The round trip once, outside the timed loop: the compress leg's own
  // behavior check (the payload must come back whole).
  match inflate.inflateGzip(inflate.gzipCompress(payload)) {
    Result.Ok(b) => {
      if b.len() != payload.len() {
        return 2;
      }
    },
    Result.Err(_) => return 3,
  }
  let mut acc = 0;
  let mut i = 0;
  while i < ${reps} {
    let gz = inflate.gzipCompress(payload);
    acc = acc + gz.len() & 0xFFFF;
    i += 1;
  }
  println("enc ${reps} ${FIXTURE_B64.length} \${acc}");
  0
}
`;

/** Compile one driver against one side's roots and instantiate it. */
async function buildSide(stdRoot, binRoot, driverSource, tag) {
  const dir = mkdtempSync(path.join(tmpdir(), `rho-ab-${tag}-`));
  const entry = path.join(dir, "bench.rho");
  writeFileSync(entry, driverSource);
  const project = compileProject(driverSource, {
    path: entry,
    scopes: [
      {
        dir,
        dependencies: [
          { name: "std", root: stdRoot },
          { name: "binary", root: binRoot },
        ],
      },
    ],
    resolve: diskResolver(),
  });
  if (!project.result.ok) {
    const diags = project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n");
    throw new Error(`compile failed (${tag}):\n${diags}`);
  }
  if (!project.result.rcVerify?.ok) throw new Error(`RC balance verification failed (${tag})`);
  const stdout = { text: "" };
  const instance = await instantiateRho(project.result.wasm.slice(), (chunk, fd) => {
    if (fd === 1) stdout.text += chunk;
  });
  return {
    dir,
    instance,
    stdout,
    wasmBytes: project.result.wasm.length,
  };
}

/** One timed run: main() once, wall ms, stdout hash. */
function runLeg(side) {
  side.stdout.text = "";
  const t0 = performance.now();
  const rc = side.instance.exports.main();
  const wallMs = performance.now() - t0;
  return { wallMs, rc, hash: createHash("sha256").update(side.stdout.text).digest("hex").slice(0, 16) };
}

// A fixed-kernel calibration: a pure-JS loop of known shape, timed per
// round. A uniformly slowed machine inflates it together with every wall,
// so the record shows whether a ratio is a lever or a load bias.
function kernelMs() {
  const t0 = performance.now();
  let acc = 0;
  for (let i = 0; i < 3_000_000; i++) {
    acc = (acc + i * 7) % 100003;
  }
  if (acc < 0) console.error("impossible");
  return performance.now() - t0;
}

function stats(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const median = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  const p25 = s[Math.floor(s.length * 0.25)];
  const p75 = s[Math.min(s.length - 1, Math.floor(s.length * 0.75))];
  return { median, p25, p75, min: s[0], max: s[s.length - 1] };
}

const legs = [
  { name: "decode", source: decodeDriver(DECODE_REPS) },
  { name: "encode", source: encodeDriver(ENCODE_REPS) },
];

const record = { fixtureB64Chars: FIXTURE_B64.length, decodeReps: DECODE_REPS, encodeReps: ENCODE_REPS, rounds: ROUNDS, legs: {} };

for (const leg of legs) {
  const before = await buildSide(path.join(BEFORE, "std"), path.join(BEFORE, "binary-src"), leg.source, "before");
  const after = await buildSide(AFTER_STD, AFTER_BIN, leg.source, "after");

  // Warmup: two runs per side, then the identity law — every later run's
  // stdout must match the warmup's.
  const warmB = runLeg(before);
  const warmA = runLeg(after);
  const identityB = warmB.hash;
  const identityA = warmA.hash;

  const beforeMs = [];
  const afterMs = [];
  const load = [];
  const kernel = [];
  let flips = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const first = round % 2 === 0;
    const r1 = runLeg(first ? before : after);
    const r2 = runLeg(first ? after : before);
    if (r1.hash !== (first ? identityB : identityA) || r2.hash !== (first ? identityA : identityB)) {
      throw new Error(`behavior identity broke on round ${round}: ${r1.hash}/${r2.hash}`);
    }
    if (first) {
      beforeMs.push(r1.wallMs);
      afterMs.push(r2.wallMs);
    } else {
      afterMs.push(r1.wallMs);
      beforeMs.push(r2.wallMs);
    }
    flips++;
    load.push(os.loadavg()[0].toFixed(2));
    kernel.push(kernelMs());
  }

  const sb = stats(beforeMs);
  const sa = stats(afterMs);
  const kb = stats(kernel);
  record.legs[leg.name] = {
    before: { median: sb.median, p25: sb.p25, p75: sb.p75, min: sb.min, max: sb.max },
    after: { median: sa.median, p25: sa.p25, p75: sa.p75, min: sa.min, max: sa.max },
    ratioMedianAfterOverBefore: sa.median / sb.median,
    beforeWasmBytes: before.wasmBytes,
    afterWasmBytes: after.wasmBytes,
    identity: { before: identityB, after: identityA },
    kernelMedianMs: kb.median,
    loadAvgSamples: load,
    rounds: flips,
  };
  console.log(
    `[${leg.name}] before ${sb.median.toFixed(1)} ms (p25 ${sb.p25.toFixed(1)}, p75 ${sb.p75.toFixed(1)}) ` +
      `after ${sa.median.toFixed(1)} ms (p25 ${sa.p25.toFixed(1)}, p75 ${sa.p75.toFixed(1)}) ` +
      `ratio ${(sa.median / sb.median).toFixed(3)} kernel ${kb.median.toFixed(1)} ms load[0] ${load[load.length - 1]}`,
  );
  before.dir && rmSync(before.dir, { recursive: true, force: true });
  rmSync(after.dir, { recursive: true, force: true });
}

writeFileSync(OUT, JSON.stringify(record, null, 2) + "\n");
console.log(`wrote ${OUT}`);
