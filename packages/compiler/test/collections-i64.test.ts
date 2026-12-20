import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, verifyRcBalance } from "../src/index.js";

// i64 values inside the built-in collections: Array elements, Map values and
// hash-table snapshot entries. The collection runtime is word-slot
// monomorphized (8-byte slots and i64 params for the `8`-suffixed variants,
// see the slot-law notes in wasm/emit.ts), so every program here must
// instantiate, run, return the exact 64-bit values, and leak nothing.
//
// Values deliberately span the 2^32 boundary: a 4-byte slot law would
// silently truncate them (and previously failed Wasm validation outright).

const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runMain(source: string): Promise<{ value: number | bigint; liveObjects: number; rcOk: boolean }> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);

  const { instance } = await WebAssembly.instantiate(result.wasm.slice(), IMPORTS);
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  const liveObjects = live();
  return { value, liveObjects, rcOk: result.rcVerify!.ok };
}

function expectMain(source: string, want: number | bigint): void {
  it(
    source.split("\n").filter((l) => l.trim() && !l.trim().startsWith("//"))[0]?.trim() ?? "main",
    async () => {
      const { value, liveObjects, rcOk } = await runMain(source);
      assert.equal(BigInt(value), BigInt(want));
      assert.equal(liveObjects, 0, "leaked objects");
      assert.equal(rcOk, true);
    },
  );
}

