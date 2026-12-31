/**
 * Black-box tests of the parallel test runner: `rho test` runs its files on
 * worker lanes with a per-file `--timeout`. Each run starts the built CLI as
 * a new process, exactly the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadGateSkip } from "../../../tools/load-gate.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

// The load gate (tools/load-gate.mjs): every case here spawns the CLI —
// dozens of compile-and-run storms across the file — so on a saturated
// machine the whole file skips with a named line instead of piling its
// process storms onto the runner that dies there.
const loadSkip = loadGateSkip();

/** Run the CLI from inside `dir`. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-testrun-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A passing test file; a `title` names it in the results. */
function writePass(dir, name, title) {
  const head = title === undefined ? "" : `// title: ${title}\n`;
  writeFileSync(join(dir, name), `${head}fn main() -> i32 {\n  0\n}\n`);
}

/** A failing test file: main returns nonzero, the one self-produced verdict. */
function writeFail(dir, name, title) {
  const head = title === undefined ? "" : `// title: ${title}\n`;
  writeFileSync(join(dir, name), `${head}fn main() -> i32 {\n  7\n}\n`);
}

describe("rho test — the parallel runner", { skip: loadSkip }, () => {
  it("a many-file suite prints every verdict in the discovery order, serial shape", () =>
    inScratch((dir) => {
      // Twelve files, passes and fails mixed, some titled: the runner may
      // finish them in any order, but the verdict lines must come out in the
      // sorted discovery order a serial run printed — and the exit status is
      // 1 on the two failures. The first file burns a few hundred ms of
      // computed work, so a completion-ordered printer would move it last
      // and this pin would catch it.
      writeFileSync(
        join(dir, "a-slow.test.rho"),
        "fn main() -> i32 {\n  let mut s = 0;\n  for i in 0..160000000 {\n    s += 1;\n  }\n  if s != 160000000 {\n    return 1;\n  }\n  0\n}\n",
      );
      writeFail(dir, "b-quick.test.rho");
      writePass(dir, "c.test.rho", "Cee");
      writeFail(dir, "d.test.rho", "Dee");
      for (const name of ["e", "f", "g", "h", "i", "j", "k"]) {
        writePass(dir, `${name}.test.rho`);
      }

      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.deepEqual(
        result.stdout.split("\n"),
        [
          "✔ a-slow.test.rho",
          "✘ b-quick.test.rho — main() returned 7",
          "✔ Cee",
          "✘ Dee — main() returned 7",
          "✔ e.test.rho",
          "✔ f.test.rho",
          "✔ g.test.rho",
          "✔ h.test.rho",
          "✔ i.test.rho",
          "✔ j.test.rho",
          "✔ k.test.rho",
          "9 passed, 2 failed",
          "",
        ],
        result.stdout,
      );
      assert.equal(result.stderr, "");
    }));

  it("a suite with a hung loop fails at the timeout naming the file, and the rest still reports", () =>
    inScratch((dir) => {
      // The `loop {}` never returns a verdict: the runner kills its worker
      // at the file's deadline and reports the failure with the file named —
      // while the other files' verdicts still print and the summary still
      // comes out. Exit status 1: the hung file failed the suite.
      writePass(dir, "before.test.rho", "Before");
      writePass(dir, "after.test.rho");
      writeFileSync(join(dir, "hangs.test.rho"), '// title: Hangs\nfn main() -> i32 {\n  loop {}\n}\n');
      const result = rhoIn(dir, "test", "--timeout", "6");
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stdout, /✔ Before\n/);
      assert.match(result.stdout, /✔ after\.test\.rho\n/);
      assert.match(result.stdout, /✘ Hangs — timed out after 6s\n/);
      assert.match(result.stdout, /2 passed, 1 failed\n$/);
      assert.equal(result.stderr, "");
    }));

  it("the timed-out file's own output prints under the failure line", () =>
    inScratch((dir) => {
      // Whatever the run printed before the kill is the partial output the
      // failure carries — the same law a plain failing run keeps.
      writeFileSync(
        join(dir, "noisy.test.rho"),
        'fn main() -> i32 {\n  println("progress one");\n  println("progress two");\n  loop {}\n}\n',
      );
      const result = rhoIn(dir, "test", "--timeout", "4");
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stdout, /✘ noisy\.test\.rho — timed out after 4s\n/);
      assert.match(result.stderr, /^  progress one\n  progress two\n$/);
    }));

  it("--timeout 0 disables the limit and passes the suite", () =>
    inScratch((dir) => {
      writePass(dir, "a.test.rho");
      writePass(dir, "b.test.rho");
      const result = rhoIn(dir, "test", "--timeout", "0");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(result.stdout, "✔ a.test.rho\n✔ b.test.rho\n2 passed, 0 failed\n");
    }));

  it("a --timeout value is validated: non-negative seconds or a clean refusal", () =>
    inScratch((dir) => {
      writePass(dir, "a.test.rho");
      for (const bad of ["-1", "abc", "1.5e", ""]) {
        const result = rhoIn(dir, "test", "--timeout", bad);
        assert.equal(result.status, 2);
        assert.equal(
          result.stderr,
          `error: --timeout must be a non-negative number of seconds, found '${bad}'\n`,
        );
      }
      // A value the parser accepts must reach the runner: fractional seconds
      // run the suite the same way. The value carries headroom on purpose —
      // this leg pins acceptance and the run's verdict, not speed, and a
      // 0.5s budget is a wall assertion that reds on a busy multi-lane
      // machine (observed: the compile-and-run of this one-file suite
      // crossed 0.5s under load twice on 2026-12-22).
      const frac = rhoIn(dir, "test", "--timeout", "2.5");
      assert.equal(frac.status, 0, frac.stdout + frac.stderr);
      assert.equal(frac.stdout, "✔ a.test.rho\n1 passed, 0 failed\n");
    }));

  it("--coverage reports per-file statements after each verdict and a merged total", () =>
    inScratch((dir) => {
      // The hand-counted fixture: five statements, four the run executes —
      // the `s = 7;` on line 8 sits behind an `if` whose arm is never taken
      // (s is 5 there, and 5 > 100 is false), so its counter stays 0. The
      // lines resolve through the same offset law the diagnostics use, so
      // every number below is checkable against the source text by eye.
      writeFileSync(
        join(dir, "five.test.rho"),
        [
          "// title: Cov five",
          "fn main() -> i32 {",
          "  let mut s = 0;",
          "  if s == 0 {",
          "    s = 5;",
          "  }",
          "  if s > 100 {",
          "    s = 7;",
          "  }",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      // The second file's counters stay independent: its never-called
      // function's `return` (line 3) reports 0 — a tree-shaken or simply
      // uncalled body holds no counts — while main's two `let`s run.
      writeFileSync(
        join(dir, "never.test.rho"),
        [
          "// title: Cov never",
          "fn unused(x: i32) -> i32 {",
          "  return x + 1;",
          "}",
          "",
          "fn main() -> i32 {",
          "  let a = 1;",
          "  let b = 2;",
          "  a + b - 3",
          "}",
          "",
        ].join("\n"),
      );
      const result = rhoIn(dir, "test", "--coverage");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.deepEqual(
        result.stdout.split("\n"),
        [
          "✔ Cov five",
          "  coverage five.test.rho: 4/5 statements (80%) — lines 3-5, 7",
          "✔ Cov never",
          "  coverage never.test.rho: 2/3 statements (66.7%) — lines 7-8",
          "2 passed, 0 failed",
          "coverage total: 6/8 statements (75%) across 2 source files",
          "",
        ],
        result.stdout,
      );
      assert.equal(result.stderr, "");
    }));

  it("--coverage --lcov writes the tracefile: DA per line, LF/LH sums per source", () =>
    inScratch((dir) => {
      // The same hand count, read out of the LCOV tracefile: every DA
      // record's line and count pinned, LF the statement lines found, LH
      // the hit ones. The two files' records are independent — no
      // cross-file bleed through the worker pool.
      writeFileSync(
        join(dir, "five.test.rho"),
        [
          "// title: Cov five",
          "fn main() -> i32 {",
          "  let mut s = 0;",
          "  if s == 0 {",
          "    s = 5;",
          "  }",
          "  if s > 100 {",
          "    s = 7;",
          "  }",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "never.test.rho"),
        [
          "// title: Cov never",
          "fn unused(x: i32) -> i32 {",
          "  return x + 1;",
          "}",
          "",
          "fn main() -> i32 {",
          "  let a = 1;",
          "  let b = 2;",
          "  a + b - 3",
          "}",
          "",
        ].join("\n"),
      );
      const result = rhoIn(dir, "test", "--coverage", "--lcov", "cov.lcov");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(readFileSync(join(dir, "cov.lcov"), "utf8"), [
        "SF:five.test.rho",
        "DA:3,1",
        "DA:4,1",
        "DA:5,1",
        "DA:7,1",
        "DA:8,0",
        "LF:5",
        "LH:4",
        "end_of_record",
        "SF:never.test.rho",
        "DA:3,0",
        "DA:7,1",
        "DA:8,1",
        "LF:3",
        "LH:2",
        "end_of_record",
      ].join("\n") + "\n");
    }));

  it("a failed test's coverage is its partial run's, printed under the failure", () =>
    inScratch((dir) => {
      // main runs all four statements and returns 1 — the test fails, the
      // counters still read: 4/4, the same honesty a trapped leak report
      // keeps.
      writeFileSync(
        join(dir, "partial.test.rho"),
        [
          "// title: Cov partial",
          "fn main() -> i32 {",
          '  println("working");',
          "  let x = 41 + 1;",
          "  if x != 43 {",
          "    return 1;",
          "  }",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const result = rhoIn(dir, "test", "--coverage");
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.deepEqual(
        result.stdout.split("\n"),
        [
          "✘ Cov partial — main() returned 1",
          "  coverage partial.test.rho: 4/4 statements (100%) — lines 3-6",
          "0 passed, 1 failed",
          "coverage total: 4/4 statements (100%) across 1 source file",
          "",
        ],
        result.stdout,
      );
      // The run's own output still prints under the failure, on stderr.
      assert.equal(result.stderr, "  working\n");
    }));

  it("--coverage under -q keeps the passing files quiet and the total loud", () =>
    inScratch((dir) => {
      writePass(dir, "a.test.rho");
      writePass(dir, "b.test.rho");
      const result = rhoIn(dir, "test", "--coverage", "-q");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.deepEqual(
        result.stdout.split("\n"),
        ["2 passed, 0 failed", "coverage total: 0/0 statements (100%) across 0 source files", ""],
        result.stdout,
      );
    }));

  it("the coverage flags refuse the pairs that cannot serve them", () =>
    inScratch((dir) => {
      writePass(dir, "a.test.rho");
      // The counters are read out of the in-process instance's memory, so
      // the external engine cannot serve them — the same law `rho run
      // --report` keeps.
      const wt = rhoIn(dir, "test", "--coverage", "--wasmtime");
      assert.equal(wt.status, 2);
      assert.match(wt.stderr, /--coverage reads the in-process engine's counter table/);
      // The trace needs the counters: a bare --lcov is refused by name.
      const bare = rhoIn(dir, "test", "--lcov", "cov.lcov");
      assert.equal(bare.status, 2);
      assert.match(bare.stderr, /--lcov writes the coverage counters' LCOV tracefile/);
      // An empty path is a typo, not a destination.
      const empty = rhoIn(dir, "test", "--coverage", "--lcov", "");
      assert.equal(empty.status, 2);
      assert.match(empty.stderr, /--lcov needs a file path/);
      // Nothing ran in any refusal: no verdict lines, no summary dressed up
      // as a green run.
      assert.equal(wt.stdout + bare.stdout + empty.stdout, "");
    }));

  it("--filter and --list keep their law under the parallel runner", () =>
    inScratch((dir) => {
      writePass(dir, "alpha.test.rho", "Alpha one");
      writePass(dir, "beta.test.rho", "Beta two");
      writeFail(dir, "gamma.test.rho", "Gamma three");

      const filtered = rhoIn(dir, "test", "--filter", "two");
      assert.equal(filtered.status, 0, filtered.stdout + filtered.stderr);
      assert.equal(filtered.stdout, "✔ Beta two\n1 passed, 0 failed, 2 filtered out\n");

      const none = rhoIn(dir, "test", "--filter", "zzz");
      assert.equal(none.status, 2);
      assert.equal(none.stderr, "error: no test name or path matches --filter 'zzz' (3 test files searched)\n");

      const listed = rhoIn(dir, "test", "--list");
      assert.equal(listed.status, 0);
      assert.equal(listed.stdout, "alpha.test.rho\nbeta.test.rho\ngamma.test.rho\n");
    }));

  it("a named file runs by itself under the worker, and the exit status stays the verdict", () =>
    inScratch((dir) => {
      writePass(dir, "ok.test.rho", "Ok");
      writeFail(dir, "bad.test.rho");

      const one = rhoIn(dir, "test", "ok.test.rho");
      assert.equal(one.status, 0);
      assert.equal(one.stdout, "✔ Ok\n1 passed, 0 failed\n");

      const two = rhoIn(dir, "test", "ok.test.rho", "bad.test.rho");
      assert.equal(two.status, 1);
      assert.equal(two.stdout, "✔ Ok\n✘ bad.test.rho — main() returned 7\n1 passed, 1 failed\n");
    }));

  it("a file that does not compile and one without main are failed tests in the pool", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "broken.test.rho"), 'fn main() -> i32 {\n  let x: i32 = "no";\n  x\n}\n');
      writeFileSync(join(dir, "library.test.rho"), "fn helper() -> i32 {\n  3\n}\n");
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "✘ broken.test.rho — failed to compile\n✘ library.test.rho — does not define a 'main' function\n0 passed, 2 failed\n");
      assert.match(result.stderr, /broken\.test\.rho:2:16: error\[E0208\]/);
    }));

  it("a trapping main fails as its trap record, not an exit status, and the pool moves on", () =>
    inScratch((dir) => {
      // A main that PANICS — the division fault's checked trap — is a
      // failed test whose verdict carries the trap's own record, rendered
      // located the way `rho run` renders a trap: the fault and the
      // file:line:col, never an exit-status wording. The pool moves on:
      // the later files' verdicts still print, the summary still comes
      // out, and the exit status is 1. The trapped run's partial output —
      // whatever main printed before the trap — prints indented on
      // stderr under the failure, the same honesty a timeout's partial
      // output keeps.
      writePass(dir, "a-first.test.rho", "First");
      writePass(dir, "c-after.test.rho");
      writeFileSync(
        join(dir, "b-booms.test.rho"),
        '// title: Booms\nfn zero() -> i32 {\n  0\n}\n\nfn main() -> i32 {\n  println("before the boom");\n  10 / zero()\n}\n',
      );
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.deepEqual(
        result.stdout.split("\n"),
        [
          "✔ First",
          "✘ Booms — integer division fault (divisor 0) at b-booms.test.rho:8:3",
          "✔ c-after.test.rho",
          "2 passed, 1 failed",
          "",
        ],
        result.stdout,
      );
      // The trap's record, not an exit status: the failure line names the
      // fault and the offending site, and no "returned" wording rides it.
      assert.match(result.stdout, /✘ Booms — integer division fault \(divisor 0\) at b-booms\.test\.rho:8:3\n/);
      assert.ok(!result.stdout.includes("returned"), "a trap verdict is not an exit-status verdict");
      // The trapped run's partial output, indented under the failure.
      assert.equal(result.stderr, "  before the boom\n");
    }));

  // The discovery walk's readdir law: a directory the search cannot read
  // is never silently empty — it may hold test files the run was asked
  // for — so the nothing-found refusal names the directory and readdir's
  // error code (a skip is a named line, never a silent one). Skipped for
  // root, which reads through 000 directories (the chmod convention
  // cli-negative.test.mjs's unreadable-source case keeps).
  it("an unreadable directory is named by the nothing-found refusal, never counted empty", () =>
    inScratch((dir) => {
      if (typeof process.getuid === "function" && process.getuid() === 0) return;
      const locked = join(dir, "locked");
      mkdirSync(locked);
      writeFileSync(join(locked, "hidden.test.rho"), "// title: Hidden\nfn main() -> i32 {\n  0\n}\n");
      chmodSync(locked, 0o000);
      try {
        const result = rhoIn(dir, "test");
        assert.equal(result.status, 2);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, /no '\*\.test\.rho' test files found under the current directory/);
        assert.match(result.stderr, /; unreadable directories skipped: locked \(EACCES\)\n$/);
      } finally {
        chmodSync(locked, 0o755);
      }
    }));
});

describe("rho test — the wasmtime engine under the parallel runner", { skip: loadSkip }, () => {
  const hasWasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" }).status === 0;

  it("verdicts and the timeout hold under --wasmtime", { skip: !hasWasmtime }, () =>
    inScratch((dir) => {
      writePass(dir, "a.test.rho");
      writeFail(dir, "b.test.rho");
      writeFileSync(join(dir, "hangs.test.rho"), "fn main() -> i32 {\n  loop {}\n}\n");
      const result = rhoIn(dir, "test", "--wasmtime", "--timeout", "6");
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stdout, /✔ a\.test\.rho\n/);
      assert.match(result.stdout, /✘ b\.test\.rho — wasmtime exited with 7\n/);
      // The external engine cannot be interrupted the way the in-process one
      // is: its kill rides the spawn, and the failure names the timeout.
      assert.match(result.stdout, /✘ hangs\.test\.rho — timed out after 6s/);
      assert.match(result.stdout, /1 passed, 2 failed\n$/);
    }));
});
