#!/usr/bin/env node
/**
 * Memory-occupancy driver for the compiler (lab-only, lane perfmem).
 *
 * Three legs, all through the real pipeline:
 *   entry  — one fresh child process per corpus entry; the child compiles the
 *            entry through the same phase mirror lab/compspeed-profile.mjs
 *            uses, samples heapUsed after a full gc at every phase boundary,
 *            and reports the process's peak RSS (resourceUsage().maxRSS —
 *            load-insensitive, the whole point of this lane).
 *   total  — ONE child process compiles the whole corpus sequentially;
 *            maxRSS at the end is the compiler's peak RSS over the corpus,
 *            plus the retained-heap curve across entries (cache/retention
 *            channel).
 *   wasm   — compile + instantiateRho the workload examples, report module
 *            bytes, initial pages, peak pages (wasm memory only grows, so
 *            the post-main buffer length IS the high-water), live objects,
 *            and the grow samples taken at every fd_write call.
 *
 * Usage:
 *   node lab/perfmem-rss.mjs --json <out> [--legs entry,total,wasm,ab,profile]
 *        [--repeat N] [--only name,name] [--profile-only name,name]
 *        [--heap-prof-dir <dir>]
 *
 * Wall ms are recorded for sanity only and are load-caveated (the shared
 * machine); every byte/page/rss column is exact and load-independent.
 *
 * The `ab` leg is the temp-labels lever's A/B (lab/results/templabels-ab.json):
 * both sides ride ONE compiler through `lowerModule`'s own `tempLabels` lab
 * switch (the same shape `strengthDivRem` serves the i64-division record) —
 * on mints the temporaries' `$t<count>.<label>` strings in a release build,
 * off (the lever) never does. The legs interleave (on/off alternating per
 * entry) and every side must emit byte-identical wasm (the labels never
 * enter the bytes; the sha256 gate rides the record).
 *
 * The `profile` leg runs chosen entries under `node --heap-prof` and
 * summarizes each sampled-allocation profile through
 * lab/perfmem-heapprofile-sum.mjs's exported summarizer, into the record —
 * where the compile-phase bytes come from, sampled.
 */

import { performance } from "node:perf_hooks";
import { readFileSync, writeFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, dirname, resolve as pathResolve } from "node:path";
import { tmpdir, loadavg, cpus, totalmem } from "node:os";
import { summarizeProfile } from "./perfmem-heapprofile-sum.mjs";
import { fileURLToPath } from "node:url";
import { repoDependencyTable } from "../tools/package-catalog.mjs";
import { diskResolver } from "../tools/import-resolver.mjs";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "packages/compiler/dist/src");
const EXAMPLES_DIR = join(ROOT, "examples");
const SHOWCASE_DIR = join(ROOT, "showcase");

// ---------- corpus (lab/compspeed-profile.mjs's corpus, verbatim shape) ----------

function stdScope(dir) {
  return [{ dir, dependencies: repoDependencyTable() }];
}

const diskResolve = diskResolver();

