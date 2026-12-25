/**
 * Black-box tests of `rho run`'s built-in host canvas: the `rho_canvas`
 * extern namespace the CLI provides by default (the software canvas
 * web/canvas wraps), overridable through `--extern rho_canvas=<module.mjs>`
 * like any other namespace. Pinned here: the default group runs a drawing
 * program with no flag and its pixel answers are the software canvas's
 * exact recorded values, the override swaps in a deterministic table (a
 * shim that refuses every create answers the dead canvas), a drawing
 * module under `--wasmtime` refuses up front (it links no host functions),
 * and `rho test` binds the same built-in group a `rho run` does. Programs
 * that never draw are untouched: their import section never names
 * `rho_canvas`.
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
    const dir = mkdtempSync(join(tmpdir(), "rho-canvas-"));
  declareWorkspace(dir, ["web"]);
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The web/canvas program every happy-path test runs: exact pixel pins. */
const PROGRAM = [
  'import "web/canvas";',
  "",
  "fn main() -> i32 {",
  "  let c = canvas.open(4, 2);",
  "  c.setFill(255, 0, 0, 255);",
  "  c.fillRect(1, 0, 2, 2);",
  "  let px = canvas.pixelsBuffer(4, 2);",
  "  let _ = c.getPixels(px, 0, 0, 4, 2);",
  '  println("covered: ${px.get(4)} ${px.get(5)} ${px.get(6)} ${px.get(7)}");',
  '  println("cleared: ${px.get(0)} ${px.get(1)} ${px.get(2)} ${px.get(3)}");',
  '  println("sized: ${canvas.pixelsLen(2, 2)} ${c.width()} ${c.height()}");',
  "  0",
  "}",
].join("\n");

