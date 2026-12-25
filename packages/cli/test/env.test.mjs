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
          '    Some(v) => println("got=${v} has=true"),',
          '    None => println("none has=${env.has("RHO_ENV_TEST_VAR")}"),',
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
          '    Some(v) => println("token=${v}"),',
          "    None => println(\"token=none\"),",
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
          "  s.exitCode()",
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
          '  s.eqStr("marker", "1", match env.env("RHO_ENV_TEST_MARKER") { Some(v) => v, None => "none" });',
          "  s.exitCode()",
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
          '    Some(v) => println("got=${v}"),',
          "    None => println(\"none\"),",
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
          "  s.exitCode()",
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

/**
 * The edge values of the pass-through: what the group answers when the
 * host's snapshot sits at the boundaries the doc-comment law names — an
 * empty value (a real value, `has` tells it from an absent name), text the
 * OS boundary carried outside well-formed UTF-8 (the lossy answer, pinned
 * byte-exactly), and raw malformed bytes a host table hands the group
 * directly (the WHATWG decode law, the embedded NUL included).
 */
describe("rho run: the environment's edge values", () => {
  it("an empty value is a real value: Some(\"\") with has=true, an absent name answers None with has=false", () =>
    inScratch((dir) => {
      // std/env's doc-comment law: "An empty value is a real value: `has`
      // distinguishes it from an absent name." Pinned both ways on one
      // program: the empty-valued name and the never-set neighbor.
      writeFileSync(
        join(dir, "empty.rho"),
        [
          'import "std/env";',
          "",
          "fn main() -> i32 {",
          '  match env.env("RHO_ENV_TEST_EMPTY") {',
          '    Some(v) => println("empty some len=${v.len()} has=${env.has("RHO_ENV_TEST_EMPTY")}"),',
          '    None => println("empty none has=${env.has("RHO_ENV_TEST_EMPTY")}"),',
          "  }",
          '  match env.env("RHO_ENV_TEST_ABSENT") {',
          '    Some(v) => println("absent some ${v}"),',
          '    None => println("absent none has=${env.has("RHO_ENV_TEST_ABSENT")}"),',
          "  }",
          "  0",
          "}",
        ].join("\n"),
      );
      const empty = rhoEnv({ RHO_ENV_TEST_EMPTY: "" }, "run", join(dir, "empty.rho"));
      assert.equal(empty.status, 0, empty.stderr);
      assert.deepEqual(empty.stdout.split("\n"), ["empty some len=0 has=true", "absent none has=false", ""]);
      // Without the variable the same program answers None for it: the empty
      // pin above is the value's, not the name's.
      const absent = rho("run", join(dir, "empty.rho"));
      assert.equal(absent.status, 0, absent.stderr);
      assert.deepEqual(absent.stdout.split("\n"), ["empty none has=false", "absent none has=false", ""]);
    }));

  it("text the OS carried outside well-formed UTF-8 answers the lossy decode, byte-exactly", () =>
    inScratch((dir) => {
      // The host boundary hands the CLI a value and an argv entry whose
      // bytes are not well-formed UTF-8 (spelled here as a lone surrogate,
      // which the OS carries as its WTF-8 spelling). The group's encoder
      // answers the one-character replacement, and the program reads it
      // back: pinned byte for byte on the raw stdout, `string.len()`'s
      // UTF-8 byte counts included.
      writeFileSync(
        join(dir, "raw.rho"),
        [
          'import "std/env";',
          "",
          "fn main() -> i32 {",
          '  match env.env("RHO_ENV_TEST_RAW") {',
          '    Some(v) => println("val len=${v.len()} val=${v}"),',
          '    None => println("val none"),',
          "  }",
          "  let all = env.args();",
          "  if all.len() > 1 {",
          '    println("arg1 len=${all[1].len()} arg1=${all[1]}");',
          "  }",
          "  0",
          "}",
        ].join("\n"),
      );
      const proc = spawnSync(process.execPath, [CLI, "run", join(dir, "raw.rho"), "\uD800x"], {
        encoding: "buffer",
        env: { ...process.env, RHO_ENV_TEST_RAW: "a\uDC80b" },
      });
      assert.equal(proc.status, 0, proc.stderr.toString("utf8"));
      assert.deepEqual(
        proc.stdout,
        Buffer.from("val len=5 val=a\uFFFDb\narg1 len=4 arg1=\uFFFDx\n", "utf8"),
        "each malformed subpart becomes exactly one U+FFFD, the surrounding bytes untouched",
      );
    }));

  it("raw malformed bytes through a host table decode by the WHATWG law, the embedded NUL riding", () =>
    inScratch((dir) => {
      // A host table hands the group bytes directly — the length-then-bytes
      // surface, no text layer in between. The decode law is the WHATWG
      // lossy one, the same answer `string.fromBytesLossy` and every
      // browser's text layer give: one U+FFFD per maximal malformed
      // subpart. The pinned cases: a truncated sequence (its prefix is one
      // subpart), a surrogate spelling ED A0 80 and an overlong E0 80 80
      // (the lead is the subpart; each misranged or orphaned continuation
      // byte follows as its own), and an embedded NUL — a real value the
      // strict decode accepts, riding stdout byte for byte.
      writeFileSync(
        join(dir, "bytes.rho"),
        [
          'import "std/env";',
          "",
          "fn main() -> i32 {",
          '  match env.env("TRUNC") {',
          '    Some(v) => println("trunc len=${v.len()} val=${v}"),',
          '    None => println("trunc none"),',
          "  }",
          '  match env.env("SURROGATE") {',
          '    Some(v) => println("surrogate len=${v.len()} val=${v}"),',
          '    None => println("surrogate none"),',
          "  }",
          '  match env.env("OVERLONG") {',
          '    Some(v) => println("overlong len=${v.len()} val=${v}"),',
          '    None => println("overlong none"),',
          "  }",
          '  match env.env("NUL") {',
          '    Some(v) => println("nul len=${v.len()} val=${v}"),',
          '    None => println("nul none"),',
          "  }",
          "  0",
          "}",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "shim.mjs"),
        [
          "// Fixed snapshots served as raw bytes: the names above.",
          "const vals = {",
          "  TRUNC: [0x61, 0xe2, 0x82],",
          "  SURROGATE: [0xed, 0xa0, 0x80],",
          "  OVERLONG: [0xe0, 0x80, 0x80],",
          "  NUL: [0x61, 0x00, 0x62],",
          "};",
          "const names = Object.keys(vals);",
          "export function envPairCount() { return names.length; }",
          "export function envKeyLen(i) { return i >= 0 && i < names.length ? names[i].length : -1; }",
          "export function envKeyByte(i, j) { return i >= 0 && i < names.length && j >= 0 && j < names[i].length ? names[i].charCodeAt(j) : -1; }",
          "export function envValLen(i) { return i >= 0 && i < names.length ? vals[names[i]].length : -1; }",
          "export function envValByte(i, j) { return i >= 0 && i < names.length && j >= 0 && j < vals[names[i]].length ? vals[names[i]][j] : -1; }",
        ].join("\n"),
      );
      const proc = spawnSync(
        process.execPath,
        [CLI, "run", join(dir, "bytes.rho"), "--extern", `rho_env=${join(dir, "shim.mjs")}`],
        { encoding: "buffer" },
      );
      assert.equal(proc.status, 0, proc.stderr.toString("utf8"));
      assert.deepEqual(
        proc.stdout,
        Buffer.from(
          [
            "trunc len=4 val=a\uFFFD",
            "surrogate len=9 val=\uFFFD\uFFFD\uFFFD",
            "overlong len=9 val=\uFFFD\uFFFD\uFFFD",
            "nul len=3 val=a\u0000b",
            "",
          ].join("\n"),
          "utf8",
        ),
        "the WHATWG decode law byte for byte, the NUL riding stdout",
      );
    }));
});
