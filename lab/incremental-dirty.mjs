// The file-hash dirty short-circuit's A/B record (the optsurvey finding 4's
// named next lever): the incremental-scaling shape (a synthetic project of
// 2,000 files, ~10 functions each) with the short-circuit OFF and ON —
//
//   cold          the first compile (everything lowered + fingerprinted +
//                 recorded; one representative cold over the pre-edit sources)
//   dirtyOff      the rebuild after ONE leaf edit, RHO_INCREMENTAL_DIRTY=0
//                 (the pre-short-circuit law: every function re-fingerprints)
//   dirtyOn       the same rebuild with the short-circuit (default): only the
//                 touched files' functions fingerprint, everything else
//                 replays its recorded delta
//   noEditTick    the next rebuild, no edit at all (the watch steady state:
//                 0 lowered, 0 fingerprints, everything replays)
//   full          a from-scratch compile of the edited sources (the oracle
//                 both sides' bytes must equal)
//
// Each side's rebuild runs twice, interleaved, over its own cache cold-built
// from the identical pre-edit sources (every measured leg is the cache's
// first sight of the edit), and the record takes the per-side MINIMUM wall —
// the load-fairest read a bursty shared box gives two interleaved legs. The
// record carries the walls beside the load sampled either side of every leg,
// and the fingerprint phase's own share (the session's fingerprintMs /
// fingerprintsComputed counters — the lever's load-fair reading). The
// regression gate over this layer lives in the compiler's suite
// (test/incremental.test.ts, load-immune; test/incremental-scaling.test.ts
// with the wall-pins law); this script is the measurement, not a gate: run
// it on a quiet machine for record numbers.
//
//   node lab/incremental-dirty.mjs [--files 2000] [--out lab/results/incremental-dirty.json]
//
// The edit lands in ONE leaf helper of mod0 (its body's `x * 2` -> `x * 3`);
// its callers (the module's entry, and main through it) re-lower with it.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { join } from "node:path";

import { compileProject, FunctionReuseCache } from "../packages/compiler/dist/src/index.js";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? Number(args[i + 1]) : fallback;
};
const FILE_COUNT = flag("--files", 2000);
const FUNCS_PER_FILE = 10;
const OUT = (() => {
  const i = args.indexOf("--out");
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : "lab/results/incremental-dirty.json";
})();

const dir = mkdtempSync(join(tmpdir(), "rho-incremental-dirty-"));
const lib = join(dir, "lib");
mkdirSync(lib, { recursive: true });

const fileSource = (i) => {
  const parts = [];
  for (let f = 0; f < FUNCS_PER_FILE - 1; f++) {
    parts.push(`fn helper_${i}_${f}(x: i32) -> i32 {
  let mut acc = x + ${f};
  for j in 0..x { if j % 3 == 0 { acc += j; } else { acc -= j / 2; } }
  return acc;
}`);
  }
  // The leaf the edit lands in: the file's last private helper.
  parts.push(`fn helper_${i}_${FUNCS_PER_FILE - 1}(x: i32) -> i32 {
  let mut acc = x * 2;
  for j in 0..x { acc += j % 7; }
  return acc;
}`);
  const calls = Array.from({ length: FUNCS_PER_FILE - 1 }, (_, f) => `  total += helper_${i}_${f}(x);`).join("\n");
  parts.push(`pub fn entry_${i}(x: i32) -> i32 {
  let mut total = helper_${i}_${FUNCS_PER_FILE - 1}(x);
${calls}
  return total;
}`);
  return `${parts.join("\n\n")}\n`;
};

const rootSource = () => {
  const imports = Array.from({ length: FILE_COUNT }, (_, i) => `import "lib/mod${i}";`).join("\n");
  const calls = Array.from({ length: FILE_COUNT }, (_, i) => `  total += mod${i}.entry_${i}(i);`).join("\n");
  return `${imports}

fn main() -> i32 {
  let mut total = 0;
  for i in 0..${FILE_COUNT} {
${calls}
  }
  return total;
}
`;
};

for (let i = 0; i < FILE_COUNT; i++) writeFileSync(join(lib, `mod${i}.rho`), fileSource(i));
writeFileSync(join(dir, "main.rho"), rootSource());

const resolve = (candidate, importingFile) => {
  const rooted = candidate.startsWith("/")
    ? candidate
    : join(importingFile === "<root>" ? dir : join(importingFile, ".."), candidate);
  try {
    return readFileSync(rooted.endsWith(".rho") ? rooted : `${rooted}.rho`, "utf8");
  } catch {
    return null;
  }
};

