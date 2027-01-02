/**
 * The release-gate lockstep: docs/release-gates.md (the tested doc) and
 * tools/release-gate.mjs (the runner) must name the same gates, and every
 * command either names must exist in the repository.
 *
 * The doc is the repository's runnable definition of "production-ready
 * before the publish button"; the runner is how a developer
 * executes it. Neither side may drift:
 *
 * - the doc's gate table and the runner's GATES table carry the same ids,
 *   in the same order, with the same commands (the one computed record
 *   names its data file instead of a spawn, and the doc quotes the
 *   command a developer would run to see it);
 * - every command's file targets exist (repository-root relative);
 * - the perf law's number is the same on both sides (1.5x of Rust on V8);
 * - the runner never grows a publish step — publishing is the owner's
 *   (the doc's "The owner's steps"), and this test keeps it that way;
 * - a fast live subset of the runner actually runs green here, so the
 *   script cannot rot behind the slow gates.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const RUNNER = join(ROOT, "tools", "release-gate.mjs");
const DOC = join(ROOT, "docs", "release-gates.md");

/** This checkout's HEAD commit — the freshness law's judged tree. Full
 * history exists in every checkout the release law runs in; a shallow
 * fetch carries HEAD alone and the ancestry legs skip by name. */
const HEAD = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout.trim();

/** A fresh verdict's stamp line: the record taken on this tree (or the
 * named one), judged under HEAD. */
function stampLine(tree = HEAD) {
  return `record-stamp date=2026-12-29 tree=${tree} head=${HEAD}\n`;
}

/** The runner's gate table, as `--list` prints it: id, class, command, title. */
function listGates() {
  const run = spawnSync(process.execPath, [RUNNER, "--list"], { encoding: "utf8" });
  assert.equal(run.status, 0, `--list must exit 0:\n${run.stderr}`);
  const rows = [];
  for (const line of run.stdout.split("\n").slice(1)) {
    if (line.trim() === "") continue;
    const [id, cls, cmd, title] = line.split("\t");
    assert.ok(id && cls && cmd && title, `--list row is malformed: '${line}'`);
    rows.push({ id, cls, cmd, title });
  }
  return rows;
}

