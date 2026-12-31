#!/usr/bin/env node
/**
 * perfmem compile-phase occupancy, re-taken on the structured-SSA pipeline
 * (the record the memory law names: lab/results/perfmem-compile-rss.json for
 * the entry/total/wasm/ab legs, lab/results/perfmem-heapprofile.json for the
 * profile leg).
 *
 *   node lab/perfmem-rss.mjs --json lab/results/perfmem-compile-rss.json --legs entry,total,wasm,ab
 *   node lab/perfmem-rss.mjs --json lab/results/perfmem-heapprofile.json --legs profile
 *
 * Legs:
 *   entry  — one fresh child process per corpus entry; the child compiles the
 *            program through the real pipeline (a warm-up, then the sampled
 *            compile), reporting maxRSS (resourceUsage().maxRSS), post-gc
 *            retained heap at every phase boundary, and the walls.
 *   total  — ONE child process compiles the whole corpus sequentially;
 *            maxRSS at the end is the compiler's peak RSS over the corpus,
 *            and the per-entry post-gc heap is the retention curve.
 *   wasm   — instantiate each real program and read initial/peak pages,
 *            __rho_live_objects at exit and the run walls.
 *   ab     — the temp-labels lever's one-compiler A/B through lowerModule's
 *            `tempLabels` lab switch (both sides' wasm must hash equal).
 *   profile — chosen entries under `node --heap-prof` (16 KiB interval), the
 *            sampled allocations summarized by lab/perfmem-heapprofile-sum.mjs's
 *            exported summarizeProfile.
 *
 * The pre-flip harness this revives (the retired lab/perfmem-rss.mjs)
 * mirrored the hand-unrolled pass sequence it imported from the dist; THIS
 * harness's mirror runs the flipped pipeline's registered sequence — the
 * same drivers pipeline.ts calls, in the registry's order, the manager's
 * argument shape. The corpus, the columns and the legs ride unchanged.
 * Heavy runs go under the memory-bounded runner (AGENTS.md's memory law);
 * the whole run is compile+instantiate only, so the default budget bounds it.
 */

import { spawnSync } from "node:child_process";
import { cpus, totalmem, loadavg } from "node:os";
import { readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "packages", "compiler", "dist", "src");
const EXAMPLES_DIR = join(ROOT, "examples");
const SHOWCASE_DIR = join(ROOT, "showcase");

const { repoDependencyTable } = await import(join(ROOT, "tools", "package-catalog.mjs"));
const { diskResolver } = await import(join(ROOT, "tools", "import-resolver.mjs"));
const { summarizeProfile } = await import(
  new URL("./perfmem-heapprofile-sum.mjs", import.meta.url)
);

// ---------- corpus (the retired harness's corpus, verbatim shape) ----------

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
const project_mod = await import(join(DIST, "project.js"));
const lower_mod = await import(join(DIST, "lower.js"));
const tailrec_mod = await import(join(DIST, "tailrec.js"));
const inline_mod = await import(join(DIST, "inline.js"));
const devirt_mod = await import(join(DIST, "devirt.js"));
const devirtinter_mod = await import(join(DIST, "devirt-inter.js"));
const oirconstprop_mod = await import(join(DIST, "oir/constprop.js"));
const oirbounds_mod = await import(join(DIST, "oir/bounds.js"));
const bulkfill_mod = await import(join(DIST, "bulkfill.js"));
const bulkcopy_mod = await import(join(DIST, "bulkcopy.js"));
const presize_mod = await import(join(DIST, "presize.js"));
const oirunroll_mod = await import(join(DIST, "oir/unroll.js"));
const unswitch_mod = await import(join(DIST, "unswitch.js"));
const oirvec_mod = await import(join(DIST, "oir/vec.js"));
const escape_mod = await import(join(DIST, "escape.js"));
const rc_mod = await import(join(DIST, "rc.js"));
const oirhoist_mod = await import(join(DIST, "oir/hoist.js"));
const oirstrength_mod = await import(join(DIST, "oir/strength.js"));
const coalesce_mod = await import(join(DIST, "coalesce.js"));
const rcborrow_mod = await import(join(DIST, "oir/borrow.js"));
const emit_mod = await import(join(DIST, "wasm/emit.js"));
const analyses_mod = await import(join(DIST, "analyses.js"));