function loopMatchSource(arms) {
  let src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(7);
  let mut t = 0;
  let x = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    t += match x {
`;
  for (let k = 0; k < arms; k++) {
    src += `      ${k} => ${k % 100 === 0 ? "a.get(i)" : "t"},\n`;
  }
  src += `      _ => 0,
    };
    i += 1;
  }
  t
}
`;
  return src;
}

function corpus() {
  const items = [];
  const addSource = (name, source, opts) => items.push({ name, source, opts });
  const addFile = (name, file, opts) =>
    addSource(name, readFileSync(file, "utf8"), { ...(opts ?? {}), path: file });

  for (const [name, entry] of [
    ["showcase/logsum", "showcase/logsum/src/main.rho"],
    ["showcase/mathpaper", "showcase/mathpaper/main.rho"],
    ["showcase/imgkit", "showcase/imgkit/main.rho"],
  ]) {
    const dir = join(SHOWCASE_DIR, name.split("/")[1]);
    addFile(name, join(ROOT, entry), {
      resolve: diskResolve,
      scopes: stdScope(dir),
    });
  }

  for (const [unit, spell] of [
    ["json", "std/json"],
    ["inflate", "binary/inflate"],
    ["regex", "std/regex"],
    ["math", "std/math"],
    ["text", "std/text"],
    ["geom", "graphics/geom"],
    ["image", "graphics/image"],
    ["nn", "nn/nn"],
    ["csv", "csv/csv"],
    ["decimal", "decimal/decimal"],
  ]) {
    addSource(
      `unit/${unit}`,
      `import "${spell}";\nfn main() -> i32 { return 0; }\n`,
      { resolve: diskResolve, scopes: stdScope(ROOT), path: join(ROOT, "unit_driver.rho") },
    );
  }

  for (const ex of [
    "arc-dial",
    "bytesio-format",
    "text-encodings",
    "heart-svg",
    "fixed-arrays",
    "nn-train",
    "video-write",
    "regex-log",
    "json-walk",
    "word-frequency",
  ]) {
    const file = join(EXAMPLES_DIR, `${ex}.rho`);
    addFile(`examples/${ex}`, file, {
      resolve: diskResolve,
      scopes: stdScope(EXAMPLES_DIR),
    });
  }

  addSource("gen/match-20000", loopMatchSource(20000), {});

  return items;
}

// ---------- child legs (run in the child process, --expose-gc) ----------

const CHILD_SOURCE = `
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { join } from "node:path";
const DIST = ${JSON.stringify(DIST)};
const ROOTPATH = ${JSON.stringify(ROOT)};
const { diskResolver } = await import(join(ROOTPATH, "tools/import-resolver.mjs"));
const { repoDependencyTable } = await import(join(ROOTPATH, "tools/package-catalog.mjs"));
const parse_mod = await import(join(DIST, "parser.js"));
const check_mod = await import(join(DIST, "checker.js"));
const project_mod = await import(join(DIST, "project.js"));
const lower_mod = await import(join(DIST, "lower.js"));
const tailrec_mod = await import(join(DIST, "tailrec.js"));
const inline_mod = await import(join(DIST, "inline.js"));
const devirt_mod = await import(join(DIST, "devirt.js"));
const constprop_mod = await import(join(DIST, "constprop.js"));
const bounds_mod = await import(join(DIST, "bounds.js"));
const bulkfill_mod = await import(join(DIST, "bulkfill.js"));
const bulkcopy_mod = await import(join(DIST, "bulkcopy.js"));
const presize_mod = await import(join(DIST, "presize.js"));
const lcgunroll_mod = await import(join(DIST, "lcgunroll.js"));
const unroll_mod = await import(join(DIST, "unroll.js"));
const rc_mod = await import(join(DIST, "rc.js"));
const hoist_mod = await import(join(DIST, "hoist.js"));
const strength_mod = await import(join(DIST, "strength.js"));
const coalesce_mod = await import(join(DIST, "coalesce.js"));
const emit_mod = await import(join(DIST, "wasm/emit.js"));

const parse = parse_mod.parse;
const checkModule = check_mod.checkModule;
const buildProject = project_mod.buildProject;
const lowerModule = lower_mod.lowerModule;
const eliminateTailRecursion = tailrec_mod.eliminateTailRecursion;
const inlineFunctions = inline_mod.inlineFunctions;
const devirtualizeCalls = devirt_mod.devirtualizeCalls;
const propagateConstants = constprop_mod.propagateConstants;
const elideBoundsChecks = bounds_mod.elideBoundsChecks;
const rewriteBulkFills = bulkfill_mod.rewriteBulkFills;
const rewriteBulkCopies = bulkcopy_mod.rewriteBulkCopies;
const presizeComputedFills = presize_mod.presizeComputedFills;
const unrollLcgRecurrences = lcgunroll_mod.unrollLcgRecurrences;
const unrollCountingLoops = unroll_mod.unrollCountingLoops;
const insertRc = rc_mod.insertRc;
const verifyRcBalance = rc_mod.verifyRcBalance;
const hoistInvariantAccess = hoist_mod.hoistInvariantAccess;
const reduceInductionAddresses = strength_mod.reduceInductionAddresses;
const coalesceTempLocals = coalesce_mod.coalesceTempLocals;
const emitWasm = emit_mod.emitWasm;

const gc = globalThis.gc;
function snap() {
  if (gc) gc(); gc(); gc();
  const mu = process.memoryUsage();
  return { heapUsed: mu.heapUsed, heapTotal: mu.heapTotal, rss: mu.rss };
}

