#!/usr/bin/env node
/**
 * The walls re-take: one command that re-measures every committed wall record
 * in `lab/results/` on a quiet machine, honestly.
 *
 * The repo's committed measurement records were taken under parallel load —
 * several carry load labels of 12 to 104 — and their harnesses span several
 * conventions (lab/run.mjs, lab/compute-run.mjs, lab/rcvlen-ab.mjs,
 * lab/nocap-survey.mjs, lab/strascii-ab.mjs, lab/strhash/run.mjs,
 * lab/iterlazy/run.mjs, lab/compspeed-ab.mjs). This script is the harness
 * over the harnesses: it reads `lab/walls-ledger.json` (every record, the
 * script it rides, the era commits where the record is a before/after pair),
 * refuses to measure anything unless the machine is quiet, then re-runs each
 * row's own script — never a fork of its logic — and writes the refreshed
 * record under `lab/results/walls-retake/` beside a `<name>.quiet.json`
 * sidecar so quiet-machine numbers are distinguishable from loaded ones
 * forever. The original records are never overwritten; promoting a refreshed
 * record into its original's place is the operator's explicit step afterwards.
 *
 * THE QUIET GATE. Before any measurement, the same fixed-kernel calibration
 * the wall-pins guard uses (imported from
 * packages/compiler/dist/src/calibration.js — the calibration core the
 * wall-pins re-export, one source of truth for the kernel, the anchor and
 * the factor) must answer healthy, AND the 1-minute load
 * average must sit under the recipe's bar (lab/notes/wall-measurement-recipe.md:
 * load < 1.5). The calibration gate alone is not enough on desktop OSes that
 * privilege a foreground process: under same-priority burners the kernel can
 * hold ~1.0x while the machine is saturated (the guard's own header documents
 * the corner) — the loadavg check is what catches that shape here. On
 * refusal the script prints `machine not quiet (calibration X.XXx, load
 * Y.YY)` and exits 2 WITHOUT writing anything, so it is safe to run anytime:
 *
 *   node lab/walls-retake.mjs --gate   # check only: exit 0 quiet, exit 2 not
 *   node lab/walls-retake.mjs          # the full gated run
 *   node lab/walls-retake.mjs --only strascii   # subset by record substring
 *   node lab/walls-retake.mjs --list   # print the ledger, measure nothing
 *
 * THE OUT PATHS. `{out}` substitutes the refreshed record's absolute path in
 * lab/results/walls-retake/ — the convention of every --out/--json/--out-dir
 * flag that resolves or writes its argument verbatim takes. The run.mjs
 * family (lab/run.mjs, lab/compute-run.mjs) and lab/libbudget.mjs instead
 * join their tree's lab/ (libbudget: the repo root) onto a RELATIVE
 * argument, so those rows write the literal `results/walls-retake/<record>`
 * (libbudget: `lab/results/walls-retake/<record>`); in an era worktree that
 * literal lands inside the era tree, and the runner carries the written
 * record out before the cleanup removes the worktrees. `{era:name}`
 * substitutes the era's compiler dist; `{eraPath:name}` the era worktree's
 * own root, for the harnesses that import the checkout's dist and tools
 * themselves.
 *
 * ERA SIDES. A landed lever's before/after record is re-taken as
 * current-master vs the pre-lever commit: the era commit is built in a
 * DETACHED worktree under /tmp (the lab/strascii-ab.mjs recipe — `git
 * worktree add --detach`, node_modules symlinked, `pnpm --filter
 * @play-rho/compiler build`) and either passed to the harness's dist flag or
 * run in-place with the current tree's harness files overlaid, so every
 * column of a re-taken pair rides the same yardstick. Era fidelity is
 * verified against the original record's per-kernel module bytes where the
 * row asks for it (`verifyBytes`): a mismatching era is reported loudly, not
 * silently re-numbered. The worktrees are removed when the run ends.
 *
 * THE SUMMARY. After the rows run (or refuse), one old-vs-new table prints
 * per record and headline, and `lab/notes/walls-retake-<date>.md.skeleton`
 * is written — headers, the table, and plain sentences naming what each
 * narrative section must state. It is
 * a skeleton by construction: this script cannot take quiet numbers on a
 * loaded machine, so a written skeleton is an operator's worksheet, never a
 * committed record; the quiet run promotes the refreshed records under
 * `lab/results/walls-retake/` and the note beside them.
 *
 * Time is recorded, never asserted. The gate is the only hard wall check in
 * this file, and it refuses rather than passes.
 */

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import os from "node:os";
import {
  CALIBRATION_LOAD_FACTOR,
  calibrationReading,
} from "../packages/compiler/dist/src/calibration.js";