const buildProject = project_mod.buildProject;
const lowerModule = lower_mod.lowerModule;
const eliminateTailRecursion = tailrec_mod.eliminateTailRecursion;
const inlineFunctions = inline_mod.inlineFunctions;
const devirtualizeCalls = devirt_mod.devirtualizeCalls;
const devirtualizeAcrossCalls = devirtinter_mod.devirtualizeAcrossCalls;
const oirConstprop = oirconstprop_mod.oirConstprop;
const oirBoundsElision = oirbounds_mod.oirBoundsElision;
const rewriteBulkFills = bulkfill_mod.rewriteBulkFills;
const rewriteBulkCopies = bulkcopy_mod.rewriteBulkCopies;
const presizeComputedFills = presize_mod.presizeComputedFills;
const oirLcgUnrollLoops = oirunroll_mod.oirLcgUnrollLoops;
const oirCountingUnrollLoops = oirunroll_mod.oirCountingUnrollLoops;
const unswitchInvariantLoops = unswitch_mod.unswitchInvariantLoops;
const vectorizeOnOir = oirvec_mod.vectorizeOnOir;
const promoteNonEscapingStructs = escape_mod.promoteNonEscapingStructs;
const insertRc = rc_mod.insertRc;
const oirHoistInvariantAccess = oirhoist_mod.oirHoistInvariantAccess;
const oirReduceInductionAddresses = oirstrength_mod.oirReduceInductionAddresses;
const coalesceTempLocals = coalesce_mod.coalesceTempLocals;
const elideBorrowSandwiches = rcborrow_mod.elideBorrowSandwiches;
const elideIndexedElementRetains = rcborrow_mod.elideIndexedElementRetains;
const elideReadOnlyCallRetains = rcborrow_mod.elideReadOnlyCallRetains;
const elideReadOnlyParamRetains = rcborrow_mod.elideReadOnlyParamRetains;
const verifyRcBalance = rc_mod.verifyRcBalance;
const emitWasm = emit_mod.emitWasm;
const AnalysisCache = analyses_mod.AnalysisCache;

const gc = globalThis.gc;
function snap() {
  if (gc) gc(); gc(); gc();
  const mu = process.memoryUsage();
  return { heapUsed: mu.heapUsed, heapTotal: mu.heapTotal, rss: mu.rss };
}

