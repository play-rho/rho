#!/usr/bin/env node
/**
 * The crypto unit's SHA table-shape A/B (lab/results/crypto-sha-tables.json)
 * — the dogfooding record that rode the change from per-call table builders
 * to module-level aggregate constants in @rho-libs/crypto. One compiler,
 * one process: the BEFORE side compiles the unit's original source (read
 * from git at --rev, the commit before the rewrite) and the AFTER side the
 * worktree's const-table source; the bench program is the same .rho text on
 * both sides, resolving `import "crypto/crypto"` against its own side's
 * scratch package root. The legs interleave inside every round (before,
 * after, before, after, ...) and the whole A/B repeats across rounds — both
 * sides sample the same load window; the min across rounds is the honest
 * floor and the median rides beside it. Every run's stdout must match its
 * opposite side byte for byte (the run's identity: the digests are pinned
 * by the constants, so any table drift breaks the identity), the compile's
 * RC balance must verify on both sides, and the wasm byte counts ride per
 * side.
 *
 * Kernels: SHA-256 and SHA-512 over one padded block (64 bytes — the shape
 * where the per-call build was most of the call), both over the 8 KiB
 * multi-block shape (the build amortized against the compression), and
 * HMAC-SHA-256 over a 64-byte message (three digest calls per tag).
 *
 * Run: pnpm build && node lab/crypto-sha-tables-ab.mjs --rev <sha> [--rounds 24] [--out lab/results/crypto-sha-tables.json]
 * (--rev is REQUIRED and names the commit carrying the per-call builder
 * source — the committed record's rev and the walls-ledger row spell it;
 * omitting it on a tree where the cure is HEAD would compare the shape
 * against itself and answer 1.0x.)
 */

import { writeFileSync, readFileSync, mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import osMod from "node:os";
import { execSync } from "node:child_process";
import { parseArgs } from "node:util";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "../tools/import-resolver.mjs";
import { stdDependency } from "../tools/package-catalog.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const { values } = parseArgs({
  options: {
    rev: { type: "string" },
    rounds: { type: "string", default: "24" },
    out: { type: "string", default: "lab/results/crypto-sha-tables.json" },
  },
});
if (!values.rev) {
  console.error(
    "crypto-sha-tables-ab: --rev is required — the commit carrying the per-call-builder source. " +
      "The committed record's rev and the walls-ledger row (lab/walls-ledger.json) name it; a retake on a " +
      "tree where the cure is HEAD would compare the shape against itself and answer 1.0x.",
  );
  process.exit(2);
}
const rounds = Number(values.rounds);
const beforeSrc = execSync(`git show ${values.rev}:packages/rho-libs/crypto/src/crypto.rho`, {
  cwd: repoRoot,
  encoding: "utf8",
});
// The AFTER side is the worktree's own source: correct while the rewrite is
// uncommitted and after it has landed.
const afterSrc = readFileSync(join(repoRoot, "packages", "rho-libs", "crypto", "src", "crypto.rho"), "utf8");

const KERNELS = [
  { name: "sha256-64", fn: "sha256", msgLen: 64, iters: 20000, shape: "1 padded block per digest" },
  { name: "sha512-64", fn: "sha512", msgLen: 64, iters: 20000, shape: "1 padded block per digest" },
  { name: "sha256-8k", fn: "sha256", msgLen: 8192, iters: 600, shape: "129 padded blocks per digest" },
  { name: "sha512-8k", fn: "sha512", msgLen: 8192, iters: 600, shape: "65 padded blocks per digest" },
  { name: "hmac256-64", fn: "hmacSha256", msgLen: 64, iters: 10000, shape: "3 digest calls per tag" },
];

