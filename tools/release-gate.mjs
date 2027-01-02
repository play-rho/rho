#!/usr/bin/env node
/**
 * The release-gate runner: every gate from docs/release-gates.md, in order,
 * one PASS/FAIL line each.
 *
 * The gate list is the repository's definition of "production-ready before
 * the publish button": the mechanics a release must clear, each naming its
 * verifying command. The doc (docs/release-gates.md) and this script's GATES
 * table are kept in lockstep by tools/release-gates.test.mjs — a gate added
 * to one and not the other fails the suite.
 *
 * Two classes, and the difference matters:
 * - GATE   — release mechanics. A red one means the tree is not shippable
 *            and fails the run (nonzero exit).
 * - RECORD — a readiness measure read from committed data (the perf law
 *            against lab/results/baseline.json). A red record is the
 *            owner's roadmap call (e.g. a kernel wall waiting on its quiet
 *            re-take), so it is reported loudly but does not fail the run.
 *
 * The script never publishes. The actual publish steps are the owner's
 * (docs/release-gates.md, "The owner's steps"); no gate here touches the
 * registry.
 *
 * Usage:
 *   node tools/release-gate.mjs                 # every gate, in order
 *   node tools/release-gate.mjs --fast          # everything but the slow gates
 *   node tools/release-gate.mjs --only a,b      # the named gates only
 *   node tools/release-gate.mjs --list          # the gate table, then exit
 *
 * Per-gate output is captured to a log file under the OS temp dir; the
 * summary names the file, and a failed gate has its last lines printed.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The perf law of docs/release-gates.md: the kernel suite within 1.5x of Rust on V8. */
const PERF_LAW_RATIO = 1.5;

/**
 * The named-guard law over a gate's output: the run may not lose legs to
 * skips silently. The test runner's per-process skip summaries
 * (`skipped N`) total here; zero is the only clean answer — a release run
 * judged over absent legs is not a release run. Anything over zero comes
 * back as this gate's failure text enumerating every skip line the run
 * printed (the summary and each skipped leg's own named reason), so the
 * engineer reads exactly which legs vanished and re-runs them under the
 * conditions they name — a browser installed, a machine quiet — never a
 * pass counted over a corpus that shrank.
 */
