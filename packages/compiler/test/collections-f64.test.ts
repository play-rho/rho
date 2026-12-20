import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, verifyRcBalance } from "../src/index.js";

// f64 values inside the built-in collections: Array elements and Map values
// (and the Option[f64] payload map_get materializes). The collection runtime
// is slot-width monomorphized (see the slot-law notes in wasm/emit.ts): f64
// slots are 8 bytes like the i64 ones, carried by the `8f`-suffixed variants
// with f64 params/results, so every program here must instantiate, run, return
// the exact expected result, and leak nothing.
//
// The law pinned below: an f64 slot round-trips its bits exactly. Equality
// against a literal (0.1, 1e300, 5e-324) only holds when the same double comes
// back, and 1.0 / x distinguishes -0.0 from 0.0. NaN payloads are unobservable
// from inside the language (every comparison on NaN is false), so the NaN law
// the tests can pin is NaN-ness: a stored NaN reads back as a NaN (`x != x`,
// every comparison false, arithmetic on it stays NaN). The Wasm F64_LOAD /
// F64_STORE pair the runtime uses is bit-preserving, so nothing on the
// collection path canonicalizes; what an engine does to the payload of a
// freshly computed NaN (0.0 / 0.0) is outside this runtime's contract.
//
// Map keys and Set elements stay non-float: `checkHashable` rejects f64
// (floats have no fixed bit pattern to hash — two NaNs or ±0.0 would compare
// equal but hash differently), and those rejection tests are pinned here too.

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

/** Every f64 program checks its result in-program (main returns i32): 1 = hold. */
function expectMain(source: string): void {
  it(
    source.split("\n").filter((l) => l.trim() && !l.trim().startsWith("//"))[0]?.trim() ?? "main",
    async () => {
      const { value, liveObjects, rcOk } = await runMain(source);
      assert.equal(BigInt(value), 1n, "expected the program's own check to hold");
      assert.equal(liveObjects, 0, "leaked objects");
      assert.equal(rcOk, true);
    },
  );
}

function expectCheckError(source: string, messagePart: string): void {
  it(`rejects: ${messagePart}`, () => {
    const result = check(source);
    assert.equal(result.ok, false, "expected a type error");
    assert.ok(
      result.diagnostics.some((d) => d.message.includes(messagePart)),
      `expected a diagnostic mentioning ${JSON.stringify(messagePart)}, got ${JSON.stringify(result.diagnostics)}`,
    );
  });
}