const LAB_DIR = fileURLToPath(new URL("./", import.meta.url));
const REPO = resolve(LAB_DIR, "..");
const LEDGER_FILE = join(LAB_DIR, "walls-ledger.json");
const RESULTS_DIR = join(LAB_DIR, "results");
const RETAKE_DIR = join(RESULTS_DIR, "walls-retake");
const NOTES_DIR = join(REPO, "lab", "notes");

/**
 * The recipe's quiet bar (lab/notes/wall-measurement-recipe.md): the
 * 1-minute load average must stay under 1.5 for the whole run. Checked at
 * the gate and re-checked before every row — a machine that warms up
 * mid-run stops taking numbers instead of taking loaded ones.
 */
export const QUIET_LOADAVG_1M = 1.5;

/** The refusal line's exact shape, so loaded runs read alike forever. */
function quietRefusalMessage(calibration, loadavg1m) {
  return (
    `machine not quiet (calibration ${calibration.ratio.toFixed(2)}x, load ${loadavg1m.toFixed(2)})` +
    ` — the guard's band is ${CALIBRATION_LOAD_FACTOR.toFixed(2)}x (wall-pins.ts) and the recipe's` +
    ` quiet bar is load < ${QUIET_LOADAVG_1M.toFixed(2)} (notes/wall-measurement-recipe.md); nothing was written`
  );
}

/**
 * The pure gate decision, so tests can drive it with synthetic readings:
 * proceed only when the calibration kernel is inside the guard's band AND
 * the 1-minute load average sits under the recipe's bar.
 */
export function gateDecision({ calibration, loadavg1m }) {
  const loadOk = loadavg1m < QUIET_LOADAVG_1M;
  if (calibration.verdict === "healthy" && loadOk) return { proceed: true };
  return { proceed: false, message: quietRefusalMessage(calibration, loadavg1m) };
}

/**
 * Whether a results record carries measured wall timings of its own. A
 * numeric leaf counts when its key's last path segment names time: the
 * segment splits into words and one of them must be a time word — the
 * units (`wall_ms`, `min_ms`, `bestMs`, `spawn_s`, `direct_table_us`,
 * `per_call_ns` and their kin), the wall nouns (`wall`, `walls`) and the
 * wall ratio (`ratio`). A key whose words merely embed the letters never
 * counts — `elemsPerArray` is an element count and `arms` an arm count,
 * though the old substring law read their `ms` — and `loadavg1mStart` is a
 * load, not a wall. A key carrying `checksum` never counts. The
 * `walls_retake` namespace is excluded: chain-ride-widened-ops.json quotes
 * baseline.json's era run verbatim there (its own recorded_in field says
 * so) — the quotation is refreshed by the baseline row, not re-taken.
 */
export function classifyRecordJson(value) {
  let timings = false;
  const walk = (node, key, underTiming) => {
    if (key === "walls_retake") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, key, underTiming);
      return;
    }
    if (node && typeof node === "object") {
      const childTiming = underTiming || isTimingKey(key);
      for (const [child, inner] of Object.entries(node)) walk(inner, child, childTiming);
      return;
    }
    if (typeof node === "number" && (underTiming || isTimingKey(key))) timings = true;
  };
  // A timing-named container carries its leaves: `minMs` keyed by arm name
  // (`"migrated-accel": 9.082`) measures milliseconds as surely as
  // `"minMs": 9.082` does, so the law reads through the parent's name.
  walk(value, "", false);
  return timings;
}

/** The time words a key's last segment may name: units and the wall nouns. */
const TIMING_WORDS = new Set([
  "ms",
  "s",
  "us",
  "ns",
  "sec",
  "secs",
  "second",
  "seconds",
  "wall",
  "walls",
  "ratio",
  "ratios",
]);

/**
 * Split one key segment into its lowercase words: separators (snake, kebab,
 * dots, brackets, the census records' parenthesized wasm names) and the
 * camelCase and digit boundaries (`bestMs` -> best ms, `extend8_s` ->
 * extend 8 s).
 */
