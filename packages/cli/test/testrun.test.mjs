/**
 * Black-box tests of the parallel test runner: `rho test` runs its files on
 * worker lanes with a per-file `--timeout`. Each run starts the built CLI as
 * a new process, exactly the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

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

describe("rho test — the parallel runner", () => {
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
        assert.equal(result.status, 1);
        assert.equal(
          result.stderr,
          `error: --timeout must be a non-negative number of seconds, found '${bad}'\n`,
        );
      }
      // A value the parser accepts must reach the runner: fractional seconds
      // run the suite the same way.
      const frac = rhoIn(dir, "test", "--timeout", "0.5");
      assert.equal(frac.status, 0, frac.stdout + frac.stderr);
      assert.equal(frac.stdout, "✔ a.test.rho\n1 passed, 0 failed\n");
    }));

  it("--coverage refuses while the debug section carries no per-statement counters", () =>
    inScratch((dir) => {
      // The flag's surface is real, the counters are not: the refusal names
      // the dependency instead of silently running without the flag.
      writePass(dir, "a.test.rho");
      const result = rhoIn(dir, "test", "--coverage");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /error: --coverage is not available yet/);
      assert.match(result.stderr, /debug section does not carry per-statement counters yet/);
      // Nothing ran: no verdict lines, no summary dressed up as a green run.
      assert.equal(result.stdout, "");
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
      assert.equal(none.status, 1);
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
      assert.match(result.stderr, /broken\.test\.rho:2:16: error\[E0200\]/);
    }));
});

describe("rho test — the wasmtime engine under the parallel runner", () => {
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
