import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
import type { IrModule } from "../src/ir.js";

/**
 * The no-snapshot iteration law, white-box: a `for` over a string, a Set or
 * a Map's flat `(k, v)` pattern allocates NOTHING — the loop walks the
 * string's own bytes or the table's own slots, so the pay-for-what-you-use
 * rule holds for the most common loops. The whole-pair `for kv in m` form
 * used to be the one honest exception — the loop variable was a heap tuple,
 * one allocation per iteration — but escape promotion dissolves the pair
 * into frame slots when it never escapes the body, so today every
 * iteration-only form allocates nothing, and the pinned exception is the
 * ESCAPING one: a body that hands the pair on (an array push) keeps
 * exactly the one heap tuple per iteration.
 */

/** Every heap allocation shape an iteration lane must never emit. */
function heapAllocations(ir: IrModule, fnName: string): number {
  let n = 0;
  const walk = (instrs: { k: string }[]): void => {
    for (const ins of instrs) {
      if (ins.k === "allocStruct" || ins.k === "allocEnum" || ins.k === "allocClosure") n++;
      if (ins.k === "call" && (ins as { func?: string }).func === "rho_alloc") n++;
      for (const key of ["then", "else", "body", "condInstrs"] as const) {
        const sub = (ins as unknown as Record<string, { k: string }[] | undefined>)[key];
        if (sub !== undefined) walk(sub);
      }
    }
  };
  const fn = ir.funcs.find((f) => f.name === fnName);
  assert.ok(fn !== undefined, `function ${fnName} missing from the IR`);
  if (fn.extern !== undefined) return 0;
  walk(fn.body);
  return n;
}

/** Compile (with RC balance verified), run main, and check the leak count. */
async function runMain(source: string, expected: number | bigint): Promise<void> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm!.slice(), () => {});
  const value = (instance.exports["main"] as () => number | bigint)();
  if (typeof expected === "bigint" || typeof value === "bigint") {
    assert.equal(BigInt(value), BigInt(expected));
  } else {
    assert.equal(value, expected);
  }
  assert.equal(
    (instance.exports["__rho_live_objects"] as () => number)(),
    0,
    "program must end with zero live objects",
  );
}

describe("iteration allocates nothing: the no-snapshot law", () => {
  it("a string loop allocates nothing and decodes in place", async () => {
    const src = `
      fn count(s: string) -> i32 {
        let mut n = 0;
        for c in s {
          n += 1;
        }
        return n;
      }
      fn main() -> i32 {
        count("hello wörld! ünïcode")
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.ir !== undefined);
    assert.equal(heapAllocations(result.ir, "count"), 0, "a string loop must not allocate");
    await runMain(src, 20);
  });

  it("a Set loop allocates nothing — heap elements ride the per-iteration dup", async () => {
    const src = `
      fn count(s: Set[string]) -> i32 {
        let mut n = 0;
        for e in s {
          n += e.len();
        }
        return n;
      }
      fn main() -> i32 {
        let mut s: Set[string] = Set.new();
        s.add("alpha");
        s.add("beta");
        s.add("alpha");
        count(s)
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.ir !== undefined);
    assert.equal(heapAllocations(result.ir, "count"), 0, "a Set loop must not allocate");
    await runMain(src, 9);
  });

  it("a Map's flat (k, v) loop allocates nothing", async () => {
    const src = `
      fn count(m: Map[string, string]) -> i32 {
        let mut n = 0;
        for (k, v) in m {
          n += k.len() + v.len();
        }
        return n;
      }
      fn main() -> i32 {
        let mut m: Map[string, string] = Map.new();
        m.set("alpha", "aa");
        m.set("beta", "bbb");
        count(m)
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.ir !== undefined);
    assert.equal(heapAllocations(result.ir, "count"), 0, "a flat Map loop must not allocate");
    await runMain(src, 14);
  });

  it("a wide-value map's flat loop allocates nothing (f64 and i64 values)", async () => {
    const src = `
      fn wide(m: Map[i32, f64], mi: Map[string, i64]) -> i32 {
        let mut n = 0;
        for (_, v) in m {
          n += v as i32;
        }
        for (_, w) in mi {
          n += w as i32;
        }
        return n;
      }
      fn main() -> i32 {
        let mut m: Map[i32, f64] = Map.new();
        m.set(1, 2.5);
        m.set(2, 3.5);
        let mut mi: Map[string, i64] = Map.new();
        mi.set("a", 40);
        mi.set("bb", 60);
        wide(m, mi)
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.ir !== undefined);
    assert.equal(heapAllocations(result.ir, "wide"), 0);
    await runMain(src, 105);
  });

  it("the whole-pair kv form allocates nothing (the pair dissolves into frame slots)", async () => {
    const src = `
      fn count(m: Map[string, i32]) -> i32 {
        let mut n = 0;
        for kv in m {
          n += kv.1;
        }
        return n;
      }
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("a", 3);
        m.set("bb", 7);
        count(m)
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.ir !== undefined);
    // The binding never escapes the body (the only mentions are the `kv.1`
    // read temp's bases), so escape promotion dissolves the pair: zero
    // allocations in the loop function. (The program-level count in main
    // adds the map itself; this pin is per-fn.)
    assert.equal(heapAllocations(result.ir, "count"), 0, "the non-escaping pair is dissolved");
    await runMain(src, 10);
  });

  it("an escaping pair body keeps exactly the one pair per iteration", async () => {
    const src = `
      fn collect(m: Map[string, i32]) -> i32 {
        let mut n = 0;
        let mut xs: Array[(string, i32)] = [];
        for kv in m {
          xs.push(kv);
          n += kv.1;
        }
        return n;
      }
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("a", 3);
        m.set("bb", 7);
        collect(m)
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.ir !== undefined);
    // The push consumes the pair — an escape the analysis refuses — so the
    // heap tuple stays and the body allocates exactly it per iteration.
    assert.equal(heapAllocations(result.ir, "collect"), 1, "the escaping pair is the one allocation");
    await runMain(src, 10);
  });

  it("a nested-pattern pair loop allocates nothing (both tuples dissolve)", async () => {
    const src = `
      fn count(m: Map[i32, (i32, i32)]) -> i32 {
        let mut n = 0;
        for (k, (a, b)) in m {
          n += k + a + b;
        }
        return n;
      }
      fn main() -> i32 {
        let mut m: Map[i32, (i32, i32)] = Map.new();
        m.set(1, (10, 2));
        m.set(2, (20, 3));
        count(m)
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.ir !== undefined);
    // The outer pair and the inner value tuple both die with the iteration
    // and never leave the body, so escape promotion takes both.
    assert.equal(heapAllocations(result.ir, "count"), 0);
    await runMain(src, 38);
  });

  it("a string loop over an index binding allocates nothing too", async () => {
    const src = `
      fn walk(s: string) -> i32 {
        let mut acc = 0;
        for i, c in s {
          acc += i + c as i32;
        }
        return acc;
      }
      fn main() -> i32 {
        walk("abc")
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.ir !== undefined);
    assert.equal(heapAllocations(result.ir, "walk"), 0);
    await runMain(src, 97 + (1 + 98) + (2 + 99));
  });
});
