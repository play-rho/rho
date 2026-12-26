/**
 * The machine reporters' schema pins: `rho test --reporter junit|json`,
 * `rho lint --format sarif|json` and `rho fmt --format json`, asserted
 * field by field on the committed fixture project
 * (test/fixtures/reporters — one clean module, one deliberate W0210
 * finding, and five test files: passing, failing a check, not compiling,
 * trapping at runtime, leaking at exit — one fixture per failure family,
 * so every evidence field the reporters carry is populated by some
 * suite). Each run starts the built CLI as a new process, exactly the way
 * a user does. The in-code expectations below are the schemas; a field a
 * duration would make nondeterministic is pinned by shape (the format the
 * serializers spell), never by value.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, cpSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIAGNOSTIC_CODES, VERSION, errorsUrl } from "@play-rho/compiler";
import { loadGateSkip } from "../../../tools/load-gate.mjs";
import { STD_PKG } from "../../../tools/package-catalog.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const FIXTURE = fileURLToPath(new URL("./fixtures/reporters", import.meta.url));

// The load gate (tools/load-gate.mjs): every case here spawns the CLI and
// compiles the fixture's files, so on a saturated machine the whole file
// skips with a named line instead of piling compiles onto a dying runner.
const loadSkip = loadGateSkip();

/** Run the CLI from inside `dir`. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Copy the committed fixture into a fresh scratch directory and lay the
 * declared std dependency's install down beside it: the node_modules
 * symlink to this repo's own checkout, the layout a workspace install
 * leaves — the route the fixture's rho.toml declares resolves through
 * it exactly as the build resolves a real install. */
function fixtureCopy(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cpSync(FIXTURE, dir, { recursive: true });
  mkdirSync(join(dir, "node_modules", "@play-rho"), { recursive: true });
  symlinkSync(STD_PKG, join(dir, "node_modules", "@play-rho", "std"), "dir");
  return dir;
}

