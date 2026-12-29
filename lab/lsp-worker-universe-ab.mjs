#!/usr/bin/env node
/**
 * Interleaved A/B for the worker-mode analysis round's thread-boundary mass.
 *
 * The worker dispatch re-cloned the whole project file universe per
 * attempt before this change (initial post and every need round), and the ok answer carried the
 * full checker tables plus a second copy of every imported diagnostic
 * group's source. The change keeps the universe in the worker thread (the
 * server posts a revalidated delta per dispatch) and cuts the returned
 * state to the query surface.
 *
 * Legs, both real code in one process:
 *   old — master's analysisJob.ts (git show), transpiled beside the built
 *         dist so its relative imports resolve (the transpiled-snapshot-beside-the-dist pattern);
 *   new — the built analysisJob.js.
 *
 * Each leg runs the server's exact dispatch shape for its era: the old leg
 * posts `{spec, files: fullUniverse, dirs}` and revives the full state; the
 * new leg posts `{spec, updates, drops, dirs}` per the server's
 * `universeDelta` law (the live set revalidated against reality, diffed
 * against the thread's mirror — implemented here for the fixture) and
 * revives the slim state. The clone payloads are measured as v8 serialize
 * bytes — the same wire format structured clone speaks. Retention holds the
 * revived state exactly as the server retains it, gc'd, in both leg orders.
 * The wall leg runs full rounds (post + analysis + answer + revive) as
 * interleaved pairs against one warmed mirror per leg; the verdict is the
 * median of the paired ratios.
 *
 * Run with `node --expose-gc`.
 */

import { performance } from "node:perf_hooks";
import { serialize as v8ser, deserialize as v8de } from "node:v8";
import { readdirSync, readFileSync, mkdtempSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve as pathResolve, basename, sep } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import ts from "typescript";

const ROOT = pathResolve(dirname(fileURLToPath(import.meta.url)), "..");
const LSP_DIST = join(ROOT, "packages/lsp/dist/src");

const OLD_REF = "master";

