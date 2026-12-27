import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ALLOC_LOG_ENTRY_SIZE,
  ALLOC_LOG_STATE_ADDR,
  check,
  compile,
  instantiateRho,
} from "../src/index.js";

/**
 * The synthesized `Clone` pins: `x.clone()` answers a value that shares no
 * heap object with `x` — the deep copy synthesized on demand exactly as a
 * Show printer is, for every type whose members themselves carry the law.
 * Strings retain rather than copy (immutable, so sharing IS a deep copy);
 * `Array`, `Map`, `Set` and `Bytes` build a fresh container and clone their
 * elements; value structs, fixed arrays and inline enums copy flat (their
 * members are non-heap, so the member-wise copy shares nothing); a user
 * `impl Clone` declared anywhere in the module wins, over the walk and over
 * a member refusal alike. The refusals name the member and the item's two
 * ways out; the never-copy shapes (closures and function values, `Weak`,
 * slices, trait objects) each answer with the law's own pointed wording.
 * The alloc-log counters carry the acceptance evidence: the copies appear
 * as the clone's own allocations, and a string never allocates twice.
 */

function errorsOf(source: string): { code: string; message: string }[] {
  return check(source)
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

/** Compile, run main, collect stdout, and answer the run's facts. */
async function run(
  source: string,
): Promise<{ ret: unknown; out: string; liveObjects: number }> {
  const compiled = compile(source);
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  assert.equal(
    compiled.rcVerify?.ok,
    true,
    `RC balance failed: ${JSON.stringify(compiled.rcVerify?.diagnostics)}`,
  );
  let out = "";
  const instance = await instantiateRho(compiled.wasm.slice(), (s) => {
    out += s;
  });
  const ret = (instance.exports.main as () => unknown)();
  const live = instance.exports["__rho_live_objects"] as () => number;
  return { ret, out, liveObjects: live() };
}

/** Run an alloc-log build of `source` and answer the log's counters. */
async function runWithLog(
  source: string,
): Promise<{ ret: unknown; live: number; tombs: number }> {
  const compiled = compile(source, { build: { allocLog: true } });
  assert.equal(
    compiled.ok,
    true,
    `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.ok(compiled.wasm);
  const instance = await instantiateRho(compiled.wasm!.slice(), () => {});
  const ret = (instance.exports.main as () => unknown)();
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const view = new DataView(memory.buffer);
  const base = view.getUint32(ALLOC_LOG_STATE_ADDR, true);
  const cap = view.getUint32(ALLOC_LOG_STATE_ADDR + 4, true);
  const live = view.getUint32(ALLOC_LOG_STATE_ADDR + 8, true);
  const tombs = view.getUint32(ALLOC_LOG_STATE_ADDR + 12, true);
  // A table exists whenever the program allocated anything at all; a
  // scalar-replaced program (zero allocations) leaves the cells zeroed.
  if (base !== 0 && cap !== 0) {
    let liveEntries = 0;
    for (let slot = 0; slot < cap; slot++) {
      const entry = base + slot * ALLOC_LOG_ENTRY_SIZE;
      const ptr = view.getUint32(entry, true);
      if (ptr !== 0 && ptr !== 0xffffffff) liveEntries += 1;
    }
    assert.equal(liveEntries, live, "the live cell and the entries disagree");
  }
  return { ret, live, tombs };
}

/** Assert the ONLY error is `code` whose message contains `part`. */
function expectOneError(source: string, code: string, part: string): void {
  const errs = errorsOf(source);
  assert.ok(
    errs.length === 1 && errs[0]!.code === code && errs[0]!.message.includes(part),
    `expected exactly one ${code} '${part}', got: ${JSON.stringify(errs)}`,
  );
}

describe("synthesized Clone: the deep copy", () => {
  it("answers a value sharing no heap object: a write to one leaves the other unchanged", async () => {
    const r = await run(`
      struct P { nums: Array[i32], tag: string }
      fn main() -> i32 {
        let p = P { nums: [10, 20, 30], tag: "a" };
        let mut c = p.clone();
        c.nums.set(0, 99);
        c.tag = "b";
        return p.nums.get(0) * 100 + c.nums.get(0);
      }
    `);
    // The original still reads 10, the clone 99: the element buffer is the
    // copy's own.
    assert.equal(r.ret, 1099);
    assert.equal(r.liveObjects, 0);
  });

  it("clones a struct with a closure-free member list, an enum with payloads and the Option instance", async () => {
    const r = await run(`
      struct P { x: i32 }
      enum Shape { Point(P, i32), Unit }
      fn main() -> i32 {
        let s = Shape.Point(P { x: 5 }, 7);
        let c = s.clone();
        let mut hits = 0;
        match c {
          Shape.Point(p, n) => { hits += p.x + n; }
          Shape.Unit => { hits += 100; }
        }
        let o = Some(P { x: 3 });
        let oc = o.clone();
        if oc == o { hits += 1; }
        if Shape.Unit != c { hits += 1; }
        return hits;
      }
    `);
    assert.equal(r.ret, 14);
    assert.equal(r.liveObjects, 0);
  });

  it("clones a generic instance and a tuple of composites", async () => {
    const r = await run(`
      struct Pair[T, U] { first: T, second: Array[U] }
      struct P { x: i32 }
      fn main() -> i32 {
        let g = Pair[i32, string] { first: 1, second: ["a", "b"] };
        let c = g.clone();
        let t = (P { x: 4 }, 5);
        let tc = t.clone();
        return c.first + c.second.len() + tc.0.x * 10 + tc.1;
      }
    `);
    assert.equal(r.ret, 48);
    assert.equal(r.liveObjects, 0);
  });

  it("clones a value struct and an inline enum flat", async () => {
    const r = await run(`
      value struct Vec2i { a: i32, b: i32 }
      enum Mode { On, Off(i32) }
      fn main() -> i32 {
        let v = Vec2i { a: 3, b: 4 };
        let vc = v.clone();
        let m = Mode.Off(9);
        let mc = m.clone();
        let mut hits = 0;
        match mc {
          Mode.On => { hits += 100; }
          Mode.Off(n) => { hits += n; }
        }
        return vc.a * 100 + vc.b + hits;
      }
    `);
    assert.equal(r.ret, 313);
    assert.equal(r.liveObjects, 0);
  });

  it("clones a self-referential shape by name-resolved walks", async () => {
    const r = await run(`
      struct Node { depth: i32, next: Option[Node] }
      fn main() -> i32 {
        let a = Node { depth: 1, next: Some(Node { depth: 2, next: None }) };
        let c = a.clone();
        let inner = c.next.unwrapOr(Node { depth: 0, next: None });
        let aInner = a.next.unwrapOr(Node { depth: 0, next: None });
        return aInner.depth * 10 + inner.depth;
      }
    `);
    assert.equal(r.ret, 22);
    assert.equal(r.liveObjects, 0);
  });

  it("clones scalars, strings and Bytes (the flat and the retained leaves)", async () => {
    const r = await run(`
      fn main() -> i32 {
        let x = 5;
        let y = x.clone();
        let s = "ab".clone();
        let b = "abc".intoBytes();
        let cb = b.clone();
        return x + y + s.len() + cb.len();
      }
    `);
    assert.equal(r.ret, 15);
    assert.equal(r.liveObjects, 0);
  });

  it("a deep copy of a Map clones its elements: a write through the copy misses the original", async () => {
    const r = await run(`
      fn main() -> i32 {
        let mut m: Map[string, Array[i32]] = Map.new();
        m.set("a", [1, 2]);
        m.set("b", [3]);
        let c = m.clone();
        let mut ca = c.get("a").unwrapOr([0]);
        ca.set(0, 99);
        let origA = m.get("a").unwrapOr([0]).get(0);
        let cloneA = c.get("a").unwrapOr([0]).get(0);
        return origA * 100 + cloneA;
      }
    `);
    assert.equal(r.ret, 199);
    assert.equal(r.liveObjects, 0);
  });

  it("a deep copy of an Array of composites clones its elements", async () => {
    const r = await run(`
      struct P { x: i32 }
      fn main() -> i32 {
        let xs = [P { x: 1 }, P { x: 2 }];
        let mut c = xs.clone();
        c.set(0, P { x: 99 });
        return xs.get(0).x * 100 + c.get(0).x;
      }
    `);
    assert.equal(r.ret, 199);
    assert.equal(r.liveObjects, 0);
  });

  it("a Set of composites clones its elements (the copy keys the same)", async () => {
    const r = await run(`
      struct P { x: i32, s: string }
      fn main() -> i32 {
        let mut s1: Set[P] = Set.new();
        s1.add(P { x: 1, s: "a" });
        let c = s1.clone();
        let mut hits = 0;
        if c.has(P { x: 1, s: "a" }) { hits += 1; }
        if s1.has(P { x: 1, s: "a" }) { hits += 1; }
        return hits;
      }
    `);
    assert.equal(r.ret, 2);
    assert.equal(r.liveObjects, 0);
  });

  it("satisfies a `T: Clone` bound through the synthesized impl", async () => {
    const r = await run(`
      struct P { x: i32, nums: Array[i32] }
      fn dup[T: Clone](x: T) -> T { x.clone() }
      fn main() -> i32 {
        let p = P { x: 7, nums: [1] };
        let c = dup(p);
        return c.x + c.nums.len();
      }
    `);
    assert.equal(r.ret, 8);
    assert.equal(r.liveObjects, 0);
  });
});

describe("the alloc log counts the copies", () => {
  it("three clones of P add three struct blocks and not one string buffer", async () => {
    const { ret, tombs } = await runWithLog(`
      struct P { x: i32, s: string }
      fn main() -> i32 {
        let p = P { x: 1, s: "hello" };
        let c1 = p.clone();
        let c2 = p.clone();
        let c3 = p.clone();
        return c1.x + c2.x + c3.x + p.x;
      }
    `);
    assert.equal(ret, 4);
    // Three blocks live and die here: the three clones. The source P itself
    // dissolves into frame slots (the escape promotion's whole-value move
    // widening: its value only feeds field reads and the clone calls' arg
    // copies), so its block never exists — before the widening this was
    // four. The string is retained at every copy (immutable, so sharing IS
    // the deep copy) — a copied string would still show as seven.
    assert.equal(tombs, 3);
  });

  it("the copy owns a fresh element buffer: two structs, two buffers", async () => {
    const { ret, tombs } = await runWithLog(`
      struct Hold { nums: Array[i32] }
      fn main() -> i32 {
        let h = Hold { nums: [10, 20, 30] };
        let c = h.clone();
        return c.nums.get(1);
      }
    `);
    assert.equal(ret, 20);
    // Three blocks: the clone's struct, the ORIGINAL element buffer, and the
    // clone's OWN fresh buffer — a shallow copy of the array field would
    // tomb two. The source struct h dissolves into frame slots (the escape
    // promotion's whole-value move widening; before it this was four).
    assert.equal(tombs, 3);
  });

  it("the copy's Map answers after the original's death, its elements its own", async () => {
    const { ret, tombs } = await runWithLog(`
      fn main() -> i32 {
        let c: Map[string, Array[i32]];
        {
          let mut m: Map[string, Array[i32]] = Map.new();
          m.set("a", [1, 2]);
          m.set("b", [3]);
          c = m.clone();
        }
        let a = c.get("a").unwrapOr([0]);
        return c.len() * 100 + a.get(0);
      }
    `);
    // The original's table, entries and element arrays died with the block;
    // the clone answers with its own.
    assert.equal(ret, 201);
    // The two sides' tables and entries, plus every element array the deep
    // copy rebuilt.
    assert.equal(tombs, 7);
  });
});

describe("the never-copy shapes refuse with their own wording", () => {
  it("a struct with a closure field refuses naming the field and the two ways out", () => {
    expectOneError(
      `
      struct H { f: (i32) -> i32 }
      fn main() -> i32 {
        let h = H { f: fn(x) => x + 1 };
        let c = h.clone();
        return c.f(1);
      }
    `,
      "E0230",
      "field 'f' of type '(i32) -> i32' does not carry the copy law (closures and function values never copy)",
    );
    expectOneError(
      `
      struct H { f: (i32) -> i32 }
      fn main() -> i32 {
        let h = H { f: fn(x) => x + 1 };
        let c = h.clone();
        return c.f(1);
      }
    `,
      "E0230",
      "write a user 'impl Clone for H' to define the copy yourself, or change the field's type",
    );
  });

  it("an enum payload that never copy refuses naming the variant", () => {
    expectOneError(
      `
      enum H { Node((i32) -> i32), Tip }
      fn main() -> i32 {
        let h = H.Tip;
        let c = h.clone();
        return 0;
      }
    `,
      "E0230",
      "the payload of variant 'Node' of type '(i32) -> i32' does not carry the copy law",
    );
  });

  it("a bare closure refuses: the value is its environment", () => {
    expectOneError(
      `
      fn main() -> i32 {
        let f = fn(x: i32) -> i32 { x + 1 };
        let g = f.clone();
        return f(1);
      }
    `,
      "E0230",
      "closures and function values never copy",
    );
  });

  it("a Weak reference refuses: upgrade first", () => {
    expectOneError(
      `
      struct Sensor { reading: i32 }
      fn main() -> i32 {
        let sensor = Sensor { reading: 1 };
        let w = Weak.new(sensor);
        let c = w.clone();
        return 0;
      }
    `,
      "E0230",
      "a weak reference never copies",
    );
  });

  it("a slice refuses: the view borrows, it does not own", () => {
    expectOneError(
      `
      fn main() -> i32 {
        let xs = [1, 2, 3];
        let s = xs[0..2];
        let c = s.clone();
        return c.len();
      }
    `,
      "E0230",
      "a slice is a borrowed view",
    );
  });

  it("a trait object refuses: Clone must be the trait's own requirement or a declared supertrait", () => {
    expectOneError(
      `
      trait Greet { fn hi(self) -> string }
      struct W {}
      impl Greet for W { fn hi(self) -> string { "hi" } }
      fn main() -> i32 {
        let d = W {} as dyn Greet;
        let c = d.clone();
        return 0;
      }
    `,
      "E0230",
      "a trait object is Clone only when its trait declares Clone as a supertrait",
    );
  });

  it("a Clone supertrait's object upcasts and clones through the boxed-result vtable", async () => {
    const result = compile(`
      trait Persistent: Clone {
        fn stamp(self) -> i32;
      }
      struct Seal { n: i32 }
      impl Clone for Seal {
        fn clone(self) -> Self {
          return Seal { n: self.n + 1 };
        }
      }
      impl Persistent for Seal {
        fn stamp(self) -> i32 { return self.n; }
      }
      fn main() -> i32 {
        let d: dyn Persistent = Seal { n: 10 };
        let c = (d as dyn Clone).clone();
        let mut acc = d.stamp();
        match c {
          s: Seal => { acc = acc * 10 + s.n; }
          _ => { acc = -1; }
        }
        return acc;
      }
    `);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.wasm);
    let stdout = "";
    const instance = await instantiateRho(result.wasm!.slice(), (t) => {
      stdout += t;
    });
    const main = instance.exports.main as () => number | bigint;
    const liveObjects = instance.exports.__rho_live_objects as () => number;
    // stamp 10; the upcast's clone answers a fresh Seal n=11: 10*10+11 = 111.
    assert.equal(main(), 111);
    assert.equal(liveObjects(), 0);
  });

  it("a fixed array receiver refuses: assignment is already the member-wise copy", () => {
    expectOneError(
      `
      fn main() -> i32 {
        let arr: [i32; 3] = [1, 2, 3];
        let c = arr.clone();
        return c.toArray().len();
      }
    `,
      "E0230",
      "a fixed array is an inline group of non-heap members",
    );
  });

  it("a collection of never-copy elements refuses naming the element law", () => {
    expectOneError(
      `
      fn main() -> i32 {
        let xs = [fn(x: i32) -> i32 { x }];
        let c = xs.clone();
        return c.len();
      }
    `,
      "E0230",
      "element type '(i32) -> i32' does not carry the copy law (closures and function values never copy)",
    );
  });
});

describe("the user impl wins", () => {
  it("a user impl Clone overrides the synthesized walk", async () => {
    // The impl answers a one-element array whatever the field holds — the
    // impl is the only law the call reads.
    const r = await run(`
      struct S { a: Array[i32] }
      impl Clone for S {
        fn clone(self) -> S { S { a: [42] } }
      }
      fn main() -> i32 {
        let s = S { a: [1] };
        let c = s.clone();
        return c.a.get(0);
      }
    `);
    assert.equal(r.ret, 42);
    assert.equal(r.liveObjects, 0);
  });

  it("a user impl Clone makes a closure-field struct cloneable", async () => {
    // The acceptance's second half: the refusal above turns into a pass
    // once the impl takes over — it decides what sharing the field means.
    const r = await run(`
      struct H { f: (i32) -> i32, n: i32 }
      impl Clone for H {
        fn clone(self) -> H { H { f: self.f, n: self.n + 1 } }
      }
      fn main() -> i32 {
        let h = H { f: fn(x) => x + 1, n: 1 };
        let c = h.clone();
        return c.f(1) * 10 + c.n;
      }
    `);
    assert.equal(r.ret, 22);
    assert.equal(r.liveObjects, 0);
  });

  it("one synthesis per type: two clone sites share the one walk", () => {
    const checked = check(`
      struct P { x: i32 }
      fn main() -> i32 {
        let a = P { x: 1 };
        let c1 = a.clone();
        let c2 = a.clone();
        return c1.x + c2.x;
      }
    `);
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    assert.equal(checked.cloneDefaults.size, 1);
    assert.ok(checked.cloneDefaults.has("P"));
  });

  it("a module that never clones a type emits no copy (the size law)", () => {
    const checked = check(`
      struct P { x: i32 }
      fn main() -> i32 {
        let p = P { x: 1 };
        return p.x;
      }
    `);
    assert.equal(checked.ok, true);
    assert.equal(checked.cloneDefaults.size, 0, "no clone site, no synthesized deep copy");
  });

  it("a user impl keeps the synthesized copy out of the module", () => {
    const checked = check(`
      struct P { x: i32 }
      impl Clone for P {
        fn clone(self) -> P { P { x: self.x * 2 } }
      }
      fn main() -> i32 {
        let a = P { x: 1 };
        let c = a.clone();
        return c.x;
      }
    `);
    assert.equal(checked.ok, true, JSON.stringify(checked.diagnostics));
    assert.equal(checked.cloneDefaults.size, 0);
  });
});
