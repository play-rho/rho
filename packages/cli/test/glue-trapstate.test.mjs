/**
 * Black-box tests of the trap law's web-glue surface: after a trapped call
 * the generated glue answers `trapState()` with the trap record's kind and
 * the trapped call's surviving allocations — the difference
 * `__rho_trap_leaked()` answers against the entry count the export boundary
 * recorded — and the SAME instance keeps answering further calls correctly
 * (a trap stops the call, never the instance; the record itself stays
 * pending across those clean calls, write-on-trap). The declarations carry
 * the member with its law, like `reset()`'s and `liveObjects()`'s.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { rhoTsPrefix } from "@play-rho/compiler";
import { SCRATCH_ROOT } from "./scratch-root.mjs";

const CLI = new URL("../dist/cli.js", import.meta.url).pathname;

/** Run the CLI from a working directory (project mode finds rho.toml there). */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  // The scratch lives INSIDE the workspace: the generated glue imports its
  // machinery from `@play-rho/runtime`, and Node resolves that bare
  // specifier by walking `node_modules` upward from the importing file —
  // a walk that starts under the system temp dir leaves the repo and never
  // finds the workspace link (scratch-root.mjs spells the law).
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-glue-trapstate-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SOURCE = `pub fn grow(n: i32) -> i32 {
  let mut b: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    b.push(i);
    i = i + 1;
  }
  0
}
pub fn probe(n: i32) -> i32 {
  let mut b: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    b.push(i * 2);
    i = i + 1;
  }
  let mut s = 0;
  for v in b {
    s = s + v;
  }
  s
}
fn main() -> i32 { 0 }`;

/** Build `source` as a fixed-memory project, then load the generated glue. */
async function load(dir) {
  const toml = `[package]\nname = "trapglue"\nversion = "0.1.0"\n\n[build]\nfixed-memory = true\n`;
  writeFileSync(join(dir, "rho.toml"), toml);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "main.rho"), SOURCE);
  const build = rhoIn(dir, "build", "-o", "out.wasm", "--web");
  assert.equal(build.status, 0, `build failed: ${build.stderr}`);
  const glue = await import(pathToFileURL(join(dir, "out.js")));
  const m = await glue[`load${rhoTsPrefix("out")}`](readFileSync(join(dir, "out.wasm")));
  return { m, dts: readFileSync(join(dir, "out.d.ts"), "utf8") };
}

describe("the trap law in the web glue", () => {
  it("trapState() answers the kind and the leaked difference, and the instance continues", async () =>
    inScratch(async (dir) => {
      const { m } = await load(dir);
      // A fresh module: no trap pending, no leak reported.
      assert.deepEqual(m.trapState(), { kind: 0, leaked: 0 });
      // The trap stops the call; the JS error carries it out of the glue.
      assert.throws(() => m.grow(100000000), WebAssembly.RuntimeError);
      const state = m.trapState();
      assert.equal(state.kind, 2, "the trap record names the out of memory");
      assert.ok(state.leaked >= 1, `the trapped call's survivors are counted (${state.leaked})`);
      assert.equal(state.leaked, m.liveObjects(), "the leaked count is the whole live set (the entry was an empty heap)");
      // Continued use of the SAME instance: exact outputs, and the clean
      // call clears the pending record (a trap stops the call, never the
      // instance — nothing stale reports as pending).
      assert.equal(m.probe(5), 20);
      assert.equal(m.liveObjects(), state.leaked, "the follow-up call leaked nothing");
      // The record stays pending across clean calls (write-on-trap; a fresh
      // main run clears it), so the pair is read right after the trap.
      assert.equal(m.trapState().kind, 2);
      assert.equal(m.trapState().leaked, 0, "the clean call's own difference is zero");
    }));

  it("a second trapped call reports only its own allocations", async () =>
    inScratch(async (dir) => {
      const { m } = await load(dir);
      assert.throws(() => m.grow(100000000), WebAssembly.RuntimeError);
      const first = m.trapState();
      assert.throws(() => m.grow(100000000), WebAssembly.RuntimeError);
      const second = m.trapState();
      assert.equal(second.kind, 2);
      // The second call's entry recorded the first trap's survivors, so its
      // leaked count is its own difference — not the running total.
      assert.equal(second.leaked, m.liveObjects() - first.leaked);
      assert.ok(second.leaked < m.liveObjects(), "the total still includes the first trap's survivors");
    }));

  it("the declarations carry trapState() with its law", async () =>
    inScratch(async (dir) => {
      const { dts } = await load(dir);
      assert.ok(dts.includes("trapState(): { kind: number; leaked: number };"), "the d.ts declares trapState()");
      assert.ok(dts.includes("stateful kernel is re-instantiated"), "the d.ts states the re-instantiate rule");
    }));
});