/** The doc's gate table rows: `| id | class | command | what it proves |`. */
function docGates() {
  const text = readFileSync(DOC, "utf8");
  const rows = [];
  for (const [, id, cls, cmd] of text.matchAll(/^\| `([a-z-]+)` \| (gate|record) \| `([^`]+)` \|/gm)) {
    rows.push({ id, cls, cmd });
  }
  return rows;
}

describe("release gate: the doc and the runner stay in lockstep", () => {
  const gates = listGates();
  const doc = docGates();

  it("docs/release-gates.md exists and carries a gate table", () => {
    assert.ok(existsSync(DOC), "docs/release-gates.md must exist");
    assert.ok(doc.length >= 9, `the doc's gate table is suspiciously short: ${doc.length} rows`);
  });

  it("the runbook is the one release document", () => {
    // The readiness ledger retired at the cut: the runbook's gate list,
    // readiness record, owner steps and stamp table carry the whole
    // release law, and no second release document tracks the rows'
    // current state beside it — the runner's report and the committed
    // records are the sources of truth.
    assert.ok(
      !existsSync(join(ROOT, "docs", "RELEASE-READINESS.md")),
      "docs/RELEASE-READINESS.md is retired — a release ledger must not return beside the runbook",
    );
    assert.doesNotMatch(
      readFileSync(DOC, "utf8"),
      /RELEASE-READINESS/,
      "the runbook states the law itself; it must not point back at the retired ledger",
    );
  });

  it("tools/release-gate.mjs exists and lists at least the doc's gates", () => {
    assert.ok(existsSync(RUNNER), "tools/release-gate.mjs must exist");
    assert.ok(gates.length >= 9, `the runner lists ${gates.length} gates`);
  });

  it("the doc and the runner name the same gates in the same order", () => {
    assert.deepEqual(
      doc.map((g) => g.id),
      gates.map((g) => g.id),
      "the doc's gate ids drifted from the runner's GATES table",
    );
    // Classes must agree too: a record mislabeled as a gate would flip the
    // run's exit code, a gate mislabeled as a record would hide a failure.
    const classOf = (cls) => (cls.startsWith("record") ? "record" : "gate");
    for (let i = 0; i < doc.length; i++) {
      assert.equal(
        classOf(doc[i].cls),
        classOf(gates[i].cls),
        `gate '${doc[i].id}': the doc says '${doc[i].cls}', the runner says '${gates[i].cls}'`,
      );
    }
  });

  it("every spawnable command is quoted verbatim in the doc", () => {
    const docCmds = new Map(doc.map((g) => [g.id, g.cmd]));
    for (const gate of gates) {
      // The one computed record carries its data file, not a spawn line;
      // the doc quotes the command a developer runs to see the report.
      if (gate.cmd.startsWith("(")) continue;
      assert.equal(
        docCmds.get(gate.id),
        gate.cmd,
        `gate '${gate.id}': the doc and the runner quote different commands`,
      );
    }
  });

  it("every command's targets exist in the repository", () => {
    for (const gate of gates) {
      if (gate.cmd.startsWith("(")) continue; // the computed record
      // The memory-bounded runner wraps the heavy gates; validate the
      // command it launches, after checking the wrapper's own shape.
      let cmd = gate.cmd;
      if (cmd.startsWith("python3 tools/memwatch.py run ")) {
        assert.ok(
          existsSync(join(ROOT, "tools", "memwatch.py")),
          `gate '${gate.id}': tools/memwatch.py does not exist`,
        );
        const end = cmd.indexOf(" -- ");
        assert.ok(end > 0, `gate '${gate.id}': the runner command carries no ' -- ' separator`);
        const options = cmd.slice("python3 tools/memwatch.py run ".length, end).split(" ");
        for (const option of options) {
          assert.match(
            option,
            /^(--[a-z-]+|[0-9.]+)$/,
            `gate '${gate.id}': unrecognized runner option '${option}'`,
          );
        }
        cmd = cmd.slice(end + 4);
      }
      const nodeFile = /^(?:node)(?: --test)? ([^\s]+)\b/.exec(cmd);
      if (nodeFile) {
        assert.ok(
          existsSync(join(ROOT, nodeFile[1])),
          `gate '${gate.id}': '${nodeFile[1]}' does not exist`,
        );
        continue;
      }
      const pnpmFilter = /^pnpm --filter ([^\s]+) ([a-z:]+)/.exec(cmd);
      if (pnpmFilter) {
        const dir = existsSync(join(ROOT, "packages", pnpmFilter[1].split("/")[1], "package.json"));
        assert.ok(dir, `gate '${gate.id}': no package named ${pnpmFilter[1]}`);
        continue;
      }
      const pnpmScript = /^pnpm ([a-z:-]+)$/.exec(cmd);
      if (pnpmScript) {
        const scripts = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts ?? {};
        assert.ok(
          pnpmScript[1] in scripts,
          `gate '${gate.id}': the root package.json has no '${pnpmScript[1]}' script`,
        );
        continue;
      }
      assert.fail(`gate '${gate.id}': unrecognizable command shape: '${gate.cmd}'`);
    }
  });

  it("the perf law is 1.5x of Rust on V8 on both sides", () => {
    const source = readFileSync(RUNNER, "utf8");
    const law = /const PERF_LAW_RATIO = ([0-9.]+);/.exec(source);
    assert.ok(law, "the runner must define PERF_LAW_RATIO");
    assert.equal(Number(law[1]), 1.5, "PERF_LAW_RATIO drifted from the doc's 1.5x law");
    assert.match(
      readFileSync(DOC, "utf8"),
      /within 1\.5x of Rust on V8/,
      "the doc's perf law wording moved",
    );
  });

  it("the numerical gate's bars are the census schema's exported law, named on both sides", async () => {
    const schemaMod = await import(
      pathToFileURL(join(ROOT, "lab", "numerics", "schema.mjs")).href
    );
    // The bars are law values (spec/internals/numeric-surface.md section
    // 18), not measurements: the schema exports them, the doc row spells
    // them, and this pin keeps the three in lockstep.
    assert.equal(schemaMod.FLOORS.parity.value, 1.1, "the census schema's parity bar drifted from 1.1");
    assert.equal(schemaMod.FLOORS.parity.promise, true, "parity stays a promise floor");
    assert.equal(schemaMod.FLOORS.acceleration.value, 2.5, "the census schema's acceleration bar drifted from 2.5");
    assert.equal(schemaMod.FLOORS.acceleration.promise, true, "acceleration stays a promise floor");
    assert.equal(schemaMod.FLOORS.memoryBound.value, 1.5, "the census schema's memory-bound copy bar drifted from 1.5");
    assert.equal(schemaMod.FLOORS.memoryBound.promise, true, "memoryBound stays a promise floor");
    const docText = readFileSync(DOC, "utf8");
    const row = docText
      .split("\n")
      .find((l) => l.startsWith("| `numerical` |"));
    assert.ok(row, "the doc carries a numerical gate row");
    assert.match(row, /1\.10x/, "the doc's numerical row names the 1.10x parity bar");
    assert.match(row, /2\.5x/, "the doc's numerical row names the 2.5x gain bar");
    assert.match(row, /1\.5x/, "the doc's numerical row names the 1.5x memory-bound copy bar");
    assert.match(row, /never skips a row/, "the doc's numerical row states the no-skip law");
    const numerical = GATES.find((g) => g.id === "numerical");
    assert.ok(numerical, "the runner carries the numerical gate");
    assert.equal(numerical.verify, verifyNumericalVerdict, "the numerical gate carries the verdict reader");
  });

  it("the runner never grows a publish step", () => {
    for (const gate of gates) {
      assert.doesNotMatch(
        gate.cmd,
        /\b(pnpm|npm)\s+(?:--\S+\s+)*publish\b/,
        `gate '${gate.id}': publishing is the owner's step, never a gate`,
      );
    }
  });

  it("the owner's steps are listed in the doc and marked as never run", () => {
    const text = readFileSync(DOC, "utf8");
    assert.match(text, /## The owner's steps/, "the doc must carry the owner's steps section");
    assert.match(text, /The runner stops at the border/, "the doc must say the runner never publishes");
  });
});

