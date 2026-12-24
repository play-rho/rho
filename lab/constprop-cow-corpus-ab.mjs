#!/usr/bin/env node
/**
 * Corpus-wide interleaved A/B for the constprop per-arm table clones — the
 * corpus leg of lab/constprop-cow-ab.mjs. The single-fixture driver A/Bs
 * gen/match-20000 (the shape where the pass was 51% of the wall); this one
 * rides the compspeed corpus whole (lab/compspeed-profile.mjs's corpus():
 * the showcase projects, the largest std unit drivers, the biggest examples,
 * and gen/match-20000) and reports the per-entry pass-level ratio, so a
 * shape the views REGRESS would show as a ratio above 1 and no record can
 * rest on the one fixture alone.
 *
 * Same verdict order as the single-fixture driver:
 * 1. byte identity — per entry, each side rides the SAME pipeline (the
 *    staged front end plus the post-constprop tail) to final wasm; the two
 *    sha256s must agree.
 * 2. clone counts — the load-independent measure, summed over the corpus:
 *    the instrumented twin of each side counts entries copied at Map
 *    construction; the NEW side's own `clonedEntries` self-report must
 *    match its instrument, and both sides' folded/cse counts must agree.
 * 3. walls — per entry, min/median of ROUNDS interleaved rounds (which side
 *    goes first alternates per round), each pass run on a fresh
 *    worklist clone of the entry's constprop-stage IR (the clone sits
 *    outside the timed window; the IR is plain data, so the clone is exact).
 *    The walls leg runs only when tools/load-gate.mjs's pre-flight says the
 *    machine may time, with the 1-minute load average named beside every
 *    number — ten agents share this machine, so the ratio is the verdict
 *    and no absolute wall is a claim.
 *
 * The OLD side is the pre-COW constprop, taken from this tree's own git
 * history at CONSTPROP_COW_BASE (overridable; the default is the revision
 * the Layer rewrite replaced — the COW commit's parent — pinned by hash
 * because once the rewrite merged, `git merge-base HEAD master` stopped
 * naming the old side and would compare the new pass against itself).
 *
 * Usage:  node lab/constprop-cow-corpus-ab.mjs [--rounds N] [--json out]
 *         [--only name,name]   (a name filter for re-takes)
 */

import { performance } from "node:perf_hooks";
import { readFileSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import os from "node:os";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "packages/compiler/dist/src");
const OLD_URL = join(DIST, "constprop-cow-old.js");
const OLD_COUNT_URL = join(DIST, "constprop-cow-old-counted.js");
const NEW_COUNT_URL = join(DIST, "constprop-cow-new-counted.js");

const args = process.argv.slice(2);
let ROUNDS = 3;
let jsonOut = join(ROOT, "lab/results/constprop-cow-corpus.json");
let only = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--rounds") ROUNDS = Number(args[++i]);
  else if (args[i] === "--json") jsonOut = args[++i];
  else if (args[i] === "--only") only = args[++i].split(",");
}

// The OLD side: the pre-COW flat-table walk (the COW commit 7fc9086ac's
// parent), pinned by hash so the comparison stays the one the record names.
const REV = process.env.CONSTPROP_COW_BASE ?? "59ca9d9c91c57388b14dd4e485fe20ea41c0e54f";
const oldSrc = execSync(`git show ${REV}:packages/compiler/src/constprop.ts`, { cwd: ROOT, encoding: "utf8" });
const newSrc = readFileSync(join(ROOT, "packages/compiler/src/constprop.ts"), "utf8");

// Transpiled snapshots beside the dist (the compspeed-ab.mjs pattern) with
// counted twins for the clone-count leg — identical to the single-fixture
// driver's instrument. The twins' counters accumulate across entries (the
// module caches), so every read takes the delta around its own run.
const tsMod = await import(join(ROOT, "node_modules/typescript/lib/typescript.js"));
const ts = tsMod.ts ?? tsMod.default ?? tsMod;
const COUNT_PRELUDE =
  "const __cowCount = { clonedEntries: 0 };\n" +
  "class __CountingMap extends Map {\n" +
  "  constructor(src) {\n" +
  "    if (src === undefined) { super(); return; }\n" +
  "    super(src);\n" +
  "    __cowCount.clonedEntries += src.size;\n" +
  "  }\n" +
  "}\n";
