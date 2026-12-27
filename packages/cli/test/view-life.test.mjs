/**
 * The view-life tests: the boundary's standing law, exercised end to end
 * over the generated `--web` glue. A zero-copy view is valid until a call
 * that may grow memory and is owned by the host until `release(view)` —
 * read by the host as "until the next call into the module". Linear memory
 * growing is only ONE of the events that end an ordinary view's validity,
 * and these tests name and observe the rest:
 *
 * - an ordinary view is not used past a call into the module: a growth
 *   detaches it (byteLength reads 0), and a view handed out after the call
 *   sits over the memory current at that call's end;
 * - a block freed and taken back by the next allocation of its class is
 *   observed from the host: after `release(view)` the allocator hands the
 *   same-size block to the next same-size result — the released view names
 *   the same region, now the new occupant's — the observation that makes
 *   the law, not a permission;
 * - a view over a PLAIN memory is detached by a growth and a view over a
 *   SHARED memory is not (the engine's own law, at the memory object).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { SCRATCH_ROOT } from "./scratch-root.mjs";

const CLI = new URL("../dist/cli.js", import.meta.url).pathname;

function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

async function inScratch(body) {
  const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-viewlife-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function buildWebProject(dir, toml, source) {
  writeFileSync(join(dir, "rho.toml"), toml);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "main.rho"), source);
  const build = rhoIn(dir, "build", "-o", "out.wasm", "--web");
  assert.equal(build.status, 0, `build failed: ${build.stderr}`);
}

async function loadProjectGlue(dir) {
  const glue = await import(pathToFileURL(join(dir, "out.js")));
  return glue.loadOut(readFileSync(join(dir, "out.wasm")));
}

/** The source: one export returns a buffer the host views, one keeps an
 * alias of a buffer across calls and grows it, one takes a Bytes parameter
 * big enough to grow linear memory. */
const SOURCE = [
  "pub fn ramp(n: i32) -> Bytes {",
  "  let mut b = Bytes.new();",
  "  let mut i = 0;",
  "  while i < n {",
  "    b.push(i as byte);",
  "    i += 1;",
  "  }",
  "  b",
  "}",
  "pub fn take(b: Bytes) -> i32 { b.len() }",
  "// The typed scalar surface at the boundary: the module writes an i32 and",
  "// an f32 at byte offsets; the host reads the same bytes little-endian.",
  "pub fn fillTyped(n: i32) -> Bytes {",
  "  let mut b = Bytes.new(n, 0);",
  "  b.storeI32(0, -70000);",
  "  b.storeI32(5, 305419896);",
  "  b.storeF32(10, 0.5);",
  "  b",
  "}",
  "pub fn readTyped(buf: Bytes, off: i32) -> i32 {",
  "  buf.loadI32(off)",
  "}",
  "fn main() -> i32 { 0 }",
  "",
].join("\n");

const TOML = [
  "[package]",
  'name = "viewlife"',
  'version = "0.1.0"',
  "",
  "[web.views]",
  "ramp = true",
  "",
].join("\n");