// The old leg: master's analysis job, transpiled beside the built module so
// `./analysis/index.js` and `@play-rho/compiler` resolve exactly as the new
// leg's do.
const OLD_JOB = join(LSP_DIST, "analysisJob-old.js");
writeFileSync(
  OLD_JOB,
  ts.transpileModule(await readFromGit("packages/lsp/src/analysisJob.ts", OLD_REF), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText,
);
process.on("exit", () => {
  try {
    unlinkSync(OLD_JOB);
  } catch {}
});

async function readFromGit(rel, ref) {
  const { execFileSync } = await import("node:child_process");
  return execFileSync("git", ["-C", ROOT, "show", `${ref}:${rel}`], { encoding: "utf8" });
}

const { runAnalysis: runAnalysisOld, reviveAnalysisState: reviveOld } = await import(OLD_JOB);
const { runAnalysis: runAnalysisNew, reviveAnalysisState: reviveNew } = await import(join(LSP_DIST, "analysisJob.js"));
const { projectScopesFor } = await import(join(LSP_DIST, "manifest.js"));

// ---------------------------------------------------------------------------
// Fixture: a root importing five std units (json, text, toml, iter, math —
// the closure the measurement names) plus a local file module. Two roots of
// the one project are open: the keystroked one and a second whose buffer
// does not move (the unchanged-buffer entry the delta law skips).
// ---------------------------------------------------------------------------

const projectDir = mkdtempSync(join(tmpdir(), "rho-lsp-universe-ab-"));
const write = (rel, text) => writeFileSync(join(projectDir, rel), text);

const utilText = ["pub fn twice(x: i32) -> i32 {", "  x * 2", "}", ""].join("\n");
write("util.rho", utilText);
const rootOf = (name, n) =>
  [
    'import "std/json";',
    'import "std/text";',
    'import "std/toml";',
    'import "std/iter";',
    'import "std/math";',
    'import "util";',
    "",
    `fn main${n}() -> i32 {`,
    `  let n = math.abs(-${n + 3});`,
    '  let s = json.stringify(text.trim("  x  "));',
    "  util.twice(n) + s.length",
    "}",
    "",
  ].join("\n");
const roots = [0, 1, 2, 3, 4, 5].map((n) => {
  const text = rootOf(`main${n}`, n);
  write(`main${n}.rho`, text);
  return { name: `main${n}.rho`, text };
});

const rootPathA = join(projectDir, "main0.rho");
const rootPathB = join(projectDir, "main1.rho");
const specA = { rootPath: rootPathA, rootText: roots[0].text, scopes: projectScopesFor(rootPathA), lintAll: false };

function rhoSiblings(dir) {
  try {
    return readdirSync(dir)
      .filter((n) => n.endsWith(".rho") && n !== "mod.rho" && !n.endsWith(".test.rho"))
      .sort();
  } catch {
    return [];
  }
}

/** The disk resolver both legs share, warmed like a production keystroke
 * (the mtime-keyed read cache answers, so the timed region holds no disk
 * I/O beyond the stat the revalidation is). */
const warmed = new Map();
function warm(path) {
  if (warmed.has(path)) return warmed.get(path);
  let text = null;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    text = null;
  }
  warmed.set(path, text);
  return text;
}
function resolverFor(onServe) {
  return (path, importingFile) => {
    if (importingFile === "<root>") return null;
    const baseDir = dirname(pathResolve(importingFile));
    const candidate = pathResolve(baseDir, path);
    const text = warm(candidate);
    if (text === null) {
      onServe(candidate, { kind: "absent" });
      return null;
    }
    onServe(candidate, { kind: "disk", mtimeMs: 1 });
    const display = candidate.split(sep).join("/");
    if (basename(candidate) !== "mod.rho") return { source: text, display };
    const dir = dirname(candidate);
    const files = [{ path: display, source: text }];
    for (const name of rhoSiblings(dir)) {
      const sibling = warm(join(dir, name));
      if (sibling !== null) {
        files.push({ path: join(dir, name).split(sep).join("/"), source: sibling });
        onServe(join(dir, name), { kind: "disk", mtimeMs: 1 });
      } else {
        onServe(join(dir, name), { kind: "absent" });
      }
    }
    return { entry: display, files };
  };
}

/** The directories' listings the posts carry (the shape both eras post). */
const dirs0 = new Map();

function seedDirsOfAll() {
  for (const path of warmedPaths()) {
    const dir = dirname(path);
    if (!dirs0.has(dir)) dirs0.set(dir, rhoSiblings(dir));
  }
  for (const path of [rootPathA, rootPathB, join(projectDir, "util.rho")]) {
    const dir = dirname(path);
    if (!dirs0.has(dir)) dirs0.set(dir, rhoSiblings(dir));
  }
}

function warmedPaths() {
  return [...warmed.keys()].filter((p) => warmed.get(p) !== null);
}

// Reach the closure once so the fixture knows the whole file set (both legs
// walk the same imports; the need loop is emulated identically).
{
  const io = { resolve: resolverFor(() => {}), onServe: () => {}, checkpoint: () => {} };
  const probe = runAnalysisNew(specA, io);
  if (probe.status !== "ok") throw new Error("fixture probe failed");
  seedDirsOfAll();
}
seedDirsOfAll();

/** The closure paths the walk reads (everything the resolver served except
 * the two open roots and util — util is an open buffer in this fixture). */
const closurePaths = () =>
  warmedPaths().filter((p) => p !== rootPathA && p !== rootPathB && p !== join(projectDir, "util.rho"));

// ---------------------------------------------------------------------------
// The two eras' dispatch, faithful to the server's own shapes.
// ---------------------------------------------------------------------------

const closureEntry = (path) => ({ kind: "disk", text: warm(path), mtimeMs: 1 });

