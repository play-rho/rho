/**
 * The CLI's machine-readable reporters: the serializers behind `rho test
 * --reporter junit|json`, `rho lint --format sarif|json` and `rho fmt
 * --format json`. Every serializer reads the SAME results the human reporter
 * reads — the runner's `TestOutcome` rows, the lint pass's finding rows, the
 * format pass's per-file rows — collected once by the command and rendered
 * here; no reporter re-derives or re-collects anything. The JSON documents
 * and the SARIF output are plain `JSON.stringify(..., 2)` text; the JUnit
 * output is escaped XML. Durations are the runner's own wall clock and are
 * reported, never asserted, by the pins.
 */

import { DIAGNOSTIC_CODES, errorsUrl, type DiagnosticCodeInfo } from "@play-rho/compiler/diagnostics";

/** Per-file statement coverage, as `rho test --coverage` reads it out. */
export interface TestCoverageFile {
  /** The source's display path (the diagnostic law's label). */
  file: string;
  /** Statement sites the file contributed to the compiled module. */
  total: number;
  /** Sites the run executed at least once. */
  covered: number;
  /** Per-line execution counts, ascending by line (LCOV's DA records). */
  lines: { line: number; count: number }[];
}

/** A rho source position a failure is addressed at (1-based line and column). */
export interface TestFailureLocation {
  file: string;
  line: number;
  column: number;
}

/** What one test file did under `rho test`. */
export interface TestOutcome {
  /** The result line's name: the file's `// title:`, else its path from cwd. */
  name: string;
  /** The file's path from the working directory, when the runner knows it. */
  file?: string;
  passed: boolean;
  /** Why the test failed, when it did. */
  reason?: string;
  /**
   * The rho source location the failure is addressed at, when the runner
   * resolved one — a compile failure's first diagnostic, a trap's offset.
   * A suite that simply returned nonzero has no offset to name.
   */
  location?: TestFailureLocation;
  /** The run's wall-clock duration in milliseconds, when the runner timed it. */
  durationMs?: number;
  /** A full diagnostic (a compile error) printed under the result line. */
  diagnostic?: string;
  /** The run's own stdout, shown under a failure: the suite's report lines. */
  stdout?: string;
  /**
   * The suite's skip lines on a green run (std/test's `label: skipped
   * (reason)` report lines, recognized in the suite's own stdout — the one
   * channel a wasm suite has), shown indented under the passing verdict:
   * a skip is a named line, never a silent one. A run with no skips
   * carries none.
   */
  skips?: string[];
  /**
   * The leak report the exit check rendered for the run, shown under a
   * failure: one line per leaked type with its allocation sites, the fix
   * note last. Present when the run left heap objects alive and the build
   * did not opt out — the failure the check itself produces carries it, and
   * a run that failed for another reason but also leaked shows it under its
   * own verdict.
   */
  leakReport?: string;
  /**
   * The run's per-source-file statement coverage (`--coverage`): one entry
   * per source file that contributed statement sites to the compiled module
   * (the test file itself, its imported project files, the std units it
   * pulled in), sorted by display path. Present only when the flag asked for
   * the instrumented build and the run left an instance to read — a
   * `--wasmtime` run reports none, and a file that never compiled neither.
   */
  coverage?: TestCoverageFile[];
}

/** The tallies a test run's reporters close with. */
export interface TestRunSummary {
  passed: number;
  failed: number;
  /** Files the `--filter` selection dropped. */
  filteredOut: number;
  /** The whole run's wall-clock duration in milliseconds. */
  durationMs: number;
}

/** One lint pass row, shared by the SARIF and the plain-JSON reporter. */
export interface LintFindingRow {
  /**
   * The diagnostic's severity: warning (a gating lint finding), hint (a
   * non-gating advisory, W0012) or error (a diagnostic that refused the
   * file).
   */
  severity: "warning" | "hint" | "error";
  /** The diagnostic's registry code, null when the diagnostic carries none. */
  code: string | null;
  message: string;
  /** The file's path from the working directory (forward slashes). */
  file: string;
  line: number;
  column: number;
  /** Whether a mechanical fix rode the finding (`rho lint --fix` applies it). */
  fixable: boolean;
}

/** The tallies a lint run's reporters close with. */
export interface LintRunSummary {
  /** Files the search swept. */
  files: number;
  /** Gating findings (warnings) the sweep raised. */
  findings: number;
  /** Non-gating hints (W0012) the sweep raised; they never fail the run. */
  hints: number;
  errors: number;
  /** Files the pass could not read, check or fix. */
  failedFiles: number;
}