export function verifyNoSkippedLegs(out) {
  const total = [...out.matchAll(/ℹ skipped (\d+)/g)].reduce((sum, m) => sum + Number(m[1]), 0);
  if (total === 0) return undefined;
  const lines = out
    .split("\n")
    .filter((line) => /^\s*[-﹣].*#\s/.test(line) || /^ℹ skipped \d+$/.test(line.trim()))
    .slice(0, 60);
  return `${total} leg(s) skipped — a release run tolerates zero named-guard skips; the run's own skip lines:\n${lines.join("\n")}`;
}

/**
 * The numerical gate's verdict over the census harness's --verdict
 * output. The tally line (`PROMISE rows=... pass=... miss=...
 * unmeasured=... findings=...`) is the whole judgment: a missing tally
 * means the harness could not judge, and a gate that could not run is
 * red, never green; a record with no rows is a red; any promise miss is
 * a red (floors 1 and 2 hold the cut — the group's rule); any
 * unmeasured promise row is a red, because the gate never skips a row;
 * and any finding is a red — a broken wall, an unfiled miss or a broken
 * reading in the judged record means the record did not judge clean,
 * and a record that did not judge clean does not verify green (a judged
 * record with findings and zero misses is still a red record).
 *
 * The freshness law: the verdict opens with a `record-stamp` line
 * naming the record's own date and tree stamp beside the tree the
 * verdict ran under. The gate holds the pair: a record that names no
 * tree, or whose tree is not the judged tree itself nor an ancestor of
 * it (`git merge-base --is-ancestor`), was taken on a different tree —
 * its numbers describe code HEAD may not contain — and reads red as
 * stale. Green can only be read from a record this tree's history
 * actually carries: the release ledger marks the numerical group green
 * only from a fresh record. The lawful cure of
 * a stale red is the re-take (a fresh census take through
 * lab/numerics/numerics-run.mjs, quiet-gated per
 * lab/notes/wall-measurement-recipe.md), never a stamp edit; a shallow checkout
 * cannot pass the freshness leg for the same reason the freeze leg's
 * changelog history cannot — the release run fetches full history.
 *
 * The failure text enumerates the harness's own miss and finding lines
 * — planted rows first, so a planted breach names itself at the top of
 * the gate's failure — capped, with the gate log carrying the rest.
 */
export function verifyNumericalVerdict(out) {
  const tally = /PROMISE rows=(\d+) pass=(\d+) miss=(\d+) unmeasured=(\d+) findings=(\d+)/.exec(out);
  if (!tally) {
    return "the census verdict tally (PROMISE rows=...) is missing from the output — a gate that could not run is red, never green";
  }
  const rows = Number(tally[1]);
  const miss = Number(tally[3]);
  const unmeasured = Number(tally[4]);
  const findings = Number(tally[5]);
  const problems = [];
  if (rows === 0) problems.push("the record carries no contract rows — a gate that judged nothing is red, never green");
  if (miss > 0 || unmeasured > 0) {
    const lines = out
      .split("\n")
      .filter((l) => l.startsWith("promise-miss") || l.startsWith("promise-unmeasured"));
    const plantedFirst = [...lines].sort((a, b) => Number(b.includes("(planted)")) - Number(a.includes("(planted)")));
    const cap = 20;
    const shown = plantedFirst.slice(0, cap);
    const rest = plantedFirst.length - shown.length;
    if (miss > 0) {
      problems.push(
        `${miss} promise row(s) missed a promise floor — floors 1 and 2 hold the cut (scalar parity 1.10x of the JS TypedArray twin; an accelerated row 2.5x over its SIMD-off twin or, for the memory-bound band, within 1.5x of the memory copy of the same bytes), so the cut does not hold` +
          (rest > 0 ? ` (first ${cap} of ${plantedFirst.length} miss lines; the gate log carries the rest)` : "") +
          ":\n" +
          shown.join("\n"),
      );
    }
    if (unmeasured > 0) {
      problems.push(
        `${unmeasured} promise row(s) unmeasured — the gate never skips a row, and an unjudged promise is not a pass:\n` +
          plantedFirst
            .filter((l) => l.startsWith("promise-unmeasured"))
            .slice(0, cap)
            .join("\n"),
      );
    }
  }
  if (findings > 0) {
    const findingLines = [
      ...out.split("\n").filter((l) => l.startsWith("broken-reading")),
      // An unfiled promise miss is a finding: the verdict prints it as a
      // miss line with no `(gaps: ...)` filed against it. The plant's own
      // miss is excluded — the plant is the gate's self-test, not the
      // record's finding.
      ...out
        .split("\n")
        .filter((l) => l.startsWith("promise-miss") && !l.includes("(gaps:") && !l.includes("(planted)")),
    ];
    const cap = 20;
    problems.push(
      `${findings} finding(s) in the judged record — a broken wall reading or an unfiled promise miss is a finding, and a record that did not judge clean does not verify green even when every promise floor held` +
        (findingLines.length > cap ? ` (first ${cap} of ${findingLines.length} finding lines; the gate log carries the rest)` : "") +
        ":\n" +
        findingLines.slice(0, cap).join("\n"),
    );
  }
  const freshness = freshnessProblem(out);
  if (freshness) problems.push(freshness);
  if (problems.length > 0) return problems.join("\n\n");
  return undefined;
}

/**
 * The freshness law over the verdict's `record-stamp` line: the record
 * must name its tree, and that tree must be the judged tree itself or
 * an ancestor of it. A verdict with no stamp line, a record with no
 * tree slot (the committed /1 records predate it), or a tree outside
 * HEAD's history all read red — fail closed, never green.
 */
const FULL_HEX = /^[0-9a-f]{40}$/;

function freshnessProblem(out) {
  const stamp = /record-stamp date=(\S+) tree=(\S+) head=(\S+)/.exec(out);
  if (!stamp) {
    return "the verdict cites no record stamp (record-stamp date=... tree=... head=...) — a verdict that cannot name what it judged, and from which tree, is red, never green";
  }
  const [, date, tree, head] = stamp;
  if (!FULL_HEX.test(tree)) {
    return `the record names no tree stamp (date=${date}, tree=${tree}) — a record that cannot attribute itself to a tree cannot prove freshness and reads red as stale; the lawful cure is the re-take (a fresh census take through lab/numerics/numerics-run.mjs, quiet-gated per lab/notes/wall-measurement-recipe.md), never a stamp edit`;
  }
  if (!FULL_HEX.test(head)) {
    return `the verdict names no tree of its own (head=${head}) — a gate that cannot name the tree it judged on is red, never green`;
  }
  if (tree === head) return undefined;
  // Not the same commit: the take may legitimately ride the settled
  // tree while the landing commit follows it (the records commit after
  // the take), so the law asks ancestry, not equality — the record's
  // tree must be part of the judged tree's history. A commit outside it
  // (a lane that never merged, a discarded rebase) or a shallow
  // checkout that cannot prove the walk both read stale.
  const ancestor = spawnSync("git", ["merge-base", "--is-ancestor", tree, head], {
    cwd: ROOT,
    encoding: "utf8",
  });
  if (ancestor.status === 0) return undefined;
  return `the record was taken on tree ${tree} (dated ${date}), which is not in the judged tree's history (head ${head}) — a record taken on a different tree reads red as stale: its numbers describe code HEAD may not contain. The lawful cure is the re-take (a fresh census take through lab/numerics/numerics-run.mjs, quiet-gated per lab/notes/wall-measurement-recipe.md), never a stamp edit; a shallow checkout cannot pass this leg, exactly as the freeze leg's changelog history cannot`;
}

/**
 * The gates, in the order the runner executes them. `slow` gates are skipped
 * by --fast; `record` gates are readiness measures that never fail the run.
 * The command strings are verbatim what a developer types — the doc quotes
 * them and the parity test pins the match, so neither side can drift.
 */
const GATES = [
  {
    id: "build",
    title: "every package compiles; the site builds from repo data",
    cmd: "pnpm build",
    slow: false,
    record: false,
  },
  {
    id: "typecheck",
    title: "every package's tsconfig accepts its sources (tsc --noEmit)",
    cmd: "pnpm typecheck",
    slow: false,
    record: false,
  },
  {
    id: "probes",
    title: "one probe per language claim, all green through the real pipeline",
    cmd: "node tools/claimcheck.mjs",
    slow: false,
    record: false,
    // claimcheck prints its tally and exits 0 even when a probe is red, so
    // the gate reads the tally: RED must be 0 and GREEN must not be.
    verify: (out) => {
      const green = /GREEN=(\d+)/.exec(out);
      const red = /RED=(\d+)/.exec(out);
      if (!green || !red) return "the GREEN=/RED= tally is missing from the output";
      if (Number(red[1]) !== 0) return `${red[1]} probe(s) red — see the RED LIST in the log`;
      if (Number(green[1]) === 0) return "no probes ran (GREEN=0)";
      return undefined;
    },
  },
  {
    id: "metadata",
    title: "release metadata law: versions, licenses, files whitelists, workspace:^",
    cmd: "node --test tools/versions.test.mjs",
    slow: false,
    record: false,
  },
  {
    id: "sync-check",
    title: "every tracked rho source package answers `rho sync --check` green: the materialized package.json carries rho.toml's projection on the rho-owned fields",
    cmd: "node tools/sync-check.mjs",
    slow: false,
    record: false,
  },
  {
    id: "security-policy",
    title: "SECURITY.md states the private reporting channel, supported versions, response window and disclosure law; the checklist names it",
    cmd: "node --test tools/security-policy.test.mjs",
    slow: false,
    record: false,
  },
  {
    id: "bench-programs",
    title: "every benchmark program in lab/kernels/bench compiles, runs, and leaves zero live objects",
    cmd: "python3 tools/memwatch.py run --timeout 3600 -- node lab/bench-run.mjs",
    slow: false,
    record: false,
  },
  {
    id: "suite",
    title: "the whole test corpus: every repo-level tool test but the Chrome leg, every package's fast suite, std, examples, README blocks, demo tools, reliability contracts, the browser legs (skip cleanly without a Chrome) and the compile-scaling soak pins",
    cmd: "pnpm test:all",
    slow: true,
    record: false,
    // The named-guard law: a run whose legs skipped does not pass — the
    // failure text enumerates every skip, so nothing vanishes silently.
    verify: verifyNoSkippedLegs,
  },
  {
    id: "pack",
    title: "the twenty-five public packages pack and audit clean, and rho pack stages every rho source package's publication; a tarball install serves the shipped std",
    cmd: "node --test tools/publish.test.mjs",
    slow: true,
    record: false,
  },
  {
    id: "consumer",
    title: "packed rho libraries through tsc --strict and a bare-prefix install",
    cmd: "node --test tools/libpack.test.mjs",
    slow: true,
    record: false,
  },
  {
    id: "isolated-consumer",
    title: "a packed rho library installs and runs in an isolated /tmp consumer with zero undeclared imports",
    cmd: "node --test tools/isolated-consumer.test.mjs",
    slow: false,
    record: false,
    // The same named-guard law: this gate's npm spawn legs skip with a
    // named line on a saturated machine, and a release run must see them
    // enumerated, never absent.
    verify: verifyNoSkippedLegs,
  },
  {
    id: "site",
    title: "the website builds from live data; stale or malformed bench data fails the build",
    cmd: "python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 -- pnpm --filter @play-rho/site build",
    slow: true,
    record: false,
  },
  {
    id: "fuzz",
    title: "seeded compiler fuzz plus the formatter invariants (fmt idempotence, never lose a comment)",
    cmd: "pnpm fuzz",
    slow: true,
    record: false,
  },
  {
    id: "freeze",
    title: "the freeze criterion (spec/versions.md): [Unreleased] free of breaking entries for 14 consecutive days, the syntax index green; the third leg is this run",
    cmd: "node tools/freeze-check.mjs",
    slow: false,
    record: false,
  },
  {
    id: "numerical",
    title: "the numerical contract's promise floors hold on the current census record: scalar parity 1.10x of the JS TypedArray twin, an accelerated row 2.5x over its SIMD-off twin or within the memory-bound copy floor; every promise row judged, none skipped; every finding a red; green only from a record this tree's history carries",
    cmd: "node lab/numerics/gate.mjs --verdict lab/results/numerics-census.json",
    slow: false,
    record: false,
    // The verdict is on the measurement: any promise miss fails the
    // gate, an unmeasured promise row fails it (the gate never skips a
    // row), any finding in the judged record — a broken wall, an
    // unfiled miss — fails it even when every floor held, and a record
    // that cannot be read fails it at the spawn — an unrun gate is
    // red, never green. The verdict recomputes the promise verdicts
    // from the record's own readings through the same bar resolution
    // the contract generator used (schema.mjs's floorBarFor), so a
    // stale table cannot masquerade. The freshness law: the verdict
    // cites the record's own date and tree stamp beside the tree it
    // judged under, and the verify holds the record's tree against
    // HEAD's history — a record taken on a different tree reads red as
    // stale, so green only ever reads from a fresh record. The
    // planted-breach proof (the verdict's --plant scaling one named
    // row's scalar arm 1.5x in memory, the gate's verify reading the
    // planted miss) rides in tools/release-gates.test.mjs; the fast
    // suite's own ratio pins (tools/kernels-perf.test.mjs,
    // tools/numerics.test.mjs) are the live detectors this gate does
    // not duplicate.
    verify: verifyNumericalVerdict,
  },
  {
    id: "perf-record",
    title: "the committed lab record against the 1.5x-of-Rust law",
    cmd: "(computed from lab/results/baseline.json)",
    slow: false,
    record: true,
  },
];

/** ---------- perf-record: the one computed record ---------- */

/**
 * Read the committed lab record and judge every kernel against the perf
 * law. Returns { lines, reds }: one line per kernel and the red ids. A
 * missing or malformed record is itself a red — the law needs its record.
 */
function perfRecord() {
  const lines = [];
  const reds = [];
  let raw;
  try {
    raw = readFileSync(join(ROOT, "lab", "results", "baseline.json"), "utf8");
  } catch {
    return {
      lines: ["record: lab/results/baseline.json is missing — run `pnpm bench` on a quiet machine"],
      reds: ["perf-record"],
    };
  }
  let baseline;
  try {
    baseline = JSON.parse(raw);
  } catch (e) {
    return {
      lines: [`record: lab/results/baseline.json does not parse (${e.message})`],
      reds: ["perf-record"],
    };
  }
  const kernels = baseline?.kernels ?? {};
  const names = Object.keys(kernels);
  if (names.length === 0) {
    return {
      lines: ["record: lab/results/baseline.json carries no kernels"],
      reds: ["perf-record"],
    };
  }
  lines.push(`record: lab/results/baseline.json, measured ${baseline.date} — the law is <= ${PERF_LAW_RATIO}x of Rust on V8`);
  for (const name of names) {
    const k = kernels[name];
    const ratio =
      typeof k.ratio_rust === "number"
        ? k.ratio_rust
        : typeof k.rho_ms === "number" && typeof k.rust_ms === "number" && k.rust_ms > 0
          ? k.rho_ms / k.rust_ms
          : undefined;
    if (ratio === undefined) {
      lines.push(`  ${name}: no rho/rust timing pair recorded`);
      reds.push(`perf-record:${name}`);
      continue;
    }
    if (ratio <= PERF_LAW_RATIO) {
      lines.push(`  ${name}: ${ratio.toFixed(2)}x of Rust — PASS`);
    } else {
      lines.push(
        `  ${name}: ${ratio.toFixed(2)}x of Rust — RED (> ${PERF_LAW_RATIO.toFixed(2)}x; ` +
          "a language-performance call, not a release-mechanics failure)",
      );
      reds.push(`perf-record:${name}`);
    }
  }
  return { lines, reds };
}

/** ---------- the runner ---------- */

function parseArgs(argv) {
  const opts = { fast: false, only: undefined, list: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--fast") opts.fast = true;
    else if (argv[i] === "--list") opts.list = true;
    else if (argv[i] === "--only") {
      opts.only = (argv[i + 1] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      i++;
    } else {
      console.error(`release-gate: unknown argument '${argv[i]}'`);
      process.exit(2);
    }
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.only) {
    const known = new Set(GATES.map((g) => g.id));
    const unknown = opts.only.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      console.error(`release-gate: unknown gate(s): ${unknown.join(", ")}`);
      console.error(`known gates: ${[...known].join(", ")}`);
      process.exit(2);
    }
  }

  if (opts.list) {
    console.log("id\tclass\tcommand\ttitle");
    for (const g of GATES) {
      const cls = g.record ? "record" : g.slow ? "gate (slow)" : "gate";
      console.log(`${g.id}\t${cls}\t${g.cmd}\t${g.title}`);
    }
    return;
  }

  let gates = GATES;
  if (opts.fast) gates = gates.filter((g) => !g.slow || g.record);
  if (opts.only) gates = gates.filter((g) => opts.only.includes(g.id));

  const work = mkdtempSync(join(tmpdir(), "rho-release-gate-"));
  const results = [];
  const t0 = Date.now();

  console.log(`release-gate: ${gates.length} gate(s) over ${GATES.length} defined; logs in ${work}\n`);

  for (const gate of gates) {
    const started = Date.now();
    process.stdout.write(`  ${gate.id.padEnd(12)} ... `);
    let outcome;
    let logPath = "";
    if (gate.id === "perf-record") {
      const { lines, reds } = perfRecord();
      outcome = {
        status: reds.length === 0 ? "PASS" : "RED",
        detail: lines.join("\n"),
        note: reds.length === 0 ? undefined : `${reds.length} red record(s) — the owner's call`,
      };
    } else {
      const logFile = join(work, `${gate.id}.log`);
      const run = spawnSync(gate.cmd, {
        cwd: ROOT,
        shell: true,
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
        env: { ...process.env, RHO_RELEASE_GATE: "1" },
      });
      const out = `${run.stdout ?? ""}${run.stderr ?? ""}`;
      writeFileSync(logFile, out);
      logPath = logFile;
      if (run.status !== 0) {
        outcome = { status: "FAIL", detail: tail(out), note: `exit ${run.status}` };
      } else if (gate.verify) {
        const problem = gate.verify(out);
        outcome = problem
          ? { status: "FAIL", detail: tail(out), note: problem }
          : { status: "PASS", detail: undefined };
      } else {
        outcome = { status: "PASS", detail: undefined };
      }
    }
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    results.push({ gate, outcome, secs, logPath });
    console.log(`${outcome.status} (${secs}s)`);
    if (outcome.status === "RED") {
      for (const line of outcome.detail.split("\n")) console.log(`    ${line}`);
    } else if (outcome.status === "FAIL") {
      console.log(`    ${outcome.note ?? ""}`);
      if (outcome.detail) {
        for (const line of outcome.detail.split("\n")) console.log(`    ${line}`);
      }
    }
  }

  // The summary: gates first (exit-blocking), then records (reported).
  const failed = results.filter((r) => r.outcome.status === "FAIL");
  const redRecords = results.filter((r) => r.outcome.status === "RED");
  const passed = results.filter((r) => r.outcome.status === "PASS");

  console.log("\nrelease-gate summary");
  for (const r of results) {
    const mark = r.outcome.status === "PASS" ? "PASS" : r.outcome.status === "RED" ? "RED " : "FAIL";
    console.log(`  [${mark}] ${r.gate.id.padEnd(12)} ${r.gate.record ? "record" : "gate  "} ${r.secs.padStart(6)}s  ${r.gate.title}`);
  }
  console.log(`\n  ${passed.length} pass, ${failed.length} failed gate(s), ${redRecords.length} red record(s); ${((Date.now() - t0) / 1000).toFixed(0)}s total`);
  if (failed.length > 0) {
    console.log("\n  failed gates (a red gate means the tree is not shippable):");
    for (const r of failed) console.log(`    - ${r.gate.id}: ${r.outcome.note ?? "see log"}${r.logPath ? ` — log ${r.logPath}` : ""}`);
  }
  if (redRecords.length > 0) {
    console.log("\n  red records (measures, not mechanics — the owner's call, reported not blocking):");
    for (const r of redRecords) console.log(`    - ${r.gate.id}: see the record lines above`);
  }
  // The logs stay: a failed gate's full output is the release engineer's
  // next read, and the OS clears the temp dir on its own schedule.
  console.log(`\n  per-gate logs kept in ${work}`);
  console.log("\n  the publish steps themselves are the owner's; this script never runs them (docs/release-gates.md).");

  process.exit(failed.length === 0 ? 0 : 1);
}

/** The last lines of a gate log, for the failure report. */
function tail(out, lines = 30) {
  const all = out.split("\n").filter((l) => l.length > 0);
  const slice = all.slice(-lines);
  return slice.length < all.length ? `[... ${all.length - slice.length} earlier lines in the log]\n${slice.join("\n")}` : slice.join("\n");
}

/** The gates table, exported for the lockstep suite's law pins. */
export { GATES };

// The runner runs when executed as the entry script; an import (the
// lockstep suite's law pins read the table and the verify directly) sees
// only the exports.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
