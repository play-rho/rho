import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The LCG recurrence rewrite (lcgunroll.ts): a counting fill loop whose
 * body is `s = s * a + c` (exact wrapping i32 constants) plus one element
 * store over pure scalar temps becomes a 4x group — s advanced by the
 * a^k/c^k constants (one serial multiply per FOUR elements, the others
 * independent), the store segment cloned per element with s and the counter
 * substituted — plus a verbatim tail for the remainder. The exactness law
 * is the i32 ring: the differential cases below drive the transformed loop
 * and a Math.imul model over the same arithmetic and require identical
 * sums AND identical exit state (the final s and counter must equal the
 * original loop's), for remainders, zero and negative bounds, and wrap
 * values. The refusals pin the shapes the substitution model cannot
 * describe: a foreign instruction inside the step's temp chain (the group
 * would drop it), a second store, a push, a `continue`, a computed
 * multiplier.
 */

const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => undefined },
};

async function runMain(source: string): Promise<{ printed: string; live: number }> {
  const result = compile(source);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
  assert.ok(result.rcVerify?.ok, "RC balance must verify");
  let printed = "";
  const instance = await instantiateRho(result.wasm!.slice(), (t) => { printed += t; });
  (instance.exports["main"] as () => void)();
  const live = (instance.exports["__rho_live_objects"] as () => number)();
  return { printed, live };
}

/** The fill program under test: LCG bytes into a byte array, then a sum
 * that mixes the byte sum with the EXIT state (final s and counter), so a
 * desynchronized rewrite cannot agree with the model. */
const fillProg = (a: number, c: number, start: number, n: number): string => `fn run(n: i32) -> i64 {
  let mut buf: Array[byte] = array_new();
  let mut i = 0;
  while i < n { buf.push(0); i += 1; }
  let mut state: i32 = ${start};
  let mut i2 = 0;
  while i2 < n {
    state = state * ${a} + ${c};
    buf.set(i2, (state >> 16 & 255) as byte);
    i2 += 1;
  }
  let mut s: i64 = 0;
  let mut j = 0;
  while j < n { s += buf.get(j) as i64; j += 1; }
  s * 1000003i64 + state as i64 + j as i64
}
fn main() -> i32 {
  println("\${run(${n})}");
  return 0;
}`;

/** The exact model: wasm i32 arithmetic via Math.imul/|0, wasm i64 via
 * BigInt.asIntN. The checksum: byteSum * 1000003 + finalState + finalCounter. */
function model(a: number, c: number, start: number, n: number): string {
  let s = start | 0;
  let sum = 0;
  let steps = 0;
  for (let i = 0; i < Math.max(0, n); i++) {
    s = (Math.imul(s, a | 0) + (c | 0)) | 0;
    sum += (s >> 16) & 255;
    steps++;
  }
  const s64 = BigInt.asIntN(64, BigInt(sum) * 1000003n + BigInt(s) + BigInt(steps));
  return s64.toString();
}

describe("lcg: the rewrite is exact", () => {
  const cases: [number, number, number, number][] = [
    [1664525, 1013904223, 123456789, 100],
    [1664525, 1013904223, 123456789, 101],
    [1664525, 1013904223, 123456789, 4],
    [1664525, 1013904223, 123456789, 3],
    [1664525, 1013904223, 123456789, 2],
    [1664525, 1013904223, 123456789, 1],
    [1664525, 1013904223, 123456789, 0],
    [1664525, 1013904223, 123456789, -5],
    [1103515245, 12345, 1, 64],
    [1, 1, 0, 9],
    [-1, -1, 7, 9],
    [2147483647, -2147483648, -1, 12],
    [48271, 0, 987654321, 33],
    [1664525, 1013904223, -123456789, 17],
  ];
  for (const [a, c, start, n] of cases) {
    it(`a=${a} c=${c} start=${start} n=${n} matches the i32 ring model`, async () => {
      const { printed, live } = await runMain(fillProg(a, c, start, n));
      assert.equal(live, 0, "leaked objects");
      assert.equal(printed.trim(), model(a, c, start, n));
    });
  }
});

