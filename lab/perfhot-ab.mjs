#!/usr/bin/env node
/**
 * Interleaved same-process A/B for the four perfhot cures (the audit's
 * compiler hot-path allocation findings), one driver for all four:
 *
 * 1. checker definite-assignment snapshots (statements.ts): the four loop
 *    entries' `new Set(assignedFlow)` copies become a restore journal — the
 *    body's additions are journaled and retracted at the exit.
 * 2. rc mention queries (rc.ts): `instrMentions` allocated a fresh mention
 *    list per query (`instrLocalMentions(instr).includes(local)`); it is now
 *    a per-kind membership switch.
 * 3. extern class queries (methods.ts): `externClassOfType` spread the
 *    declaration table per query; a def-keyed index answers with one lookup.
 * 4. sourcemap assembly (sourcemap.ts): `locateComposite` walked the files
 *    from index 0 per mapping site (now one binary search, `lineColOf`'s
 *    shape) and `embeddedSourceMapUrl` built base64 with per-group `out +=`
 *    (now a pre-sized byte buffer + chunked `String.fromCharCode`).
 *
 * Same verdict order as the constprop-cow corpus record (lab/results/constprop-cow-corpus.json):
 * 1. byte identity — per entry, each side rides its OWN complete dist tree
 *    (the pristine build snapshot at lab/.perfhot-old-dist vs the working
 *    tree's build) through the shipped `compile` (plain and sourcemap-
 *    embedded legs); wasm sha256, map JSON sha256 and the diagnostics JSON
 *    must agree on every entry.
 * 2. counts — the load-independent measure, per lever: instrumented twins
 *    (text-patched copies of the compiled modules, counters exported) run
 *    the same inputs; the old side's copies/spreads/allocations and the new
 *    side's journal ids/builds/probes land in the record.
 * 3. walls — per entry, min/median of ROUNDS interleaved rounds (which side
 *    goes first alternates per round): the check stage (findings 1 and 3),
 *    the RC insertion stage alone (finding 2, on a fresh deep clone of the
 *    RC-stage IR), and the map+URL builders on the std composite fixture
 *    (finding 4). Runs only when tools/load-gate.mjs's pre-flight says the
 *    machine may time, with the 1-minute load average named beside every
 *    number — the interleaved ratio is the verdict, no absolute wall is a
 *    claim.
 *
 * Usage:  node lab/perfhot-ab.mjs [--rounds N] [--json out] [--only name,name]
 *         [--no-walls]
 *
 * The OLD side is the pristine build of master 80a117a7a snapshotted at
 * lab/.perfhot-old-dist/dist (untracked, gitignored). To rebuild it: check
 * that revision out (a worktree serves), run the compiler package's build,
 * and copy its dist/ over the snapshot — the driver asserts the two trees
 * differ only in the four cured modules via its own byte-identity legs, so a
 * stale snapshot fails loudly instead of comparing against the wrong pass.
 */

import { performance } from "node:perf_hooks";
import { readFileSync, writeFileSync, mkdirSync, unlinkSync, readdirSync } from "node:fs";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import os from "node:os";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const NEW_DIST = join(ROOT, "packages/compiler/dist");
const OLD_DIST = join(ROOT, "lab/.perfhot-old-dist/dist");

const args = process.argv.slice(2);
let ROUNDS = 5;
let jsonOut = join(ROOT, "lab/results/perfhot-four.json");
let only = null;
let noWalls = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--rounds") ROUNDS = Number(args[++i]);
  else if (args[i] === "--json") jsonOut = args[++i];
  else if (args[i] === "--only") only = args[++i].split(",");
  else if (args[i] === "--no-walls") noWalls = true;
}

const sha = (b) => createHash("sha256").update(b).digest("hex");

// ---------- the two sides ---------------------------------------------------

const side = async (dist) => {
  const src = (p) => join(dist, "src", p);
  const load = async (p) => import(src(p));
  return {
    dist,
    parser: await load("parser.js"),
    checker: await load("checker.js"),
    project: await load("project.js"),
    lower: await load("lower.js"),
    tailrec: await load("tailrec.js"),
    inline: await load("inline.js"),
    devirt: await load("devirt.js"),
    rc: await load("rc.js"),
    emit: await load("wasm/emit.js"),
    index: await load("index.js"),
  };
};
const OLD = await side(OLD_DIST);
const NEW = await side(NEW_DIST);

// ---------- the instrumented twins (counts leg) -----------------------------

/**
 * A text-patched copy of one compiled module, written BESIDE the original so
 * its relative imports resolve; a patched checker composition redirects the
 * two mixin imports at their counted twins (the composition imports
 * `./checker/statements.js` by specifier). Every patch asserts its anchor
 * count, so a tsc output shape change fails loudly instead of counting
 * nothing. The counter definitions name what they export.
 */
