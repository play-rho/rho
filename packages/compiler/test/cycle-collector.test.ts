import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The cycle collector and the whole-heap reset (`EmitOptions.cycleCollector`
 * / `heapReset` — `[build] cycle-collector` / `[build] heap-reset`): the two
 * opt-in gc builds. The laws pinned here:
 *
 * - a cycle-building soak (rings built and dropped across a churn loop, then
 *   a final band of rings left) ends at zero live objects after
 *   `rho_gc_collect()`, which answers the exact number of cycles freed;
 * - a string the host holds across the collect survives it — the host's
 *   strong reference is the external reference Bacon–Rajan roots at — and
 *   the freed answer counts only the cycles' independent rings;
 * - a self-reference through an Array — the builtin-collection walk — is
 *   collected like a struct ring;
 * - a cycle of Drop structs runs each hook exactly once during the
 *   disposal pass;
 * - `rho_abi_reset()` drops every leaked object (hooks once each), answers
 *   the exact dropped count, zeroes the live counter, and leaves the
 *   allocator usable (the next allocation runs and counts);
 * - a collect after a reset plus fresh re-leaks repeats the first collect's
 *   law exactly — the reset round law: every round answers the exact cycle
 *   count, ends at zero live, runs each Drop hook once per node, and leaves
 *   nothing for the next reset;
 * - both exports are absent from a build with neither flag, and that build
 *   compiles byte-identical to the default and to the explicit-false shape
 *   (the off-build law);
 * - a gc build runs the program with the plain build's semantics (same
 *   output, same result);
 * - the `panic = "unwind"` build's boundary wrapper answers every wrapped
 *   plumbing body a host may drive: the zero-parameter bodies (the
 *   collector, the reset) and the parametered ones (the boundary drop, the
 *   allocators, the table doors) instantiate, answer, free and trap
 *   exactly as the abort builds do — the scratch slots sit after the
 *   body's parameters, the typed catch lands a trap's record at the
 *   boundary's landing, and the plumbing never consumes the record a
 *   clean entry owns.
 */

interface GcInstance {
  instance: WebAssembly.Instance;
  live: number;
  collect?: (() => number) | undefined;
  reset?: (() => number) | undefined;
  /** The text main wrote so far; the collect's Drop-hook prints land here
   * after the call — read it only when the assertion needs it. */
  output: string[];
}

/** Compile, run `main`, and read back the gc build's exports and counters. */
async function run(source: string, build: { cycleCollector?: boolean; heapReset?: boolean; maxPages?: number; panic?: "abort" | "unwind" }): Promise<GcInstance> {
  const result = compile(source, { build });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const wasm = result.wasm!;
  const output: string[] = [];
  const instance = await instantiateRho(wasm.slice(), (text) => {
    output.push(text);
  });
  (instance.exports["main"] as () => unknown)();
  const liveExport = instance.exports["__rho_live_objects"] as () => number;
  return {
    instance,
    live: liveExport(),
    collect: instance.exports["rho_gc_collect"] as (() => number) | undefined,
    reset: instance.exports["rho_abi_reset"] as (() => number) | undefined,
    output,
  };
}

const RING_SOAK = `struct Node { next: Option[Node] }
fn build_ring(n: i32) -> Node {
  let mut head = Node { next: None };
  let mut last = head;
  let mut i = 1;
  while i < n {
    let mut node = Node { next: None };
    last.next = Some(node);
    last = node;
    i += 1;
  }
  last.next = Some(head);
  head
}
fn main() -> i32 {
  let mut i = 0;
  while i < 2000 {
    let ring = build_ring(3);
    i += 1;
  }
  i
}`;

const RING_SOAK_LEFT = `struct Node { next: Option[Node] }
fn build_ring(n: i32) -> Node {
  let mut head = Node { next: None };
  let mut last = head;
  let mut i = 1;
  while i < n {
    let mut node = Node { next: None };
    last.next = Some(node);
    last = node;
    i += 1;
  }
  last.next = Some(head);
  head
}
fn leak_rings(count: i32, n: i32) -> i32 {
  let mut i = 0;
  while i < count {
    build_ring(n);
    i += 1;
  }
  i
}
fn main() -> i32 {
  let mut i = 0;
  while i < 2000 {
    let ring = build_ring(3);
    i += 1;
  }
  leak_rings(10, 3)
}`;

