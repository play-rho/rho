/**
 * The real-hardware drivers' Node-side pin — the fast leg that needs no
 * browser. Each driver compiles through the real pipeline and its replay
 * oracle (the same driver the browser legs run against real hardware)
 * answers its recorded line list byte for byte, leak-free. The WebGPU
 * driver's pin here is the oracle half of the browser suite's laws leg:
 * the recorded pins minus the replay-only mismatch laws, plus the
 * write-map refusal both engines share; the browser leg holds the real
 * adapter to the same list. This file pins the oracle, so a driver drift
 * shows here first, without a browser in the loop.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  instantiateRho,
  parseWebgpuTranscript,
  rhoWebgpuGroupFor,
  replayDeviceMakerForWebgpu,
} from "../../compiler/dist/src/index.js";
import { repoDependencyTable } from "../../../tools/package-catalog.mjs";
import { resolverTarget } from "../../../tools/import-resolver.mjs";
import { WEBGPU_DRIVER } from "./webgpu-driver.mjs";

const HERE = dirname(fileURLToPath(new URL(import.meta.url)));
const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const FIXTURES = join(REPO, "packages", "std", "tests", "fixtures");

/** Compile a rho source through the real pipeline (the repo's packages as its dependencies). */
function compileOk(source, path) {
  const project = compileProject(source, {
    path,
    scopes: [{ dir: dirname(path), dependencies: repoDependencyTable() }],
    resolve: (candidate, importingFile) => {
      try {
        return readFileSync(resolverTarget(candidate, importingFile), "utf8");
      } catch {
        return null;
      }
    },
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.equal(project.result.rcVerify?.ok, true, "RC balance verification failed");
  return project.result.wasm;
}

describe("real-hardware drivers' replay oracles (Node)", () => {
  it("the webgpu driver replays the recorded farm byte for byte, leak-free, and exports the write-mapped circuit", async () => {
    const wasm = compileOk(WEBGPU_DRIVER, join(HERE, "webgpu-driver.rho"));
    // The write-mapped half's circuit rides as an export beside main.
    const exports = WebAssembly.Module.exports(await WebAssembly.compile(wasm)).map((e) => e.name);
    assert.ok(exports.includes("wmRead"), "the driver must export the write-mapped read");
    const transcripts = readdirSync(join(FIXTURES, "webgpu"))
      .filter((name) => name.endsWith(".json"))
      .map((name) => {
        const parsed = parseWebgpuTranscript(readFileSync(join(FIXTURES, "webgpu", name), "utf8"));
        assert.equal(parsed.ok, true, `fixture ${name} must parse`);
        return parsed.transcript;
      });
    const binding = rhoWebgpuGroupFor(wasm, replayDeviceMakerForWebgpu(transcripts));
    assert.ok(binding !== undefined, "the driver declares the rho_webgpu imports");
    const stdout = { text: "" };
    const instance = await instantiateRho(
      wasm.slice(),
      (chunk, fd) => {
        if (fd === 1) stdout.text += chunk;
      },
      undefined,
      { imports: binding.imports },
    );
    binding.attach(instance);
    instance.exports.main();
    assert.equal(instance.exports.__rho_live_objects(), 0, "the oracle run must end leak-free");
    assert.deepEqual(stdout.text.split("\n"), [
      "absent no such adapter at 0",
      "facts vendor rho-replay arch recorded device rho-replay-gpu-1 desc the recorded adapter — no GPU behind it",
      "limits 268435456 134217728 65535",
      "features true true",
      "busy device exists already at 0",
      "re-begin invalid state at 8",
      "nopipeline invalid state at 8",
      "bigdispatch invalid argument at 9",
      "finish-open invalid state at 10",
      "re-end invalid state at 11",
      "re-map invalid state at 14",
      "mapusage invalid argument at 14",
      "read 32 squares 1 4 9 16 25 36 49 64",
      "clip invalid argument at 14",
      "range-unmapped invalid state at 14",
      "re-unmap invalid state at 14",
      "mapwrite invalid argument at 14",
      "bigbuf invalid argument at 14",
      "zerobuf invalid argument at 14",
      "badusage invalid argument at 14",
      "writeleave invalid argument at 14",
      "resubmit handle not live at 14",
      "destroyed",
      "use-after-destroy handle not live at 14",
      "re-destroy handle not live at 14",
      "closed",
      "isLive false",
      "re-close handle not live at 14",
      "after-close handle not live at 14",
      "extent invalid argument at 5",
      "align invalid argument at 5",
      "bpr invalid argument at 5",
      "rpi invalid argument at 5",
      "offset invalid argument at 5",
      "copy read 552 first 3 5 11 255 last 206 68 132 255 pad 0",
      "copy closed",
      "reopen read 32 squares 1 4 9 16 25 36 49 64",
      "",
    ]);
  });
});