/** One format pass row, for the `rho fmt --format json` reporter. */
export interface FmtFileRow {
  file: string;
  message: string;
}

/** The `rho fmt --format json` document's payload. */
export interface FmtRunDocument {
  /** "write" (in place), "check" (--check) — --diff refuses the JSON reporter. */
  mode: "write" | "check";
  /**
   * Files rewritten in place (write mode), or files whose bytes the
   * formatter would change (check mode).
   */
  changed: string[];
  /** Files already in the canonical form, nothing written. */
  unchanged: string[];
  /**
   * The unplaced-comment law's files: comments the formatter cannot place,
   * so the file is left byte-for-byte alone — a comment is never dropped.
   */
  unplacedComments: string[];
  /** Files the pass could not read or parse, each with the reason. */
  failed: FmtFileRow[];
}

/** JUnit's seconds spelling: milliseconds over a 3-decimal string. */
function junitSeconds(ms: number | undefined): string {
  return ((ms ?? 0) / 1000).toFixed(3);
}

/** Escape text for XML body and attribute positions. */
function xmlEscape(text: string): string {
  return text
    // Strip the control characters XML cannot carry; tabs and newlines stay.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** One failure's evidence, in the order the human reporter prints it. */
function junitFailureBody(outcome: TestOutcome): string {
  const parts: string[] = [];
  if (outcome.location !== undefined) {
    parts.push(`at ${outcome.location.file}:${outcome.location.line}:${outcome.location.column}`);
  }
  if (outcome.diagnostic !== undefined && outcome.diagnostic !== "") {
    parts.push(outcome.diagnostic);
  }
  if (outcome.leakReport !== undefined && outcome.leakReport !== "") {
    parts.push(outcome.leakReport);
  }
  return parts.join("\n");
}

/**
 * The whole run as one JUnit document: one `testsuite` per test file (the
 * runner's suite unit — the file's std/test Suite is the file's own
 * business, reported through the file's verdict), one `testcase` per suite
 * run. A failure carries its message (the verdict's reason) and, as its
 * body, the rho source location the runner resolved plus the diagnostic and
 * leak report the human reporter prints under the verdict; the suite's own
 * stdout rides the standard `system-out` element. Coverage has no JUnit
 * slot — the JSON reporter and the LCOV tracefile carry it.
 */
export function renderTestJunit(outcomes: TestOutcome[], summary: TestRunSummary): string {
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push(
    `<testsuites name="rho test" tests="${summary.passed + summary.failed}" failures="${summary.failed}" time="${junitSeconds(summary.durationMs)}">`,
  );
  for (const outcome of outcomes) {
    const file = outcome.file ?? outcome.name;
    lines.push(
      `  <testsuite name="${xmlEscape(outcome.name)}" tests="1" failures="${outcome.passed ? 0 : 1}" time="${junitSeconds(outcome.durationMs)}">`,
    );
    if (outcome.passed) {
      lines.push(
        `    <testcase name="${xmlEscape(outcome.name)}" classname="${xmlEscape(file)}" time="${junitSeconds(outcome.durationMs)}"/>`,
      );
    } else {
      lines.push(
        `    <testcase name="${xmlEscape(outcome.name)}" classname="${xmlEscape(file)}" time="${junitSeconds(outcome.durationMs)}">`,
      );
      const body = junitFailureBody(outcome);
      const message = xmlEscape(outcome.reason ?? "failed");
      if (body === "") {
        lines.push(`      <failure message="${message}"/>`);
      } else {
        lines.push(`      <failure message="${message}">${xmlEscape(body)}</failure>`);
      }
      if (outcome.stdout !== undefined && outcome.stdout !== "") {
        lines.push(`      <system-out>${xmlEscape(outcome.stdout)}</system-out>`);
      }
      lines.push("    </testcase>");
    }
    lines.push("  </testsuite>");
  }
  lines.push("</testsuites>");
  return lines.join("\n") + "\n";
}

/** The JSON spelling of one outcome: the fields the human line reads. */
function testOutcomeJson(outcome: TestOutcome): Record<string, unknown> {
  const row: Record<string, unknown> = {
    name: outcome.name,
    file: outcome.file ?? outcome.name,
    passed: outcome.passed,
    durationMs: outcome.durationMs ?? null,
  };
  if (!outcome.passed) {
    row.reason = outcome.reason ?? "failed";
    if (outcome.location !== undefined) row.location = outcome.location;
  }
  if (outcome.diagnostic !== undefined) row.diagnostic = outcome.diagnostic;
  if (outcome.stdout !== undefined) row.stdout = outcome.stdout;
  if (outcome.skips !== undefined) row.skips = outcome.skips;
  if (outcome.leakReport !== undefined) row.leakReport = outcome.leakReport;
  if (outcome.coverage !== undefined) row.coverage = outcome.coverage;
  return row;
}

/**
 * The whole run as one JSON document: the runner's tallies plus one entry
 * per test file, in discovery order, carrying exactly the fields the human
 * reporter prints (a passing file's entry stops at the verdict; a failing
 * one adds its reason, location, evidence and coverage).
 */
export function renderTestJson(outcomes: TestOutcome[], summary: TestRunSummary): string {
  const doc = {
    tool: "rho",
    command: "test",
    passed: summary.passed,
    failed: summary.failed,
    filteredOut: summary.filteredOut,
    durationMs: summary.durationMs,
    suites: outcomes.map(testOutcomeJson),
  };
  return JSON.stringify(doc, null, 2) + "\n";
}

/** The SARIF spelling of one registry row: the rule the results cite. */
function sarifRule(row: DiagnosticCodeInfo): Record<string, unknown> {
  return {
    id: row.code,
    name: row.name,
    shortDescription: { text: row.summary },
    fullDescription: { text: row.cause },
    help: { text: row.fix },
    helpUri: errorsUrl(row.code),
  };
}

/** A path as an artifactLocation URI: forward slashes, spaces escaped. */
function sarifUri(file: string): string {
  return file.split("\\").join("/").replace(/ /g, "%20");
}

/**
 * The lint pass as one SARIF 2.1.0 document: the tool is "rho", the driver's
 * rules are the diagnostics registry's rows (imported, never duplicated),
 * and each result is one finding or refusing diagnostic with its location
 * and level (warning -> warning, hint -> note, error -> error; the hint is
 * the one level that never fails the run).
 */
export function renderLintSarif(findings: LintFindingRow[], version: string): string {
  const doc = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "rho",
            version,
            informationUri: "https://github.com/play-rho/rho",
            rules: DIAGNOSTIC_CODES.map(sarifRule),
          },
        },
        results: findings.map((finding) => ({
          ruleId: finding.code,
          // SARIF's level vocabulary has no hint: an advisory reports at
          // the `note` level, and it alone never fails the run.
          level: finding.severity === "hint" ? "note" : finding.severity === "warning" ? "warning" : "error",
          message: { text: finding.message },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: sarifUri(finding.file) },
                region: { startLine: finding.line, startColumn: finding.column },
              },
            },
          ],
        })),
      },
    ],
  };
  return JSON.stringify(doc, null, 2) + "\n";
}

