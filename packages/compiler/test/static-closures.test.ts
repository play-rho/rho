import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The static-closures build (`EmitOptions.staticClosures`): a non-capturing
 * closure's value folds to an immortal pool address below the heap start —
 * the string-literal pool's law — so its creation performs no allocation and
 * its dup/drop churn is range-checked out. What the tests pin, in order: the
 * on build runs the same program with the same answer leak-free; the
 * allocation counters drop by exactly the non-capturing creations; the
 * off-build law (default == empty == explicit false, and a program with no
 * pool site builds byte-identically on and off); the refusals — capturing
 * closures, method values and trait-object boxes keep today's heap objects.
 */

/** The law kernel: one fnref, an array of functions, a barrier call, a
 * per-iteration non-capturing site (50 creations), one capturing site.
 * Answer: 10 + 6 + 6*50 + 101 = 417. Non-capturing creations: 52. */
const KERNEL = `
      fn apply(f: (i32) -> i32, x: i32) -> i32 {
          return f(x);
      }
      fn twice(x: i32) -> i32 { return x * 2; }
      fn main() -> i32 {
          let f = twice;
          let arr: Array[(i32) -> i32] = [f, fn(x: i32) -> i32 { x + 1 }];
          let mut acc = apply(arr[0], 5) + apply(arr[1], 5);
          for i in 0..50 {
              let g = fn(x: i32) -> i32 { x * 3 };
              acc += apply(g, 2);
          }
          let base = 100;
          let h = fn(x: i32) -> i32 { x + base };
          acc += apply(h, 1);
          return acc;
      }
`;

/** Capturing closures alone: the pool must never appear. */
const CAPTURE_ONLY = `
      fn apply(f: (i32) -> i32, x: i32) -> i32 {
          return f(x);
      }
      fn main() -> i32 {
          let mut acc = 0;
          let base = 40;
          let c = fn(x: i32) -> i32 { x + base };
          acc += apply(c, 2);
          return acc;
      }
`;

/** A trait-object box (`allocDyn`): the payload capture is real state, the
 * vtable base rides the fn-slot word — never a pool block. */
const DYN_BOX = `
      trait Area {
          fn area(self) -> i32;
      }
      struct Square { side: i32 }
      impl Area for Square {
          fn area(self) -> i32 { return self.side * self.side; }
      }
      fn main() -> i32 {
          let shape = Square { side: 6 } as dyn Area;
          return shape.area();
      }
`;

/** A method value over a value receiver: the receiver capture is real state
 * (the bound value rides the env, the value's type is `(i32) -> i32`). */
const METHOD_VALUE = `
      impl i32 {
          fn scaled(self, k: i32) -> i32 { return self * k; }
      }
      fn apply(f: (i32) -> i32, x: i32) -> i32 {
          return f(x);
      }
      fn main() -> i32 {
          let v = 6;
          let f = v.scaled;
          return apply(f, 7);
      }
`;

/** The composite-key path: a map keyed by value structs stages the
 * capture-less eq closure (`cfnref$`) the runtime dup/drops per probe. */
const MAP_COMPOSITE_KEY = `
      value struct Point { x: i32, y: i32 }
      fn main() -> i32 {
          let mut m: Map[Point, i32] = Map.new();
          m.set(Point { x: 1, y: 2 }, 10);
          m.set(Point { x: 3, y: 4 }, 20);
          let mut acc = m.get(Point { x: 1, y: 2 }).unwrapOr(0);
          m.set(Point { x: 1, y: 2 }, 15);
          acc += m.get(Point { x: 1, y: 2 }).unwrapOr(0) + m.get(Point { x: 3, y: 4 }).unwrapOr(0);
          return acc;
      }
`;

function compileWith(source: string, build: Record<string, unknown>) {
  const result = compile(source, { build });
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  return result;
}

async function runMain(source: string, build: Record<string, unknown> = {}): Promise<{ value: number | bigint; live: number }> {
  const result = compileWith(source, build);
  const instance = await instantiateRho(result.wasm!.slice());
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  assert.equal(live(), 0, "every heap object must be released");
  return { value, live: live() };
}

/** Total allocation-counter words after one `main` run (the counters
 * table's word 0 per function is that function's allocation count). */
async function allocationTotal(source: string, build: Record<string, unknown>): Promise<number> {
  let report: { counters: { base: number; funcs: string[] } } | undefined;
  const result = compileWith(source, {
    ...build,
    counters: true,
    onReport: (r: unknown) => { report = r as { counters: { base: number; funcs: string[] } }; },
  });
  assert.ok(report !== undefined, "the counters build must report its table");
  const instance = await instantiateRho(result.wasm!.slice());
  (instance.exports["main"] as () => unknown)();
  const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
  let total = 0;
  for (let i = 0; i < report.counters.funcs.length; i++) {
    total += view.getUint32(report.counters.base + 12 * i, true);
  }
  return total;
}

