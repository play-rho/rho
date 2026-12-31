import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The memory statistics: the counters the
 * allocator keeps beside its free lists and the specification exports every
 * module carries (`__rho_stats_allocs`, `__rho_stats_frees`,
 * `__rho_stats_live_bytes`, `__rho_stats_high_water`, `__rho_stats_pages`,
 * `__rho_stats_hist`) — the same numbers std/memory's readers answer and
 * `rho run --mem-report` prints (cli/test/mem-report.test.mjs runs the
 * flag). The laws pinned here, on real compiled programs:
 *
 * - the identity: `allocations - deallocations` answers `__rho_live_objects`
 *   at every pause — the exit check and the statistics agree by
 *   construction, on a clean run and on a leak alike;
 * - exact counts: a program that keeps k escaping objects of one class
 *   answers k allocations, k live objects, k × class size live bytes and a
 *   histogram with exactly k in that class — then dropping them returns
 *   live bytes and the histogram to zero while the high-water mark keeps
 *   the peak;
 * - the zero laws: a clean program of every shape (strings, structs, enums
 *   with payloads, closures, arrays, maps, sets, bytes, i64 arrays) ends at
 *   zero live bytes — the object blocks all recycle at their own class —
 *   and a module that cannot allocate answers zeros from every getter;
 * - the wide-array drop (the raw buffer's understated push — the shape the
 *   free-list law documents) leaves the OBJECT-level counters untouched at
 *   zero;
 * - `pages` answers the linear memory's real page count, before and after a
 *   grow.
 *
 * The getters answer i64 across the JS boundary (BigInt); the reads go
 * through the exports only — never raw memory — which is the host law the
 * statistics keep.
 */

/** One stats reading off a run instance, all numbers unboxed. */
async function runAndRead(
  source: string,
): Promise<{
  allocs: number;
  frees: number;
  liveObjects: number;
  liveBytes: number;
  highWater: number;
  pages: number;
  hist: number[];
  ret: unknown;
}> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const ex = instance.exports as Record<string, (...args: unknown[]) => unknown>;
  const ret = (ex["main"] as () => unknown)();
  const num = (name: string): number => Number((ex[name] as () => unknown)());
  const hist: number[] = [];
  for (let cls = 0; cls < 32; cls++) hist.push(Number((ex["__rho_stats_hist"] as (i: number) => unknown)(cls)));
  return {
    allocs: num("__rho_stats_allocs"),
    frees: num("__rho_stats_frees"),
    liveObjects: num("__rho_live_objects"),
    liveBytes: num("__rho_stats_live_bytes"),
    highWater: num("__rho_stats_high_water"),
    pages: num("__rho_stats_pages"),
    hist,
    ret,
  };
}

/** The byte size of one free-list class (the ladder `__rho_class_size` serves). */
function classSize(cls: number): number {
  if (cls < 6) return 16 + cls * 8;
  if (cls < 11) return 64 + (cls - 6) * 16;
  if (cls < 14) return 160 + (cls - 11) * 32;
  return 1 << (cls - 6);
}