describe("i64 values in collections", () => {
  describe("Array[i64]", () => {
    expectMain(`
      fn main() -> i64 {
        let mut a: Array[i64] = array_new();
        a.push(4294967297i64);
        a.get(0)
      }
    `, 4294967297n);

    expectMain(`
      fn main() -> i64 {
        let mut a: Array[i64] = array_new();
        a.push(1i64);
        a.set(0, 5000000000i64);
        a.get(0)
      }
    `, 5000000000n);

    expectMain(`
      fn main() -> i64 {
        let mut a: Array[i64] = array_new();
        a.push(9223372036854775807i64);
        a.pop()
      }
    `, 9223372036854775807n);

    expectMain(`
      // min and max i64 ride the wide slots unchanged
      fn main() -> i64 {
        let mut a: Array[i64] = array_new();
        a.push(9223372036854775807i64);
        a.push(-9223372036854775807i64);
        a.get(0) + a.get(1)
      }
    `, 0n);

    expectMain(`
      // len and element arithmetic across the 2^32 boundary
      fn main() -> i32 {
        let mut a: Array[i64] = array_new();
        a.push(4294967297i64);
        a.push(-1i64);
        let cur = a.get(0);
        a.set(0, cur + 4294967296i64);
        let v = a.get(0) + a.get(1);
        if v == 8589934592i64 && a.len() == 2 { 1 } else { 0 }
      }
    `, 1);

    expectMain(`
      // growth past the initial capacity takes the bulk memory.copy path
      fn main() -> i64 {
        let mut a: Array[i64] = array_new();
        let mut i: i64 = 1;
        while i <= 100 {
          a.push(i * 1000000000i64);
          i += 1;
        }
        let mut s: i64 = 0;
        let mut j = 0;
        while j < a.len() { s += a.get(j); j += 1; }
        s
      }
    `, 5050000000000n);

    expectMain(`
      // for over Array[i64]: the loop var carries the full width
      fn main() -> i64 {
        let mut a: Array[i64] = array_new();
        a.push(4000000000i64);
        a.push(5000000000i64);
        let mut sum: i64 = 0;
        for x in a { sum += x; }
        sum
      }
    `, 9000000000n);

    expectMain(`
      // an Array[i64] argument iterates with the wide get in a helper
      fn sum(xs: Array[i64]) -> i64 {
        let mut s: i64 = 0;
        for x in xs { s += x; }
        s
      }
      fn main() -> i64 {
        let mut a: Array[i64] = array_new();
        a.push(4294967297i64);
        a.push(-4294967297i64);
        sum(a)
      }
    `, 0n);
  });

  describe("Map[string, i64]", () => {
    expectMain(`
      fn main() -> i64 {
        let mut m: Map[string, i64] = map_new();
        m.set("a", 4294967297i64);
        match m.get("a") { Some(v) => v, None => 0i64 }
      }
    `, 4294967297n);

    expectMain(`
      fn main() -> i64 {
        let mut m: Map[string, i64] = map_new();
        m.set("a", 4294967297i64);
        let had = m.has("a");
        let gone = m.remove("a");
        let after = match m.get("a") { Some(v) => v, None => 0i64 };
        if had && gone && after == 0i64 && !m.has("a") { 1i64 } else { 0i64 }
      }
    `, 1n);

    expectMain(`
      fn main() -> i64 {
        let mut m: Map[string, i64] = map_new();
        m.set("a", 1i64);
        m.set("b", 4294967297i64);
        let ks = m.keys();
        let mut s: i64 = 0;
        for k in ks { let v = match m.get(k) { Some(x) => x, None => 0i64 }; s += v; }
        s
      }
    `, 4294967298n);

    expectMain(`
      fn main() -> i64 {
        let mut m: Map[string, i64] = map_new();
        m.set("a", 4294967297i64);
        let vs = m.values();
        let mut s: i64 = 0;
        for v in vs { s += v; }
        s
      }
    `, 4294967297n);

    expectMain(`
      // missing key: the Option's i64 payload stays out of the Some path
      fn main() -> i64 {
        let mut m: Map[string, i64] = map_new();
        m.set("a", 4294967297i64);
        match m.get("zz") { Some(v) => v, None => 7i64 }
      }
    `, 7n);

    expectMain(`
      // overwrite updates the wide value in place
      fn main() -> i64 {
        let mut m: Map[string, i64] = map_new();
        m.set("a", 1i64);
        m.set("a", 9223372036854775807i64);
        match m.get("a") { Some(v) => v, None => 0i64 }
      }
    `, 9223372036854775807n);

    expectMain(`
      // growth past the initial 8 slots rehashes the wide-value table
      fn main() -> i64 {
        let mut m: Map[string, i64] = map_new();
        let mut i = 0;
        while i < 40 {
          m.set("key-\${i}", 1000000000000i64 + i as i64);
          i += 1;
        }
        let mut s: i64 = 0;
        for k in m.keys() { let v = match m.get(k) { Some(x) => x, None => 0i64 }; s += v; }
        s
      }
    `, 40000000000780n);
  });

  describe("Map[i64, ...] keys", () => {
    expectMain(`
      // hash correctness: keys equal mod 2^32 must not collide — the FNV
      // hash stages the full 8 bytes and lookups compare both halves
      fn main() -> i64 {
        let mut m: Map[i64, i64] = map_new();
        m.set(1i64, 10i64);
        m.set(4294967297i64, 20i64);
        let a = match m.get(1i64) { Some(v) => v, None => 0i64 };
        let b = match m.get(4294967297i64) { Some(v) => v, None => 0i64 };
        a + b
      }
    `, 30n);

    expectMain(`
      fn main() -> i64 {
        let mut m: Map[i64, string] = map_new();
        m.set(4294967297i64, "big");
        m.set(-9223372036854775807i64, "min");
        let a = match m.get(4294967297i64) { Some(s) => s.len(), None => 0 };
        let b = match m.get(-9223372036854775807i64) { Some(s) => s.len(), None => 0 };
        (a * 10 + b) as i64
      }
    `, 33n);

    expectMain(`
      // keys equal mod 2^32 (-1 and 4294967295 share the low half) stay
      // distinct through remove too: only the hi half tells them apart
      fn main() -> i64 {
        let mut m: Map[i64, i64] = map_new();
        m.set(-1i64, 10i64);
        m.set(4294967295i64, 20i64);
        let a = match m.get(-1i64) { Some(v) => v, None => 0i64 };
        let b = match m.get(4294967295i64) { Some(v) => v, None => 0i64 };
        m.remove(-1i64);
        let after = match m.get(-1i64) { Some(v) => v, None => 0i64 };
        let still = match m.get(4294967295i64) { Some(v) => v, None => 0i64 };
        a + b + after + still
      }
    `, 50n);

    expectMain(`
      fn main() -> i32 {
        let mut m: Map[i64, i32] = map_new();
        m.set(4294967297i64, 7);
        let h1 = m.has(4294967297i64);
        let h2 = m.has(1i64);
        let r = m.remove(4294967297i64);
        let h3 = m.has(4294967297i64);
        if h1 && !h2 && r && !h3 { 1 } else { 0 }
      }
    `, 1);

    expectMain(`
      // for over Map[i64, i64].keys(): i64 keys snapshot through the wide
      // key path and the wide-value table stride
      fn main() -> i64 {
        let mut m: Map[i64, i64] = map_new();
        m.set(4000000000i64, 1i64);
        m.set(5000000000i64, 2i64);
        let ks = m.keys();
        let mut s: i64 = 0;
        for k in ks { s += k; }
        s
      }
    `, 9000000000n);

    expectMain(`
      // 40 i64-keyed entries drive rehash growth on the wide table
      fn main() -> i64 {
        let mut m: Map[i64, i64] = map_new();
        let mut i: i64 = 0;
        while i < 40 {
          m.set(4000000000i64 + i, i * 2i64);
          i += 1;
        }
        let a = match m.get(4000000000i64) { Some(v) => v, None => 0i64 };
        let b = match m.get(4000000039i64) { Some(v) => v, None => 0i64 };
        m.len() as i64 * 1000000000i64 + a + b
      }
    `, 40000000078n);
  });

  describe("Set[i64]", () => {
    expectMain(`
      fn main() -> i64 {
        let mut s: Set[i64] = set_new();
        s.add(4294967297i64);
        s.add(4294967297i64);
        if s.has(4294967297i64) && s.len() == 1 { 4294967297i64 } else { 0i64 }
      }
    `, 4294967297n);

    expectMain(`
      fn main() -> i64 {
        let mut s: Set[i64] = set_new();
        s.add(4294967297i64);
        s.add(1i64);
        let r = s.remove(1i64);
        if r && s.has(4294967297i64) && !s.has(1i64) && s.len() == 1 { 4294967297i64 } else { 0i64 }
      }
    `, 4294967297n);

    expectMain(`
      // for over Set[i64]: the snapshot rides the 8-byte key field
      fn main() -> i64 {
        let mut s: Set[i64] = set_new();
        s.add(4000000000i64);
        s.add(5000000000i64);
        let mut sum: i64 = 0;
        for x in s { sum += x; }
        sum
      }
    `, 9000000000n);

    expectMain(`
      fn main() -> i64 {
        let mut s: Set[i64] = set_new();
        s.add(1i64);
        s.add(4294967297i64);
        let mut n: i64 = 0;
        for x in s { n += 1; }
        n
      }
    `, 2n);
  });

  describe("boxed i64 payloads inside collections", () => {
    expectMain(`
      // a heap payload keeps the enum boxed (the array holds pointers): the
      // inline law refuses collection slots for a qualifying enum (E0223),
      // so the boxed twin carries the same value laws through the slots
      enum Hold {
        Big(i64),
        Tagged(string),
      }
      fn main() -> i64 {
        let mut a: Array[Hold] = array_new();
        a.push(Hold.Big(4294967297i64));
        a.push(Hold.Tagged("7"));
        let mut s: i64 = 0;
        for h in a {
          match h {
            Big(v) => { s += v; }
            Tagged(t) => { s += str_len(t) as i64; }
          }
        }
        s
      }
    `, 4294967298n);

    expectMain(`
      // Option[i64] payload stored by map_get rides the 8-byte enum slot
      fn pick(m: Map[string, i64]) -> i64 {
        match m.get("k") { Some(v) => v, None => 0i64 }
      }
      fn main() -> i64 {
        let mut m: Map[string, i64] = map_new();
        m.set("k", 4294967297i64);
        pick(m) * 2 + pick(m)
      }
    `, 12884901891n);
  });
});
