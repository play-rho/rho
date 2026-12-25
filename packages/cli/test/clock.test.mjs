/**
 * Black-box tests of `rho run`'s built-in host clock: the `rho_clock`
 * extern namespace the CLI provides by default (the pair std/clock wraps),
 * overridable through `--extern rho_clock=<module.mjs>` like any other
 * namespace. Pinned here: the default shim runs a clock-reading program with
 * no flag (law-shaped output — the host supplies the spans, never a wall
 * number), the override swaps in a deterministic table, a `rho_clock` extern
 * the built-in pair does not cover is the named shortfall, `--wasmtime`
 * refuses a clock-reading module up front (it links no host functions), and
 * `rho test` binds the same built-in clock a `rho run` does — a
 * clock-reading test file runs green with no flag. Non-clock programs are
 * untouched: their import section never names `rho_clock`.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { declareWorkspace } from "./std-fixture.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
    const dir = mkdtempSync(join(tmpdir(), "rho-clock-"));
  declareWorkspace(dir);
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The std/clock program every happy-path test runs: law-shaped prints only. */
const PROGRAM = [
  'import "std/clock";',
  "",
  "fn main() -> i32 {",
  "  let t0 = clock.now();",
  "  let mut s: i64 = 0;",
  "  let mut i = 0;",
  "  while i < 20000 {",
  "    s += i as i64;",
  "    i += 1;",
  "  }",
  "  let t1 = clock.now();",
  '  println("ordered: ${t0.betweenMs(t1) >= 0.0}");',
  '  println("wall sane: ${clock.epochMs() > 1577836800000i64}");',
  '  println(clock.epochRfc3339(1765625472500i64));',
  "  0",
  "}",
].join("\n");