describe("release gate: the fast subset runs green", () => {
  it("node tools/release-gate.mjs --only metadata,bench-programs,perf-record exits 0", () => {
    const run = spawnSync(
      process.execPath,
      [RUNNER, "--only", "metadata,bench-programs,perf-record"],
      { cwd: ROOT, encoding: "utf8", timeout: 120_000 },
    );
    assert.equal(
      run.status, 0,
      `the fast gate subset failed:\n${run.stdout}\n${run.stderr}`,
    );
    assert.match(run.stdout, /\[PASS\] metadata/, "the metadata gate ran and passed");
    assert.match(run.stdout, /\[PASS\] bench-programs/, "the bench-programs gate ran and passed");
    // The perf record may be red (it is today: fir); a red record is the
    // owner's call and must not fail the run — pin that contract here so a
    // future "records fail the run" change is a conscious one.
    assert.match(run.stdout, /0 failed gate/, "the summary reports zero failed gates");
  });

  it("--fast selects only the fast gates", () => {
    const run = spawnSync(process.execPath, [RUNNER, "--list"], { encoding: "utf8" });
    assert.equal(run.status, 0);
    // The slow set is exactly what --fast skips; pin the membership so a
    // gate flipped to slow (or back) is a conscious release-list change.
    const slow = run.stdout
      .split("\n")
      .filter((l) => l.includes("\tgate (slow)\t"))
      .map((l) => l.split("\t")[0]);
    assert.deepEqual(slow, ["suite", "pack", "consumer", "site", "fuzz"]);
  });
});