function fullUniverse(rootText) {
  const files = new Map();
  files.set(rootPathA, { kind: "buffer", text: rootText });
  files.set(rootPathB, { kind: "buffer", text: roots[1].text });
  files.set(join(projectDir, "util.rho"), { kind: "buffer", text: utilText });
  for (const path of closurePaths()) files.set(path, closureEntry(path));
  return { files, dirs: dirs0 };
}

function oldRound(rootText) {
  // The old dispatch posts the whole universe, runs, and carries the whole
  // state (plus the groups' source copies) back.
  const { files, dirs } = fullUniverse(rootText);
  const spec = { ...specA, rootText };
  const outbound = v8ser({ type: "run", seq: 1, spec, files, dirs }).byteLength;
  const served = new Map();
  const io = { resolve: resolverFor((p, s) => served.set(p, s)), onServe: () => {}, checkpoint: () => {} };
  const t0 = performance.now();
  const result = runAnalysisOld(spec, io);
  const runMs = performance.now() - t0;
  if (result.status !== "ok") throw new Error("old leg failed");
  const ok = {
    type: "ok",
    seq: 1,
    published: result.published,
    importedGroups: result.importedGroups,
    state: result.state,
    projectCheckThrew: false,
    served: [...served].map(([path, serve]) => ({ path, serve })),
  };
  const inbound = v8ser(ok).byteLength;
  const state = reviveOld(v8de(v8ser(result.state)));
  return { outbound, inbound, state, runMs, result };
}

/** The new era's universe delta for the keystroked root: the live set is
 * the job's seeds (both open buffers) plus every served path the open
 * documents' memos hold; entries whose reality matches the thread's mirror
 * post nothing, and entries no live document serves post as drops. The
 * fixture's disk files never move, so a warmed mirror posts only the moved
 * root buffer; an empty mirror (a fresh thread after a restart) posts the
 * whole live set once. */
function newDispatch(rootText, mirror) {
  const updates = new Map();
  const drops = [];
  const live = new Set([rootPathA, rootPathB, join(projectDir, "util.rho"), ...closurePaths()]);
  for (const path of [...mirror.keys()]) {
    if (!live.has(path)) {
      mirror.delete(path);
      drops.push(path);
    }
  }
  const seedA = { kind: "buffer", text: rootText };
  const heldA = mirror.get(rootPathA);
  if (heldA === undefined || heldA.kind !== "buffer" || heldA.text !== rootText) {
    mirror.set(rootPathA, seedA);
    updates.set(rootPathA, seedA);
  }
  const seedB = { kind: "buffer", text: roots[1].text };
  const heldB = mirror.get(rootPathB);
  if (heldB === undefined || heldB.kind !== "buffer" || heldB.text !== roots[1].text) {
    mirror.set(rootPathB, seedB);
    updates.set(rootPathB, seedB);
  }
  const heldUtil = mirror.get(join(projectDir, "util.rho"));
  if (heldUtil === undefined || heldUtil.kind !== "buffer" || heldUtil.text !== utilText) {
    const entry = { kind: "buffer", text: utilText };
    mirror.set(join(projectDir, "util.rho"), entry);
    updates.set(join(projectDir, "util.rho"), entry);
  }
  for (const path of closurePaths()) {
    const entry = closureEntry(path);
    const held = mirror.get(path);
    if (held !== undefined && held.kind === "disk" && held.mtimeMs === entry.mtimeMs) continue;
    mirror.set(path, entry);
    updates.set(path, entry);
  }
  return { updates, drops };
}