/** Does the module carry the grouped shape (five store sites: four group
 * clones + the tail)? The recognizer's structural fingerprint. */
function storeCallCount(ir: NonNullable<ReturnType<typeof compile>["ir"]>): number {
  let n = 0;
  const walk = (instrs: any[]): void => {
    for (const instr of instrs) {
      if (instr.k === "call" && instr.func.startsWith("rho_array_set")) n++;
      else if (instr.k === "if") { walk(instr.then); walk(instr.else); }
      else if (instr.k === "while") { walk(instr.condInstrs); walk(instr.body); }
      else if (instr.k === "blockScope") walk(instr.body);
    }
  };
  for (const fn of ir.funcs) walk(fn.body);
  return n;
}

describe("lcg: the shape and the refusals", () => {
  // Coverage gap (edge: nonzero loop boundary): every differential case above
  // starts the COUNTER at 0, so the grouped bound's offset form
  // (`start + ((n - start) & -4)`, the `start !== 0` arm) never ran. A counter
  // starting at 4 drives it; the exactness law holds the same way — the run
  // must match the ring model, and the shape must still group.
  const counterStartProg = (a: number, c: number, cstart: number, n: number): string => `fn run(n: i32) -> i64 {
  let mut buf: Array[byte] = array_new();
  let mut i = 0;
  while i < n { buf.push(0); i += 1; }
  let mut state: i32 = 1;
  let mut i2 = ${cstart};
  while i2 < n {
    state = state * ${a} + ${c};
    buf.set(i2, (state >> 16 & 255) as byte);
    i2 += 1;
  }
  let mut s: i64 = 0;
  let mut j = 0;
  while j < n { s += buf.get(j) as i64; j += 1; }
  s * 1000003i64 + state as i64 + j as i64
}
fn main() -> i32 {
  println("\${run(${n})}");
  return 0;
}`;

  /** The ring model over a counter that starts at `cstart`. */
  function modelCounterStart(a: number, c: number, cstart: number, n: number): string {
    let s = 1 | 0;
    let sum = 0;
    for (let i = cstart; i < Math.max(0, n); i++) {
      s = (Math.imul(s, a | 0) + (c | 0)) | 0;
      sum += (s >> 16) & 255;
    }
    const s64 = BigInt.asIntN(64, BigInt(sum) * 1000003n + BigInt(s) + BigInt(Math.max(0, n)));
    return s64.toString();
  }

  it("a counter starting at 4 still groups and matches the model (edge: nonzero start)", async () => {
    const { printed, live } = await runMain(counterStartProg(1664525, 1013904223, 4, 20));
    assert.equal(live, 0, "leaked objects");
    assert.equal(printed.trim(), modelCounterStart(1664525, 1013904223, 4, 20));
    // 4 group clones + 1 tail: the nonzero start took the offset grouped bound.
    const result = compile(counterStartProg(1664525, 1013904223, 4, 20));
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(storeCallCount(result.ir!), 5);
  });

  it("a counter starting at 4 with fewer than a group left matches the model (edge: start past the tail)", async () => {
    const { printed, live } = await runMain(counterStartProg(1664525, 1013904223, 4, 6));
    assert.equal(live, 0, "leaked objects");
    assert.equal(printed.trim(), modelCounterStart(1664525, 1013904223, 4, 6));
  });

  it("the fill loop becomes a 4x group plus a tail", () => {
    const result = compile(fillProg(1664525, 1013904223, 123456789, 100));
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // 4 group clones + 1 tail = 5 store calls where the original had 1.
    assert.equal(storeCallCount(result.ir!), 5);
  });

  it("a foreign instruction inside the step's temp chain refuses", () => {
    // `let extra = state & 1;` before the store would be silently dropped
    // by the group (the group replaces the step's producer chain), so the
    // chain-membership law refuses the whole shape.
    const src = `fn run(n: i32) -> i64 {
  let mut buf: Array[byte] = array_new();
  let mut i = 0;
  while i < n { buf.push(0); i += 1; }
  let mut state: i32 = 123456789;
  let mut i2 = 0;
  while i2 < n {
    let extra = state & 1;
    state = state * 1664525 + 1013904223;
    buf.set(i2, ((state >> 16 & 255) + extra) as byte);
    i2 += 1;
  }
  let mut s: i64 = 0;
  let mut j = 0;
  while j < n { s += buf.get(j) as i64; j += 1; }
  s
}
fn main() -> i32 {
  println("\${run(20)}");
  return 0;
}`;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(storeCallCount(result.ir!), 1, "the loop stays unrewritten");
  });

  it("a second store refuses", () => {
    const src = `fn run(n: i32) -> i64 {
  let mut buf: Array[byte] = array_new();
  let mut i = 0;
  while i < n { buf.push(0); i += 1; }
  let mut state: i32 = 123456789;
  let mut i2 = 0;
  while i2 < n {
    state = state * 1664525 + 1013904223;
    buf.set(i2, (state >> 16 & 255) as byte);
    if i2 >= 0 { buf.set(0, (state & 255) as byte); }
    i2 += 1;
  }
  let mut s: i64 = 0;
  let mut j = 0;
  while j < n { s += buf.get(j) as i64; j += 1; }
  s
}
fn main() -> i32 {
  println("\${run(20)}");
  return 0;
}`;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(storeCallCount(result.ir!), 2, "the loop stays unrewritten (both stores remain)");
  });

  it("a push in the loop refuses", () => {
    const src = `fn run(n: i32) -> i64 {
  let mut buf: Array[byte] = array_new();
  let mut i = 0;
  while i < n { buf.push(0); i += 1; }
  let mut state: i32 = 123456789;
  let mut i2 = 0;
  while i2 < n {
    state = state * 1664525 + 1013904223;
    buf.set(i2, (state >> 16 & 255) as byte);
    buf.push((state & 255) as byte);
    i2 += 1;
  }
  let mut s: i64 = 0;
  for v in buf { s += v as i64; }
  s
}
fn main() -> i32 {
  println("\${run(20)}");
  return 0;
}`;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    // One set (unrewritten) plus the pushes.
    assert.equal(storeCallCount(result.ir!), 1);
  });

  it("a continue in the loop refuses", () => {
    const src = `fn run(n: i32) -> i64 {
  let mut buf: Array[byte] = array_new();
  let mut i = 0;
  while i < n { buf.push(0); i += 1; }
  let mut state: i32 = 123456789;
  let mut i2 = 0;
  while i2 < n {
    state = state * 1664525 + 1013904223;
    buf.set(i2, (state >> 16 & 255) as byte);
    if i2 == 3 { i2 += 1; continue; }
    i2 += 1;
  }
  let mut s: i64 = 0;
  let mut j = 0;
  while j < n { s += buf.get(j) as i64; j += 1; }
  s
}
fn main() -> i32 {
  println("\${run(20)}");
  return 0;
}`;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(storeCallCount(result.ir!), 1, "the loop stays unrewritten");
  });

  it("a computed multiplier refuses", () => {
    // The multiplier comes from an array element: not an exact constant, so
    // the a^k/c^k derivation cannot be constants — refused.
    const src = `fn run(n: i32) -> i64 {
  let mut buf: Array[byte] = array_new();
  let mut i = 0;
  while i < n { buf.push(0); i += 1; }
  let mut factors: Array[i32] = array_new();
  factors.push(1664525);
  let mut state: i32 = 123456789;
  let mut i2 = 0;
  while i2 < n {
    state = state * factors.get(0) + 1013904223;
    buf.set(i2, (state >> 16 & 255) as byte);
    i2 += 1;
  }
  let mut s: i64 = 0;
  let mut j = 0;
  while j < n { s += buf.get(j) as i64; j += 1; }
  s
}
fn main() -> i32 {
  println("\${run(20)}");
  return 0;
}`;
    const result = compile(src);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(storeCallCount(result.ir!), 1, "the loop stays unrewritten");
  });
});
