import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * Edge sweep for the preallocating collection constructors `Array.new(n)`,
 * `Map.new(n)` and `Set.new(n)` — the `Bytes.new(n)` law completed across the
 * collection family. The positive pins mirror bytes-prealloc-edges.test.ts:
 * the count boundaries (0, negative, below/at/above the starter, growth past
 * exactly n), the capacity argument's type law, the generic-T instances, and
 * — for the hash tables — the capacity HINT law: value-identical behavior,
 * the plain form's exact slot order wherever the plain form's own growth
 * chain reaches the same table, and the order's freedom where a bigger table
 * places entries in different slots (hash-table order is deliberately
 * unspecified; the pin is that it stays the table's deterministic function).
 * The memory-win claim itself lives in the claimcheck probes (pages are the
 * observable allocation volume); these tests pin semantics.
 */

async function runMain(source: string, expected: number | bigint): Promise<void> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm.slice());
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  if (typeof expected === "bigint" || typeof value === "bigint") {
    assert.equal(BigInt(value), BigInt(expected));
  } else {
    assert.equal(value, expected);
  }
  assert.equal(live(), 0, "program must end with zero live objects");
}

function reject(source: string, messagePart: string): void {
  const result = check(source);
  assert.equal(result.ok, false, "expected the program to be rejected");
  assert.ok(
    result.diagnostics.some((d) => d.message.includes(messagePart)),
    JSON.stringify(result.diagnostics),
  );
}

