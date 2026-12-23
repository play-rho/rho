/**
 * The `#[export(worker)]` runner's own protocol edges, driven DIRECTLY at
 * the runtime package's surface: `rhoGlueWorkerBody` (the seam a non-browser
 * host runs the same worker protocol through — `port` is whatever carries
 * postMessage) answers calls, posts the RhoError facts a main-thread rethrow
 * needs, names a missing load entry and a failed load, and ignores a
 * non-call message; `spawnRhoGlueWorker` refuses a threads module by name
 * BEFORE the embedding check, and names the browser floor on a host without
 * one. The happy path and the trap rendering ride the generated glue in the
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

// The fixture glues: tiny real modules in a scratch directory, imported by
// URL exactly as the worker would import the real glue at `import.meta.url`.
const FIXTURE_DIR = mkdtempSync(join(tmpdir(), "rho-runtime-worker-"));
const GOOD_URL = pathToFileURL(join(FIXTURE_DIR, "good-glue.mjs")).href;
const FAILING_URL = pathToFileURL(join(FIXTURE_DIR, "failing-glue.mjs")).href;
const EMPTY_URL = pathToFileURL(join(FIXTURE_DIR, "empty-glue.mjs")).href;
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
