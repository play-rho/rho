/**
 * The machine reporters' schema pins: `rho test --reporter junit|json`,
 * `rho lint --format sarif|json` and `rho fmt --format json`, asserted
 * field by field on the committed fixture project
 * (test/fixtures/reporters — one clean module, one deliberate W0209
 * finding, and three test files: passing, failing a check, not
 * compiling). Each run starts the built CLI as a new process, exactly the
 * way a user does. The in-code expectations below are the schemas; a
 * field a duration would make nondeterministic is pinned by shape (the
 * format the serializers spell), never by value.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIAGNOSTIC_CODES, VERSION, errorsUrl } from "@play-rho/compiler";
import { loadGateSkip } from "../../../tools/load-gate.mjs";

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

/** Copy the committed fixture into a fresh scratch directory. */
function fixtureCopy(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cpSync(FIXTURE, dir, { recursive: true });
  return dir;
}

/**
 * The fixture's compile-failure evidence, byte for byte: the failed test's
 * location and the diagnostic the runner attaches — the same strings the
 * JUnit body and the JSON `diagnostic` field carry.
 */
const TYPO_AT = "at tests/typo.test.rho:7:20";
const TYPO_DIAGNOSTIC = [
  "tests/typo.test.rho:7:20: error[E0200]: initializing 'count': expected 'i32', found 'string'",
  "  |",
  '7 |   let count: i32 = "four";',
  "  |                    ^^^^^^",
  "",
  "note: expected 'i32' because of this annotation",
  "  |",
  '7 |   let count: i32 = "four";',
  "  |              ^^^",
].join("\n");

describe("rho test --reporter junit — the JUnit document's schema", { skip: loadSkip }, () => {
  it("one testsuite per test file, one testcase per suite run, failures carry the location", () => {
    const dir = fixtureCopy("rho-junit-");
    try {
      const result = rhoIn(dir, "test", "--reporter", "junit");
      // The verdict is the exit status, reporter or not: two failures.
      assert.equal(result.status, 1, result.stdout + result.stderr);
      // stdout carries the document and nothing else.
      const doc = result.stdout;
      assert.match(doc, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n/);
      // Every time attribute is a duration spelled in JUnit seconds.
      const times = [...doc.matchAll(/time="([^"]+)"/g)].map((m) => m[1]);
      assert.ok(times.length >= 7, `the run's, the suites' and the cases' times are present: ${times.length}`);
      for (const time of times) assert.match(time, /^\d+\.\d{3}$/, `a JUnit seconds spelling: '${time}'`);
      // The whole document, with the durations normalized away: the schema,
      // the order, the messages and the XML escaping, field by field.
      const normalized = doc.replace(/time="[^"]+"/g, 'time="T"');
      assert.equal(
        normalized,
        [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<testsuites name="rho test" tests="3" failures="2" time="T">',
          '  <testsuite name="Reporter Fixture Two Plus Two" tests="1" failures="1" time="T">',
          '    <testcase name="Reporter Fixture Two Plus Two" classname="tests/fail.test.rho" time="T">',
          '      <failure message="main() returned 1"/>',
          "      <system-out>two plus two: want 5, got 4",
          "</system-out>",
          "    </testcase>",
          "  </testsuite>",
          '  <testsuite name="Reporter Fixture Math" tests="1" failures="0" time="T">',
          '    <testcase name="Reporter Fixture Math" classname="tests/math.test.rho" time="T"/>',
          "  </testsuite>",
          '  <testsuite name="Reporter Fixture Typo" tests="1" failures="1" time="T">',
          '    <testcase name="Reporter Fixture Typo" classname="tests/typo.test.rho" time="T">',
          "      <failure message=\"failed to compile\">" +
            TYPO_AT.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/'/g, "&apos;") +
            "\n" +
            TYPO_DIAGNOSTIC.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;") +
          "</failure>",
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
      assert.equal(doc.failed, 2);
      assert.equal(doc.filteredOut, 0);
      assert.equal(typeof doc.durationMs, "number");
      assert.ok(doc.durationMs >= 0);
      // One entry per file, in discovery order.
      assert.equal(doc.suites.length, 3);
      const [fail, math, typo] = doc.suites;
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
      assert.equal(doc.filteredOut, 2);
      assert.equal(doc.suites.length, 1);
      assert.equal(doc.suites[0].name, "Reporter Fixture Math");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});


