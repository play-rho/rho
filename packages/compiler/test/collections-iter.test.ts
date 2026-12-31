import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * Compile, statically verify RC balance, run `main`, and assert its return
 * value AND that the program ends with zero live objects. Every runtime test
 * in this file goes through here: iteration over collections is exactly the
 * kind of path where a dropped or double-held reference hides, so leak safety
 * is part of each assertion, not a separate test.
 */
async function runMain(
  source: string,
  expected: number | bigint,
  wantOutput?: string,
): Promise<string> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);

  let out = "";
  const instance = await instantiateRho(result.wasm.slice(), (t) => {
    out += t;
  });
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  if (typeof expected === "bigint" || typeof value === "bigint") {
    assert.equal(BigInt(value), BigInt(expected));
  } else {
    assert.equal(value, expected);
  }
  assert.equal(live(), 0, "program must end with zero live objects");
  if (wantOutput !== undefined) {
    assert.equal(out, wantOutput);
  }
  return out;
}

/** The std-rooted compile the bare primitive contracts run through. */
function rejectInStd(source: string, messagePart: string): void {
  const result = check(source, {
    path: "/toolchain/std/unit.rho",
    scopes: [
      {
        dir: "/toolchain",
        dependencies: [{ name: "std", root: "/toolchain/std" }],
      },
    ],
  });
  assert.equal(result.ok, false, "expected the program to be rejected");
  assert.ok(
    result.diagnostics.some((d) => d.message.includes(messagePart)),
    JSON.stringify(result.diagnostics),
  );
}

function reject(source: string, messagePart: string): void {
  const result = check(source);
  assert.equal(result.ok, false, "expected the program to be rejected");
  assert.ok(
    result.diagnostics.some((d) => d.message.includes(messagePart)),
    JSON.stringify(result.diagnostics),
  );
}

describe("collections: for over Set[T]", () => {
  it("iterates a Set[i32], visiting each element once", async () => {
    // 1 is added twice; the loop must see it once: 3 + 1 + 4 = 8.
    await runMain(
      `
      fn main() -> i32 {
        let mut s: Set[i32] = Set.new();
        s.add(3);
        s.add(1);
        s.add(4);
        s.add(1);
        let mut sum = 0;
        for x in s {
          sum += x;
        }
        return sum;
      }
    `,
      8,
    );
  });

  it("iterates a Set[string] without leaking the elements", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut s: Set[string] = Set.new();
        s.add("alpha");
        s.add("beta");
        s.add("alpha");
        let mut n = 0;
        for t in s {
          n += t.len();
        }
        return n;
      }
    `,
      9, // alpha (5) + beta (4); the second "alpha" is a no-op
    );
  });

  it("concatenates a Set[string] into one string, leak-free", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut s: Set[string] = Set.new();
        s.add("ab");
        s.add("cde");
        s.add("f");
        s.add("ab");
        let mut acc = "";
        for t in s {
          acc = acc + t;
        }
        return acc.len();
      }
    `,
      6, // ab + cde + f; the second "ab" is a no-op
    );
  });

  it("leaves an empty Set loop untouched", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let s: Set[i32] = Set.new();
        let mut n = 7;
        for x in s {
          n = 99;
        }
        return n;
      }
    `,
      7,
    );
  });

  it("adding an element the set already holds is a no-op, so the loop completes", async () => {
    // The fail-fast rule counts CHANGES (the modification counter moves only
    // when the table's content does): re-adding a held element bumps
    // nothing, so the walk never sees the generation move.
    await runMain(
      `
      fn main() -> i32 {
        let mut s: Set[i32] = Set.new();
        s.add(1);
        s.add(2);
        let mut count = 0;
        for x in s {
          s.add(x);
          count += 1;
        }
        return count * 100 + s.len();
      }
    `,
      202,
    );
  });

  it("a change after the last read (mutation before break) does not trap", async () => {
    // The check runs at the top of each iteration; a break after the last
    // read leaves no check to fail — the fail-fast rule, not prevention.
    // The added element is in the table when the loop is done.
    await runMain(
      `
      fn main() -> i32 {
        let mut s: Set[i32] = Set.new();
        s.add(1);
        let mut count = 0;
        for x in s {
          count += 1;
          s.add(9);
          break;
        }
        return count * 100 + s.len();
      }
    `,
      102,
    );
  });

  it("skips tombstones left by remove() (iteration = live elements only)", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut s: Set[i32] = Set.new();
        for i in 0..30 {
          s.add(i);
        }
        for i in 0..15 {
          s.remove(i);
        }
        let mut sum = 0;
        for x in s {
          sum += x;
        }
        return sum;
      }
    `,
      330, // 15 + 16 + ... + 29
    );
  });

  it("iterates a 10k-element Set in one pass, ending at zero live objects", async () => {
    await runMain(
      `
      fn main() -> i64 {
        let mut s: Set[i32] = Set.new();
        for i in 0..10000 {
          s.add(i);
        }
        let mut sum: i64 = 0;
        for x in s {
          sum += x as i64;
        }
        return sum;
      }
    `,
      49995000n,
    );
  });

  it("loops over a Set in a unit-returning function and prints each element", async () => {
    // `print` order follows hash-table order, which is unspecified, so both
    // orders are accepted; the leak check is the real point here.
    const a = await runMain(
      `
      fn walk(s: Set[string]) {
        for t in s {
          print(t.len());
        }
      }
      fn main() -> i32 {
        let mut s: Set[string] = Set.new();
        s.add("xy");
        s.add("z");
        walk(s);
        return 0;
      }
    `,
      0,
    );
    assert.ok(a === "21" || a === "12", `unexpected print order: ${JSON.stringify(a)}`);
  });
});

