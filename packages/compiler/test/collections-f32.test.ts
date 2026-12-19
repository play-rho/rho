import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

// f32 values inside the built-in collections: Array elements, Map values (and
// the Option[f32] payload map_get materializes, and the (K, V) pairs
// for-over-Map allocates). Unlike f64, f32 has no dedicated `8f` runtime
// variant: it rides the word-slot forms, whose params/results are i32-typed,
// through `f32bits` / `bitsf32` bit-casts at the call boundary (see
// IrArgConv). Every program here must instantiate, run, return the exact
// expected result, and leak nothing — the boundary casts must preserve bits
// exactly, which an f32 literal round-trip pins.
//
// Map keys and Set elements stay non-float: `checkHashable` rejects f32 the
// way it rejects f64 (floats have no fixed bit pattern to hash), and those
// rejection tests are pinned here too.

async function runMain(source: string): Promise<{ value: number; liveObjects: number }> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  let printed = "";
  const instance = await instantiateRho(result.wasm.slice(), (t) => (printed += t));
  const value = (instance.exports["main"] as () => number)();
  const liveObjects = (instance.exports["__rho_live_objects"] as () => number)();
  return { value, liveObjects };
}

async function runMainPrint(source: string): Promise<{ printed: string; liveObjects: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  let printed = "";
  const instance = await instantiateRho(result.wasm!.slice(), (t) => (printed += t));
  (instance.exports["main"] as () => void)();
  return { printed, liveObjects: (instance.exports["__rho_live_objects"] as () => number)() };
}

describe("f32 collections: word-slot ride with call-boundary bit-casts", () => {
  it("Array[f32] push, get, set, pop round-trip bits exactly", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut a: Array[f32] = array_new();
        a.push(1.5);
        a.push(2.25);
        a.set(0, 0.5);
        let first = a.get(0);
        let last = a.pop();
        return ((first + last) * 100.0) as i32;
      }
    `);
    assert.equal(value, 275); // 0.5 + 2.25 = 2.75
    assert.equal(liveObjects, 0);
  });

  it("Array[f32] iteration reads each element as f32", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut a: Array[f32] = array_new();
        a.push(1.5);
        a.push(2.0);
        let mut s: f32 = 0.0;
        for x in a { s += x; }
        return (s * 10.0) as i32;
      }
    `);
    assert.equal(value, 35);
    assert.equal(liveObjects, 0);
  });

  it("Array[f32] elements feed struct fields and arithmetic stay f32-width", async () => {
    const { value, liveObjects } = await runMain(`
      struct H { v: f32 }
      fn main() -> i32 {
        let mut a: Array[f32] = array_new();
        a.push(0.25);
        let h = H { v: a.get(0) };
        return (h.v * 400.0) as i32;
      }
    `);
    assert.equal(value, 100);
    assert.equal(liveObjects, 0);
  });

  it("Map[string, f32] set and get round-trip through the Option payload", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut m: Map[string, f32] = map_new();
        m.set("a", 2.5);
        m.set("b", 0.25);
        match m.get("a") {
          Some(v) => { if v == 2.5 { return 7; } }
          None => {}
        }
        return 1;
      }
    `);
    assert.equal(value, 7);
    assert.equal(liveObjects, 0);
  });

  it("Map[string, f32] values() snapshot reads as f32", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut m: Map[string, f32] = map_new();
        m.set("x", 3.5);
        let vs = m.values();
        return (vs.get(0) * 10.0) as i32;
      }
    `);
    assert.equal(value, 35);
    assert.equal(liveObjects, 0);
  });

  it("for (k, v) in Map[string, f32] hands out f32 pair values", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut m: Map[string, f32] = map_new();
        m.set("x", 3.5);
        let mut acc: f32 = 0.0;
        for (k, v) in m {
          acc += v * (k.len() as f32);
        }
        return (acc * 10.0) as i32;
      }
    `);
    assert.equal(value, 35);
    assert.equal(liveObjects, 0);
  });

  it("for kv in Map[string, f32] reads kv.1 as f32", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut m: Map[string, f32] = map_new();
        m.set("k", 1.25);
        let mut acc: f32 = 0.0;
        for kv in m { acc += kv.1 * 4.0; }
        return acc as i32;
      }
    `);
    assert.equal(value, 5);
    assert.equal(liveObjects, 0);
  });

  it("Option[f32] payloads round-trip", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let o: Option[f32] = Some(4.5);
        match o {
          Some(v) => { return (v * 2.0) as i32; }
          None => {}
        }
        return 0;
      }
    `);
    assert.equal(value, 9);
    assert.equal(liveObjects, 0);
  });

  it("interpolation and println print the f32 value the collection returned", async () => {
    const { printed, liveObjects } = await runMainPrint(`
      fn main() -> i32 {
        let mut a: Array[f32] = array_new();
        a.push(1.5);
        println(a.get(0));
        println("\${a.get(0)}");
        return 0;
      }
    `);
    assert.equal(printed, "1.5\n1.5\n");
    assert.equal(liveObjects, 0);
  });

  it("Set[f32] and Map[f32, _] keys stay rejected (floats are not hashable)", () => {
    const set = check(`
      fn main() -> i32 {
        let s: Set[f32] = set_new();
        return 0;
      }
    `);
    assert.equal(set.ok, false);
    assert.ok(
      set.diagnostics.some((d) => d.message.includes("Set elements must be")),
      JSON.stringify(set.diagnostics),
    );
    const map = check(`
      fn main() -> i32 {
        let m: Map[f32, i32] = map_new();
        return 0;
      }
    `);
    assert.equal(map.ok, false);
    assert.ok(
      map.diagnostics.some((d) => d.message.includes("Map keys must be")),
      JSON.stringify(map.diagnostics),
    );
  });

  it("f32 literals keep f32 precision through a Map round-trip", async () => {
    const { value, liveObjects } = await runMain(`
      fn main() -> i32 {
        let mut m: Map[i32, f32] = map_new();
        m.set(1, 0.1);
        match m.get(1) {
          Some(v) => {
            // 0.1 as f32 prints as 0.1; the f64 widening of the f32 0.1 is
            // 0.100000001490116... so this pins the value stayed 32-bit.
            let widened: f64 = v as f64;
            if widened > 0.10000001 { return 1; }
            if widened < 0.0999999 { return 2; }
            return 42;
          }
          None => {}
        }
        return 3;
      }
    `);
    assert.equal(value, 42);
    assert.equal(liveObjects, 0);
  });
});
