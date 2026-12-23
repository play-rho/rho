/**
 * The exit-code law: 2 for a usage refusal — the invocation is wrong (an
 * unknown flag or command, a bad flag value, a flag pair that refuses each
 * other, an input or project that does not resolve, an unknown reporter or
 * format name) — against 1 for a compile failure and every run verdict, so
 * a CI can tell "the invocation is wrong" from "the program failed". Bench's
 * quiet gate keeps its own 2: a gate refusal is the measurement's verdict,
 * not the invocation's. Each run starts the built CLI as a new process,
 * exactly the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadGateSkip } from "../../../tools/load-gate.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

// The load gate (tools/load-gate.mjs): the compile legs here spawn the CLI,
// so a saturated machine skips the file with a named line instead of
// piling compiles onto a dying runner.
const loadSkip = loadGateSkip();

/** Run the CLI from inside `dir`. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

describe("the exit-code law: 2 a usage refusal, 1 a compile failure", { skip: loadSkip }, () => {
  it("an unknown flag is a usage refusal, with the message and the manual pointer", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-exitlaw-"));
    try {
      const result = rhoIn(dir, "check", "--frobnicate");
      assert.equal(result.status, 2);
      assert.match(result.stderr, /error: unknown flag '--frobnicate' for 'rho check'/);
      assert.match(result.stderr, /run 'rho help check' for this command's manual/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an unknown command, a bad help topic and an unknown diagnostic code are usage refusals", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-exitlaw-"));
    try {
      assert.equal(rhoIn(dir, "buld").status, 2);
      assert.equal(rhoIn(dir, "help", "bogus").status, 2);
      assert.equal(rhoIn(dir, "--explain", "E9999").status, 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a bad flag value, a conflicting flag pair and an unknown reporter or format name are usage refusals naming the valid values", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-exitlaw-"));
    try {
      const timeout = rhoIn(dir, "test", "--timeout", "soon");
      assert.equal(timeout.status, 2);
      assert.match(timeout.stderr, /error: --timeout must be a non-negative number of seconds/);

      const lcov = rhoIn(dir, "test", "--lcov", "out.lcov");
      assert.equal(lcov.status, 2);
      assert.match(lcov.stderr, /error: --lcov writes the coverage counters' LCOV tracefile — pass --coverage beside it/);

      const reporter = rhoIn(dir, "test", "--reporter", "xml");
      assert.equal(reporter.status, 2);
      assert.match(reporter.stderr, /\(accepted: human, junit, json\)/);

      const lintFormat = rhoIn(dir, "lint", "--format", "xml");
      assert.equal(lintFormat.status, 2);
      assert.match(lintFormat.stderr, /\(accepted: human, sarif, json\)/);

      const fmtFormat = rhoIn(dir, "fmt", "--format", "sarif");
      assert.equal(fmtFormat.status, 2);
      assert.match(fmtFormat.stderr, /\(accepted: human, json\)/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an input or project that does not resolve is a usage refusal", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-exitlaw-"));
    try {
      assert.equal(rhoIn(dir, "check", "missing.rho").status, 2);
      assert.equal(rhoIn(dir, "test", "--filter", "zzz-no-such-test").status, 2);
      assert.equal(rhoIn(dir, "fmt", "missing.rho").status, 2);
      assert.equal(rhoIn(dir, "package", "missing-dir").status, 2);
      // The empty test run: no '*.test.rho' files under the root is the
      // invocation's own problem — 2, with the constraint named.
      const empty = mkdtempSync(join(tmpdir(), "rho-exitlaw-empty-"));
      try {
        const run = rhoIn(empty, "test");
        assert.equal(run.status, 2);
        assert.match(run.stderr, /no '\*\.test\.rho' test files found/);
      } finally {
        rmSync(empty, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a compile failure exits 1 — a failed check, a test file that does not compile, a refused lint file", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-exitlaw-"));
    try {
      writeFileSync(join(dir, "bad.rho"), 'fn main() -> i32 {\n  let x: i32 = "no";\n  0\n}\n');
      writeFileSync(join(dir, "bad.test.rho"), 'fn main() -> i32 {\n  let x: i32 = "no";\n  0\n}\n');
      const check = rhoIn(dir, "check", "bad.rho");
      assert.equal(check.status, 1);
      assert.match(check.stderr, /error\[E\d{4}\]/);

      const test = rhoIn(dir, "test", "bad.test.rho");
      assert.equal(test.status, 1);
      assert.match(test.stdout, /✘ bad\.test\.rho/);

      const lint = rhoIn(dir, "lint", "bad.rho");
      assert.equal(lint.status, 1);
      assert.match(lint.stderr, /error\[E\d{4}\]/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("bench's quiet gate keeps its own 2, and the manual says so", () => {
    // The gate's code is pinned where it can run (the bench suite's own
    // legs); the manual row is the law's statement here: the gate's verdict
    // is the measurement's, not the invocation's.
    const dir = mkdtempSync(join(tmpdir(), "rho-exitlaw-"));
    try {
      const page = rhoIn(dir, "help", "bench");
      assert.match(
        page.stdout,
        /2 a usage refusal, or the quiet gate's own refusal/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("every manual's Exit row states the law", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-exitlaw-"));
    try {
      const commands = ["build", "abi", "check", "dts", "run", "watch", "test", "bench", "fmt", "lint", "doc", "init", "new", "package", "help"];
      for (const command of commands) {
        const page = rhoIn(dir, "help", command).stdout;
        const exitRow = page.split("\n").find((line) => line.startsWith("Exit status: "));
        assert.ok(exitRow !== undefined, `rho help ${command} carries an Exit row`);
        assert.match(
          exitRow,
          /\b2\b/,
          `rho help ${command}'s Exit row states the usage refusal's 2: ${exitRow}`,
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