// The runner's table and verdicts, imported directly: the script runs its
// main only when executed as the entry, so an import sees the exports.
const { GATES, verifyNoSkippedLegs, verifyNumericalVerdict } = await import(RUNNER);

describe("release gate: the named-guard law (zero silent skips)", () => {
  // The corpus gates whose legs carry named guards (the browser and
  // Electron gates, the spawn-heavy files' load gate) must not vanish
  // from a release run: the runner reads the suites' own skip summaries,
  // zero is the only clean answer, and any skip enumerates — every
  // skipped leg's named line — in the failure text. A run that counted a
  // pass over a corpus that shrank is not a release run.

  it("every corpus gate answers to the no-silent-skip verdict", () => {
    for (const id of ["suite", "isolated-consumer"]) {
      const gate = GATES.find((g) => g.id === id);
      assert.ok(gate, `gate '${id}' exists`);
      assert.equal(gate.verify, verifyNoSkippedLegs, `gate '${id}' carries the named-guard verdict`);
    }
  });

  it("a run with zero skips passes clean", () => {
    const out = [
      "ℹ tests 11700",
      "ℹ pass 11700",
      "ℹ fail 0",
      "ℹ skipped 0",
    ].join("\n");
    assert.equal(verifyNoSkippedLegs(out), undefined, "zero skips is the clean answer");
  });

  it("any skip enumerates: the total and every named line ride the failure text", () => {
    const out = [
      "  ﹣ the Chrome contract corpus (0.412ms) # no Chrome or Chromium found (set RHO_BROWSER)",
      "  ﹣ the spawn-heavy pre-flight (1.2ms) # machine saturated (load 12.4 over the bar)",
      "ℹ tests 9",
      "ℹ pass 7",
      "ℹ fail 0",
      "ℹ skipped 2",
    ].join("\n");
    const problem = verifyNoSkippedLegs(out);
    assert.ok(problem !== undefined, "skips must not pass");
    assert.match(problem, /2 leg\(s\) skipped/, "the failure names the total");
    assert.match(problem, /tolerates zero named-guard skips/, "the failure states the law");
    assert.match(problem, /no Chrome or Chromium found/, "the failure enumerates the browser skip's reason");
    assert.match(problem, /machine saturated/, "the failure enumerates the load skip's reason");
    assert.match(problem, /ℹ skipped 2/, "the failure carries the run's own summary line");
  });

  it("a summary-shaped number inside a test name never counts as a skip", () => {
    // The verdict reads the test runner's summary line, not prose: an
    // output that only mentions skipped-shaped text in a title reports
    // zero.
    const out = "ℹ tests 3\nℹ pass 3\nℹ fail 0\nℹ skipped 0\nsome log line mentioning skipped 17 legs\n";
    assert.equal(verifyNoSkippedLegs(out), undefined);
  });
});