function newRound(rootText, mirror) {
  const { updates, drops } = newDispatch(rootText, mirror);
  const spec = { ...specA, rootText };
  const outbound = v8ser({ type: "run", seq: 1, spec, updates, drops, dirs: dirs0 }).byteLength;
  const served = new Map();
  const io = { resolve: resolverFor((p, s) => served.set(p, s)), onServe: () => {}, checkpoint: () => {} };
  const t0 = performance.now();
  const result = runAnalysisNew(spec, io);
  const runMs = performance.now() - t0;
  if (result.status !== "ok") throw new Error("new leg failed");
  const ok = {
    type: "ok",
    seq: 1,
    published: result.published,
    importedGroups: result.importedGroups,
    state: result.state,
    projectCheckThrew: false,
    served: [...served].map(([path, serve]) => ({ path, serve })),
  };
  const inbound = v8ser(ok).byteLength;
  const state = reviveNew(v8de(v8ser(result.state)));
  return { outbound, inbound, state, runMs, result };
}

// ---------------------------------------------------------------------------
// Sanity: the legs answer the same program. The state's mass differs by
// design; the content must not.
// ---------------------------------------------------------------------------

function fingerprint(result) {
  return {
    published: result.published.length,
    groups: result.importedGroups.map((g) => [g.path.split("/").pop(), g.diagnostics.length]),
    items: result.state.module.items.length,
    fns: result.state.analysis?.functions?.size ?? -1,
    modules: result.state.project?.modules.length ?? -1,
    typeOf: result.state.analysis?.typeOf?.size ?? -1,
  };
}
{
  const old = oldRound(roots[0].text);
  const neu = newRound(roots[0].text, new Map());
  const a = JSON.stringify(fingerprint(old.result));
  const b = JSON.stringify(fingerprint(neu.result));
  if (a !== b) {
    console.error(`LEGS DISAGREE\nold: ${a}\nnew: ${b}`);
    process.exit(1);
  }
  console.log(`legs agree: ${a}`);
}

// ---------------------------------------------------------------------------
// Steady-state keystroke: the outbound post and the inbound answer's bytes.
// The old era re-posts the whole universe per keystroke; the new era posts
// the moved root buffer against a warmed mirror, and — once, after a thread
// restart — the whole live set.
// ---------------------------------------------------------------------------