describe("rho run: the built-in host canvas", () => {
  it("a web/canvas program runs with no flag: the software canvas answers exactly", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      const result = rho("run", join(dir, "prog.rho"));
      assert.equal(result.status, 0, result.stderr);
      // The software canvas's recorded values: the opaque fill covers
      // exactly, the cleared pixels stay transparent black.
      assert.deepEqual(result.stdout.split("\n"), [
        "covered: 255 0 0 255",
        "cleared: 0 0 0 0",
        "sized: 16 4 2",
        "",
      ]);
    }));

  it("a module that never draws carries no rho_canvas import (the plain run is untouched)", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "plain.rho"), 'fn main() -> i32 {\n  println("plain");\n  0\n}\n');
      const result = rho("run", join(dir, "plain.rho"));
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, "plain\n");
      const built = rho("build", join(dir, "plain.rho"), "-o", join(dir, "plain.wasm"));
      assert.equal(built.status, 0, built.stderr);
      const mod = new WebAssembly.Module(readFileSync(join(dir, "plain.wasm")));
      const names = WebAssembly.Module.imports(mod).map((imp) => `${imp.module}.${imp.name}`);
      assert.ok(!names.some((name) => name.startsWith("rho_canvas.")), `got ${names.join(", ")}`);
    }));

  it("--extern rho_canvas replaces the built-in group wholesale (a refusing shim answers the dead canvas)", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "prog.rho"),
        [
          'import "web/canvas";',
          "",
          "fn main() -> i32 {",
          "  let c = canvas.open(2, 2);",
          '  println("shim open: ${c.isOpen()} ${c.width()}");',
          "  0",
          "}",
        ].join("\n"),
      );
      // The shim refuses every create (handle 0): the dead-canvas law, so
      // the same program that prints true under the built-in group prints
      // the refusal here — the namespace was replaced, not merged.
      writeFileSync(
        join(dir, "shim.mjs"),
        [
          "// The shim's whole law: no surface ever exists.",
          "export function canvasCreateHost(width, height) {",
          "  return 0;",
          "}",
          "export function canvasCloseHost() {",
          "  return 0;",
          "}",
          "export function canvasWidthHost() {",
          "  return 0;",
          "}",
          "export function canvasHeightHost() {",
          "  return 0;",
          "}",
          "export function canvasFillStyleHost() {}",
          "export function canvasStrokeStyleHost() {}",
          "export function canvasStrokeWidthHost() {}",
          "export function canvasFillRectHost() {}",
          "export function canvasStrokeRectHost() {}",
          "export function canvasPutPixelsHost() {",
          "  return 0;",
          "}",
          "export function canvasGetPixelsHost() {",
          "  return 0;",
          "}",
          "",
        ].join("\n"),
      );
      const result = rho("run", join(dir, "prog.rho"), "--extern", `rho_canvas=${join(dir, "shim.mjs")}`);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.stdout.split("\n"), ["shim open: false 0", ""]);
    }));

  it("a rho_canvas extern the built-in group does not cover is the named shortfall", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "scene.rho"),
        'extern "rho_canvas" fn sceneCreate(w: i32, h: i32) -> i32;\nfn main() -> i32 {\n  sceneCreate(2, 2)\n}\n',
      );
      const result = rho("run", join(dir, "scene.rho"));
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /needs host imports \(rho_canvas\.sceneCreate\) — 'rho run' provides only its WASI shims, the built-in rho_clock clock, the built-in rho_canvas canvas, the built-in rho_webaudio audio graph, the built-in rho_serial replay ports, the built-in rho_webcodecs webcodecs frames and encoders, the built-in rho_webgl replay contexts, the built-in rho_webgpu WebGPU devices, the built-in rho_midi replay devices, the built-in rho_env program environment, the built-in rho_process surface \(exit, the cancellation poll\) and the instrumented build's no-op rho_debug step hook; supply these with --extern/,
      );
      assert.equal(result.stdout, "");
    }));

  it("--wasmtime refuses a canvas-reading module up front, naming the pairs", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      const result = rho("run", join(dir, "prog.rho"), "--wasmtime");
      assert.equal(result.status, 1);
      assert.match(
        result.stderr,
        /imports the host canvas \(rho_canvas\.canvas\.canvasCreateHost[,)]/,
      );
      assert.match(result.stderr, /wasmtime runs plain WASI commands and cannot link host functions/);
      // No wasmtime required on PATH: the refusal precedes any spawn.
    }));

  it("rho test binds the built-in canvas like rho run: a drawing test file runs green", () =>
    inScratch((dir) => {
      writeFileSync(
        join(dir, "canvas.test.rho"),
        [
          'import "web/canvas";',
          "",
          "fn main() -> i32 {",
          "  let c = canvas.open(2, 1);",
          "  c.setFill(0, 255, 0, 255);",
          "  c.fillRect(0, 0, 1, 1);",
          "  let px = canvas.pixelsBuffer(2, 1);",
          "  let _ = c.getPixels(px, 0, 0, 2, 1);",
          '  println("green: ${px.get(2)}");',
          "  0",
          "}",
        ].join("\n"),
      );
      const result = rho("test", join(dir, "canvas.test.rho"));
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /✔ /);
      assert.match(result.stdout, /1 passed, 0 failed/);
    }));

  it("the built-in canvas composes with project mode", () =>
    inScratch((dir) => {
      writeFileSync(join(dir, "prog.rho"), PROGRAM);
      mkdirSync(join(dir, "proj", "src"), { recursive: true });
      writeFileSync(join(dir, "proj", "rho.toml"), '[package]\nname = "drawn"\nversion = "0.1.0"\n\n[dependencies]\nstd = { package = "@play-rho/std", version = "^0.1.0" }\nweb = { package = "@rho-libs/web", version = "^0.1.0" }\n');
      installPackage(join(dir, "proj"), "@play-rho/std", STD_PKG_ROOT);
      installPackage(join(dir, "proj"), "@rho-libs/web", join(STD_PKG_ROOT, "..", "rho-libs", "web"));
      writeFileSync(join(dir, "proj", "src", "main.rho"), PROGRAM);
      const proc = spawnSync(process.execPath, [CLI, "run"], {
        cwd: join(dir, "proj"),
        encoding: "utf8",
      });
      assert.equal(proc.status, 0, proc.stderr);
      assert.match(proc.stdout, /covered: 255 0 0 255/);
    }));
});