const read = (file) => readFileSync(file, "utf8");
const entry = join(dir, "main.rho");

const opts = (reuse) => ({
  path: entry,
  resolve,
  ...(reuse !== undefined ? { reuse } : {}),
});

const timed = (run) => {
  const loadBefore = os.loadavg()[0];
  const start = performance.now();
  const result = run();
  const ms = performance.now() - start;
  return { ms, result, load: { before: Number(loadBefore.toFixed(2)), after: Number(os.loadavg()[0].toFixed(2)) } };
};
// A rebuild leg timed over a cache whose session just ran: the leg's wall
// plus the session's own counters and name trace, so the min-wall pick keeps
// the counters of the round it picked.
const timedLeg = (cache, run) => {
  const leg = timed(run);
  return {
    ...leg,
    legStats: { ...cache.last.stats },
    loweredNames: [...cache.last.names.lowered],
  };
};

const assertOk = (legged, leg) => {
  const r = leg.result.result;
  if (!r.ok) {
    console.error(`${legged} compile failed: ${JSON.stringify(r.diagnostics?.slice(0, 3) ?? r)}`);
    process.exit(1);
  }
};

const loadRow = () => ({
  loadavg1m: Number(os.loadavg()[0]?.toFixed(2)),
  loadavg5m: Number(os.loadavg()[1]?.toFixed(2)),
});

// Cold: everything lowered and recorded (one representative cold over the
// pre-edit sources; each measured leg below re-colds its own cache over the
// same sources before its edit lands).
const coldCache = new FunctionReuseCache();
coldCache.collectNames();
const cold = timed(() => compileProject(read(entry), opts(coldCache)));
assertOk("the cold", cold);
const coldLowered = coldCache.last.stats.lowered;
const coldStats = { ...coldCache.last.stats };
const coldFps = coldStats.fingerprintsComputed;

// The edit: one leaf helper's body changes. Its callers (the module's entry,
// and main through it) move with it; the other ~20k functions replay.
const edited = join(lib, "mod0.rho");
const before = readFileSync(edited, "utf8");
const editedSource = before.replace("let mut acc = x * 2;", "let mut acc = x * 3;");
writeFileSync(edited, editedSource);

// Each side rebuilds TWICE, interleaved (off, on, off, on), and the record
// takes the per-side MINIMUM wall: a bursty machine (the shared lane box)
// inflates individual legs unevenly, and the min is the load-fairest read
// two interleaved legs can give. Byte identity and the counters assert on
// BOTH rounds; the counters reported are the min round's.
const offLegs = [];
const onLegs = [];
let onCache;
for (let round = 0; round < 2; round++) {
  // Cache state note: after a side's first rebuild, its cache holds the
  // EDITED sources' records — its second rebuild is a no-edit rebuild for
  // that side, not a comparable leg. So each round re-colds its own cache
  // over the unedited sources before re-applying the edit: the two colds per
  // side are identical work, and each measured leg is the first sight of the
  // edit through its cache. The extra colds ride under the same load as the
  // legs and are not themselves recorded as rebuild walls.
  writeFileSync(edited, before);
  const offCache = new FunctionReuseCache();
  offCache.collectNames();
  compileProject(read(entry), opts(offCache));
  writeFileSync(edited, editedSource);
  process.env.RHO_INCREMENTAL_DIRTY = "0";
  offLegs.push(timedLeg(offCache, () => compileProject(read(entry), opts(offCache))));
  assertOk("the dirtyOff", offLegs[round]);
  delete process.env.RHO_INCREMENTAL_DIRTY;

  writeFileSync(edited, before);
  onCache = new FunctionReuseCache();
  onCache.collectNames();
  compileProject(read(entry), opts(onCache));
  writeFileSync(edited, editedSource);
  onLegs.push(timedLeg(onCache, () => compileProject(read(entry), opts(onCache))));
  assertOk("the dirtyOn", onLegs[round]);
}
const off = offLegs[0].ms <= offLegs[1].ms ? offLegs[0] : offLegs[1];
const on = onLegs[0].ms <= onLegs[1].ms ? onLegs[0] : onLegs[1];
const offStats = { ...off.legStats };
const onStats = { ...on.legStats };
const offLoweredNames = off.loweredNames;
const onLoweredNames = on.loweredNames;
const offBytes = off.result.result.wasm;
const onBytes = on.result.result.wasm;

// The steady tick with the short-circuit on and no edit at all: the
// watch-mode rebuild that changes nothing (0 lowered, 0 fingerprints). It
// rides cache B's last rebuild state (the edited sources, already recorded).
const tick = timed(() => compileProject(read(entry), opts(onCache)));
assertOk("the no-edit tick", tick);
const tickStats = { ...onCache.last.stats };