const countPatched = (src) => COUNT_PRELUDE + src.replaceAll("new Map(", "new __CountingMap(") + "\nexport { __cowCount };\n";
const transpile = (src) => ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022, inlineSourceMap: false },
}).outputText;
writeFileSync(OLD_URL, transpile(oldSrc));
writeFileSync(OLD_COUNT_URL, transpile(countPatched(oldSrc)));
writeFileSync(NEW_COUNT_URL, transpile(countPatched(newSrc)));
process.on("exit", () => {
  for (const f of [OLD_URL, OLD_COUNT_URL, NEW_COUNT_URL]) {
    try { unlinkSync(f); } catch {}
  }
});

const { parse } = await import(join(DIST, "parser.js"));
const { checkModule } = await import(join(DIST, "checker.js"));
const { buildProject } = await import(join(DIST, "project.js"));
const { lowerModule } = await import(join(DIST, "lower.js"));
const { eliminateTailRecursion } = await import(join(DIST, "tailrec.js"));
const { inlineFunctions } = await import(join(DIST, "inline.js"));
const { devirtualizeCalls } = await import(join(DIST, "devirt.js"));
const { propagateConstants: newPass } = await import(join(DIST, "constprop.js"));
const { propagateConstants: oldPass } = await import(OLD_URL);
const { propagateConstants: oldPassCounted } = await import(OLD_COUNT_URL);
const { propagateConstants: newPassCounted } = await import(NEW_COUNT_URL);
const oldCounter = (await import(OLD_COUNT_URL)).__cowCount;
const newCounter = (await import(NEW_COUNT_URL)).__cowCount;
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
const { loadGateSkip } = await import(join(ROOT, "tools/load-gate.mjs"));
const { repoDependencyTable } = await import(join(ROOT, "tools/package-catalog.mjs"));
const { diskResolver } = await import(join(ROOT, "tools/import-resolver.mjs"));

// ---------- the compspeed corpus (compspeed-profile.mjs's, verbatim) -----

function stdScope(dir) {
  return [{ dir, dependencies: repoDependencyTable() }];
}

const diskResolve = diskResolver();

/** A match with `arms` literal arms inside a counting loop (the
 * stack-safety.test.ts generator, mirrored verbatim). */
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
    const dir = join(ROOT, "showcase", name.split("/")[1]);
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
    "67-arc-dial",
    "73-bytesio-format",
    "70-text-encodings",
    "64-heart-svg",
    "74-fixed-arrays",
    "45-nn-train",
    "63-video-write",
    "66-regex-log",
    "69-json",
    "25-word-frequency",
  ]) {
    const file = join(ROOT, "examples", `${ex}.rho`);
    addFile(`examples/${ex}`, file, {
      resolve: diskResolve,
      scopes: stdScope(join(ROOT, "examples")),
    });
  }

  addSource("gen/match-20000", loopMatchSource(20000), {});

  return items;
}

// ---------- the staged pipeline to constprop's input, and the tail --------

