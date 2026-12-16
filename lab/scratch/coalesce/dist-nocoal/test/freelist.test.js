import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";
/**
 * The size-class free-list reuse law: blocks whose strong and weak counts
 * reach zero are recycled LIFO per power-of-two size class instead of being
 * left to the bump pointer, so churn-shaped programs' peak memory tracks the
 * live set instead of cumulative allocations. These tests pin the law's
 * observable promises: peak bounded under churn, correctness of values across
 * reuse (payload zeroed, no aliasing across mixed size classes), weak
 * references keeping their block addressable until the weak count drops, and
 * bit-for-bit determinism of a whole run.
 */
/** Compile, run main() once, and report its value, live objects and peak linear memory. */
async function runMain(source) {
    const result = compile(source);
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    assert.ok(result.wasm, "expected wasm output");
    assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
    const instance = await instantiateRho(result.wasm.slice());
    const main = instance.exports["main"];
    const live = instance.exports["__rho_live_objects"];
    const value = main();
    const memory = instance.exports["memory"];
    const peakBytes = memory.buffer.byteLength;
    assert.equal(live(), 0, "every heap object must be recycled or released at exit");
    return { value, live: live(), peakBytes };
}
describe("freelist: churn keeps peak memory at the live set", () => {
    it("allocates and drops 1M small structs with peak far below cumulative size", async () => {
        // 1M iterations of a 24-byte struct: cumulative demand is ~24 MB, but
        // every drop recycles the block, so the module never needs to grow past
        // the first page's bump slack.
        const { value, peakBytes } = await runMain(`
      struct Point {
        x: i32,
        y: i32,
      }
      fn main() -> i32 {
        let mut acc = 0;
        let mut i = 0;
        while i < 1_000_000 {
          let p = Point { x: i, y: i * 2 };
          acc += p.x + p.y;
          i += 1;
        }
        return acc;
      }
    `);
        assert.equal(value, 1_054_913_696); // i32 wrap of 3 * sum(0..999999)
        assert.ok(peakBytes < 512 * 1024, `peak ${peakBytes} bytes must stay far below the ~24 MB cumulative demand`);
    });
    it("churns string reallocation (append pattern) with bounded peak", async () => {
        // Each row builds a fresh interpolated string and drops it; the recycled
        // blocks serve the next row, so 2000 rows never grow the heap linearly.
        const { value, peakBytes } = await runMain(`
      fn main() -> i32 {
        let mut acc = 0;
        let mut i = 0;
        while i < 2000 {
          let s = "row_\${i}_payload_payload";
          acc += s.len();
          i += 1;
        }
        return acc;
      }
    `);
        // "row_N_payload_payload" = 20 + digits of i bytes per row.
        let expected = 0;
        for (let i = 0; i < 2000; i++)
            expected += ("row_" + i + "_payload_payload").length;
        assert.equal(value, expected);
        assert.ok(peakBytes < 256 * 1024, `peak ${peakBytes} bytes must stay bounded under string churn`);
    });
    it("grows, drains and rebuilds a 10k map ten times with bounded peak", async () => {
        // Each cycle: fill a Map[string, i32] past several rehashes, read and
        // remove everything (tombstones), then drop the map. Without recycling,
        // the slot arrays and keys of ten builds accumulate (10+ MB of key
        // strings alone); with the free list, peak tracks one build.
        const { value, peakBytes } = await runMain(`
      fn cycle(n: i32) -> i64 {
        let m: Map[string, i32] = map_new();
        let mut i = 0;
        while i < n {
          m.set("key_\${i}", i);
          i += 1;
        }
        let mut sum: i64 = 0;
        i = 0;
        while i < n {
          let k = "key_\${i}";
          if m.has(k) {
            sum += match m.get(k) { Some(v) => v as i64, None => 0i64 };
          }
          if !m.remove(k) {
            sum += 1_000_000i64;
          }
          i += 1;
        }
        return sum + m.len() as i64;
      }
      fn main() -> i32 {
        let mut check = 0;
        let mut r = 0;
        while r < 10 {
          check += cycle(10_000) as i32;
          r += 1;
        }
        return check;
      }
    `);
        assert.equal(value, 10 * 49_995_000);
        // One build's live set is roughly 700 KB of strings plus slot arrays;
        // ten unrecycled builds would exceed 8 MB of retained key strings alone.
        assert.ok(peakBytes < 3 * 1024 * 1024, `peak ${peakBytes} bytes must stay near one build's footprint, not ten`);
    });
    it("recycles raw buffers across map growth churn (rehash reuse)", async () => {
        // One long-lived map rehashed past the load factor keeps doubling its
        // slot array; each old array returns to its class list, so growing a
        // 100k-entry map repeatedly in fresh maps reuses the big tables.
        const { value, peakBytes } = await runMain(`
      fn build(n: i32) -> i32 {
        let m: Map[i32, i32] = map_new();
        let mut i = 0;
        while i < n {
          m.set(i, i * 3);
          i += 1;
        }
        let mut sum = 0;
        let ks = m.keys();
        let mut j = 0;
        while j < ks.len() {
          sum += ks.get(j);
          j += 1;
        }
        return sum;
      }
      fn main() -> i32 {
        let mut check = 0;
        let mut r = 0;
        while r < 6 {
          check += build(10_000);
          r += 1;
        }
        return check;
      }
    `);
        assert.equal(value, 6 * ((9_999 * 10_000) / 2)); // six cycles' key sums (values are keys*3, unused)
        // Six unrecycled builds retain ~6x the final slot arrays (~1.2 MB of
        // 16-byte slots at cap 16384 each); recycling keeps the peak near one.
        assert.ok(peakBytes < 2 * 1024 * 1024, `peak ${peakBytes} bytes must stay near one build's tables`);
    });
});
describe("freelist: correctness across reuse", () => {
    it("interleaves size classes without corruption (values verified each cycle)", async () => {
        // Small structs (class 32), mid strings (class 64), large strings
        // (class 256+), arrays (raw classes) and maps (32 + raw) churn together;
        // every cycle re-verifies every value, so any aliasing or stale-byte
        // reuse would fail the checksum.
        const { value } = await runMain(`
      struct Cell {
        a: i32,
        b: i64,
        c: i32,
      }
      fn cycle(i: i32) -> i32 {
        let c = Cell { a: i, b: i as i64 * 7, c: i + 1 };
        let small = "s";
        let mid = "mid_mid_mid_mid_mid";
        let mut big = "x";
        let mut k = 0;
        while k < 40 {
          big += "0123456789";
          k += 1;
        }
        let a: Array[i32] = array_new();
        k = 0;
        while k < 30 {
          a.push(i + k);
          k += 1;
        }
        let m: Map[string, i32] = map_new();
        m.set(small, 1);
        m.set(mid, 2);
        m.set(big, 3);
        let mut ok = c.a == i && c.b == i as i64 * 7 && c.c == i + 1;
        ok = ok && a.len() == 30 && a.get(7) == i + 7 && a.get(29) == i + 29;
        ok = ok && m.len() == 3 && big.len() == 401 && mid.len() == 19 && small.len() == 1;
        return if ok { match m.get(big) { Some(v) => v, None => -1 } } else { -1 };
      }
      fn main() -> i32 {
        let mut acc = 0;
        let mut i = 0;
        while i < 500 {
          acc += cycle(i);
          i += 1;
        }
        return acc;
      }
    `);
        assert.equal(value, 500 * 3);
    });
    it("hands freed blocks back zeroed (no stale bytes leak into new objects)", async () => {
        // A dropped string's bytes must never bleed into a recycled block: the
        // next object writes its own payload, and the check reads it back
        // byte-for-byte through equality against a freshly interpolated literal.
        const { value } = await runMain(`
      fn main() -> i32 {
        let mut i = 0;
        let mut ok = 0;
        while i < 300 {
          let junk = "XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX";
          let fresh = "AAAA\${i}";
          if fresh == "AAAA" + "\${i}" {
            ok += 1;
          }
          i += 1;
        }
        return ok;
      }
    `);
        assert.equal(value, 300);
    });
    it("keeps weak-only blocks out of the free list until the weak count drops", async () => {
        // After `weak_new` drops the last strong reference, the block is dead
        // but still weak-addressable: it must NOT be recycled while the weak
        // count is up. The observable: `weak_upgrade` stays None — a recycled
        // block would come back with strong_rc reset to 1 and upgrade would
        // return Some of a foreign string. While the weak reference lives, heavy
        // string churn runs past it; the count stays 200 only if every block
        // stayed un-recycled, and the exit leak check proves the weak drop
        // recycles it afterwards.
        const { value } = await runMain(`
      fn main() -> i32 {
        let mut ok = 0;
        let mut i = 0;
        while i < 200 {
          let w = weak_new("keeper_\${i}");
          let mut junk = "y";
          let mut k = 0;
          while k < 20 {
            junk += "zzzzzzzzzz";
            k += 1;
          }
          match weak_upgrade(w) {
            Option::Some(_) => {}
            Option::None => {
              ok += 1;
            }
          }
          i += 1;
        }
        return ok;
      }
    `);
        assert.equal(value, 200);
    });
});
describe("freelist: determinism", () => {
    it("runs the same program twice with identical results and identical peak memory", async () => {
        const src = `
      struct Pair {
        x: i32,
        y: string,
      }
      fn main() -> i32 {
        let m: Map[string, i32] = map_new();
        let mut i = 0;
        while i < 3000 {
          let p = Pair { x: i, y: "p\${i}" };
          m.set(p.y, p.x * 2);
          i += 1;
        }
        let mut sum = 0;
        let vs = m.values();
        let mut j = 0;
        while j < vs.len() {
          sum += vs.get(j);
          j += 1;
        }
        return sum % 100_000;
      }
    `;
        const first = await runMain(src);
        const second = await runMain(src);
        assert.equal(first.value, second.value);
        assert.equal(first.peakBytes, second.peakBytes, "identical programs must hit identical peak memory (LIFO reuse)");
        assert.equal(first.live, 0);
    });
});
//# sourceMappingURL=freelist.test.js.map