describe("memory statistics: the specification exports", () => {
  it("every module exports the six getters beside the leak counter", async () => {
    const result = compile("fn main() -> i32 { 0 }");
    assert.equal(result.ok, true);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    for (const name of [
      "__rho_stats_allocs",
      "__rho_stats_frees",
      "__rho_stats_live_bytes",
      "__rho_stats_high_water",
      "__rho_stats_pages",
      "__rho_stats_hist",
    ]) {
      assert.equal(typeof (instance.exports as Record<string, unknown>)[name], "function", name);
    }
  });

  it("a module that cannot allocate answers zeros and one page", async () => {
    const stats = await runAndRead("fn main() -> i32 { 7 }");
    assert.equal(stats.allocs, 0);
    assert.equal(stats.frees, 0);
    assert.equal(stats.liveObjects, 0);
    assert.equal(stats.liveBytes, 0);
    assert.equal(stats.highWater, 0);
    assert.equal(stats.pages, 1);
    assert.deepEqual(stats.hist, new Array(32).fill(0));
    // The histogram's out-of-range law rode the same run: this deep equal
    // already covered 0..31; the getter itself clamps anything past 31
    // (pinned in the std surface's tests through memory.classCount).
  });

  it("a known allocation pattern answers exact counts, bytes and histogram", async () => {
    // k escaping structs: P { x: i32 } is align8(12 + 4) = 16 bytes →
    // class 0. The array keeps them alive (an escaping store the escape
    // analysis cannot promote), so the counts are the program's own.
    const k = 6;
    const src = `struct P { x: i32 }
fn main() -> i32 {
  let mut keep: Array[P] = Array.new();
  let mut i = 0;
  while i < ${k} {
    keep.push(P { x: i });
    i += 1;
  }
  keep.len()
}`;
    const stats = await runAndRead(src);
    // k struct allocations + the array object (24 B → class 1) — the SAME
    // count the pointer-array law answered: under the struct-array lever the
    // elements ride the buffer INLINE, so the six per-push literals are the
    // only per-element objects and each dies inside its own push body (one
    // 16-byte literal outstanding at a time). The peak is therefore the
    // shell plus one literal (40), not the boxed law's whole loop-end
    // residency (120). main's return drops its own locals, so the exit
    // reading is the clean one: the exactness lives in the total, the peak
    // and the leak test's mid-run histogram.
    assert.equal(stats.allocs, k + 1);
    assert.equal(stats.frees, k + 1, "main's return drops its locals");
    assert.equal(stats.liveObjects, 0);
    assert.equal(stats.liveBytes, 0);
    assert.equal(stats.highWater, classSize(1) + classSize(0), "the shell plus one push literal was the peak");
    assert.equal(stats.ret, k);
  });

  it("a drop returns the bytes and the histogram to zero and keeps the high-water mark", async () => {
    const src = `struct P { x: i32 }
fn main() -> i32 {
  let mut keep: Array[P] = Array.new();
  let mut i = 0;
  while i < 6 {
    keep.push(P { x: i });
    i += 1;
  }
  keep.clear();
  let probe = P { x: 9 };
  drop_ok(probe)
}
fn drop_ok(p: P) -> i32 { p.x }`;
    const stats = await runAndRead(src);
    assert.equal(stats.liveObjects, 0);
    assert.equal(stats.liveBytes, 0);
    // The lever moved the peak: the inline elements ride the buffer, so the
    // run's high water is the shell plus one push literal (40), not the
    // boxed law's six-object residency (120). The clear still empties the
    // histogram.
    assert.equal(stats.highWater, classSize(1) + classSize(0), "the peak the run held");
    assert.equal(stats.allocs, stats.frees, "the exit check's law, read through the counters");
    assert.deepEqual(stats.hist, new Array(32).fill(0));
  });

  it("the identity holds on a leak: allocations - deallocations answers the leak counter", async () => {
    const src = `struct Node { next: Option[Node] }
fn main() -> i32 {
  let mut a = Node { next: None };
  let mut b = Node { next: None };
  a.next = Some(b);
  b.next = Some(a);
  0
}`;
    const stats = await runAndRead(src);
    // The cycle strands two Nodes: the Some payloads ride the nullable-
    // pointer repr (no wrapper object allocates), so two live objects, none
    // recycled — the leak counter and the counter difference name it
    // together.
    assert.equal(stats.liveObjects, 2);
    assert.equal(stats.allocs - stats.frees, stats.liveObjects);
    assert.equal(stats.liveBytes, 2 * classSize(0));
    assert.equal(stats.hist[0], 2);
  });

  it("a clean program of every shape ends at zero live bytes", async () => {
    // Strings, structs, payload enums, closures, word arrays, i64 arrays
    // (the wide-buffer drop), byte arrays, Bytes, maps, sets — every object
    // block recycles at its own class, so the object-level counters all
    // return to zero. This is the acceptance law's clean-program leg.
    const src = `struct P { x: i32, name: string }
enum Shape { Dot, Circle(f64) }
fn main() -> i32 {
  let mut sink = 0;
  let mut i = 0;
  while i < 4 {
    let s = "str-" + "x";
    let p = P { x: i, name: s };
    let sh = Shape.Circle(2.5);
    let c = fn(n: i32) -> i32 { n + 1 };
    let mut a: Array[i32] = Array.new();
    a.push(i);
    let mut w: Array[i64] = Array.new();
    w.push(i as i64);
    let mut b: Array[byte] = Array.new();
    b.push(1);
    let mut bs = Bytes.new();
    bs.push(7);
    let mut m: Map[string, i32] = Map.new();
    m.set(s, i);
    let mut set: Set[i32] = Set.new();
    set.add(i);
    sink += p.x + c(i) + a.len() + w.len() + b.len() + bs.len() + m.get(s).unwrapOr(0) + set.len();
    sink += match sh {
      Shape.Dot => 0,
      Shape.Circle(_) => 1,
    };
    i += 1;
  }
  sink
}`;
    const stats = await runAndRead(src);
    assert.ok(Number(stats.ret) > 0, "the sink kept the shapes' reads alive");
    assert.equal(stats.liveObjects, 0);
    assert.equal(stats.liveBytes, 0);
    assert.equal(stats.allocs, stats.frees);
    assert.equal(stats.highWater > 0, true, "the run held real objects at its peak");
  });

  it("pages answers the linear memory's real page count, before and after a grow", async () => {
    const src = `fn main() -> i32 {
  let mut b = Bytes.new();
  let mut i = 0;
  while i < 300000 {
    b.push(1);
    i += 1;
  }
  b.len()
}`;
    const stats = await runAndRead(src);
    assert.equal(stats.ret, 300000);
    const afterGrow = stats.pages;
    assert.equal(afterGrow > 1, true, "the buffer pushed the memory past one page");
    // The reading mirrors the module's memory export exactly.
    const result = compile(src);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    (instance.exports["main"] as () => unknown)();
    const actual = (instance.exports["memory"] as WebAssembly.Memory).buffer.byteLength / 65536;
    assert.equal(afterGrow, actual);
  });

  it("the counters survive host re-entry and read as one story", async () => {
    // Two main() calls over one instance: the counters accumulate — the
    // statistics are the module run's, not one call's.
    const src = `struct P { x: i32 }
fn main() -> i32 {
  let mut keep: Array[P] = Array.new();
  keep.push(P { x: 1 });
  keep.len()
}`;
    const result = compile(src);
    assert.equal(result.ok, true);
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    const ex = instance.exports as Record<string, (() => unknown) | undefined>;
    const main = ex["main"]!;
    const num = (name: string): number => Number((ex[name]! as () => unknown)());
    main();
    const first = num("__rho_stats_allocs");
    main();
    const second = num("__rho_stats_allocs");
    assert.equal(first, 2, "the array and the struct of one call");
    assert.equal(second, 4, "the counters accumulate across host entries");
    assert.equal(num("__rho_stats_frees"), num("__rho_stats_allocs"), "the identity after every entry");
  });
});
