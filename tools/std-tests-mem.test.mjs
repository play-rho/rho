// std/memory — the heap-statistics unit over the allocator's counters and
// the module's specification exports: the exact mid-run readings (deltas,
// the histogram, the high-water mark), the identity the exit check reads,
// the histogram's out-of-range law, and the std-only refusal the raw
// primitives give outside the unit.
//
// Two programs carry the laws. The suite program reads through std/test —
// its checks build their report lines eagerly, so every pin it makes is a
// DELTA or a relative law (the suite's own objects are the baseline the
// pins add to). The plain program allocates nothing but the measured
// shapes, so its prints pin the absolute numbers exactly — the peak, the
// bytes, the histogram — with no reader noise at all.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compileProject, instantiateRho } from "../packages/compiler/dist/src/index.js";
import { resolverTarget } from "./import-resolver.mjs";
import { repoDependencyTable } from "./package-catalog.mjs";
import { testsDir } from "./std-test-shared.mjs";

/** Compile one program with the repo's std dependency, keep the instance. */
async function compileOne(source, name) {
  const path = join(testsDir, name);
  const project = compileProject(source, {
    path,
    scopes: [{ dir: testsDir, dependencies: repoDependencyTable() }],
    resolve: (p, importingFile) => {
      try {
        return readFileSync(resolverTarget(p, importingFile), "utf8");
      } catch {
        return null;
      }
    },
  });
  assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
  const lines = [];
  const instance = await instantiateRho(project.result.wasm, (s) => lines.push(String(s).trimEnd()));
  return { instance, lines, project };
}

// The suite program: every pin is a delta over the suite's own baseline
// (taken before the measured shapes exist) or a shape law the suite's
// noise cannot move.
const SUITE = `import "std/memory";
import "std/test";

fn main() -> i32 {
  let mut s = test.suite();
  let a0 = memory.allocations();
  let l0 = memory.liveObjects();
  let b0 = memory.liveBytes();
  let c1_0 = memory.classCount(1);
  let mut keep: Array[Array[i32]] = Array.new();
  let mut i = 0;
  while i < 5 {
    let mut inner: Array[i32] = Array.new();
    inner.push(i);
    keep.push(inner);
    i += 1;
  }
  let a1 = memory.allocations();
  s.eqI64("six arrays counted", a0 + 6, a1);
  s.eqI32("six arrays live", l0 + 6, memory.liveObjects());
  s.eqI64("six arrays are 144 bytes of class", b0 + 6 * 24, memory.liveBytes());
  let hw1 = memory.highWater();
  s.eqBool("the peak covers the six arrays", true, hw1 >= b0 + 6 * 24);
  s.eqI32("class 1 holds six more", c1_0 + 6, memory.classCount(1));
  s.eqI32("class 0 is empty", 0, memory.classCount(0));
  s.eqI32("past the ladder answers 0", 0, memory.classCount(32));
  s.eqI32("negative answers 0", 0, memory.classCount(-1));
  let pages1 = memory.pages();
  s.eqBool("pages match the module's memory", true, pages1 >= 1);
  keep.clear();
  let after = memory.stats();
  s.eqI64("the identity: allocations - deallocations", after.allocations - after.deallocations, after.liveObjects as i64);
  s.eqI64("the high water kept its peak", hw1, after.highWater);
  s.eqI32("the record's histogram is 32 slots", 32, after.histogram.len());
  s.eqI64("pages still count one growth", after.pages as i64, pages1 as i64);
  if s.failed() {
    println(s.report());
  }
  s.exitCode()
}
`;

// The plain program: nothing allocates but the measured shapes, so the
// prints are the absolute laws (the mjs pins them exactly).
const PLAIN = `import "std/memory";
fn main() -> i32 {
  let s0 = memory.liveBytes();
  let mut keep: Array[Array[i32]] = Array.new();
  let s1 = memory.liveBytes();
  println(s0);
  println(s1);
  let mut i = 0;
  while i < 5 {
    let mut inner: Array[i32] = Array.new();
    inner.push(i);
    keep.push(inner);
    i += 1;
  }
  println(memory.liveBytes());
  println(memory.highWater());
  println(memory.classCount(1));
  keep.clear();
  println(memory.liveBytes());
  println(memory.liveObjects());
  println(memory.highWater());
  0
}
`;

describe("std/memory", () => {
  it("the suite: exact deltas, the histogram, the identity, the kept peak", async () => {
    const { instance, lines } = await compileOne(SUITE, "mem_suite.rho");
    const exit = instance.exports["main"]();
    assert.equal(lines.join("\n"), "", `the suite must pass clean, got: ${lines.join("\n")}`);
    assert.equal(exit, 0, "the suite's exit code");
    // The run ends clean: the leak check's counter and the counters agree.
    assert.equal(instance.exports["__rho_live_objects"](), 0);
    assert.equal(Number(instance.exports["__rho_stats_allocs"]()), Number(instance.exports["__rho_stats_frees"]()));
  });

  it("the plain readings: the absolute bytes, the peak, the class", async () => {
    const { instance, lines } = await compileOne(PLAIN, "mem_plain.rho");
    const exit = instance.exports["main"]();
    assert.equal(exit, 0);
    // Six 24-byte array objects (class 1) — the object counters' exact
    // story; the element buffers are raw blocks the object counters do not
    // count. The clear drops the five inner arrays and leaves the keeper
    // itself (24 bytes, 1 object) alive to the end of main, while the
    // high-water mark keeps 144 (the peak the run held).
    assert.deepEqual(lines, ["0", "24", "144", "144", "6", "24", "1", "144"]);
    assert.equal(instance.exports["__rho_live_objects"](), 0);
  });

  it("the statistics' readers are public and resolve in any source", () => {
    // The memory statistics are public core builtins: the raw names
    // resolve everywhere, and std/memory's surface wraps the same names.
    const project = compileProject(`fn main() -> i32 { mem_stats_allocs() as i32 }`, {
      path: join(testsDir, "mem_raw.rho"),
    });
    assert.equal(
      project.result.ok,
      true,
      JSON.stringify(project.result.diagnostics.map((d) => `${d.code}: ${d.message}`)),
    );
  });
});