const twins = [];
function twinOf(dist, relPath, patches, counterName, counterDefs) {
  const original = readFileSync(join(dist, relPath), "utf8");
  let out = counterDefs + "\n" + original;
  for (const [anchor, replacement, expected] of patches) {
    const count = out.split(anchor).length - 1;
    if (count !== expected) {
      throw new Error(`twin patch anchor hit ${count}x (wanted ${expected}): ${anchor.slice(0, 60)} in ${relPath}`);
    }
    out = out.split(anchor).join(replacement);
  }
  const twinPath = join(dist, relPath.replace(/\.js$/, ".counted.js"));
  writeFileSync(twinPath, out + `\nexport { ${counterName} };`);
  twins.push(twinPath);
  return twinPath;
}
process.on("exit", () => {
  for (const f of twins) {
    try { unlinkSync(f); } catch {}
  }
});

const COUNT_SET_PRELUDE =
  "const __flowCount = { snapshots: 0, copies: 0, pushes: 0, ids: 0 };\n" +
  "class __CountingSet extends Set {\n" +
  "  constructor(src) {\n" +
  "    if (src === undefined) { super(); return; }\n" +
  "    super(src);\n" +
  "    __flowCount.snapshots += 1;\n" +
  "    __flowCount.copies += src.size;\n" +
  "  }\n" +
  "}\n";

// The checker twins: statements (the finding-1 lever) + methods (finding 3)
// in one counted composition per side. Returns { parse, checkModule } whose
// runs are instrumented; the counter objects ride the twin modules.
const checkerTwin = async (dist, which) => {
  const statementsPatches = which === "old"
    ? [
        ["new Set(this.assignedFlow)", "new __CountingSet(this.assignedFlow)", 4],
      ]
    : [
        ["journal.ids.push(local.id);", "journal.ids.push(local.id); __flowCount.ids += 1;", 1],
        [
          "this.assignedFlowJournals.push({ entry: this.assignedFlow, ids: [] });",
          "this.assignedFlowJournals.push({ entry: this.assignedFlow, ids: [] }); __flowCount.pushes += 1;",
          1,
        ],
      ];
  const statementsTwinPath = twinOf(dist, "src/checker/statements.js", statementsPatches, "__flowCount", COUNT_SET_PRELUDE);
  const methodsPatches = which === "old"
    ? [
        [
          "const cls = [...this.externClasses.values()].find((c) => c.type.def === recvType.def);",
          "const cls = (__mCount.spreads += 1, [...this.externClasses.values()].find((c) => c.type.def === recvType.def));",
          1,
        ],
        [
          "return [...this.externClasses.values()].find((c) => c.type.def === type.def);",
          "return (__mCount.spreads += 1, [...this.externClasses.values()].find((c) => c.type.def === type.def));",
          1,
        ],
      ]
    : [
        ["this.externClassByDef = index;", "this.externClassByDef = (__mCount.builds += 1, index);", 1],
        [
          "const cls = this.externClassIndex().get(recvType.def);",
          "const cls = (__mCount.gets += 1, this.externClassIndex().get(recvType.def));",
          1,
        ],
        [
          "return this.externClassIndex().get(type.def);",
          "return (__mCount.gets += 1, this.externClassIndex().get(type.def));",
          1,
        ],
      ];
  const methodsPath = twinOf(dist, "src/checker/methods.js", methodsPatches, "__mCount", "const __mCount = { spreads: 0, gets: 0, builds: 0 };\n");
  const compPath = join(dist, "src/checker.counted.js");
  const comp = readFileSync(join(dist, "src/checker.js"), "utf8")
    .replace('from "./checker/statements.js"', 'from "./checker/statements.counted.js"')
    .replace('from "./checker/methods.js"', 'from "./checker/methods.counted.js"');
  if (!comp.includes("checker/statements.counted.js") || !comp.includes("checker/methods.counted.js")) {
    throw new Error("checker composition twin: import redirects missed");
  }
  writeFileSync(compPath, comp);
  twins.push(compPath);
  const mod = await import(compPath);
  const parserMod = await import(join(dist, "src/parser.js"));
  const statementsMod = await import(statementsTwinPath);
  const methodsMod = await import(methodsPath);
  return {
    checkModule: mod.checkModule,
    parse: parserMod.parse,
    counters: { flow: statementsMod.__flowCount, methods: methodsMod.__mCount },
  };
};

const rcTwin = async (dist, which) => {
  const patches = which === "old"
    ? [
        [
          "return instrLocalMentions(instr).includes(local);",
          "__rCount.mentions += 1; __rCount.allocs += 1; return instrLocalMentions(instr).includes(local);",
          1,
        ],
      ]
    : [
        ["function instrMentions(instr, local) {", "function instrMentions(instr, local) {\n    __rCount.mentions += 1;", 1],
      ];
  const path = twinOf(dist, "src/rc.js", patches, "__rCount", "const __rCount = { mentions: 0, allocs: 0 };\n");
  const mod = await import(path);
  return { insertRc: mod.insertRc, counters: mod.__rCount };
};