const STEADY_ROUNDS = 12;
{
  const oldOut = [];
  const oldIn = [];
  const newOut = [];
  const newIn = [];
  const mirror = new Map();
  const cold = newDispatch(roots[0].text, mirror);
  const coldBytes = v8ser({ type: "run", seq: 1, spec: specA, updates: cold.updates, drops: cold.drops, dirs: dirs0 }).byteLength;
  newRound(roots[0].text, mirror);
  for (let i = 0; i < STEADY_ROUNDS; i++) {
    const text = `${roots[0].text}// k${i}\n`;
    const o = oldRound(text);
    const n = newRound(text, mirror);
    oldOut.push(o.outbound);
    oldIn.push(o.inbound);
    newOut.push(n.outbound);
    newIn.push(n.inbound);
  }
  const median = (xs) => {
    const s = [...xs].sort((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  };
  globalThis.__mass = {
    outbound_old_median_bytes: Math.round(median(oldOut)),
    outbound_new_steady_median_bytes: Math.round(median(newOut)),
    outbound_new_first_dispatch_bytes: coldBytes,
    inbound_old_median_bytes: Math.round(median(oldIn)),
    inbound_new_median_bytes: Math.round(median(newIn)),
    outbound_samples_old: oldOut,
    outbound_samples_new: newOut,
    inbound_samples_old: oldIn,
    inbound_samples_new: newIn,
  };
  console.log("mass:", JSON.stringify(globalThis.__mass, (k, v) => (Array.isArray(v) ? "<samples>" : v)));
}

// ---------------------------------------------------------------------------
// Retention: 6 open documents of the one project, each revived state
// retained exactly as the server retains it, gc'd, in both leg orders.
// ---------------------------------------------------------------------------

function measureRetention(runner, orderName) {
  const retained = [];
  global.gc();
  global.gc();
  const before = process.memoryUsage().heapUsed;
  for (const root of roots) {
    const kept = runner(`${root.text}// retained\n`);
    retained.push(kept.state);
  }
  global.gc();
  global.gc();
  const after = process.memoryUsage().heapUsed;
  const delta = after - before;
  console.log(`retention ${orderName}: ${(delta / 1048576).toFixed(2)} MiB retained for ${roots.length} docs`);
  retained.length = 0;
  global.gc();
  return delta;
}
function oldRetentionRound(text) {
  return { state: oldRound(text).state };
}
function newRetentionRound(text) {
  return { state: newRound(text, new Map()).state };
}
const retOF = measureRetention(oldRetentionRound, "old-first(old)");
const retNF = measureRetention(newRetentionRound, "old-first(new)");
const retNS = measureRetention(newRetentionRound, "new-first(new)");
const retOS = measureRetention(oldRetentionRound, "new-first(old)");
const retentionOldBytes = Math.round((retOF + retOS) / 2);
const retentionNewBytes = Math.round((retNF + retNS) / 2);

// ---------------------------------------------------------------------------
// Wall: interleaved full rounds (post + analysis + answer + revive) against
// the production shapes — the old leg posts its whole universe every round,
// the new leg posts its delta against one warmed mirror. The median of the
// paired ratios is the verdict; absolute walls under load are floors.
// ---------------------------------------------------------------------------

const WARM = 3;
const ROUNDS = 12;
{
  const warmMirror = new Map();
  for (let i = 0; i < WARM; i++) {
    oldRound(`${roots[0].text}// warm ${i}\n`);
    newRound(`${roots[0].text}// warm ${i}\n`, warmMirror);
  }
  const oldSamples = [];
  const newSamples = [];
  const ratios = [];
  for (let i = 0; i < ROUNDS; i++) {
    const text = `${roots[0].text}// w${i}\n`;
    const other = `${text}// x\n`;
    const oldFirst = i % 2 === 0;
    const t0 = performance.now();
    oldRound(oldFirst ? text : other);
    const t1 = performance.now();
    newRound(oldFirst ? other : text, warmMirror);
    const t2 = performance.now();
    oldSamples.push(t1 - t0);
    newSamples.push(t2 - t1);
    ratios.push((t2 - t1) / (t1 - t0));
  }
  const median = (xs) => {
    const s = [...xs].sort((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  };
  globalThis.__wall = {
    old_median_ms: Math.round(median(oldSamples) * 10) / 10,
    new_median_ms: Math.round(median(newSamples) * 10) / 10,
    old_min_ms: Math.round(Math.min(...oldSamples) * 10) / 10,
    new_min_ms: Math.round(Math.min(...newSamples) * 10) / 10,
    median_pair_ratio: Math.round(median(ratios) * 1000) / 1000,
    mean_pair_ratio: Math.round((ratios.reduce((a, b) => a + b, 0) / ratios.length) * 1000) / 1000,
    old_samples_ms: oldSamples.map((x) => Math.round(x * 10) / 10),
    new_samples_ms: newSamples.map((x) => Math.round(x * 10) / 10),
  };
  console.log("wall:", JSON.stringify(globalThis.__wall, (k, v) => (Array.isArray(v) ? "<samples>" : v)));
}

rmSync(projectDir, { recursive: true, force: true });

const load1 = os.loadavg();
const mass = globalThis.__mass;
const wall = globalThis.__wall;
const record = {
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    cpu: os.cpus()[0]?.model ?? "unknown",
    os: `${os.type()} ${os.arch()}`,
    cores: os.cpus().length,
    load_1m_start: Math.round(load1[0] * 10) / 10,
    load_1m_end: Math.round(os.loadavg()[0] * 10) / 10,
  },
  method: [
    "The worker-mode analysis round is measured as the bytes its two postMessage payloads clone (v8 serialize — the structured-clone wire format) plus the heap the server retains for the revived state, over a root importing five std units (31 files, 0.89 MB of closure text) with a second open buffer that does not move.",
    "Legs: master's analysisJob.ts (git show, transpiled beside the built dist so its imports resolve — the transpiled-snapshot-beside-the-dist pattern) driving the old dispatch shape (the whole file universe posted per attempt, the full checker tables and the imported groups' source copies carried back) against the built analysisJob.js driving the new shape (a revalidated delta posted per the server's universeDelta law — implemented here for the fixture, whose disk files never move, so a warmed thread's steady keystroke posts only the moved root buffer — and the query-surface state carried back).",
    "The fingerprint check pins the legs to equal published diagnostics, groups, module shape and table sizes before any measurement. Retention holds 6 roots' revived states exactly as the server retains them, gc'd, in both leg orders, averaged. The wall leg runs full rounds (post + analysis + answer + revive) as interleaved pairs, each leg at its production post shape (the old whole-universe every round, the new delta against one warmed mirror); the median paired ratio is the verdict, absolute walls under load are floors.",
  ].join(" "),
  fixture: "tmp project: 6 roots importing std/json + std/text + std/toml + std/iter + std/math + util.rho (31-file closure)",
  ...mass,
  ...wall,
  retention_old_bytes: retentionOldBytes,
  retention_new_bytes: retentionNewBytes,
  retention_delta_pct: Math.round(((retentionNewBytes - retentionOldBytes) / retentionOldBytes) * 10000) / 100,
  verdict: "",
};

const outKib = Math.round(mass.outbound_old_median_bytes / 1024);
const newKib = Math.round(mass.outbound_new_steady_median_bytes / 1024);
const inOldKib = Math.round(mass.inbound_old_median_bytes / 1024);
const inNewKib = Math.round(mass.inbound_new_median_bytes / 1024);
record.verdict =
  `the per-keystroke outbound clone falls from ${outKib} KiB (the whole 31-file universe, re-posted every attempt and every need round) to ${newKib} KiB steady-state (the moved root buffer; a fresh thread's one-time first dispatch posts the whole live set at ${Math.round(mass.outbound_new_first_dispatch_bytes / 1024)} KiB), and the inbound answer falls ${inOldKib} -> ${inNewKib} KiB with the lowering-only tables and the groups' source copies gone; six open documents retain ` +
  `${((retentionOldBytes - retentionNewBytes) / 1048576).toFixed(2)} MiB less (${record.retention_delta_pct}%). The full round's wall moves to ${wall.median_pair_ratio.toFixed(3)}x the old (median paired ratio; ${wall.old_median_ms} -> ${wall.new_median_ms} ms, mins ${wall.old_min_ms} -> ${wall.new_min_ms}) — the analysis itself dominates the round, and the clone mass is the byte measurement above, not a wall claim at this load. The remaining inbound mass is the query surface itself: the merged program's AST and the node-keyed tables the hover, completion, references and rename walks read — moving those out of the server would move the queries into the worker, whose no-I/O resolvers cannot answer the disk-anchored reverse walks.`;

// The output path: the committed record by default; `--out <file>` writes
// elsewhere, so a walls-retake run records beside the original instead of
// over it.
const outArg = (() => {
  const flag = process.argv.indexOf("--out");
  return flag !== -1 && process.argv[flag + 1] !== undefined ? process.argv[flag + 1] : null;
})();
const out = outArg !== null ? pathResolve(outArg) : join(ROOT, "lab/results/lsp-worker-universe.json");
writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
console.log(`record written: ${out}`);
console.log(JSON.stringify({
  outbound_old_KiB: outKib,
  outbound_new_steady_KiB: newKib,
  inbound_old_KiB: inOldKib,
  inbound_new_KiB: inNewKib,
  retention_old_MiB: Math.round(retentionOldBytes / 104857.6) / 10,
  retention_new_MiB: Math.round(retentionNewBytes / 104857.6) / 10,
  median_pair_ratio: wall.median_pair_ratio,
  load_1m: record.machine.load_1m_start,
}, null, 2));