function segmentWords(segment) {
  return segment
    .split(/[\s_()@\[\]/\-.]+/)
    .flatMap((word) =>
      word.split(/(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])|(?<=[a-zA-Z])(?=\d)|(?<=\d)(?=[a-zA-Z])/),
    )
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

function isTimingKey(key) {
  if (/checksum/i.test(key)) return false;
  const segments = key.split(".");
  const last = segments[segments.length - 1] ?? "";
  return segmentWords(last).some((word) => TIMING_WORDS.has(word));
}

/**
 * The coverage law, checked by tools/walls-retake.test.mjs: every record
 * with measured timings has a ledger row; every row names an existing
 * record; census rows sit only on non-timing records and re-take rows only
 * on timing ones; every row states either a retake plan or an explicit
 * reason, and every retake command's harness exists in the tree.
 */
export function coverageReport(resultsDir, rows) {
  const files = readdirSync(resultsDir).filter((f) => f.endsWith(".json")).sort();
  const byRecord = new Map(rows.map((r) => [r.record, r]));
  const timings = new Set(files.filter((f) => classifyRecordJson(JSON.parse(readFileSync(join(resultsDir, f), "utf8")))));

  const uncovered = files.filter((f) => timings.has(f) && !byRecord.has(f));
  const unknownRows = rows.filter((r) => !files.includes(r.record)).map((r) => r.record);
  const badRows = [];
  for (const row of rows) {
    const problems = rowProblems(row, timings, resultsDir);
    if (problems.length > 0) badRows.push({ record: row.record, problems });
  }
  return { uncovered, unknownRows, badRows };
}

function rowProblems(row, timings, resultsDir) {
  const problems = [];
  const kinds = ["absolute", "ab-eras", "census", "dated-copy", "quotation"];
  if (!row.record) problems.push("no record name");
  if (!kinds.includes(row.kind)) problems.push(`unknown kind ${row.kind}`);
  if (!row.note) problems.push("no note");
  const timed = timings.has(row.record);
  const hasRetake = row.retake !== undefined && row.retake !== null;
  if (hasRetake === (row.reason !== undefined)) {
    problems.push("exactly one of retake/reason must be stated");
  }
  if (row.kind === "census" && timed) problems.push("census row on a timing record");
  if (hasRetake) {
    if (!timed) problems.push("retake row on a record with no measured timings");
    const retake = row.retake;
    if (!Array.isArray(retake.command) || retake.command.length === 0) problems.push("retake has no command");
    if (typeof retake.out !== "string" || retake.out.length === 0) problems.push("retake has no out path");
    const cwd = retake.cwd ?? "repo";
    if (cwd !== "repo" && !cwd.startsWith("era:")) problems.push(`retake cwd ${cwd} is neither repo nor era:<name>`);
    const eraName = cwd.startsWith("era:") ? cwd.slice(4) : null;
    const eras = retake.eras ?? [];
    for (const era of eras) {
      if (!era.name || !era.commit) problems.push("era entry without name/commit");
    }
    if (eraName && !eras.some((e) => e.name === eraName)) {
      problems.push(`cwd names era ${eraName} but no such era is declared`);
    }
    for (const prep of retake.prep ?? []) {
      if (!eras.some((e) => e.name === prep.fromEra)) problems.push(`prep names unknown era ${prep.fromEra}`);
      if (!prep.from || !prep.to) problems.push("prep entry without from/to");
    }
    // The harness path, on the spawn law's terms: for the ledger's node-led
    // commands (every row today) it is the first token after the literal
    // `node` that is not a node option — a row carrying `--expose-gc` where
    // the operator writes it validates against its script, not its flag.
    // Any other first token keeps the old reading, command[1], verbatim.
    const nodeLed = retake.command?.[0] === "node";
    const harness = nodeLed
      ? retake.command.slice(1).find((token) => typeof token === "string" && !token.startsWith("--"))
      : retake.command?.[1];
    if (typeof harness === "string" && !existsSync(join(REPO, harness))) {
      problems.push(`harness ${harness} does not exist in the tree`);
    }
    for (const overlay of (eras.find((e) => e.name === eraName)?.overlay) ?? []) {
      if (!existsSync(join(REPO, overlay))) problems.push(`overlay ${overlay} does not exist in the tree`);
    }
  } else if (!row.reason) {
    problems.push("skipped row without a reason");
  }
  return problems;
}