const sourcemapTwin = async (dist, which) => {
  const patches = which === "old"
    ? [
        ["if (files[i].base <= offset)", "__sCount.steps += 1; if (files[i].base <= offset)", 1],
        ["function embeddedSourceMapUrl(map) {", "function embeddedSourceMapUrl(map) {\n    __sCount.urls += 1;", 1],
      ]
    : [
        ["if (files[mid].base <= offset)", "__sCount.probes += 1; if (files[mid].base <= offset)", 1],
        ["function embeddedSourceMapUrl(map) {", "function embeddedSourceMapUrl(map) {\n    __sCount.urls += 1;", 1],
      ];
  const path = twinOf(dist, "src/wasm/emit/sourcemap.js", patches, "__sCount", "const __sCount = { steps: 0, probes: 0, urls: 0 };\n");
  const mod = await import(path);
  return { buildWasmSourceMap: mod.buildWasmSourceMap, embeddedSourceMapUrl: mod.embeddedSourceMapUrl, counters: mod.__sCount };
};

const checkerCounted = {
  old: await checkerTwin(OLD_DIST, "old"),
  new: await checkerTwin(NEW_DIST, "new"),
};
const rcCounted = {
  old: await rcTwin(OLD_DIST, "old"),
  new: await rcTwin(NEW_DIST, "new"),
};
const sourcemapCounted = {
  old: await sourcemapTwin(OLD_DIST, "old"),
  new: await sourcemapTwin(NEW_DIST, "new"),
};

// ---------- the corpus (the compile-speed profile corpus, verbatim, + three
// ---------- generated fixtures for the cures' own shapes) -------------------

import { repoDependencyTable } from "../tools/package-catalog.mjs";
import { diskResolver } from "../tools/import-resolver.mjs";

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

/** The definite-assignment stress: many bindings ASSIGNED before the loops
 * (the old loop-entry snapshot copies the whole set at every loop construct —
 * the "statements x assigned-name-count" law), several sibling loops per
 * function so each one pays the copy again, if/else joins inside the bodies
 * (the body's set replacements), and deferred bindings assigned and read
 * inside a `for` body (the law the restore serves). Plain `let`s do not
 * enter the flow set — the explicit assignment pass before the loops is what
 * fills it. */
function flowLoopsSource() {
  const fns = [];
  const NF = 24;
  const NV = 48;
  for (let f = 0; f < NF; f++) {
    let s = `fn flow${f}() -> i32 {\n`;
    for (let v = 0; v < NV; v++) s += `  let mut v${v} = ${v};\n`;
    s += `  let mut acc = 0;\n`;
    s += `  let mut i = 0;\n`;
    // The assignment pass that fills the flow set: every binding explicitly
    // assigned before the first loop.
    for (let v = 0; v < NV; v++) s += `  v${v} = ${v} + ${f};\n`;
    s += `  acc = ${f};\n`;
    s += `  i = 0;\n`;
    // Ten sibling whiles and a for: each loop construct snapshots the
    // ~50-entry set on the old side; each body makes the same small additions
    // the journal retracts on the new side.
    for (const limit of [4, 8, 12, 16, 20, 24, 28, 32, 36, 40]) {
      s += `  while i < ${limit} {\n`;
      s += `    if acc > ${f + 3} {\n`;
      for (let v = 0; v < NV; v += 6) s += `      v${v} = v${v} + 1;\n`;
      s += `    } else {\n`;
      for (let v = 3; v < NV; v += 6) s += `      v${v} = v${v} - 1;\n`;
      s += `    }\n`;
      s += `    acc = acc + v0 + v${NV - 1};\n`;
      s += `    i += 1;\n`;
      s += `  }\n`;
    }
    s += `  let d0: i32;\n`;
    s += `  let d1: i32;\n`;
    s += `  let d2: i32;\n`;
    s += `  for k in 0..4 {\n`;
    s += `    d0 = k + ${f};\n`;
    s += `    d1 = acc;\n`;
    s += `    d2 = v${NV - 1};\n`;
    s += `    acc += d0 + d1 + d2;\n`;
    s += `  }\n`;
    s += `  acc\n`;
    s += `}\n`;
    fns.push(s);
  }
  let main = `fn main() -> i32 {\n  let mut t = 0;\n`;
  for (let f = 0; f < NF; f++) main += `  t += flow${f}();\n`;
  main += `  t\n}\n`;
  return fns.join("") + main;
}

/** The last-use move scan's stress: heap reads feeding consuming calls inside
 * branches (the treeMentions windows) with mut-call receivers (the borrowed-
 * call lookahead) — many statement groups per function so the scans' walls
 * are readable. */