describe("collections: for over Bytes", () => {
  it("yields each byte, masked to 8 bits", async () => {
    // 300 pushes as byte 44 (300 & 255); 255 stays 255.
    await runMain(
      `
      fn main() -> i32 {
        let mut b = Bytes.new();
        b.push(10);
        b.push(20);
        b.push(30);
        b.push(255);
        b.push(300);
        let mut sum: i32 = 0;
        for v in b {
          sum += v as i32;
        }
        return sum;
      }
    `,
      359, // 10 + 20 + 30 + 255 + 44
    );
  });

  it("an empty Bytes buffer runs the loop zero times", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut b = Bytes.new();
        let mut n = 7;
        for v in b {
          n = 99;
        }
        return n;
      }
    `,
      7,
    );
  });

  it("appends made by the body do not extend the iteration", async () => {
    // Like array iteration, the element count is read once at loop entry;
    // bytes pushed by the body land in the buffer but are not visited by the
    // running loop.
    await runMain(
      `
      fn main() -> i64 {
        let mut b = Bytes.new();
        b.push(1);
        b.push(2);
        let mut sum: i64 = 0;
        for v in b {
          sum += v as i64;
          b.push(5);
        }
        return sum * 10 + b.len() as i64;
      }
    `,
      34n, // loop saw 1 + 2 = 3; the buffer holds 4 bytes afterwards
    );
  });
});

describe("collections: Map.keys() and Map.values()", () => {
  it("sum over keys() and values() is order-independent", async () => {
    await runMain(
      `
      fn main() -> i64 {
        let mut m: Map[i32, i32] = Map.new();
        m.set(4, 40);
        m.set(2, 20);
        m.set(9, 90);
        m.set(4, 41);
        let mut ks: i64 = 0;
        for k in m.keys() {
          ks += k as i64;
        }
        let mut vs: i64 = 0;
        for v in m.values() {
          vs += v as i64;
        }
        return ks * 1000 + vs;
      }
    `,
      15151n, // keys 4+2+9 = 15 (the overwritten 4 counts once), values 41+20+90 = 151
    );
  });

  it("keys() of a string-keyed map holds strong refs and leaks nothing", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("a", 5);
        m.set("bb", 7);
        m.set("ccc", 9);
        let mut sum = 0;
        for k in m.keys() {
          sum += k.len();
        }
        for v in m.values() {
          sum += v;
        }
        return sum;
      }
    `,
      27, // key lengths 1+2+3 = 6, values 5+7+9 = 21
    );
  });

  it("keys() contains the same multiset as an elementarily built sorted array", async () => {
    // Order is hash-table order and unspecified, so the check matches each
    // entry of a sorted expectation (built by pushing 0..9) exactly once.
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[i32, i32] = Map.new();
        for i in 0..10 {
          m.set(i, i * i);
        }
        let mut expected: Array[i32] = Array.new();
        for i in 0..10 {
          expected.push(i);
        }
        let ks = m.keys();
        if ks.len() != expected.len() {
          return 0;
        }
        let mut matches = 0;
        for e in expected {
          let mut seen = 0;
          for k in ks {
            if k == e {
              seen += 1;
            }
          }
          if seen == 1 {
            matches += 1;
          }
        }
        let mut vsum = 0;
        for v in m.values() {
          vsum += v;
        }
        if matches == 10 && vsum == 285 {
          1
        } else {
          0
        }
      }
    `,
      1,
    );
  });

  it("mutation during keys() iteration does not affect the snapshot", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[i32, i32] = Map.new();
        m.set(1, 10);
        m.set(2, 20);
        let mut count = 0;
        let mut sum = 0;
        for k in m.keys() {
          sum += k;
          m.set(100 + count, count);
          count += 1;
        }
        return count * 1000 + sum * 10 + m.len();
      }
    `,
      2034, // count 2, key sum 3, map grew to 4 entries (100, 101 added)
    );
  });

  it("an empty map yields empty keys() and values()", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let m: Map[string, i32] = Map.new();
        let mut n = 7;
        for k in m.keys() {
          n = 99;
        }
        for v in m.values() {
          n = 99;
        }
        return n;
      }
    `,
      7,
    );
  });

  it("keys() of a 10k map sums in one pass, ending at zero live objects", async () => {
    await runMain(
      `
      fn main() -> i64 {
        let mut m: Map[i32, i32] = Map.new();
        for i in 0..10000 {
          m.set(i, 1);
        }
        let mut sum: i64 = 0;
        for k in m.keys() {
          sum += k as i64;
        }
        return sum;
      }
    `,
      49995000n,
    );
  });

  it("keys() returns the same snapshot array the free form names", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[i32, i32] = Map.new();
        m.set(4, 40);
        m.set(2, 20);
        let ks = m.keys();
        let mut sum = 0;
        for k in ks {
          sum += k;
        }
        return sum;
      }
    `,
      6,
    );
  });
});