describe("rho run: the built-in host clock", () => {
  it("a std/clock program runs with no flag: the built-in rho_clock shim answers", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      const result = rho("run", join(dir, "prog.rho"));
      assert.equal(result.status, 0, result.stderr);
      // The laws any host must satisfy, never a wall number.
      assert.deepEqual(result.stdout.split("\n"), [
        "ordered: true",
        "wall sane: true",
        "2025-12-13T11:31:12.500Z",
        "",
      ]);
    }));

  it("a std/bench program runs the same way: the stats' ordering laws hold", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "spin-bench.rho"),
        [
          'import "std/bench";',
          "",
          "fn main() -> i32 {",
          '  let r = bench.bench("spin", 500, fn() -> unit {',
          "    let mut i = 0;",
          "    while i < 100 {",
          "      i += 1;",
          "    }",
          "  });",
          '  println("counts: ${r.batches} ${r.iters}");',
          '  println("ordered: ${r.minMs >= 0.0 && r.medianMs >= r.minMs && r.totalMs >= r.medianMs}");',
          "  0",
          "}",
        ].join("\n"),
      );
      const result = rho("run", join(dir, "spin-bench.rho"));
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.stdout.split("\n"), [
        "counts: 5 500",
        "ordered: true",
        "",
      ]);
    }));

  it("a module that never reads the clock carries no rho_clock import (the plain run is untouched)", async () =>
    inScratch(async (dir) => {
      writeFileSync(join(dir, "plain.rho"), "fn main() -> i32 {\n  println(\"plain\");\n  0\n}\n");
      const result = rho("run", join(dir, "plain.rho"));
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "plain\n");
      const built = rho("build", join(dir, "plain.rho"), "-o", join(dir, "plain.wasm"));
      assert.equal(built.status, 0, built.stderr);
      const { readFileSync } = await import("node:fs");
      const mod = new WebAssembly.Module(readFileSync(join(dir, "plain.wasm")));
      const names = WebAssembly.Module.imports(mod).map((imp) => `${imp.module}.${imp.name}`);
      assert.ok(!names.some((name) => name.startsWith("rho_clock.")), `got ${names.join(", ")}`);
    }));

  it("--extern rho_clock replaces the built-in pair wholesale (deterministic table)", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "prog.rho"),
        [
          'import "std/clock";',
          "",
          "fn main() -> i32 {",
          "  let a = clock.atMs(1.0);",
          "  let b = clock.now();",
          "  println(a.betweenMs(b));",
          "  println(clock.epochRfc3339(clock.epochMs()));",
          "  0",
          "}",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "shim.mjs"),
        [
          "// Two monotonic readings half a millisecond apart, one fixed stamp.",
          "let mono = 1.5;",
          "export function monotonicMs() {",
          "  const v = mono;",
          "  mono += 0.5;",
          "  return v;",
          "}",
          "export function wallEpochMs() {",
          "  return 1765625472500;",
          "}",
          "",
        ].join("\n"),
      );
      const result = rho("run", join(dir, "prog.rho"), "--extern", `rho_clock=${join(dir, "shim.mjs")}`);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.stdout.split("\n"), ["0.5", "2025-12-13T11:31:12.500Z", ""]);
    }));

  it("a rho_clock extern the built-in pair does not cover is the named shortfall", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "tick.rho"),
        'extern "rho_clock" fn tickMs() -> f64;\nfn main() -> i32 {\n  println(tickMs());\n  0\n}\n',
      );
      const result = rho("run", join(dir, "tick.rho"));
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /needs host imports \(rho_clock\.tickMs\) — 'rho run' provides only its WASI shims, the built-in rho_clock clock, the built-in rho_canvas canvas, the built-in rho_webaudio audio graph, the built-in rho_serial replay ports, the built-in rho_webcodecs webcodecs frames and encoders, the built-in rho_webgl replay contexts, the built-in rho_webgpu WebGPU devices, the built-in rho_midi replay devices, the built-in rho_env program environment, the built-in rho_process surface \(exit, the cancellation poll\) and the instrumented build's no-op rho_debug step hook; supply these with --extern/,
      );
      assert.equal(result.stdout, "");
    }));

  it("the built-in pair covers a root-file extern spelled with the plain names too", () =>
    inScratch((dir) => {
      // A program declaring the externs directly (no std import) binds the
      // same built-in pair: the field is the plain name, the namespace is
      // rho_clock.
      writeFileSync(
        join(dir, "direct.rho"),
        [
          'extern "rho_clock" fn monotonicMs() -> f64;',
          'extern "rho_clock" fn wallEpochMs() -> f64;',
          "",
          "fn main() -> i32 {",
          "  let t0 = monotonicMs();",
          "  let t1 = monotonicMs();",
          '  println("ordered: ${t1 >= t0}");',
          '  println("wall sane: ${wallEpochMs() > 1577836800000.0}");',
          "  0",
          "}",
        ].join("\n"),
      );
      const result = rho("run", join(dir, "direct.rho"));
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.stdout.split("\n"), ["ordered: true", "wall sane: true", ""]);
    }));

  it("--wasmtime refuses a clock-reading module up front, naming the pairs", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      const result = rho("run", join(dir, "prog.rho"), "--wasmtime");
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /imports the host clock \(rho_clock\.clock.monotonicMs, rho_clock\.clock.wallEpochMs\)/,
      );
      assert.match(result.stderr, /wasmtime runs plain WASI commands and cannot link host functions/);
      // No wasmtime required on PATH: the refusal precedes any spawn.
    }));

  it("rho test binds the built-in clock like rho run: a clock-reading test file runs green", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "clock.test.rho"),
        [
          'import "std/clock";',
          "",
          "fn main() -> i32 {",
          "  let t0 = clock.now();",
          "  let t1 = clock.now();",
          '  println("ordered: ${t0.betweenMs(t1) >= 0.0}");',
          "  0",
          "}",
        ].join("\n"),
      );
      const result = rho("test", join(dir, "clock.test.rho"));
      assert.equal(result.status, 0, result.stderr);
      // The per-test pass line rides stdout (one line per test); the
      // program's own output stays inside the runner.
      assert.match(result.stdout, /✔ /);
      assert.match(result.stdout, /1 passed, 0 failed/);
    }));

  it("the built-in clock composes with the build flags and project mode", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      const single = rho("run", join(dir, "prog.rho"), "--initial-pages", "1");
      assert.equal(single.status, 0, single.stderr);
      assert.match(single.stdout, /ordered: true/);

      mkdirSync(join(dir, "proj", "src"), { recursive: true });
      declareWorkspace(dir);
      writeFileSync(join(dir, "proj", "rho.toml"), '[package]\nname = "clocked"\nversion = "0.1.0"\n\n[dependencies]\nstd = { package = "@play-rho/std", version = "^0.1.0" }\n');
      writeFileSync(join(dir, "proj", "src", "main.rho"), PROGRAM);
      const proc = spawnSync(process.execPath, [CLI, "run"], {
        cwd: join(dir, "proj"),
        encoding: "utf8",
      });
      assert.equal(proc.status, 0, proc.stderr);
      assert.match(proc.stdout, /wall sane: true/);
    }));
});