// The phase mirror: the flipped pipeline's registered sequence — the same
// drivers pipeline.ts calls, in the registry's order, the manager's argument
// shape (the speed level's pass set; a mutating pass reads its facts through
// a fresh analysis cache, the manager's invalidation law's equivalent). One
// sampled compile per repeat with phase-boundary gc probes. labelsOn forces
// the temporaries' $t<count>.<label> minting in this release build (the
// temp-labels lever's own off side — the A/B's "on" side).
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
  const project = step("check", () => buildProject(source, opts));
  if (!project.check.ok) {
    throw new Error("compile failed: " + project.check.diagnostics.map((d) => d.severity + ": " + d.message).join("; "));
  }
  const cOpts = { ...opts, source };
  const ir = step("lower", () =>
    lowerModule(project.check, {
      debug: opts?.build?.debug === true,
      ...(labelsOn ? { tempLabels: true } : {}),
      ...(cOpts.source !== undefined ? { source: cOpts.source } : {}),
      ...(cOpts.path !== undefined ? { path: cOpts.path } : {}),
    }),
  );
  step("tailrec", () => eliminateTailRecursion(ir));
  step("inline", () => inlineFunctions(ir, 1, true));
  step("devirt", () => devirtualizeCalls(ir));
  step("devirt-inter", () => devirtualizeAcrossCalls(ir, 1));
  step("oir-constprop", () => oirConstprop(ir));
  step("oir-bounds", () => oirBoundsElision(ir, new AnalysisCache(), true));
  step("bulkfill", () => rewriteBulkFills(ir, new AnalysisCache()));
  step("bulkcopy", () => rewriteBulkCopies(ir, new AnalysisCache()));
  step("presize", () => presizeComputedFills(ir, new AnalysisCache()));
  step("oir-lcgunroll", () => oirLcgUnrollLoops(ir));
  step("unswitch", () => unswitchInvariantLoops(ir));
  step("oir-vectorize", () => vectorizeOnOir(ir, undefined));
  step("oir-unroll", () => oirCountingUnrollLoops(ir));
  step("escape", () => promoteNonEscapingStructs(ir));
  step("rc-insert", () => insertRc(ir));
  step("oir-hoist", () => oirHoistInvariantAccess(ir, new AnalysisCache()));
  step("oir-strength", () => oirReduceInductionAddresses(ir));
  step("coalesce", () => coalesceTempLocals(ir));
  step("borrow-sandwich", () => elideBorrowSandwiches(ir));
  step("element-get-borrow", () => elideIndexedElementRetains(ir));
  step("read-only-call", () => elideReadOnlyCallRetains(ir, new AnalysisCache()));
  step("read-only-params", () => elideReadOnlyParamRetains(ir, new AnalysisCache()));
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
  const {
    lowerModule,
    eliminateTailRecursion,
    inlineFunctions,
    devirtualizeCalls,
    devirtualizeAcrossCalls,
  } = await import(join(DIST, "index.js"));
  const { oirConstprop } = await import(join(DIST, "oir/constprop.js"));
  const { oirBoundsElision } = await import(join(DIST, "oir/bounds.js"));
  const { rewriteBulkFills } = await import(join(DIST, "bulkfill.js"));
  const { rewriteBulkCopies } = await import(join(DIST, "bulkcopy.js"));
  const { presizeComputedFills } = await import(join(DIST, "presize.js"));
  const { oirLcgUnrollLoops, oirCountingUnrollLoops } = await import(join(DIST, "oir/unroll.js"));
  const { unswitchInvariantLoops } = await import(join(DIST, "unswitch.js"));
  const { vectorizeOnOir } = await import(join(DIST, "oir/vec.js"));
  const { promoteNonEscapingStructs } = await import(join(DIST, "escape.js"));
  const { insertRc, verifyRcBalance } = await import(join(DIST, "rc.js"));
  const { oirHoistInvariantAccess } = await import(join(DIST, "oir/hoist.js"));
  const { oirReduceInductionAddresses } = await import(join(DIST, "oir/strength.js"));
  const { coalesceTempLocals } = await import(join(DIST, "coalesce.js"));
  const {
    elideBorrowSandwiches,
    elideIndexedElementRetains,
    elideReadOnlyCallRetains,
    elideReadOnlyParamRetains,
  } = await import(join(DIST, "oir/borrow.js"));
  const { emitWasm } = await import(join(DIST, "wasm/emit.js"));
  const { instantiateRho } = await import(join(DIST, "host.js"));
  const { AnalysisCache } = await import(join(DIST, "analyses.js"));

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
    // Compile through the full real pass sequence (the phase mirror's order).
    const checked = buildProject(it.source, it.opts);
    if (!checked.check.ok) throw new Error(`compile failed: ${it.name}`);
    const ir = lowerModule(checked.check, {
      ...(it.opts?.source !== undefined ? { source: it.source } : {}),
      ...(it.opts?.path !== undefined ? { path: it.opts.path } : {}),
    });
    eliminateTailRecursion(ir);
    inlineFunctions(ir, 1, true);
    devirtualizeCalls(ir);
    devirtualizeAcrossCalls(ir, 1);
    oirConstprop(ir);
    oirBoundsElision(ir, new AnalysisCache(), true);
    rewriteBulkFills(ir, new AnalysisCache());
    rewriteBulkCopies(ir, new AnalysisCache());
    presizeComputedFills(ir, new AnalysisCache());
    oirLcgUnrollLoops(ir);
    unswitchInvariantLoops(ir);
    vectorizeOnOir(ir, undefined);
    oirCountingUnrollLoops(ir);
    promoteNonEscapingStructs(ir);
    insertRc(ir);
    oirHoistInvariantAccess(ir, new AnalysisCache());
    oirReduceInductionAddresses(ir);
    coalesceTempLocals(ir);
    elideBorrowSandwiches(ir);
    elideIndexedElementRetains(ir);
    elideReadOnlyCallRetains(ir, new AnalysisCache());
    elideReadOnlyParamRetains(ir, new AnalysisCache());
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
    // The environment's own per-process ceiling — a named gap in the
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
      "Every child compiles through the real pipeline — the phase mirror runs the flipped pipeline's registered sequence (the same drivers pipeline.ts calls, in the registry's order, the manager's argument shape; the retired pre-flip harness this revives mirrored the hand-unrolled body and imported the pre-flip dist pass emissions). RSS columns are resourceUsage().maxRSS (macOS: bytes) — load-insensitive, the lane's claim; wall ms ride for sanity only. The wasm leg instantiates the real programs and reads initial/peak pages plus __rho_live_objects. The ab leg is the temp-labels lever's one-compiler A/B through lowerModule's own tempLabels lab switch; the profile leg summarizes node --heap-prof sampled allocations (16 KiB interval).",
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