/** Parse and shape-check the ledger. Throws on a malformed file. */
export function loadLedger(file = LEDGER_FILE) {
  const ledger = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(ledger.rows)) throw new Error(`${file}: no rows array`);
  return ledger.rows;
}

/**
 * The sidecar write: temp file in the target's own directory (so the rename
 * is a same-filesystem atomic replace), renamed into place; a failed write
 * cleans its temp instead of leaving litter beside the records.
 */
export function writeSidecarAtomic(file, data) {
  const tmp = join(dirname(file), `.${basename(file)}.tmp-${process.pid}-${Date.now()}`);
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
    renameSync(tmp, file);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {}
    throw err;
  }
}

/**
 * Resolve a headline path like `kernels.fir.rho_ms` or `pairWalls[1].ratio`.
 * Some records keep flat keys that carry dots inside them
 * (`walls["sortNocap.base"]`, `walls["argNocap.lane.on"]`), which a plain
 * dot-split cannot address: a miss on the bare segment falls back to the
 * longest joined key the node holds, so `walls.sortNocap.base.min_ms`
 * resolves through `walls["sortNocap.base"]`. An exact bare hit always
 * wins, so nested records resolve exactly as before.
 */
export function resolveHeadline(record, path) {
  const parts = path
    .replace(/\[(\d+)\]/g, ".$1")
    .split(".")
    .filter(Boolean);
  let node = record;
  for (let i = 0; i < parts.length; ) {
    if (node === undefined || node === null || typeof node !== "object") return undefined;
    let next = node[parts[i]];
    let consumed = 1;
    if (next === undefined) {
      for (let j = 2; i + j <= parts.length; j++) {
        const joined = parts.slice(i, i + j).join(".");
        if (node[joined] !== undefined) {
          next = node[joined];
          consumed = j;
          break;
        }
      }
    }
    if (next === undefined) return undefined;
    node = next;
    i += consumed;
  }
  return typeof node === "number" ? node : undefined;
}

// -- the run -----------------------------------------------------------------

