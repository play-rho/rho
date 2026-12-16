/**
 * Black-box tests of the CLI's failure edges the happy-path suites never
 * walk: the external `wasmtime` engine reached through PATH shims (spawn
 * failure, nonzero exits, captured stdout assertions), the `--dts` / `--web`
 * / artifact / archive write failures, and the file-system error branches of
 * `rho test` and `rho fmt`. Each run starts the built CLI as a new process,
 * exactly the way a user does.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI with a shim directory in front of PATH. */
function rhoWithPath(shimDir, cwd, ...args) {
  return rhoWithPathEnv(`${shimDir}:${process.env.PATH ?? ""}`, cwd, ...args);
}

/**
 * Run the CLI with the shim directory as the ONLY PATH entry: an engine the
 * loader cannot exec then fails the lookup outright, instead of libuv's
 * search silently falling through to a real engine later on PATH.
 */
function rhoWithOnlyPath(shimDir, cwd, ...args) {
  return rhoWithPathEnv(shimDir, cwd, ...args);
}

function rhoWithPathEnv(pathValue, cwd, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd,
    env: { ...process.env, PATH: pathValue },
  });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run the CLI from inside `dir`. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-shim-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * A wasmtime shim whose behavior the test scripts: the shim runs on PATH, so
 * no real engine is needed. `mode`:
 *  - "broken": a script whose shebang interpreter does not exist — spawn
 *    fails before any code runs (the ENOENT branch).
 *  - { exit: N, stdout?: S }: a script that prints S and exits N.
 */
function writeWasmtimeShim(dir, mode) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "wasmtime");
  if (mode === "broken") {
    // The interpreter the shebang names never exists, so exec fails.
    writeFileSync(path, "#!/rho-no-such-interpreter\nexit 3\n");
  } else {
    const { exit, stdout = "" } = mode;
    const script = ["#!/bin/sh"];
    if (stdout !== "") script.push(`printf '%s' '${stdout.replaceAll("'", "'\\''")}'`);
    script.push(`exit ${exit}`);
    writeFileSync(path, script.join("\n") + "\n");
  }
  chmodSync(path, 0o755);
}

const MAIN = "fn main() -> i32 {\n  7\n}\n";

