/**
 * The source-first law: calling into rho never requires naming a .wasm —
 * sources and project directories are the interface, and the compiled module
 * is an artifact. Every manifest-aware command (`rho run`, `rho build`,
 * `rho check`, `rho doc`, `rho package`, `rho test`) must accept a project
 * directory (or a rho.toml path) in place of the working directory — real
 * compile-and-run against a scratch project with a dependency-routed import,
 * so a vacuous pass is impossible — and a source-only command must refuse a
 * compiled module with the pointed cure (`rho run`) instead of parsing its
 * bytes as text. The .wasm path itself stays accepted where it always was
 * (`rho run app.wasm`), just never required.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  const dir = mkdtempSync(join(tmpdir(), "rho-source-first-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * A minimal project whose sources import a vendored dependency: the
 * manifest's `[dependencies]` graph is load-bearing, so a test compiled
 * without the project's scopes cannot pass. `main` returns 9 and the test
 * checks the dependency's `add` in code and returns its own exit status.
 */
function writeProject(dir) {
  const name = "apipkg";
  mkdirSync(join(dir, name, "src"), { recursive: true });
  mkdirSync(join(dir, name, "vendor", "util"), { recursive: true });
  writeFileSync(
    join(dir, name, "rho.toml"),
    ["[package]", `name = "${name}"`, 'version = "0.1.0"', "", "[dependencies]", 'util = "vendor/util"', ""].join("\n"),
  );
  writeFileSync(
    join(dir, name, "vendor", "util", "rho.toml"),
    ['[package]', 'name = "util"', 'version = "0.1.0"', 'source = "."', ""].join("\n"),
  );
  writeFileSync(
    join(dir, name, "vendor", "util", "add.rho"),
    ["// A tiny library unit: the dependency's whole surface.", "pub fn add(a: i32, b: i32) -> i32 {", "  a + b", "}", ""].join("\n"),
  );
  writeFileSync(
    join(dir, name, "src", "main.rho"),
    ['import "util/add";', "", "fn main() -> i32 {", "  add.add(4, 5)", "}", ""].join("\n"),
  );
  writeFileSync(
    join(dir, name, "src", "main.test.rho"),
    ["// title: dep-routed add works", 'import "util/add";', "", "fn main() -> i32 {", '  assert(add.add(2, 3) == 5, "dep-routed add");', "  0", "}", ""].join("\n"),
  );
  return join(dir, name);
}

