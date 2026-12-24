/**
 * Black-box tests of `rho run`'s program environment: the `rho_env` extern
 * namespace the CLI provides by default (std/env's group — this process's
 * argv with the input name leading, and its environment), overridable
 * through `--extern rho_env=<module.mjs>` like any other namespace. Pinned
 * here: `rho run prog.rho a b` hands the program its argv (the input name
 * at index 0), the environment pass-through answers a variable this test
 * exports, `has`/`envAll`/`env` read the same snapshot, a non-env program
 * carries no `rho_env` import, `--extern rho_env` replaces the group
 * wholesale, a `rho_env` import the built-in group does not cover is the
 * named shortfall, `rho test` binds the same group (the suite's path as
 * argv[0]), and `--wasmtime` runs an env-reading program through the
 * preloaded bridge with the same argv law (skipped when no wasmtime is
 * installed).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { declareStdDependency } from "./std-fixture.mjs";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run the CLI with this process's environment extended by `extra`. */
function rhoEnv(extra, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...extra },
  });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-env-"));
  try {
    // The env programs import std/env: the scratch declares the standard
    // library the way a consumer does (the manifest + the install).
    declareStdDependency(dir);
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const hasWasmtime = spawnSync("wasmtime", ["--version"], { encoding: "utf8" }).status === 0;

describe("rho run: the built-in program environment", () => {
  it("the arguments after the input file become the program's argv, the input name leading", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "greet.rho"),
        [
          'import "std/env";',
          "",
          "fn main() -> i32 {",
          "  let all = env.args();",
          '  println("count=${all.len()}");',
          '  println("own=${all[0]}");',
          '  println("arg1=${all[1]}");',
          '  println("arg2=${all[2]}");',
          "  0",
          "}",
        ].join("\n"),
      );
      const result = rho("run", join(dir, "greet.rho"), "Ada", "second word");
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.stdout.split("\n"), [
        // argv[0] is the input file's name as spelled — the program's own
        // name, the convention every platform keeps.
        "count=3",
        `own=${join(dir, "greet.rho")}`,
        "arg1=Ada",
        "arg2=second word",
        "",
      ]);
    }));

  it("a bare run carries one argv entry: the program's own name", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "greet.rho"),
        'import "std/env";\n\nfn main() -> i32 {\n  println("count=${env.args().len()}");\n  0\n}\n',
      );
      const result = rho("run", join(dir, "greet.rho"));
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.stdout.split("\n"), ["count=1", ""]);
    }));

  it("the environment passes through: an exported variable reads back, an absent one answers None", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "probe.rho"),
        [
          'import "std/env";',
          "",
          "fn main() -> i32 {",
          '  match env.env("RHO_ENV_TEST_VAR") {',
          '    Option.Some(v) => println("got=${v} has=true"),',
          '    Option.None => println("none has=${env.has("RHO_ENV_TEST_VAR")}"),',
          "  }",
          '  println("pairs=${env.envAll().len() > 0}");',
          "  0",
          "}",
        ].join("\n"),
      );
      const present = rhoEnv({ RHO_ENV_TEST_VAR: "ïmpörted välue" }, "run", join(dir, "probe.rho"));
      assert.equal(present.status, 0, present.stderr);
      assert.deepEqual(present.stdout.split("\n"), ["got=ïmpörted välue has=true", "pairs=true", ""]);
      const absent = rho("run", join(dir, "probe.rho"));
      assert.equal(absent.status, 0, absent.stderr);
      assert.deepEqual(absent.stdout.split("\n"), ["none has=false", "pairs=true", ""]);
    }));

  it("a program that reads no environment carries no rho_env import", async () =>
    inScratch(async (dir) => {
      writeFileSync(join(dir, "plain.rho"), 'fn main() -> i32 {\n  println("plain");\n  0\n}\n');
      const result = rho("run", join(dir, "plain.rho"));
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "plain\n");
      const built = rho("build", join(dir, "plain.rho"), "-o", join(dir, "plain.wasm"));
      assert.equal(built.status, 0, built.stderr);
      const { readFileSync } = await import("node:fs");
      const mod = new WebAssembly.Module(readFileSync(join(dir, "plain.wasm")));
      const names = WebAssembly.Module.imports(mod).map((imp) => `${imp.module}.${imp.name}`);
      assert.ok(!names.some((name) => name.startsWith("rho_env.")), `got ${names.join(", ")}`);
    }));

  it("--extern rho_env replaces the built-in group wholesale (a deterministic table)", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "prog.rho"),
        [
          'import "std/env";',
          "",
          "fn main() -> i32 {",
          "  let all = env.args();",
          '  println("${all.len()} ${all[0]} ${all[1]}");',
          '  match env.env("TOKEN") {',
          '    Option.Some(v) => println("token=${v}"),',
          "    Option.None => println(\"token=none\"),",
          "  }",
          "  0",
          "}",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "shim.mjs"),
        [
          "// One fixed snapshot: two arguments, one variable.",
          "const args = ['shim.rho', 'Shimmed'];",
          "const vars = [['TOKEN', 'from-the-shim']];",
          "export function envArgCount() { return args.length; }",
          "export function envArgLen(i) { return i >= 0 && i < args.length ? args[i].length : -1; }",
          "export function envArgByte(i, j) { return i >= 0 && i < args.length && j >= 0 && j < args[i].length ? args[i].charCodeAt(j) : -1; }",
          "export function envPairCount() { return vars.length; }",
          "export function envKeyLen(i) { return i >= 0 && i < vars.length ? vars[i][0].length : -1; }",
          "export function envKeyByte(i, j) { return i >= 0 && i < vars.length && j >= 0 && j < vars[i][0].length ? vars[i][0].charCodeAt(j) : -1; }",
          "export function envValLen(i) { return i >= 0 && i < vars.length ? vars[i][1].length : -1; }",
          "export function envValByte(i, j) { return i >= 0 && i < vars.length && j >= 0 && j < vars[i][1].length ? vars[i][1].charCodeAt(j) : -1; }",
        ].join("\n"),
      );
      const result = rho(
        "run",
        join(dir, "prog.rho"),
        "--extern",
        `rho_env=${join(dir, "shim.mjs")}`,
        "Untouched",
      );
      assert.equal(result.status, 0, result.stderr);
      // The shim's snapshot answers: the run's own operand never reaches the
      // program, the built-in group replaced wholesale.
      assert.deepEqual(result.stdout.split("\n"), [
        "2 shim.rho Shimmed",
        "token=from-the-shim",
        "",
      ]);
    }));

  it("a rho_env import the built-in group does not cover is the named shortfall", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "prog.rho"),
        'extern "rho_env" fn envSecret() -> i32;\n\nfn main() -> i32 {\n  println(envSecret());\n  0\n}\n',
      );
      const result = rho("run", join(dir, "prog.rho"));
      assert.equal(result.status, 1);
      assert.match(result.stderr, /rho_env\.envSecret/);
      assert.match(result.stderr, /rho_env program environment/);
    }));

  it("rho test binds the same group: the suite's path is argv[0], the environment passes through", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "env.test.rho"),
        [
          "// title: the suite's environment",
          'import "std/env";',
          'import "std/test";',
          'import "std/text";',
          "",
          "fn main() -> i32 {",
          "  let mut s = test.suite();",
          '  s.isTrue("own name first", env.args().len() == 1);',
          '  s.isTrue("own name is this suite", text.endsWith(env.args()[0], "env.test.rho"));',
          '  s.isTrue("marker absent", env.has("RHO_ENV_TEST_MARKER") == false);',
          "  test.exitCode(s)",
          "}",
        ].join("\n"),
      );
      const absent = rho("test", join(dir, "env.test.rho"));
      assert.equal(absent.status, 0, absent.stderr + absent.stdout);
      // The environment pass-through the run binds is the one the test
      // binds too: a variable this process exports reaches the suite.
      writeFileSync(
        join(dir, "marker.test.rho"),
        [
          "// title: the suite reads the run's environment",
          'import "std/env";',
          'import "std/test";',
          "",
          "fn main() -> i32 {",
          "  let mut s = test.suite();",
          '  s.eqStr("marker", "1", match env.env("RHO_ENV_TEST_MARKER") { Option.Some(v) => v, Option.None => "none" });',
          "  test.exitCode(s)",
          "}",
        ].join("\n"),
      );
      const present = rhoEnv({ RHO_ENV_TEST_MARKER: "1" }, "test", join(dir, "marker.test.rho"));
      assert.equal(present.status, 0, present.stderr + present.stdout);
    }));

  it("--wasmtime runs an env-reading program through the bridge: the same argv law", { skip: !hasWasmtime }, () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "greet.rho"),
        [
          'import "std/env";',
          "",
          "fn main() -> i32 {",
          "  let all = env.args();",
          '  println("count=${all.len()}");',
          '  println("own=${all[0]}");',
          '  println("arg1=${all[1]}");',
          '  match env.env("RHO_ENV_TEST_VAR") {',
          '    Option.Some(v) => println("got=${v}"),',
          "    Option.None => println(\"none\"),",
          "  }",
          "  0",
          "}",
        ].join("\n"),
      );
      const result = rhoEnv(
        { RHO_ENV_TEST_VAR: "from-wasmtime" },
        "run",
        join(dir, "greet.rho"),
        "Ada",
        "--wasmtime",
      );
      assert.equal(result.status, 0, result.stderr);
      // One snapshot law, two engines: the in-process argv shape, the
      // wasmtime argv.
      assert.deepEqual(result.stdout.split("\n"), [
        "count=2",
        `own=${join(dir, "greet.rho")}`,
        "arg1=Ada",
        "got=from-wasmtime",
        "",
      ]);
    }));

  it("--wasmtime runs an env-reading test suite the same way", { skip: !hasWasmtime }, () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "env.test.rho"),
        [
          "// title: the suite's environment under wasmtime",
          'import "std/env";',
          'import "std/test";',
          'import "std/text";',
          "",
          "fn main() -> i32 {",
          "  let mut s = test.suite();",
          '  s.isTrue("own name first", env.args().len() == 1);',
          '  s.isTrue("own name is this suite", text.endsWith(env.args()[0], "env.test.rho"));',
          "  test.exitCode(s)",
          "}",
        ].join("\n"),
      );
      const result = rho("test", join(dir, "env.test.rho"), "--wasmtime");
      assert.equal(result.status, 0, result.stderr + result.stdout);
      assert.match(result.stdout, /✔/);
    }));

  it("the generated glue answers the built-in group: a std/env build carries the default and the replace law", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "probe.rho"),
        [
          'import "std/env";',
          "",
          "fn main() -> i32 {",
          '  println("args ${env.args().len()}");',
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const built = rho("build", join(dir, "probe.rho"), "--web", "-o", join(dir, "probe.wasm"));
      assert.equal(built.status, 0, built.stderr);
      // The web build writes the glue beside the module; the env-reading
      // module's glue carries the built-in group.
      const glue = readFileSync(join(dir, "probe.js"), "utf8");
      // The snapshot law: the Node branch reads the process argv (the
      // module's own name first) and environment; the browser branch
      // answers the playground's own program — the bare name, no
      // environment.
      assert.match(glue, /ENV_ARGS = \(ON_NODE \? \["probe", \.\.\.process\.argv\.slice\(2\)\] : \["program\.rho"\]\)/);
      assert.match(glue, /ENV_PAIRS = \(ON_NODE \? Object\.entries\(process\.env\) : \[\]\)/);
      // The length-then-bytes surface, exactly the eight names the unit
      // declares; the group's -1 law rides the bounds checks.
      for (const fn of ["envArgCount", "envArgLen", "envArgByte", "envPairCount", "envKeyLen", "envKeyByte", "envValLen", "envValByte"]) {
        assert.ok(glue.includes(`${fn}:`), `the glue carries ${fn}`);
      }
      // A host table replaces the namespace wholesale; a name neither the
      // table nor the default carries refuses by name.
      assert.match(glue, /replaces the built-in group wholesale/);
      assert.match(glue, /supply it via options\.imports/);
      // A module that reads no environment emits none of it.
      writeFileSync(join(dir, "plain.rho"), "fn main() -> i32 {\n  println(\"plain\");\n  0\n}\n");
      const plainBuilt = rho("build", join(dir, "plain.rho"), "--web", "-o", join(dir, "plain.wasm"));
      assert.equal(plainBuilt.status, 0, plainBuilt.stderr);
      const plainGlue = readFileSync(join(dir, "plain.js"), "utf8");
      assert.ok(!plainGlue.includes("ENV_FNS"), "a plain module's glue carries no env group");
    }));
});
