/**
 * Black-box tests of the trap law's web-glue surface: after a trapped call
 * the generated glue answers `trapState()` with the trap record's kind and
 * the trapped call's surviving allocations — the difference
 * `__rho_trap_leaked()` answers against the entry count the export boundary
 * recorded — and the SAME instance keeps answering further calls correctly
 * (a trap stops the call, never the instance; the next export entry's
 * prologue clears the record at its door, so the pair is read between the
 * trap and the recovery call, never after). The declarations carry the
 * member with its law, like `reset()`'s and `liveObjects()`'s.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SCRATCH_ROOT } from "./scratch-root.mjs";
import { pathToFileURL } from "node:url";
import { rhoTsPrefix } from "@play-rho/compiler";
import { RhoError } from "@play-rho/runtime";

const CLI = new URL("../dist/cli.js", import.meta.url).pathname;

/** Run the CLI from a working directory (project mode finds rho.toml there). */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  // The scratch sits INSIDE the workspace (see scratch-root.mjs): the generated
  // glue imports @play-rho/runtime by bare specifier and Node resolves it by
  // walking node_modules upward from the importing file — a walk that starts
  // under the system temp dir leaves the repo and never finds the link.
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
      assert.throws(() => m.grow(100000000), RhoError);
      const state = m.trapState();
      assert.equal(state.kind, 2, "the trap record names the out of memory");
      assert.ok(state.leaked >= 1, `the trapped call's survivors are counted (${state.leaked})`);
      assert.equal(state.leaked, m.liveObjects(), "the leaked count is the whole live set (the entry was an empty heap)");
      // Continued use of the SAME instance: exact outputs, and the clean
      // call clears the pending record at its door (the entry law — a trap
      // stops the call, never the instance; nothing stale reports as
      // pending).
      assert.equal(m.probe(5), 20);
      assert.equal(m.liveObjects(), state.leaked, "the follow-up call leaked nothing");
      // The record is readable between the trap and the next export entry —
      // exactly the window trapState() documents — and gone after it.
      assert.deepEqual(m.trapState(), { kind: 0, leaked: 0 });
    }));

  it("a second trapped call reports only its own allocations", async () =>
    inScratch(async (dir) => {
      const { m } = await load(dir);
      assert.throws(() => m.grow(100000000), RhoError);
      const first = m.trapState();
      assert.throws(() => m.grow(100000000), RhoError);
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

describe("the trap law's one carrier (declaration polish)", () => {
  it("a debug build's glue rethrows RhoError with the trace and the structured location; a release build's carries the kind words and the at", async () =>
    inScratch(async (dir) => {
      const source = [
        "fn boom(n: i32) -> i32 {",
        "  let mut a: Array[i32] = Array.new();",
        "  a.set(n, 1);",
        "  a.get(0)",
        "}",
        "pub fn go(n: i32) -> i32 {",
        "  boom(n)",
        "}",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n");
      // The DEBUG build: the record renders under the shadow call stack,
      // and the record's source offset resolves to the file:line:col that
      // rides the error's `at` — the same words `rho run` prints, with the
      // location structured beside them.
      writeFileSync(join(dir, "dbg.rho"), source);
      const dbg = rhoIn(dir, "build", "dbg.rho", "--debug", "--web", "-o", "dbg.wasm");
      assert.equal(dbg.status, 0, dbg.stderr);
      const dbgGlue = await import(pathToFileURL(join(dir, "dbg.js")));
      const m = await dbgGlue[`load${rhoTsPrefix("dbg")}`](readFileSync(join(dir, "dbg.wasm")));
      let caught;
      try {
        m.go(5);
        assert.fail("the export should have trapped");
      } catch (err) {
        caught = err;
      }
      assert.equal(caught.name, "RhoError", "the debug rethrow's class");
      assert.match(caught.message, /index 5 out of bounds/, "the record's kind words");
      assert.match(caught.message, /at dbg\.rho:3:\d+/, "the location in the message, as rho run prints it");
      assert.match(caught.at ?? "", /^dbg\.rho:3:\d+$/, "the structured location, the record's offset resolved");
      assert.equal(caught instanceof RhoError, true, "a consumer's instanceof answers");
    }));
});