describe("rho CLI: the external wasmtime engine through PATH shims", () => {
  it("run --wasmtime: an engine that cannot spawn reports its error and exits 1", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "app.rho"), MAIN);
      // A shim whose shebang interpreter does not exist, and the ONLY PATH
      // entry: the engine lookup fails before any code runs.
      writeWasmtimeShim(join(dir, "bin"), "broken");
      const result = rhoWithOnlyPath(join(dir, "bin"), dir, "run", "app.rho", "--wasmtime");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /^error: failed to run wasmtime: spawnSync wasmtime ENOENT/);
      assert.equal(result.stdout, "");
    }));

  it("test --wasmtime: a module whose engine cannot spawn fails that test with the spawn error", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "app.test.rho"), "// title: shim test\n" + MAIN);
      writeWasmtimeShim(join(dir, "bin"), "broken");
      const result = rhoWithOnlyPath(join(dir, "bin"), dir, "test", "--wasmtime");
      assert.equal(result.status, 1);
      assert.match(result.stdout, /shim test — failed to run wasmtime: spawnSync wasmtime ENOENT/);
      assert.match(result.stdout, /failed to run wasmtime: spawnSync wasmtime ENOENT/);
      assert.match(result.stdout, /1 failed/);
    }));

  it("test --wasmtime: the exit status relays main()'s value, and a wrong expect fails the test", () =>
    inScratch((dir) => {
      // The shim answers every run with exit 7 — the module's real status is
      // irrelevant; the point is what the CLI relays and compares.
      writeWasmtimeShim(join(dir, "bin"), { exit: 7 });
      writeFileSync(join(dir, "good.test.rho"), "// expect: 7\n" + MAIN);
      writeFileSync(join(dir, "bad.test.rho"), "// expect: 9\n" + MAIN);
      const result = rhoWithPath(join(dir, "bin"), dir, "test", "--wasmtime");
      assert.equal(result.status, 1);
      assert.match(result.stdout, /good\.test\.rho/);
      assert.match(result.stdout, /bad\.test\.rho — expected 9, wasmtime exited with 7/);
      assert.match(result.stdout, /1 passed, 1 failed/);
    }));

  it("test --wasmtime: a nonzero exit without an expect header fails the test with the status", () =>
    inScratch((dir) => {
      writeWasmtimeShim(join(dir, "bin"), { exit: 3 });
      writeFileSync(join(dir, "crash.test.rho"), MAIN);
      const result = rhoWithPath(join(dir, "bin"), dir, "test", "--wasmtime");
      assert.equal(result.status, 1);
      assert.match(result.stdout, /wasmtime exited with 3/);
    }));

  it("test --wasmtime: expect-print compares the engine's captured stdout, byte for byte", () =>
    inScratch((dir) => {
      writeWasmtimeShim(join(dir, "good-bin"), { exit: 0, stdout: "printed under wasmtime\n" });
      writeFileSync(
        join(dir, "good.test.rho"),
        "// expect-print: printed under wasmtime\n" + MAIN,
      );
      writeWasmtimeShim(join(dir, "bad-bin"), { exit: 0, stdout: "something else\n" });
      writeFileSync(join(dir, "bad.test.rho"), "// expect-print: printed under wasmtime\n" + MAIN);
      const good = rhoWithPath(join(dir, "good-bin"), dir, "test", "--wasmtime", "good.test.rho");
      assert.equal(good.status, 0, good.stdout);
      assert.match(good.stdout, /1 passed/);
      const bad = rhoWithPath(join(dir, "bad-bin"), dir, "test", "--wasmtime", "bad.test.rho");
      assert.equal(bad.status, 1);
      assert.match(bad.stdout, /stdout line 1 is "something else", expected "printed under wasmtime"/);
    }));

  it("run --wasmtime: a nonzero engine exit becomes the run's own exit status", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "app.rho"), MAIN);
      writeWasmtimeShim(join(dir, "bin"), { exit: 5, stdout: "engine stdout\n" });
      const result = rhoWithPath(join(dir, "bin"), dir, "run", "app.rho", "--wasmtime");
      assert.equal(result.status, 5);
      // The engine's stdout passes through uncaptured.
      assert.match(result.stdout, /engine stdout/);
    }));
});

describe("rho CLI: write failures", () => {
  it("build --dts: a .d.ts path that is a directory fails the declaration write", () =>
    inScratch((dir) => {
      const file = join(dir, "lib.rho");
      writeFileSync(file, "pub fn answer() -> i32 {\n  42\n}\nfn main() -> i32 {\n  0\n}\n");
      // out.wasm writes fine; the derived out.d.ts cannot.
      mkdirSync(join(dir, "out.d.ts"));
      const result = rhoIn(dir, "build", "lib.rho", "-o", join(dir, "out.wasm"), "--dts");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /error: failed to write '.*out\.d\.ts'/);
      assert.ok(!result.stderr.includes("failed to write the glue"));
    }));

  it("build --web: a .js path that is a directory fails the glue write", () =>
    inScratch((dir) => {
      const file = join(dir, "lib.rho");
      writeFileSync(file, "pub fn answer() -> i32 {\n  42\n}\nfn main() -> i32 {\n  0\n}\n");
      mkdirSync(join(dir, "out.js"));
      const result = rhoIn(dir, "build", "lib.rho", "-o", join(dir, "out.wasm"), "--web");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /error: failed to write the glue/);
    }));

  it("run inside a project: an artifact path that is a directory fails the write", () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "hello").status, 0);
      const project = join(dir, "hello");
      // The layout the build writes into exists — as the wrong kind of node.
      mkdirSync(join(project, "target", "hello"), { recursive: true });
      mkdirSync(join(project, "target", "hello", "hello.wasm"));
      const result = rhoIn(project, "run");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /error: failed to write '.*hello\.wasm'/);
    }));

  it("build --web --dts: the glue declarations supersede the raw module declarations", () =>
    inScratch((dir) => {
      const file = join(dir, "lib.rho");
      writeFileSync(file, "pub fn answer() -> i32 {\n  42\n}\nfn main() -> i32 {\n  0\n}\n");
      const result = rhoIn(dir, "build", "lib.rho", "-o", join(dir, "out.wasm"), "--web", "--dts");
      assert.equal(result.status, 0, result.stderr);
      // Both files exist, but the .d.ts describes the GLUE's surface (the
      // loadOut() entry point), not the raw module's exports.
      const dts = readFileSync(join(dir, "out.d.ts"), "utf8");
      assert.match(dts, /loadOut/);
      assert.match(dts, /OutRhoModule/);
      assert.ok(existsSync(join(dir, "out.js")), "the glue module is written beside the wasm");
    }));

  it("package: an archive path that is a directory fails the write", () =>
    inScratch((dir) => {
      assert.equal(rhoIn(dir, "init", "hello").status, 0);
      const project = join(dir, "hello");
      mkdirSync(join(project, "target", "package"), { recursive: true });
      mkdirSync(join(project, "target", "package", "hello-0.1.0.zip"));
      const result = rhoIn(project, "package");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /error: failed to write '.*hello-0\.1\.0\.zip'/);
    }));
});

