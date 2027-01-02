import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  QUIET_LOADAVG_1M,
  gateDecision,
  classifyRecordJson,
  coverageReport,
  currencyReport,
  currencyVerdicts,
  loadLedger,
  loadLedgerDocument,
  runRow,
  writeSidecarAtomic,
  resolveHeadline,
} from "../lab/walls-retake.mjs";
import { loadGateSkip } from "./load-gate.mjs";

const RESULTS_DIR = fileURLToPath(new URL("../lab/results/", import.meta.url));
const RETAKE_DIR = join(RESULTS_DIR, "walls-retake");
const SCRIPT = fileURLToPath(new URL("../lab/walls-retake.mjs", import.meta.url));

// The load gate (tools/load-gate.mjs): the real-gate leg spawns the
// walls-retake harness and its calibration kernel; on a saturated machine
// it skips with a named line instead of adding a process to the pile.
const loadSkip = loadGateSkip();

// A healthy calibration reading in the shape calibrationReading() returns,
// for driving the pure gate decision with synthetic numbers.
const healthy = { verdict: "healthy", observedMs: 8.2, referenceMs: 8.0, ratio: 1.02 };
const loaded = { verdict: "loaded", observedMs: 25.6, referenceMs: 8.0, ratio: 3.2 };

describe("the walls re-take quiet gate", () => {
  it("refuses a forced bad calibration even when the load average is quiet", () => {
    const decision = gateDecision({ calibration: loaded, loadavg1m: 0.4 });
    assert.equal(decision.proceed, false);
    assert.match(decision.message, /^machine not quiet \(calibration 3\.20x, load 0\.40\)/);
    assert.match(decision.message, /2\.50x/);
    assert.match(decision.message, /load < 1\.50/);
  });

  it(`refuses a load average at or over ${QUIET_LOADAVG_1M} even when calibration is healthy`, () => {
    // the darwin corner wall-pins.ts documents: same-priority burners can
    // leave the foreground kernel at ~1.0x while the machine is saturated —
    // the loadavg half of the gate is what catches that shape here
    const decision = gateDecision({ calibration: healthy, loadavg1m: 12.5 });
    assert.equal(decision.proceed, false);
    assert.match(decision.message, /calibration 1\.02x, load 12\.50/);
    const boundary = gateDecision({ calibration: healthy, loadavg1m: QUIET_LOADAVG_1M });
    assert.equal(boundary.proceed, false, "exactly at the bar is not quiet — the recipe says stay under it");
  });

  it("proceeds only when calibration is healthy and the load average sits under the bar", () => {
    assert.deepEqual(gateDecision({ calibration: healthy, loadavg1m: QUIET_LOADAVG_1M - 0.01 }), { proceed: true });
  });

  it("the real gate refuses this loaded machine and writes nothing", { skip: loadSkip }, () => {
    rmSync(RETAKE_DIR, { recursive: true, force: true });
    const proc = spawnSync(process.execPath, [SCRIPT, "--gate"], { encoding: "utf8" });
    assert.ok(proc.status === 0 || proc.status === 2, `--gate exits 0 (quiet) or 2 (not quiet), got ${proc.status}`);
    if (proc.status === 2) {
      assert.match(proc.stdout, /machine not quiet \(calibration \d+\.\d+x, load \d+\.\d+\)/);
      assert.match(proc.stdout, /nothing was written/);
    } else {
      assert.match(proc.stdout, /machine is quiet/);
    }
    assert.equal(existsSync(RETAKE_DIR), false, "the gate alone must not write anything");
  });
});