describe("release gate: the numerical gate's planted breach", () => {
  // The test of the gate is part of the gate: the verdict's --plant
  // scales ONE named row's `features=[]` scalar arm 1.5x in memory over
  // the committed record (nothing written to disk), the verdict must
  // turn that row's parity to `miss (planted)`, and the gate's verify
  // must return the failure with the planted row named at the top of
  // its enumeration — a gate that stayed green under the plant would be
  // reading labels, not measurements. The needle names a row whose
  // clean parity sits in the breach band (a clean 1.5x scaling pushes
  // it over the 1.10x bar), so the planted miss is attributable to the
  // plant alone; a record re-take that moves that row's clean parity
  // below ~0.74x fails this test and the cure is to name a row still
  // inside the band.
  const GATE = join(ROOT, "lab", "numerics", "gate.mjs");
  const RECORD = join(ROOT, "lab", "results", "numerics-census.json");
  const PLANT = "lab/kernels.fft-f64";

  it("the verdict's --plant turns the named row's verdict to miss and the gate's verify returns the failure", { timeout: 120_000 }, () => {
    assert.ok(existsSync(RECORD), "the committed census record exists (the verdict path reads it)");
    const run = spawnSync(process.execPath, [GATE, "--verdict", RECORD, "--plant", PLANT], {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 90_000,
    });
    assert.equal(
      run.status,
      0,
      `the verdict run exits 0 (the tally is the truth; the gate is the judge):\n${run.stderr}`,
    );
    assert.match(
      run.stdout,
      new RegExp(`promise-miss ${PLANT.replace(/[/.]/g, "\\$&")}/parity:v8:\\S+ \\(planted\\): .* miss`),
      "the planted row's verdict reads miss (planted)",
    );
    assert.match(run.stdout, /PROMISE rows=\d+ pass=\d+ miss=\d+ unmeasured=\d+ findings=\d+/,
      "the tally line is present");
    assert.match(
      run.stdout,
      /record-stamp date=\S+ tree=\S+ head=\S+/,
      "the verdict cites the record's stamp (the freshness law's citation) even on a /1 record that predates the tree slot",
    );
    const problem = verifyNumericalVerdict(run.stdout);
    assert.ok(problem !== undefined, "the gate's verify returns the failure on the planted record");
    assert.match(problem, /promise row\(s\) missed a promise floor/, "the failure states the cut law");
    assert.match(problem, /lab\/kernels\.fft-f64/, "the failure names the planted row");
    assert.match(problem, /\(planted\)/, "the planted row names itself in the failure");
    // Planted lines enumerate FIRST: the breach the gate exists to catch
    // is never buried under the record's standing misses.
    const firstLine = problem.split("\n").find((l) => l.startsWith("promise-miss"));
    assert.match(firstLine, /\(planted\)/, "the planted miss leads the enumeration");
  });

  it("the verdict laws: a clean tally passes, a missing tally is red, an unmeasured row is never a skip, an empty record judges nothing", () => {
    assert.equal(
      verifyNumericalVerdict(`verdict: record\n${stampLine()}PROMISE rows=5 pass=5 miss=0 unmeasured=0 findings=0\n`),
      undefined,
      "a clean tally on a fresh record is the clean answer",
    );
    assert.match(
      verifyNumericalVerdict("some output without a tally\n"),
      /missing from the output/,
      "a gate that could not run is red, never green",
    );
    const unmeasured = verifyNumericalVerdict(
      `promise-unmeasured a/b bulk n=8: parity has no reading\n${stampLine()}PROMISE rows=5 pass=4 miss=0 unmeasured=1 findings=0\n`,
    );
    assert.match(unmeasured, /never skips a row/, "an unmeasured promise row fails the gate");
    assert.match(unmeasured, /a\/b bulk n=8/, "the failure names the unmeasured row");
    assert.match(
      verifyNumericalVerdict(`${stampLine()}PROMISE rows=0 pass=0 miss=0 unmeasured=0 findings=0\n`),
      /judged nothing/,
      "a gate that judged nothing is red, never green",
    );
    const misses = verifyNumericalVerdict(
      `promise-miss a/b bulk n=8: parity 1.4x against the 1.1x bar — miss\npromise-miss c/d bulk n=8: parity 1.2x against the 1.1x bar — miss\n${stampLine()}PROMISE rows=5 pass=3 miss=2 unmeasured=0 findings=0\n`,
    );
    assert.match(misses, /2 promise row\(s\) missed a promise floor/, "the failure names the miss count");
    assert.match(misses, /a\/b bulk n=8/, "the failure enumerates the miss lines");
  });
});

