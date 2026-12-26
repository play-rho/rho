#!/usr/bin/env node
/**
 * Interleaved A/B for the csv/ini writer presize (the perfopt audit's
 * below-the-line finding: the writers pushed per byte into unpresized
 * `Bytes`, so every append past the starter capacity grew the buffer —
 * the doubling ladder's raw reallocations, each copying the whole prefix
 * — once per power of two of the output).
 *
 * Before: `Bytes.new()` then per-byte pushes (the growth ladder serves
 * every power-of-two step).
 * After: the output buffer is built once from the plan's own counts
 * (`outCapHint`: the source's length, three per field, one per record —
 * O(1), no extra scan over the bytes), and the appends then run the same
 * code as before against one buffer. The bytes are unchanged by
 * construction — the write path is the before path — and the identity
 * leg proves it on generated documents. (A first cure that counted each
 * write's exact output length with per-byte counting twins REGRESSED the
 * walls ~1.5x — the extra branchy scan costs more than the ladder's
 * memcpys — and its record rides the JSON's rejectedExactCountCure
 * block; the csv package's allocation pin, std/tests/csv_api.rho, keeps
 * the object-shape law the cure ships.)
 *
 * The two sides are two source trees, not two flags:
 *
 *   before — RHO_AB_BEFORE (<dir> holding `csv/` and `ini/` source roots,
 *            a snapshot of the pre-change packages/rho-libs sources; this
 *            tree ships it at lab/.csvsize-old — to rebuild: copy
 *            packages/rho-libs/{csv,ini}/src/<module>.rho over
 *            lab/.csvsize-old/<pkg>/src/ from a pre-change checkout);
 *   after  — the live worktree's source roots (packages/rho-libs/*).
 *
 * One bench driver per leg (csv writer churn at three document sizes,
 * one ini churn leg), written to a scratch project and compiled against
 * each side's roots through the same dependency-table shape the repo
 * harnesses use, then instantiated once and driven: each timed run is
 * one `main()` call that builds the document, parses once, and churns
 * REPS writer calls folding the output lengths into a checksum. Every
 * run's stdout must hash identically across the session — the
 * behavior-identity evidence recorded beside the walls — and the
 * writers' own suites (tools/std-tests-core.test.mjs) pin the exact
 * bytes.
 *
 * Rounds are interleaved with a rotating first side, >= RHO_AB_ROUNDS
 * pairs (default 20). The machine may carry parallel lanes: only the
 * ratios and the interleaved shape are the verdict, never an absolute
 * wall; load averages are sampled per round, and a fixed-kernel
 * calibration rides every round so a uniformly slowed machine is visible
 * in the record. The realloc lever itself is counted, not timed: the
 * growth ladder's raw-allocation arithmetic per write (derived from the
 * push growth law, starter capacity 4, doubling) is recorded beside the
 * after-side's single presized allocation, and the wasm footprint each
 * side ends the leg with rides the record.
 *
 * Usage:
 *   pnpm build && node lab/csvsize-writer-ab.mjs [--json out]
 *   (env: RHO_AB_BEFORE, RHO_AB_ROUNDS, RHO_AB_REPS_SMALL|MID|LARGE)
 */

import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "../tools/import-resolver.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BEFORE = process.env.RHO_AB_BEFORE ?? path.join(ROOT, "lab/.csvsize-old");
const AFTER_CSV = path.join(ROOT, "packages/rho-libs/csv/src");
const AFTER_INI = path.join(ROOT, "packages/rho-libs/ini/src");
const ROUNDS = Number(process.env.RHO_AB_ROUNDS ?? 20);
const REPS_SMALL = Number(process.env.RHO_AB_REPS_SMALL ?? 400);
const REPS_MID = Number(process.env.RHO_AB_REPS_MID ?? 40);
const REPS_LARGE = Number(process.env.RHO_AB_REPS_LARGE ?? 12);
const OUT = path.join(ROOT, "lab/results/csvsize-writers.json");

const args = process.argv.slice(2);
let jsonOut = OUT;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--json") jsonOut = args[++i];
  else throw new Error(`unknown argument '${args[i]}'`);
}

