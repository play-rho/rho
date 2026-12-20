import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

/**
 * Edge sweep for `Bytes.new(n)` preallocation and its interaction with the
 * unchecked write hatch. The positive pins (growth into the reservation, the
 * 0-clamp, leak-free loops) live in collection-literals.test.ts and the
 * memory-pages claimcheck probe; this file pins the COUNT boundaries (0,
 * negative, 1, 7, 8, 9, growth past exactly n), the capacity argument's type
 * law, and the hatch: `setUnchecked` keeps the value law with no check
 * emitted, and its writes are indistinguishable from `set`'s wherever both
 * are in range.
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

describe("Bytes.new(n): the count boundaries", () => {
  /** Appends `count` bytes after `Bytes.new(n)` and folds them into a checksum. */
  const appendProbe = (n: string, count: number): string => `fn main() -> i32 {
      let mut b: Bytes = Bytes.new(${n});
      let mut i = 0;
      while i < ${count} {
        b.push(i % 251);
        i += 1;
      }
      let mut s: i64 = 0;
      for x in b { s += x as i64; }
      return s as i32 * 10 + b.len();
    }`;

  it("n = 0 behaves exactly like the plain form", async () => {
    await runMain(appendProbe("0", 9), checksum(9) * 10 + 9);
  });

  it("n = 1 and n = 7 (below the 8-byte starter) take the clamp", async () => {
    await runMain(appendProbe("1", 10), checksum(10) * 10 + 10);
    await runMain(appendProbe("7", 10), checksum(10) * 10 + 10);
  });

  it("n = 8 and n = 9 reserve at or above the starter", async () => {
    await runMain(appendProbe("8", 9), checksum(9) * 10 + 9);
    await runMain(appendProbe("9", 10), checksum(10) * 10 + 10);
  });

  it("a negative count clamps like zero", async () => {
    await runMain(appendProbe("-1", 10), checksum(10) * 10 + 10);
    await runMain(appendProbe("0 - 100", 10), checksum(10) * 10 + 10);
  });

  it("appending exactly n then n + 1 grows from the reservation", async () => {
    // Growth still doubles, now from n: the (n+1)-th append must not disturb
    // the earlier bytes.
    await runMain(
      `fn main() -> i32 {
        let mut b: Bytes = Bytes.new(32);
        let mut i = 0;
        while i < 32 {
          b.push(65);
          i += 1;
        }
        let at31 = b.get(31) as i32;
        b.push(66);
        return at31 * 10 + b.len() * 100 + b.get(32) as i32;
      }`,
      65 * 10 + 33 * 100 + 66,
    );
  });

  it("a 64k reservation serves 64k appends in one buffer, leak-free", async () => {
    await runMain(appendProbe("65536", 65536), checksum(65536) * 10 + 65536);
  });

  it("the reservation shows in no rho-visible surface: len stays 0", async () => {
    await runMain(
      `fn main() -> i32 {
        let b: Bytes = Bytes.new(4096);
        return b.len();
      }`,
      0,
    );
  });
});

/** Checksum of the bytes 0..count-1 taken modulo 251, as `appendProbe` builds it. */
function checksum(count: number): number {
  let s = 0;
  for (let i = 0; i < count; i++) s += i % 251;
  return s;
}

describe("Bytes.new(n): the capacity argument", () => {
  it("takes only an i32", () => {
    reject(
      `fn main() -> i32 { let b: Bytes = Bytes.new("x"); return 0; }`,
      "Bytes.new capacity: expected 'i32', found 'string'",
    );
    reject(
      `fn main() -> i32 { let b: Bytes = Bytes.new(5i64); return 0; }`,
      "Bytes.new capacity: expected 'i32', found 'i64'",
    );
    reject(
      `fn main() -> i32 { let b: Bytes = Bytes.new(1.5); return 0; }`,
      "Bytes.new capacity: expected 'i32', found 'f64'",
    );
  });

  it("rides an expression argument", async () => {
    await runMain(
      `fn main() -> i32 {
        let n = 12;
        let mut b: Bytes = Bytes.new(n * 2);
        let mut i = 0;
        while i < 24 {
          b.push(7);
          i += 1;
        }
        return b.len();
      }`,
      24,
    );
  });
});

describe("Bytes: the unchecked write hatch", () => {
  it("setUnchecked(i, v) matches set(i, v) wherever both are in range", async () => {
    await runMain(
      `fn fill(hatch: bool) -> i32 {
        let mut b: Bytes = Bytes.new(16);
        b.push(1);
        b.push(2);
        if hatch {
          b.setUnchecked(0, 10);
          b.setUnchecked(1, 20);
        } else {
          b.set(0, 10);
          b.set(1, 20);
        }
        return b[0] as i32 * 100 + b[1] as i32;
      }
      fn main() -> i32 {
        let viaSet = fill(false);
        let viaHatch = fill(true);
        return viaSet * 1000 + viaHatch;
      }`,
      1020 * 1000 + 1020,
    );
  });

  it("keeps the value law: an i32 stores its low eight bits, a byte rides masked", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut b: Bytes = Bytes.new(4);
        b.push(0);
        b.setUnchecked(0, 300);
        let low8 = b[0] as i32;
        b.setUnchecked(0, 0 - 1);
        let neg = b[0] as i32;
        let v: byte = 200;
        b.setUnchecked(0, v);
        return low8 * 10000 + neg * 100 + b[0] as i32;
      }`,
      44 * 10000 + 255 * 100 + 200,
    );
  });

  it("writes inside a loop like the checked form, same final state", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut b: Bytes = Bytes.new(64);
        let mut i = 0;
        while i < 64 {
          b.push(0);
          i += 1;
        }
        let mut j = 0;
        while j < 64 {
          b.setUnchecked(j, (j * 3) % 256);
          j += 1;
        }
        let mut s: i64 = 0;
        for x in b { s += x as i64; }
        return s as i32;
      }`,
      checksumLoop(64),
    );
  });

  it("the checked write past the end still traps when the hatch is nearby", async () => {
    // The hatch is opt-in and local: a plain set one line away keeps its
    // bounds check and the kind-1 trap.
    const result = compile(
      `fn main() -> i32 {
        let mut b: Bytes = Bytes.new(64);
        b.push(1);
        b.setUnchecked(0, 9);
        b.set(1, 2);
        return b[0];
      }`,
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const instance = await instantiateRho(result.wasm!.slice());
    let trapped = false;
    try {
      (instance.exports["main"] as () => number)();
      trapped = false;
    } catch {
      trapped = true;
    }
    assert.equal(trapped, true, "the checked set past the end must still trap");
  });
});

function checksumLoop(count: number): number {
  let s = 0;
  for (let i = 0; i < count; i++) s += (i * 3) % 256;
  return s;
}