describe("the walls ledger coverage law", () => {
  const rows = loadLedger();

  it("covers every lab/results record that carries measured timings", () => {
    const report = coverageReport(RESULTS_DIR, rows);
    assert.deepEqual(
      report.uncovered,
      [],
      `records with measured timings missing from lab/walls-ledger.json: ${report.uncovered.join(", ")}`,
    );
    assert.deepEqual(report.unknownRows, [], "ledger rows naming records that do not exist");
    assert.deepEqual(
      report.badRows,
      [],
      `malformed ledger rows: ${JSON.stringify(report.badRows, null, 1)}`,
    );
  });

  it("keeps a new timing record out unless a ledger row takes it in", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-walls-ledger-"));
    try {
      writeFileSync(join(dir, "some-new-lever.json"), JSON.stringify({ kernels: { mandel: { rho_ms: 1.0 } } }));
      writeFileSync(join(dir, "some-footprint.json"), JSON.stringify({ moduleBytes: 10, peakPages: 2, live: 0 }));
      const report = coverageReport(dir, []);
      assert.deepEqual(report.uncovered, ["some-new-lever.json"]);
      assert.deepEqual(report.unknownRows, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("demands the row of a new record whose only time-shaped keys are true walls", () => {
    // the segment law's positive side: a record whose time-shaped keys are
    // the ratio/seconds kin — true walls, no _ms leaf anywhere — still
    // classifies as timing and still demands its ledger row
    const dir = mkdtempSync(join(tmpdir(), "rho-walls-ledger-"));
    try {
      writeFileSync(
        join(dir, "some-ratio-walls.json"),
        JSON.stringify({ pairWalls: [{ ratio: 1.28 }], boot: { spawn_s: 0.4 }, crossing: { direct_table_us: 445.05 } }),
      );
      const report = coverageReport(dir, []);
      assert.deepEqual(report.uncovered, ["some-ratio-walls.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects a row whose record does not exist, whose harness is missing, or whose kind contradicts the file", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-walls-ledger-"));
    try {
      writeFileSync(join(dir, "timed.json"), JSON.stringify({ wall: { min_ms: 5 } }));
      const report = coverageReport(dir, [
        { record: "ghost.json", kind: "absolute", note: "n", retake: { command: ["node", "tools/nope.mjs"], out: "results/walls-retake/ghost.json" } },
        { record: "timed.json", kind: "absolute", note: "n", retake: { command: ["node", "tools/also-nope.mjs"], out: "results/walls-retake/timed.json" } },
        { record: "timed.json", kind: "census", reason: "misfiled" },
        { record: "timed.json", kind: "absolute", note: "n", retake: { command: ["node", "coverage-remap.mjs"], out: "x" } },
      ]);
      const byRecord = Object.fromEntries(report.badRows.map((r) => [r.record, r.problems]));
      assert.ok(byRecord["ghost.json"]?.some((p) => p.includes("does not exist") || p.includes("no such")), "ghost record refused");
      assert.ok(byRecord["ghost.json"]?.some((p) => p.includes("tools/nope.mjs does not exist")), "ghost harness refused");
      assert.ok(report.unknownRows.includes("ghost.json"));
      assert.ok(byRecord["timed.json"] !== undefined);
      const timedProblems = report.badRows.filter((r) => r.record === "timed.json").map((r) => r.problems).flat();
      assert.ok(timedProblems.some((p) => p.includes("tools/also-nope.mjs does not exist")), "missing harness refused");
      assert.ok(timedProblems.some((p) => p.includes("census row on a timing record")), "misfiled census refused");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads the harness path past the node flags the row carries", () => {
    // the spawn law's validation side: a row carries node flags where the
    // operator writes them, between `node` and the script path, so the
    // harness path the existence check names is the first non-option token
    // after `node` — never the flag itself (the strength row's
    // --expose-gc is the real ledger's exercise of this shape)
    const dir = mkdtempSync(join(tmpdir(), "rho-walls-ledger-"));
    try {
      writeFileSync(join(dir, "timed.json"), JSON.stringify({ wall: { min_ms: 5 } }));
      const report = coverageReport(dir, [
        { record: "timed.json", kind: "absolute", note: "n", retake: { command: ["node", "--expose-gc", "tools/nope.mjs"], out: "results/walls-retake/timed.json" } },
        { record: "timed.json", kind: "absolute", note: "n", retake: { command: ["node", "--expose-gc", "tools/load-gate.mjs"], out: "results/walls-retake/timed.json" } },
      ]);
      const problems = report.badRows.map((r) => r.problems).flat();
      assert.ok(problems.some((p) => p.includes("tools/nope.mjs does not exist")), "the missing script is named, not the flag");
      assert.ok(problems.every((p) => !p.includes("--expose-gc")), "a carried node flag never reads as the harness path");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// THE CURRENCY LAW. The coverage law above is structure; the currency law
// is time. The recipe (lab/notes/wall-measurement-recipe.md) makes a row's
// own staleness the re-take trigger — a legitimate optimizer/library change
// moves the recorded face, and a row whose measured program or harness
// bytes changed since its capture is STALE until re-taken — and the
// numerics landing runbook named the gap: nothing machine-checked it. The
// legs below hold the ledger's committed `currency` block to the
// recomputation (the drift-check form: a stored verdict must re-derive
// from the tree, exactly as the numerics gap-filing mapping must), and the
// temp-repo pins prove the law's red forms end to end: anchor resolution
// (the row's capture block, the record's 40-hex tree slot, the record's
// landing commit), the ancestry demand an explicit anchor owes HEAD, the
// input-drift naming through the import closure and the .rho literals, and
// the re-take cure (a fresh capture block flips the row back to current).
// The currency leg measures nothing and gates nothing — it hashes bytes —
// so it runs on a loaded machine, which is the point: staleness never had
// to wait for a quiet window to be seen.
describe("the walls ledger currency law", () => {
  const ledger = loadLedgerDocument();
  const rows = ledger.rows;
  const block = ledger.currency;

  it("the committed currency block names exactly the rows the recomputation finds stale", () => {
    assert.ok(block && typeof block === "object", "the ledger carries no currency block");
    assert.equal(typeof block.law, "string", "the currency block names no law");
    assert.match(block.recordedAt ?? "", /^\d{4}-\d{2}-\d{2}/, "the currency block names no recording date");
    const report = currencyReport(rows);
    assert.deepEqual(
      currencyVerdicts(report),
      [...(block.stale ?? [])].sort(),
      "the committed currency block disagrees with the recomputation — a row went stale or current without the block moving; re-take the row or move the block in the same commit as the change",
    );
    const byRow = new Set(report.stale.map((s) => s.record));
    for (const name of block.stale ?? []) {
      assert.ok(byRow.has(name), `the block names ${name} stale but the tree does not`);
    }
  });

  it("the block names only retake rows — a reason row's era law is its own currency", () => {
    const withRetake = new Set(rows.filter((r) => r.retake).map((r) => r.record));
    const foreign = (block?.stale ?? []).filter((name) => !withRetake.has(name));
    assert.deepEqual(foreign, [], "the currency block names rows that carry no retake plan");
  });

  it("every retake row the recomputation finds current names a resolvable anchor", () => {
    const report = currencyReport(rows);
    for (const entry of report.current) {
      assert.ok(entry.anchor?.tree, `${entry.record} reads current with no anchor tree`);
    }
  });
});

// The red-form pins, over a real temp repository: the law's verdicts must
// come from git, not from shapes, so the pins take real commits and read
// the report off them. One repo, three commits: the capture (harness v1,
// its local import, its .rho program, the record), a post-capture edit of
// the import (drift through the closure), and the never-committed record
// (no capture facts at all).
describe("the currency law's red forms", () => {
const mkRepo = ({ withRecord = true } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "rho-walls-currency-"));
  const git = (args) =>
    spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  git(["init", "-b", "master"]);
  git(["config", "user.email", "lane@example.test"]);
  git(["config", "user.name", "currency pins"]);
  mkdirSync(join(dir, "lab", "results"), { recursive: true });
  writeFileSync(
    join(dir, "lab", "h.mjs"),
    [
      'import { readFileSync } from "node:fs";',
      'import { kernelName } from "./lib.mjs";',
      "const program = readFileSync(new URL(\"./prog.rho\", import.meta.url), \"utf8\");",
      "console.log(kernelName, program.length);",
    ].join("\n"),
  );
  writeFileSync(join(dir, "lab", "lib.mjs"), 'export const kernelName = "mandel";\n');
  writeFileSync(join(dir, "lab", "prog.rho"), "fn main() -> i32 { 0 }\n");
  if (withRecord) {
    writeFileSync(
      join(dir, "lab", "results", "r.json"),
      JSON.stringify({ date: "2027-01-02", wall_ms: 5 }),
    );
  }
  git(["add", "lab"]);
  git(["commit", "-m", "the capture"]);
  return { dir, git };
};

  const row = { record: "r.json", retake: { command: ["node", "lab/h.mjs", "--out", "results/walls-retake/r.json"], out: "results/walls-retake/r.json" } };

  it("a row captured at HEAD with its inputs intact reads current", () => {
    const { dir, git } = mkRepo();
    try {
      const head = git(["rev-parse", "HEAD"]).stdout.trim();
      const report = currencyReport([row], { repo: dir, head });
      assert.equal(report.stale.length, 0, `stale: ${JSON.stringify(report.stale)}`);
      assert.equal(report.current.length, 1);
      assert.equal(report.current[0].anchor.form, "landing");
      assert.equal(report.current[0].anchor.tree, head);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a post-capture edit of a closure import names the drifted file, not the harness", () => {
    const { dir, git } = mkRepo();
    try {
      writeFileSync(join(dir, "lab", "lib.mjs"), 'export const kernelName = "fir";\n');
      git(["add", "lab"]);
      git(["commit", "-m", "the lever moves the import"]);
      const head = git(["rev-parse", "HEAD"]).stdout.trim();
      const report = currencyReport([row], { repo: dir, head });
      assert.equal(report.current.length, 0, "a drifted row must not read current");
      assert.equal(report.stale.length, 1);
      assert.equal(report.stale[0].cause, "input-drift");
      assert.deepEqual(report.stale[0].drifted, ["lab/lib.mjs"], "the drift names the changed import");
      assert.equal(report.stale[0].anchor.tree, git(["rev-parse", "HEAD~1"]).stdout.trim(), "the anchor is the capture commit");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a fresh capture block is the re-take cure: the same drifted tree reads current again", () => {
    const { dir, git } = mkRepo();
    try {
      writeFileSync(join(dir, "lab", "lib.mjs"), 'export const kernelName = "fir";\n');
      git(["add", "lab"]);
      git(["commit", "-m", "the lever moves the import"]);
      const head = git(["rev-parse", "HEAD"]).stdout.trim();
      const taken = {
        ...row,
        capture: { tree: head, date: "2027-01-03", load: 0.6 },
      };
      const report = currencyReport([taken], { repo: dir, head });
      assert.equal(report.stale.length, 0, JSON.stringify(report.stale));
      assert.equal(report.current[0].anchor.form, "row-capture");
      assert.equal(report.current[0].anchor.load, 0.6);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an explicit anchor outside HEAD's history reads stale — the numerics ancestry form", () => {
    const { dir, git } = mkRepo();
    try {
      const head = git(["rev-parse", "HEAD"]).stdout.trim();
      git(["checkout", "--orphan", "stray"]);
      git(["commit", "--allow-empty", "-m", "a lane that never merged"]);
      const stray = git(["rev-parse", "HEAD"]).stdout.trim();
      const taken = { ...row, capture: { tree: stray, date: "2027-01-03", load: 0.6 } };
      const report = currencyReport([taken], { repo: dir, head });
      assert.equal(report.stale[0]?.cause, "anchor-outside-history");
      // and the record's own tree slot rides the same form
      const record = JSON.parse(readFileSync(join(dir, "lab", "results", "r.json"), "utf8"));
      record.tree = stray;
      writeFileSync(join(dir, "lab", "results", "r.json"), JSON.stringify(record));
      const report2 = currencyReport([row], { repo: dir, head: stray });
      assert.equal(report2.stale.length, 0, "at the stray HEAD itself the anchor is equal, not outside");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a record with no capture facts at all reads stale — the law fails closed", () => {
    // the record never entered history: the working tree carries it, no
    // commit ever touched it, no capture block names a tree — the row
    // cannot attribute its capture and reads stale
    const { dir, git } = mkRepo({ withRecord: false });
    try {
      writeFileSync(
        join(dir, "lab", "results", "r.json"),
        JSON.stringify({ date: "2027-01-02", wall_ms: 5 }),
      );
      const head = git(["rev-parse", "HEAD"]).stdout.trim();
      const report = currencyReport([row], { repo: dir, head });
      assert.equal(report.current.length, 0);
      assert.equal(report.stale[0]?.cause, "no-capture-facts");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a record-tree anchor pins the equality form: bytes at the stamp, not at HEAD", () => {
    const { dir, git } = mkRepo();
    try {
      const capture = git(["rev-parse", "HEAD"]).stdout.trim();
      const record = JSON.parse(readFileSync(join(dir, "lab", "results", "r.json"), "utf8"));
      record.tree = capture;
      writeFileSync(join(dir, "lab", "results", "r.json"), JSON.stringify(record));
      git(["add", "lab"]);
      git(["commit", "-m", "the record names its tree"]);
      // a post-stamp edit drifts the row even though the anchor is in history
      writeFileSync(join(dir, "lab", "prog.rho"), "fn main() -> i32 { 1 }\n");
      git(["add", "lab"]);
      git(["commit", "-m", "the program moves after the stamp"]);
      const head2 = git(["rev-parse", "HEAD"]).stdout.trim();
      const report = currencyReport([row], { repo: dir, head: head2 });
      assert.equal(report.stale[0]?.cause, "input-drift");
      assert.equal(report.stale[0]?.anchor.form, "record-tree");
      assert.equal(report.stale[0]?.anchor.tree, capture);
      assert.deepEqual(report.stale[0]?.drifted, ["lab/prog.rho"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// The spawn pins: the law at runRow's spawn site, proven by real execution.
// A retake command is the operator's command line verbatim with `node` as
// its literal first token; the harness replaces that token with its own
// process.execPath and replays the rest unchanged, so a node flag the row
// carries (the strength row's --expose-gc) rides the node invocation
// exactly where the operator wrote it — node parses its own options up to
// the first non-option argument, the entry script. The runner script below
// writes what the child actually saw (whether gc() was exposed, what its
// own argv carried past the script path), so the pins assert the spawn's
// effect, not its command shape. The pins point runRow's labDir seam at a
// temp tree — a synthetic row never writes beside the committed records —
// and share the file's load-gate skip with the real-gate leg above: they
// spawn real node children.
const SENTINEL_RUNNER = [
  'import { writeFileSync } from "node:fs";',
  "const [, , out] = process.argv;",
  'writeFileSync(out, JSON.stringify({ gc: typeof globalThis.gc === "function", argv: process.argv.slice(3) }));',
].join("\n");

describe("the retake spawn", { skip: loadSkip }, () => {
  const pinGate = { calibration: healthy, loadavg1m: 0.8 };

  const sentinelRow = (command) => ({
    record: "spawn-pin.json",
    kind: "absolute",
    note: "the spawn pin's synthetic row",
    retake: { command, out: "sentinel.json" },
  });

  it("executes the row's script: a node-led command runs its entry script for real", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-walls-spawn-"));
    try {
      const script = join(dir, "sentinel-runner.mjs");
      writeFileSync(script, SENTINEL_RUNNER);
      const command = ["node", script, join(dir, "sentinel.json")];
      const result = await runRow(sentinelRow(command), pinGate, new Map(), { labDir: dir });
      assert.equal(result.ok, true, "the synthetic row ran clean");
      const seen = JSON.parse(readFileSync(join(dir, "sentinel.json"), "utf8"));
      assert.deepEqual(seen, { gc: false, argv: [] }, "the child ran and saw no node flags");
      assert.deepEqual(
        readdirSync(dir).sort(),
        ["sentinel-runner.mjs", "sentinel.json", "sentinel.quiet.json"],
        "the refreshed record and its sidecar landed beside the sentinel",
      );
      const sidecar = JSON.parse(readFileSync(join(dir, "sentinel.quiet.json"), "utf8"));
      assert.equal(sidecar.exitStatus, 0, "the harness judged the run clean");
      assert.deepEqual(sidecar.command, command, "the sidecar records the command line verbatim");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("lets a node flag ride the node invocation: --expose-gc reaches the child as node's option, never its argv", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-walls-spawn-"));
    try {
      const script = join(dir, "sentinel-runner.mjs");
      writeFileSync(script, SENTINEL_RUNNER);
      const command = ["node", "--expose-gc", script, join(dir, "sentinel.json")];
      const result = await runRow(sentinelRow(command), pinGate, new Map(), { labDir: dir });
      assert.equal(result.ok, true, "the flagged row ran clean");
      const seen = JSON.parse(readFileSync(join(dir, "sentinel.json"), "utf8"));
      assert.equal(seen.gc, true, "gc() was exposed — the flag rode the node invocation");
      assert.deepEqual(seen.argv, [], "node consumed the flag; the script's argv carries only what follows the script path");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the old shape for a first token that is not the literal node", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-walls-spawn-"));
    try {
      const script = join(dir, "sentinel-runner.mjs");
      writeFileSync(script, SENTINEL_RUNNER);
      const command = [script, join(dir, "sentinel.json")];
      const result = await runRow(sentinelRow(command), pinGate, new Map(), { labDir: dir });
      assert.equal(result.ok, true, "the legacy-shaped row ran clean");
      const seen = JSON.parse(readFileSync(join(dir, "sentinel.json"), "utf8"));
      assert.deepEqual(seen, { gc: false, argv: [] }, "the whole command rode as node arguments, the first token the entry script");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("carries an era tree's lab-relative record out to the retake dir", async () => {
    // The run.mjs family's convention: the harness joins its own tree's
    // lab/ onto a lab-relative --out argument, so an era-cwd row's record
    // lands inside the era worktree — and the worktrees are removed at
    // cleanup. The runner must carry the written record out to the retake
    // dir. The sentinel mimics the family exactly (its record path is its
    // own location's lab/ plus the relative argument), the synthetic era
    // stands in for the materialized worktree, and the row's record must
    // exist at the out path the summary reads — never only inside the tree
    // that is about to disappear.
    const dir = mkdtempSync(join(tmpdir(), "rho-walls-era-"));
    try {
      const eraPath = join(dir, "era-tree");
      mkdirSync(join(eraPath, "lab"), { recursive: true });
      writeFileSync(
        join(eraPath, "lab", "sentinel-runner.mjs"),
        [
          'import { writeFileSync } from "node:fs";',
          'import { dirname, join } from "node:path";',
          'import { fileURLToPath } from "node:url";',
          "const lab = dirname(fileURLToPath(import.meta.url));",
          "const [, , rel] = process.argv;",
          'writeFileSync(join(lab, rel), "era record");',
        ].join("\n"),
      );
      const row = {
        record: "era-pin.json",
        kind: "absolute",
        note: "the era carry-out pin's synthetic row",
        retake: {
          command: ["node", "lab/sentinel-runner.mjs", "results/walls-retake/era-pin.json"],
          cwd: "era:pin",
          out: "results/walls-retake/era-pin.json",
          eras: [{ name: "pin", commit: "0" }],
        },
      };
      const builtEras = new Map([["pin", { name: "pin", path: eraPath, dist: join(eraPath, "dist") }]]);
      const result = await runRow(row, pinGate, builtEras, { labDir: dir });
      assert.equal(result.ok, true, "the era row ran clean");
      const outPath = join(dir, "results", "walls-retake", "era-pin.json");
      assert.equal(readFileSync(outPath, "utf8"), "era record", "the record was carried out of the era tree");
      assert.equal(existsSync(join(dir, "results", "walls-retake", "era-pin.quiet.json")), true, "the sidecar landed beside the carried record");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the timing classifier", () => {
  const load = (name) => JSON.parse(readFileSync(join(RESULTS_DIR, name), "utf8"));

  it("reads wall records as timings", () => {
    for (const name of [
      "baseline.json",
      "compute-baseline.json",
      "strascii.json",
      "strhash.json",
      "rcvlen-dup-temp.json",
      "nocap-before.json",
      "escape-proto.json",
      "len-read-collapse.json",
      "iter-lazy-trio.json",
      "compspeed-after.json",
      // the four the segment law newly takes in: jsonvalue-boundary's
      // per-crossing microseconds (direct_table_us, text_route_us),
      // registry-hash's wall-channel ratios, relaxsimd's madd/trunc wall
      // ratios, and opcodes' families record (the law reaches it through
      // the extend8_s/extend16_s opcode columns' trailing s, and the record
      // carries the wallMs wall arrays beside them)
      "jsonvalue-boundary.json",
      "registry-hash.json",
      "relaxsimd.json",
      "opcodes.json",
    ]) {
      assert.equal(classifyRecordJson(load(name)), true, `${name} carries measured timings`);
    }
  });

  it("leaves censuses, footprint tables and quoted walls out", () => {
    for (const name of [
      "receiver-length-ops.json",
      "chain-ride-ops.json",
      "memsurvey-fineband.json",
      // chain-ride-widened-ops.json's walls_retake block QUOTES baseline.json's
      // era run (its recorded_in field names it) — refreshed by the baseline
      // row, never re-taken as its own measurement
      "chain-ride-widened-ops.json",
      // the page-delta records: their channel lines say the numbers are
      // deterministic, load-independent counts, and no leaf key names time —
      // elemsPerArray merely embeds the letters the substring law read
      "component-lift-recycle.json",
      "wide-drop-strand.json",
      "wide-drop-cure.json",
    ]) {
      assert.equal(classifyRecordJson(load(name)), false, `${name} carries no wall of its own`);
    }
  });

  it("classifies by the key's own words, never the letters inside them", () => {
    // the segment law: a key names time only when a word of its last path
    // segment is one — the units and the wall nouns. Words that merely
    // embed the letters are counts, not walls.
    assert.equal(classifyRecordJson({ churn: { elemsPerArray: 64 } }), false, "elemsPerArray is an element count");
    assert.equal(classifyRecordJson({ dispatch: { arms: 6 } }), false, "arms is an arm count");
    assert.equal(classifyRecordJson({ machine: { loadavg1mStart: 2.1 } }), false, "a load average is not a wall");
    assert.equal(classifyRecordJson({ integrity: { checksum: 7 } }), false, "checksums never count");
    assert.equal(classifyRecordJson({ kernels: { mandel: { wall_ms: 1.0 } } }), true);
    assert.equal(classifyRecordJson({ kernels: { mandel: { min_ms: 1.0 } } }), true);
    assert.equal(classifyRecordJson({ kernels: { mandel: { bestMs: 1.0 } } }), true);
    assert.equal(classifyRecordJson({ boot: { spawn_s: 0.4 } }), true, "spawn_s names seconds");
    assert.equal(classifyRecordJson({ costs: { direct_table_us: 445.05 } }), true, "us words are time words");
    assert.equal(classifyRecordJson({ pairWalls: [{ ratio: 1.28 }] }), true, "a wall ratio names time");
    // a wall beside counts still counts, wherever the count words sit
    assert.equal(classifyRecordJson({ churn: { elemsPerArray: 64, pagesGrown: 818, min_ms: 5 } }), true);
  });

  it("resolves ledger headline paths into record walls", () => {
    const baseline = load("baseline.json");
    assert.equal(typeof resolveHeadline(baseline, "kernels.fir.rho_ms"), "number");
    const strascii = load("strascii.json");
    assert.equal(typeof resolveHeadline(strascii, "pairWalls[1].ratio"), "number");
    assert.equal(resolveHeadline(baseline, "kernels.fir.nothing_here"), undefined);
  });

  it("resolves headline paths through flat keys that carry dots", () => {
    // funcref-node.json keeps `walls["sortNocap.base"]` and
    // static-closures-ab.json keeps `walls["argNocap.lane.on"]` — flat keys
    // a plain dot-split cannot address; the joined-key fallback reads them
    const funcref = load("funcref-node.json");
    assert.equal(typeof resolveHeadline(funcref, "walls.sortNocap.base.min_ms"), "number");
    assert.equal(typeof resolveHeadline(funcref, "walls.argNocap.ref.min_ms"), "number");
    const closures = load("static-closures-ab.json");
    assert.equal(typeof resolveHeadline(closures, "walls.argNocap.lane.on.min_ms"), "number");
    assert.equal(typeof resolveHeadline(closures, "walls.argNocap.lane.off.min_ms"), "number");
    // a name that exists only as a shorter flat key must not swallow the
    // rest of the path, and a true miss stays undefined
    assert.equal(resolveHeadline(funcref, "walls.sortNocap.base.no_such_leaf"), undefined);
    assert.equal(resolveHeadline(funcref, "walls.no_such_key.min_ms"), undefined);
  });
});

describe("the sidecar write", () => {
  it("writes parseable JSON and leaves no temp litter behind", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-walls-sidecar-"));
    try {
      const target = join(dir, "baseline.quiet.json");
      writeSidecarAtomic(target, {
        takenAt: "2026-12-21T00:00:00.000Z",
        calibration: { ratio: 0.99, verdict: "healthy" },
        loadavg1m: { atGate: 0.8, atRowEnd: 0.9 },
      });
      const parsed = JSON.parse(readFileSync(target, "utf8"));
      assert.equal(parsed.takenAt, "2026-12-21T00:00:00.000Z");
      assert.deepEqual(readdirSync(dir), ["baseline.quiet.json"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("cleans its temp file when the rename cannot land", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-walls-sidecar-"));
    try {
      // a directory where the sidecar should be: the final rename fails,
      // which is the observable stand-in for any mid-write failure
      mkdirSync(join(dir, "blocked.quiet.json"));
      assert.throws(() => writeSidecarAtomic(join(dir, "blocked.quiet.json"), { takenAt: "x" }));
      const leftovers = readdirSync(dir).filter((f) => f.includes(".tmp-"));
      assert.deepEqual(leftovers, [], "a failed sidecar write must not leave its temp beside the records");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