describe("static closures: the on build runs the plain semantics", () => {
  it("the law kernel answers identically on both builds, leak-free", async () => {
    const off = await runMain(KERNEL);
    const on = await runMain(KERNEL, { staticClosures: true });
    assert.equal(off.value, 417);
    assert.equal(on.value, off.value);
    assert.equal(on.live, 0);
  });

  it("a map keyed by value structs (the runtime's eq-closure path) answers identically", async () => {
    const off = await runMain(MAP_COMPOSITE_KEY);
    const on = await runMain(MAP_COMPOSITE_KEY, { staticClosures: true });
    assert.equal(off.value, 45);
    assert.equal(on.value, off.value);
  });

  it("the pool rides a threads build's layout too (the tier composes)", () => {
    const off = compileWith(KERNEL, { features: ["threads"] });
    const on = compileWith(KERNEL, { features: ["threads"], staticClosures: true });
    assert.ok(off.wasm!.length > 0);
    assert.ok(on.wasm!.length > off.wasm!.length, "the pool's data segment joins the threads build");
  });
});

describe("static closures: the allocation delta", () => {
  it("the counters drop by exactly the non-capturing creations (52 of 56)", async () => {
    const off = await allocationTotal(KERNEL, {});
    const on = await allocationTotal(KERNEL, { staticClosures: true });
    // 56 = the Array object + its element buffer + 1 fnref + 1 literal elem
    // + 50 per-iteration sites + 1 capturing closure. The on build folds the
    // 52 non-capturing creations to addresses, keeping the array pair and
    // the capturing closure.
    assert.equal(off, 56);
    assert.equal(on, 4);
    assert.equal(off - on, 52);
  });

  it("a capturing-only program allocates identically on both builds", async () => {
    const off = await allocationTotal(CAPTURE_ONLY, {});
    const on = await allocationTotal(CAPTURE_ONLY, { staticClosures: true });
    assert.equal(off, 1);
    assert.equal(on, off);
  });
});

describe("static closures: the off-build law", () => {
  it("default == empty build == explicit false, byte for byte", () => {
    const r1 = compileWith(KERNEL, {});
    const r2 = compile(KERNEL);
    assert.equal(r2.ok, true, JSON.stringify(r2.diagnostics));
    const r3 = compileWith(KERNEL, { staticClosures: false });
    assert.ok(Buffer.compare(Buffer.from(r1.wasm!), Buffer.from(r2.wasm!)) === 0);
    assert.ok(Buffer.compare(Buffer.from(r1.wasm!), Buffer.from(r3.wasm!)) === 0);
  });

  it("a program with no pool site builds byte-identically on and off", () => {
    for (const [label, src] of [
      ["capturing closure only", CAPTURE_ONLY],
      ["trait-object box only", DYN_BOX],
      ["method value only", METHOD_VALUE],
    ] as const) {
      const off = compileWith(src, {});
      const on = compileWith(src, { staticClosures: true });
      assert.ok(
        Buffer.compare(Buffer.from(off.wasm!), Buffer.from(on.wasm!)) === 0,
        `${label}: the on build must not move a byte when nothing folds`,
      );
    }
  });

  it("the on build differs from the off build when a site folds", () => {
    const off = compileWith(KERNEL, {});
    const on = compileWith(KERNEL, { staticClosures: true });
    assert.notEqual(Buffer.compare(Buffer.from(off.wasm!), Buffer.from(on.wasm!)), 0);
  });
});

describe("static closures: the refusals", () => {
  it("a trait-object box still allocates on the on build", async () => {
    const off = await allocationTotal(DYN_BOX, {});
    const on = await allocationTotal(DYN_BOX, { staticClosures: true });
    // The Square construction + the dyn box over it: two heap objects.
    assert.equal(off, 2);
    assert.equal(on, off);
    const plain = await runMain(DYN_BOX, { staticClosures: true });
    assert.equal(plain.value, 36);
  });

  it("a method value still allocates on the on build (the receiver capture is state)", async () => {
    const off = await allocationTotal(METHOD_VALUE, {});
    const on = await allocationTotal(METHOD_VALUE, { staticClosures: true });
    assert.equal(off, 1);
    assert.equal(on, off);
    const plain = await runMain(METHOD_VALUE, { staticClosures: true });
    assert.equal(plain.value, 42);
  });
});