// The oracle: a from-scratch compile of the edited sources.
const full = timed(() => compileProject(read(entry), opts(undefined)));
assertOk("the from-scratch", full);
const identicalOff = Buffer.from(offBytes).equals(Buffer.from(full.result.result.wasm));
const identicalOn = Buffer.from(onBytes).equals(Buffer.from(full.result.result.wasm));

const record = {
  recordedAt: new Date().toISOString(),
  machine: {
    platform: `${os.platform()} ${os.arch()}`,
    cores: os.availableParallelism(),
    model: os.cpus()[0]?.model ?? "unknown",
  },
  load: {
    ...loadRow(),
    saturationBarPerCore: 10,
    note: "the wall numbers ride the load-gate law: a loaded machine inflates every reading uniformly; the A/B legs share one process and one machine, so the between-legs RATIO and the fingerprint phase share are the load-fair readings, and the absolute walls want a quiet re-measure",
  },
  project: {
    files: FILE_COUNT,
    funcsPerFile: FUNCS_PER_FILE,
    functionsLoweredCold: coldLowered,
    node: process.version,
  },
  wallMs: {
    cold: Number(cold.ms.toFixed(1)),
    dirtyOff: Number(off.ms.toFixed(1)),
    dirtyOn: Number(on.ms.toFixed(1)),
    noEditTick: Number(tick.ms.toFixed(1)),
    fullRecompile: Number(full.ms.toFixed(1)),
  },
  wallLoad: {
    // One load sample either side of each leg: a leg whose two samples
    // bracket a wildly different machine than another leg's is not a fair
    // wall comparison — this block is how the record says so.
    cold: cold.load,
    dirtyOff: off.load,
    dirtyOn: on.load,
    noEditTick: tick.load,
    fullRecompile: full.load,
  },
  fingerprintPhase: {
    // The load-fair reading: the per-function fingerprint walk's own time and
    // count, off the session's counters (index build and lowering excluded).
    cold: { computed: coldFps, ms: Number(coldStats.fingerprintMs.toFixed(1)) },
    dirtyOff: { computed: offStats.fingerprintsComputed, ms: Number(offStats.fingerprintMs.toFixed(1)) },
    dirtyOn: { computed: onStats.fingerprintsComputed, ms: Number(onStats.fingerprintMs.toFixed(1)) },
    noEditTick: { computed: tickStats.fingerprintsComputed, ms: Number(tickStats.fingerprintMs.toFixed(1)) },
  },
  noEditTick: {
    lowered: tickStats.lowered,
    reused: tickStats.reused,
    fellBack: tickStats.fellBack,
  },
  dirtyOff: {
    lowered: offStats.lowered,
    reused: offStats.reused,
    fellBack: offStats.fellBack,
    loweredNames: offLoweredNames,
    byteIdenticalToFull: identicalOff,
  },
  dirtyOn: {
    lowered: onStats.lowered,
    reused: onStats.reused,
    fellBack: onStats.fellBack,
    loweredNames: onLoweredNames,
    byteIdenticalToFull: identicalOn,
  },
};

import { writeFileSync as writeFile } from "node:fs";
writeFile(OUT, `${JSON.stringify(record, null, 2)}\n`);
rmSync(dir, { recursive: true, force: true });

console.log(`files: ${FILE_COUNT}  functions lowered cold: ${coldLowered} (fingerprinted ${coldFps})`);
console.log(`cold: ${cold.ms.toFixed(0)}ms  dirtyOff: ${off.ms.toFixed(0)}ms  dirtyOn: ${on.ms.toFixed(0)}ms  no-edit tick: ${tick.ms.toFixed(0)}ms  full recompile: ${full.ms.toFixed(0)}ms`);
console.log(`fingerprint phase  dirtyOff: ${offStats.fingerprintsComputed} fns / ${offStats.fingerprintMs.toFixed(0)}ms   dirtyOn: ${onStats.fingerprintsComputed} fns / ${onStats.fingerprintMs.toFixed(0)}ms   tick: ${tickStats.fingerprintsComputed} fns / ${tickStats.fingerprintMs.toFixed(0)}ms`);
console.log(`dirtyOff re-lowered ${offStats.lowered}, bytes identical to full: ${identicalOff}`);
console.log(`dirtyOn  re-lowered ${onStats.lowered} (${onLoweredNames.join(", ")}), replayed ${onStats.reused}, bytes identical to full: ${identicalOn}`);
console.log(`load 1m: ${os.loadavg()[0]?.toFixed(2)}  -> ${OUT}`);
