/**
 * Black-box tests of the single-file std resolution's DEFAULT leg: a lone
 * `.rho` file — no manifest, no node_modules anywhere above it — imports
 * `std/<unit>` and the import answers from the std copy the toolchain
 * bundles beside its own dist output (deps.test.mjs pins the npm-installed
 * leg, std-false.test.mjs the manifest's override and `std = false`). The
 * negative twin: a std unit that does not exist refuses with E0211, naming
 * both shapes tried and the std dependency route it searched. Each run
 * starts the built CLI as a new process, exactly the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
    // The legs below mean the BUNDLED std: the scratch must never grow an
    // install or a manifest that would reroute the resolution it pins.
    assert.equal(existsSync(join(dir, "rho.toml")), false, "the scratch stays manifest-less");
    assert.equal(existsSync(join(dir, "node_modules")), false, "the scratch stays install-less");
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("single-file std resolution — the bundled default leg", () => {
  it("a lone file's std import answers from the toolchain's own std, no manifest or install", () =>
    inScratch((dir) => {
      // std/hex's digitVal is pure: hex.digitVal(65) is 'A''s digit value, 10.
      writeFileSync(join(dir, "hexy.rho"), 'import "std/hex";\n\nfn main() -> i32 {\n  println(hex.digitVal(65));\n  0\n}\n');
      const run = rhoIn(dir, "run", "hexy.rho");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "10\n");
      assert.equal(run.stderr, "");
      // The checker answers through the same route, as its own one-liner.
      const check = rhoIn(dir, "check", "hexy.rho");
      assert.equal(check.status, 0, check.stderr);
      assert.equal(check.stdout, "hexy.rho: ok\n");
    }));

  it("a std unit that does not exist refuses with E0211 naming the shapes and the std route", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "ghosty.rho"), 'import "std/ghost";\n\nfn main() -> i32 {\n  0\n}\n');
      const run = rhoIn(dir, "run", "ghosty.rho");
      assert.equal(run.status, 1);
      // The diagnostic names the import, both unit shapes it tried, and the
      // std dependency's root it searched — the bundled copy beside the CLI
      // (its exact path is the install's, so the pin is the pointed shape).
      const first = run.stderr.split("\n")[0];
      assert.match(
        first,
        /^ghosty\.rho:1:1: error\[E0211\]: cannot resolve import 'std\/ghost'; tried 'std\/ghost\.rho', 'std\/ghost\/mod\.rho': imports resolve against the importing file's directory, then under dependency 'std' at '.+\/std'$/,
      );
      // The source line and its caret render under the summary, like every
      // positioned diagnostic: the whole import declaration is the span.
      assert.match(run.stderr, /^1 \| import "std\/ghost";$/m);
      assert.match(run.stderr, /^  \| \^{19}$/m);
    }));
});