describe("collections: for over Map[K, V]", () => {
  it("iterates (key, value) pairs, visiting each live entry once", async () => {
    // 4 is set twice; the loop sees it once: 4*40 + 2*20 + 9*90 = 1010.
    await runMain(
      `
      fn main() -> i64 {
        let mut m: Map[i32, i32] = Map.new();
        m.set(4, 40);
        m.set(2, 20);
        m.set(9, 90);
        m.set(4, 40);
        let mut acc: i64 = 0;
        for (k, v) in m {
          acc += k as i64 * v as i64;
        }
        return acc;
      }
    `,
      1010n,
    );
  });

  it("binds the whole pair when not destructured (kv.0 / kv.1)", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("a", 3);
        m.set("bb", 7);
        let mut total = 0;
        for kv in m {
          total += kv.1 * kv.0.len();
        }
        return total;
      }
    `,
      17,
    );
  });

  it("iterates string-keyed maps with heap keys and values, leak-free", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[string, string] = Map.new();
        m.set("alpha", "aa");
        m.set("beta", "bbb");
        m.set("alpha", "cc");
        let mut n = 0;
        for (k, v) in m {
          n += k.len() + v.len();
        }
        return n;
      }
    `,
      // alpha(5)+cc(2) + beta(4)+bbb(3) = 14
      14,
    );
  });

  it("covers the i64-value (wide table) and i64-key pair variants", async () => {
    await runMain(
      `
      fn main() -> i64 {
        let mut mv: Map[string, i64] = Map.new();
        mv.set("x", 100);
        mv.set("yy", 20);
        let mut acc: i64 = 0;
        for (k, v) in mv {
          acc += k.len() as i64 * v;
        }
        let mut mk: Map[i64, i32] = Map.new();
        mk.set(10, 4);
        mk.set(20, 5);
        for (k, v) in mk {
          acc += k / 10 + v as i64;
        }
        return acc;
      }
    `,
      // 1*100 + 2*20 = 140; keys 10/10+20/10=3, values 4+5=9 => 152
      152n,
    );
  });

  it("covers the f64-value pair variant", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[i32, f64] = Map.new();
        m.set(1, 2.5);
        m.set(2, 3.5);
        let mut acc = 0;
        for (_, v) in m {
          acc += v as i32;
        }
        return acc;
      }
    `,
      // 2.5 -> 2, 3.5 -> 3 (as truncates)
      5,
    );
  });

  it("set() on a different map does not disturb the walk (the rule is per table)", async () => {
    // The loop watches the modification counter of the table it iterates;
    // another map's writes move only that map's counter.
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[i32, i32] = Map.new();
        m.set(1, 10);
        m.set(2, 20);
        let mut other: Map[i32, i32] = Map.new();
        let mut count = 0;
        for (k, v) in m {
          count += k + v;
          other.set(100 + count, count);
        }
        return count * 10 + other.len();
      }
    `,
      // body: (1+10) + (2+20) = 33 -> 330; the other map holds 2 entries
      332,
    );
  });

  it("removing an absent key inside the loop is a no-op, so the loop completes", async () => {
    // A removal that changes nothing bumps nothing; the walk stays clean.
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[i32, i32] = Map.new();
        m.set(1, 10);
        m.set(2, 20);
        let mut count = 0;
        for (k, v) in m {
          count += 1;
          m.remove(99);
        }
        return count * 100 + m.len();
      }
    `,
      202,
    );
  });

  it("draining through keys() stays legal — that loop iterates an array, not the table", async () => {
    // keys() is a snapshot Array: removing from the map inside a loop over
    // it is the ordinary array-loop shape, untouched by the table rule.
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[i32, i32] = Map.new();
        for i in 0..20 {
          m.set(i, i * 2);
        }
        let mut seen = 0;
        for k in m.keys() {
          seen += 1;
          m.remove(k);
        }
        return seen * 100 + m.len();
      }
    `,
      // 20 keys drained; the map ends empty
      2000,
    );
  });

  it("an empty map runs the loop zero times", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let m: Map[string, i32] = Map.new();
        let mut n = 7;
        for (k, v) in m {
          n = 99;
        }
        for kv in m {
          n = 99;
        }
        return n;
      }
    `,
      7,
    );
  });

  it("supports wildcards and nested destructuring in the loop header", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[i32, (i32, i32)] = Map.new();
        m.set(1, (10, 2));
        m.set(2, (20, 3));
        let mut acc = 0;
        for (k, (a, _)) in m {
          acc += k * a;
        }
        return acc;
      }
    `,
      50,
    );
  });

  it("iterates a 10k-entry map once, ending at zero live objects", async () => {
    await runMain(
      `
      fn main() -> i64 {
        let mut m: Map[i32, i32] = Map.new();
        for i in 0..10000 {
          m.set(i, 1);
        }
        let mut count: i64 = 0;
        let mut keys: i64 = 0;
        for (k, v) in m {
          count += v as i64;
          keys += k as i64;
        }
        return count * 100000 + keys;
      }
    `,
      // 10000 entries, key sum 0..9999 = 49995000 => 1000000000 + 49995000
      1049995000n,
    );
  });

  it("for-over-Map in a unit-returning helper verifies statically", () => {
    const src = `
      fn walk(m: Map[string, i32]) {
        for (k, v) in m {
          print(k.len() + v);
        }
      }
      fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("xy", 3);
        walk(m);
        return 0;
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, JSON.stringify(result.rcVerify));
  });
});

describe("collections: map entry updates in place", () => {
  // The law (documented at emitRhoMapSetBody): `set` on an existing key
  // overwrites the value slot of the entry the probe found — it never
  // removes and reinserts. Two observable consequences, both pinned here:
  // the entry keeps its place in the table's slot order across value-only
  // updates, and the replaced heap value is released exactly once (a leak
  // would end the program with live objects; a double release would corrupt
  // the snapshot below).

  it("value-only updates leave the snapshot order unchanged", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[i32, i32] = Map.new();
        m.set(7, 1);
        m.set(3, 2);
        m.set(11, 3);
        m.set(5, 4);
        let mut before = 0;
        for k in m.keys() {
          before = before * 31 + k;
        }
        // Update every entry's value; nothing else changes.
        m.set(11, 30);
        m.set(7, 10);
        m.set(5, 40);
        m.set(3, 20);
        let mut after = 0;
        for k in m.keys() {
          after = after * 31 + k;
        }
        // The key order is exactly the pre-update order, and the values read
        // back updated (10 + 20 + 30 + 40 = 100).
        if before != after {
          return 1;
        }
        let mut sum = 0;
        for v in m.values() {
          sum += v;
        }
        if sum != 100 {
          return 2;
        }
        0
      }
    `,
      0,
    );
  });

  it("a pair snapshot taken before an update keeps the OLD value readable, and nothing dangles", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[string, string] = Map.new();
        m.set("k", "before");
        // The snapshot's pairs own their own references to key and value.
        let mut snap: Array[(string, string)] = Array.new();
        for kv in m {
          snap.push(kv);
        }
        // Overwrite the entry twice; each update must release the replaced
        // value exactly once and leave the pair's own reference alone.
        m.set("k", "middle");
        m.set("k", "after");
        let mut live = "";
        for kv in snap {
          live = kv.1;
        }
        // The pair still answers the value it captured; the map answers the
        // newest one.
        if live != "before" {
          return 1;
        }
        let present = match m.get("k") {
          Some(v) => v,
          None => "",
        };
        if present != "after" {
          return 2;
        }
        0
      }
    `,
      0,
    );
  });

  it("with tombstones in the table, updates still preserve every entry's slot order", async () => {
    // The adversarial shape for an insert-by-reinsert implementation: after
    // removals the table carries tombstones, and a removed-then-reinserted
    // entry can land in an EARLIER tombstone of its probe chain — moving it
    // in the snapshot order. An in-place update cannot move anything, so the
    // key order over the 24 surviving entries (3 removed, values rewritten)
    // is identical before and after.
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[i32, i32] = Map.new();
        let mut i = 0;
        while i < 27 {
          m.set(i, i * 2);
          i += 1;
        }
        m.remove(4);
        m.remove(13);
        m.remove(22);
        let mut before = 0;
        for k in m.keys() {
          before = before * 31 + k;
        }
        let mut j = 0;
        while j < 27 {
          let cur = match m.get(j) {
            Some(v) => v,
            None => 0 - 1,
          };
          if cur >= 0 {
            m.set(j, cur + 1000);
          }
          j += 1;
        }
        let mut after = 0;
        for k in m.keys() {
          after = after * 31 + k;
        }
        if before != after {
          return 1;
        }
        // 24 survivors: each value was 2*k and became 2*k + 1000, so the sum
        // is 2 * sum(0..26 minus 4,13,22) + 24 * 1000 = 624 + 24000.
        let mut sum = 0;
        for v in m.values() {
          sum += v;
        }
        if sum != 24624 {
          return 2;
        }
        0
      }
    `,
      0,
    );
  });

  it("1000 overwrites of one key end at zero live objects, string and wide values alike", async () => {
    await runMain(
      `
      fn main() -> i32 {
        let mut m: Map[string, string] = Map.new();
        m.set("k", "first");
        let mut i = 0;
        while i < 1000 {
          m.set("k", "v" + "x");
          i += 1;
        }
        let mut w: Map[i32, i64] = Map.new();
        w.set(1, 5i64);
        let mut j = 0;
        while j < 1000 {
          w.set(1, j as i64);
          j += 1;
        }
        let last = match m.get("k") {
          Some(v) => v,
          None => "",
        };
        if last != "vx" {
          return 1;
        }
        let wide = match w.get(1) {
          Some(v) => v,
          None => 0i64,
        };
        if wide != 999i64 {
          return 2;
        }
        0
      }
    `,
      0,
    );
  });
});