function rcMovesSource() {
  const fns = [];
  const NF = 16;
  const NG = 40; // branch groups per while body
  for (let f = 0; f < NF; f++) {
    let s = `fn rcm${f}(mut a: Array[i32], mut b: Array[i32]) -> i32 {\n`;
    s += `  let mut t = ${f};\n`;
    s += `  let mut i = 0;\n`;
    s += `  let n = a.len();\n`;
    s += `  while i < n {\n`;
    for (let g = 0; g < NG; g++) {
      s += `    if t > ${100 + g} {\n`;
      s += `      t += a.get(i + ${g}) * 3 + b.get(i + ${g});\n`;
      s += `    } else if t > ${50 + g} {\n`;
      s += `      t -= a.get(i + ${g}) + b.get(i + ${g}) * 2;\n`;
      s += `    } else {\n`;
      s += `      t += a.get(i + ${g + 1}) - b.get(i + ${g + 1});\n`;
      s += `    }\n`;
      s += `    a.push(t);\n`;
      s += `    b.push(t + ${f + g});\n`;
    }
    s += `    i += 1;\n`;
    s += `  }\n`;
    s += `  t\n`;
    s += `}\n`;
    fns.push(s);
  }
  let main = `fn main() -> i32 {\n  let mut t = 0;\n`;
  main += `  let a: Array[i32] = Array.new();\n  let b: Array[i32] = Array.new();\n`;
  for (let f = 0; f < NF; f++) main += `  t += rcm${f}(a, b);\n`;
  main += `  t\n}\n`;
  return fns.join("") + main;
}

/** The extern-class query stress: one class, long stretches of handle
 * method calls, getter reads and setter writes — every one a def query. */
function externCallsSource() {
  let s = `extern "env" class El {
  new();
  fn width(self) -> i32;
  fn area(self) -> i32;
  get tag() -> i32;
  set tag(v: i32);
}

fn main() -> i32 {
  let mut el = El.new();
  let mut acc = 0;
`;
  // 600 straight-line query groups: each makes one method-call receiver
  // lookup, one getter lookup and one setter lookup.
  for (let g = 0; g < 600; g++) {
    s += `  acc += el.width() + el.area();\n`;
    s += `  el.tag = acc;\n`;
    s += `  acc += el.tag;\n`;
  }
  s += `  let mut i = 0;\n`;
  s += `  while i < 8 {\n`;
  s += `    acc += el.width();\n`;
  s += `    i += 1;\n`;
  s += `  }\n`;
  s += `  acc\n}\n`;
  return s;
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
    "arc-dial",
    "bytesio-format",
    "text-encodings",
    "heart-svg",
    "fixed-arrays",
    "nn-train",
    "video-write",
    "regex-log",
    "json",
    "word-frequency",
  ]) {
    const file = join(ROOT, "examples", `${ex}.rho`);
    addFile(`examples/${ex}`, file, {
      resolve: diskResolve,
      scopes: stdScope(join(ROOT, "examples")),
    });
  }

  addSource("gen/match-20000", loopMatchSource(20000), {});
  addSource("gen/flow-loops", flowLoopsSource(), {});
  addSource("gen/rc-moves", rcMovesSource(), {});
  addSource("gen/extern-calls", externCallsSource(), {});

  return items;
}

// ---------- the staged pipeline to the RC-stage input ------------------------