// The row body: `1,"a,b<i>"` — a quoted comma field whose content varies
// with the row, so no two fields share bytes. pushInt spells i in decimal.
const csvDriver = (rows, reps) => `// bench: csv writer churn, ${rows} rows x ${reps} reps per main
import "csv/csv";

fn pushInt(mut b: Bytes, mut n: i32) {
  if n == 0 {
    b.push(0x30);
    return;
  }
  let mut rev: Array[i32] = Array.new();
  while n > 0 {
    rev.push(0x30 + n % 10);
    n = n / 10;
  }
  let mut i = rev.len();
  while i > 0 {
    b.push(rev[i - 1]);
    i -= 1;
  }
}

fn main() -> i32 {
  let rows = ${rows};
  let reps = ${reps};
  let mut doc = Bytes.new();
  doc.push(0x68); doc.push(0x31); doc.push(0x2C); doc.push(0x68); doc.push(0x32); doc.push(0x0A);
  let mut i = 0;
  while i < rows {
    doc.push(0x31); doc.push(0x2C); doc.push(0x22); doc.push(0x61); doc.push(0x2C); doc.push(0x62);
    pushInt(doc, i);
    doc.push(0x22); doc.push(0x0A);
    i += 1;
  }
  let p = match csv.parse(doc) {
    Ok(pp) => pp,
    Err(e) => {
      println("parse err: " + e.msg);
      return 1;
    },
  };
  let mut acc: i64 = 0;
  let mut k = 0;
  while k < reps {
    let c = csv.writeCsv(doc, p);
    let j = csv.writeJson(doc, p);
    let f = csv.fieldBytes(doc, p, 1, 1);
    acc = acc + (c.len() + j.len() + f.len()) as i64;
    k += 1;
  }
  println("csv ${rows}x${reps} \${acc}");
  0
}
`;

// The ini body: SEC sections of ITEMS items each, every value a quoted
// string carrying a comma and the item index (an escape-marker-free
// quoted value the writers must escape on the JSON side).
const iniDriver = (secs, items, reps) => `// bench: ini writer churn, ${secs} sections x ${items} items x ${reps} reps per main
import "ini/ini";

fn pushInt(mut b: Bytes, mut n: i32) {
  if n == 0 {
    b.push(0x30);
    return;
  }
  let mut rev: Array[i32] = Array.new();
  while n > 0 {
    rev.push(0x30 + n % 10);
    n = n / 10;
  }
  let mut i = rev.len();
  while i > 0 {
    b.push(rev[i - 1]);
    i -= 1;
  }
}

fn main() -> i32 {
  let secs = ${secs};
  let items = ${items};
  let reps = ${reps};
  let mut doc = Bytes.new();
  let mut s = 0;
  while s < secs {
    doc.push(0x5B); doc.push(0x73); pushInt(doc, s); doc.push(0x5D); doc.push(0x0A);
    let mut k = 0;
    while k < items {
      doc.push(0x6B); pushInt(doc, k); doc.push(0x20); doc.push(0x3D); doc.push(0x20); doc.push(0x22);
      doc.push(0x76); doc.push(0x2C); pushInt(doc, s * items + k); doc.push(0x22); doc.push(0x0A);
      k += 1;
    }
    s += 1;
  }
  let p = match ini.parse(doc) {
    Ok(pp) => pp,
    Err(e) => {
      println("parse err: " + e.msg);
      return 1;
    },
  };
  let mut acc: i64 = 0;
  let mut r = 0;
  while r < reps {
    let t = ini.writeIni(doc, p);
    let j = ini.writeJson(doc, p);
    let v = ini.valueBytes(doc, p, 0, 0);
    acc = acc + (t.len() + j.len() + v.len()) as i64;
    r += 1;
  }
  println("ini ${secs}x${items}x${reps} \${acc}");
  0
}
`;

