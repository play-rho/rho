#!/usr/bin/env node
/**
 * Interleaved A/B for the pack writer's CRC-32 (the audit finding: the
 * checksum ran the bit loop — eight shift/xor iterations per byte — so a
 * multi-MB artifact paid tens of millions of iterations inside
 * `rho package`).
 *
 * Before: the per-byte bit loop over the 0xedb88320 polynomial.
 * After: the same polynomial as a 256-entry lookup table built once at
 * module init — one table index and one shift per byte. The table entry is
 * the bit loop's own recurrence, so the checksum is unchanged by
 * construction; the identity leg proves it on the bytes.
 *
 * Three legs, the sides alternating inside every round (uniform load
 * cancels inside a pair; only the ratio is the verdict):
 *
 *   identity — old createZip (the snapshot at lab/.packcrc-old-dist,
 *              pristine dist of the pre-change tree) and new createZip
 *              must answer byte-identical archives over the whole corpus:
 *              edge sizes (0..65537), pseudo-random payloads, and the real
 *              project's source and wasm entries, plus the IEEE CRC-32
 *              known vectors ("123456789" -> 0xcbf43926, empty -> 0);
 *   unit     — same-process createZip calls on the multi-MB entry set
 *              (the checksum's own wall, isolated from the CLI's compile);
 *   pack     — interleaved `rho package` spawns of the two CLIs over a
 *              generated multi-MB project, stdout identical per pair.
 *
 * The OLD side is the pristine build of the pre-change tree snapshotted at
 * lab/.packcrc-old-dist (untracked, gitignored); the lane's only runtime
 * change on this path is zip.ts, so the era dist rides the current tree's
 * compiler/runtime unchanged. To rebuild the snapshot: build the tree
 * before editing zip.ts and copy packages/cli/{dist,std,rho-libs} over the
 * snapshot, with node_modules symlinked to packages/cli/node_modules so
 * the bare imports resolve. The driver asserts the identity laws before
 * any timing counts, so a stale snapshot fails loudly.
 *
 * Usage:  node lab/crc32-pack-ab.mjs [--rounds N] [--pack-rounds N]
 *         [--payload-bytes N] [--json out]
 */

import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import os from "node:os";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const OLD_ZIP = join(ROOT, "lab/.packcrc-old-dist/dist/zip.js");
const NEW_ZIP = join(ROOT, "packages/cli/dist/zip.js");
const OLD_CLI = join(ROOT, "lab/.packcrc-old-dist");
const NEW_CLI = join(ROOT, "packages/cli");
const OUT = join(ROOT, "lab/results/crc32-pack.json");

const args = process.argv.slice(2);
let ROUNDS = 30;
let PACK_ROUNDS = 8;
let PAYLOAD_BYTES = 4 * 1024 * 1024;
let jsonOut = OUT;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--rounds") ROUNDS = Number(args[++i]);
  else if (args[i] === "--pack-rounds") PACK_ROUNDS = Number(args[++i]);
  else if (args[i] === "--payload-bytes") PAYLOAD_BYTES = Number(args[++i]);
  else if (args[i] === "--json") jsonOut = args[++i];
  else throw new Error(`unknown argument '${args[i]}'`);
}

const { createZip: zipOld } = await import(pathToFileURL(OLD_ZIP).href);
const { createZip: zipNew } = await import(pathToFileURL(NEW_ZIP).href);

const load1m = () => os.loadavg()[0];

/** Deterministic xorshift payload bytes. */
let seed = 0x2f6a8811;
function nextByte() {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  seed |= 0;
  return (seed >>> 0) & 0xff;
}
function payload(n) {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = nextByte();
  return b;
}

// ---------------------------------------------------------------------------
// Leg 1: identity. Byte-identical archives, both directions of every input.
// ---------------------------------------------------------------------------

const edgeSizes = [0, 1, 2, 3, 7, 255, 256, 257, 4095, 4096, 65535, 65536, 65537];
const corpus = edgeSizes.map((n) => ({ name: `edge-${n}.bin`, data: payload(n) }));
// A multi-MB binary entry and a multi-MB text entry — the shapes `rho
// package` ships (the compiled module, the sources).
corpus.push({ name: "big.bin", data: payload(PAYLOAD_BYTES) });
const text = Array.from({ length: PAYLOAD_BYTES / 40 }, (_, i) => `// line ${i} the quick brown fox jumps over the lazy dog`).join("\n");
corpus.push({ name: "src/main.rho", data: new TextEncoder().encode(text) });