// The phase mirror lab/compspeed-profile.mjs compiles through — one
// sampled compile per repeat with phase-boundary gc probes. labelsOn
// forces the temporaries' $t<count>.<label> minting in this release
// build (the temp-labels lever's own off side — the A/B's "on" side).
function phasedCompileSampled(source, opts, labelsOn = false) {
  const phases = {};
  const retained = {};
  const step = (name, fn) => {
    const t = performance.now();
    const r = fn();
    phases[name] = performance.now() - t;
    retained[name] = snap();
    return r;
  };
  let checked;
  if (opts?.resolve === undefined) {
    const parsed = step("parse", () => parse(source));
    checked = step("check", () => checkModule(parsed.module, parsed.diagnostics, {}));
  } else {
    const project = step("check", () => buildProject(source, opts));
    checked = project.check;
  }
  if (!checked.ok) {
    throw new Error("compile failed: " + checked.diagnostics.map((d) => d.severity + ": " + d.message).join("; "));
  }
  const cOpts = { ...opts, source };
  const ir = step("lower", () =>
    lowerModule(checked, {
      debug: opts?.build?.debug === true,
      ...(labelsOn ? { tempLabels: true } : {}),
      ...(cOpts.source !== undefined ? { source: cOpts.source } : {}),
      ...(cOpts.path !== undefined ? { path: cOpts.path } : {}),
    }),
  );
  step("tailrec", () => eliminateTailRecursion(ir));
  step("inline", () => inlineFunctions(ir));
  step("devirt", () => devirtualizeCalls(ir));
  step("constprop", () => propagateConstants(ir));
  step("bounds", () => elideBoundsChecks(ir));
  step("bulkfill", () => rewriteBulkFills(ir));
  step("bulkcopy", () => rewriteBulkCopies(ir));
  step("presize", () => presizeComputedFills(ir));
  step("lcgunroll", () => unrollLcgRecurrences(ir));
  step("unroll", () => unrollCountingLoops(ir));
  step("rc", () => insertRc(ir));
  step("hoist", () => hoistInvariantAccess(ir));
  step("strength", () => reduceInductionAddresses(ir));
  step("coalesce", () => coalesceTempLocals(ir));
  const rcVerify = step("rcverify", () => verifyRcBalance(ir));
  if (!rcVerify.ok) throw new Error("rc verify failed");
  const wasm = step("emit", () => emitWasm(ir, cOpts?.modulePath ?? cOpts?.path, cOpts?.build));
  return { phases, retained, wasm, ir };
}

const mode = process.argv[1];
const items = JSON.parse(process.argv[2]); // [{name, source, opts}]
const repeat = Number(process.argv[3] || 2);
const labelsOn = process.argv[4] === "labels"; // the A/B's on side
// The parent serializes opts with 'resolve' and 'scopes' reduced to tokens
// (functions do not survive JSON); rebuild the real ones here.
const resolveTok = "__perfmem_disk_resolver__";
for (const it of items) {
  if (it.opts?.resolve === resolveTok) {
    it.opts.resolve = diskResolver();
  }
  if (Array.isArray(it.opts?.scopes)) {
    it.opts.scopes = it.opts.scopes.map((s) => ({ dir: s.dir, dependencies: repoDependencyTable() }));
  }
}