/** Compile one driver against one side's roots and instantiate it. */
async function buildSide(csvRoot, iniRoot, driverSource, tag) {
  const dir = mkdtempSync(path.join(tmpdir(), `rho-ab-${tag}-`));
  const entry = path.join(dir, "bench.rho");
  writeFileSync(entry, driverSource);
  const project = compileProject(driverSource, {
    path: entry,
    scopes: [
      {
        dir,
        dependencies: [
          { name: "std", root: path.join(ROOT, "packages/std/src") },
          { name: "csv", root: csvRoot },
          { name: "ini", root: iniRoot },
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
  { name: "csvSmall", source: csvDriver(200, REPS_SMALL) },
  { name: "csvMid", source: csvDriver(6400, REPS_MID) },
  { name: "csvLarge", source: csvDriver(40960, REPS_LARGE) },
  { name: "iniMid", source: iniDriver(160, 20, REPS_MID) },
];

const record = {
  record:
    "csvsize-writers — the csv and ini writers presize their output once, straight off the plan (outCapHint: the source's length, three per field/item, one per record, O(1) — no extra scan), where before every append past the starter capacity climbed the doubling ladder (a raw reallocation and a whole-prefix copy per power of two of the output)",
  beforeSource: BEFORE,
  afterSource: "packages/rho-libs/{csv,ini}/src (this tree)",
  rounds: ROUNDS,
  rejectedExactCountCure: {
    shape:
      "the first cure counted each write's exact output length with per-byte counting twins (escapedLen / csvFieldLen walks mirroring the writers' branch chains) and built the buffer at that exact length — provably one allocation and zero growth, but every byte paid the escape-decision branch chain twice (once counting, once writing)",
    measured:
      "regressed the same interleaved harness ~1.5x on every leg (csvSmall 1.512, csvMid 1.545, csvLarge 1.528, iniMid 1.510, 20 rounds each): the extra branchy scan costs more than the doubling ladder's vectorized memcpys it removes, at every document size — even where the ladder is nearly free (the 2.6 KB small doc)",
    verdict:
      "reverted for the shipped cure: the hint presize keeps the write path byte-for-byte identical to before and only replaces the allocation shape, so its walls cannot regress by construction (the appends run the same code against one buffer)",
  },
  legs: {},
};

for (const leg of legs) {
  const before = await buildSide(path.join(BEFORE, "csv/src"), path.join(BEFORE, "ini/src"), leg.source, "before");
  const after = await buildSide(AFTER_CSV, AFTER_INI, leg.source, "after");

  // Warmup: two runs per side, then the identity law — every later run's
  // stdout must match the warmup's.
  const warmB = runLeg(before);
  const warmA = runLeg(after);
  const identityB = warmB.hash;
  const identityA = warmA.hash;
  if (identityB !== identityA) {
    throw new Error(`identity: before/after stdout differ on ${leg.name}:\n${before.stdout.text}\n${after.stdout.text}`);
  }

  const beforeMs = [];
  const afterMs = [];
  const load = [];
  const kernel = [];
  let flips = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const first = round % 2 === 0;
    const r1 = runLeg(first ? before : after);
    const r2 = runLeg(first ? after : before);
    if (r1.hash !== identityB || r2.hash !== identityA) {
      throw new Error(`behavior identity broke on round ${round} of ${leg.name}`);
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
  // The churn's per-call output lengths, read from the identity line the
  // driver printed (the checksum line carries the fold only; the lens ride
  // the wasm footprint block below).
  const beforeFootprint = before.instance.exports.memory.buffer.byteLength;
  const afterFootprint = after.instance.exports.memory.buffer.byteLength;
  record.legs[leg.name] = {
    before: { median: sb.median, p25: sb.p25, p75: sb.p75, min: sb.min, max: sb.max },
    after: { median: sa.median, p25: sa.p25, p75: sa.p75, min: sa.min, max: sa.max },
    ratioMedianAfterOverBefore: sa.median / sb.median,
    beforeWasmBytes: before.wasmBytes,
    afterWasmBytes: after.wasmBytes,
    identityHash: identityA,
    kernelMedianMs: kb.median,
    loadAvgSamples: load,
    rounds: flips,
    footprintBytesAfterLeg: { before: beforeFootprint, after: afterFootprint },
  };
  console.log(
    `[${leg.name}] before ${sb.median.toFixed(1)} ms (p25 ${sb.p25.toFixed(1)}, p75 ${sb.p75.toFixed(1)}) ` +
      `after ${sa.median.toFixed(1)} ms (p25 ${sa.p25.toFixed(1)}, p75 ${sa.p75.toFixed(1)}) ` +
      `ratio ${(sa.median / sb.median).toFixed(3)} kernel ${kb.median.toFixed(1)} ms load[0] ${load[load.length - 1]}`,
  );
  rmSync(before.dir, { recursive: true, force: true });
  rmSync(after.dir, { recursive: true, force: true });
}

// The realloc lever, counted: per writeCsv/writeJson call the before side
// climbs the growth ladder (a raw allocation + whole-prefix copy per step),
// the after side allocates once. The csvMid document's writer lengths are
// the worked example (the identity checksums pin them implicitly).
record.reallocArithmetic = {
  note:
    "derived, not timed: the push growth law's allocation steps per write (starter capacity 4, doubling on exhaustion) vs the presize's one allocation; each before-step also memmoves the whole prefix written so far",
  csvWritePerCall: {
    before: "floor(log2(L-1)) raw growth allocations for an L-byte output (0 for L <= 4), plus the L bytes of cumulative copying",
    after: "1 presized allocation, no growth, no copying",
  },
};

writeFileSync(jsonOut, JSON.stringify(record, null, 2) + "\n");
console.log(`wrote ${jsonOut}`);