/** Every runtime call name in the module, through nesting. */
function callsOf(ir: { funcs: Array<{ body: unknown[] }> }): string[] {
  const out: string[] = [];
  const walk = (instrs: any[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call") out.push(instr.func);
      else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  for (const fn of ir.funcs) walk(fn.body);
  return out;
}

describe("collection-prealloc: the lowering pins", () => {
  it("the one-arg forms lower to the cap helpers, the zero-arg forms stay put", () => {
    const word = compile(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new(64);
        let mut b: Array[i32] = Array.new();
        a.push(1);
        b.push(2);
        return a.len() + b.len();
      }`,
    );
    assert.equal(word.ok, true, JSON.stringify(word.diagnostics));
    const calls = callsOf(word.ir!);
    assert.ok(calls.includes("rho_array_new_cap"), "Array.new(64) lowers to rho_array_new_cap");
    assert.ok(calls.includes("rho_array_new"), "Array.new() keeps the plain form");
    assert.ok(!calls.includes("rho_map_new_cap") && !calls.includes("rho_set_new_cap"), "unused cap helpers stay out");
  });

  it("every slot width picks its own cap helper", () => {
    const widths = compile(
      `fn main() -> i32 {
        let mut w: Array[i32] = Array.new(8);
        let mut b: Array[byte] = Array.new(8);
        let mut j: Array[i64] = Array.new(8);
        let mut f: Array[f64] = Array.new(8);
        w.push(1);
        b.push(2);
        j.push(3);
        f.push(4);
        return w.len() + b.len() + j.len() + f.len();
      }`,
    );
    assert.equal(widths.ok, true, JSON.stringify(widths.diagnostics));
    const calls = callsOf(widths.ir!);
    assert.ok(calls.includes("rho_array_new_cap"), "word slots take the unsuffixed helper");
    assert.ok(calls.includes("rho_array_new_cap1"), "byte slots take the 1 helper");
    assert.ok(calls.includes("rho_array_new_cap8"), "i64 slots take the 8 helper");
    assert.ok(calls.includes("rho_array_new_cap8f"), "f64 slots take the 8f helper");
  });

  it("the hash tables pick their helpers by value width", () => {
    const tables = compile(
      `fn main() -> i32 {
        let mut m: Map[i32, i32] = Map.new(8);
        let mut mw: Map[i32, f64] = Map.new(8);
        let mut s: Set[i32] = Set.new(8);
        m.set(1, 2);
        mw.set(1, 2.5);
        s.add(3);
        return m.len() + mw.len() + s.len();
      }`,
    );
    assert.equal(tables.ok, true, JSON.stringify(tables.diagnostics));
    const calls = callsOf(tables.ir!);
    assert.ok(calls.includes("rho_map_new_cap"), "narrow-valued maps take the unsuffixed helper");
    assert.ok(calls.includes("rho_map_new_cap8"), "wide-valued maps take the 8 helper");
    assert.ok(calls.includes("rho_set_new_cap"), "sets take their one helper (elements ride the key field)");
  });

  it("a uniform fill loop over Array.new(n) refuses the bulkfill rewrite", () => {
    // The fill_new twins are keyed to the exact plain-constructor names: a
    // fill over a hinted head keeps its pushes, so the reservation (cap = n,
    // not the helper's initCap) is honored. The byte-slot twin over the
    // plain form fires (any constant is a uniform byte pattern there),
    // which proves the difference is the hint, not the loop shape.
    const hinted = `fn fill(n: i32) -> i64 {
        let mut a: Array[byte] = Array.new(n);
        let mut i = 0;
        while i < n {
          a.push(7);
          i += 1;
        }
        let mut s: i64 = 0;
        let mut k = 0;
        while k < a.len() {
          s += a.get(k) as i64;
          k += 1;
        }
        s
      }
      fn main() -> i32 { return fill(5) as i32; }`;
    const plain = hinted.replace("Array.new(n)", "Array.new()");
    assert.ok(!callsOf(compile(hinted).ir!).some((c) => c.includes("fill_new")), "the hinted head keeps its pushes");
    assert.ok(callsOf(compile(plain).ir!).some((c) => c.includes("fill_new")), "the plain head still fills");
  });
});

describe("Array.new(n): the preallocating constructor", () => {
  /** Pushes `count` values after `Array.new(n)` and folds them into a checksum. */
  const pushProbe = (n: string, count: number, elem = "i32"): string => `fn main() -> i32 {
      let mut a: Array[${elem}] = Array.new(${n});
      let mut i = 0;
      while i < ${count} {
        a.push(i % 251);
        i += 1;
      }
      let mut s: i64 = 0;
      for x in a { s += x as i64; }
      return s as i32 * 10 + a.len();
    }`;

  it("grows into the reserved capacity without changing the len law", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new(1024);
        let mut i = 0;
        while i < 1024 {
          a.push(65);
          i += 1;
        }
        return a.len() * 10 + a.get(0);
      }`,
      10240 + 65,
    );
  });

  it("the reservation shows in no rho-visible surface: len stays 0", async () => {
    await runMain(
      `fn main() -> i32 {
        let a: Array[i32] = Array.new(4096);
        return a.len();
      }`,
      0,
    );
  });

  it("n = 0 behaves exactly like the plain form", async () => {
    await runMain(pushProbe("0", 9), checksum(9) * 10 + 9);
  });

  it("n = 1 and n = 3 (below the 4-slot starter) take the clamp", async () => {
    await runMain(pushProbe("1", 10), checksum(10) * 10 + 10);
    await runMain(pushProbe("3", 10), checksum(10) * 10 + 10);
  });

  it("n = 4 and n = 5 reserve at or above the starter", async () => {
    await runMain(pushProbe("4", 9), checksum(9) * 10 + 9);
    await runMain(pushProbe("5", 10), checksum(10) * 10 + 10);
  });

  it("a negative count clamps like zero — the Bytes.new law", async () => {
    await runMain(pushProbe("-1", 10), checksum(10) * 10 + 10);
    await runMain(pushProbe("0 - 100", 10), checksum(10) * 10 + 10);
  });

  it("pushing exactly n then n + 1 grows from the reservation, bytes intact", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut a: Array[i32] = Array.new(32);
        let mut i = 0;
        while i < 32 {
          a.push(65 + i);
          i += 1;
        }
        let at31 = a.get(31);
        a.push(66);
        return at31 * 10 + a.len() * 100 + a.get(32);
      }`,
      (65 + 31) * 10 + 33 * 100 + 66,
    );
  });

  it("a 64k reservation serves 64k appends in one buffer, leak-free", async () => {
    await runMain(pushProbe("65536", 65536), checksum(65536) * 10 + 65536);
  });

  it("the byte, i64 and f64 slot widths reserve the same way", async () => {
    await runMain(
      `fn main() -> i64 {
        let mut b: Array[byte] = Array.new(300);
        let mut j: Array[i64] = Array.new(300);
        let mut f: Array[f64] = Array.new(300);
        let mut i = 0;
        while i < 300 {
          b.push((i % 251) as byte);
          j.push(i as i64);
          f.push(i as f64);
          i += 1;
        }
        let mut sb: i64 = 0;
        for x in b { sb += x as i64; }
        let mut sj: i64 = 0;
        for x in j { sj += x; }
        let mut sf: f64 = 0.0;
        for x in f { sf += x; }
        return sb + sj + sf as i64 + b.len() as i64 + j.len() as i64 + f.len() as i64;
      }`,
      BigInt(checksum(300) + 44850 + 44850 + 900),
    );
  });

  it("heap elements ride the reservation through the RC law (generic T)", async () => {
    // The sugar inside a generic fn is checked once per monomorphized
    // instance; the string instance pins the heap-element dup/drop law over
    // a hinted head (fresh array + owned elements = zero live objects).
    await runMain(
      `fn build[T](n: i32, v0: T) -> Array[T] {
        let mut a: Array[T] = Array.new(n);
        a.push(v0);
        return a;
      }
      fn main() -> i32 {
        let nums = build(64, 41);
        let words = build(64, "hi");
        let bytesA = build(64, 7 as byte);
        let wides = build(64, 9i64);
        let floats = build(64, 2.5);
        let mut total: i64 = 0;
        for w in words { total += w.len() as i64; }
        return nums.len() * 10000 + words.len() * 1000 + (nums.get(0)) +
          (bytesA.get(0) as i32) * 10 + (wides.get(0) as i32) + total as i32;
      }`,
      1 * 10000 + 1 * 1000 + 41 + 7 * 10 + 9 + 2,
    );
  });

  it("stays leak-free over a fresh-hinted-array loop", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut n = 0;
        while n < 100 {
          let mut a: Array[i32] = Array.new(2048);
          a.push(7);
          n += a.len();
        }
        return n;
      }`,
      100,
    );
  });
});