describe("source-first: project directories are the interface", () => {
  it("rho run takes the project directory and the rho.toml path, no cd", () =>
    inScratch((dir) => {
      const project = writeProject(dir);
      // The named project compiles and runs: main() returned 9, so the
      // dependency-routed import really compiled.
      assert.equal(rho("run", project).status, 9);
      // The manifest path names the same project.
      assert.equal(rho("run", join(project, "rho.toml")).status, 9);
      // And from inside a subdirectory, the no-argument form still finds it.
      assert.equal(rhoIn(join(project, "src"), "run").status, 9);
    }));

  it("rho run still accepts the built module path, and project mode wrote it", () =>
    inScratch((dir) => {
      const project = writeProject(dir);
      assert.equal(rho("build", project).status, 0);
      const built = join(project, "target", "apipkg", "apipkg.wasm");
      assert.ok(existsSync(built), "rho build <dir> writes target/<name>/<name>.wasm");
      // Backward compatibility: the artifact runs as it stands.
      assert.equal(rho("run", built).status, 9);
    }));

  it("rho build takes the project directory (-o overrides the output)", () =>
    inScratch((dir) => {
      const project = writeProject(dir);
      const out = join(dir, "elsewhere.wasm");
      const result = rho("build", project, "-o", out);
      assert.equal(result.status, 0);
      assert.match(result.stdout, /wrote .*elsewhere\.wasm/);
      assert.ok(existsSync(out));
      assert.equal(rho("run", out).status, 9);
    }));

  it("rho check and rho doc take the project directory", () =>
    inScratch((dir) => {
      const project = writeProject(dir);
      const checked = rho("check", project);
      assert.equal(checked.status, 0);
      assert.match(checked.stdout, /src\/main\.rho: ok/);
      const documented = rho("doc", project);
      assert.equal(documented.status, 0);
      assert.match(documented.stdout, /^# apipkg/);
    }));

  it("rho package takes the project directory, writing the archive into it", () =>
    inScratch((dir) => {
      const project = writeProject(dir);
      const result = rho("package", project);
      assert.equal(result.status, 0);
      const archive = join(project, "target", "package", "apipkg-0.1.0.zip");
      assert.ok(existsSync(archive), "the archive lands in the project's target/package/");
    }));

  it("rho test takes the project directory and compiles its tests with the project's manifest", () =>
    inScratch((dir) => {
      const project = writeProject(dir);
      // From outside the project: the dependency-routed import compiles only
      // under the manifest's [dependencies] graph.
      const result = rho("test", project);
      assert.equal(result.status, 0);
      assert.match(result.stdout, /✔ dep-routed add works/);
      assert.match(result.stdout, /1 passed, 0 failed/);
      // From inside a subdirectory, the same holds.
      assert.equal(rhoIn(join(project, "src"), "test").status, 0);
      // A test file named directly honors the manifest found walking up from
      // IT (the file-mode law): inside the project the same manifest
      // routes the import, so it passes exactly as the directory run did.
      const inProject = rho("test", join(project, "src", "main.test.rho"));
      assert.equal(inProject.status, 0, inProject.stdout + inProject.stderr);
      assert.match(inProject.stdout, /dep-routed add works/);
      // A copy OUTSIDE any project stays single-file — no manifest above it,
      // no scope table, and the dep-routed import fails to compile with the
      // manifest cure: 'rho init' scaffolds the project the route wants to
      // join, 'rho add' declares it. The worker stays alive and the verdict
      // is the failed test, not a crash.
      const outside = join(dir, "elsewhere");
      mkdirSync(outside);
      copyFileSync(join(project, "src", "main.test.rho"), join(outside, "main.test.rho"));
      const single = rho("test", join(outside, "main.test.rho"));
      assert.equal(single.status, 1);
      // The verdict is the failed test — the worker stayed alive and the
      // suite kept counting — while the cure rides the failure's own
      // record (the manifest cure's full text is the std-less file's
      // refusal, pinned by the run-path tests).
      assert.match(single.stdout, /✘ dep-routed add works — failed to compile/);
      assert.match(single.stdout, /0 passed, 1 failed/);
    }));

  it("the single-file flows stay source-first: run and build a bare .rho", () =>
    inScratch((dir) => {
      const file = join(dir, "app.rho");
      writeFileSync(file, "fn main() -> i32 {\n  7\n}\n");
      assert.equal(rho("run", file).status, 7);
      // From inside the scratch dir, so the sibling default lands there.
      const built = rhoIn(dir, "build", "app.rho");
      assert.equal(built.status, 0);
      assert.match(built.stdout, /wrote out\.wasm/);
      assert.ok(existsSync(join(dir, "out.wasm")), "the sibling default output is an artifact, not an input requirement");
    }));
});

describe("source-first: pointed refusals, never a wasm-path demand", () => {
  it("a manifest-less directory is refused, naming the directory and rho init", () =>
    inScratch((dir) => {
      const bare = join(dir, "bare");
      mkdirSync(bare);
      for (const cmd of ["run", "build", "check", "doc", "package"]) {
        const result = rho(cmd, bare);
        assert.equal(result.status, 2, `rho ${cmd} <manifest-less dir> exits 2`);
        assert.match(
          result.stderr,
          new RegExp(`no rho\\.toml found in '.*bare' or above`),
          `rho ${cmd} names the directory`,
        );
      }
      // 'rho test' searches first: a manifest-less directory with no test
      // files says exactly that, naming the directory.
      const searched = rho("test", bare);
      assert.equal(searched.status, 2);
      assert.match(searched.stderr, /no '\*\.test\.rho' test files found under/);
      // A directory that does not exist at all is the ordinary missing path.
      assert.match(rho("run", join(dir, "missing")).stderr, /does not exist/);
      // A file that is neither a source nor a manifest cannot package.
      const file = join(dir, "loose.rho");
      writeFileSync(file, "fn main() -> i32 {\n  0\n}\n");
      const packaged = rho("package", file);
      assert.equal(packaged.status, 2);
      assert.match(packaged.stderr, /is not a project directory or a rho\.toml/);
    }));

  it("a compiled module named to a source-only command is refused with the cure", () =>
    inScratch((dir) => {
      const file = join(dir, "app.rho");
      writeFileSync(file, "fn main() -> i32 {\n  0\n}\n");
      const built = join(dir, "app.wasm");
      assert.equal(rho("build", file, "-o", built).status, 0);
      for (const cmd of ["build", "check", "doc", "fmt"]) {
        const result = rho(cmd, built);
        assert.equal(result.status, 2, `rho ${cmd} <module.wasm> exits 2`);
        assert.match(result.stderr, new RegExp(`'${built}' is a compiled module, not a rho source`));
        assert.match(result.stderr, /run the module with 'rho run/, `rho ${cmd} names 'rho run' as the cure`);
      }
      // 'rho test' refuses by the extension alone, before any read.
      const tested = rho("test", built);
      assert.equal(tested.status, 2);
      assert.match(tested.stderr, /compiled modules are not test sources/);
    }));

  it("the manuals describe the source-first interface", () => {
    assert.match(rho("help", "run").stdout, /rho run \[<file\.rho>\|<dir>\|<module\.wasm>\]/);
    assert.match(rho("help", "build").stdout, /rho build \[<file\.rho>\|<dir>\]/);
    assert.match(rho("help", "package").stdout, /rho package \[<dir>\]/);
    // The build page names the directory-argument law.
    assert.match(rho("help", "build").stdout, /a directory \(or a rho\.toml path\)/);
    for (const [cmd, pattern] of [
      ["run", /a source, a project, or a prebuilt module/],
      ["package", /Usage: rho package \[<dir>\]/],
      ["test", /'rho test examples\/app' tests a project from anywhere/],
    ]) {
      const manual = rho("help", cmd);
      assert.equal(manual.status, 0);
      assert.match(manual.stdout, pattern, `rho help ${cmd} describes the directory form`);
    }
  });
});
