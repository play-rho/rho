/**
 * The `#[export(worker)]` runner's own protocol edges, driven DIRECTLY at
 * the runtime package's surface: `rhoGlueWorkerBody` (the seam a non-browser
 * host runs the same worker protocol through — `port` is whatever carries
 * postMessage) answers calls, posts the RhoError facts a main-thread rethrow
 * needs, names a missing load entry and a failed load, and ignores a
 * non-call message; `spawnRhoGlueWorker` refuses a threads module by name
 * BEFORE the embedding check, and names the browser floor on a host without
 * one. The spawn's own failure paths — a worker script that errors at top
 * level, an abnormal death on a worker that is already up — run through the
 * embedding double (spawn-double.mjs), the same install pattern the site's
 * runner suite uses, so the spawn's onerror dispatch executes on this host
 * too. The happy path and the trap rendering ride the generated glue in the
 * cli's web-worker suite; this file pins the machinery's own laws.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { compile } from "@play-rho/compiler";
import { rhoGlueWorkerBody, spawnRhoGlueWorker } from "../dist/index.js";
import { bounded, installWorkerDouble } from "./spawn-double.mjs";

// The fixture glues: tiny real modules in a scratch directory, imported by
// URL exactly as the worker would import the real glue at `import.meta.url`.
const FIXTURE_DIR = mkdtempSync(join(tmpdir(), "rho-runtime-worker-"));
const GOOD_URL = pathToFileURL(join(FIXTURE_DIR, "good-glue.mjs")).href;
const FAILING_URL = pathToFileURL(join(FIXTURE_DIR, "failing-glue.mjs")).href;
const EMPTY_URL = pathToFileURL(join(FIXTURE_DIR, "empty-glue.mjs")).href;
const HANG_URL = pathToFileURL(join(FIXTURE_DIR, "hang-glue.mjs")).href;
writeFileSync(
  join(FIXTURE_DIR, "good-glue.mjs"),
  [
    "export async function loadGood(module, options) {",
    "  void module; void options;",
    "  return {",
    "    echo: (x) => x,",
    "    rise: () => 42,",
    "    later: () => Promise.resolve('async answer'),",
    "    boom: () => {",
    "      const err = new Error('the trap words');",
    "      err.name = 'RhoError';",
    "      err.at = 'src/main.rho:3:7';",
    "      throw err;",
    "    },",
    "    plain: () => {",
    "      throw 'a bare string refusal';",
    "    },",
    "  };",
    "}",
    "",
  ].join("\n"),
);
writeFileSync(
  join(FIXTURE_DIR, "failing-glue.mjs"),
  "export async function loadFailing() { throw new Error('the instance could not come up'); }\n",
);
writeFileSync(join(FIXTURE_DIR, "empty-glue.mjs"), "export const notAFunction = 3;\n");
writeFileSync(
  join(FIXTURE_DIR, "hang-glue.mjs"),
  [
    "export async function loadHang(module, options) {",
    "  void module; void options;",
    "  return {",
    "    echo: (x) => x,",
    "    hang: () => new Promise(() => {}),",
    "  };",
    "}",
    "",
  ].join("\n"),
);
process.on("exit", () => rmSync(FIXTURE_DIR, { recursive: true, force: true }));

/** Run the body against a fixture glue and collect everything it posts. */
async function bodyOver(url, load, module) {
  const posts = [];
  let body;
  let error;
  try {
    body = await rhoGlueWorkerBody({ url, load, module }, { postMessage: (m) => posts.push(m) });
  } catch (err) {
    error = err;
  }
  return { posts, body, error };
}