describe("collections: iteration rejections", () => {
  it("rejects destructuring a Map loop into the wrong arity", () => {
    reject(
      `
      fn main() -> i32 {
        let m: Map[string, i32] = Map.new();
        for (k, v, extra) in m {
          0;
        }
        0
      }
    `,
      "binds 3 name(s)",
    );
  });

  it("rejects keys()/values() with arguments or on a non-map receiver", () => {
    // A miscounted call to a method the surface carries names the count —
    // the method exists, the arity is what refuses — never the no-method
    // line, which would claim `keys` is not there.
    reject(
      `
      fn main() -> i32 {
        let m: Map[string, i32] = Map.new();
        for k in m.keys(1) {
          0;
        }
        0
      }
    `,
      "method 'Map[string, i32].keys' expects 0 argument(s), found 1",
    );
    reject(
      `
      fn main() -> i32 {
        let s: Set[i32] = Set.new();
        for k in s.keys() {
          0;
        }
        0
      }
    `,
      "type 'Set[i32]' has no method 'keys'",
    );
  });

  it("the Set surface is spelling-locked: the 'insert' near-miss refuses by the no-method voice", () => {
    // `insert` is the name the neighboring languages write first; the
    // surface carries `add`. The refusal is the plain no-method line with
    // the instantiation named — no suggestion clause rides it, so the row
    // holds the exact voice a newcomer meets.
    const result = check(
      `
      fn main() -> i32 {
        let mut s: Set[i32] = Set.new();
        s.insert(3);
        0
      }
    `,
    );
    assert.equal(result.ok, false, "expected the program to be rejected");
    const hits = result.diagnostics.filter(
      (d) => d.severity === "error" && d.message === "type 'Set[i32]' has no method 'insert'",
    );
    assert.equal(hits.length, 1, JSON.stringify(result.diagnostics));
    assert.equal(hits[0]!.code, "E0231");
  });

  it("rejects map_keys over a non-map", () => {
    // The gated vocabulary's free-call law: the bare primitive refuses with
    // the twin named (the surface voice for `s.keys()` on a Set is the
    // no-method error).
    rejectInStd(
      `
      fn main() -> i32 {
        let s: Set[i32] = Set.new();
        let ks = map_keys(s);
        0
      }
    `,
      "unknown function 'map_keys' — the runtime primitives resolve only through the compiler's 'core/raw' intrinsic module; write 'm.keys()'",
    );
  });
});

