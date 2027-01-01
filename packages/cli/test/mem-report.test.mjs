/**
 * Black-box tests of `rho run --mem-report`: the host reads the module's
 * memory-statistics specification exports after the run and prints the
 * totals to stderr — allocations, deallocations, live objects, live bytes,
 * the high-water mark, the page count — with one line per size class that
 * still holds live objects. The totals are the same numbers the program's
 * own std/memory readers answer, and the live-object count they carry is
 * the exit check's own counter, so a leaking run reports the leak in both
 * voices. `--wasmtime` cannot read the exports, so the pair refuses.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  const dir = mkdtempSync(join(tmpdir(), "rho-mem-report-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const CLEAN = `fn main() -> i32 {
  let mut keep: Array[i32] = Array.new();
  let mut i = 0;
  while i < 5 {
    keep.push(i);
    i += 1;
  }
  println(keep.len());
  0
}
`;

const LEAKY = `struct Node { next: Option[Node] }
fn main() -> i32 {
  let mut a = Node { next: None };
  let mut b = Node { next: None };
  a.next = Some(b);
  b.next = Some(a);
  0
}
`;

describe("rho run --mem-report", () => {
  it("a clean run prints the totals line and keeps stdout byte-exact", () =>
    inScratch((dir) => {
      const file = join(dir, "clean.rho");
      writeFileSync(file, CLEAN);
      const run = rho("run", file, "--mem-report");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "5\n", "the program's own output only");
      const lines = run.stderr.trim().split("\n");
      assert.equal(lines.length, 1, `the totals line only, got: ${run.stderr}`);
      // One allocation: the array object (24 B, class 1). The pushed i32
      // slots are scalars — no object per element — and the buffer is a raw
      // block the object counters do not count. main's return recycles it:
      // the clean zero, the peak the run held, one page.
      assert.equal(
        lines[0],
        "mem report: 1 allocations, 1 deallocations, 0 live objects, 0 live bytes (high-water 24), 1 page",
      );
    }));

  it("a leaking run reports the leak in the totals and the class lines, under the exit check", () =>
    inScratch((dir) => {
      const file = join(dir, "leaky.rho");
      writeFileSync(file, LEAKY);
      const run = rho("run", file, "--mem-report");
      // Leaks fail by default; the report rides the failing run.
      assert.equal(run.status, 1);
      assert.match(run.stderr, /leaked — 2 live objects alive at exit/);
      assert.match(
        run.stderr,
        /mem report: 2 allocations, 0 deallocations, 2 live objects, 32 live bytes \(high-water 32\), 1 page/,
      );
      // The histogram line names the class holding the leaks: two 16-byte
      // blocks — the Option payload rides the niche repr, so the cycle is
      // the two Node objects alone.
      assert.match(run.stderr, /class 16 B: 2/);
    }));

  it("a clean run names no class (every class empty)", () =>
    inScratch((dir) => {
      const file = join(dir, "tidy.rho");
      writeFileSync(file, "fn main() -> i32 { 0 }\n");
      const run = rho("run", file, "--mem-report");
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stderr.trim().split("\n").length, 1, run.stderr);
    }));

  it("refuses under --wasmtime with the in-process law named", () =>
    inScratch((dir) => {
      const file = join(dir, "plain.rho");
      writeFileSync(file, "fn main() -> i32 { 0 }\n");
      const run = rho("run", "--wasmtime", file, "--mem-report");
      assert.equal(run.status, 2);
      assert.match(run.stderr, /--mem-report reads the in-process engine's statistics exports/);
    }));
});
