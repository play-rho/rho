/**
 * Black-box tests of the `rho` command line's refusal paths that no other
 * CLI test reaches: the build-flag value validations, the manifest
 * `depth-limit` bounds, a source that escapes the project directory on
 * `rho package`, a non-ASCII archive entry name, and `rho test` on a file
 * that does not compile. Each run starts the built CLI as a new process.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run the CLI from inside `dir`, so manifest discovery sees that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-cli-neg-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const OK_MAIN = "fn main() -> i32 {\n  0\n}\n";

describe("CLI refusal paths", () => {
  it("rejects a --depth-limit beyond 2^31-1, naming the flag and the bound", () =>
    inScratch((dir) => {
      const file = join(dir, "ok.rho");
      writeFileSync(file, OK_MAIN);
      const result = rho("run", "--depth-limit", "99999999999", file);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /error: --depth-limit must be at most 2147483647, found 99999999999/);
      assert.equal(rho("run", "--depth-limit", "abc", file).stderr, "error: --depth-limit must be an integer, found 'abc'\n");
      // The boundary values themselves are legal.
      assert.equal(rho("run", "--depth-limit", "0", file).status, 0);
      assert.equal(rho("run", "--depth-limit", "2147483647", file).status, 0);
    }));

  it("rejects bad --initial-pages / --max-pages values, naming the constraint", () =>
    inScratch((dir) => {
      const file = join(dir, "ok.rho");
      writeFileSync(file, OK_MAIN);
      assert.equal(
        rho("run", "--initial-pages", "abc", file).stderr,
        "error: --initial-pages must be an integer, found 'abc'\n",
      );
      assert.equal(
        rho("run", "--initial-pages", "0", file).stderr,
        "error: --initial-pages must be between 1 and 65536, found 0\n",
      );
      assert.equal(
        rho("run", "--max-pages", "65537", file).stderr,
        "error: --max-pages must be between 1 and 65536, found 65537\n",
      );
    }));

  it("refuses a manifest depth-limit outside 0..2^31-1 and a non-integer one", () =>
    inScratch((dir) => {
      const project = join(dir, "proj");
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, "main.rho"), OK_MAIN);
      const manifest = join(project, "rho.toml");
      writeFileSync(manifest, '[package]\nname = "proj"\nentry = "main.rho"\n\n[build]\ndepth-limit = 99999999999\n');
      const run = rhoIn(project, "run");
      assert.equal(run.status, 1);
      assert.match(
        run.stderr,
        /invalid depth-limit '99999999999' — must be an integer from 0 to 2147483647 \(0 disables the check\)/,
      );
      writeFileSync(manifest, '[package]\nname = "proj"\nentry = "main.rho"\n\n[build]\ndepth-limit = "fast"\n');
      assert.match(rhoIn(project, "run").stderr, /'depth-limit' must be an integer, found string/);
      // The boundary value is legal, and 0 disables the check.
      writeFileSync(manifest, '[package]\nname = "proj"\nentry = "main.rho"\n\n[build]\ndepth-limit = 2147483647\n');
      assert.equal(rhoIn(project, "run").status, 0);
      writeFileSync(manifest, '[package]\nname = "proj"\nentry = "main.rho"\n\n[build]\ndepth-limit = 0\n');
      assert.equal(rhoIn(project, "run").status, 0);
    }));

  it("package refuses a source imported from outside the project directory", () =>
    inScratch((dir) => {
      const project = join(dir, "proj");
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "proj"\nversion = "0.1.0"\nentry = "main.rho"\n');
      writeFileSync(join(project, "main.rho"), 'import "../lib.rho";\nfn main() -> i32 { lib::lib() }\n');
      writeFileSync(join(dir, "lib.rho"), "pub fn lib() -> i32 { 1 }\n");
      const result = rhoIn(project, "package");
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /lies outside the project — sources must live under /,
      );
      assert.match(result.stderr, /lib\.rho/);
    }));

  it("package refuses a non-ASCII archive entry name", () =>
    inScratch((dir) => {
      const project = join(dir, "proj");
      mkdirSync(project, { recursive: true });
      writeFileSync(join(project, "rho.toml"), '[package]\nname = "proj"\nversion = "0.1.0"\nentry = "main.rho"\n');
      // The module stem stays a valid identifier; only the directory makes
      // the archive entry name non-ASCII, which is what the zip writer pins.
      mkdirSync(join(project, "dép"), { recursive: true });
      writeFileSync(join(project, "main.rho"), 'import "dép/ok.rho";\nfn main() -> i32 { ok::lib() }\n');
      writeFileSync(join(project, "dép", "ok.rho"), "pub fn lib() -> i32 { 1 }\n");
      const result = rhoIn(project, "package");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /zip entry name must be plain ASCII with '\/' separators/);
    }));

  it("rho test reports a file that does not compile as failed, with the diagnostic", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "sick.test.rho"), 'fn main() -> i32 {\n  let x: i32 = "no";\n  x\n}\n');
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1);
      assert.equal(result.stdout.split("\n")[0], "✘ sick.test.rho — failed to compile");
      // The failing file's first diagnostic prints under the result line,
      // addressed exactly the way `rho check` addresses it.
      assert.match(result.stderr, /expected 'i32', found 'string'/);
      assert.match(result.stderr, /sick\.test\.rho:2:16: error\[E0200\]/);
      assert.match(result.stdout, /0 passed, 1 failed/);
    }));

  it("rho test fails cleanly when wasmtime is asked for but missing", () =>
    inScratch((dir) => {
      // An external wasmtime run is requested with --wasmtime; without the
      // binary on PATH every test must fail with a reason, not crash.
      writeFileSync(join(dir, "a.test.rho"), OK_MAIN);
      const result = rhoIn(dir, "test", "--wasmtime");
      if (spawnSync("wasmtime", ["--version"]).status === 0) {
        assert.equal(result.status, 0); // wasmtime exists: nothing to pin here
        return;
      }
      assert.equal(result.status, 1);
      assert.match(result.stdout, /✘ a\.test\.rho/);
      assert.match(result.stdout, /failed to run wasmtime|wasmtime/);
    }));

  it("a nonexistent input path refuses with exit 1 and the exact read error", () =>
    inScratch((dir) => {
      // The audit round-2 gap: the missing-input refusal had no test. The
      // bare "missing input file" guard inside parseArgs is dormant today —
      // every command either falls back to project mode without a file or
      // takes a path list — so the refusal a user actually meets for a
      // missing input is this read error, naming the file and the reason.
      const ghost = join(dir, "ghost.rho");
      for (const cmd of ["build", "check", "run", "doc"]) {
        const result = rho(cmd, ghost);
        assert.equal(result.status, 1, `${cmd} must exit 1 on a missing file`);
        assert.equal(
          result.stderr,
          `error: failed to read '${ghost}': ENOENT: no such file or directory, open '${ghost}'\n`,
          `${cmd} names the file and the reason on stderr`,
        );
      }
    }));
});