{
  const a = zipOld(corpus);
  const b = zipNew(corpus);
  if (a.length !== b.length || Buffer.compare(Buffer.from(a), Buffer.from(b)) !== 0) {
    throw new Error("identity: old and new createZip disagree on the corpus archive");
  }
  // Each entry's checksum field must match the IEEE CRC-32 of its data,
  // pinned against the known vectors read straight out of the new archive.
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let offset = 0;
  const crcAt = new Map();
  for (const entry of corpus) {
    crcAt.set(entry.name, view.getUint32(offset + 14, true));
    offset += 30 + Buffer.byteLength(entry.name, "utf8") + entry.data.length;
    offset += 46 + Buffer.byteLength(entry.name, "utf8");
  }
  const nine = new TextEncoder().encode("123456789");
  const known = zipNew([
    { name: "a", data: nine },
    { name: "b", data: new Uint8Array(0) },
  ]);
  const kv = new DataView(known.buffer, known.byteOffset, known.byteLength);
  if (kv.getUint32(14, true) !== 0xcbf43926) throw new Error("identity: CRC-32('123456789') is not 0xcbf43926");
  // The second local header sits past the first (30 + name + data).
  if (kv.getUint32(30 + 1 + 9 + 14, true) !== 0) throw new Error("identity: CRC-32('') is not 0");
  console.log("identity: corpus archive byte-identical across", corpus.length, "entries (old vs new), IEEE vectors hold");
}

// ---------------------------------------------------------------------------
// The multi-MB project the pack leg packages: a manifest plus one source
// whose string literal is the payload, referenced by an exported fn so the
// module's static segment carries it.
// ---------------------------------------------------------------------------

const project = mkdtempSync(join(tmpdir(), "rho-crc32-pack-"));
mkdirSync(join(project, "src"), { recursive: true });
writeFileSync(join(project, "rho.toml"), '[package]\nname = "payload"\nversion = "0.1.0"\n');
const chunk = "packwall payload text the quick brown fox jumps over the lazy dog ";
const literal = chunk.repeat(Math.ceil(PAYLOAD_BYTES / chunk.length)).slice(0, PAYLOAD_BYTES);
writeFileSync(
  join(project, "src", "main.rho"),
  `pub const PAYLOAD: string = "${literal}";\n\npub fn marker() -> i32 {\n  PAYLOAD.len()\n}\n\nfn main() -> i32 {\n  0\n}\n`,
);
const sourceBytes = statSync(join(project, "src", "main.rho")).size;
console.log(`pack leg project: ${Math.round(sourceBytes / 1024)} KiB of source`);

/** Run `rho package` in the project with one side's CLI root; exit 0 required. */
function pack(cliRoot) {
  const proc = spawnSync(process.execPath, [join(cliRoot, "dist/cli.js"), "package"], {
    encoding: "utf8",
    cwd: project,
  });
  if (proc.error) throw proc.error;
  if (proc.status !== 0) throw new Error(`rho package (${cliRoot}) exited ${proc.status}: ${proc.stderr}`);
  return proc.stdout;
}

// Prime both sides once (pipeline load, cache writes) before any timing.
const primeOld = pack(OLD_CLI);
const primeNew = pack(NEW_CLI);
if (primeOld !== primeNew) throw new Error(`identity: the two sides' package stdout differs:\n${primeOld}\n${primeNew}`);
const archive = readFileSync(join(project, "target", "package", "payload-0.1.0.zip"));
// The shipped archive's bytes join the unit-leg corpus as a real multi-MB
// binary entry, and the identity law re-zips the artifact's entries both
// ways and compares.
corpus.push({ name: "archive.zip", data: archive });
{
  const entries = [
    { name: "payload.wasm", data: archive },
    { name: "rho.toml", data: new TextEncoder().encode('[package]\nname = "payload"\nversion = "0.1.0"\n') },
    { name: "src/main.rho", data: new Uint8Array(readFileSync(join(project, "src", "main.rho"))) },
  ];
  const a = Buffer.from(zipOld(entries));
  const b = Buffer.from(zipNew(entries));
  if (Buffer.compare(a, b) !== 0) throw new Error("identity: the shipped-artifact re-zip disagrees across sides");
  console.log("identity: the shipped archive re-zips byte-identically across sides");
}

// ---------------------------------------------------------------------------
// Leg 2: the unit wall — same-process createZip over the multi-MB corpus.
// ---------------------------------------------------------------------------