describe("rho CLI: filesystem error branches of test and fmt", () => {
  it("test: a discovered file that cannot be read fails with a read error", () =>
    inScratch((dir) => {
      const file = join(dir, "locked.test.rho");
      writeFileSync(file, MAIN);
      chmodSync(file, 0o000);
      try {
        const result = rhoIn(dir, "test");
        assert.equal(result.status, 1);
        assert.match(result.stdout, /failed to read: /);
      } finally {
        chmodSync(file, 0o644);
      }
    }));

  it("test: a directory that cannot be read simply holds nothing to run", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "works.test.rho"), MAIN);
      const sealed = join(dir, "sealed");
      mkdirSync(sealed);
      writeFileSync(join(sealed, "never-seen.test.rho"), MAIN);
      chmodSync(sealed, 0o000);
      try {
        const result = rhoIn(dir, "test");
        assert.equal(result.status, 0, result.stdout);
        assert.match(result.stdout, /1 passed/);
        assert.doesNotMatch(result.stdout, /never-seen/);
      } finally {
        chmodSync(sealed, 0o755);
      }
    }));

  it("fmt: a file that cannot be read fails the format with a read error", () =>
    inScratch((dir) => {
      const file = join(dir, "locked.rho");
      writeFileSync(file, "fn main() -> i32 { 0 }");
      chmodSync(file, 0o000);
      try {
        const result = rhoIn(dir, "fmt");
        assert.equal(result.status, 1);
        assert.match(result.stderr, /error: failed to read '.*locked\.rho'/);
      } finally {
        chmodSync(file, 0o644);
      }
    }));

  it("fmt: a changed file that cannot be written fails the format with a write error", () =>
    inScratch((dir) => {
      const file = join(dir, "stuck.rho");
      writeFileSync(file, "fn main() -> i32 { 0 }");
      chmodSync(file, 0o444);
      try {
        const result = rhoIn(dir, "fmt");
        assert.equal(result.status, 1);
        assert.match(result.stderr, /error: failed to write '.*stuck\.rho'/);
      } finally {
        chmodSync(file, 0o644);
      }
    }));
});

describe("rho CLI: run and test failure reports", () => {
  it("run: a file that does not compile prints its diagnostics and exits 1", () =>
    inScratch((dir) => {
      const file = join(dir, "broken.rho");
      writeFileSync(file, 'fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n');
      const result = rhoIn(dir, "run", "broken.rho");
      assert.equal(result.status, 1);
      assert.match(result.stderr, /expected 'i32'/);
      assert.match(result.stderr, /broken\.rho:2:/);
    }));

  it("test: an assertion failure names the message and locates it in the file", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "asserts.test.rho"),
        ["// title: asserts boom", "fn main() -> i32 {", '  assert(false, "boom");', "  0", "}"].join("\n"),
      );
      const result = rhoIn(dir, "test");
      assert.equal(result.status, 1);
      assert.match(result.stdout, /asserts boom/);
      assert.match(result.stdout, /assertion failed: boom/);
      assert.match(result.stdout, /at .*asserts\.test\.rho:\d+:\d+/);
    }));
});
