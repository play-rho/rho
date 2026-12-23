/**
 * The global output flags: `--quiet`/`-q` and `--verbose` are accepted by
 * every command's parser. Quiet drops the progress chatter — the
 * profile-selection INFO line, the passing verdicts, the per-file batch
 * lines; verbose adds the per-step lines on stderr; and the diagnostics and
 * the refusals always print, whatever the flags say. Each run starts the
 * built CLI as a new process, exactly the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

/** A scratch project whose dev profile resolves: the INFO line's home. */
function profiledProject(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  writeFileSync(dir + "/rho.toml", '[package]\nname = "qv"\nversion = "0.1.0"\n\n[profiles.dev]\ndebug = true\n');
  const src = dir + "/src";
  mkdirSync(src);
  writeFileSync(src + "/main.rho", "fn main() -> i32 {\n  0\n}\n");
  return dir;
}

describe("the global output flags --quiet and --verbose", { skip: loadSkip }, () => {
  it("quiet drops the profile-selection INFO line; default prints it", () => {
    const dir = profiledProject("rho-qv-");
    try {
      const loud = rhoIn(dir, "run");
      assert.equal(loud.status, 0, loud.stderr);
      assert.match(loud.stderr, /rho: rho run: mode dev/, "the selection INFO line prints by default");

      const quiet = rhoIn(dir, "run", "--quiet");
      assert.equal(quiet.status, 0, quiet.stderr);
      assert.equal(quiet.stderr, "", "quiet: the chatter is gone");
      assert.equal(quiet.stdout, loud.stdout, "the program's stdout is untouched");

      const short = rhoIn(dir, "run", "-q");
      assert.equal(short.status, 0, short.stderr);
      assert.equal(short.stderr, "", "-q is the same flag");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("verbose adds the per-step lines on stderr, beside the chatter", () => {
    const dir = profiledProject("rho-qv-");
    try {
      const verbose = rhoIn(dir, "run", "--verbose");
      assert.equal(verbose.status, 0, verbose.stderr);
      assert.match(verbose.stderr, /rho: rho run: mode dev/, "the selection line still prints");
      assert.match(verbose.stderr, /^verbose: compiled (the project|main\.rho) in \d+ ms$/m, "the compile step line");

      const checked = rhoIn(dir, "check", "--verbose");
      assert.equal(checked.status, 0, checked.stderr);
      assert.match(checked.stderr, /^verbose: checked /m, "the check step line");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("quiet keys the test runner: passing verdicts silent, the summary loud", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-qv-"));
    try {
      writeFileSync(dir + "/a.test.rho", "fn main() -> i32 {\n  0\n}\n");
      writeFileSync(dir + "/b.test.rho", "fn main() -> i32 {\n  3\n}\n");
      const quiet = rhoIn(dir, "test", "--quiet");
      assert.equal(quiet.status, 1, quiet.stdout + quiet.stderr);
      // Quiet drops the PASSING verdict; a failing file always speaks, and
      // the summary carries the run.
      assert.equal(quiet.stdout, "✘ b.test.rho — main() returned 3\n1 passed, 1 failed\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the diagnostics and the refusals always print, quiet or not", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-qv-"));
    try {
      writeFileSync(dir + "/bad.rho", 'fn main() -> i32 {\n  let x: i32 = "no";\n  0\n}\n');
      const quiet = rhoIn(dir, "check", "--quiet", "bad.rho");
      assert.equal(quiet.status, 1);
      assert.match(quiet.stderr, /error\[E\d{4}\]/, "the diagnostic prints under --quiet");

      const verbose = rhoIn(dir, "check", "--verbose", "bad.rho");
      assert.equal(verbose.status, 1);
      assert.match(verbose.stderr, /error\[E\d{4}\]/, "the diagnostic prints under --verbose");

      const refusal = rhoIn(dir, "check", "--quiet", "--frobnicate");
      assert.equal(refusal.status, 2);
      assert.match(refusal.stderr, /error: unknown flag '--frobnicate' for 'rho check'/, "the refusal prints under --quiet");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the globals are accepted by every command's parser and named on every page", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-qv-"));
    try {
      // A sample across the surface: an artifact command, a search command,
      // the scaffolder, the dispatcher's own pages.
      for (const args of [
        ["build", "--verbose"],
        ["fmt", "--quiet"],
        ["lint", "--quiet"],
        ["bench", "--quiet"],
        ["init", "--quiet", join(dir, "scaffold-qv")],
        ["doc", "--verbose"],
        ["package", "--quiet"],
      ]) {
        const result = rhoIn(dir, ...args);
        assert.notEqual(
          result.status,
          null,
          `rho ${args.join(" ")} ran`,
        );
        assert.ok(
          !result.stderr.startsWith("error: unknown flag '--quiet'") &&
            !result.stderr.startsWith("error: unknown flag '--verbose'"),
          `rho ${args.join(" ")} accepts the globals: ${result.stderr.split("\n")[0]}`,
        );
      }
      const page = rhoIn(dir, "help", "build").stdout;
      assert.match(page, /-q, --quiet \| --verbose\s+global output flags: quiet drops the progress chatter/);
      const list = rhoIn(dir, "--help").stdout;
      assert.match(list, /rho <command> --verbose.*Global output flags/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