/**
 * The lint pass as one plain JSON document: the run's tallies plus one row
 * per finding and per refusing diagnostic, in sweep order, each with its
 * location and — for findings — whether `rho lint --fix` applies a fix.
 */
export function renderLintJson(findings: LintFindingRow[], summary: LintRunSummary): string {
  const doc = {
    tool: "rho",
    command: "lint",
    summary: summary,
    findings: findings
      .filter((row) => row.severity === "warning")
      .map(({ severity, ...row }) => ({ ...row, fixable: row.fixable })),
    // The hints ride their own list: a consumer gating on `findings` (or
    // the exit status) never counts an advisory it did not ask about.
    hints: findings
      .filter((row) => row.severity === "hint")
      .map(({ severity, ...row }) => ({ ...row, fixable: row.fixable })),
    errors: findings.filter((row) => row.severity === "error"),
  };
  return JSON.stringify(doc, null, 2) + "\n";
}

/**
 * The format pass as one plain JSON document: the mode, the per-file rows
 * (changed, unchanged, the unplaced-comment law's untouched files, the
 * failures) and the counts. `--diff` refuses this reporter — the diff is
 * stdout's payload and one channel cannot carry both.
 */
export function renderFmtJson(doc: FmtRunDocument): string {
  const out = {
    tool: "rho",
    command: "fmt",
    mode: doc.mode,
    changed: doc.changed,
    unchanged: doc.unchanged,
    unplacedComments: doc.unplacedComments,
    failed: doc.failed,
    summary: {
      changed: doc.changed.length,
      unchanged: doc.unchanged.length,
      unplacedComments: doc.unplacedComments.length,
      failed: doc.failed.length,
    },
  };
  return JSON.stringify(out, null, 2) + "\n";
}
