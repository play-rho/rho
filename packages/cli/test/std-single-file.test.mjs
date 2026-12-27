/**
 * Black-box tests of the single-file compile's dependency law: a lone
 * `.rho` file — no manifest anywhere above it — compiles with NO
 * dependencies at all. An import of a package (the standard library
 * included) refuses with the declaration-and-install cure: the rho.toml
 * entry that routes it and the npm install that provides it. Each run
 * starts the built CLI as a new process, exactly the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI from inside `dir`. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-stdsingle-"));
  try {
    return body(dir);
  } finally {
    // The legs below pin the dependency-less shape: the scratch never grows
    // an install or a manifest that would reroute what they prove.
    assert.equal(existsSync(join(dir, "rho.toml")), false, "the scratch stays manifest-less");
    assert.equal(existsSync(join(dir, "node_modules")), false, "the scratch stays install-less");
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("single-file compiles carry no dependencies", () => {
  it("a lone file with no imports runs: the method surface is core, not std", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "lonely.rho"),
        [
          "fn main() -> i32 {",
          "  let mut xs: Array[i32] = [1, 2];",
          "  xs.push(3);",
          "  println(\"${xs.len()}\");",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const run = rhoIn(dir, "run", "lonely.rho");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "3\n");
      assert.equal(run.stderr, "");
      // The checker answers through the same shape, as its own one-liner.
      const check = rhoIn(dir, "check", "lonely.rho");
      assert.equal(check.status, 0, check.stderr);
      assert.equal(check.stdout, "lonely.rho: ok\n");
    }));

  it("a std import refuses with the declaration-and-install cure", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "hexy.rho"), 'import "std/hex";\n\nfn main() -> i32 {\n  println(hex.digitVal(65));\n  0\n}\n');
      const run = rhoIn(dir, "run", "hexy.rho");
      assert.equal(run.status, 1, run.stdout + run.stderr);
      const first = run.stderr.split("\n")[0];
      assert.match(first, /imports 'std\/hex'/);
      // A manifest-less file needs its project before any declaration: the
      // cure names 'rho init' first, then the std route's own add and the
      // hand entry and install as the fallback.
      assert.match(first, /this directory has no rho\.toml/);
      assert.match(first, /'rho init' scaffolds the project manifest, then 'rho add <package>'/);
      assert.match(first, /the standard library is an ordinary package/);
      assert.match(first, /run 'rho add @play-rho\/std'/);
      assert.match(first, /std = \{ package = "@play-rho\/std", version = "\^0\.1\.0" \}/);
      assert.match(first, /npm install @play-rho\/std/);
      // The cure is the compile's own error channel: a run without the
      // declaration produces no output and the named exit status.
      assert.equal(run.stdout, "");
    }));

  it("an undeclared non-std package import names the manifest cure", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "app.rho"), 'import "geom/vec";\n\nfn main() -> i32 {\n  0\n}\n');
      const run = rhoIn(dir, "run", "app.rho");
      assert.equal(run.status, 1);
      const first = run.stderr.split("\n")[0];
      assert.match(first, /imports 'geom\/vec' and nothing answers/);
      assert.match(first, /this directory has no rho\.toml/);
      assert.match(first, /'rho init' scaffolds the project manifest, then 'rho add <package>'/);
      assert.match(first, /if 'geom' is a module of your own, its file is simply missing/);
    }));

  it("a manifest-less local directory module still resolves — the cure never preempts it", () =>
    inScratch((dir) => {
      // `geom/vec` as a local DIRECTORY module beside the importer: the
      // file-module candidate misses, and the cure must wait for the
      // directory shape the next probe answers.
      mkdirSync(join(dir, "geom", "vec"), { recursive: true });
      writeFileSync(join(dir, "geom", "vec", "mod.rho"), "pub fn sum() -> i32 { return 3; }\n");
      writeFileSync(join(dir, "app.rho"), 'import "geom/vec";\n\nfn main() -> i32 {\n  println(vec.sum());\n  0\n}\n');
      const run = rhoIn(dir, "run", "app.rho");
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.equal(run.stdout.trim(), "3");
    }));
});
