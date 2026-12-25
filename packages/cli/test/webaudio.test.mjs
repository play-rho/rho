/**
 * Black-box tests of `rho run`'s built-in host audio graph: the
 * `rho_webaudio` extern namespace the CLI provides by default (the
 * offline engine web/webaudio wraps), overridable through
 * `--extern rho_webaudio=<module.mjs>` like any other namespace. Pinned
 * here: the default group renders a program with no flag and its
 * captured samples are the offline engine's exact recorded values, the
 * override swaps in a deterministic table (a shim that refuses every
 * create answers the dead context), a rendering module under
 * `--wasmtime` refuses up front (it links no host functions), and
 * `rho test` binds the same built-in group a `rho run` does. Programs
 * that never render are untouched: their import section never names
 * `rho_webaudio`.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { declareWorkspace, installPackage, STD_PKG_ROOT } from "./std-fixture.mjs";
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
    const dir = mkdtempSync(join(tmpdir(), "rho-webaudio-"));
  declareWorkspace(dir, ["web"]);
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The web/webaudio program every happy-path test runs: exact sample pins. */
const PROGRAM = [
  'import "web/webaudio";',
  "",
  "fn main() -> i32 {",
  "  let ctx = webaudio.open(16000.0, 64);",
  "  let osc = ctx.oscillator(webaudio.Shape.Sine, 440.0);",
  "  let g = ctx.gain(0.5);",
  "  let _ = ctx.connect(osc, g);",
  "  let _ = ctx.connectOut(g);",
  "  let mut out = webaudio.samplesBuffer(4);",
  "  let got = ctx.render(out, 4);",
  '  println("frames: ${got} ${ctx.clock()}");',
  '  println("s0: ${webaudio.sampleAt(out, 0)}");',
  '  println("s1: ${webaudio.sampleAt(out, 1)}");',
  "  0",
  "}",
].join("\n");