describe("f64 values in collections", () => {
  describe("Array[f64]", () => {
    expectMain(`
      // push + get ride the 8-byte f64 slot (the 8f variants)
      fn main() -> i32 {
        let mut a: Array[f64] = array_new();
        a.push(1.5);
        if a.get(0) == 1.5 { 1 } else { 0 }
      }
    `);

    expectMain(`
      fn main() -> i32 {
        let mut a: Array[f64] = array_new();
        a.push(1.0);
        a.set(0, 2.75);
        a.push(4.5);
        let p = a.pop();
        if a.get(0) == 2.75 && p == 4.5 && a.len() == 1 { 1 } else { 0 }
      }
    `);

    expectMain(`
      // exact-bit law: 0.1 round-trips only unchanged
      fn main() -> i32 {
        let mut a: Array[f64] = array_new();
        a.push(0.1);
        a.set(0, a.get(0) + 0.0);
        if a.get(0) == 0.1 { 1 } else { 0 }
      }
    `);

    expectMain(`
      // magnitudes that a 4-byte slot could never hold
      fn main() -> i32 {
        let mut a: Array[f64] = array_new();
        a.push(1e300);
        a.push(-1e300);
        let s = a.get(0) + a.get(1);
        if s == 0.0 && a.get(0) == 1e300 && a.get(1) == -1e300 { 1 } else { 0 }
      }
    `);

    expectMain(`
      // the smallest subnormal (5e-324) survives unchanged; halving it flushes to 0
      fn main() -> i32 {
        let mut a: Array[f64] = array_new();
        a.push(5e-324);
        let x = a.get(0);
        if x == 5e-324 && x > 0.0 && x / 2.0 == 0.0 { 1 } else { 0 }
      }
    `);

    expectMain(`
      // -0.0 keeps its sign through the slot: only 1.0 / x tells it from 0.0
      fn main() -> i32 {
        let mut a: Array[f64] = array_new();
        a.push(-0.0);
        a.push(0.0);
        let nz = 1.0 / a.get(0);
        let pz = 1.0 / a.get(1);
        if nz != pz && nz < pz && a.get(0) == 0.0 && a.get(1) == 0.0 { 1 } else { 0 }
      }
    `);

    expectMain(`
      // NaN law: a stored NaN reads back as a NaN — self-inequality holds and
      // every comparison is false; arithmetic on it stays NaN
      fn main() -> i32 {
        let mut a: Array[f64] = array_new();
        a.push(0.0 / 0.0);
        let x = a.get(0);
        let y = x + 1.0;
        if x != x && !(x == x) && !(x < 1.0) && !(x > 1.0) && !(x <= 1.0) && !(x >= 1.0) && y != y { 1 } else { 0 }
      }
    `);

    expectMain(`
      // growth past the initial capacity takes the bulk memory.copy path and
      // must not disturb any bit pattern
      fn main() -> i32 {
        let mut a: Array[f64] = array_new();
        let mut i = 0;
        while i < 100 {
          a.push(0.1 + i as f64);
          i += 1;
        }
        let mut ok = a.len() == 100;
        let mut j = 0;
        while j < a.len() {
          if a.get(j) != 0.1 + j as f64 { ok = false; }
          j += 1;
        }
        if ok { 1 } else { 0 }
      }
    `);

    expectMain(`
      // for over Array[f64]: the loop var carries the wide slot
      fn main() -> i32 {
        let mut a: Array[f64] = array_new();
        a.push(1.5);
        a.push(-0.25);
        let mut s = 0.0;
        for x in a { s += x; }
        if s == 1.25 { 1 } else { 0 }
      }
    `);

    expectMain(`
      // an Array[f64] argument iterates with the wide get in a helper
      fn sum(xs: Array[f64]) -> f64 {
        let mut s = 0.0;
        for x in xs { s += x; }
        s
      }
      fn main() -> i32 {
        let mut a: Array[f64] = array_new();
        a.push(4294967296.5);
        a.push(-4294967296.5);
        if sum(a) == 0.0 && a.len() == 2 { 1 } else { 0 }
      }
    `);

    expectMain(`
      // set() overwrites without disturbing the neighbors
      fn main() -> i32 {
        let mut a: Array[f64] = array_new();
        a.push(1.0);
        a.push(2.0);
        a.set(1, 5e-324);
        if a.get(0) == 1.0 && a.get(1) == 5e-324 { 1 } else { 0 }
      }
    `);
  });

  describe("Map[string, f64]", () => {
    expectMain(`
      fn main() -> i32 {
        let mut m: Map[string, f64] = map_new();
        m.set("a", 1.5);
        if match m.get("a") { Some(v) => v == 1.5, None => false } { 1 } else { 0 }
      }
    `);

    expectMain(`
      // missing key: the Option's f64 payload stays out of the Some path
      fn main() -> i32 {
        let mut m: Map[string, f64] = map_new();
        m.set("a", 1.5);
        if match m.get("zz") { Some(v) => v == v, None => true } { 1 } else { 0 }
      }
    `);

    expectMain(`
      // overwrite updates the wide value in place
      fn main() -> i32 {
        let mut m: Map[string, f64] = map_new();
        m.set("a", 1.0);
        m.set("a", 9.9e99);
        if match m.get("a") { Some(v) => v == 9.9e99, None => false } { 1 } else { 0 }
      }
    `);

    expectMain(`
      fn main() -> i32 {
        let mut m: Map[string, f64] = map_new();
        m.set("a", 5.5);
        m.set("b", 6.5);
        let r1 = m.remove("a");
        let r2 = m.remove("zz");
        let b = match m.get("b") { Some(v) => v == 6.5, None => false };
        if r1 && !r2 && b && !m.has("a") && m.len() == 1 { 1 } else { 0 }
      }
    `);

    expectMain(`
      // keys() snapshot of a wide-valued map: narrow keys off the 24-byte stride
      fn main() -> i32 {
        let mut m: Map[string, f64] = map_new();
        m.set("a", 1.5);
        m.set("b", 2.5);
        let ks = m.keys();
        let mut s = 0.0;
        let mut n = 0;
        for k in ks { s += match m.get(k) { Some(v) => v, None => 0.0 }; n += 1; }
        if s == 4.0 && n == 2 { 1 } else { 0 }
      }
    `);

    expectMain(`
      // values() snapshot carries the f64 entries; NaN stays NaN in the copy
      fn main() -> i32 {
        let mut m: Map[string, f64] = map_new();
        m.set("a", 0.0 / 0.0);
        let vs = m.values();
        let mut nan = false;
        for v in vs { if v != v { nan = true; } }
        if nan && vs.len() == 1 { 1 } else { 0 }
      }
    `);

    expectMain(`
      // growth past the initial 8 slots rehashes the wide-value table
      fn main() -> i32 {
        let mut m: Map[string, f64] = map_new();
        let mut i = 0;
        while i < 40 {
          m.set("key-\${i}", 0.5 + i as f64);
          i += 1;
        }
        let mut s = 0.0;
        let mut n = 0;
        for k in m.keys() { s += match m.get(k) { Some(v) => v, None => 0.0 }; n += 1; }
        if n == 40 && s == 800.0 { 1 } else { 0 }
      }
    `);
  });

  describe("Map[K, f64] with non-string keys", () => {
    expectMain(`
      fn main() -> i32 {
        let mut m: Map[i32, f64] = map_new();
        m.set(3, 7.5);
        let had = m.has(3);
        let gone = m.remove(3);
        let v = match m.get(3) { Some(x) => x, None => 0.0 };
        if had && gone && !m.has(3) && v == 0.0 { 1 } else { 0 }
      }
    `);

    expectMain(`
      // -0.0 keeps its sign through a map value slot
      fn main() -> i32 {
        let mut m: Map[i32, f64] = map_new();
        m.set(1, -0.0);
        let nz = 1.0 / match m.get(1) { Some(v) => v, None => 1.0 };
        if nz < 0.0 { 1 } else { 0 }
      }
    `);

    expectMain(`
      // i64 keys over an f64-valued table: the 8-byte key halves and the
      // 24-byte value stride compose (keys8 + _v8 snapshot path)
      fn main() -> i32 {
        let mut m: Map[i64, f64] = map_new();
        m.set(4294967297i64, 1.5);
        m.set(-1i64, 2.5);
        let mut hitBig = false;
        let mut hitNeg = false;
        for k in m.keys() {
          if k == 4294967297i64 { hitBig = true; }
          if k == -1i64 { hitNeg = true; }
        }
        let v = match m.get(4294967297i64) { Some(x) => x, None => 0.0 };
        if hitBig && hitNeg && v == 1.5 && m.len() == 2 { 1 } else { 0 }
      }
    `);

    expectMain(`
      // bool keys with f64 values: the narrow-key, wide-value layout again
      fn main() -> i32 {
        let mut m: Map[bool, f64] = map_new();
        m.set(true, 0.1);
        m.set(false, -0.1);
        let t = match m.get(true) { Some(v) => v, None => 0.0 };
        let f = match m.get(false) { Some(v) => v, None => 0.0 };
        if t == 0.1 && f == -0.1 && m.len() == 2 { 1 } else { 0 }
      }
    `);
  });

  describe("boxed f64 payloads inside collections", () => {
    expectMain(`
      // a heap payload keeps the enum boxed (the array holds pointers): the
      // inline law refuses collection slots for a qualifying enum (E0223)
      enum Hold {
        Wide(f64),
        Tagged(string),
      }
      fn main() -> i32 {
        let mut a: Array[Hold] = array_new();
        a.push(Hold.Wide(1.5));
        a.push(Hold.Tagged("7"));
        let mut ok = true;
        let mut n = 0;
        for h in a {
          match h {
            Wide(v) => { if v != 1.5 { ok = false; } }
            Tagged(t) => { if str_len(t) != 1 { ok = false; } }
          }
          n += 1;
        }
        if ok && n == 2 { 1 } else { 0 }
      }
    `);

    expectMain(`
      // Option[f64] itself: Some's payload rides the 8-byte slot unchanged.
      // The collection row moved to the boxed-wrapper spelling — the inline
      // law refuses Option[f64] slots (E0223), so the wrapper holds the
      // values and 'get' composes the inline Option over the read.
      struct WideOpt { v: Option[f64] }
      fn pick(o: Option[f64]) -> f64 {
        match o { Some(v) => v, None => 0.0 }
      }
      fn main() -> i32 {
        let mut a: Array[WideOpt] = array_new();
        a.push(WideOpt { v: Some(0.1) });
        a.push(WideOpt { v: None });
        if pick(a.get(0).v) == 0.1 && pick(a.get(1).v) == 0.0 { 1 } else { 0 }
      }
    `);

    expectMain(`
      // Option[f64] from map_get: the payload store goes through the f64 slot
      fn main() -> i32 {
        let mut m: Map[string, f64] = map_new();
        m.set("k", 0.1);
        if match m.get("k") { Some(v) => v == 0.1, None => false } { 1 } else { 0 }
      }
    `);
  });

  describe("f64 stays out of the hashable positions", () => {
    expectCheckError(
      `fn main() -> i32 { let s: Set[f64] = set_new(); 1 }`,
      "Set elements: 'f64' cannot be hashed — a float's bit pattern is not its value (0.0 and -0.0 compare equal, NaN is not even equal to itself)",
    );
    expectCheckError(
      `fn main() -> i32 { let m: Map[f64, i32] = map_new(); 1 }`,
      "Map keys: 'f64' cannot be hashed — a float's bit pattern is not its value (0.0 and -0.0 compare equal, NaN is not even equal to itself)",
    );
  });
});