describe("rhoGlueWorkerBody: the worker protocol's own laws", () => {
  it("a glue module with no load entry posts the fail and throws, naming the entry", async () => {
    const { posts, error } = await bodyOver(EMPTY_URL, "notAFunction", null);
    assert.ok(error instanceof Error);
    assert.match(error.message, /carries no 'notAFunction' load entry/);
    assert.deepEqual(posts, [{ kind: "fail", message: "the glue module carries no 'notAFunction' load entry" }]);
  });

  it("a load that rejects posts the fail naming the cause, and rethrows", async () => {
    const { posts, error } = await bodyOver(FAILING_URL, "loadFailing", null);
    assert.match(error?.message ?? "", /the instance could not come up/);
    assert.deepEqual(posts, [
      { kind: "fail", message: "the worker instance failed to load: the instance could not come up" },
    ]);
  });

  it("a healthy load posts ready once, then answers calls through the module object", async () => {
    const { posts, body, error } = await bodyOver(GOOD_URL, "loadGood", { fake: "module" });
    assert.equal(error, undefined);
    assert.deepEqual(posts, [{ kind: "ready" }]);
    body.dispatch({ kind: "call", id: 1, name: "echo", args: ["by value"] });
    body.dispatch({ kind: "call", id: 2, name: "rise", args: [] });
    body.dispatch({ kind: "call", id: 3, name: "later", args: [] });
    // Let the sync answers and the promise answer settle into posts.
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
    const results = posts.slice(1);
    assert.deepEqual(results[0], { kind: "result", id: 1, ok: true, value: "by value" });
    assert.deepEqual(results[1], { kind: "result", id: 2, ok: true, value: 42 });
    assert.deepEqual(results[2], { kind: "result", id: 3, ok: true, value: "async answer" }, "a Promise result lands once settled");
    assert.equal(results.length, 3);
  });

  it("a call naming no export refuses by name; a non-call message is ignored", async () => {
    const { posts, body } = await bodyOver(GOOD_URL, "loadGood", null);
    body.dispatch({ kind: "call", id: 9, name: "noSuchExport", args: [] });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(posts.slice(1), [
      {
        kind: "result",
        id: 9,
        ok: false,
        error: { name: "Error", message: "the worker instance carries no 'noSuchExport' export" },
      },
    ]);
    // Any other message kind returns silently — no post, no throw.
    body.dispatch({ kind: "init", url: "x" });
    body.dispatch({ whatever: true });
    assert.equal(posts.length, 2);
  });

  it("a RhoError posts the facts a main-thread rethrow needs: the name, the words, the location", async () => {
    const { posts, body } = await bodyOver(GOOD_URL, "loadGood", null);
    body.dispatch({ kind: "call", id: 5, name: "boom", args: [] });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(posts.slice(1), [
      { kind: "result", id: 5, ok: false, error: { name: "RhoError", message: "the trap words", at: "src/main.rho:3:7" } },
    ]);
  });

  it("a throw that is not an Error posts its String spelling under the plain Error name", async () => {
    const { posts, body } = await bodyOver(GOOD_URL, "loadGood", null);
    body.dispatch({ kind: "call", id: 6, name: "plain", args: [] });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(posts.slice(1), [
      { kind: "result", id: 6, ok: false, error: { name: "Error", message: "a bare string refusal" } },
    ]);
  });
});

describe("spawnRhoGlueWorker: the refusals before any worker exists", () => {
  it("a threads module refuses by name first — a worker instance shares no memory pool", () => {
    const out = compile(`#[cfg(threads)]
pub fn workerMain(workerId: i32) -> i32 { 42 * (workerId + 1) }
fn main() -> i32 { 0 }
`, { build: { features: ["threads"] } });
    assert.equal(out.ok, true, `fixture compile failed: ${out.diagnostics.map((d) => d.message).join("; ")}`);
    const module = new WebAssembly.Module(out.wasm);
    // The threads check precedes the embedding check, so the refusal fires
    // even on a host that could never start a worker.
    assert.throws(
      () => spawnRhoGlueWorker("https://example.test/glue.js", { loadName: "loadMod", module }),
      /built with the threads feature \(a shared rho\.memory import\)/,
    );
  });

  it("a host without the module-worker embedding names the browser floor", () => {
    const plain = compile("pub fn one() -> i32 { 1 }");
    assert.equal(plain.ok, true);
    const module = new WebAssembly.Module(plain.wasm);
    if (typeof Worker === "undefined" || typeof Blob === "undefined" || typeof URL?.createObjectURL !== "function") {
      assert.throws(
        () => spawnRhoGlueWorker("https://example.test/glue.js", { loadName: "loadMod", module }),
        /no module-worker embedding/,
      );
    } else {
      // This host CAN spawn (a browser leg pins that); the handle's call
      // and terminate laws ride the cli's web-worker suite.
      assert.ok(true, "this host embeds workers");
    }
  });
});

