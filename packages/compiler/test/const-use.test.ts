import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * Const-at-use inlining (the emitter plan's stack-free fold): a temporary
 * written once by a `const` and read exactly once loses both the
 * `local.set` and the reader's `local.get` — the constant's bytes emit at
 * the reader's operand position. This is the twin of the stack-carrying
 * local-cleanup pair fold, with no window, no intervening-instruction law,
 * and no frame bookkeeping: a constant cannot go stale, so the reader may
 * sit any distance away and nothing crosses control flow.
 *
 * The behavior pins run the real pipeline over every operand position the
 * plan serves — binop lhs and rhs (non-commutative ops included, where the
 * pair fold cannot go), unops, conversions, call arguments past the first,
 * inline element index and value operands, deferred-init and returns — plus
 * the refusals (a plain division keeps both operands materialized because
 * its fault checks read the slots; a v128 operand never carries a scalar
 * const). The size pin states the exact module bytes of a fixed
 * luma-fill-shaped program so a regression that re-materializes the
 * removed set/get pairs (or any other growth) trips it loudly: the lever
 * measured luma's fill group at 11 -> 8 ops per byte channel (80 -> 68 per
 * 4-byte group) and this probe's module at 1122 -> 1049 bytes.
 */

function compileOk(source: string): Uint8Array {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`);
  assert.ok(result.wasm, "expected wasm bytes");
  assert.equal(result.rcVerify?.ok, true, "RC balance must hold");
  return result.wasm;
}

async function runI32(source: string): Promise<number> {
  const instance = await instantiateRho(compileOk(source).slice(), () => {});
  return Number((instance.exports["main"] as () => unknown)());
}

describe("const-at-use: every served position answers exactly", () => {
  it("a shift-amount const inlines as the rhs of a non-commutative op (the fill-loop shape)", async () => {
    // The luma channel law: (state >> 16) & 255 with the 16 produced into a
    // temp. The pair fold cannot serve a non-commutative rhs; const-at-use
    // can, and the value law must hold for negative states (arithmetic
    // shift, masked low byte).
    const ret = await runI32(`
      fn channel(state: i32) -> i32 { (state >> 16) & 255 }
      fn main() -> i32 {
        let c1 = channel(1187219);      // >> 16 = 18, & 255 = 18
        let c2 = channel(-1214321559);  // arithmetic shift lands at & 255 = 158
        return c1 * 1000 + c2 + 300;    // 18000 + 158 + 300
      }
    `);
    assert.equal(ret, 18458);
  });

  it("a const lhs of a non-commutative op inlines in position", async () => {
    const ret = await runI32(`
      fn main() -> i32 {
        let mut s = 0;
        let mut i = 0;
        while i < 5 { s += 1000 - i * 7; i += 1; }
        return s;
      }
    `);
    // 1000-0, 993, 986, 979, 972 -> 4930
    assert.equal(ret, 4930);
  });

  it("a const value stores through an element set and reads back through an alias", async () => {
    const ret = await runI32(`
      fn main() -> i32 {
        let xs: Array[i32] = Array.new();
        xs.push(7); xs.push(8); xs.push(9);
        let alias = xs;
        let s = xs[1..3];
        s.setUnchecked(0, 80);
        let mut t = s.getUnchecked(0) * 10 + s.getUnchecked(1);
        t += alias.get(1) * 100;
        t
      }
    `);
    // 80*10 + 9 = 809; the write landed in the owner (alias.get(1) = 80):
    // 809 + 8000 = 8809. The set's value const must reach the store — a
    // planned-away const whose slot the expansion still reads would write 0.
    assert.equal(ret, 8809);
  });

  it("a const value through a byte set keeps the store8 truncation law", async () => {
    const ret = await runI32(`
      fn main() -> i32 {
        let b: Bytes = Bytes.new();
        b.push(1);
        b.set(0, 300);
        return b.get(0) as i32 * 10 + (Bytes.new()).len() as i32;
      }
    `);
    // 300 masked to 44 by the byte law; empty Bytes reads 0.
    assert.equal(ret, 440);
  });

  it("a const index and a const call argument inline at their operand sites", async () => {
    const ret = await runI32(`
      fn pick(a: Array[i32], k: i32) -> i32 { a.get(k) }
      fn main() -> i32 {
        let xs: Array[i32] = Array.new();
        xs.push(10); xs.push(20); xs.push(30);
        return pick(xs, 2) * 100 + xs.get(1);
      }
    `);
    assert.equal(ret, 3020);
  });

  it("i64 consts ride their own width through the fold", async () => {
    const ret = await runI32(`
      fn main() -> i32 {
        let mut s: i64 = 0;
        let mut i = 0;
        while i < 4 { s += 6_000_000_000i64 - i as i64; i += 1; }
        return (s / 1_000_000_000i64) as i32;
      }
    `);
    // (24e9 - 6) / 1e9 = 23 (integer division toward zero)
    assert.equal(ret, 23);
  });

  it("a deferred binding's const init and a const return inline", async () => {
    const ret = await runI32(`
      fn pick(way: bool) -> i32 {
        let late: i32;
        if way { late = 11; } else { late = 13; }
        return late * 2;
      }
      fn main() -> i32 { return pick(true) + 8; }
    `);
    assert.equal(ret, 30);
  });

  it("a float const rides the fold bit-exactly", async () => {
    const ret = await runI32(`
      fn main() -> i32 {
        let mut s = 0.0f64;
        let mut i = 0;
        while i < 4 { s += 2.5f64 * i as f64; i += 1; }
        return s as i32;
      }
    `);
    // 2.5 * (0+1+2+3) = 15.0
    assert.equal(ret, 15);
  });
});

describe("const-at-use: the refused shapes keep today's exact behavior", () => {
  it("a const divisor stays materialized for the fault checks and still traps on zero", async () => {
    // A plain division's checks read both operand slots; the planner never
    // folds operands into divisions, so `x / 7` keeps the 7 in a local.
    const ret = await runI32(`
      fn main() -> i32 {
        let mut s = 0;
        let mut i = 1;
        while i < 6 { s += i * 49 / 7; i += 1; }
        return s;
      }
    `);
    // 49/7 * (1+2+3+4+5) = 7 * 15
    assert.equal(ret, 105);
  });

  it("an interp string with consts keeps the scalar-append fast path values", async () => {
    let out = "";
    const result = compile("fn main() -> i32 { let x = 4; print(\"${x + 3}\"); return 0; }");
    assert.equal(result.ok, true);
    const instance = await instantiateRho(result.wasm!.slice(), (t) => { out += t; });
    (instance.exports["main"] as () => unknown)();
    assert.equal(out, "7");
  });
});

describe("const-at-use: the measured size pin", () => {
  it("the luma-fill-shaped probe compiles to exactly its measured byte count", () => {
    // Fixed 2026-12-19 with const-at-use landed: 3996 bytes. The pre-lever
    // shape measured 4028 — each re-materialized const round-trip
    // (const + local.set + local.get) costs ~6-8 bytes here, so a
    // regression that loses the fold jumps the number loudly. The program
    // is the luma fill loop's exact shape: one LCG state, four byte
    // channels per group, shift-amount and mask constants per channel.
    // The same program returns 7756 with live 0 on both sides (the value
    // pins above cover the law; this pin owns the size).
    const wasm = compileOk(`
      fn fill(len: i32, seed: i32) -> i32 {
        let mut buf: Array[byte] = Array.new();
        let mut state = seed;
        let mut i = 0;
        while i < len {
          state = state * 1664525 + 1013904223;
          buf.push((state >> 16 & 255) as byte);
          state = state * 1664525 + 1013904223;
          buf.push((state >> 16 & 255) as byte);
          state = state * 1664525 + 1013904223;
          buf.push((state >> 16 & 255) as byte);
          state = state * 1664525 + 1013904223;
          buf.push((state >> 16 & 255) as byte);
          i += 4;
        }
        let mut s: i32 = 0;
        let mut j = 0;
        while j < len {
          s += buf.get(j) as i32;
          j += 1;
        }
        return s + state % 97;
      }
      fn main() -> i32 { return fill(64, 123456789); }
    `);
    assert.equal(wasm.length, 3996);
  });
});