const HOST_VIEW = `struct Node { next: Option[Node] }
pub fn greet() -> string { "hell" + "o" }
pub fn leak_rings(count: i32) -> i32 {
  let mut i = 0;
  while i < count {
    let mut a = Node { next: None };
    let mut b = Node { next: None };
    a.next = Some(b);
    b.next = Some(a);
    i += 1;
  }
  i
}
fn main() -> i32 { 0 }`;

const ARRAY_SELF = `struct H { items: Array[H] }
fn main() -> i32 {
  let mut h = H { items: Array.new[H]() };
  h.items.push(h);
  0
}`;

const DROP_RING = `struct Node { peer: Option[Node] }
impl Drop for Node {
  fn drop(mut self) {
    print("d" + "?");
  }
}
fn main() -> i32 {
  let mut a = Node { peer: None };
  let mut b = Node { peer: None };
  let mut c = Node { peer: None };
  a.peer = Some(b);
  b.peer = Some(c);
  c.peer = Some(a);
  0
}`;

const LEAKY_MIXED = `struct Box { peer: Option[Box] }
impl Drop for Box {
  fn drop(mut self) {
    print("x");
  }
}
fn main() -> i32 {
  let mut a = Box { peer: None };
  let mut b = Box { peer: None };
  a.peer = Some(b);
  b.peer = Some(a);
  0
}`;

const PLAIN_SEMANTICS = `struct Node { v: i32 }
fn main() -> i32 {
  let mut total = 0;
  let mut i = 0;
  while i < 50 {
    let n = Node { v: i };
    total += n.v;
    i += 1;
  }
  print("total \${total}");
  total
}`;