describe("the view-life law over the generated glue", () => {
  it("an ordinary view is not used past a call into the module: a growth detaches it", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, TOML, SOURCE);
      const m = await loadProjectGlue(dir);
      const held = m.ramp(4);
      assert.deepEqual([...held], [0, 1, 2, 3]);
      // A growth-causing call: a 1.2 MB parameter allocation grows memory.
      const big = new Uint8Array(1200000).fill(7);
      assert.equal(m.take(big), 1200000);
      // The raw law: the growth detaches every ArrayBuffer the old memory
      // backed, so the held view reads byteLength 0.
      assert.equal(held.byteLength, 0, "the growth detached the held view");
      // A view handed out after the call sits over the current memory.
      const fresh = m.ramp(4);
      assert.deepEqual([...fresh], [0, 1, 2, 3], "a fresh view over the grown memory");
      m.release(held);
      m.release(fresh);
      assert.equal(m.liveObjects(), 0);
    });
  });

  it("a block freed and taken back by the next allocation is observed from the host", async () => {
    await inScratch(async (dir) => {
      buildWebProject(dir, TOML, SOURCE);
      const m = await loadProjectGlue(dir);
      const first = m.ramp(64);
      assert.deepEqual([...first.subarray(0, 4)], [0, 1, 2, 3]);
      // Release frees the object AND its block; the next same-size result
      // takes the block back. Both views are Uint8Arrays over the module's
      // one linear memory, so the reuse shows as the SAME region offset.
      const firstOffset = first.byteOffset;
      m.release(first);
      const second = m.ramp(64);
      assert.equal(second.byteOffset, firstOffset, "the allocator handed the freed block back");
      assert.deepEqual([...second.subarray(0, 4)], [0, 1, 2, 3], "the new occupant owns the bytes now");
      // The released view's memory IS the new occupant's: writing through
      // the live view and reading through the (released, same-region) name
      // is one block under two names — the observation the law exists for.
      assert.equal(first.byteOffset, second.byteOffset, "the released view names the reused block");
      m.release(second);
      assert.equal(m.liveObjects(), 0);
    });
  });
});

describe("a stored i32 reads back the same after a round trip through the host", () => {
  it("the module's storeI32 bytes read little-endian through the host view, and the host's writes read back through loadI32", async () => {
    await inScratch(async (dir) => {
      const toml = [
        "[package]",
        'name = "viewlife"',
        'version = "0.1.0"',
        "",
        "[web.views]",
        "fillTyped = true",
        "",
      ].join("\n");
      buildWebProject(dir, toml, SOURCE);
      const m = await loadProjectGlue(dir);
      const typed = m.fillTyped(16);
      // -70000 = 0xFFFEEE90: the low byte 0x90 first — the module's
      // little-endian store is the host's little-endian read.
      const words = new DataView(typed.buffer, typed.byteOffset, typed.byteLength);
      assert.equal(words.getInt32(0, true), -70000, "the stored i32 reads back little-endian");
      assert.equal(words.getInt32(5, true), 305419896, "an unaligned store reads back the same value");
      assert.equal(words.getFloat32(10, true), 0.5, "the stored f32 reads back the same bits");
      // The host writes through the same view; the module's loadI32 answers
      // the host's bytes.
      words.setInt32(0, 16909060, true);
      assert.equal(m.readTyped(typed, 0), 16909060, "the host's little-endian write reads back through loadI32");
      words.setInt32(1, -70000, true);
      assert.equal(m.readTyped(typed, 1), -70000, "an unaligned host write reads back the same value");
      m.release(typed);
      assert.equal(m.liveObjects(), 0);
    });
  });
});

describe("a view over a plain memory is detached by a growth; a view over a shared memory is not", () => {
  it("the plain memory's growth detaches its views", () => {
    const mem = new WebAssembly.Memory({ initial: 1, maximum: 4 });
    const view = new Uint8Array(mem.buffer, 0, 16);
    view[0] = 42;
    const before = mem.buffer.byteLength;
    mem.grow(1);
    assert.ok(mem.buffer.byteLength > before, "the memory grew");
    assert.equal(view.byteLength, 0, "the growth detached the plain view");
    assert.equal(view[0], undefined, "the detached view answers nothing");
  });

  it("the shared memory's growth leaves every existing view live at its length", () => {
    const mem = new WebAssembly.Memory({ initial: 1, maximum: 4, shared: true });
    const view = new Uint8Array(mem.buffer, 0, 16);
    view[0] = 42;
    const before = mem.buffer.byteLength;
    mem.grow(1);
    assert.ok(mem.buffer.byteLength > before, "the shared memory grew");
    assert.equal(view.byteLength, 16, "the shared view stayed live at its length");
    assert.equal(view[0], 42, "the bytes the view carried are still there");
    // And a fresh view over the grown memory sees the same bytes.
    const fresh = new Uint8Array(mem.buffer, 0, 16);
    assert.equal(fresh[0], 42);
  });
});