/** Escape text the serializer's way, for the expected document bodies. */
function xmlEscape(text) {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * The fixture's compile-failure evidence, byte for byte: the failed test's
 * location and the diagnostic the runner attaches — the same strings the
 * JUnit body and the JSON `diagnostic` field carry.
 */
const TYPO_AT = "at tests/typo.test.rho:7:20";
const TYPO_DIAGNOSTIC = [
  "tests/typo.test.rho:7:20: error[E0205]: initializing 'count': expected 'i32', found 'string'",
  "  |",
  '7 |   let count: i32 = "four";',
  "  |                    ^^^^^^",
  "",
  "note: expected 'i32' because of this annotation",
  "  |",
  '7 |   let count: i32 = "four";',
  "  |              ^^^",
].join("\n");

/**
 * The trap family's evidence: the trap's own message at the rho source
 * offset the record resolves, the JUnit body carrying the location line.
 */
const TRAP_REASON = "index 9 out of bounds (length 0) at tests/trap.test.rho:7:3";
const TRAP_BODY = "at tests/trap.test.rho:7:3";

/**
 * The leak family's evidence: the exit check's verdict line and the full
 * report — the type and the allocation site per object, the fix note last.
 */
const LEAK_REASON = "4 live objects at exit at tests/leak.test.rho:12:15";
const LEAK_REPORT = [
  "leak report: 4 live objects at exit",
  "  2 × Node (allocated at tests/leak.test.rho:12, tests/leak.test.rho:13)",
  "  2 × Option[Node] (allocated at tests/leak.test.rho:14, tests/leak.test.rho:15)",
  "leak fix: break the cycle with a weak reference — store 'Weak.new(x)', read it back with '.upgrade()' — or drop every owner before main returns; '[build] allow-leaks = true' turns this check off",
].join("\n");

describe("rho test --reporter junit — the JUnit document's schema", { skip: loadSkip }, () => {
  it("one testsuite per test file, one testcase per suite run, failures carry the location", () => {
    const dir = fixtureCopy("rho-junit-");
    try {
      const result = rhoIn(dir, "test", "--reporter", "junit");
      // The verdict is the exit status, reporter or not: four failures.
      assert.equal(result.status, 1, result.stdout + result.stderr);
      // stdout carries the document and nothing else.
      const doc = result.stdout;
      assert.match(doc, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n/);
      // Every time attribute is a duration spelled in JUnit seconds.
      const times = [...doc.matchAll(/time="([^"]+)"/g)].map((m) => m[1]);
      assert.ok(times.length >= 11, `the run's, the suites' and the cases' times are present: ${times.length}`);
      for (const time of times) assert.match(time, /^\d+\.\d{3}$/, `a JUnit seconds spelling: '${time}'`);
      // The whole document, with the durations normalized away: the schema,
      // the order, the messages and the XML escaping, field by field.
      const normalized = doc.replace(/time="[^"]+"/g, 'time="T"');
      assert.equal(
        normalized,
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<testsuites name="rho test" tests="5" failures="4" time="T">',
          '  <testsuite name="Reporter Fixture Two Plus Two" tests="1" failures="1" time="T">',
          '    <testcase name="Reporter Fixture Two Plus Two" classname="tests/fail.test.rho" time="T">',
          '      <failure message="main() returned 1"/>',
          "      <system-out>two plus two: want 5, got 4",
          "</system-out>",
          "    </testcase>",
          "  </testsuite>",
          '  <testsuite name="Reporter Fixture Leak" tests="1" failures="1" time="T">',
          '    <testcase name="Reporter Fixture Leak" classname="tests/leak.test.rho" time="T">',
          `      <failure message="${xmlEscape(LEAK_REASON)}">${xmlEscape(LEAK_REPORT)}</failure>`,
          "    </testcase>",
          "  </testsuite>",
          '  <testsuite name="Reporter Fixture Math" tests="1" failures="0" time="T">',
          '    <testcase name="Reporter Fixture Math" classname="tests/math.test.rho" time="T"/>',
          "  </testsuite>",
          '  <testsuite name="tests/trap.test.rho" tests="1" failures="1" time="T">',
          '    <testcase name="tests/trap.test.rho" classname="tests/trap.test.rho" time="T">',
          `      <failure message="${xmlEscape(TRAP_REASON)}">${xmlEscape(TRAP_BODY)}</failure>`,
          "    </testcase>",
          "  </testsuite>",
          '  <testsuite name="Reporter Fixture Typo" tests="1" failures="1" time="T">',
          '    <testcase name="Reporter Fixture Typo" classname="tests/typo.test.rho" time="T">',
          `      <failure message="failed to compile">${xmlEscape(TYPO_AT)}\n${xmlEscape(TYPO_DIAGNOSTIC)}</failure>`,
          "    </testcase>",
          "  </testsuite>",
          "</testsuites>",
          "",
        ].join("\n"),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a filter shapes the document: only the matching suite rides, the count follows", () => {
    const dir = fixtureCopy("rho-junit-");
    try {
      const result = rhoIn(dir, "test", "--reporter", "junit", "--filter", "Math");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const normalized = result.stdout.replace(/time="[^"]+"/g, 'time="T"');
      assert.equal(
        normalized,
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<testsuites name="rho test" tests="1" failures="0" time="T">',
          '  <testsuite name="Reporter Fixture Math" tests="1" failures="0" time="T">',
          '    <testcase name="Reporter Fixture Math" classname="tests/math.test.rho" time="T"/>',
          "  </testsuite>",
          "</testsuites>",
          "",
        ].join("\n"),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an unknown reporter name is a usage refusal naming the valid values", () => {
    const dir = fixtureCopy("rho-junit-");
    try {
      const result = rhoIn(dir, "test", "--reporter", "xml");
      assert.equal(result.status, 2, result.stdout + result.stderr);
      assert.match(result.stderr, /error: unknown reporter 'xml' for 'rho test' \(accepted: human, junit, json\)/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("rho test --reporter json — the JSON document's schema", { skip: loadSkip }, () => {
  it("the tallies and one entry per suite, carrying what the human verdict lines print", () => {
    const dir = fixtureCopy("rho-testjson-");
    try {
      const result = rhoIn(dir, "test", "--reporter", "json");
      assert.equal(result.status, 1, result.stdout + result.stderr);
      const doc = JSON.parse(result.stdout);
      // The envelope: the tool, the command, the tallies, the wall clock.
      assert.equal(doc.tool, "rho");
      assert.equal(doc.command, "test");
      assert.equal(doc.passed, 1);
      assert.equal(doc.failed, 4);
      assert.equal(doc.filteredOut, 0);
      assert.equal(typeof doc.durationMs, "number");
      assert.ok(doc.durationMs >= 0);
      // One entry per file, in discovery order.
      assert.equal(doc.suites.length, 5);
      const [fail, leak, math, trap, typo] = doc.suites;
      // A passing entry stops at the verdict plus its duration.
      assert.deepEqual(
        { name: math.name, file: math.file, passed: math.passed, reason: math.reason, location: math.location },
        { name: "Reporter Fixture Math", file: "tests/math.test.rho", passed: true, reason: undefined, location: undefined },
      );
      assert.equal(typeof math.durationMs, "number");
      // A check failure carries its reason and its own stdout.
      assert.deepEqual(
        { name: fail.name, file: fail.file, passed: fail.passed, reason: fail.reason, location: fail.location, diagnostic: fail.diagnostic },
        {
          name: "Reporter Fixture Two Plus Two",
          file: "tests/fail.test.rho",
          passed: false,
          reason: "main() returned 1",
          location: undefined,
          diagnostic: undefined,
        },
      );
      assert.equal(fail.stdout, "two plus two: want 5, got 4\n");
      // A compile failure carries the rho source location and the diagnostic.
      assert.deepEqual(typo.location, { file: "tests/typo.test.rho", line: 7, column: 20 });
      assert.equal(typo.reason, "failed to compile");
      assert.equal(typo.diagnostic, TYPO_DIAGNOSTIC);
      assert.equal(typo.stdout, undefined);
      assert.equal(typo.leakReport, undefined);
      // A trap carries the trap's own message at the resolved offset and
      // the location it names; a file without a title line names itself by
      // its path.
      assert.equal(trap.name, "tests/trap.test.rho");
      assert.equal(trap.file, "tests/trap.test.rho");
      assert.equal(trap.reason, TRAP_REASON);
      assert.deepEqual(trap.location, { file: "tests/trap.test.rho", line: 7, column: 3 });
      assert.equal(trap.stdout, "");
      assert.equal(trap.diagnostic, undefined);
      // A leak carries the exit check's verdict and the full report —
      // nothing else, and no location beyond the reason's own spelling.
      assert.equal(leak.reason, LEAK_REASON);
      assert.equal(leak.leakReport, LEAK_REPORT);
      assert.equal(leak.stdout, "");
      assert.equal(leak.location, undefined);
      assert.equal(leak.diagnostic, undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--filter shapes the document: the dropped files name themselves in filteredOut", () => {
    const dir = fixtureCopy("rho-testjson-");
    try {
      const result = rhoIn(dir, "test", "--reporter", "json", "--filter", "Math");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const doc = JSON.parse(result.stdout);
      assert.equal(doc.passed, 1);
      assert.equal(doc.failed, 0);
      assert.equal(doc.filteredOut, 4);
      assert.equal(doc.suites.length, 1);
      assert.equal(doc.suites[0].name, "Reporter Fixture Math");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("rho lint --format sarif — the SARIF 2.1.0 document's schema", { skip: loadSkip }, () => {
  it("the driver's rules are the registry's rows; the finding is one result with its location", () => {
    const dir = fixtureCopy("rho-sarif-");
    try {
      const result = rhoIn(dir, "lint", "--format", "sarif", "src");
      assert.equal(result.status, 1, result.stdout + result.stderr);
      const doc = JSON.parse(result.stdout);
      assert.equal(doc.$schema, "https://json.schemastore.org/sarif-2.1.0.json");
      assert.equal(doc.version, "2.1.0");
      assert.equal(doc.runs.length, 1);
      const run = doc.runs[0];
      assert.equal(run.tool.driver.name, "rho");
      assert.equal(run.tool.driver.version, VERSION);
      assert.equal(run.tool.driver.informationUri, "https://github.com/play-rho/rho");
      // The rules are the diagnostics registry's rows, serialized — never a
      // hand-maintained copy.
      assert.equal(run.tool.driver.rules.length, DIAGNOSTIC_CODES.length);
      const w0209 = run.tool.driver.rules.find((rule) => rule.id === "W0210");
      assert.deepEqual(w0209, {
        id: "W0210",
        name: "manual-index-loop",
        shortDescription: { text: "a `let mut i = 0; while i < xs.len() { ... xs[i] ...; i += 1 }` loop pacing itself by hand — a report-only style warning, never an automatic rewrite" },
        fullDescription: {
          text: "a `let mut` counter starts at 0 and a `while` compares it against a `.len()` whose sequence the body indexes by that counter, stepping it with a trailing `i += 1` — the manual spelling of an indexed walk. The lints ride `rho lint` and the language server, never a plain compile; a loop whose body lacks the `xs[i]` read (a bare counting loop) is not the shape and stays silent",
        },
        help: {
          text: "rewrite by hand only after checking that `for i in 0..xs.len()` preserves meaning: a range evaluates its bounds once, while the `while` re-evaluates `xs.len()` every iteration. Arrays alias, so a call or another binding may grow the sequence; a user-defined `len`, `Index.get` or `Index.set` may also have effects, and the counter may be read after the loop or captured by a closure. `rho lint --fix` deliberately never rewrites W0210",
        },
        helpUri: errorsUrl("W0210"),
      });
      // One result: the fixture's deliberate finding, warning level, located.
      assert.equal(run.results.length, 1);
      assert.deepEqual(run.results[0], {
        ruleId: "W0210",
        level: "warning",
        message: {
          text: "'i' paces the loop by hand — 'let mut i = 0; while i < xs.len() { ... xs[i] ...; i += 1 }' is the manual index loop (consider 'for i in 0..xs.len()' only after checking that the sequence length, the counter's lifetime and the indexed reads keep their meaning; 'rho lint --fix' does not rewrite it)",
        },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: "src/loop.rho" },
              region: { startLine: 7, startColumn: 3 },
            },
          },
        ],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a file the compiler refuses carries its diagnostics as error-level results", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-sarif-"));
    try {
      // A refusing file beside the fixture's clean one: the error rides the
      // document at its own location, and the exit status stays 1.
      writeFileSync(
        join(dir, "broken.rho"),
        'fn main() -> i32 {\n  let count: i32 = "four";\n  0\n}\n',
      );
      writeFileSync(join(dir, "clean.rho"), "fn main() -> i32 {\n  0\n}\n");
      const result = rhoIn(dir, "lint", "--format", "sarif", ".");
      assert.equal(result.status, 1, result.stdout + result.stderr);
      const doc = JSON.parse(result.stdout);
      const errors = doc.runs[0].results.filter((row) => row.level === "error");
      assert.ok(errors.length >= 1, "the refusing file's diagnostic is in the results");
      const first = errors[0];
      assert.equal(first.level, "error");
      assert.match(first.ruleId ?? "", /^E\d{4}$/);
      assert.equal(first.locations[0].physicalLocation.artifactLocation.uri, "broken.rho");
      assert.equal(first.locations[0].physicalLocation.region.startLine, 2);
      assert.ok(typeof first.locations[0].physicalLocation.region.startColumn, "number");
      assert.match(first.message.text, /expected 'i32', found 'string'/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a clean tree answers the empty success document: no results, the rules still whole, exit 0", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-sarif-"));
    try {
      writeFileSync(join(dir, "clean.rho"), "fn main() -> i32 {\n  0\n}\n");
      const result = rhoIn(dir, "lint", "--format", "sarif", ".");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const doc = JSON.parse(result.stdout);
      assert.equal(doc.version, "2.1.0");
      assert.equal(doc.runs.length, 1);
      assert.equal(doc.runs[0].tool.driver.rules.length, DIAGNOSTIC_CODES.length, "the rules ride even with nothing to report");
      assert.deepEqual(doc.runs[0].results, []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an unknown format name is a usage refusal naming the valid values", () => {
    const dir = fixtureCopy("rho-sarif-");
    try {
      const result = rhoIn(dir, "lint", "--format", "xml", "src");
      assert.equal(result.status, 2, result.stdout + result.stderr);
      assert.match(result.stderr, /error: unknown format 'xml' for 'rho lint' \(accepted: human, sarif, json\)/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("rho lint --format json — the plain JSON document's schema", { skip: loadSkip }, () => {
  it("the tallies and the findings with their locations and fixability", () => {
    const dir = fixtureCopy("rho-lintjson-");
    try {
      const result = rhoIn(dir, "lint", "--format", "json", "src");
      assert.equal(result.status, 1, result.stdout + result.stderr);
      const doc = JSON.parse(result.stdout);
      assert.deepEqual(doc, {
        tool: "rho",
        command: "lint",
        summary: { files: 2, findings: 1, errors: 0, failedFiles: 0, keptFindings: 0 },
        findings: [
          {
            code: "W0210",
            message: "'i' paces the loop by hand — 'let mut i = 0; while i < xs.len() { ... xs[i] ...; i += 1 }' is the manual index loop (consider 'for i in 0..xs.len()' only after checking that the sequence length, the counter's lifetime and the indexed reads keep their meaning; 'rho lint --fix' does not rewrite it)",
            file: "src/loop.rho",
            line: 7,
            column: 3,
            fixable: false,
          },
        ],
        errors: [],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a clean tree answers the empty success document, exit 0", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lintjson-"));
    try {
      writeFileSync(join(dir, "clean.rho"), "fn main() -> i32 {\n  0\n}\n");
      const result = rhoIn(dir, "lint", "--format", "json", ".");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), {
        tool: "rho",
        command: "lint",
        summary: { files: 1, findings: 0, errors: 0, failedFiles: 0, keptFindings: 0 },
        findings: [],
        errors: [],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("rho fmt --format json — the JSON document's schema", { skip: loadSkip }, () => {
  it("--check lists the would-change files; a clean tree answers unchanged", () => {
    const dir = fixtureCopy("rho-fmtjson-");
    try {
      // A file the formatter would change, beside the fixture's clean five.
      writeFileSync(join(dir, "sloppy.rho"), "fn main() -> i32 {\n    0\n}\n");
      const result = rhoIn(dir, "fmt", "--format", "json", "--check", ".");
      assert.equal(result.status, 1, result.stdout + result.stderr);
      const doc = JSON.parse(result.stdout);
      assert.deepEqual(
        {
          tool: doc.tool,
          command: doc.command,
          mode: doc.mode,
          changed: doc.changed,
          unplacedComments: doc.unplacedComments,
          failed: doc.failed,
          summary: doc.summary,
        },
        {
          tool: "rho",
          command: "fmt",
          mode: "check",
          changed: ["sloppy.rho"],
          unplacedComments: [],
          failed: [],
          summary: { changed: 1, unchanged: 7, unplacedComments: 0, failed: 0 },
        },
      );
      // The unchanged list: the fixture's seven files, sorted, paths from cwd.
      assert.deepEqual(doc.unchanged, [
        "src/loop.rho",
        "src/main.rho",
        "tests/fail.test.rho",
        "tests/leak.test.rho",
        "tests/math.test.rho",
        "tests/trap.test.rho",
        "tests/typo.test.rho",
      ]);
      // A clean tree exits 0 and answers the same shape.
      rmSync(join(dir, "sloppy.rho"));
      const clean = rhoIn(dir, "fmt", "--format", "json", "--check", ".");
      assert.equal(clean.status, 0, clean.stdout + clean.stderr);
      const cleanDoc = JSON.parse(clean.stdout);
      assert.equal(cleanDoc.mode, "check");
      assert.deepEqual(cleanDoc.changed, []);
      assert.equal(cleanDoc.summary.changed, 0);
      assert.equal(cleanDoc.summary.unchanged, 7);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("write mode names the files it rewrote and actually rewrites them", () => {
    const dir = fixtureCopy("rho-fmtjson-");
    try {
      const sloppy = join(dir, "sloppy.rho");
      writeFileSync(sloppy, "fn main() -> i32 {\n    0\n}\n");
      const result = rhoIn(dir, "fmt", "--format", "json", ".");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const doc = JSON.parse(result.stdout);
      assert.equal(doc.mode, "write");
      assert.deepEqual(doc.changed, ["sloppy.rho"]);
      assert.deepEqual(doc.summary, { changed: 1, unchanged: 7, unplacedComments: 0, failed: 0 });
      // The rewrite happened: the file is the canonical form now.
      assert.equal(readFileSync(sloppy, "utf8"), "fn main() -> i32 {\n  0\n}\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("--diff refuses the JSON reporter (one document per channel), naming the cure", () => {
    const dir = fixtureCopy("rho-fmtjson-");
    try {
      const result = rhoIn(dir, "fmt", "--format", "json", "--diff", ".");
      assert.equal(result.status, 2, result.stdout + result.stderr);
      assert.match(result.stderr, /--format json and --diff both write stdout/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an unknown format name is a usage refusal naming the valid values", () => {
    const dir = fixtureCopy("rho-fmtjson-");
    try {
      const result = rhoIn(dir, "fmt", "--format", "sarif", ".");
      assert.equal(result.status, 2, result.stdout + result.stderr);
      assert.match(result.stderr, /error: unknown format 'sarif' for 'rho fmt' \(accepted: human, json\)/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("rho run: the two streams under one destination", { skip: loadSkip }, () => {
  it("println and eprintln alternating keep the program's order when both fds land in one pipe", () => {
    // Every suite above pins the two streams apart; this one merges them.
    // The run's fd_write iovec door hands each call's bytes to the CLI's
    // writeRaw, which writes descriptor 1 or 2 synchronously — so when
    // both descriptors share one open file description (the shape `2>&1`
    // builds, a pipe or a file), the file's byte order is the order the
    // module issued its calls in. A run that buffered one side would
    // regroup the lines; the byte-exact pin below refuses any regrouping.
    const dir = mkdtempSync(join(tmpdir(), "rho-pipe-"));
    try {
      // A single file outside any manifest: stderr carries the program's
      // own lines and nothing else, so the merge is exactly the emission.
      writeFileSync(
        join(dir, "alt.rho"),
        [
          "fn main() -> i32 {",
          '  println("out-1");',
          '  eprintln("err-1");',
          '  println("out-2");',
          '  eprintln("err-2");',
          '  println("out-3");',
          '  eprintln("err-3");',
          "  0",
          "}",
        ].join("\n"),
      );
      const merged = join(dir, "merged.txt");
      const fd = openSync(merged, "w");
      let proc;
      try {
        proc = spawnSync(process.execPath, [CLI, "run", join(dir, "alt.rho")], {
          stdio: ["ignore", fd, fd],
        });
      } finally {
        closeSync(fd);
      }
      assert.equal(proc.status, 0, `the run failed: ${proc.stderr?.toString("utf8")}`);
      assert.equal(
        readFileSync(merged, "utf8"),
        ["out-1", "err-1", "out-2", "err-2", "out-3", "err-3", ""].join("\n"),
        "the merged stream must read in the program's own println/eprintln order",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