describe("spawnRhoGlueWorker: the worker script's own failure and the post-ready death", () => {
  it("a script that errors at top level rejects the call promise exactly once, with the runner's named error", async () => {
    const env = installWorkerDouble({ provideSelf: false });
    try {
      const plain = compile("pub fn one() -> i32 { 1 }");
      assert.equal(plain.ok, true);
      const module = new WebAssembly.Module(plain.wasm);
      const handle = spawnRhoGlueWorker(GOOD_URL, { loadName: "loadGood", module });
      const worker = env.spawned[0];
      assert.equal(worker.type, "module", "the runner spawns a module worker");
      assert.match(
        worker.source ?? "",
        /let MOD/,
        "the spawn's script crossed a real Blob, its source captured at the object URL",
      );
      // Two engine errors on the same worker: the boot-time script failure,
      // then a second error event. The rejection must carry the first and
      // stay single.
      worker.boot();
      worker.crash(new Error("a second engine error"));
      const rejections = [];
      const pending = handle.call("echo", []);
      pending.catch((err) => rejections.push(err));
      await bounded(pending.catch(() => {}), 2000, "the failed spawn's call promise");
      assert.equal(rejections.length, 1, "exactly one rejection despite both engine errors");
      assert.equal(rejections[0].message, "spawnRhoGlueWorker: the worker script itself errored");
      handle.terminate();
    } finally {
      env.restore();
    }
  });

  it("a ready worker answers a call through the spawned script — the double runs the real worker source", async () => {
    const env = installWorkerDouble({ provideSelf: true });
    try {
      const plain = compile("pub fn one() -> i32 { 1 }");
      assert.equal(plain.ok, true);
      const module = new WebAssembly.Module(plain.wasm);
      const handle = spawnRhoGlueWorker(GOOD_URL, { loadName: "loadGood", module });
      const worker = env.spawned[0];
      worker.boot();
      assert.equal(await bounded(handle.call("echo", ["warm"])), "warm", "the call round-trips through the real script");
      assert.deepEqual(worker.outbound[0], { kind: "ready" }, "the script's own ready post crossed to the main side");
      assert.deepEqual(
        worker.outbound[1],
        { kind: "result", id: 0, ok: true, value: "warm" },
        "the result crossed back through the worker's postMessage",
      );
      handle.terminate();
    } finally {
      env.restore();
    }
  });

  it("an abnormal death after ready settles the pending call exactly once, naming the death — and a call on the dead worker refuses immediately", async () => {
    const env = installWorkerDouble({ provideSelf: true });
    try {
      const plain = compile("pub fn one() -> i32 { 1 }");
      assert.equal(plain.ok, true);
      const module = new WebAssembly.Module(plain.wasm);
      const handle = spawnRhoGlueWorker(HANG_URL, { loadName: "loadHang", module });
      const worker = env.spawned[0];
      worker.boot();
      assert.equal(await bounded(handle.call("echo", ["warm"])), "warm", "the worker is genuinely up before the death");
      // A call whose answer never comes: the in-flight entry whose fate the
      // death must decide.
      const pending = handle.call("hang", []);
      const rejections = [];
      pending.catch((err) => rejections.push(err));
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
      assert.ok(worker.inbound.some((m) => m.kind === "call" && m.name === "hang"), "the pending call reached the worker");
      // The abnormal death, after ready: the death sweep answers the
      // in-flight entry with the runner's own words for a death — the
      // terminate sweep's family, not the termination's words.
      worker.crash(new Error("the worker thread died abnormally"));
      await bounded(
        assert.rejects(pending, /spawnRhoGlueWorker: the worker died before this call finished/),
        2000,
        "the death rejection",
      );
      // A second engine error on the same worker must not re-settle
      // anything; the entry holds exactly one rejection.
      worker.crash(new Error("a second engine error"));
      // And a call attempted on the dead worker refuses immediately,
      // without reaching a worker that can no longer answer.
      await bounded(
        assert.rejects(handle.call("echo", ["late"]), /spawnRhoGlueWorker: the worker died/),
        2000,
        "the call-after-death refusal",
      );
      // terminate() after the death finds nothing left to settle: the
      // in-flight entry's rejection count stays exactly one.
      handle.terminate();
      for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
      assert.equal(rejections.length, 1, "exactly one rejection for the in-flight call — the death, not the termination");
      assert.equal(rejections[0].message, "spawnRhoGlueWorker: the worker died before this call finished");
    } finally {
      env.restore();
    }
  });
});