const cleanupWorktrees = [];
function git(args) {
  const proc = spawnSync("git", args, { cwd: REPO, encoding: "utf8" });
  if (proc.error || proc.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr?.trim() || proc.error?.message}`);
  }
}

/**
 * Materialize one era commit as a detached worktree beside this repo (the
 * lab/strascii-ab.mjs recipe) with its compiler dist built. Names are
 * deduplicated across rows, so two rows riding the same era build it once.
 */
function materializeEra(era, builtEras) {
  if (builtEras.has(era.name)) return builtEras.get(era.name);
  const path = `/tmp/rho-walls-${era.name}`;
  rmSync(path, { recursive: true, force: true });
  try {
    git(["worktree", "prune"]);
  } catch {}
  git(["worktree", "add", "--detach", path, era.commit]);
  cleanupWorktrees.push(path); // registered before the build: a failed era must not leak its worktree
  symlinkSync(join(REPO, "node_modules"), join(path, "node_modules"));
  const build = spawnSync("pnpm", ["--filter", "@play-rho/compiler", "build"], {
    cwd: path,
    stdio: "inherit",
  });
  if (build.error || build.status !== 0) {
    throw new Error(`era ${era.name} (${era.commit}) failed to build its compiler dist`);
  }
  for (const overlay of era.overlay ?? []) {
    const from = join(REPO, overlay);
    const to = join(path, overlay);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
  const eraInfo = {
    ...era,
    path,
    dist: join(path, "packages/compiler/dist"),
  };
  builtEras.set(era.name, eraInfo);
  return eraInfo;
}

function removeEraWorktrees() {
  for (const path of cleanupWorktrees.splice(0)) {
    try {
      git(["worktree", "remove", "--force", path]);
    } catch {
      rmSync(path, { recursive: true, force: true });
      try {
        git(["worktree", "prune"]);
      } catch {}
    }
  }
}

function engineVersions() {
  const wasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" });
  return {
    node: process.version,
    v8: process.versions.v8,
    wasmtime: wasmtime.status === 0 ? wasmtime.stdout.trim() : null,
  };
}

function fmtMs(value) {
  return value === undefined ? "n/a" : `${value.toFixed(2)}ms`;
}

/**
 * Run one ledger row. Returns the summary line's ingredients; the refreshed
 * record and its .quiet.json sidecar land in lab/results/walls-retake/.
 * `labDir` names where `retake.out` resolves from — the real run uses
 * lab/, the spawn pins in tools/walls-retake.test.mjs point it at a temp
 * tree so a synthetic row never writes beside the committed records.
 */
export async function runRow(row, gate, builtEras, { labDir = LAB_DIR } = {}) {
  const retake = row.retake;
  const eraName = retake.cwd?.startsWith("era:") ? retake.cwd.slice(4) : null;
  const eras = [];
  for (const era of retake.eras ?? []) eras.push(materializeEra(era, builtEras));

  const outPath = join(labDir, retake.out);
  // A dir-shaped `out` ("results/walls-retake/") is the --outDir convention's
  // target — the harness joins its own record name onto it, so the directory
  // itself must exist; a file-shaped `out` needs its parent only.
  if (retake.out.endsWith("/")) {
    mkdirSync(outPath, { recursive: true });
  } else {
    mkdirSync(dirname(outPath), { recursive: true });
  }

  const substitute = (arg) =>
    arg
      .replace("{out}", outPath)
      .replace(/\{era:([^}]+)\}/g, (_, name) => {
        const era = eras.find((e) => e.name === name);
        if (!era) throw new Error(`${row.record}: no such era ${name}`);
        return era.dist;
      })
      .replace(/\{eraPath:([^}]+)\}/g, (_, name) => {
        const era = eras.find((e) => e.name === name);
        if (!era) throw new Error(`${row.record}: no such era ${name}`);
        return era.path;
      });

  // prep copies ride the era worktrees (the compspeed old-side snapshot)
  for (const prep of retake.prep ?? []) {
    const era = eras.find((e) => e.name === prep.fromEra);
    copyFileSync(join(era.path, prep.from), prep.to);
  }

  // The run.mjs family's `--out` joins its own tree's lab/ onto a RELATIVE
  // argument, so an era-cwd row's record lands inside the era worktree at
  // <era>/lab/<out>. Prepare that directory (the era tree carries no
  // walls-retake/ of its own) and carry the written record out after the
  // run — the worktrees are removed at cleanup, and a record left inside
  // one would be deleted before the summary ever read it.
  if (eraName && !retake.out.endsWith("/")) {
    mkdirSync(join(eras.find((e) => e.name === eraName).path, "lab", dirname(retake.out)), { recursive: true });
  }

  const command = retake.command.map(substitute);
  // THE SPAWN LAW. A retake command is the operator's command line verbatim
  // with `node` as its literal first token — every ledger row writes it so,
  // and the row validation reads the harness path just after it. At retake
  // time this process is that operator's node: when command[0] is exactly
  // "node" (case-exact; no other token means node), the token is replaced by
  // this harness's own interpreter — process.execPath, the same binary the
  // gate's calibration rode — and the rest of the line replays unchanged.
  // Node flags a row carries ride exactly where the operator wrote them:
  // node parses its own options up to the first non-option argument (the
  // entry script), so a leading token like the strength row's --expose-gc
  // lands in the node invocation and never in the script's argv; nothing is
  // recognized, hoisted or reordered here. A first token that is not the
  // literal "node" keeps the old shape — the whole command rides as node
  // arguments, so that token is the entry script itself (no ledger row uses
  // that shape today; the branch stays so the law has one exception, not a
  // second convention).
  const [first, ...rest] = command;
  const childArgs = first === "node" ? rest : command;
  const cwd = eraName ? eras.find((e) => e.name === eraName).path : REPO;
  const capture = retake.captureStdout === true;
  const t0 = performance.now();
  const proc = spawnSync(process.execPath, childArgs, {
    cwd,
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    encoding: "utf8",
  });
  const wallMs = performance.now() - t0;
  if (capture) writeFileSync(outPath, proc.stdout ?? "");

  // The era carry-out (the era-side mkdir above names the convention): an
  // era tree's lab-relative record lands inside the worktree; move it
  // beside the other refreshed records before the cleanup removes the tree.
  if (eraName && !retake.out.endsWith("/") && !existsSync(outPath)) {
    const eraSide = join(eras.find((e) => e.name === eraName).path, "lab", retake.out);
    if (existsSync(eraSide)) copyFileSync(eraSide, outPath);
  }

  const ok = proc.status === 0;
  if (!ok) {
    console.log(`  FAILED (exit ${proc.status}) after ${(wallMs / 1000).toFixed(1)}s`);
    if (capture) console.log(`  ${proc.stderr?.trim().slice(0, 400)}`);
  }

  // era fidelity: the refreshed record's per-kernel module bytes must match
  // the original record's before the walls are allowed to read as the era's
  let eraVerified = null;
  if (retake.verifyBytes && ok && existsSync(outPath)) {
    const original = JSON.parse(readFileSync(join(RESULTS_DIR, row.record), "utf8"));
    const refreshed = JSON.parse(readFileSync(outPath, "utf8"));
    const mismatches = [];
    for (const [kernel, entry] of Object.entries(original.kernels ?? {})) {
      const fresh = refreshed.kernels?.[kernel];
      if (entry.bytes !== undefined && fresh?.bytes !== undefined && entry.bytes !== fresh.bytes) {
        mismatches.push(`${kernel}: ${fresh.bytes} vs recorded ${entry.bytes}`);
      }
    }
    eraVerified = mismatches.length === 0 ? "bytes-ok" : `BYTES-DRIFT: ${mismatches.join("; ")}`;
    if (mismatches.length > 0) console.log(`  ${eraVerified} — the ledger's era anchor is wrong; fix the anchor, do not trust the walls`);
  }

  const loadEnd = os.loadavg()[0];
  writeSidecarAtomic(join(dirname(outPath), `${basename(outPath).replace(/\.[^.]+$/, "")}.quiet.json`), {
    takenAt: new Date().toISOString(),
    record: row.record,
    harness: row.harness,
    command,
    cwd,
    calibration: {
      observedMs: gate.calibration.observedMs,
      referenceMs: gate.calibration.referenceMs,
      ratio: gate.calibration.ratio,
      verdict: gate.calibration.verdict,
      loadFactor: CALIBRATION_LOAD_FACTOR,
    },
    loadavg1m: { atGate: gate.loadavg1m, atRowEnd: loadEnd },
    engines: engineVersions(),
    eraVerified,
    exitStatus: proc.status,
  });
  if (ok) console.log(`  wrote ${retake.out} + sidecar (${(wallMs / 1000).toFixed(1)}s, load at end ${loadEnd.toFixed(2)})`);
  return { ok, outPath, eraVerified };
}