describe("rho run: the built-in host audio graph", () => {
  it("a web/webaudio program runs with no flag: the offline engine answers exactly", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      const result = rho("run", join(dir, "prog.rho"));
      assert.equal(result.status, 0, result.stderr);
      // The offline engine's recorded values: the sine starts at phase 0
      // and the f32 capture is the exact narrow of 0.5*sin(2*pi*440/16000).
      assert.deepEqual(result.stdout.split("\n"), [
        "frames: 4 4",
        "s0: 0.0",
        "s1: 0.08596455305814743",
        "",
      ]);
    }));

  it("a module that never renders carries no rho_webaudio import (the plain run is untouched)", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "plain.rho"), 'fn main() -> i32 {\n  println("plain");\n  0\n}\n');
      const result = rho("run", join(dir, "plain.rho"));
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "plain\n");
      const built = rho("build", join(dir, "plain.rho"), "-o", join(dir, "plain.wasm"));
      assert.equal(built.status, 0, built.stderr);
      const mod = new WebAssembly.Module(readFileSync(join(dir, "plain.wasm")));
      const names = WebAssembly.Module.imports(mod).map((imp) => `${imp.module}.${imp.name}`);
      assert.ok(!names.some((name) => name.startsWith("rho_webaudio.")), `got ${names.join(", ")}`);
    }));

  it("--extern rho_webaudio replaces the built-in group wholesale (a refusing shim answers the dead context)", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "prog.rho"),
        [
          'import "web/webaudio";',
          "",
          "fn main() -> i32 {",
          "  let ctx = webaudio.open(16000.0, 64);",
          '  println("shim open: ${ctx.isOpen()} ${ctx.clock()}");',
          "  0",
          "}",
        ].join("\n"),
      );
      // The shim refuses every create (handle 0): the dead-context law, so
      // the same program that prints true under the built-in group prints
      // the refusal here — the namespace was replaced, not merged.
      writeFileSync(
        join(dir, "shim.mjs"),
        [
          "// The shim's whole law: no context ever exists.",
          "export function audioContextCreateHost(sampleRate, frames) {",
          "  return 0;",
          "}",
          "export function audioContextCloseHost() {",
          "  return 0;",
          "}",
          "export function audioContextClockHost() {",
          "  return 0;",
          "}",
          "export function audioOscillatorCreateHost() {",
          "  return 0;",
          "}",
          "export function audioNoiseCreateHost() {",
          "  return 0;",
          "}",
          "export function audioGainCreateHost() {",
          "  return 0;",
          "}",
          "export function audioNodeCloseHost() {",
          "  return 0;",
          "}",
          "export function audioConnectHost() {",
          "  return 0;",
          "}",
          "export function audioParamSetHost() {",
          "  return 0;",
          "}",
          "export function audioParamRampHost() {",
          "  return 0;",
          "}",
          "export function audioSourceStartHost() {",
          "  return 0;",
          "}",
          "export function audioSourceStopHost() {",
          "  return 0;",
          "}",
          "export function audioRenderBlockHost() {",
          "  return 0;",
          "}",
          "",
        ].join("\n"),
      );
      const result = rho("run", join(dir, "prog.rho"), "--extern", `rho_webaudio=${join(dir, "shim.mjs")}`);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.stdout.split("\n"), ["shim open: false 0", ""]);
    }));

  it("a rho_webaudio extern the built-in group does not cover is the named shortfall", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "scene.rho"),
        'extern "rho_webaudio" fn sceneRender(w: i32, dst: Bytes, f: i32) -> i32;\nfn main() -> i32 {\n  sceneRender(1, Bytes.new(4), 1)\n}\n',
      );
      const result = rho("run", join(dir, "scene.rho"));
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /needs host imports \(rho_webaudio\.sceneRender\) — 'rho run' provides only its WASI shims, the built-in rho_clock clock, the built-in rho_canvas canvas, the built-in rho_webaudio audio graph, the built-in rho_serial replay ports, the built-in rho_webcodecs webcodecs frames and encoders, the built-in rho_webgl replay contexts, the built-in rho_webgpu WebGPU devices, the built-in rho_midi replay devices, the built-in rho_env program environment, the built-in rho_process surface \(exit, the cancellation poll\) and the instrumented build's no-op rho_debug step hook; supply these with --extern/,
      );
      assert.equal(result.stdout, "");
    }));

  it("--wasmtime refuses an audio-reading module up front, naming the pairs", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      const result = rho("run", join(dir, "prog.rho"), "--wasmtime");
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /imports the host audio graph \(rho_webaudio\.webaudio\.audioContextCreateHost/,
      );
      assert.match(result.stderr, /wasmtime runs plain WASI commands and cannot link host functions/);
      // No wasmtime required on PATH: the refusal precedes any spawn.
    }));

  it("rho test binds the built-in audio graph like rho run: a rendering test file runs green", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "webaudio.test.rho"),
        [
          'import "web/webaudio";',
          "",
          "fn main() -> i32 {",
          "  let ctx = webaudio.open(16000.0, 64);",
          "  let osc = ctx.oscillator(webaudio.Shape.Square, 100.0);",
          "  let _ = ctx.connectOut(osc);",
          "  let out = webaudio.samplesBuffer(1);",
          "  let _ = ctx.render(out, 1);",
          '  println("square: ${webaudio.sampleAt(out, 0)}");',
          "  0",
          "}",
        ].join("\n"),
      );
      const result = rho("test", join(dir, "webaudio.test.rho"));
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /✔ /);
      assert.match(result.stdout, /1 passed, 0 failed/);
    }));

  it("the built-in audio graph composes with project mode", () =>
    inScratch((dir) => {
      mkdirSync(join(dir, "proj", "src"), { recursive: true });
      writeFileSync(join(dir, "proj", "rho.toml"), '[package]\nname = "rendered"\nversion = "0.1.0"\n\n[dependencies]\nstd = { package = "@play-rho/std", version = "^0.1.0" }\nweb = { package = "@rho-libs/web", version = "^0.1.0" }\n');
      installPackage(join(dir, "proj"), "@play-rho/std", STD_PKG_ROOT);
      installPackage(join(dir, "proj"), "@rho-libs/web", join(STD_PKG_ROOT, "..", "rho-libs", "web"));
      writeFileSync(join(dir, "proj", "src", "main.rho"), PROGRAM);
      const proc = spawnSync(process.execPath, [CLI, "run"], {
        cwd: join(dir, "proj"),
        encoding: "utf8",
      });
      assert.equal(proc.status, 0, proc.stderr);
      assert.deepEqual(proc.stdout.split("\n"), [
        "frames: 4 4",
        "s0: 0.0",
        "s1: 0.08596455305814743",
        "",
      ]);
    }));
});