describe("release gate: the numerical gate's findings and freshness laws", () => {
  // Two hardenings over the same tally, both fail-closed:
  //
  // - THE FINDINGS LAW: `findings` counts the judged record's own
  //   defects — a wall that is not a positive finite number (broken
  //   reading), a promise miss with no gap filed (unfiled miss). The
  //   judge mode counts them into the tally without reding its own
  //   exit (the tally is the truth); the gate's verify is the red, and
  //   before this law it read `findings` and ignored it — a judged
  //   record with broken walls and zero misses would have verified
  //   green. A record that did not judge clean does not verify green.
  //
  // - THE FRESHNESS LAW: the verdict's `record-stamp` line cites the
  //   record's date and tree beside the tree judged under; the gate
  //   holds the record's tree against HEAD's history (itself or an
  //   ancestor — the records commit after the take, so equality is the
  //   ideal, ancestry the lawful landing shape). A record taken on a
  //   different tree, a record that names no tree, a verdict that names
  //   no judged tree, and a missing citation all read red as stale —
  //   green only ever reads from a fresh record. The lawful cure is the
  //   re-take (a fresh census take, quiet-gated per the recipe), never a
  //   stamp edit.
  const NOT_IN_HISTORY = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"; // git's empty tree — no commit's ancestor

  it("a judged record with findings and zero misses reds (the tally's findings are never ignored)", () => {
    const problem = verifyNumericalVerdict(
      `broken-reading kernels/vector.zipMap-f64/kernels:wasmtime:n=4096: minMs -1661.25 — the clocked timestamp's sign seam\n${stampLine()}PROMISE rows=5 pass=5 miss=0 unmeasured=0 findings=1\n`,
    );
    assert.ok(problem !== undefined, "a judged record with findings does not verify green");
    assert.match(problem, /1 finding\(s\) in the judged record/, "the failure names the finding count");
    assert.match(problem, /does not verify green even when every promise floor held/, "the failure states the law");
    assert.match(problem, /broken-reading kernels\/vector\.zipMap-f64/, "the failure enumerates the finding line");
    assert.doesNotMatch(problem, /missed a promise floor/, "the miss law stays out of a zero-miss record's failure");
  });

  it("an unfiled promise miss is a finding; a filed miss and the plant's own miss are not", () => {
    const unfiled = verifyNumericalVerdict(
      `promise-miss a/b parity:v8:n=4096: 1.4x against the 1.1x bar — miss\n${stampLine()}PROMISE rows=5 pass=4 miss=1 unmeasured=0 findings=1\n`,
    );
    assert.match(unfiled, /1 finding\(s\) in the judged record/, "an unfiled miss is a finding");
    assert.match(unfiled, /promise-miss a\/b parity:v8:n=4096/, "the finding line is named");
    const filed = verifyNumericalVerdict(
      `promise-miss a/b parity:v8:n=4096: 1.4x against the 1.1x bar — miss (gaps: wrapper-chain)\n${stampLine()}PROMISE rows=5 pass=4 miss=1 unmeasured=0 findings=0\n`,
    );
    assert.match(filed, /missed a promise floor/, "a filed miss reds through the miss law");
    assert.doesNotMatch(filed, /finding\(s\) in the judged record/, "a filed miss is not a finding");
    const planted = verifyNumericalVerdict(
      `promise-miss a/b parity:v8:n=4096 (planted): 1.4x against the 1.1x bar — miss\n${stampLine()}PROMISE rows=5 pass=4 miss=1 unmeasured=0 findings=0\n`,
    );
    assert.doesNotMatch(planted, /finding\(s\) in the judged record/, "the plant's own miss is the gate's self-test, not the record's finding");
  });

  it("the freshness laws: no citation, no tree slot, no judged tree, a foreign tree — each red as stale", () => {
    const noCitation = verifyNumericalVerdict("verdict: record\nPROMISE rows=5 pass=5 miss=0 unmeasured=0 findings=0\n");
    assert.match(noCitation, /cites no record stamp/, "a verdict that names nothing is red, never green");
    const noTree = verifyNumericalVerdict(
      `record-stamp date=2026-12-29 tree=none head=${HEAD}\nPROMISE rows=5 pass=5 miss=0 unmeasured=0 findings=0\n`,
    );
    assert.match(noTree, /names no tree stamp/, "a record without the tree slot cannot prove freshness");
    assert.match(noTree, /reads red as stale/, "the unattributable record reads stale");
    const noHead = verifyNumericalVerdict(
      "record-stamp date=2026-12-29 tree=4b825dc642cb6eb9a060e54bf8d69288fbee4904 head=none\nPROMISE rows=5 pass=5 miss=0 unmeasured=0 findings=0\n",
    );
    assert.match(noHead, /names no tree of its own/, "a gate that cannot name the tree it judged on is red");
    const stale = verifyNumericalVerdict(
      `record-stamp date=2026-12-29 tree=${NOT_IN_HISTORY} head=${HEAD}\nPROMISE rows=5 pass=5 miss=0 unmeasured=0 findings=0\n`,
    );
    assert.match(stale, /not in the judged tree's history/, "a foreign tree is named");
    assert.match(stale, /reads red as stale/, "a record taken on a different tree reads stale");
    assert.match(stale, /never a stamp edit/, "the lawful cure is the re-take, not an edit");
  });

  it("a fresh record passes the freshness leg: the judged tree itself, and an ancestor of it", (t) => {
    assert.equal(
      verifyNumericalVerdict(`${stampLine()}PROMISE rows=5 pass=5 miss=0 unmeasured=0 findings=0\n`),
      undefined,
      "a record taken on the judged tree is fresh",
    );
    // The landing shape: the take rides the settled tree and the records
    // commit after it, so the record's tree sits one-plus commits behind
    // HEAD — ancestry, not equality, is the law's landing answer. Needs
    // history: a shallow fetch (CI's default checkout) carries HEAD
    // alone and this leg skips by name.
    const parent = spawnSync("git", ["rev-parse", "HEAD~1"], { cwd: ROOT, encoding: "utf8" });
    if (parent.status !== 0) {
      t.skip(`the checkout carries no parent commit (${(parent.stderr ?? "").trim().split("\n")[0]}) — the ancestry leg needs history; the equality leg above is the live green check`);
      return;
    }
    const parentTree = parent.stdout.trim();
    assert.equal(
      verifyNumericalVerdict(`${stampLine(parentTree)}PROMISE rows=5 pass=5 miss=0 unmeasured=0 findings=0\n`),
      undefined,
      "a record taken on an ancestor of the judged tree is fresh — the landing shape",
    );
  });

  it("the verdict path's spawn-level unrun red: a record that cannot be read, and a file that is not a census record, each exit 1 naming the refusal", () => {
    // The verify layer's missing-tally red is pinned above; this pin holds
    // the tool the release runner actually spawns. A verdict whose record
    // cannot be read (or names no census record at all) must exit 1 with
    // the refusal on stderr, so the runner's `status !== 0` FAIL fires
    // before any verify runs — the acceptance's "an unrun release gate
    // reads red" is the spawn's own exit law, never a pass over an absent
    // record.
    const GATE = join(ROOT, "lab", "numerics", "gate.mjs");
    const missing = spawnSync(
      process.execPath,
      [GATE, "--verdict", join(ROOT, "lab", "results", "numerics-census-absent.json")],
      { cwd: ROOT, encoding: "utf8", timeout: 30_000 },
    );
    assert.equal(missing.status, 1, "a record that cannot be read exits 1");
    assert.match(missing.stderr, /VERDICT-UNREADABLE/, "the refusal names itself");
    assert.match(missing.stderr, /cannot be read/, "the refusal names the reading failure");
    assert.match(missing.stderr, /an unrun gate is red, never green/, "the refusal states the unrun law");
    const notCensus = spawnSync(process.execPath, [GATE, "--verdict", join(ROOT, "package.json")], {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(notCensus.status, 1, "a file that is not a census record exits 1");
    assert.match(notCensus.stderr, /is not a rho-numerics census/, "the shape refusal names itself");
    assert.match(notCensus.stderr, /an unrun gate is red, never green/, "the shape refusal states the unrun law");
  });
});