/** The old-vs-new summary table over every row that produced a record. */
function summaryTable(results) {
  const headers = ["record", "headline", "old", "new", "ratio", "status"];
  const rows = [];
  for (const result of results) {
    const headlines = result.row.retake?.headlines ?? [];
    const original = JSON.parse(readFileSync(join(RESULTS_DIR, result.row.record), "utf8"));
    let refreshed;
    try {
      refreshed = existsSync(result.outPath) ? JSON.parse(readFileSync(result.outPath, "utf8")) : undefined;
    } catch {
      refreshed = undefined; // a captured stdout run (compspeed) has no JSON record to read
    }
    const paths = headlines.length > 0 ? headlines : [null];
    for (const path of paths) {
      const label = path ?? "(no headline)";
      const old = path === null ? undefined : resolveHeadline(original, path);
      const fresh = path === null ? undefined : resolveHeadline(refreshed ?? {}, path);
      const ratio = old !== undefined && fresh !== undefined && old !== 0 ? fresh / old : undefined;
      rows.push([
        result.row.record,
        label,
        fmtMs(old),
        fmtMs(fresh),
        ratio === undefined ? "n/a" : `${ratio.toFixed(3)}x`,
        result.ok ? (result.eraVerified?.startsWith("BYTES-DRIFT") ? "ERA-DRIFT" : "ok") : "FAILED",
      ]);
    }
  }
  const widths = headers.map((header, i) => Math.max(header.length, ...rows.map((r) => r[i].length)));
  const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join("  ");
  return [line(headers), ...rows.map(line)].join("\n");
}

/**
 * The skeleton note: headers, the summary table, and plain sentences naming
 * what each narrative section must state — the quiet run's narrative is the
 * operator's, never this script's.
 */