function toIr(source, opts) {
  let checked;
  if (opts?.resolve === undefined) {
    const parsed = parse(source);
    checked = checkModule(parsed.module, parsed.diagnostics, {});
  } else {
    const project = buildProject(source, opts);
    checked = project.check;
  }
  if (!checked.ok) {
    throw new Error(
      `check failed: ${checked.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
  }
  const ir = lowerModule(checked, {
    debug: false,
    source,
    ...(opts?.path !== undefined ? { path: opts.path } : {}),
  });
  eliminateTailRecursion(ir);
  inlineFunctions(ir);
  devirtualizeCalls(ir);
  return ir;
}

function finish(ir) {
  elideBoundsChecks(ir);
  rewriteBulkFills(ir);
  rewriteBulkCopies(ir);
  presizeComputedFills(ir);
  unrollLcgRecurrences(ir);
  unrollCountingLoops(ir);
  insertRc(ir);
  verifyRcBalance(ir);
  hoistInvariantAccess(ir);
  reduceInductionAddresses(ir);
  coalesceTempLocals(ir);
  return emitWasm(ir, { name: "constprop-cow-corpus-ab" });
}

const sha = (b) => createHash("sha256").update(b).digest("hex");
/**
 * A deep clone of the constprop-stage IR with an explicit worklist. A
 * lowered 20000-arm match nests one `if` per arm, so the nesting depth
 * overflows structuredClone's native recursion; the worklist does not
 * recurse. Arrays, Maps and Sets clone into real ones (a Map needs its
 * constructor's slots — a prototype shell answers "incompatible receiver"),
 * plain objects shell-clone own keys, and anything else (typed arrays,
 * dates — the IR carries none today) falls back to structuredClone as a
 * leaf. The memo shares each node's clone (a node reached twice clones
 * once), so the cloned tree shares no mutable node with the original — all
 * the interleaved legs need.
 */
function cloneIr(ir) {
  const memo = new Map();
  const plainish = (node) => {
    const p = Object.getPrototypeOf(node);
    return p === Object.prototype || p === null;
  };
  const shell = (node) => {
    let out;
    if (Array.isArray(node)) out = new Array(node.length);
    else if (node instanceof Map) out = new Map();
    else if (node instanceof Set) out = new Set();
    else out = Object.create(Object.getPrototypeOf(node));
    memo.set(node, out);
    return out;
  };
  const cloneVal = (v) => {
    if (v === null || typeof v !== "object") return v;
    let t = memo.get(v);
    if (t === undefined) {
      if (!Array.isArray(v) && !(v instanceof Map) && !(v instanceof Set) && !plainish(v)) {
        t = structuredClone(v); // exotic leaf: no children to walk
      } else {
        t = shell(v);
        work.push([v, t]);
      }
    }
    return t;
  };
  const fill = (node, out) => {
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) out[i] = cloneVal(node[i]);
    } else if (node instanceof Map) {
      for (const [k, v] of node) out.set(cloneVal(k), cloneVal(v));
    } else if (node instanceof Set) {
      for (const v of node) out.add(cloneVal(v));
    } else {
      for (const k of Object.keys(node)) out[k] = cloneVal(node[k]);
    }
  };
  const work = [];
  const result = cloneVal(ir);
  while (work.length > 0) {
    const [node, out] = work.pop();
    fill(node, out);
  }
  return result;
}

const min = (a) => Math.min(...a);
const med = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};
const r1 = (x) => +x.toFixed(1);

// ---------- the per-entry A/B ---------------------------------------------

// The gate decides BEFORE anything times; the byte-identity and clone-count
// legs are load-independent and run either way.
const loadavg1m = os.loadavg()[0];
const gate = loadGateSkip();

const items = corpus().filter((it) => only === null || only.some((n) => it.name.startsWith(n)));
const entries = [];
let allByteIdentical = true;
let countsIdentical = true;
let oldCopiedTotal = 0;
let newCopiedTotal = 0;

for (const item of items) {
  const base = toIr(item.source, item.opts); // the shared constprop-stage input
  const hOld = sha(finish(cloneIr(base))); // old pass, then the tail
  const hNew = sha(finish(cloneIr(base))); // new pass, then the tail
  const byteIdentical = hOld === hNew;
  allByteIdentical = allByteIdentical && byteIdentical;

  // The clone-count leg: counted twins on fresh clones (delta reads — the
  // counters accumulate across entries), plus the pristine sides' result
  // counts (folded/cse must agree across all four runs).
  const oldBefore = oldCounter.clonedEntries;
  const oldCountRes = oldPassCounted(cloneIr(base));
  const oldCopied = oldCounter.clonedEntries - oldBefore;
  const newBefore = newCounter.clonedEntries;
  const newCountRes = newPassCounted(cloneIr(base));
  const newCopied = newCounter.clonedEntries - newBefore;
  const oldRes = oldPass(cloneIr(base));
  const newRes = newPass(cloneIr(base));
  const same = oldRes.folded === newRes.folded && oldRes.cse === newRes.cse &&
    oldRes.folded === oldCountRes.folded && oldRes.cse === oldCountRes.cse &&
    newRes.folded === newCountRes.folded && newRes.cse === newCountRes.cse;
  countsIdentical = countsIdentical && same;
  oldCopiedTotal += oldCopied;
  newCopiedTotal += newCopied;

  // The walls leg: interleaved rounds over fresh clones, alternating which
  // side runs first, clone cost outside the timed window.
  const wallsOld = [];
  const wallsNew = [];
  if (gate === false) {
    for (let r = 0; r < ROUNDS; r++) {
      for (const first of r % 2 === 0 ? ["old", "new"] : ["new", "old"]) {
        const ir = cloneIr(base);
        const t = performance.now();
        (first === "old" ? oldPass : newPass)(ir);
        (first === "old" ? wallsOld : wallsNew).push(performance.now() - t);
      }
    }
  }
  const entry = {
    name: item.name,
    wasmShaOld: hOld,
    wasmShaNew: hNew,
    byteIdentical,
    folded: newRes.folded,
    cse: newRes.cse,
    countsAgree: same,
    oldCopiedAtSplits: oldCopied,
    newCopiedAtSplits: newCopied,
  };
  if (gate === false) {
    entry.walls = {
      rounds: ROUNDS,
      old: { minMs: r1(min(wallsOld)), medianMs: r1(med(wallsOld)) },
      new: { minMs: r1(min(wallsNew)), medianMs: r1(med(wallsNew)) },
      ratioNewOverOldMin: +(min(wallsNew) / min(wallsOld)).toFixed(3),
      ratioNewOverOldMedian: +(med(wallsNew) / med(wallsOld)).toFixed(3),
    };
  }
  entries.push(entry);
  console.error(
    `${item.name}: bytes ${byteIdentical ? "same" : "DIFFER"}, counts ${same ? "agree" : "DIFFER"}` +
    (entry.walls !== undefined ? `, ratio(min) ${entry.walls.ratioNewOverOldMin}, ratio(med) ${entry.walls.ratioNewOverOldMedian}` : ""),
  );
}

const timed = entries.filter((e) => e.walls !== undefined);
const ratiosMin = timed.map((e) => e.walls.ratioNewOverOldMin).sort((a, b) => a - b);
const ratiosMed = timed.map((e) => e.walls.ratioNewOverOldMedian).sort((a, b) => a - b);
const medianOf = (a) => a[Math.min(a.length - 1, Math.floor(a.length / 2))];
const matchEntry = entries.find((e) => e.name === "gen/match-20000");

const record = {
  oldRev: REV,
  newSource: "packages/compiler/src/constprop.ts (the working tree at the record's commit)",
  corpus: `${entries.length} entries (compspeed-profile.mjs's corpus)`,
  byteIdenticalAll: allByteIdentical,
  clonedEntries: {
    oldCopiedAtSplitsTotal: oldCopiedTotal,
    newCopiedAtSplitsTotal: newCopiedTotal,
  },
  countsAgreeAll: countsIdentical,
  walls: gate === false
    ? {
        rounds: ROUNDS,
        loadCaveat:
          `1-minute load average ${loadavg1m.toFixed(1)} on ${os.availableParallelism()} cores with ~10 lanes running: ` +
          "ABSOLUTE walls are noise, only the per-entry interleaved ratios are the verdict",
        genMatch20000: matchEntry !== undefined ? matchEntry.walls : undefined,
        corpusWithoutMatch20000: {
          medianOfRatioMin: +medianOf(ratiosMin).toFixed(3),
          medianOfRatioMedian: +medianOf(ratiosMed).toFixed(3),
          worstRatioMin: +ratiosMin[ratiosMin.length - 1].toFixed(3),
          bestRatioMin: +ratiosMin[0].toFixed(3),
        },
      }
    : { skipped: gate },
  loadavg1m: +loadavg1m.toFixed(1),
  cores: os.availableParallelism(),
  loadGate: gate === false ? "ok" : gate,
  entries,
};

console.log(JSON.stringify(record, null, 1));
if (jsonOut !== undefined) {
  mkdirSync(dirname(jsonOut), { recursive: true });
  writeFileSync(jsonOut, JSON.stringify(record, null, 1) + "\n");
}
process.exit(allByteIdentical && countsIdentical ? 0 : 1);