function toIr(S, source, opts) {
  let checked;
  if (opts?.resolve === undefined) {
    const parsed = S.parser.parse(source);
    checked = S.checker.checkModule(parsed.module, parsed.diagnostics, {});
  } else {
    const project = S.project.buildProject(source, opts);
    checked = project.check;
  }
  if (!checked.ok) {
    throw new Error(
      `check failed: ${checked.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
  }
  const ir = S.lower.lowerModule(checked, {
    debug: false,
    source,
    ...(opts?.path !== undefined ? { path: opts.path } : {}),
  });
  S.tailrec.eliminateTailRecursion(ir);
  S.inline.inlineFunctions(ir);
  S.devirt.devirtualizeCalls(ir);
  return ir;
}

/**
 * A deep clone with an explicit worklist (arrays, Maps and Sets clone into
 * real ones; plain objects shell-clone own keys; anything else falls back to
 * structuredClone as a leaf; the memo shares each node's clone). The AST and
 * the IR are plain data, so the clone is exact and sits outside every timed
 * window.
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

// ---------- the sourcemap composite fixture (finding 4's counts and walls) ---

/** Every std source on disk, in stable path order: the real multi-file
 * composite a sourcemap build rides (the module list concatenated, root
 * first), until minBytes of text. */
function stdCompositeFiles(minBytes) {
  const paths = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".rho")) paths.push(p);
    }
  };
  walk(join(ROOT, "packages", "std", "src"));
  paths.sort();
  const files = [];
  let base = 0;
  let total = 0;
  for (const p of paths) {
    const source = readFileSync(p, "utf8");
    files.push({ path: p.slice(ROOT.length + 1), base, source });
    base += source.length;
    total += source.length;
    if (total >= minBytes) break;
  }
  return files;
}

/** Sites every STEP source chars, at ascending module offsets — the shape a
 * real build collects (one site per statement boundary). */
function compositeSites(files, step) {
  const sites = [];
  let at = 0;
  for (const f of files) {
    for (let src = f.base; src < f.base + f.source.length; src += step) {
      sites.push({ at, src });
      at += 8;
    }
  }
  return sites;
}

// ---------- helpers ----------------------------------------------------------

const min = (a) => Math.min(...a);
const med = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};
const r1 = (x) => +x.toFixed(1);
const r3 = (x) => +x.toFixed(3);
const diagJson = (diags) =>
  JSON.stringify(diags.map((d) => ({ s: d.severity, c: d.code, m: d.message, a: d.span?.start, b: d.span?.end })));

/** Median-of-ratios helpers over the timed entries. */
const medianOf = (a) => a[Math.min(a.length - 1, Math.floor(a.length / 2))];
const summarize = (rows, key) => {
  const timed = rows.filter((e) => e[key] !== undefined);
  if (timed.length === 0) return undefined;
  const ratiosMin = timed.map((e) => e[key].ratioNewOverOldMin).sort((a, b) => a - b);
  const ratiosMed = timed.map((e) => e[key].ratioNewOverOldMedian).sort((a, b) => a - b);
  return {
    entriesTimed: timed.length,
    medianOfRatioMin: r3(medianOf(ratiosMin)),
    medianOfRatioMedian: r3(medianOf(ratiosMed)),
    worstRatioMin: r3(ratiosMin[ratiosMin.length - 1]),
    bestRatioMin: r3(ratiosMin[0]),
  };
};

// ---------- the per-entry A/B ------------------------------------------------

const loadavg1m = os.loadavg()[0];
const gate = noWalls ? "skipped by flag" : (await import(join(ROOT, "tools/load-gate.mjs"))).loadGateSkip();

const items = corpus().filter((it) => only === null || only.some((n) => it.name.startsWith(n)));
const entries = [];
let allWasmSame = true;
let allMapsSame = true;
let allDiagsSame = true;

for (const item of items) {
  const row = { name: item.name };
  const compileOpts = {
    ...(item.opts ?? {}),
    source: item.source,
    path: item.opts?.path ?? "perfhot-ab.rho",
  };
  // The plain leg.
  const oldPlain = OLD.index.compile(item.source, compileOpts);
  const newPlain = NEW.index.compile(item.source, compileOpts);
  const diagsSame = diagJson(oldPlain.diagnostics) === diagJson(newPlain.diagnostics);
  const plainSame =
    oldPlain.ok === newPlain.ok &&
    oldPlain.ok === true &&
    sha(oldPlain.wasm) === sha(newPlain.wasm) &&
    diagsSame;
  row.wasmShaOld = oldPlain.ok ? sha(oldPlain.wasm) : "check-failed";
  row.wasmShaNew = newPlain.ok ? sha(newPlain.wasm) : "check-failed";
  row.byteIdentical = plainSame;
  row.diagnosticsIdentical = diagsSame;
  allWasmSame = allWasmSame && plainSame;
  allDiagsSame = allDiagsSame && diagsSame;
  // The sourcemap-embedded leg: the map rides the module as the
  // sourceMappingURL's base64, so the wasm bytes carry it — the JSON is
  // compared beside them.
  const smOpts = { ...compileOpts, build: { sourcemap: "embedded" } };
  const oldMap = OLD.index.compile(item.source, smOpts);
  const newMap = NEW.index.compile(item.source, smOpts);
  const mapSame =
    oldMap.ok === true &&
    oldMap.sourceMap !== undefined &&
    oldMap.sourceMap === newMap.sourceMap &&
    sha(oldMap.wasm) === sha(newMap.wasm) &&
    diagJson(oldMap.diagnostics) === diagJson(newMap.diagnostics);
  row.mapByteIdentical = mapSame;
  row.mapSha = oldMap.ok && oldMap.sourceMap !== undefined ? sha(oldMap.sourceMap).slice(0, 16) : undefined;
  allMapsSame = allMapsSame && mapSame;

  // The walls: interleaved rounds over fresh inputs, alternating which side
  // goes first.
  if (gate === false) {
    // The check stage (findings 1 and 3): a fresh AST per run, parse outside
    // the timed window where the stage split allows it (single-file entries
    // time checkModule alone; project entries time the shipped buildProject,
    // whose lex+parse share is identical on both sides).
    const checkWallsOld = [];
    const checkWallsNew = [];
    for (let r = 0; r < ROUNDS; r++) {
      for (const first of r % 2 === 0 ? ["old", "new"] : ["new", "old"]) {
        const S = first === "old" ? OLD : NEW;
        const t0 = performance.now();
        if (item.opts?.resolve === undefined) {
          const parsed = S.parser.parse(item.source);
          S.checker.checkModule(parsed.module, parsed.diagnostics, {});
        } else {
          S.project.buildProject(item.source, item.opts);
        }
        (first === "old" ? checkWallsOld : checkWallsNew).push(performance.now() - t0);
      }
    }
    row.checkWalls = {
      old: { minMs: r1(min(checkWallsOld)), medianMs: r1(med(checkWallsOld)) },
      new: { minMs: r1(min(checkWallsNew)), medianMs: r1(med(checkWallsNew)) },
      ratioNewOverOldMin: r3(min(checkWallsNew) / min(checkWallsOld)),
      ratioNewOverOldMedian: r3(med(checkWallsNew) / med(checkWallsOld)),
    };
    // The RC insertion stage (finding 2): the RC-stage input built once with
    // the NEW pipeline (the byte-identity legs prove the pipelines agree up
    // to emit), deep-cloned per run outside the timer.
    const rcInput = toIr(NEW, item.source, item.opts);
    const rcWallsOld = [];
    const rcWallsNew = [];
    for (let r = 0; r < ROUNDS; r++) {
      for (const first of r % 2 === 0 ? ["old", "new"] : ["new", "old"]) {
        const ir = cloneIr(rcInput);
        const t = performance.now();
        (first === "old" ? OLD.rc : NEW.rc).insertRc(ir);
        (first === "old" ? rcWallsOld : rcWallsNew).push(performance.now() - t);
      }
    }
    row.rcWalls = {
      old: { minMs: r1(min(rcWallsOld)), medianMs: r1(med(rcWallsOld)) },
      new: { minMs: r1(min(rcWallsNew)), medianMs: r1(med(rcWallsNew)) },
      ratioNewOverOldMin: r3(min(rcWallsNew) / min(rcWallsOld)),
      ratioNewOverOldMedian: r3(med(rcWallsNew) / med(rcWallsOld)),
    };
  }

  entries.push(row);
  console.error(
    `${item.name}: wasm ${row.byteIdentical ? "same" : "DIFFER"}, map ${row.mapByteIdentical ? "same" : "DIFFER"}` +
      (row.checkWalls !== undefined
        ? `, check ratio(min) ${row.checkWalls.ratioNewOverOldMin}, rc ratio(min) ${row.rcWalls.ratioNewOverOldMin}`
        : ""),
  );
}

// ---------- the counts leg (load-independent) --------------------------------

const counts = {};

// Finding 1: the checker's definite-assignment snapshots vs the restore
// journal. The flow-loops fixture rides each counted checker twin once
// (fresh AST per side; the twins' counters accumulate across uses, so every
// read takes the delta around its own run).
{
  const src = flowLoopsSource();
  const oldFlow = checkerCounted.old.counters.flow;
  const bOld = { snapshots: oldFlow.snapshots, copies: oldFlow.copies };
  const parsedOld = checkerCounted.old.parse(src);
  checkerCounted.old.checkModule(parsedOld.module, parsedOld.diagnostics, {});
  counts.checkerDefiniteAssignment = {
    fixture: "gen/flow-loops",
    oldSnapshotSets: oldFlow.snapshots - bOld.snapshots,
    oldEntriesCopied: oldFlow.copies - bOld.copies,
  };
  const newFlow = checkerCounted.new.counters.flow;
  const bNew = { pushes: newFlow.pushes, ids: newFlow.ids };
  const parsedNew = checkerCounted.new.parse(src);
  checkerCounted.new.checkModule(parsedNew.module, parsedNew.diagnostics, {});
  counts.checkerDefiniteAssignment.newJournalPushes = newFlow.pushes - bNew.pushes;
  counts.checkerDefiniteAssignment.newJournaledIds = newFlow.ids - bNew.ids;
}

// Finding 2: the rc mention queries. The fixture's RC-stage input rides the
// counted insertRc twins once each (fresh clones).
{
  const rcInput = toIr(NEW, rcMovesSource(), {});
  const oldR = rcCounted.old.counters;
  const bOld = { mentions: oldR.mentions, allocs: oldR.allocs };
  rcCounted.old.insertRc(cloneIr(rcInput));
  const newR = rcCounted.new.counters;
  const bNew = { mentions: newR.mentions, allocs: newR.allocs };
  rcCounted.new.insertRc(cloneIr(rcInput));
  counts.rcMentionQueries = {
    fixture: "gen/rc-moves",
    oldQueries: oldR.mentions - bOld.mentions,
    oldListAllocations: oldR.allocs - bOld.allocs,
    newQueries: newR.mentions - bNew.mentions,
    newListAllocations: newR.allocs - bNew.allocs,
  };
}

// Finding 3: the extern class queries. The fixture rides the counted checker
// twins once each.
{
  const src = externCallsSource();
  const oldM = checkerCounted.old.counters.methods;
  const bOld = oldM.spreads;
  const parsedOld = checkerCounted.old.parse(src);
  checkerCounted.old.checkModule(parsedOld.module, parsedOld.diagnostics, {});
  const newM = checkerCounted.new.counters.methods;
  const bNew = { builds: newM.builds, gets: newM.gets };
  const parsedNew = checkerCounted.new.parse(src);
  checkerCounted.new.checkModule(parsedNew.module, parsedNew.diagnostics, {});
  counts.externClassQueries = {
    fixture: "gen/extern-calls",
    oldTableSpreads: oldM.spreads - bOld,
    newIndexBuilds: newM.builds - bNew.builds,
    newIndexLookups: newM.gets - bNew.gets,
  };
}

// Finding 4: the sourcemap assembly. The std composite rides the counted
// map/URL twins once each, and the map and URL strings must agree exactly.
{
  const files = stdCompositeFiles(2_000_000);
  const sites = compositeSites(files, 16);
  const oldS = sourcemapCounted.old.counters;
  const bOld = { steps: oldS.steps, urls: oldS.urls };
  const mapOld = sourcemapCounted.old.buildWasmSourceMap(sites, files);
  const urlOld = sourcemapCounted.old.embeddedSourceMapUrl(mapOld);
  const newS = sourcemapCounted.new.counters;
  const bNew = { probes: newS.probes, urls: newS.urls };
  const mapNew = sourcemapCounted.new.buildWasmSourceMap(sites, files);
  const urlNew = sourcemapCounted.new.embeddedSourceMapUrl(mapNew);
  counts.sourcemapAssembly = {
    fixture: `std composite: ${files.length} files, ${files.reduce((a, f) => a + f.source.length, 0)} chars, ${sites.length} sites`,
    mapByteIdentical: mapOld === mapNew,
    urlByteIdentical: urlOld === urlNew,
    mapChars: mapNew.length,
    urlChars: urlNew.length,
    oldLinearSteps: oldS.steps - bOld.steps,
    oldUrlsBuilt: oldS.urls - bOld.urls,
    newBsearchProbes: newS.probes - bNew.probes,
    newUrlsBuilt: newS.urls - bNew.urls,
  };
  if (gate === false) {
    // The map+URL walls on the same fixture, interleaved; both builders read
    // their inputs, so the fixture is shared read-only.
    const wallsOld = [];
    const wallsNew = [];
    for (let r = 0; r < ROUNDS; r++) {
      for (const first of r % 2 === 0 ? ["old", "new"] : ["new", "old"]) {
        const t = performance.now();
        if (first === "old") {
          const m = sourcemapCounted.old.buildWasmSourceMap(sites, files);
          sourcemapCounted.old.embeddedSourceMapUrl(m);
        } else {
          const m = sourcemapCounted.new.buildWasmSourceMap(sites, files);
          sourcemapCounted.new.embeddedSourceMapUrl(m);
        }
        (first === "old" ? wallsOld : wallsNew).push(performance.now() - t);
      }
    }
    counts.sourcemapAssembly.walls = {
      rounds: ROUNDS,
      old: { minMs: r1(min(wallsOld)), medianMs: r1(med(wallsOld)) },
      new: { minMs: r1(min(wallsNew)), medianMs: r1(med(wallsNew)) },
      ratioNewOverOldMin: r3(min(wallsNew) / min(wallsOld)),
      ratioNewOverOldMedian: r3(med(wallsNew) / med(wallsOld)),
    };
  }
}

// ---------- the law probes (finding 1's error paths) -------------------------
// The corpus compiles clean; the definite-assignment law's refusals (E0202)
// are the restore's observable behavior, so a set of refusing programs rides
// both sides and the diagnostics must agree exactly.

function lawProbeSources() {
  const probes = [];
  // A loop body's assignment is never definite at the loop's exit: the read
  // after the loop refuses on both sides.
  probes.push([
    "loop-assign-read-after",
    `fn main() -> i32 {
  let d: i32;
  let mut i = 0;
  while i < 4 {
    d = i;
    i += 1;
  }
  d
}
`,
  ]);
  // Assigned inside the body, read in the body after the assignment: legal.
  probes.push([
    "loop-assign-read-inside",
    `fn main() -> i32 {
  let d: i32;
  let mut x = 0;
  let mut i = 0;
  while i < 4 {
    d = i;
    x += d;
    i += 1;
  }
  x
}
`,
  ]);
  // The re-journal trap: a match inside the loop drops the body assignment
  // from the arm join, a second assignment re-adds it; the read after the
  // loop must still refuse (the entry state never had the binding).
  probes.push([
    "loop-match-reassign-read-after",
    `fn main() -> i32 {
  let mut d: i32;
  let mut x = 0;
  let mut i = 0;
  while i < 4 {
    d = i;
    x += match i {
      0 => 1,
      _ => d,
    };
    d = x;
    i += 1;
  }
  d
}
`,
  ]);
  // Assigned on only one if/else side inside the loop, read after the loop:
  // the join refuses (not definite on every path through the body).
  probes.push([
    "loop-ifelse-half-assign-read-after",
    `fn main() -> i32 {
  let d: i32;
  let mut i = 0;
  while i < 4 {
    if i > 1 {
      d = i;
    } else {
      d = 0;
    }
    i += 1;
  }
  d
}
`,
  ]);
  // Nested loops: the inner body's assignment survives neither inner loop.
  probes.push([
    "nested-loop-assign-read-after",
    `fn main() -> i32 {
  let d: i32;
  let mut i = 0;
  while i < 4 {
    let mut j = 0;
    while j < 3 {
      d = j;
      j += 1;
    }
    i += 1;
  }
  d
}
`,
  ]);
  // Assigned before the loop, reassigned inside: the entry state's own mark
  // must survive the restore (the journal must not retract it), so the read
  // after the loop compiles.
  probes.push([
    "pre-assign-loop-reassign-read-after",
    `fn main() -> i32 {
  let mut d: i32;
  d = 1;
  let mut i = 0;
  while i < 4 {
    d = i;
    i += 1;
  }
  d
}
`,
  ]);
  // The for loop's law, the plain while's, the loop expression's and the
  // while-let's — each restore site refuses its own read-after.
  probes.push([
    "for-assign-read-after",
    `fn main() -> i32 {
  let d: i32;
  let mut x = 0;
  for k in 0..4 {
    d = k;
    x += d;
  }
  d
}
`,
  ]);
  probes.push([
    "loopexpr-assign-read-after",
    `fn main() -> i32 {
  let d: i32;
  let mut i = 0;
  let done = loop {
    d = i;
    i += 1;
    if i > 3 {
      break i;
    }
  };
  d
}
`,
  ]);
  probes.push([
    "whilelet-assign-read-after",
    `fn main() -> i32 {
  let d: i32;
  let s = "rho!";
  let mut it = 0;
  while let Some(c) = s.charAt(it) {
    d = 1;
    it += 1;
    if it > 1 {
      break;
    }
  }
  d
}
`,
  ]);
  return probes;
}

const probeRows = [];
let allProbesAgree = true;
for (const [name, src] of lawProbeSources()) {
  const oldRes = OLD.index.compile(src, { path: "perfhot-law-probe.rho" });
  const newRes = NEW.index.compile(src, { path: "perfhot-law-probe.rho" });
  const agree =
    oldRes.ok === newRes.ok &&
    diagJson(oldRes.diagnostics) === diagJson(newRes.diagnostics) &&
    (oldRes.ok === false || sha(oldRes.wasm) === sha(newRes.wasm));
  allProbesAgree = allProbesAgree && agree;
  probeRows.push({
    name,
    ok: oldRes.ok,
    agree,
    oldCodes: oldRes.diagnostics.map((d) => d.code ?? "").join(","),
  });
  console.error(`probe ${name}: ${agree ? "agree" : "DIFFER"} (${oldRes.diagnostics.length} diags)`);
}

// ---------- the record --------------------------------------------------------

const record = {
  oldRev: "80a117a7a",
  oldSource:
    "lab/.perfhot-old-dist (the pristine build of 80a117a7a; the two dist trees differ only in the four cured modules and their .d.ts)",
  newSource: "packages/compiler/src (the working tree at the record's commit)",
  corpus: `${entries.length} entries (the compile-speed profile corpus + gen/flow-loops, gen/rc-moves, gen/extern-calls)`,
  byteIdenticalAll: allWasmSame,
  sourcemapByteIdenticalAll: allMapsSame,
  diagnosticsIdenticalAll: allDiagsSame,
  lawProbes: { allAgree: allProbesAgree, probes: probeRows },
  counts,
  walls: gate === false
    ? {
        rounds: ROUNDS,
        loadCaveat:
          `1-minute load average ${loadavg1m.toFixed(1)} on ${os.availableParallelism()} cores: ` +
          "ABSOLUTE walls are noise, only the per-entry interleaved ratios are the verdict",
        checkStage: summarize(entries, "checkWalls"),
        rcStage: summarize(entries, "rcWalls"),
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
process.exit(allWasmSame && allMapsSame && allDiagsSame && allProbesAgree ? 0 : 1);