export function buildSkeletonNote({ date, gate, table, note }) {
  const lines = [
    `# Walls re-take ${date} — SKELETON`,
    "",
    "Generated by lab/walls-retake.mjs. This file is the quiet run's record",
    "skeleton: the numbers below come from a run that passed the quiet gate",
    "(the wall-pins calibration inside its band AND load < 1.5 per",
    "notes/wall-measurement-recipe.md); the narrative sections carry the",
    "sentences the operator fills in. Promote it to walls-retake-<date>.md",
    "only with the promotion decisions written in.",
    "",
    "## Gate",
    "",
    gate ?? "Record here the quiet run's calibration reading (observed ms, ratio, verdict) and the load average at the gate and at the end.",
    "",
    "## Old vs new",
    "",
    "Only within-record comparisons and the gate's own numbers are claims;",
    "absolute walls are quiet-window numbers by construction of the gate.",
    "",
    table ?? "Paste here the run's old-vs-new table (record, headline, old, new, ratio, status).",
    "",
    note ?? "",
    "## Reading",
    "",
    "State here what moved, what did not, and which era verifications passed.",
    "",
    "## Promotion",
    "",
    "Name here which refreshed records (lab/results/walls-retake/) replace",
    "their loaded originals, which stay beside them, and which site tables",
    "re-read.",
    "",
  ];
  return lines.join("\n");
}

async function main() {
  const argv = process.argv.slice(2);
  const gateOnly = argv.includes("--gate");
  const listOnly = argv.includes("--list");
  const onlyIdx = argv.indexOf("--only");
  const only = onlyIdx !== -1 ? argv[onlyIdx + 1] : null;

  const rows = loadLedger();
  if (listOnly) {
    for (const row of rows) {
      console.log(`${row.record.padEnd(34)} ${row.kind.padEnd(11)} ${row.retake ? row.harness ?? "(command row)" : `skip: ${row.reason}`}`);
    }
    return 0;
  }

  const calibration = calibrationReading();
  const loadavg1m = os.loadavg()[0];
  const gate = { calibration, loadavg1m };
  const decision = gateDecision(gate);
  console.log(
    `gate: calibration ${calibration.observedMs.toFixed(1)}ms vs reference ${calibration.referenceMs.toFixed(1)}ms` +
      ` (${calibration.ratio.toFixed(2)}x, verdict ${calibration.verdict}), load 1m ${loadavg1m.toFixed(2)}`,
  );
  if (!decision.proceed) {
    console.log(decision.message);
    return 2;
  }
  if (gateOnly) {
    console.log("machine is quiet; the gate alone took no measurement and wrote nothing");
    return 0;
  }

  const selected = only ? rows.filter((r) => r.record.includes(only)) : rows.filter((r) => r.retake);
  const builtEras = new Map();
  const results = [];
  let failed = 0;
  try {
    for (const row of selected) {
      if (!row.retake) {
        console.log(`${row.record}: skipped — ${row.reason}`);
        continue;
      }
      const loadNow = os.loadavg()[0];
      if (loadNow >= QUIET_LOADAVG_1M) {
        console.log(`stopping before ${row.record}: load rose to ${loadNow.toFixed(2)} mid-run — remaining rows not measured`);
        break;
      }
      console.log(`${row.record} (${row.kind}, ${row.harness ?? "command row"})`);
      const result = await runRow(row, gate, builtEras);
      results.push({ row, ...result });
      if (!result.ok) failed += 1;
    }
  } finally {
    removeEraWorktrees();
  }

  const table = summaryTable(results);
  console.log(`\n${table}`);
  const skeleton = buildSkeletonNote({
    date: new Date().toISOString().slice(0, 10),
    gate: `${calibration.observedMs.toFixed(1)}ms observed vs ${calibration.referenceMs.toFixed(1)}ms reference (${calibration.ratio.toFixed(2)}x, ${calibration.verdict}); load 1m ${loadavg1m.toFixed(2)} at the gate, ${os.loadavg()[0].toFixed(2)} at the end`,
    table,
    note: "",
  });
  writeFileSync(join(NOTES_DIR, `walls-retake-${new Date().toISOString().slice(0, 10)}.md.skeleton`), skeleton);
  console.log(`\nwrote the skeleton note; refreshed records and sidecars live in lab/results/walls-retake/`);
  return failed > 0 ? 1 : 0;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) process.exit(await main());