// The bench program: the fixed message, the checksum fold over N digests
// (three sampled bytes keep the digest call load-bearing), the checksum on
// stdout — the identity line the two sides must print byte for byte.
function benchSrc({ fn, msgLen, iters }) {
  return `import "crypto/crypto";

// The checksum fold: ${iters} digests of a fixed ${msgLen}-byte message,
// three sampled bytes of each folded into one i64 accumulator.
fn main() -> i32 {
  let mut msg: Bytes = Bytes.new(${msgLen});
  let mut fill = 0;
  while fill < ${msgLen} {
    msg.push((fill * 7 + 3) & 0xFF);
    fill += 1;
  }
  let mut acc: i64 = 0;
  let mut i = 0;
  while i < ${iters} {
    let d = crypto.${fn}(msg);
    acc = acc + (d[0] as i64) + (d[15] as i64) + (d[31] as i64);
    i += 1;
  }
  println(acc);
  0
}
`;
}

// The HMAC kernel: a 32-byte key under a 64-byte message, the tag's bytes
// folded the same way — three digest calls per tag on the SHA-256 path.
function hmacSrc({ iters }) {
  return `import "crypto/crypto";

fn main() -> i32 {
  let mut key: Bytes = Bytes.new(32);
  let mut fill = 0;
  while fill < 32 {
    key.push((fill * 11 + 5) & 0xFF);
    fill += 1;
  }
  let mut msg: Bytes = Bytes.new(64);
  fill = 0;
  while fill < 64 {
    msg.push((fill * 7 + 3) & 0xFF);
    fill += 1;
  }
  let mut acc: i64 = 0;
  let mut i = 0;
  while i < ${iters} {
    let tag = crypto.hmacSha256(key, msg);
    acc = acc + (tag[0] as i64) + (tag[15] as i64) + (tag[31] as i64);
    i += 1;
  }
  println(acc);
  0
}
`;
}

async function runOnce(src, cryptoRoot, entryName) {
  const project = compileProject(src, {
    path: join(repoRoot, "std", "tests", entryName),
    scopes: [{ dir: here, dependencies: [stdDependency(), { name: "crypto", root: cryptoRoot }] }],
    resolve: diskResolver(),
  });
  if (!project.result.ok) {
    throw new Error(`compile failed: ${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; ")}`);
  }
  if (!project.result.rcVerify?.ok) throw new Error("RC balance verification failed");
  let out = "";
  const instance = await instantiateRho(project.result.wasm.slice(), (t) => { out += t; }, undefined, undefined);
  const t0 = performance.now();
  const exit = instance.exports.main();
  return { out: out.trim(), exit, bytes: project.result.wasm.length, callMs: performance.now() - t0 };
}

const scratch = mkdtempSync(join(osMod.tmpdir(), "rho-sha-tables-"));
const beforeRoot = join(scratch, "before");
const afterRoot = join(scratch, "after");
mkdirSync(beforeRoot, { recursive: true });
mkdirSync(afterRoot, { recursive: true });
writeFileSync(join(beforeRoot, "crypto.rho"), beforeSrc);
writeFileSync(join(afterRoot, "crypto.rho"), afterSrc);

const results = {};
const loadStart = osMod.loadavg();
for (const k of KERNELS) {
  const src = k.name.startsWith("hmac") ? hmacSrc(k) : benchSrc(k);
  const samples = { before: [], after: [] };
  let identity = true;
  let bytesBefore = 0;
  let bytesAfter = 0;
  for (let r = 0; r < rounds; r++) {
    const before = await runOnce(src, beforeRoot, `${k.name}-before.rho`);
    const after = await runOnce(src, afterRoot, `${k.name}-after.rho`);
    if (before.out !== after.out || before.exit !== after.exit) identity = false;
    bytesBefore = before.bytes;
    bytesAfter = after.bytes;
    samples.before.push(before.callMs);
    samples.after.push(after.callMs);
  }
  const min = (xs) => Math.min(...xs);
  const median = (xs) => {
    const s = [...xs].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
  };
  results[k.name] = {
    shape: k.shape,
    iters: k.iters,
    before_min_ms: Number(min(samples.before).toFixed(2)),
    after_min_ms: Number(min(samples.after).toFixed(2)),
    before_median_ms: Number(median(samples.before).toFixed(2)),
    after_median_ms: Number(median(samples.after).toFixed(2)),
    ratio_min: Number((min(samples.after) / min(samples.before)).toFixed(3)),
    ratio_median: Number((median(samples.after) / median(samples.before)).toFixed(3)),
    identity: identity ? "stdout and exit identical" : "IDENTITY BROKEN",
    bytes_before: bytesBefore,
    bytes_after: bytesAfter,
  };
}
rmSync(scratch, { recursive: true, force: true });

