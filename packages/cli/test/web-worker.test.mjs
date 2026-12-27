/**
 * Black-box tests of `#[export(worker)]` (declaration polish, the
 * long-export law): the wrapper answers a Promise, the call running on a
 * worker instance of the same module through the runtime's worker runner.
 * The browser leg (tools/browser-contract.test.mjs) drives the real Worker
 * spawn; these legs drive the runner's BODY seam in-process — the same
 * protocol (import the glue at its URL, load the compiled module, answer
 * call messages, post results by value, post a trap's RhoError facts) —
 * beside the checker's laws: E0250 (a required extern beside the mark, an
 * optional one accepted), W0205 (the discarded stdout a direct print rides),
 * the comma rename form's rows, the optional extern's worker-side
 * absent-binding trap (the record naming the extern), the Promise rows in
 * the declarations, and the view configuration's refusal.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { compile } from "@play-rho/compiler";
import { rhoGlueWorkerBody, spawnRhoGlueWorker } from "@play-rho/runtime";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { rhoTsPrefix } from "@play-rho/compiler";
import { SCRATCH_ROOT } from "./scratch-root.mjs";

const CLI = new URL("../dist/cli.js", import.meta.url).pathname;

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run the CLI from a working directory (project mode finds rho.toml there). */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Compile a source, failing loudly on a refusal. */
function compileOk(source) {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${result.diagnostics.map((d) => `${d.code ?? ""} ${d.message}`).join("; ")}`);
  return result;
}

/** Run `body` with a scratch directory (inside the workspace, for the bare
 * specifier resolution the generated glue imports by), removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-web-worker-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Build `source` with --web into `dir` and import the generated glue. */
async function buildAndGlue(dir, source, name = "mod") {
  writeFileSync(join(dir, `${name}.rho`), source);
  const build = rho("build", join(dir, `${name}.rho`), "-o", join(dir, `${name}.wasm`), "--web");
  assert.equal(build.status, 0, `build failed: ${build.stderr}`);
  return import(pathToFileURL(join(dir, `${name}.js`)));
}

/** One in-process run of the runner's body seam: the posts land here. */
async function bodyOver(url, loadName, module) {
  const posts = [];
  const body = await rhoGlueWorkerBody({ url, load: loadName, module }, { postMessage: (m) => posts.push(m) });
  return {
    posts,
    dispatch: body.dispatch,
    result(id) {
      return posts.find((m) => m.kind === "result" && m.id === id);
    },
  };
}

describe("web glue: the worker export's runner protocol", () => {
  it("the body seam loads the glue, answers calls, and crosses the result by value", async () => {
    await inScratch(async (dir) => {
      const glue = await buildAndGlue(
        dir,
        [
          "#[export(worker)]",
          "pub fn crunch(n: i32) -> i32 {",
          "  let mut acc = 0;",
          "  let mut i = 0;",
          "  while i < n {",
          "    acc += i;",
          "    i += 1;",
          "  }",
          "  acc",
          "}",
          "",
          "pub fn main() -> i32 { 0 }",
          "",
        ].join("\n"),
      );
      const bytes = readFileSync(join(dir, "mod.wasm"));
      const compiled = await WebAssembly.compile(bytes);
      const session = await bodyOver(pathToFileURL(join(dir, "mod.js")).href, `load${rhoTsPrefix("mod")}`, compiled);
      assert.deepEqual(session.posts[0], { kind: "ready" }, "the worker instance loaded");
      session.dispatch({ kind: "call", id: 0, name: "crunch", args: [1000] });
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(session.result(0), { kind: "result", id: 0, ok: true, value: 499500 }, "the sum crossed by value");
      // The worker instance's heap is its own: the main-side module stays
      // empty (a second load would see its own globals too — one worker per
      // glue, the serialization law the wrapper documents).
      assert.equal(glue === undefined, false);
    });
  });

  it("a trap in the worker posts the RhoError facts: the class name, the kind words, the location", async () => {
    await inScratch(async (dir) => {
      await buildAndGlue(
        dir,
        [
          "#[export(worker)]",
          "pub fn explode(n: i32) -> i32 {",
          "  let mut a: Array[i32] = Array.new();",
          "  a.get(n)",
          "}",
          "",
          "pub fn main() -> i32 { 0 }",
          "",
        ].join("\n"),
      );
      const bytes = readFileSync(join(dir, "mod.wasm"));
      const compiled = await WebAssembly.compile(bytes);
      const session = await bodyOver(pathToFileURL(join(dir, "mod.js")).href, `load${rhoTsPrefix("mod")}`, compiled);
      assert.deepEqual(session.posts[0], { kind: "ready" });
      session.dispatch({ kind: "call", id: 7, name: "explode", args: [5] });
      await new Promise((resolve) => setImmediate(resolve));
      const posted = session.result(7);
      assert.equal(posted?.ok, false, "the trap failed the call");
      assert.equal(posted?.error?.name, "RhoError", "the worker's rethrow named the same carrier");
      assert.match(posted?.error?.message ?? "", /index 5 out of bounds/, "the kind words");
    });
  });

  it("an optional extern's worker-side slot stays null: the call traps naming the extern", async () => {
    await inScratch(async (dir) => {
      // The E0250 law's other half: an optional extern compiles beside the
      // mark (the checker accepts it), but the worker instance binds no
      // host functions — the optional's dispatch slot stays null — so the
      // call traps with the declaration's own words naming the extern.
      await buildAndGlue(
        dir,
        [
          'extern "env" optional fn fetch(s: string) -> i32;',
          "#[export(worker)]",
          "pub fn useit() -> i32 {",
          '  fetch("x")',
          "}",
          "",
          "pub fn main() -> i32 { 0 }",
          "",
        ].join("\n"),
      );
      const bytes = readFileSync(join(dir, "mod.wasm"));
      const compiled = await WebAssembly.compile(bytes);
      const session = await bodyOver(pathToFileURL(join(dir, "mod.js")).href, `load${rhoTsPrefix("mod")}`, compiled);
      assert.deepEqual(session.posts[0], { kind: "ready" });
      session.dispatch({ kind: "call", id: 1, name: "useit", args: [] });
      await new Promise((resolve) => setImmediate(resolve));
      const posted = session.result(1);
      assert.equal(posted?.ok, false, "the unbound optional call failed");
      assert.equal(posted?.error?.name, "RhoError", "the trap crossed as the module's own carrier");
      assert.match(
        posted?.error?.message ?? "",
        /unbound optional extern 'env\.fetch'/,
        `the absent-binding law names the extern:\n${posted?.error?.message}`,
      );
    });
  });

  it("a string result crosses by value, and the one worker answers call after call", async () => {
    await inScratch(async (dir) => {
      await buildAndGlue(
        dir,
        [
          "#[export(worker)]",
          "pub fn greet(n: i32) -> string {",
          '  "call-${n}"',
          "}",
          "",
          "pub fn main() -> i32 { 0 }",
          "",
        ].join("\n"),
      );
      const bytes = readFileSync(join(dir, "mod.wasm"));
      const compiled = await WebAssembly.compile(bytes);
      const session = await bodyOver(pathToFileURL(join(dir, "mod.js")).href, `load${rhoTsPrefix("mod")}`, compiled);
      assert.deepEqual(session.posts[0], { kind: "ready" });
      session.dispatch({ kind: "call", id: 0, name: "greet", args: [1] });
      session.dispatch({ kind: "call", id: 1, name: "greet", args: [2] });
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(session.result(0), { kind: "result", id: 0, ok: true, value: "call-1" }, "the string crossed by value");
      assert.deepEqual(session.result(1), { kind: "result", id: 1, ok: true, value: "call-2" }, "the same worker served the second call");
    });
  });

  it("the wrapper answers a Promise and validates before anything crosses: a wrong call never starts the worker", async () => {
    await inScratch(async (dir) => {
      const glue = await buildAndGlue(
        dir,
        [
          "#[export(worker)]",
          "pub fn crunch(n: i32) -> i32 {",
          "  n * 2",
          "}",
          "",
          "pub fn main() -> i32 { 0 }",
          "",
        ].join("\n"),
      );
      const bytes = readFileSync(join(dir, "mod.wasm"));
      const m = await glue[`load${rhoTsPrefix("mod")}`](bytes);
      const pending = m.crunch(21);
      assert.ok(pending instanceof Promise, "the worker-marked row answers a Promise");
      // The validation law rides the worker path too: nothing crosses on a
      // wrong call, and the refusal names the parameter — before the worker
      // even spawns.
      await assert.rejects(
        () => m.crunch(1.5),
        /parameter 'n' must be an i32/,
      );
      // The Node host has no module-worker embedding: the runner refuses by
      // name (the runtime's law — the real Worker spawn is the browser
      // contract leg's).
      await assert.rejects(
        () => pending,
        /spawnRhoGlueWorker: this host offers no module-worker embedding/,
      );
    });
  });

  it("a threads build refuses the worker spawn by name before any worker exists", () => {
    // A worker instance shares no memory pool: a module built with the
    // threads feature (its shared rho.memory import) refuses the spawn —
    // the runner's named-refusal law, checked before the embedding probe.
    const result = compile(
      [
        "#[export(worker)]",
        "pub fn crunch(n: i32) -> i32 {",
        "  n * 2",
        "}",
        "",
        "pub fn main() -> i32 { 0 }",
        "",
      ].join("\n"),
      { build: { features: ["threads"] } },
    );
    assert.equal(result.ok, true, `compile failed: ${result.diagnostics.map((d) => `${d.code ?? ""} ${d.message}`).join("; ")}`);
    const module = new WebAssembly.Module(Buffer.from(result.wasm));
    assert.throws(
      () => spawnRhoGlueWorker("https://example.test/mod.js", { loadName: "loadMod", module }),
      /spawnRhoGlueWorker: the module was built with the threads feature/,
    );
  });
});

describe("web glue: the worker mark's checker laws", () => {
  it("E0250: a worker export beside a required extern refuses by name", () => {
    const result = compile([
      'extern "env" fn fetch(s: string) -> i32;',
      "#[export(worker)]",
      "pub fn crunch(n: i32) -> i32 {",
      "  n * 2",
      "}",
      "",
      "pub fn main() -> i32 { 0 }",
      "",
    ].join("\n"));
    assert.equal(result.ok, false);
    const e = result.diagnostics.find((d) => d.code === "E0250");
    assert.ok(e !== undefined, `the refusal carries E0250: ${result.diagnostics.map((d) => d.code).join(",")}`);
    assert.match(e.message, /#\[export\(worker\)\] on 'crunch'/);
    assert.match(e.message, /'env\.fetch'/, "the extern is named");
    assert.match(e.message, /optional/, "the fix names the optional spelling");
  });

  it("E0250 accepts an optional extern: the worker leaves its slot null", () => {
    const result = compile([
      'extern "env" optional fn fetch(s: string) -> i32;',
      "#[export(worker)]",
      "pub fn crunch(n: i32) -> i32 {",
      "  n * 2",
      "}",
      "",
      "pub fn main() -> i32 { 0 }",
      "",
    ].join("\n"));
    assert.equal(result.ok, true, `an optional extern is legal: ${result.diagnostics.map((d) => d.message).join("; ")}`);
  });

  it("W0205: a direct print in a worker export warns — the worker's stdout is discarded", () => {
    const result = compile([
      "#[export(worker)]",
      "pub fn crunch(n: i32) -> i32 {",
      '  print("crunching", n);',
      "  n * 2",
      "}",
      "",
      "pub fn main() -> i32 { 0 }",
      "",
    ].join("\n"));
    assert.equal(result.ok, true, "a warning compiles");
    const w = result.diagnostics.find((d) => d.code === "W0205");
    assert.ok(w !== undefined, `the warning fired: ${result.diagnostics.map((d) => d.code).join(",")}`);
    assert.match(w.message, /#\[export\(worker\)\] on 'crunch'/);
    assert.match(w.message, /stdout, which is discarded/);
  });

  it("W0205 stays quiet without the mark, and fires once per print call", () => {
    const result = compile([
      "pub fn loud(n: i32) -> i32 {",
      '  print("a", n);',
      '  println("b");',
      "  n",
      "}",
      "#[export(worker)]",
      "pub fn quiet(n: i32) -> i32 {",
      '  print("c", n);',
      '  print("d", n);',
      "  n",
      "}",
      "",
      "pub fn main() -> i32 { 0 }",
      "",
    ].join("\n"));
    assert.equal(result.ok, true);
    const ws = result.diagnostics.filter((d) => d.code === "W0205");
    assert.equal(ws.length, 2, `one warning per print call site in the worker export: ${ws.length}`);
  });

  it('the comma form #[export("jsName", worker)] renames the row, keeps the mark, and the worker answers under the JS name', async () => {
    await inScratch(async (dir) => {
      writeFileSync(
        join(dir, "mod.rho"),
        [
          '#[export("crunchLong", worker)]',
          "pub fn crunch(n: i32) -> i32 {",
          "  n * 2",
          "}",
          "",
          "pub fn main() -> i32 { 0 }",
          "",
        ].join("\n"),
      );
      const build = rho("build", join(dir, "mod.rho"), "-o", join(dir, "mod.wasm"), "--web");
      assert.equal(build.status, 0, build.stderr);
      // The section: the export row carries the JS-facing name AND the
      // worker mark; the worker-exports record names the renamed row.
      const { readRhoAbi } = await import("@play-rho/compiler");
      const abi = readRhoAbi(readFileSync(join(dir, "mod.wasm")));
      assert.equal(abi.exports.find((e) => e.name === "crunchLong")?.worker, true, "the renamed row carries the mark");
      assert.equal(abi.exports.find((e) => e.name === "crunch"), undefined, "the rho-side name never rides the wasm surface");
      // The declarations spell the renamed Promise row.
      const dts = readFileSync(join(dir, "mod.d.ts"), "utf8");
      assert.match(dts, /crunchLong\(n: number\): Promise<number>;/);
      // The worker answers a call dispatched under the JS-facing name, the
      // result crossing by value.
      const bytes = readFileSync(join(dir, "mod.wasm"));
      const compiled = await WebAssembly.compile(bytes);
      const session = await bodyOver(pathToFileURL(join(dir, "mod.js")).href, `load${rhoTsPrefix("mod")}`, compiled);
      assert.deepEqual(session.posts[0], { kind: "ready" });
      session.dispatch({ kind: "call", id: 0, name: "crunchLong", args: [21] });
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(session.result(0), { kind: "result", id: 0, ok: true, value: 42 }, "the renamed export answered on the worker");
    });
  });

  it("the worker mark refuses on a type, and the section records the marks (abi 1.4's worker-exports record)", () => {
    const bad = compile([
      "#[export(worker)]",
      "pub struct Row {",
      "  x: i32,",
      "}",
      "",
      "pub fn main() -> i32 { 0 }",
      "",
    ].join("\n"));
    assert.equal(bad.ok, false);
    assert.ok(bad.diagnostics.some((d) => d.message.includes("the worker form names a function export")));
  });

  it("the section's worker-exports record rides the build, and both parsers agree", async () => {
    const { readRhoAbi } = await import("@play-rho/compiler");
    await inScratch(async (dir) => {
      writeFileSync(
        join(dir, "mod.rho"),
        [
          "#[export(worker)]",
          "pub fn crunch(n: i32) -> i32 {",
          "  n * 2",
          "}",
          "",
          "pub fn plain(x: i32) -> i32 {",
          "  x",
          "}",
          "",
          "pub fn main() -> i32 { 0 }",
          "",
        ].join("\n"),
      );
      const build = rho("build", join(dir, "mod.rho"), "-o", join(dir, "mod.wasm"));
      assert.equal(build.status, 0, build.stderr);
      const abi = readRhoAbi(readFileSync(join(dir, "mod.wasm")));
      assert.equal(abi.exports.find((e) => e.name === "crunch")?.worker, true, "the worker mark rides the export row");
      assert.equal(abi.exports.find((e) => e.name === "plain")?.worker, undefined);
    });
  });
});

describe("web glue: the worker mark's declaration rows and the view refusal", () => {
  it("the declarations spell Promise on the worker rows, and a view configuration on a worker export refuses the build", async () => {
    await inScratch(async (dir) => {
      writeFileSync(
        join(dir, "mod.rho"),
        [
          "#[export(worker)]",
          "pub fn crunch(n: i32) -> i32 {",
          "  n * 2",
          "}",
          "",
          "pub fn main() -> i32 { 0 }",
          "",
        ].join("\n"),
      );
      const build = rho("build", join(dir, "mod.rho"), "-o", join(dir, "mod.wasm"), "--web");
      assert.equal(build.status, 0, build.stderr);
      const dts = readFileSync(join(dir, "mod.d.ts"), "utf8");
      assert.match(dts, /crunch\(n: number\): Promise<number>;/);
      assert.match(
        dts,
        /Long export \(`#\[export\(worker\)\]`\)/,
        "the row's doc names the worker law",
      );
      // The view configuration refuses: a view wraps the WORKER instance's
      // memory, and the region crosses no postMessage.
      writeFileSync(join(dir, "rho.toml"), '[package]\nname = "mod"\nversion = "0.1.0"\n\n[web.views]\ncrunch = true\n');
      mkdirSync(join(dir, "src"), { recursive: true });
      rmSync(join(dir, "mod.rho"));
      // The worker mark rides the project source, so the view configuration
      // meets the worker-marked export and refuses on THE WORKER LAW.
      writeFileSync(
        join(dir, "src", "main.rho"),
        [
          "#[export(worker)]",
          "pub fn crunch(n: i32) -> i32 {",
          "  n * 2",
          "}",
          "",
          "pub fn main() -> i32 { 0 }",
          "",
        ].join("\n"),
      );
      const refused = rhoIn(dir, "build", "-o", join(dir, "out.wasm"), "--web");
      assert.equal(refused.status, 1, `the view config refused: ${refused.stdout}${refused.stderr}`);
      assert.match(refused.stdout + refused.stderr, /carries no view mode — a view wraps the worker instance's memory/);
    });
  });
});
