import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile } from "../src/index.js";

// byte values inside the built-in collections: Array elements and Map values
// (and the Option[byte] payload map_get materializes). The two containers
// take DIFFERENT rows on purpose, and the pair below pins the split:
//
// - Array[byte] storage is byte-packed (one byte per element), so its
//   helpers carry the `1` suffix (see slotSuffix in lower/shared.ts);
// - a map's value rides a full hash-table slot, so a byte value is a scalar
//   WORD: the map runtime carries no byte-packed set/get row, and a map
//   lowering through the `1` row names bodies that do not exist — the emit
//   refused the whole module with `call to 'rho_map_set1' has no function
//   index`. Map values name their width through mapValueSuffix (byte rides
//   the unsuffixed word row with vHeap = 0, i64 `8`, f64 `8f`), the table
//   itself through wideSlotSuffix (byte keeps the word-slot layout), and the
//   snapshot helpers keep the `1` row for their byte-packed RESULT arrays
//   (rho_map_keys1 / rho_map_values1).
//
// Every program here must instantiate, run, return the exact expected byte
// values, and leak nothing.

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

/** Every byte program checks its result in-program (main returns i32). */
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

describe("byte values in collections", () => {
  describe("Array[byte]", () => {
    expectMain(`
      // the byte-packed storage row's own turf: push + get round-trip 0 and 255
      fn main() -> i32 {
        let mut a: Array[byte] = Array.new();
        a.push(0 as byte);
        a.push(255 as byte);
        if a.get(0) == (0 as byte) && a.get(1) == (255 as byte) { 1 } else { 0 }
      }
    `, 1);
  });

  describe("Map[string, byte]", () => {
    expectMain(`
      // set + get round trip (this module refused to emit before the cure)
      fn main() -> i32 {
        let mut m: Map[string, byte] = Map.new();
        m.set("a", 7 as byte);
        match m.get("a") { Some(v) => v as i32, None => -1 }
      }
    `, 7);

    expectMain(`
      // the edges survive exactly: 0 stays 0, 255 stays 255 (a width or sign
      // mishap on the word slot would show here)
      fn main() -> i32 {
        let mut m: Map[string, byte] = Map.new();
        m.set("zero", 0 as byte);
        m.set("max", 255 as byte);
        let z = match m.get("zero") { Some(v) => v as i32, None => -1 };
        let x = match m.get("max") { Some(v) => v as i32, None => -1 };
        z * 1000 + x
      }
    `, 255);

    expectMain(`
      // overwrite updates the word slot in place
      fn main() -> i32 {
        let mut m: Map[string, byte] = Map.new();
        m.set("a", 1 as byte);
        m.set("a", 9 as byte);
        match m.get("a") { Some(v) => v as i32, None => -1 }
      }
    `, 9);

    expectMain(`
      // missing key: the None path leaves the byte out
      fn main() -> i32 {
        let mut m: Map[string, byte] = Map.new();
        m.set("a", 7 as byte);
        match m.get("zz") { Some(v) => v as i32, None => 42 }
      }
    `, 42);

    expectMain(`
      // has, remove, gone
      fn main() -> i32 {
        let mut m: Map[string, byte] = Map.new();
        m.set("a", 7 as byte);
        let had = m.has("a");
        let gone = m.remove("a");
        if had && gone && !m.has("a") && m.get("a").isNone() { 1 } else { 0 }
      }
    `, 1);

    expectMain(`
      // growth past the initial 8 slots rehashes the word-slot table
      fn main() -> i32 {
        let mut m: Map[string, byte] = Map.new();
        let mut i = 0;
        while i < 40 {
          m.set("key-\${i}", i as byte);
          i += 1;
        }
        let mut s = 0;
        for v in m.values() { s += v as i32; }
        if m.len() == 40 && s == 780 { 1 } else { 0 }
      }
    `, 1);

    expectMain(`
      // values(): the byte-packed snapshot row (rho_map_values1) reads the
      // word-slot table
      fn main() -> i32 {
        let mut m: Map[string, byte] = Map.new();
        m.set("x", 10 as byte);
        m.set("y", 20 as byte);
        let vs = m.values();
        let mut s = 0;
        for v in vs { s += v as i32; }
        if vs.len() == 2 && s == 30 { 1 } else { 0 }
      }
    `, 1);

    expectMain(`
      // keys() + get per key
      fn main() -> i32 {
        let mut m: Map[string, byte] = Map.new();
        m.set("a", 1 as byte);
        m.set("b", 2 as byte);
        let mut s = 0;
        for k in m.keys() { s += match m.get(k) { Some(v) => v as i32, None => 100 }; }
        s
      }
    `, 3);

    expectMain(`
      // pair iteration walks the word row (rho_ht_val)
      fn main() -> i32 {
        let mut m: Map[string, byte] = Map.new();
        m.set("a", 3 as byte);
        m.set("bb", 4 as byte);
        let mut s = 0;
        for (k, v) in m { s += v as i32 * k.len(); }
        s
      }
    `, 11);

    expectMain(`
      // a map literal rides the same word-slot rows
      fn main() -> i32 {
        let m: Map[string, byte] = { "a": 1 as byte, "b": 255 as byte };
        let a = match m.get("a") { Some(v) => v as i32, None => -1 };
        let b = match m.get("b") { Some(v) => v as i32, None => -1 };
        a + b
      }
    `, 256);

    expectMain(`
      // Map.new(n) prealloc keeps the word-slot layout while it grows
      fn main() -> i32 {
        let mut m: Map[string, byte] = Map.new(16);
        let mut i = 0;
        while i < 32 {
          m.set("k\${i}", i as byte);
          i += 1;
        }
        match m.get("k31") { Some(v) => { if v == (31 as byte) && m.len() == 32 { 1 } else { 0 } }, None => -1 }
      }
    `, 1);
  });

  describe("Map[byte, ...] keys", () => {
    expectMain(`
      // byte keys + byte values: both ride the word rows, the snapshot stays
      // byte-packed (rho_map_keys1)
      fn main() -> i32 {
        let mut m: Map[byte, byte] = Map.new();
        m.set(1 as byte, 10 as byte);
        m.set(2 as byte, 20 as byte);
        let mut s = 0;
        for k in m.keys() { s += match m.get(k) { Some(v) => v as i32, None => 0 }; }
        s
      }
    `, 30);

    expectMain(`
      // byte keys with string values: the value side stays untouched
      fn main() -> i32 {
        let mut m: Map[byte, string] = Map.new();
        m.set(2 as byte, "two");
        match m.get(2 as byte) { Some(s) => { if s == "two" && m.len() == 1 { 1 } else { 0 } }, None => 0 }
      }
    `, 1);
  });

  describe("Map[P, byte] composite keys", () => {
    expectMain(`
      // a composite key stages through the _c row; the byte value rides it
      struct P { a: i32, b: i32 }
      fn main() -> i32 {
        let mut m: Map[P, byte] = Map.new();
        m.set(P { a: 1, b: 2 }, 5 as byte);
        match m.get(P { a: 1, b: 2 }) { Some(v) => v as i32, None => -1 }
      }
    `, 5);
  });
});