const record = {
  date: new Date().toISOString().slice(0, 10),
  record:
    "crypto-sha-tables — @rho-libs/crypto's SHA-256/SHA-512 constant tables (the K schedules and the per-digest H inits) move from per-call builders to module-level aggregate constants",
  rev: values.rev,
  machine: {
    node: process.version,
    cpu: osMod.cpus()[0]?.model,
    os: `${osMod.platform()} ${osMod.arch()}`,
    load_1m_start: loadStart[0],
    load_15m_start: loadStart[2],
  },
  method:
    `one compiler (the built workspace compiler), one process; the BEFORE side compiles the unit's original ` +
    `source read from git at --rev (${values.rev}, the per-call builder shape) and the AFTER side the worktree's ` +
    `const-table source; the bench program is the same .rho text both sides, resolving import "crypto/crypto" ` +
    `against its own side's scratch package root. The legs interleave inside every round and the whole A/B ` +
    `repeats ${rounds} rounds (>= the 20-pair bar); min across rounds the honest floor, the median rides beside ` +
    `it. The timed unit is main() alone (compile and instantiate excluded, per-run). Every run's stdout must ` +
    `equal its opposite side's byte for byte (the digests are pinned by the constants), the compile's RC ` +
    `balance must verify on both sides, and the wasm byte counts ride per side. The V8 tier ladder splits the ` +
    `before side into two windows — name the session's load beside every absolute wall this harness prints.`,
  kernels: results,
  machine_load_end: {
    load_1m_end: osMod.loadavg()[0],
    load_15m_end: osMod.loadavg()[2],
  },
};

const r = results["sha256-64"];
record.verdict = {
  sha256_64: `min ${r.after_min_ms}ms vs ${r.before_min_ms}ms before (${r.ratio_min}x), median ${r.ratio_median}x`,
  note:
    "the tables are FIPS 180-4's own published words, so the aggregate constant is the specification's own " +
    "shape; the H init constants bind arrays.copyOf per digest (the working H mutates per block, and a write " +
    "through a constant's alias lands in the static object — probed before the rewrite: two alias-mutating " +
    "calls left H0[0] at 1779033705). The V8 tier ladder splits the before side into two windows: in the " +
    "fresh-instance/tier-1 window the per-call build is most of a one-block digest's wall (the committed " +
    "record's windows/ leg), in TurboFan steady state the optimizer sinks the build and the sides wash out; " +
    "name the session's load beside any absolute wall this harness prints. Behavior pinned by the unit's " +
    "own suites: the FIPS 180-4 / RFC 4231 vectors plus the block-boundary grids against node:crypto " +
    "(tools/std-tests-crypto.test.mjs) and the doc-example suite.",
};

const outPath = resolve(here, "..", values.out);
writeFileSync(outPath, JSON.stringify(record, null, 2) + "\n");
console.log(`wrote ${outPath}`);
for (const [name, res] of Object.entries(results)) {
  console.log(`${name}: before ${res.before_min_ms}ms after ${res.after_min_ms}ms (${res.ratio_min}x min, ${res.ratio_median}x median) ${res.identity}`);
}
console.log(`load 1m start ${record.machine.load_1m_start.toFixed(1)}, end ${osMod.loadavg()[0].toFixed(1)}`);