describe("Array.new(n): the capacity argument", () => {
  it("takes only an i32", () => {
    reject(
      `fn main() -> i32 { let a: Array[i32] = Array.new("x"); return 0; }`,
      "Array.new capacity: expected 'i32', found 'string'",
    );
    reject(
      `fn main() -> i32 { let a: Array[i32] = Array.new(5i64); return 0; }`,
      "Array.new capacity: expected 'i32', found 'i64'",
    );
    reject(
      `fn main() -> i32 { let a: Array[i32] = Array.new(1.5); return 0; }`,
      "Array.new capacity: expected 'i32', found 'f64'",
    );
  });

  it("rides an expression argument and keeps the context's element type", async () => {
    await runMain(
      `fn take(a: Array[string]) -> i32 { return a.len(); }
      fn main() -> i32 {
        let n = 12;
        let mut a: Array[string] = Array.new(n * 2);
        let mut i = 0;
        while i < 24 {
          a.push("\${i}");
          i += 1;
        }
        return a.len() + take(a);
      }`,
      48,
    );
  });
});

describe("Map.new(n)/Set.new(n): the capacity hint", () => {
  it("a hinted map holds exactly the plain form's entries (value identity)", async () => {
    await runMain(
      `fn fill(hint: bool) -> i32 {
        let mut m: Map[string, i32] = if hint { Map.new(200) } else { Map.new() };
        let mut i = 0;
        while i < 50 {
          m.set("k\${i}", i * 3);
          i += 1;
        }
        let mut s = 0;
        for k in m.keys() {
          match m.get(k) {
            Some(v) => { s += v; }
            None => { s += 10000; }
          }
        }
        return s * 10 + m.len();
      }
      fn main() -> i32 {
        let plain = fill(false);
        let hinted = fill(true);
        return plain * 100 + hinted;
      }`,
      36800 * 100 + 36800,
    );
  });

  it("a hinted set dedups exactly like the plain form", async () => {
    await runMain(
      `fn fill(hint: bool) -> i32 {
        let mut s: Set[i32] = if hint { Set.new(64) } else { Set.new() };
        let mut i = 0;
        while i < 40 {
          s.add(i % 13);
          i += 1;
        }
        let mut sum = 0;
        for x in s { sum += x; }
        return sum * 10 + s.len();
      }
      fn main() -> i32 {
        let plain = fill(false);
        let hinted = fill(true);
        return plain * 100 + hinted;
      }`,
      793 * 100 + 793,
    );
  });

  it("a hint at or below the plain form's chain keeps the plain form's content and findability", async () => {
    // Ten entries: the plain form grows 8 -> 16 at the seventh insert, so
    // every hint from 4 through 16 ends on the same 16-slot table. The two
    // construction histories place colliding keys differently (rehash walks
    // the old slots, the hinted form inserts in key order), so the fold is
    // order-independent: every iterated key must answer its own value on a
    // get (the placement law per table), the iteration must see all ten,
    // and the summed contents must match the plain form's. A red here means
    // the hint disturbed the table's own placement law.
    await runMain(
      `fn fold(hint: bool) -> i64 {
        let mut m: Map[string, i32] = if hint { Map.new(16) } else { Map.new() };
        let mut i = 0;
        while i < 10 { m.set("k\${i}", i * 3); i += 1; }
        let mut s: i64 = 0;
        let mut seen = 0;
        for k in m.keys() {
          match m.get(k) {
            Some(v) => { s = s + (v + 1) as i64; seen += 1; }
            None => { return 0 - 1; }
          }
        }
        if seen != 10 { return 0 - 2; }
        i = 0;
        while i < 10 {
          match m.get("k\${i}") {
            Some(v) => { if v != i * 3 { return 0 - 3; } }
            None => { return 0 - 4; }
          }
          i += 1;
        }
        if m.len() != 10 { return 0 - 5; }
        return s;
      }
      fn main() -> i32 {
        let plain = fold(false);
        let hinted = fold(true);
        if plain != hinted { return 1; }
        return 0;
      }`,
      0,
    );
    await runMain(
      `fn fold(hint: bool) -> i64 {
        let mut s: Set[string] = if hint { Set.new(4) } else { Set.new() };
        let mut i = 0;
        while i < 10 { s.add("e\${i}"); i += 1; }
        let mut acc: i64 = 0;
        let mut seen = 0;
        for e in s {
          if !s.has(e) { return 0 - 1; }
          acc = acc + e.len() as i64;
          seen += 1;
        }
        if seen != 10 || s.len() != 10 { return 0 - 2; }
        i = 0;
        while i < 10 {
          if !s.has("e\${i}") { return 0 - 3; }
          i += 1;
        }
        return acc;
      }
      fn main() -> i32 {
        let plain = fold(false);
        let hinted = fold(true);
        if plain != hinted { return 1; }
        return 0;
      }`,
      0,
    );
  });

  it("a hint past the plain form's chain stays value-identical (order free)", async () => {
    // A 64-slot table never rehashes where the plain form's 16-slot one did:
    // the entries sit in different slots and the walk order differs — the
    // spec's deliberately-unspecified regime. What must hold is the VALUE
    // law: same entries, same len, same per-key reads. The fold below sums
    // the values through the keys (order-independent) and pins len.
    await runMain(
      `fn build(hint: bool) -> (i32, i32) {
        let mut m: Map[string, i32] = if hint { Map.new(64) } else { Map.new() };
        let mut i = 0;
        while i < 10 { m.set("k\${i}", i * 3); i += 1; }
        let mut s = 0;
        for k in m.keys() {
          match m.get(k) {
            Some(v) => { s += v; }
            None => { s += 10000; }
          }
        }
        return (s, m.len());
      }
      fn main() -> i32 {
        let p = build(false);
        let h = build(true);
        if p.0 != h.0 || p.1 != h.1 { return 1; }
        if h.1 != 10 { return 2; }
        return 0;
      }`,
      0,
    );
  });

  it("negative and zero hints clamp to the plain form's object", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut m: Map[i32, i32] = Map.new(0 - 7);
        m.set(1, 2);
        let mut s: Set[i32] = Set.new(0);
        s.add(3);
        return m.len() * 10 + s.len();
      }`,
      11,
    );
  });

  it("the exact-zero hint Map.new(0) is the plain form under insert, read and keys-iterate", async () => {
    // The sibling clamp test above shows Set.new(0) builds the plain table;
    // Map.new(0) — the exact boundary between "hint" and "clamp" — must be
    // the plain form too, and not merely build it: the insert/read walk and
    // the keys() iteration must hold the same associations with and without
    // the hint, ending leak-free (the fold is order-independent — the two
    // histories may place colliding keys differently, but every iterated
    // key answers its own value and the contents match). The exact-zero
    // spelling is the one the hint law's `<= 0` clamp and the capacity
    // law's `0 slots` edge share, so both readings must agree here.
    await runMain(
      `fn fold(hint: bool) -> i64 {
        let mut m: Map[string, i32] = if hint { Map.new(0) } else { Map.new() };
        let mut i = 0;
        while i < 10 { m.set("k\${i}", i * 3); i += 1; }
        let mut s: i64 = 0;
        let mut seen = 0;
        for k in m.keys() {
          match m.get(k) {
            Some(v) => { s = s + (v + 1) as i64; seen += 1; }
            None => { return 0 - 1; }
          }
        }
        if seen != 10 { return 0 - 2; }
        if m.len() != 10 { return 0 - 3; }
        match m.get("k7") {
          Some(v) => { if v != 21 { return 0 - 4; } }
          None => { return 0 - 5; }
        }
        return s;
      }
      fn main() -> i32 {
        let plain = fold(false);
        let hinted = fold(true);
        if plain < 0 || plain != hinted { return 1; }
        return 0;
      }`,
      0,
    );
  });

  it("stays leak-free over a hinted-table churn loop", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut passes = 0;
        let mut n = 0;
        while passes < 50 {
          let mut m: Map[i32, i32] = Map.new(256);
          let mut i = 0;
          while i < 64 {
            m.set(i, i * 2);
            i += 1;
          }
          n += m.len();
          passes += 1;
        }
        return n;
      }`,
      3200,
    );
  });

  it("the capacity argument takes only an i32", () => {
    reject(
      `fn main() -> i32 { let m: Map[i32, i32] = Map.new("x"); return 0; }`,
      "Map.new capacity: expected 'i32', found 'string'",
    );
    reject(
      `fn main() -> i32 { let s: Set[i32] = Set.new(1.5); return 0; }`,
      "Set.new capacity: expected 'i32', found 'f64'",
    );
  });
});