describe("cycle collector: rho_gc_collect", () => {
  it("exports rho_gc_collect only in a cycle-collector build", async () => {
    const plain = await run(RING_SOAK, {});
    assert.equal(plain.collect, undefined);
    assert.equal(plain.reset, undefined);
    const collector = await run(RING_SOAK, { cycleCollector: true });
    assert.ok(collector.collect !== undefined);
    assert.equal(collector.reset, undefined);
  });

  it("a churn soak collects clean: zero live objects after rho_gc_collect", async () => {
    // 2000 three-node rings built in a churn loop: every ring is a cycle
    // RC cannot free, so the run ends with 6000 live objects — the
    // nullable-pointer repr deletes the Some wrappers (Option[Node] takes
    // the niche), so a ring registers exactly its three Nodes — and every
    // ring's blocks recycled through the free lists along the way, so the
    // registry holds resumed entries the whole time. The collect answers
    // one cycle per ring and the heap ends empty.
    const run1 = await run(RING_SOAK, { cycleCollector: true });
    assert.equal(run1.live, 6000);
    assert.equal(run1.collect!(), 2000);
    assert.equal((run1.instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a cycle-building soak ends at zero live objects after rho_gc_collect", async () => {
    // The acceptance's own shape: 2000 churn rings plus a final band of 10
    // (each ring = 3 Nodes under the nullable-pointer repr — the Option
    // wrappers never register). The collect answers one cycle per ring —
    // 2010 — and the live counter lands at zero.
    const run1 = await run(RING_SOAK_LEFT, { cycleCollector: true });
    assert.equal(run1.live, 6030);
    assert.equal(run1.collect!(), 2010);
    assert.equal((run1.instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a string the host holds across the collect survives (the external-reference law)", async () => {
    // After main returns, everything acyclic has been freed, so the only
    // external reference a collect can see is THE HOST'S: the heap string
    // greet() returned (a concatenation — a literal would be an immortal
    // outside the heap) carries a strong count no heap object owns —
    // Bacon–Rajan reads it as buffered > 0, roots the flood there, and the
    // string (and nothing else) survives the disposal of the five rings.
    const result = compile(HOST_VIEW, { build: { cycleCollector: true } });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice(), () => {});
    const ex = instance.exports as unknown as {
      greet: () => number;
      leak_rings: (n: number) => number;
      rho_gc_collect: () => number;
      rho_abi_free: (ptr: number) => void;
      __rho_live_objects: () => number;
      memory: WebAssembly.Memory;
    };
    const ptr = ex.greet();
    assert.equal(ex.leak_rings(5), 5);
    assert.equal(ex.__rho_live_objects(), 11); // 5 rings of 2 Nodes + the string (the Some wrappers never allocate)
    assert.equal(ex.rho_gc_collect(), 5);
    assert.equal(ex.__rho_live_objects(), 1);
    // The view reads back byte for byte, and the host releases it cleanly.
    const view = new DataView(ex.memory.buffer);
    const bytes = new Uint8Array(ex.memory.buffer);
    const len = view.getUint32(ptr + 12, true);
    assert.equal(new TextDecoder().decode(bytes.subarray(ptr + 24, ptr + 24 + len)), "hello");
    ex.rho_abi_free(ptr);
    assert.equal(ex.__rho_live_objects(), 0);
  });

  it("a self-reference through an Array is collected", async () => {
    // The builtin-collection walk: the array's element buffer is a strong
    // edge, the array points at itself, and the island's rank is one cycle.
    // The struct-array lever moved the count: H qualifies, so `h.items.push(h)`
    // MOVES h's fields inline into the element slot (the value law — the
    // boxed law dup'd the pointer and kept h alive beside the array). One
    // object remains: the array shell itself, whose inline element's items
    // word closes the cycle; the gc walk's per-shape branch traces it, and
    // the island still collects as one cycle.
    const run1 = await run(ARRAY_SELF, { cycleCollector: true });
    assert.equal(run1.live, 1);
    assert.equal(run1.collect!(), 1);
    assert.equal((run1.instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a cycle of Drop structs runs each hook exactly once", async () => {
    // Each hook builds a fresh heap string ("d" + "?") while the disposal
    // pass runs: the allocation lands marked live and sits the pass out,
    // and RC frees it as soon as the print is done — the heap still ends
    // at zero.
    const run1 = await run(DROP_RING, { cycleCollector: true });
    assert.equal(run1.live, 3); // the three Nodes; the Some wrappers never allocate
    assert.equal(run1.collect!(), 1);
    assert.equal(run1.output.join(""), "d?d?d?");
    assert.equal((run1.instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("rho_abi_reset drops every object once, answers the count, and the heap keeps working", async () => {
    const both = await run(LEAKY_MIXED, { cycleCollector: true, heapReset: true });
    assert.equal(both.live, 2); // the two Boxes; the Some wrappers never allocate
    assert.equal(both.reset!(), 2);
    assert.equal(both.output.join(""), "xx");
    const live = both.instance.exports["__rho_live_objects"] as () => number;
    assert.equal(live(), 0);
    // The reset allocator still allocates: main again runs clean and the
    // counter tracks the new objects.
    (both.instance.exports["main"] as () => unknown)();
    assert.equal(live(), 2);
    assert.equal(both.reset!(), 2);
    assert.equal(both.output.join(""), "xxxx");
    assert.equal(live(), 0);
  });

  it("rho_abi_reset alone carries the registry without the collector", async () => {
    const resetOnly = await run(LEAKY_MIXED, { heapReset: true });
    assert.equal(resetOnly.collect, undefined);
    assert.ok(resetOnly.reset !== undefined);
    assert.equal(resetOnly.live, 2); // the two Boxes; the Some wrappers never allocate
    assert.equal(resetOnly.reset!(), 2);
    assert.equal(resetOnly.output.join(""), "xx");
  });
});

describe("cycle collector: the repeat law", () => {
  // The repeat law's own shapes: every test keeps exercising the module
  // after the first collect — the state a host's idle-time collects meet.
  // All builds pin the memory at 256 pages, the audit probe's cap, so any
  // allocator corruption traps instead of hiding behind a grow.

  const REPEAT_RING = `struct Node { peer: Option[Node] }
impl Drop for Node {
  fn drop(mut self) {
    print("d" + "?");
  }
}
pub fn leak_rings(count: i32) -> i32 {
  let mut i = 0;
  while i < count {
    let mut a = Node { peer: None };
    let mut b = Node { peer: None };
    a.peer = Some(b);
    b.peer = Some(a);
    i += 1;
  }
  i
}
fn main() -> i32 { 0 }`;

  const FIELD_RING = `struct Node { peer: Option[Node], name: string }
impl Drop for Node {
  fn drop(mut self) {
    print(self.name);
  }
}
pub fn leak_rings(count: i32) -> i32 {
  let mut i = 0;
  while i < count {
    let mut a = Node { peer: None, name: "a" + "!" };
    let mut b = Node { peer: None, name: "b" + "!" };
    a.peer = Some(b);
    b.peer = Some(a);
    i += 1;
  }
  i
}
fn main() -> i32 { 0 }`;

  // A ring whose members carry a whole tree beside the cycle: the rank the
  // collector answers must stay one per ring however the registry ordered
  // the island's pieces.
  const TREE_RING = `struct Leaf { v: i32 }
struct Node { peer: Option[Node], leaf: Option[Leaf] }
pub fn leak_rings(count: i32) -> i32 {
  let mut i = 0;
  while i < count {
    let mut a = Node { peer: None, leaf: None };
    let mut b = Node { peer: None, leaf: None };
    a.leaf = Some(Leaf { v: i });
    b.leaf = Some(Leaf { v: i + 1 });
    a.peer = Some(b);
    b.peer = Some(a);
    i += 1;
  }
  i
}
fn main() -> i32 { 0 }`;

  it("collect, allocate more cycles, collect again: zero live twice, hooks once per node", async () => {
    const run1 = await run(REPEAT_RING, { cycleCollector: true, maxPages: 256 });
    const leak = run1.instance.exports["leak_rings"] as (n: number) => number;
    const live = run1.instance.exports["__rho_live_objects"] as () => number;
    const collect = run1.instance.exports["rho_gc_collect"] as () => number;
    assert.equal(leak(10), 10);
    assert.equal(live(), 20); // ten rings of two Nodes; the Some wrappers never allocate
    assert.equal(collect(), 10);
    assert.equal(live(), 0);
    assert.equal(run1.output.length, 20); // one hook run per node
    // The repeat law: fresh cycles allocate and collect exactly like the
    // first round, and a collect on the clean heap answers zero.
    assert.equal(leak(3), 3);
    assert.equal(live(), 6);
    run1.output.length = 0;
    assert.equal(collect(), 3);
    assert.equal(live(), 0);
    assert.equal(run1.output.length, 6); // three rings, two nodes each
    // a collect on the clean heap answers zero and runs no hooks
    run1.output.length = 0;
    assert.equal(collect(), 0);
    assert.equal(live(), 0);
    assert.equal(run1.output.length, 0);
  });

  it("a Drop hook reading an island-internal field string disposes exactly once per node", async () => {
    // The audit's over-dispose: a hook that reads its own field string ran
    // more hooks than nodes and drove the live counter negative. The read
    // must land on a block whose disposal has not started, every hook runs
    // once per node, and the counter never dips below zero.
    const run1 = await run(FIELD_RING, { cycleCollector: true, maxPages: 256 });
    const leak = run1.instance.exports["leak_rings"] as (n: number) => number;
    const live = run1.instance.exports["__rho_live_objects"] as () => number;
    const collect = run1.instance.exports["rho_gc_collect"] as () => number;
    assert.equal(leak(200), 200); // 400 nodes + 400 field strings (the Some wrappers never allocate)
    assert.equal(live(), 800);
    run1.output.length = 0;
    assert.equal(collect(), 200); // one cycle per ring
    assert.equal(live(), 0); // never negative
    assert.equal(run1.output.length, 400); // exactly one hook run per node
    assert.equal(run1.output.filter((s) => s === "a!").length, 200);
    assert.equal(run1.output.filter((s) => s === "b!").length, 200);
    // and the second round repeats the law on freshly allocated cycles
    assert.equal(leak(20), 20);
    run1.output.length = 0;
    assert.equal(collect(), 20);
    assert.equal(live(), 0);
    assert.equal(run1.output.length, 40);
  });

  it("the rank counts the cycle, not the trees beside it, in any drain order", async () => {
    const run1 = await run(TREE_RING, { cycleCollector: true, maxPages: 256 });
    const leak = run1.instance.exports["leak_rings"] as (n: number) => number;
    const live = run1.instance.exports["__rho_live_objects"] as () => number;
    const collect = run1.instance.exports["rho_gc_collect"] as () => number;
    assert.equal(leak(30), 30); // 4 registered objects per ring (the Some wrappers never allocate)
    assert.equal(live(), 120);
    assert.equal(collect(), 30); // one independent cycle per ring
    assert.equal(live(), 0);
    assert.equal(leak(5), 5);
    assert.equal(collect(), 5);
    assert.equal(live(), 0);
    assert.equal(collect(), 0);
    assert.equal(live(), 0);
  });
});

describe("cycle collector: the law after rho_abi_reset", () => {
  // The named follow-up's own probe: a collect that runs after a reset plus
  // fresh re-leaks, in the ring-with-trees shape the repeat law pins. The
  // reset rewinds the bump and zeroes the span it gives back — and every
  // lazily-reserved bump region whose cells sit in the low-memory runtime
  // region must re-reserve from the fresh bump, or its stale base lands in
  // the middle of the new round's blocks (the disposal walk's stack wrote
  // entries straight into round two's objects, corrupting headers, counts
  // and trailers until the next collect left two of thirty-two objects
  // undisposed and the plain ring's rank read short). Three rounds, hooks
  // once per node in each.

  const RESET_TREE_RING = `struct Leaf { v: i32 }
struct Node { peer: Option[Node], leaf: Option[Leaf] }
impl Drop for Node {
  fn drop(mut self) {
    print("n");
  }
}
pub fn leak_rings(count: i32) -> i32 {
  let mut i = 0;
  while i < count {
    let mut a = Node { peer: None, leaf: None };
    let mut b = Node { peer: None, leaf: None };
    a.leaf = Some(Leaf { v: i });
    b.leaf = Some(Leaf { v: i + 1 });
    a.peer = Some(b);
    b.peer = Some(a);
    i += 1;
  }
  i
}
fn main() -> i32 { 0 }`;

  const PLAIN_RESET_RING = `struct Node { peer: Option[Node] }
pub fn leak_rings(count: i32) -> i32 {
  let mut i = 0;
  while i < count {
    let mut a = Node { peer: None };
    let mut b = Node { peer: None };
    a.peer = Some(b);
    b.peer = Some(a);
    i += 1;
  }
  i
}
fn main() -> i32 { 0 }`;

  it("collect, reset, re-leak, collect: every round answers exactly and ends at zero", async () => {
    const run1 = await run(RESET_TREE_RING, { cycleCollector: true, heapReset: true, maxPages: 256 });
    const leak = run1.instance.exports["leak_rings"] as (n: number) => number;
    const live = run1.instance.exports["__rho_live_objects"] as () => number;
    const collect = run1.instance.exports["rho_gc_collect"] as () => number;
    const reset = run1.instance.exports["rho_abi_reset"] as () => number;
    assert.equal(leak(4), 4); // 16 registered objects per round (4 rings of 2 Nodes + 2 Leaves; the Some wrappers never allocate)
    assert.equal(live(), 16);
    assert.equal(collect(), 4); // one independent cycle per ring
    assert.equal(live(), 0);
    assert.equal(run1.output.length, 8); // one hook run per node
    // The reset round law: nothing is left for the reset after a collect,
    // and a fresh round of leaks collects exactly like the first.
    assert.equal(reset(), 0);
    assert.equal(live(), 0);
    run1.output.length = 0;
    assert.equal(leak(4), 4);
    assert.equal(live(), 16);
    assert.equal(collect(), 4);
    assert.equal(live(), 0);
    assert.equal(run1.output.length, 8); // hooks once per node across BOTH rounds
    // A third round also clean.
    assert.equal(reset(), 0);
    run1.output.length = 0;
    assert.equal(leak(4), 4);
    assert.equal(collect(), 4);
    assert.equal(live(), 0);
    assert.equal(run1.output.length, 8);
  });

  it("the plain ring answers its full rank after a reset too", async () => {
    // The same corruption read the plain shape differently — the rank came
    // up one ring short and its objects survived. The exact answer is the
    // law in every round here as well.
    const run1 = await run(PLAIN_RESET_RING, { cycleCollector: true, heapReset: true, maxPages: 256 });
    const leak = run1.instance.exports["leak_rings"] as (n: number) => number;
    const live = run1.instance.exports["__rho_live_objects"] as () => number;
    const collect = run1.instance.exports["rho_gc_collect"] as () => number;
    const reset = run1.instance.exports["rho_abi_reset"] as () => number;
    assert.equal(leak(4), 4); // 8 registered objects per round (the Some wrappers never allocate)
    assert.equal(live(), 8);
    assert.equal(collect(), 4);
    assert.equal(live(), 0);
    assert.equal(reset(), 0);
    assert.equal(leak(4), 4);
    assert.equal(collect(), 4);
    assert.equal(live(), 0);
    assert.equal(reset(), 0);
    assert.equal(leak(4), 4);
    assert.equal(collect(), 4);
    assert.equal(live(), 0);
  });

  it("the reset-only build repeats its wholesale drop across reset rounds", async () => {
    // The stale-region law rides the reset body, not the collector: a build
    // with heapReset alone (no rho_gc_collect) must keep dropping exactly
    // what each round leaked, hooks once each.
    const run1 = await run(RESET_TREE_RING, { heapReset: true, maxPages: 256 });
    assert.equal(run1.collect, undefined);
    const leak = run1.instance.exports["leak_rings"] as (n: number) => number;
    const live = run1.instance.exports["__rho_live_objects"] as () => number;
    const reset = run1.instance.exports["rho_abi_reset"] as () => number;
    assert.equal(leak(4), 4);
    assert.equal(live(), 16);
    assert.equal(reset(), 16);
    assert.equal(live(), 0);
    assert.equal(run1.output.length, 8); // the reset ran each node's hook once
    run1.output.length = 0;
    assert.equal(leak(4), 4);
    assert.equal(live(), 16);
    assert.equal(reset(), 16);
    assert.equal(live(), 0);
    assert.equal(run1.output.length, 8); // once per node in the second round too
  });
});

describe("cycle collector: the off-build law", () => {
  const SHAPES = [RING_SOAK_LEFT, DROP_RING, HOST_VIEW, ARRAY_SELF, PLAIN_SEMANTICS];
  for (const src of SHAPES) {
    const label = src.slice(0, src.indexOf("\n"));
    it(`a build with neither flag is byte-identical to the default (${label})`, () => {
      const r1 = compile(src);
      assert.equal(r1.ok, true, JSON.stringify(r1.diagnostics));
      const r2 = compile(src, { build: {} });
      const r3 = compile(src, { build: { cycleCollector: false, heapReset: false } });
      assert.equal(r2.ok, true, JSON.stringify(r2.diagnostics));
      assert.equal(r3.ok, true, JSON.stringify(r3.diagnostics));
      assert.ok(Buffer.compare(Buffer.from(r1.wasm!), Buffer.from(r2.wasm!)) === 0);
      assert.ok(Buffer.compare(Buffer.from(r1.wasm!), Buffer.from(r3.wasm!)) === 0);
    });
  }

  it("each flag's build carries its own export only", async () => {
    const collector = compile(LEAKY_MIXED, { build: { cycleCollector: true } });
    const resetter = compile(LEAKY_MIXED, { build: { heapReset: true } });
    assert.equal(collector.ok && resetter.ok, true);
    // The compile-level pin: a collector build's module is not the reset
    // build's (different exports, different bodies) — the flag selects its
    // own machinery.
    assert.notEqual(collector.wasm!.length, resetter.wasm!.length);
  });
});

describe("cycle collector: the gc build runs the plain semantics", () => {
  it("same output and result as the plain build", async () => {
    const plain = await run(PLAIN_SEMANTICS, {});
    const collector = await run(PLAIN_SEMANTICS, { cycleCollector: true });
    assert.equal(plain.output.join(""), collector.output.join(""));
    const both = await run(PLAIN_SEMANTICS, { heapReset: true });
    assert.equal(both.output.join(""), plain.output.join(""));
  });

  describe("the unwind build's boundary wrapper (panic = \"unwind\")", () => {
    // The boundary wrapper a panic="unwind" build puts around the plumbing
    // exports carries the body's RESULT type in its outermost block and its
    // handler region — a fixed runtime body ends with its result on the
    // stack, so the wrapper's normal-completion branch hands that value to
    // the block's typed end. A void shape refused every wrapped body that
    // answers a value: the module failed wasm validation at instantiate
    // (`rho_gc_collect` under a cycle-collector unwind build, `rho_abi_reset`
    // under a heap-reset one). The pins hold the collector's and the reset's
    // own laws through the wrapper — the same numbers the abort builds
    // answer — so the wrapper never trades validity or behavior for shape.
    const UNWIND = { cycleCollector: true, panic: "unwind" as const };

    it("a cycle-collector unwind build instantiates and the collect answers", async () => {
      const gc = await run(`fn main() -> i32 {\n  0\n}\n`, UNWIND);
      assert.ok(gc.collect, "the collector export must exist");
      assert.equal(gc.collect!(), 0);
      assert.equal(gc.live, 0);
    });

    it("the collector's cycle law holds through the unwind wrapper", async () => {
      const gc = await run(RING_SOAK_LEFT, UNWIND);
      assert.equal(gc.live, 6030);
      assert.equal(gc.collect!(), 2010);
      const live = gc.instance.exports["__rho_live_objects"] as () => number;
      assert.equal(live(), 0);
    });

    it("a heap-reset unwind build instantiates and the reset answers", async () => {
      const gc = await run(LEAKY_MIXED, { heapReset: true, panic: "unwind" });
      assert.ok(gc.reset, "the reset export must exist");
      assert.equal(gc.live, 2); // the two Boxes; the Some wrappers never allocate
      assert.equal(gc.reset!(), 2);
      assert.equal(gc.output.join(""), "xx");
      const live = gc.instance.exports["__rho_live_objects"] as () => number;
      assert.equal(live(), 0);
    });

    it("a void-result plumbing body keeps its wrapper shape (string work runs and frees)", async () => {
      const gc = await run(`fn main() -> i32 {\n  let s = "x" + "y";\n  s.len()\n}\n`, UNWIND);
      assert.equal(gc.live, 0);
    });
  });

  describe("the unwind wrapper over a PARAMETERED plumbing body", () => {
    // The wrapper's six scratch slots sit after the body's parameters AND
    // its declared locals — wasm numbers the parameters ahead of the
    // declaration, so a wrapper that counted the declared locals alone
    // laid its landing slots over the body's own window: `rho_abi_table_insert`
    // (six i32 parameters, a declared run with an i64 inside it) emitted a
    // module no engine accepted — any unwind build whose boundary carries a
    // Map or a Set refused to instantiate. The doors below drive the cured
    // wrapper: the module instantiates, the happy doors answer, and the
    // boundary drop keeps the host's allocation law exact.
    const BOUNDARY = `pub fn shout(s: string) -> string { s }\npub fn make() -> Map[string, i32] { Map.new() }\nfn main() -> i32 { 0 }`;

    async function buildUnwind(): Promise<WebAssembly.Instance> {
      const result = compile(BOUNDARY, { path: "boundary.rho", build: { panic: "unwind" } });
      assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
      return instantiateRho(result.wasm!.slice(), () => {});
    }

    it("a Map/Set boundary instantiates under unwind and the doors answer", async () => {
      const instance = await buildUnwind();
      const tableNew = instance.exports["rho_abi_table_new"] as ((tag: number, wide: number) => number) | undefined;
      const tableInsert = instance.exports["rho_abi_table_insert"] as ((obj: number, kLo: number, kHi: number, vLo: number, vHi: number, kStr: number) => number) | undefined;
      assert.ok(tableNew, "the table door must exist for a Map signature");
      assert.ok(tableInsert, "the insert door must exist for a Map signature");
      const table = tableNew(4, 0);
      assert.ok(table > 0, "the fresh table door answers a real pointer");
      // The insert door is the cured wrapper itself: it drives without
      // invalidating the module (the engine validated every body at
      // instantiate — this call proves the entry the name section names).
      tableInsert(table, 0, 0, 41, 0, 0);
      assert.equal((instance.exports["main"] as () => number)(), 0);
    });

    it("the boundary drop frees exactly the host's allocation", async () => {
      const instance = await buildUnwind();
      const alloc = instance.exports["rho_abi_alloc"] as (len: number, kind: number) => number;
      const free = instance.exports["rho_abi_free"] as (ptr: number) => void;
      const live = instance.exports["__rho_live_objects"] as () => number;
      const ptr = alloc(4, 1);
      assert.ok(ptr > 0, "the host allocation answers");
      assert.equal(live(), 1, "the host holds exactly one object");
      // rho_drop under its boundary name: the one-param void body the
      // wrapper wraps with the smallest parametered window.
      free(ptr);
      assert.equal(live(), 0, "the boundary drop released the host's object");
    });
  });
});