if (mode === "entry") {
  // One entry per child: warm the module graph first (import + one compile,
  // dropped), then sample the last compile's phase boundary.
  const it = items[0];
  const mu0 = process.memoryUsage();
  phasedCompileSampled(it.source, it.opts, labelsOn); // warm-up (JIT + lazy runtime tables)
  let last;
  const walls = [];
  for (let r = 0; r < repeat; r++) {
    const t = performance.now();
    last = phasedCompileSampled(it.source, it.opts, labelsOn);
    walls.push(performance.now() - t);
  }
  // resourceUsage().maxRSS is KiB on this platform (darwin, Node v26:
  // a fresh process reads ~38416 against a ~13 MB startup rss) - normalize
  // to bytes so every column in the record is one unit.
  const maxRssBytes = process.resourceUsage().maxRSS * 1024;
  const out = {
    name: it.name,
    sourceBytes: it.source.length,
    tempLabels: labelsOn,
    maxRss: maxRssBytes,
    baselineRss: mu0.rss,
    finalHeapUsed: snap(),
    retained: last.retained,
    wallMs: walls,
    wasmBytes: last.wasm.length,
    wasmSha: createHash("sha256").update(last.wasm.slice()).digest("hex"),
  };
  process.stdout.write(JSON.stringify(out));
} else if (mode === "total") {
  // Whole corpus in one process, sequential; maxRSS is the peak over all of
  // it; per-entry gc'd heapUsed after each compile is the retention curve.
  const mu0 = process.memoryUsage();
  const curve = [];
  const walls = [];
  for (const it of items) {
    const t = performance.now();
    const r = phasedCompileSampled(it.source, it.opts);
    walls.push(performance.now() - t);
    curve.push({
      name: it.name,
      heapUsedAfterGc: snap(),
      wasmBytes: r.wasm.length,
      sourceBytes: it.source.length,
    });
  }
  const maxRssBytes = process.resourceUsage().maxRSS * 1024;
  const out = {
    maxRss: maxRssBytes,
    baselineRss: mu0.rss,
    finalHeapUsed: snap(),
    curve,
    wallMsTotal: walls.reduce((a, b) => a + b, 0),
  };
  process.stdout.write(JSON.stringify(out));
} else {
  throw new Error("unknown child mode " + mode);
}
`;

// ---------- wasm leg (parent process; instantiate + page readout) ----------

async function wasmLeg(names, repeat) {
  const { buildProject } = await import(join(DIST, "project.js"));
  const { lowerModule } = await import(join(DIST, "lower.js"));
  const { eliminateTailRecursion } = await import(join(DIST, "tailrec.js"));
  const { inlineFunctions } = await import(join(DIST, "inline.js"));
  const { devirtualizeCalls } = await import(join(DIST, "devirt.js"));
  const { propagateConstants } = await import(join(DIST, "constprop.js"));
  const { elideBoundsChecks } = await import(join(DIST, "bounds.js"));
  const { rewriteBulkFills } = await import(join(DIST, "bulkfill.js"));
  const { rewriteBulkCopies } = await import(join(DIST, "bulkcopy.js"));
  const { presizeComputedFills } = await import(join(DIST, "presize.js"));
  const { unrollLcgRecurrences } = await import(join(DIST, "lcgunroll.js"));
  const { unrollCountingLoops } = await import(join(DIST, "unroll.js"));
  const { insertRc, verifyRcBalance } = await import(join(DIST, "rc.js"));
  const { hoistInvariantAccess } = await import(join(DIST, "hoist.js"));
  const { reduceInductionAddresses } = await import(join(DIST, "strength.js"));
  const { coalesceTempLocals } = await import(join(DIST, "coalesce.js"));
  const { emitWasm } = await import(join(DIST, "wasm/emit.js"));
  const { instantiateRho } = await import(join(DIST, "host.js"));

  const PAGE = 65536;
  const items = corpus().filter((it) => names === undefined || names.includes(it.name));
  const rows = [];
  for (const it of items) {
    // The generated scaling entries are compile-only pins (gen/match-20000's
    // main exceeds the engine's per-function local-count ceiling at
    // instantiation); this lane reads occupancy, not instantiation, so the
    // leg runs the real programs and records a skip for the rest.
    if (it.name.startsWith("gen/")) {
      rows.push({ name: it.name, skipped: "compile-only corpus entry" });
      continue;
    }
    // Compile through the full real pass sequence (mirrors compileChecked).
    const checked = buildProject(it.source, it.opts);
    if (!checked.check.ok) throw new Error(`compile failed: ${it.name}`);
    const ir = lowerModule(checked.check, {
      ...(it.opts?.source !== undefined ? { source: it.source } : {}),
      ...(it.opts?.path !== undefined ? { path: it.opts.path } : {}),
    });
    eliminateTailRecursion(ir);
    inlineFunctions(ir);
    devirtualizeCalls(ir);
    propagateConstants(ir);
    elideBoundsChecks(ir);
    rewriteBulkFills(ir);
    rewriteBulkCopies(ir);
    presizeComputedFills(ir);
    unrollLcgRecurrences(ir);
    unrollCountingLoops(ir);
    insertRc(ir);
    hoistInvariantAccess(ir);
    reduceInductionAddresses(ir);
    coalesceTempLocals(ir);
    if (!verifyRcBalance(ir).ok) throw new Error(`rc verify failed: ${it.name}`);
    const wasm = emitWasm(ir, it.opts?.path);
    const samples = [];
    let mem;
    const write = () => samples.push(mem.buffer.byteLength / PAGE);
    const inst = await instantiateRho(wasm.slice(), write, () => null);
    mem = inst.exports.memory;
    const initial = mem.buffer.byteLength;
    const t = performance.now();
    let ret = 0;
    for (let r = 0; r < repeat; r++) ret = inst.exports.main();
    const wall = performance.now() - t;
    const peak = mem.buffer.byteLength;
    const live = inst.exports.__rho_live_objects ? inst.exports.__rho_live_objects() : -1;
    rows.push({
      name: it.name,
      moduleBytes: wasm.length,
      initialPages: initial / PAGE,
      peakPages: peak / PAGE,
      live,
      ret: Number(ret),
      writeSamplesPages: samples,
      wallMs: wall,
    });
  }
  return rows;
}

// ---------- parent ----------

function serializeItems(items) {
  return JSON.stringify(items, (_k, v) =>
    typeof v === "function" ? "__perfmem_disk_resolver__" : v,
  );
}

function parseArgs(argv) {
  const args = {
    json: undefined,
    legs: "entry,total,wasm",
    repeat: 2,
    only: undefined,
    profileOnly: "gen/match-20000,unit/regex,showcase/imgkit",
    heapProfDir: undefined,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--json") args.json = argv[++i];
    else if (argv[i] === "--legs") args.legs = argv[++i];
    else if (argv[i] === "--repeat") args.repeat = Number(argv[++i]);
    else if (argv[i] === "--only") args.only = argv[++i].split(",");
    else if (argv[i] === "--profile-only") args.profileOnly = argv[++i].split(",");
    else if (argv[i] === "--heap-prof-dir") args.heapProfDir = argv[++i];
  }
  return args;
}

function runEntryChild(it, repeat, labelsOn) {
  const child = spawnSync(
    process.execPath,
    [
      "--expose-gc",
      "--input-type=module",
      "-e",
      CHILD_SOURCE,
      "entry",
      serializeItems([it]),
      String(repeat),
      labelsOn ? "labels" : "",
    ],
    { maxBuffer: 64 * 1024 * 1024, timeout: 300000 },
  );
  if (child.signal === "SIGKILL" || child.status === 137) {
    // The environment's own per-process ceiling (this sandbox kills a child
    // around 2 GiB regardless of the watchdog's budget) — a named gap in the
    // record, not a dead run: the occupancy entry stays out, the census of
    // what the machine cannot measure rides the record.
    return { name: it.name, tempLabels: labelsOn, killed: "memory-capped by the environment" };
  }
  if (child.status !== 0) {
    throw new Error(`entry leg failed for ${it.name}: ${child.stderr?.toString().slice(0, 2000)}`);
  }
  return JSON.parse(child.stdout.toString());
}

/** The temp-labels lever's A/B: per entry, one child per side, interleaved
 * (on/off alternating), one compiler, `tempLabels` the only delta. The
 * gate: both sides' wasm must hash equal (the labels never enter bytes). */
function abLeg(items, repeat) {
  const rows = [];
  for (const it of items) {
    const on = runEntryChild(it, repeat, true);
    const off = runEntryChild(it, repeat, false);
    if (on.killed !== undefined || off.killed !== undefined) {
      // Either side memory-capped: no A/B pair for this entry — a named gap,
      // never a fabricated pair.
      rows.push({ name: it.name, sourceBytes: it.source.length, gap: "memory-capped by the environment (one or both sides)" });
      process.stderr.write(`  ab ${it.name} GAP (${on.killed ?? off.killed})\n`);
      continue;
    }
    // The exact channel: heapUsed after a full gc at the LOWER phase boundary
    // (the snapshot holds the finished IR, so the delta is the labels' own
    // live cost). The maxRSS channel is noisy (V8 heap-growth heuristics
    // swing a single child's peak by tens of MiB both directions) and rides
    // alongside only as the occupancy-flavored corroborator.
    const lowerHeap = (side) => {
      const snap = side.retained?.lower;
      return snap === undefined ? undefined : snap.heapUsed;
    };
    const onLower = lowerHeap(on);
    const offLower = lowerHeap(off);
    const row = {
      name: it.name,
      sourceBytes: it.source.length,
      on: { maxRss: on.maxRss, lowerRetainedHeapUsed: onLower, wasmBytes: on.wasmBytes, wallMs: on.wallMs },
      off: { maxRss: off.maxRss, lowerRetainedHeapUsed: offLower, wasmBytes: off.wasmBytes, wallMs: off.wallMs },
      onMinusOffRss: on.maxRss - off.maxRss,
      lowerRetainedDeltaBytes: onLower !== undefined && offLower !== undefined ? onLower - offLower : undefined,
      byteIdentity: on.wasmSha === off.wasmSha,
    };
    rows.push(row);
    process.stderr.write(
      `  ab ${it.name} rssDelta=${((on.maxRss - off.maxRss) / 1048576).toFixed(1)}MiB ` +
        `lowerRetainedDelta=${row.lowerRetainedDeltaBytes === undefined ? "?" : (row.lowerRetainedDeltaBytes / 1048576).toFixed(2)}MiB ` +
        `bytes=${row.byteIdentity ? "identical" : "DIFFER"}\n`,
    );
  }
  return {
    rows,
    note: "one fresh child per side, interleaved on/off per entry; both sides ride one compiler through lowerModule's tempLabels lab switch; lowerRetainedDelta is the exact channel (post-gc heapUsed at the lower phase boundary, the finished IR held — the labels' own live cost), maxRSS the noisy occupancy corroborator",
  };
}

/** The heap-profile leg: chosen entries run under `node --heap-prof` (one
 * child per entry, same entry mode), each profile summarized in-process,
 * the raw profiles deleted after summarizing (temp files never outlive the
 * run). */
function profileLeg(items, heapProfDir) {
  const dir = heapProfDir ?? mkdtempSync(join(tmpdir(), "perfmem-heap-"));
  const rows = [];
  try {
    for (const it of items) {
      const before = new Set(readdirSync(dir));
      const child = spawnSync(
        process.execPath,
        [
          "--expose-gc",
          "--input-type=module",
          "--heap-prof",
          "--heap-prof-interval=16384",
          `--heap-prof-dir=${dir}`,
          "-e",
          CHILD_SOURCE,
          "entry",
          serializeItems([it]),
          "1",
          "",
        ],
        { maxBuffer: 64 * 1024 * 1024, timeout: 300000 },
      );
      if (child.status !== 0) {
        throw new Error(`profile leg failed for ${it.name}: ${child.stderr?.toString().slice(0, 2000)}`);
      }
      const fresh = readdirSync(dir).filter((f) => !before.has(f) && f.endsWith(".heapprofile"));
      if (fresh.length === 0) throw new Error(`no heapprofile written for ${it.name}`);
      const profPath = join(dir, fresh[0]);
      const summary = summarizeProfile(JSON.parse(readFileSync(profPath, "utf8")), 12);
      rows.push({ name: it.name, ...summary });
      process.stderr.write(`  profile ${it.name}: sampled ${(summary.totalSampledBytes / 1048576).toFixed(1)}MiB\n`);
      // The raw profiles are temp files: deleted unless the caller passed
      // their own --heap-prof-dir to keep them (an inspection run).
      if (heapProfDir === undefined) rmSync(profPath);
    }
  } finally {
    if (heapProfDir === undefined) rmSync(dir, { recursive: true, force: true });
  }
  return {
    rows,
    note: "node --heap-prof (16 KiB sampling interval), one child per entry, the same entry mode; leaf-frame attribution is the sampled allocation bytes; raw profiles deleted after summarizing",
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const items = corpus().filter((it) => args.only === undefined || args.only.includes(it.name));
  const load = () => loadavg()[0];
  const record = {
    record: "perfmem compile-phase occupancy: the compiler's peak RSS over the real corpus (one fresh child per entry and the whole-corpus single process), the compiled programs' wasm memory occupancy, the temp-labels lever's A/B, and the compile-phase heap profiles",
    date: new Date().toISOString(),
    method:
      "Every child compiles through the real pipeline (the phase mirror lab/compspeed-profile.mjs compiles). RSS columns are resourceUsage().maxRSS (macOS: bytes) — load-insensitive, the lane's claim; wall ms ride for sanity only. The wasm leg instantiates the real programs and reads initial/peak pages plus __rho_live_objects. The ab leg is the temp-labels lever's one-compiler A/B through lowerModule's own tempLabels lab switch; the profile leg summarizes node --heap-prof sampled allocations (16 KiB interval).",
    machine: {
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
      model: process.env.RHO_MACHINE_MODEL ?? "Apple M4 Pro",
      cores: cpus().length,
      memoryGib: Math.round(totalmem() / 1073741824),
      load_1m_start: load(),
    },
    legs: {},
  };
  const t0 = performance.now();

  if (args.legs.includes("entry")) {
    const rows = [];
    for (const it of items) {
      rows.push(runEntryChild(it, args.repeat, false));
      const last = rows.at(-1);
      process.stderr.write(
        last.killed !== undefined
          ? `  entry ${it.name} KILLED (${last.killed})\n`
          : `  entry ${it.name} maxRss=${(last.maxRss / 1048576).toFixed(1)}MiB\n`,
      );
    }
    rows.sort((a, b) => (b.maxRss ?? 0) - (a.maxRss ?? 0));
    record.legs.entry = {
      rows: rows.map(({ wasmSha, ...r }) => r),
      note: "one fresh child per entry, release lowering; maxRSS is that child's peak (macOS: bytes); wallMs per repeat, load-caveated; a killed child records the environment cap as its row",
    };
  }

  if (args.legs.includes("ab")) {
    record.legs.ab = abLeg(items, args.repeat);
    const pairs = record.legs.ab.rows.filter((r) => r.byteIdentity !== undefined);
    record.byteIdentityGate =
      pairs.length > 0 && pairs.every((r) => r.byteIdentity)
        ? `pass — every measured pair's wasm hashes equal across the sides (${pairs.length} pairs)`
        : pairs.length === 0
          ? "no measurable pairs (every entry memory-capped)"
          : "FAIL — a side changed the bytes";
  }

  if (args.legs.includes("profile")) {
    const profileItems = items.filter((it) => args.profileOnly.includes(it.name));
    record.legs.profile = profileLeg(profileItems, args.heapProfDir);
  }

  if (args.legs.includes("total")) {
    const child = spawnSync(
      process.execPath,
      ["--expose-gc", "--input-type=module", "-e", CHILD_SOURCE, "total", serializeItems(items), String(args.repeat)],
      { maxBuffer: 64 * 1024 * 1024, timeout: 600000 },
    );
    if (child.signal === "SIGKILL" || child.status === 137) {
      record.legs.total = { gap: "memory-capped by the environment — the whole-corpus child never finished" };
      process.stderr.write("  total leg: child memory-capped, recorded as a gap\n");
    } else if (child.status !== 0) {
      throw new Error(`total leg failed: ${child.stderr?.toString().slice(0, 2000)}`);
    } else {
      record.legs.total = JSON.parse(child.stdout.toString());
      process.stderr.write(`  total maxRss=${(record.legs.total.maxRss / 1048576).toFixed(1)}MiB\n`);
    }
  }

  if (args.legs.includes("wasm")) {
    record.legs.wasm = await wasmLeg(args.only, args.repeat);
    for (const r of record.legs.wasm) {
      if (r.skipped !== undefined) {
        process.stderr.write(`  wasm ${r.name} skipped (${r.skipped})\n`);
        continue;
      }
      process.stderr.write(
        `  wasm ${r.name} module=${r.moduleBytes}B init=${r.initialPages}p peak=${r.peakPages}p live=${r.live}\n`,
      );
    }
  }

  record.machine.load_1m_end = load();
  record.machine.load_note =
    "load is recorded for the wall columns' caveat only; the RSS/pages/bytes columns are load-insensitive and are the claim";
  record.elapsedMs = performance.now() - t0;
  if (args.json) {
    writeFileSync(args.json, JSON.stringify(record, null, 2) + "\n");
    process.stderr.write(`wrote ${args.json}\n`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