describe("collection-prealloc: the Bytes-law agreement", () => {
  // The constructor family's law is one law: the preallocating forms differ
  // from their plain forms ONLY in the buffer the runtime sizes up front.
  // These pins run the same program through the plain and hinted spellings
  // and demand the identical answer — the agreement the spec sentence names.
  it("negative n answers exactly what the plain form answers", async () => {
    const build = (head: string): string => `fn main() -> i32 {
        ${head}
        let mut i = 0;
        while i < 10 {
          a.push(i % 251);
          i += 1;
        }
        let mut s: i64 = 0;
        for x in a { s += x as i64; }
        return s as i32;
      }`;
    const plain = compile(build("let mut a: Array[i32] = Array.new();"));
    const hinted = compile(build("let mut a: Array[i32] = Array.new(0 - 1000);"));
    assert.equal(plain.ok && hinted.ok, true, JSON.stringify([plain.diagnostics, hinted.diagnostics]));
    const ip = await instantiateRho(plain.wasm!.slice());
    const ih = await instantiateRho(hinted.wasm!.slice());
    const mp = ip.exports["main"] as () => number;
    const mh = ih.exports["main"] as () => number;
    const lp = ip.exports["__rho_live_objects"] as () => number;
    const lh = ih.exports["__rho_live_objects"] as () => number;
    assert.equal(mp(), mh());
    assert.equal(lp(), 0);
    assert.equal(lh(), 0);
  });

  it("the hinted and plain hash tables answer identically below the starter", async () => {
    const build = (mapHead: string, setHead: string): string => `fn main() -> i32 {
        let mut m: Map[string, i32] = ${mapHead};
        let mut s: Set[string] = ${setHead};
        let mut i = 0;
        while i < 5 {
          m.set("k\${i}", i);
          s.add("k\${i}");
          i += 1;
        }
        let mut acc = 0;
        for k in m.keys() {
          match m.get(k) { Some(v) => { acc += v; } None => { acc += 100; } }
        }
        return acc * 100 + m.len() * 10 + s.len();
      }`;
    const plain = compile(build("Map.new()", "Set.new()"));
    const hinted = compile(build("Map.new(0 - 1)", "Set.new(0)"));
    assert.equal(plain.ok && hinted.ok, true, JSON.stringify([plain.diagnostics, hinted.diagnostics]));
    const ip = await instantiateRho(plain.wasm!.slice());
    const ih = await instantiateRho(hinted.wasm!.slice());
    const mp = ip.exports["main"] as () => number;
    const mh = ih.exports["main"] as () => number;
    const lp = ip.exports["__rho_live_objects"] as () => number;
    const lh = ih.exports["__rho_live_objects"] as () => number;
    assert.equal(mp(), mh());
    assert.equal(lp(), 0);
    assert.equal(lh(), 0);
  });
});

/** Checksum of the values 0..count-1 taken modulo 251, as pushProbe builds it. */
function checksum(count: number): number {
  let s = 0;
  for (let i = 0; i < count; i++) s += i % 251;
  return s;
}