describe("collections: iteration compiles to balanced RC", () => {
  it("a Set[string] parameter iterated in a helper verifies statically", () => {
    // The loop lives in a function taking the set as a consumed parameter,
    // exercising the parameter-frame drop path around the hidden snapshot.
    const src = `
      fn count(s: Set[string]) -> i32 {
        let mut n = 0;
        for t in s {
          n += t.len();
        }
        n
      }
      fn main() -> i32 {
        let mut s: Set[string] = Set.new();
        s.add("xy");
        s.add("z");
        count(s)
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, JSON.stringify(result.rcVerify));
  });

  it("a for loop over a Set in a unit-returning function verifies statically", () => {
    // Unit functions with loops are where RC balance breaks first, so the
    // first, so the snapshot path gets the same scrutiny here.
    const src = `
      fn walk(s: Set[string]) {
        for t in s {
          print(t.len());
        }
      }
      fn main() -> i32 {
        let mut s: Set[string] = Set.new();
        s.add("xy");
        walk(s);
        return 0;
      }
    `;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.rcVerify?.ok, JSON.stringify(result.rcVerify));
  });
});

describe("collections: three-deep jagged arrays build and iterate", () => {
  it("Array[Array[Array[i32]]] builds layer by layer, iterates nested, and stays leak-free", async () => {
    // The nesting no suite spells: a heap array of heap arrays of heap
    // arrays, where every level's for-in takes its own snapshot and each
    // inner array must drop once per outer iteration. The shape sums to
    // 1605 — each cell contributes layer*100 + row*10 + cell.
    await runMain(
      `
      fn main() -> i32 {
        let mut grid: Array[Array[Array[i32]]] = [];
        for layer in 0..3 {
          let mut rows: Array[Array[i32]] = [];
          for row in 0..layer + 1 {
            let mut cells: Array[i32] = [];
            for cell in 0..row + 1 {
              cells.push(layer * 100 + row * 10 + cell);
            }
            rows.push(cells);
          }
          grid.push(rows);
        }
        let mut acc = 0;
        for layerRows in grid {
          for rowCells in layerRows {
            for cell in rowCells {
              acc += cell;
            }
          }
        }
        return acc;
      }
    `,
      1605,
    );
  });

  it("a single-cell three-deep chain reads and writes through every hop", async () => {
    // The single-element edge of the same nesting: one layer, one row, one
    // cell, written through the full path expression and read back.
    await runMain(
      `
      fn main() -> i32 {
        let mut grid: Array[Array[Array[i32]]] = [];
        let mut rows: Array[Array[i32]] = [];
        let mut cells: Array[i32] = [];
        cells.push(7);
        rows.push(cells);
        grid.push(rows);
        grid[0][0][0] = 9;
        if grid[0][0][0] == 9 { return 0; }
        return 1;
      }
    `,
      0,
    );
  });
});