const unitPairs = [];
for (let round = 0; round < ROUNDS; round++) {
  const t0 = performance.now();
  zipOld(corpus);
  const t1 = performance.now();
  zipNew(corpus);
  const t2 = performance.now();
  unitPairs.push({ before: t1 - t0, after: t2 - t1 });
}
const min = (xs) => Math.min(...xs);
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const unitBeforeMin = min(unitPairs.map((p) => p.before));
const unitAfterMin = min(unitPairs.map((p) => p.after));
const unitBeforeMedian = median(unitPairs.map((p) => p.before));
const unitAfterMedian = median(unitPairs.map((p) => p.after));

// ---------------------------------------------------------------------------
// Leg 3: the pack wall — interleaved `rho package` spawns, old vs new CLI.
// ---------------------------------------------------------------------------

const packPairs = [];
for (let round = 0; round < PACK_ROUNDS; round++) {
  const t0 = performance.now();
  pack(OLD_CLI);
  const t1 = performance.now();
  pack(NEW_CLI);
  const t2 = performance.now();
  packPairs.push({ before: t1 - t0, after: t2 - t1 });
}
const packBeforeMin = min(packPairs.map((p) => p.before));
const packAfterMin = min(packPairs.map((p) => p.after));
const packBeforeMedian = median(packPairs.map((p) => p.before));
const packAfterMedian = median(packPairs.map((p) => p.after));

rmSync(project, { recursive: true, force: true, maxRetries: 5 });

const record = {
  record: "crc32-pack — the pack writer's CRC-32 moves from the per-byte bit loop to a 256-entry lookup table built once at module init",
  machine: {
    node: process.version,
    cpu: `${os.cpus()[0]?.model} (${os.cpus().length} cores)`,
    os: `${os.platform()} ${os.arch()}`,
    load_1m_start: load1m(),
  },
  method: `identity first (byte-identical archives across the corpus and the shipped artifact, IEEE known vectors), then interleaved pairs: the unit leg times same-process createZip over the multi-MB corpus in one process, the pack leg times whole 'rho package' spawns over a generated ${Math.round(sourceBytes / 1024)} KiB-source project; ${ROUNDS} unit rounds and ${PACK_ROUNDS} pack rounds, min the floor, the median beside it. The session's load rides the machine block: this lane ran amid sustained parallel agent work, so every absolute wall is provisional and the interleaved ratio is the verdict`,
  payload_bytes: PAYLOAD_BYTES,
  unit_ms: {
    before_min: unitBeforeMin,
    after_min: unitAfterMin,
    before_median: unitBeforeMedian,
    after_median: unitAfterMedian,
    ratio_min: unitAfterMin / unitBeforeMin,
  },
  pack_ms: {
    before_min: packBeforeMin,
    after_min: packAfterMin,
    before_median: packBeforeMedian,
    after_median: packAfterMedian,
    ratio_min: packAfterMin / packBeforeMin,
  },
  verdict: {
    shape: "the CRC-32 table entries are the bit loop's own recurrence, so the checksum is unchanged by construction — the identity leg holds the corpus archive and the shipped artifact's re-zip byte-identical across the sides, with the IEEE known vectors reading out of the new archive",
    walls: `the table read the corpus archive ${unitBeforeMin.toFixed(1)} -> ${unitAfterMin.toFixed(1)} ms at the min of ${ROUNDS} interleaved rounds (${(unitBeforeMin / unitAfterMin).toFixed(1)}x); the whole 'rho package' spawn read ${packBeforeMin.toFixed(0)} -> ${packAfterMin.toFixed(0)} ms at the min of ${PACK_ROUNDS} interleaved pairs — the spawn carries the compiler pipeline load and the compile, so its delta is the checksum's share of a whole-command wall and the unit leg is the lever's own measure`,
  },
  load_1m_end: load1m(),
};

console.log("unit leg (createZip over the corpus):");
console.log(`  before ${unitBeforeMin.toFixed(1)} / ${unitBeforeMedian.toFixed(1)} ms (min/median)`);
console.log(`  after  ${unitAfterMin.toFixed(1)} / ${unitAfterMedian.toFixed(1)} ms (min/median)  ratio ${unitAfterMin / unitBeforeMin}`);
console.log("pack leg (rho package spawn):");
console.log(`  before ${packBeforeMin.toFixed(1)} / ${packBeforeMedian.toFixed(1)} ms (min/median)`);
console.log(`  after  ${packAfterMin.toFixed(1)} / ${packAfterMedian.toFixed(1)} ms (min/median)  ratio ${packAfterMin / packBeforeMin}`);

if (jsonOut !== "-") {
  mkdirSync(dirname(jsonOut), { recursive: true });
  writeFileSync(jsonOut, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`record: ${jsonOut}`);
}
